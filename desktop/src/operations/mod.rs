pub mod branches;
pub mod context;
pub mod integrate;
pub mod remotes;
pub mod runner;
pub mod stashes;
pub mod types;
pub mod worktree;

use crate::repository::Repository;
use runner::Progress;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{ipc::Channel, Manager};
use types::{
    Context, OperationKind, OperationProgress, OperationRequest, OperationResult, RepositoryState,
};

#[derive(Default)]
pub struct OperationsState {
    mutation: Mutex<()>,
    shared_mutation: Arc<Mutex<()>>,
    closing: AtomicBool,
    snapshots: Mutex<HashMap<String, (std::path::PathBuf, String, Context)>>,
    order: Mutex<VecDeque<String>>,
    sequence: AtomicU64,
    active: Mutex<Option<(String, Arc<runner::Cancellation>)>>,
}

struct ActiveOperation<'a>(&'a OperationsState);

pub struct MutationGuard<'a> {
    _shared: MutexGuard<'a, ()>,
    _local: MutexGuard<'a, ()>,
}

impl Drop for ActiveOperation<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.active.lock() {
            *active = None;
        }
    }
}

impl OperationsState {
    pub fn for_repository(repository: &Repository) -> Result<Self, String> {
        Ok(Self {
            shared_mutation: crate::repository_locks::for_repository(repository)?,
            ..Self::default()
        })
    }

