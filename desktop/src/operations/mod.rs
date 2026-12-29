pub mod branches;
mod commits;
pub mod context;
#[cfg(test)]
mod identity_tests;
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

const PROGRESS_BYTE_LIMIT: usize = 256 * 1024;
const PROGRESS_MESSAGE_LIMIT: usize = 1024;
const PROGRESS_LIMIT_MESSAGE: &str = "实时进度输出已达显示上限，操作仍在执行，请等待最终结果。";

#[derive(Default)]
struct ProgressBudget {
    bytes: usize,
    messages: usize,
    stopped: bool,
}

fn bounded_progress(
    send: impl Fn(OperationProgress) -> Result<(), ()> + Send + Sync + 'static,
) -> Progress {
    let budget = Mutex::new(ProgressBudget::default());
    Arc::new(move |message| {
        let Ok(mut budget) = budget.lock() else {
            return;
        };
        if budget.stopped {
            return;
        }
        if budget.messages >= PROGRESS_MESSAGE_LIMIT
            || budget.bytes.saturating_add(message.len()) > PROGRESS_BYTE_LIMIT
        {
            budget.stopped = true;
            let _ = send(OperationProgress {
                message: PROGRESS_LIMIT_MESSAGE.to_string(),
            });
            return;
        }
        let message_bytes = message.len();
        if send(OperationProgress { message }).is_err() {
            budget.stopped = true;
            return;
        }
        budget.messages += 1;
        budget.bytes += message_bytes;
    })
}

#[derive(Default)]
pub struct OperationsState {
    mutation: Mutex<()>,
    shared_mutation: Arc<Mutex<()>>,
    closing: AtomicBool,
    snapshots: Mutex<HashMap<String, (std::path::PathBuf, String)>>,
    order: Mutex<VecDeque<String>>,
    sequence: AtomicU64,
    active: Mutex<Option<(String, Arc<runner::Cancellation>)>>,
    identity: Option<crate::identity::IdentityStore>,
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

    pub fn with_identity(mut self, identity: crate::identity::IdentityStore) -> Self {
        self.identity = Some(identity);
        self
    }

    fn capture(&self, repo: &Repository) -> Result<context::Snapshot, String> {
        let mut snapshot = context::capture(repo)?;
        if let Some(identity) = &self.identity {
            snapshot.fingerprint.push(':');
            match crate::identity::inspect(repo, identity) {
                Ok(state) => {
                    snapshot.fingerprint.push_str(&state.revision);
                    snapshot.context.identity_issue = state.issue;
                    snapshot.context.identity = state.identity;
                }
                Err(error) => {
                    snapshot.fingerprint.push_str("identity-error:");
                    snapshot.fingerprint.push_str(&error);
                    snapshot.context.identity_issue = Some(error);
                }
            }
        }
        Ok(snapshot)
    }

