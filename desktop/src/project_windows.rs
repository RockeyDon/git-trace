use crate::commands::CommandsState;
use crate::file_status::FileStatusState;
use crate::operations::OperationsState;
use crate::project_library::LibraryState;
use crate::repository::Repository;
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, WebviewWindow};

pub struct ProjectRuntime {
    pub repository: Repository,
    pub files: FileStatusState,
    pub operations: OperationsState,
    pub commands: CommandsState,
}

struct ProjectWindow {
    id: String,
    name: String,
    runtime: Arc<ProjectRuntime>,
}

#[derive(Default)]
pub struct ProjectWindows {
    windows: Mutex<HashMap<String, ProjectWindow>>,
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WindowContext {
    Browser,
    Project {
        id: String,
        name: String,
        path: String,
    },
}

impl ProjectWindow {
    fn context(&self) -> WindowContext {
        WindowContext::Project {
            id: self.id.clone(),
            name: self.name.clone(),
            path: self.runtime.repository.root.to_string_lossy().into_owned(),
        }
    }
}

impl ProjectWindows {
    pub fn runtime(&self, label: &str) -> Result<Arc<ProjectRuntime>, String> {
        self.windows
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?
            .get(label)
            .map(|entry| Arc::clone(&entry.runtime))
            .ok_or_else(|| "This window has no project context.".to_string())
    }

    pub fn rename(&self, app: &tauri::AppHandle, id: &str, _name: &str) -> Result<(), String> {
        let mut windows = self
            .windows
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?;
        if !windows.values().any(|entry| entry.id == id) {
            return Ok(());
        }
        let project = app.state::<LibraryState>().get_project(id)?;
        for (label, entry) in windows.iter_mut().filter(|(_, entry)| entry.id == id) {
            entry.name = project.name.clone();
            if let Some(window) = app.get_webview_window(label) {
                window
                    .set_title(&format!("{} — GitTrace", entry.name))
                    .map_err(|error| error.to_string())?;
                window
                    .emit("project-context-changed", entry.context())
                    .map_err(|error| error.to_string())?;
            }
        }
        Ok(())
    }

    pub fn close_requested(&self, window: &tauri::Window, api: &tauri::CloseRequestApi) {
        let Ok(windows) = self.windows.lock() else {
            api.prevent_close();
            return;
        };
        if let Some(entry) = windows.get(window.label()) {
            if !entry.runtime.operations.prepare_close() {
                api.prevent_close();
                let _ = window.emit(
                    "project-close-blocked",
                    "Git 操作正在执行，请等待完成后再关闭项目窗口。",
                );
            }
        }
    }

    pub fn destroyed(&self, label: &str) {
        if let Ok(mut windows) = self.windows.lock() {
            if let Some(entry) = windows.remove(label) {
                entry.runtime.commands.shutdown();
            }
        }
    }

    pub fn shutdown(&self) {
        if let Ok(windows) = self.windows.lock() {
            for entry in windows.values() {
                entry.runtime.commands.shutdown();
            }
        }
    }