    pub fn cancel(&self, token: &str) -> Result<bool, String> {
        let active = self
            .active
            .lock()
            .map_err(|_| "Active operation state is unavailable.")?;
        match active.as_ref() {
            Some((current, cancellation)) if current == token => {
                cancellation.cancel()?;
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    pub fn mutation_guard(&self) -> Result<MutationGuard<'_>, String> {
        let guard = self
            .mutation
            .lock()
            .map_err(|_| "The repository mutation lock is unavailable.".to_string())?;
        if self.closing.load(Ordering::Acquire) {
            return Err("The project window is closing.".to_string());
        }
        let shared = self
            .shared_mutation
            .lock()
            .map_err(|_| "The shared repository mutation lock is unavailable.".to_string())?;
        Ok(MutationGuard {
            _shared: shared,
            _local: guard,
        })
    }

    pub fn prepare_close(&self) -> bool {
        let Ok(_guard) = self.mutation.try_lock() else {
            return false;
        };
        self.closing.store(true, Ordering::Release);
        true
    }

    pub fn cancel_close(&self) {
        self.closing.store(false, Ordering::Release);
    }

    fn remember(
        &self,
        repo: &Repository,
        mut snapshot: context::Snapshot,
    ) -> Result<Context, String> {
        let token = format!(
            "operation-{}",
            self.sequence.fetch_add(1, Ordering::Relaxed)
        );
        snapshot.context.token = token.clone();
        let mut snapshots = self
            .snapshots
            .lock()
            .map_err(|_| "Operation snapshots are unavailable.".to_string())?;
        let mut order = self
            .order
            .lock()
            .map_err(|_| "Operation snapshots are unavailable.".to_string())?;
        snapshots.insert(
            token.clone(),
            (
                repo.root.clone(),
                snapshot.fingerprint,
                snapshot.context.clone(),
            ),
        );
        order.push_back(token);
        while order.len() > 32 {
            if let Some(oldest) = order.pop_front() {
                snapshots.remove(&oldest);
            }
        }
        Ok(snapshot.context)
    }

    pub fn context(&self, repo: &Repository) -> Result<Context, String> {
        let _guard = self.mutation_guard()?;
        self.remember(repo, context::capture(repo)?)
    }

    #[cfg(test)]
    pub fn execute(
        &self,
        repo: &Repository,
        token: &str,
        request: &OperationRequest,
        progress: &Progress,
    ) -> Result<OperationResult, String> {
        self.execute_inner(repo, token, request, progress, None)
    }

    pub fn execute_with_files(
        &self,
        repo: &Repository,
        token: &str,
        request: &OperationRequest,
        progress: &Progress,
        files: &crate::file_status::FileStatusState,
    ) -> Result<OperationResult, String> {
        self.execute_inner(repo, token, request, progress, Some(files))
    }

    fn execute_inner(
        &self,
        repo: &Repository,
        token: &str,
        request: &OperationRequest,
        progress: &Progress,
        files: Option<&crate::file_status::FileStatusState>,
    ) -> Result<OperationResult, String> {
        let _guard = self.mutation_guard()?;
        let saved = self
            .snapshots
            .lock()
            .map_err(|_| "Operation snapshots are unavailable.".to_string())?
            .get(token)
            .cloned();
        let mut before = context::capture(repo)?;
        before.context.token = token.to_string();
        let Some((path, fingerprint, _)) = saved else {
            return Ok(OperationResult {
                success: false,
                message: "This operation context expired. Refresh and try again.".to_string(),
                context: self.remember(repo, before)?,
                changed: false,
                stale: Some(true),
            });
        };
        if path != repo.root || fingerprint != before.fingerprint {
            return Ok(OperationResult {
                success: false,
                message: "The repository changed. Review the refreshed context and confirm again."
                    .to_string(),
                context: self.remember(repo, before)?,
                changed: true,
                stale: Some(true),
            });
        }
        self.snapshots
            .lock()
            .map_err(|_| "Operation snapshots are unavailable.".to_string())?
            .remove(token);
        let cancellation = Arc::new(runner::Cancellation::default());
        *self
            .active
            .lock()
            .map_err(|_| "Active operation state is unavailable.")? =
            Some((token.to_string(), cancellation.clone()));
        let active = ActiveOperation(self);
        progress("Starting Git operation…".to_string());
        let result = runner::with_cancellation(cancellation, || match request.kind {
            OperationKind::Checkout
            | OperationKind::Track
            | OperationKind::Rename
            | OperationKind::DeleteBranch
            | OperationKind::DeleteTag
            | OperationKind::CreateTag => {
                branches::execute(repo, request, &before.context, progress)
            }
            OperationKind::Pull
            | OperationKind::Push
            | OperationKind::Fetch
            | OperationKind::DeleteRemoteBranch => {
                remotes::execute(repo, request, &before.context, progress)
            }
            OperationKind::Merge
            | OperationKind::Rebase
            | OperationKind::Revert
            | OperationKind::Reset
            | OperationKind::Continue
            | OperationKind::Abort => integrate::execute(repo, request, &before.context, progress),
            OperationKind::CreateStash | OperationKind::ApplyStash | OperationKind::DeleteStash => {
                stashes::execute(repo, request, &before.context, progress)
            }
            OperationKind::Discard => (|| {
                let files = files.ok_or("File status state is unavailable.")?;
                let target = request.target.as_ref().ok_or("Select a file to discard.")?;
                if target.kind != types::TargetKind::File {
                    return Err("Discard requires a file target.".to_string());
                }
                let snapshot = target
                    .snapshot_id
                    .as_deref()
                    .ok_or("A file snapshot is required.")?;
                let entry = target
                    .entry_id
                    .as_deref()
                    .ok_or("A file entry is required.")?;
                let resolved = files.resolve_operation(repo, snapshot, entry)?;
                worktree::execute_resolved(repo, request, &before.context, progress, resolved)
            })(),
        });
        drop(active);
        let success = result.is_ok();
        let message = result.unwrap_or_else(|error| error);
        match context::capture(repo) {
            Ok(after) => {
                let changed = before.fingerprint != after.fingerprint;
                Ok(OperationResult {
                    success,
                    message,
                    context: self.remember(repo, after)?,
                    changed,
                    stale: None,
                })
            }
            Err(error) => Ok(OperationResult {
                success: false,
                message: format!(
                    "{message}\nCould not refresh repository state after the operation: {error}"
                ),
                context: before.context,
                changed: true,
                stale: None,
            }),
        }
    }
}

#[tauri::command]
pub async fn operation_context(window: tauri::WebviewWindow) -> Result<Context, String> {
    let project = crate::project_windows::resolve(&window)?;
    tauri::async_runtime::spawn_blocking(move || project.operations.context(&project.repository))
        .await
        .map_err(|error| format!("Operation worker failed: {error}"))?
}

#[tauri::command]
pub async fn execute_operation(
    window: tauri::WebviewWindow,
    token: String,
    request: OperationRequest,
    on_progress: Channel<OperationProgress>,
) -> Result<OperationResult, String> {
    let project = crate::project_windows::resolve(&window)?;
    let app = window.app_handle().clone();
    let progress: Progress = Arc::new(move |message| {
        let _ = on_progress.send(OperationProgress { message });
    });
    let changed_project = Arc::clone(&project);
    let result = tauri::async_runtime::spawn_blocking(move || {
        project.operations.execute_with_files(
            &project.repository,
            &token,
            &request,
            &progress,
            &project.files,
        )
    })
    .await
    .map_err(|error| format!("Operation worker failed: {error}"));
    let _ = crate::project_windows::repository_changed(&app, &changed_project.repository);
    result?
}

#[tauri::command]
pub async fn repository_state(window: tauri::WebviewWindow) -> Result<RepositoryState, String> {
    let project = crate::project_windows::resolve(&window)?;
    tauri::async_runtime::spawn_blocking(move || context::repository_state(&project.repository))
        .await
        .map_err(|error| format!("Repository state worker failed: {error}"))?
}

#[tauri::command]
pub fn cancel_operation(window: tauri::WebviewWindow, token: String) -> Result<bool, String> {
    crate::project_windows::resolve(&window)?
        .operations
        .cancel(&token)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_prevents_queued_mutations_and_busy_operations_prevent_closing() {
        let state = OperationsState::default();
        let mutation = state.mutation_guard().unwrap();
        assert!(!state.prepare_close());
        drop(mutation);
        assert!(state.prepare_close());
        assert!(state.mutation_guard().is_err());
        state.cancel_close();
        assert!(state.mutation_guard().is_ok());
    }

    #[test]
    fn project_operation_tokens_and_mutation_locks_are_isolated() {
        let first = OperationsState::default();
        let second = OperationsState::default();
        let first_mutation = first.mutation_guard().unwrap();
        assert!(second.mutation_guard().is_ok());
        *first.active.lock().unwrap() =
            Some(("first".into(), Arc::new(runner::Cancellation::default())));
        assert!(!second.cancel("first").unwrap());
        drop(first_mutation);
    }

    #[test]
    fn linked_worktree_closing_and_cancellation_stay_local() {
        let shared_mutation = Arc::new(Mutex::new(()));
        let first = OperationsState {
            shared_mutation: Arc::clone(&shared_mutation),
            ..OperationsState::default()
        };
        let second = OperationsState {
            shared_mutation,
            ..OperationsState::default()
        };
        let first_mutation = first.mutation_guard().unwrap();
        assert!(second.shared_mutation.try_lock().is_err());
        assert!(!first.prepare_close());
        assert!(second.prepare_close());
        *first.active.lock().unwrap() =
            Some(("first".into(), Arc::new(runner::Cancellation::default())));
        assert!(!second.cancel("first").unwrap());
        drop(first_mutation);
        assert!(second.mutation_guard().is_err());
        second.cancel_close();
        assert!(second.mutation_guard().is_ok());
    }

    #[test]
    fn cancellation_requires_current_token() {
        let state = OperationsState::default();
        *state.active.lock().unwrap() = Some((
            "current".to_string(),
            Arc::new(runner::Cancellation::default()),
        ));
        assert!(!state.cancel("old").unwrap());
        assert!(state.cancel("current").unwrap());
        drop(ActiveOperation(&state));
        assert!(!state.cancel("current").unwrap());
        *state.active.lock().unwrap() = Some((
            "next".to_string(),
            Arc::new(runner::Cancellation::default()),
        ));
        assert!(!state.cancel("current").unwrap());
    }
}
