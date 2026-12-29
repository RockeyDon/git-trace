use crate::commands::CommandsState;
use crate::file_status::FileStatusState;
use crate::operations::OperationsState;
use crate::project_library::{LastSession, LibraryState, SavedProject};
use crate::repository::Repository;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, WebviewWindow};

pub struct ProjectRuntime {
    pub repository: Repository,
    pub files: FileStatusState,
    pub operations: OperationsState,
    pub commands: CommandsState,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectContext {
    pub runtime_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub name: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

struct ProjectEntry {
    context: ProjectContext,
    runtime: Option<Arc<ProjectRuntime>>,
}

struct CloseTransaction {
    token: String,
    runtime_ids: Vec<String>,
    exiting: bool,
}

#[derive(Default)]
struct Registry {
    entries: HashMap<String, ProjectEntry>,
    transaction: Option<CloseTransaction>,
    startup: Option<SessionContext>,
}

#[derive(Default)]
pub struct ProjectWindows {
    registry: Mutex<Registry>,
    exit_committed: AtomicBool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionContext {
    projects: Vec<ProjectContext>,
    active: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosePreparation {
    token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    blocked_runtime_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    terminal_busy: Vec<String>,
}

impl ProjectWindows {
    pub fn runtime(&self, runtime_id: &str) -> Result<Arc<ProjectRuntime>, String> {
        let registry = self.registry.lock().map_err(|_| "项目运行时状态不可用。")?;
        let entry = registry.entries.get(runtime_id).ok_or("项目已关闭。")?;
        entry.runtime.clone().ok_or_else(|| {
            entry
                .context
                .error
                .clone()
                .unwrap_or_else(|| "项目不可用。".into())
        })
    }

    pub fn exit_committed(&self) -> bool {
        self.exit_committed.load(Ordering::Acquire)
    }

    pub fn close_requested(&self, window: &tauri::Window, api: &tauri::CloseRequestApi) {
        if !self.exit_committed() {
            api.prevent_close();
            let _ = window.emit("application-exit-requested", ());
        }
    }

    pub fn shutdown(&self) {
        if let Ok(registry) = self.registry.lock() {
            for runtime in registry
                .entries
                .values()
                .filter_map(|entry| entry.runtime.as_ref())
            {
                runtime.commands.shutdown();
            }
        }
    }

    fn prepare(&self, runtime_ids: Option<Vec<String>>) -> Result<ClosePreparation, String> {
        let mut registry = self.registry.lock().map_err(|_| "项目运行时状态不可用。")?;
        if registry.transaction.is_some() {
            return Err("已有关闭确认正在进行。".into());
        }
        let exiting = runtime_ids.is_none();
        let runtime_ids = runtime_ids.unwrap_or_else(|| registry.entries.keys().cloned().collect());
        let mut seen = HashSet::new();
        for id in &runtime_ids {
            if !seen.insert(id) || !registry.entries.contains_key(id) {
                return Err("关闭列表包含重复或已关闭的项目。".into());
            }
        }
        let mut prepared: Vec<Arc<ProjectRuntime>> = Vec::new();
        let mut terminal_busy = Vec::new();
        for id in &runtime_ids {
            let Some(runtime) = registry.entries[id].runtime.as_ref() else {
                continue;
            };
            if !runtime.operations.prepare_close() {
                for runtime in &prepared {
                    runtime.operations.cancel_close();
                    runtime.commands.cancel_close();
                }
                return Ok(ClosePreparation {
                    token: None,
                    blocked_runtime_id: Some(id.clone()),
                    reason: Some("Git 操作正在执行，请等待完成后再关闭项目。".into()),
                    terminal_busy: Vec::new(),
                });
            }
            match runtime.commands.prepare_close() {
                Ok(busy) => {
                    if busy {
                        terminal_busy.push(id.clone());
                    }
                }
                Err(error) => {
                    runtime.operations.cancel_close();
                    for runtime in &prepared {
                        runtime.operations.cancel_close();
                        runtime.commands.cancel_close();
                    }
                    return Err(error);
                }
            }
            prepared.push(Arc::clone(runtime));
        }
        let token = uuid::Uuid::new_v4().to_string();
        registry.transaction = Some(CloseTransaction {
            token: token.clone(),
            runtime_ids,
            exiting,
        });
        Ok(ClosePreparation {
            token: Some(token),
            blocked_runtime_id: None,
            reason: None,
            terminal_busy,
        })
    }

    pub(crate) fn cancel(&self, token: &str) -> Result<(), String> {
        let mut registry = self.registry.lock().map_err(|_| "项目运行时状态不可用。")?;
        let transaction = registry
            .transaction
            .as_ref()
            .filter(|transaction| transaction.token == token)
            .ok_or("关闭确认已失效。")?;
        for id in &transaction.runtime_ids {
            if let Some(runtime) = registry
                .entries
                .get(id)
                .and_then(|entry| entry.runtime.as_ref())
            {
                runtime.operations.cancel_close();
                runtime.commands.cancel_close();
            }
        }
        registry.transaction = None;
        Ok(())
    }

    fn remove_worktree<T>(
        &self,
        path: &Path,
        token: Option<&str>,
        remove: impl FnOnce() -> Result<T, String>,
    ) -> Result<(T, Option<String>), String> {
        let mut registry = self.registry.lock().map_err(|_| "项目运行时状态不可用。")?;
        let id = registry
            .entries
            .iter()
            .find(|(_, entry)| Path::new(&entry.context.path) == path)
            .map(|(id, _)| id.clone());
        match (&id, token, &registry.transaction) {
            (None, None, None) => {}
            (Some(id), Some(token), Some(transaction))
                if !transaction.exiting
                    && transaction.token == token
                    && transaction.runtime_ids.len() == 1
                    && transaction.runtime_ids[0] == *id => {}
            _ => return Err("请先确认关闭该 worktree 的项目标签，再删除 worktree。".into()),
        }
        let result = remove();
        if result.is_err() {
            if let Some(runtime) = id
                .as_ref()
                .and_then(|id| registry.entries[id].runtime.as_ref())
            {
                runtime.operations.cancel_close();
                runtime.commands.cancel_close();
            }
            registry.transaction = None;
            return result.map(|value| (value, None));
        }
        if let Some(entry) = id.as_ref().and_then(|id| registry.entries.remove(id)) {
            if let Some(runtime) = entry.runtime {
                runtime.commands.shutdown();
            }
        }
        registry.transaction = None;
        result.map(|value| (value, id))
    }
}

pub fn resolve(window: &WebviewWindow, runtime_id: &str) -> Result<Arc<ProjectRuntime>, String> {
    window.state::<ProjectWindows>().runtime(runtime_id)
}

pub fn rename_project(app: &tauri::AppHandle, id: &str, _name: &str) -> Result<(), String> {
    let library = app.state::<LibraryState>().load()?;
    let name = &library
        .entries
        .iter()
        .find(|entry| entry.id == id)
        .ok_or("项目记录已不存在。")?
        .name;
    let state = app.state::<ProjectWindows>();
    let mut registry = state
        .registry
        .lock()
        .map_err(|_| "项目运行时状态不可用。")?;
    for entry in registry
        .entries
        .values_mut()
        .filter(|entry| entry.context.id.as_deref() == Some(id))
    {
        entry.context.name = name.clone();
        app.emit_to("main", "project-context-changed", entry.context.clone())
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn discover_saved_project(path: &Path) -> Result<Repository, String> {
    let canonical = path
        .canonicalize()
        .map_err(|error| format!("无法访问项目目录：{error}"))?;
    let repository = Repository::discover(&canonical)?;
    if repository.root != canonical {
        return Err("原仓库路径身份发生变化，请重新添加项目。".into());
    }
    Ok(repository)
}

fn open_entry(
    registry: &mut Registry,
    identity: Option<crate::identity::IdentityStore>,
    id: Option<String>,
    name: String,
    path: String,
) -> Result<ProjectContext, String> {
    if registry
        .transaction
        .as_ref()
        .is_some_and(|transaction| transaction.exiting)
    {
        return Err("应用正在退出。".into());
    }
    let discovered = discover_saved_project(Path::new(&path));
    let normalized = discovered
        .as_ref()
        .map(|repository| repository.root.to_string_lossy().into_owned())
        .unwrap_or(path);
    let discovered = discovered.and_then(|repository| {
        let mut operations = OperationsState::for_repository(&repository)?;
        if let Some(identity) = identity {
            operations = operations.with_identity(identity);
        }
        Ok(ProjectRuntime {
            repository,
            files: FileStatusState::default(),
            operations,
            commands: CommandsState::default(),
        })
    });
    let existing_id = registry
        .entries
        .iter()
        .find(|(_, entry)| entry.context.path == normalized)
        .map(|(id, _)| id.clone());
    if let Some(existing_id) = existing_id {
        if registry
            .transaction
            .as_ref()
            .is_some_and(|transaction| transaction.runtime_ids.contains(&existing_id))
        {
            return Err("项目正在关闭。".into());
        }
        let existing = registry
            .entries
            .get_mut(&existing_id)
            .expect("located runtime");
        if id.is_some() {
            existing.context.id = id;
        }
        if existing.runtime.is_none() {
            match discovered {
                Ok(runtime) => {
                    existing.runtime = Some(Arc::new(runtime));
                    existing.context.error = None;
                }
                Err(error) => existing.context.error = Some(error),
            }
        }
        return Ok(existing.context.clone());
    }
    let (runtime, error) = match discovered {
        Ok(runtime) => (Some(Arc::new(runtime)), None),
        Err(error) => (None, Some(error)),
    };
    let context = ProjectContext {
        runtime_id: uuid::Uuid::new_v4().to_string(),
        id,
        name,
        path: normalized,
        error,
    };
    registry.entries.insert(
        context.runtime_id.clone(),
        ProjectEntry {
            context: context.clone(),
            runtime,
        },
    );
    Ok(context)
}

pub(crate) fn repository_changed(
    app: &tauri::AppHandle,
    repository: &Repository,
) -> Result<(), String> {
    let shared = crate::repository_locks::for_repository(repository)?;
    let state = app.state::<ProjectWindows>();
    let registry = state
        .registry
        .lock()
        .map_err(|_| "项目运行时状态不可用。")?;
    for entry in registry.entries.values() {
        let Some(runtime) = entry.runtime.as_ref() else {
            continue;
        };
        if crate::repository_locks::for_repository(&runtime.repository)
            .as_ref()
            .is_ok_and(|candidate| Arc::ptr_eq(candidate, &shared))
        {
            app.emit_to(
                "main",
                "repository-shared-changed",
                serde_json::json!({"runtimeId": entry.context.runtime_id}),
            )
            .map_err(|error| error.to_string())?;
        }
    }
    app.emit_to("main", "project-library-changed", ())
        .map_err(|error| error.to_string())
}

pub(crate) fn remove_worktree<T>(
    app: &tauri::AppHandle,
    path: &Path,
    token: Option<&str>,
    remove: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let (result, id) = app
        .state::<ProjectWindows>()
        .remove_worktree(path, token, remove)?;
    if let Some(id) = id {
        let _ = app.emit_to(
            "main",
            "project-closed",
            serde_json::json!({"runtimeId": id}),
        );
    }
    Ok(result)
}

#[tauri::command]
pub fn session_load(app: tauri::AppHandle) -> Result<SessionContext, String> {
    let state = app.state::<ProjectWindows>();
    let mut registry = state
        .registry
        .lock()
        .map_err(|_| "项目运行时状态不可用。")?;
    if let Some(startup) = &registry.startup {
        return Ok(startup.clone());
    }
    let library = app.state::<LibraryState>();
    let saved = library.consume_session()?;
    let records = library.load()?.entries;
    let mut projects = Vec::new();
    let mut active = "library".to_string();
    if let Some(session) = saved {
        for saved in session.projects {
            let id = records
                .iter()
                .filter(|entry| entry.path.as_deref() == Some(saved.path.as_str()))
                .find(|entry| saved.library_id.as_deref().is_none_or(|id| entry.id == id))
                .or_else(|| {
                    records
                        .iter()
                        .find(|entry| entry.path.as_deref() == Some(saved.path.as_str()))
                })
                .map(|entry| entry.id.clone());
            let context = open_entry(
                &mut registry,
                Some(
                    app.state::<crate::identity::IdentityStore>()
                        .inner()
                        .clone(),
                ),
                id,
                saved.name,
                saved.path.clone(),
            )?;
            if session.active == saved.path {
                active = context.runtime_id.clone();
            }
            if !projects
                .iter()
                .any(|entry: &ProjectContext| entry.runtime_id == context.runtime_id)
            {
                projects.push(context);
            }
        }
    }
    let context = SessionContext { projects, active };
    registry.startup = Some(context.clone());
    Ok(context)
}

#[tauri::command]
pub fn project_open(app: tauri::AppHandle, id: String) -> Result<ProjectContext, String> {
    let project = app.state::<LibraryState>().get_project(&id)?;
    let context = project_reopen_inner(&app, Some(id), project.name, project.path)?;
    app.emit_to("main", "project-opened", context.clone())
        .map_err(|error| error.to_string())?;
    Ok(context)
}

fn project_reopen_inner(
    app: &tauri::AppHandle,
    id: Option<String>,
    name: String,
    path: String,
) -> Result<ProjectContext, String> {
    if !Path::new(&path).is_absolute() {
        return Err("项目路径必须是绝对路径。".into());
    }
    let state = app.state::<ProjectWindows>();
    let mut registry = state
        .registry
        .lock()
        .map_err(|_| "项目运行时状态不可用。")?;
    open_entry(
        &mut registry,
        Some(
            app.state::<crate::identity::IdentityStore>()
                .inner()
                .clone(),
        ),
        id,
        name,
        path,
    )
}

#[tauri::command]
pub fn project_reopen(
    app: tauri::AppHandle,
    path: String,
    name: String,
) -> Result<ProjectContext, String> {
    let id = app
        .state::<LibraryState>()
        .load()?
        .entries
        .iter()
        .find(|entry| entry.path.as_deref() == Some(&path))
        .map(|entry| entry.id.clone());
    project_reopen_inner(&app, id, name, path)
}

#[tauri::command]
pub fn project_close_prepare(
    app: tauri::AppHandle,
    runtime_ids: Vec<String>,
) -> Result<ClosePreparation, String> {
    app.state::<ProjectWindows>().prepare(Some(runtime_ids))
}

#[tauri::command]
pub fn project_close_cancel(app: tauri::AppHandle, token: String) -> Result<(), String> {
    app.state::<ProjectWindows>().cancel(&token)
}

#[tauri::command]
pub fn project_close_commit(app: tauri::AppHandle, token: String) -> Result<(), String> {
    let state = app.state::<ProjectWindows>();
    let mut registry = state
        .registry
        .lock()
        .map_err(|_| "项目运行时状态不可用。")?;
    let transaction = registry
        .transaction
        .as_ref()
        .filter(|transaction| transaction.token == token && !transaction.exiting)
        .ok_or("关闭确认已失效。")?;
    let ids = transaction.runtime_ids.clone();
    for id in ids {
        if let Some(entry) = registry.entries.remove(&id) {
            if let Some(runtime) = entry.runtime {
                runtime.commands.shutdown();
            }
        }
    }
    registry.transaction = None;
    Ok(())
}

#[tauri::command]
pub fn application_exit_prepare(app: tauri::AppHandle) -> Result<ClosePreparation, String> {
    app.state::<ProjectWindows>().prepare(None)
}

#[tauri::command]
pub fn application_exit_commit(
    app: tauri::AppHandle,
    token: String,
    runtime_ids: Vec<String>,
    active: String,
) -> Result<(), String> {
    let state = app.state::<ProjectWindows>();
    let mut registry = state
        .registry
        .lock()
        .map_err(|_| "项目运行时状态不可用。")?;
    let transaction = registry
        .transaction
        .as_ref()
        .filter(|transaction| transaction.token == token && transaction.exiting)
        .ok_or("退出确认已失效。")?;
    let provided: HashSet<_> = runtime_ids.iter().collect();
    let expected: HashSet<_> = transaction.runtime_ids.iter().collect();
    if provided.len() != runtime_ids.len() || provided != expected {
        return Err("退出项目列表已变化，请重新确认。".into());
    }
    if active != "library" && !registry.entries.contains_key(&active) {
        return Err("活动项目已不存在。".into());
    }
    let active = registry
        .entries
        .get(&active)
        .map(|entry| entry.context.path.clone())
        .unwrap_or_else(|| "library".into());
    let projects = runtime_ids
        .iter()
        .map(|id| {
            let context = &registry.entries[id].context;
            SavedProject {
                name: context.name.clone(),
                path: context.path.clone(),
                library_id: context.id.clone(),
            }
        })
        .collect();
    app.state::<LibraryState>()
        .save_session(LastSession { projects, active })?;
    state.exit_committed.store(true, Ordering::Release);
    for entry in registry.entries.values() {
        if let Some(runtime) = &entry.runtime {
            runtime.commands.shutdown();
        }
    }
    registry.transaction = None;
    drop(registry);
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub fn window_context() -> serde_json::Value {
    serde_json::json!({"kind": "browser"})
}

#[tauri::command]
pub fn show_project_browser(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        window.unminimize().map_err(|error| error.to_string())?;
        window.set_focus().map_err(|error| error.to_string())?;
        window
            .emit("application-show-library", ())
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub fn create_project_browser(app: &tauri::AppHandle) -> Result<(), String> {
    crate::theme::window_builder(app, "main")
        .title("GitTrace")
        .inner_size(1000.0, 720.0)
        .min_inner_size(720.0, 480.0)
        .build()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_entry(registry: &mut Registry, name: &str) -> ProjectContext {
        let root = std::env::temp_dir().join(format!("gittrace-runtime-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let status = std::process::Command::new("git")
            .args(["init", "--quiet"])
            .arg(&root)
            .status()
            .unwrap();
        assert!(status.success());
        open_entry(
            registry,
            None,
            None,
            name.into(),
            root.to_string_lossy().into_owned(),
        )
        .unwrap()
    }

    #[test]
    fn reuses_worktree_and_keeps_other_runtime_separate() {
        let mut registry = Registry::default();
        let first = test_entry(&mut registry, "one");
        let second = test_entry(&mut registry, "two");
        let again = open_entry(
            &mut registry,
            None,
            None,
            "renamed".into(),
            first.path.clone(),
        )
        .unwrap();
        assert_eq!(first.runtime_id, again.runtime_id);
        assert_ne!(first.runtime_id, second.runtime_id);
        std::fs::remove_dir_all(first.path).unwrap();
        std::fs::remove_dir_all(second.path).unwrap();
    }

    #[test]
    fn cancel_releases_all_runtime_reservations() {
        let state = ProjectWindows::default();
        let project = test_entry(&mut state.registry.lock().unwrap(), "one");
        let runtime = state.runtime(&project.runtime_id).unwrap();
        let prepared = state
            .prepare(Some(vec![project.runtime_id.clone()]))
            .unwrap();
        assert!(runtime.operations.mutation_guard().is_err());
        state.cancel(prepared.token.as_ref().unwrap()).unwrap();
        assert!(runtime.operations.mutation_guard().is_ok());
        std::fs::remove_dir_all(project.path).unwrap();
    }

    #[test]
    fn failed_prepare_rolls_back_earlier_runtime() {
        let state = ProjectWindows::default();
        let mut registry = state.registry.lock().unwrap();
        let first = test_entry(&mut registry, "one");
        let second = test_entry(&mut registry, "two");
        drop(registry);
        let one = state.runtime(&first.runtime_id).unwrap();
        let two = state.runtime(&second.runtime_id).unwrap();
        let guard = two.operations.mutation_guard().unwrap();
        let result = state
            .prepare(Some(vec![first.runtime_id, second.runtime_id]))
            .unwrap();
        assert!(result.token.is_none());
        assert!(one.operations.mutation_guard().is_ok());
        drop(guard);
        std::fs::remove_dir_all(first.path).unwrap();
        std::fs::remove_dir_all(second.path).unwrap();
    }

    #[test]
    fn missing_path_keeps_error_tab_and_retries_same_identity() {
        let mut registry = Registry::default();
        let path = std::env::temp_dir()
            .join(format!("gittrace-missing-{}", uuid::Uuid::new_v4()))
            .to_string_lossy()
            .into_owned();
        let first = open_entry(&mut registry, None, None, "missing".into(), path.clone()).unwrap();
        assert!(first.error.is_some());
        let second = open_entry(&mut registry, None, None, "missing".into(), path).unwrap();
        assert_eq!(first.runtime_id, second.runtime_id);
    }

    #[test]
    fn error_runtime_cannot_retry_while_reserved_for_close() {
        let state = ProjectWindows::default();
        let path = std::env::temp_dir()
            .join(format!("gittrace-missing-{}", uuid::Uuid::new_v4()))
            .to_string_lossy()
            .into_owned();
        let first = open_entry(
            &mut state.registry.lock().unwrap(),
            None,
            None,
            "missing".into(),
            path.clone(),
        )
        .unwrap();
        let token = state
            .prepare(Some(vec![first.runtime_id.clone()]))
            .unwrap()
            .token
            .unwrap();
        assert!(open_entry(
            &mut state.registry.lock().unwrap(),
            None,
            None,
            "missing".into(),
            path.clone()
        )
        .is_err());
        state.cancel(&token).unwrap();
        let retry = open_entry(
            &mut state.registry.lock().unwrap(),
            None,
            None,
            "missing".into(),
            path,
        )
        .unwrap();
        assert_eq!(first.runtime_id, retry.runtime_id);
    }

    #[test]
    fn worktree_removal_consumes_close_token_only_after_success() {
        let state = ProjectWindows::default();
        let project = test_entry(&mut state.registry.lock().unwrap(), "one");
        let path = Path::new(&project.path);
        let runtime = state.runtime(&project.runtime_id).unwrap();
        assert!(state.remove_worktree(path, None, || Ok(())).is_err());
        let token = state
            .prepare(Some(vec![project.runtime_id.clone()]))
            .unwrap()
            .token
            .unwrap();
        assert!(state
            .remove_worktree(path, Some("wrong"), || Ok(()))
            .is_err());
        assert!(state
            .remove_worktree::<()>(path, Some(&token), || Err("disk error".into()))
            .is_err());
        assert!(state.runtime(&project.runtime_id).is_ok());
        assert!(runtime.operations.mutation_guard().is_ok());
        assert!(state.cancel(&token).is_err());
        let token = state
            .prepare(Some(vec![project.runtime_id.clone()]))
            .unwrap()
            .token
            .unwrap();
        assert!(open_entry(
            &mut state.registry.lock().unwrap(),
            None,
            None,
            "one".into(),
            project.path.clone()
        )
        .is_err());
        let (_, closed) = state
            .remove_worktree(path, Some(&token), || Ok(()))
            .unwrap();
        assert_eq!(closed.as_deref(), Some(project.runtime_id.as_str()));
        assert!(state.runtime(&project.runtime_id).is_err());
        assert!(runtime.operations.mutation_guard().is_err());
        assert!(state
            .remove_worktree(path, Some(&token), || Ok(()))
            .is_err());
        std::fs::remove_dir_all(path).unwrap();
    }
}