    pub fn prepare_exit(&self) -> bool {
        let Ok(windows) = self.windows.lock() else {
            return false;
        };
        let mut prepared: Vec<&OperationsState> = Vec::new();
        for entry in windows.values() {
            if !entry.runtime.operations.prepare_close() {
                for operations in prepared {
                    operations.cancel_close();
                }
                return false;
            }
            prepared.push(&entry.runtime.operations);
        }
        true
    }
}

pub fn resolve(window: &WebviewWindow) -> Result<Arc<ProjectRuntime>, String> {
    window.state::<ProjectWindows>().runtime(window.label())
}

pub fn rename_project(app: &tauri::AppHandle, id: &str, name: &str) -> Result<(), String> {
    app.state::<ProjectWindows>().rename(app, id, name)
}

fn discover_saved_project(path: &std::path::Path) -> Result<Repository, String> {
    let canonical = path
        .canonicalize()
        .map_err(|error| format!("无法访问项目目录：{error}"))?;
    let repository = Repository::discover(&canonical)?;
    if repository.root != canonical {
        return Err("原仓库路径身份发生变化，请重新添加项目。".into());
    }
    Ok(repository)
}

pub(crate) fn repository_changed(
    app: &tauri::AppHandle,
    repository: &Repository,
) -> Result<(), String> {
    let common = crate::repository_locks::common_directory(repository)?;
    let shared = crate::repository_locks::for_repository(repository)?;
    let registry = app.state::<ProjectWindows>();
    let windows = registry
        .windows
        .lock()
        .map_err(|_| "项目窗口状态不可用。")?;
    for (label, entry) in windows.iter() {
        let candidate = crate::repository_locks::for_repository(&entry.runtime.repository);
        if candidate
            .as_ref()
            .is_ok_and(|candidate| Arc::ptr_eq(candidate, &shared))
        {
            app.emit_to(label, "repository-shared-changed", ())
                .map_err(|error| {
                    format!("仓库已更新，窗口通知失败（{}）：{error}", common.display())
                })?;
        }
    }
    app.emit_to("main", "project-library-changed", ())
        .map_err(|error| error.to_string())
}

pub(crate) fn close_worktree(app: &tauri::AppHandle, path: &std::path::Path) -> Result<(), String> {
    let registry = app.state::<ProjectWindows>();
    let mut windows = registry
        .windows
        .lock()
        .map_err(|_| "项目窗口状态不可用。")?;
    let label = windows
        .iter()
        .find(|(_, entry)| entry.runtime.repository.root == path)
        .map(|(label, _)| label.clone());
    let Some(label) = label else {
        return Ok(());
    };
    let entry = windows.get(&label).ok_or("项目窗口已关闭。")?;
    if !entry.runtime.operations.prepare_close() {
        return Err("Git 操作正在执行，请等待完成后再删除 worktree。".into());
    }
    entry.runtime.commands.shutdown();
    let window = app.get_webview_window(&label);
    drop(windows);
    if let Some(window) = window {
        if let Err(error) = window.destroy() {
            if let Ok(windows) = registry.windows.lock() {
                if let Some(entry) = windows.get(&label) {
                    entry.runtime.operations.cancel_close();
                }
            }
            return Err(format!("无法关闭 worktree 窗口：{error}"));
        }
    }
    windows = registry
        .windows
        .lock()
        .map_err(|_| "项目窗口状态不可用。")?;
    windows.remove(&label);
    Ok(())
}

#[tauri::command]
pub fn window_context(window: WebviewWindow) -> Result<WindowContext, String> {
    if window.label() == "main" {
        return Ok(WindowContext::Browser);
    }
    window
        .state::<ProjectWindows>()
        .windows
        .lock()
        .map_err(|_| "Project windows are unavailable.".to_string())?
        .get(window.label())
        .map(ProjectWindow::context)
        .ok_or_else(|| "This window has no project context.".to_string())
}

#[tauri::command]
pub async fn project_open(window: WebviewWindow, id: String) -> Result<WindowContext, String> {
    tauri::async_runtime::spawn_blocking(move || open_project_window(window, id))
        .await
        .map_err(|error| format!("Project worker failed: {error}"))?
}

fn open_project_window(window: WebviewWindow, id: String) -> Result<WindowContext, String> {
    let app = window.app_handle().clone();
    let project = app.state::<LibraryState>().get_project(&id)?;
    let path = PathBuf::from(&project.path);
    let repository = discover_saved_project(&path)?;
    let shared = crate::repository_locks::for_repository(&repository)?;
    let _opening = shared.lock().map_err(|_| "仓库操作锁不可用。")?;
    let repository = discover_saved_project(&repository.root)?;
    let operations = OperationsState::for_repository(&repository)?.with_identity(
        app.state::<crate::identity::IdentityStore>()
            .inner()
            .clone(),
    );
    let state = app.state::<ProjectWindows>();
    let mut windows = state
        .windows
        .lock()
        .map_err(|_| "Project windows are unavailable.".to_string())?;
    // Resolve again after filesystem work so concurrent rename/delete cannot restore stale records.
    let project = app.state::<LibraryState>().get_project(&id)?;
    if let Some((label, entry)) = windows
        .iter_mut()
        .find(|(_, entry)| entry.runtime.repository.root == repository.root)
    {
        entry.id = project.id;
        entry.name = project.name;
        let context = entry.context();
        if let Some(existing) = app.get_webview_window(label) {
            existing
                .set_title(&format!("{} — GitTrace", entry.name))
                .map_err(|error| error.to_string())?;
            existing
                .emit("project-context-changed", context.clone())
                .map_err(|error| error.to_string())?;
            existing.unminimize().map_err(|error| error.to_string())?;
            // A second open can arrive while the first document is still loading invisibly.
            if existing.is_visible().map_err(|error| error.to_string())? {
                existing.set_focus().map_err(|error| error.to_string())?;
            }
            return Ok(context);
        }
        return Err("The project window is closing. Try again.".to_string());
    }
    let label = format!("project-{}", uuid::Uuid::new_v4());
    let entry = ProjectWindow {
        id: project.id,
        name: project.name,
        runtime: Arc::new(ProjectRuntime {
            repository,
            files: FileStatusState::default(),
            operations,
            commands: CommandsState::default(),
        }),
    };
    let title = format!("{} — GitTrace", entry.name);
    windows.insert(label.clone(), entry);
    drop(windows);
    let result = crate::theme::window_builder(&app, &label)
        .title(title)
        .inner_size(1360.0, 880.0)
        .min_inner_size(900.0, 580.0)
        .build();
    match result {
        Ok(created) => {
            // A rename can finish while WebKit is being created; apply the latest registered context.
            let windows = state
                .windows
                .lock()
                .map_err(|_| "Project windows are unavailable.".to_string())?;
            let entry = windows
                .get(&label)
                .ok_or("The project window closed during creation.")?;
            let context = entry.context();
            created
                .set_title(&format!("{} — GitTrace", entry.name))
                .map_err(|error| error.to_string())?;
            created
                .emit("project-context-changed", context.clone())
                .map_err(|error| error.to_string())?;
            Ok(context)
        }
        Err(error) => {
            state.destroyed(&label);
            Err(format!("Could not open project window: {error}"))
        }
    }
}

#[tauri::command]
pub fn show_project_browser(app: tauri::AppHandle) -> Result<(), String> {
    let window = match app.get_webview_window("main") {
        Some(window) => window,
        None => return create_project_browser(&app),
    };
    window.unminimize().map_err(|error| error.to_string())?;
    if window.is_visible().map_err(|error| error.to_string())? {
        window.set_focus().map_err(|error| error.to_string())?;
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

    struct TestProject {
        root: PathBuf,
        runtime: Arc<ProjectRuntime>,
    }

    impl TestProject {
        fn new(name: &str) -> Self {
            let root =
                std::env::temp_dir().join(format!("gittrace-window-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&root).unwrap();
            let output = std::process::Command::new("git")
                .args(["init", "--quiet", "--initial-branch=main"])
                .arg(&root)
                .output()
                .unwrap();
            assert!(output.status.success());
            std::fs::write(root.join("file.txt"), name).unwrap();
            let runtime = Arc::new(ProjectRuntime {
                repository: Repository { root: root.clone() },
                files: FileStatusState::default(),
                operations: OperationsState::default(),
                commands: CommandsState::default(),
            });
            Self { root, runtime }
        }
    }

    impl Drop for TestProject {
        fn drop(&mut self) {
            self.runtime.commands.shutdown();
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn browser_has_no_runtime_and_project_registration_keeps_state_isolated() {
        let first = TestProject::new("first");
        let second = TestProject::new("second");
        let registry = ProjectWindows::default();
        {
            let mut windows = registry.windows.lock().unwrap();
            for (label, project) in [("project-first", &first), ("project-second", &second)] {
                windows.insert(
                    label.into(),
                    ProjectWindow {
                        id: label.into(),
                        name: label.into(),
                        runtime: Arc::clone(&project.runtime),
                    },
                );
            }
        }
        assert!(registry.runtime("main").is_err());
        assert!(Arc::ptr_eq(
            &registry.runtime("project-first").unwrap(),
            &first.runtime
        ));
        assert!(!Arc::ptr_eq(
            &registry.runtime("project-first").unwrap(),
            &registry.runtime("project-second").unwrap()
        ));
        let first_status =
            serde_json::to_value(first.runtime.files.load(&first.runtime.repository).unwrap())
                .unwrap();
        let snapshot = first_status["snapshotId"].as_str().unwrap();
        let entry = first_status["entries"][0]["id"].as_str().unwrap();
        assert!(second
            .runtime
            .files
            .diff(&second.runtime.repository, snapshot, entry)
            .is_err());
        second
            .runtime
            .files
            .load(&second.runtime.repository)
            .unwrap();
        let first_diff = first
            .runtime
            .files
            .diff(&first.runtime.repository, snapshot, entry)
            .unwrap();
        assert!(first_diff.text.contains("first"));
        assert!(!first_diff.text.contains("second"));
        let guard = first.runtime.operations.mutation_guard().unwrap();
        assert!(!registry.prepare_exit());
        assert!(second.runtime.operations.mutation_guard().is_ok());
        drop(guard);
        registry.destroyed("project-first");
        assert!(registry.runtime("project-first").is_err());
        assert!(registry.runtime("project-second").is_ok());
        assert!(second.runtime.operations.mutation_guard().is_ok());
    }

    #[test]
    fn exiting_prevents_new_mutations_for_all_project_runtimes() {
        let project = TestProject::new("first");
        let registry = ProjectWindows::default();
        registry.windows.lock().unwrap().insert(
            "project-one".into(),
            ProjectWindow {
                id: "one".into(),
                name: "One".into(),
                runtime: Arc::clone(&project.runtime),
            },
        );
        assert!(registry.prepare_exit());
        assert!(project.runtime.operations.mutation_guard().is_err());
    }

    #[test]
    fn saved_project_cannot_silently_resolve_to_a_parent_repository() {
        let project = TestProject::new("outer");
        let nested = project.root.join("nested");
        std::fs::create_dir(&nested).unwrap();
        assert!(discover_saved_project(&project.root).is_ok());
        assert_eq!(
            discover_saved_project(&nested).err().as_deref(),
            Some("原仓库路径身份发生变化，请重新添加项目。")
        );
    }
}