    fn validate_identity(&self, repo: &Repository) -> Result<(), String> {
        if let Some(identity) = &self.identity {
            crate::identity::validate(repo, identity)?;
        }
        Ok(())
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
        snapshots.insert(token.clone(), (repo.root.clone(), snapshot.fingerprint));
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
        self.remember(repo, self.capture(repo)?)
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
        let mut before = self.capture(repo)?;
        before.context.token = token.to_string();
        let Some((path, fingerprint)) = saved else {
            return Ok(OperationResult {
                success: false,
                message: "This operation context expired. Refresh and try again.".to_string(),
                context: self.remember(repo, before)?,
                changed: false,
                stale: Some(true),
                commit_oid: None,
                commit_outcome_uncertain: None,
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
                commit_oid: None,
                commit_outcome_uncertain: None,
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
        if request.kind == OperationKind::Commit {
            return self.execute_commit(repo, request, before, files, progress, cancellation);
        }
        let result = runner::with_cancellation(cancellation, || {
            if requires_identity(request) {
                self.validate_identity(repo)?;
            }
            match request.kind {
                OperationKind::Commit => {
                    unreachable!("Commit is handled before the operation dispatch")
                }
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
                | OperationKind::Abort => {
                    integrate::execute(repo, request, &before.context, progress)
                }
                OperationKind::CreateStash
                | OperationKind::ApplyStash
                | OperationKind::DeleteStash => {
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
                    if resolved.2 == "staged" {
                        self.validate_identity(repo)?;
                    }
                    worktree::execute_resolved(repo, request, &before.context, progress, resolved)
                })(),
            }
        });
        drop(active);
        let success = result.is_ok();
        let message = result.unwrap_or_else(|error| error);
        match self.capture(repo) {
            Ok(after) => {
                let changed = before.fingerprint != after.fingerprint;
                Ok(OperationResult {
                    success,
                    message,
                    context: self.remember(repo, after)?,
                    changed,
                    stale: None,
                    commit_oid: None,
                    commit_outcome_uncertain: None,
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
                commit_oid: None,
                commit_outcome_uncertain: None,
            }),
        }
    }
}

fn requires_identity(request: &OperationRequest) -> bool {
    matches!(
        request.kind,
        OperationKind::Merge
            | OperationKind::Pull
            | OperationKind::Rebase
            | OperationKind::Revert
            | OperationKind::Continue
            | OperationKind::CreateStash
    ) || request.kind == OperationKind::CreateTag && request.annotated
}

#[tauri::command]
pub async fn operation_context(
    window: tauri::WebviewWindow,
    runtime_id: String,
) -> Result<Context, String> {
    let project = crate::project_windows::resolve(&window, &runtime_id)?;
    tauri::async_runtime::spawn_blocking(move || project.operations.context(&project.repository))
        .await
        .map_err(|error| format!("Operation worker failed: {error}"))?
}

#[tauri::command]
pub async fn execute_operation(
    window: tauri::WebviewWindow,
    runtime_id: String,
    token: String,
    request: OperationRequest,
    on_progress: Channel<OperationProgress>,
) -> Result<OperationResult, String> {
    let project = crate::project_windows::resolve(&window, &runtime_id)?;
    let app = window.app_handle().clone();
    let progress = bounded_progress(move |progress| on_progress.send(progress).map_err(|_| ()));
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
pub async fn repository_state(
    window: tauri::WebviewWindow,
    runtime_id: String,
) -> Result<RepositoryState, String> {
    let project = crate::project_windows::resolve(&window, &runtime_id)?;
    tauri::async_runtime::spawn_blocking(move || context::repository_state(&project.repository))
        .await
        .map_err(|error| format!("Repository state worker failed: {error}"))?
}

#[tauri::command]
pub fn cancel_operation(
    window: tauri::WebviewWindow,
    runtime_id: String,
    token: String,
) -> Result<bool, String> {
    crate::project_windows::resolve(&window, &runtime_id)?
        .operations
        .cancel(&token)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_progress_stops_after_byte_limit_with_one_notice() {
        let output = Arc::new(Mutex::new(Vec::new()));
        let received = Arc::clone(&output);
        let progress = bounded_progress(move |event| {
            received.lock().unwrap().push(event.message);
            Ok(())
        });
        progress("x".repeat(PROGRESS_BYTE_LIMIT));
        progress("next".to_string());
        progress("ignored".to_string());

        let output = output.lock().unwrap();
        assert_eq!(output.len(), 2);
        assert_eq!(output[0].len(), PROGRESS_BYTE_LIMIT);
        assert_eq!(output[1], PROGRESS_LIMIT_MESSAGE);
    }

    #[test]
    fn bounded_progress_stops_after_message_limit_with_one_notice() {
        let output = Arc::new(Mutex::new(Vec::new()));
        let received = Arc::clone(&output);
        let progress = bounded_progress(move |event| {
            received.lock().unwrap().push(event.message);
            Ok(())
        });
        for _ in 0..PROGRESS_MESSAGE_LIMIT {
            progress("x".to_string());
        }
        progress("next".to_string());

        let output = output.lock().unwrap();
        assert_eq!(output.len(), PROGRESS_MESSAGE_LIMIT + 1);
        assert_eq!(output.last().unwrap(), PROGRESS_LIMIT_MESSAGE);
    }

    #[test]
    fn bounded_progress_stops_after_send_failure() {
        let attempts = Arc::new(Mutex::new(0));
        let observed = Arc::clone(&attempts);
        let progress = bounded_progress(move |_| {
            *observed.lock().unwrap() += 1;
            Err(())
        });
        progress("first".to_string());
        progress("second".to_string());
        assert_eq!(*attempts.lock().unwrap(), 1);
    }

    #[test]
    fn bounded_progress_serializes_concurrent_senders() {
        let output = Arc::new(Mutex::new(Vec::new()));
        let received = Arc::clone(&output);
        let progress = bounded_progress(move |event| {
            received.lock().unwrap().push(event.message);
            Ok(())
        });
        std::thread::scope(|scope| {
            for _ in 0..4 {
                let progress = Arc::clone(&progress);
                scope.spawn(move || {
                    for _ in 0..PROGRESS_MESSAGE_LIMIT {
                        progress("x".to_string());
                    }
                });
            }
        });
        let output = output.lock().unwrap();
        assert_eq!(output.len(), PROGRESS_MESSAGE_LIMIT + 1);
        assert_eq!(output.last().unwrap(), PROGRESS_LIMIT_MESSAGE);
    }

    #[test]
    fn snapshots_retain_only_validation_metadata_and_expire_old_tokens() {
        let state = OperationsState::default();
        let repository = Repository {
            root: std::path::PathBuf::from("/test/repository"),
        };
        let mut tokens = Vec::new();
        for index in 0..33 {
            let fingerprint = format!("fingerprint-{index}");
            let context = state
                .remember(
                    &repository,
                    context::Snapshot {
                        fingerprint: fingerprint.clone(),
                        context: Context {
                            token: String::new(),
                            head: None,
                            current_branch: None,
                            state: None,
                            conflicts: false,
                            remotes: Vec::new(),
                            identity_issue: None,
                            identity: None,
                            branches: vec![types::Branch {
                                name: "refs/heads/main".into(),
                                oid: "a".repeat(40),
                                upstream: None,
                                worktree: None,
                            }],
                        },
                    },
                )
                .unwrap();
            assert_eq!(context.branches[0].name, "refs/heads/main");
            assert_eq!(
                state.snapshots.lock().unwrap().get(&context.token),
                Some(&(repository.root.clone(), fingerprint))
            );
            tokens.push(context.token);
        }
        let snapshots = state.snapshots.lock().unwrap();
        assert_eq!(snapshots.len(), 32);
        assert!(!snapshots.contains_key(&tokens[0]));
        assert!(tokens[1..]
            .iter()
            .all(|token| snapshots.contains_key(token)));
        assert_eq!(state.order.lock().unwrap().len(), 32);
    }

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
