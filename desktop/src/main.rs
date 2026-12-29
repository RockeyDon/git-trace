mod commands;
mod directory_picker;
mod file_status;
mod history;
mod identity;
mod operations;
mod project_library;
mod project_windows;
mod repository;
mod repository_locks;
mod sidebar;
mod theme;
mod worktree_commands;
mod worktrees;

use file_status::FileStatus;
use history::{CommitDetail, Cursor, History, HistoryFilter, HistoryLocation, HistorySearch};
use project_windows::{ProjectRuntime, ProjectWindows};
use repository::FileDiff;
use sidebar::{LocalBranches, RepositoryInfo, SidebarRef, StashEntry};
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
async fn load_history(
    window: tauri::WebviewWindow,
    runtime_id: String,
    cursor: Option<Cursor>,
    filter: Option<HistoryFilter>,
) -> Result<History, String> {
    run_git(window, runtime_id, move |project| {
        project.repository.load_history(cursor, filter)
    })
    .await
}

#[tauri::command]
async fn locate_history(
    window: tauri::WebviewWindow,
    runtime_id: String,
    oid: String,
    cursor: Cursor,
) -> Result<Option<HistoryLocation>, String> {
    run_git(window, runtime_id, move |project| {
        project.repository.locate_history(&oid, cursor)
    })
    .await
}

#[tauri::command]
async fn search_history(
    window: tauri::WebviewWindow,
    runtime_id: String,
    snapshot: Cursor,
    query: String,
    position: usize,
) -> Result<HistorySearch, String> {
    run_git(window, runtime_id, move |project| {
        project
            .repository
            .search_history(snapshot, &query, position)
    })
    .await
}

#[tauri::command]
async fn open_repository_directory(
    window: tauri::WebviewWindow,
    runtime_id: String,
) -> Result<(), String> {
    run_git(window, runtime_id, |project| {
        let output = std::process::Command::new("/usr/bin/open")
            .arg(&project.repository.root)
            .output()
            .map_err(|error| error.to_string())?;
        repository::checked(output, "open repository directory")?;
        Ok(())
    })
    .await
}

#[tauri::command]
async fn open_worktree_file(
    window: tauri::WebviewWindow,
    runtime_id: String,
    snapshot_id: String,
    entry_id: String,
) -> Result<(), String> {
    run_git(window, runtime_id, move |project| {
        project
            .files
            .open_file(&project.repository, &snapshot_id, &entry_id)
    })
    .await
}

#[tauri::command]
async fn load_repository_info(
    window: tauri::WebviewWindow,
    runtime_id: String,
) -> Result<RepositoryInfo, String> {
    run_git(window, runtime_id, |project| {
        project.repository.load_repository_info()
    })
    .await
}

#[tauri::command]
async fn load_local_branches(
    window: tauri::WebviewWindow,
    runtime_id: String,
) -> Result<LocalBranches, String> {
    run_git(window, runtime_id, |project| {
        project.repository.load_local_branches()
    })
    .await
}

#[tauri::command]
async fn load_remote_branches(
    window: tauri::WebviewWindow,
    runtime_id: String,
) -> Result<Vec<SidebarRef>, String> {
    run_git(window, runtime_id, |project| {
        project.repository.load_remote_branches()
    })
    .await
}

#[tauri::command]
async fn load_tags(
    window: tauri::WebviewWindow,
    runtime_id: String,
) -> Result<Vec<SidebarRef>, String> {
    run_git(window, runtime_id, |project| project.repository.load_tags()).await
}

#[tauri::command]
async fn load_stashes(
    window: tauri::WebviewWindow,
    runtime_id: String,
) -> Result<Vec<StashEntry>, String> {
    run_git(window, runtime_id, |project| {
        project.repository.load_stashes()
    })
    .await
}

#[tauri::command]
async fn load_commit(
    window: tauri::WebviewWindow,
    runtime_id: String,
    oid: String,
) -> Result<CommitDetail, String> {
    run_git(window, runtime_id, move |project| {
        project.repository.load_commit(&oid)
    })
    .await
}

#[tauri::command]
async fn load_file_diff(
    window: tauri::WebviewWindow,
    runtime_id: String,
    oid: String,
    file_index: usize,
) -> Result<FileDiff, String> {
    run_git(window, runtime_id, move |project| {
        project.repository.load_file_diff(&oid, file_index)
    })
    .await
}

#[tauri::command]
async fn load_file_status(
    window: tauri::WebviewWindow,
    runtime_id: String,
) -> Result<FileStatus, String> {
    run_git(window, runtime_id, |project| {
        project.files.load(&project.repository)
    })
    .await
}

#[tauri::command]
async fn load_worktree_diff(
    window: tauri::WebviewWindow,
    runtime_id: String,
    snapshot_id: String,
    entry_id: String,
) -> Result<FileDiff, String> {
    run_git(window, runtime_id, move |project| {
        project
            .files
            .diff(&project.repository, &snapshot_id, &entry_id)
    })
    .await
}

#[tauri::command]
async fn set_file_staged(
    window: tauri::WebviewWindow,
    runtime_id: String,
    snapshot_id: String,
    entry_id: String,
    staged: bool,
) -> Result<FileStatus, String> {
    let app = window.app_handle().clone();
    run_git(window, runtime_id, move |project| {
        let _guard = project.operations.mutation_guard()?;
        let result = project
            .files
            .set_staged(&project.repository, &snapshot_id, &entry_id, staged);
        let _ = project_windows::repository_changed(&app, &project.repository);
        result
    })
    .await
}

#[tauri::command]
async fn set_file_group_staged(
    window: tauri::WebviewWindow,
    runtime_id: String,
    snapshot_id: String,
    group: String,
    staged: bool,
) -> Result<FileStatus, String> {
    let app = window.app_handle().clone();
    run_git(window, runtime_id, move |project| {
        let _guard = project.operations.mutation_guard()?;
        let group = match group.as_str() {
            "staged" => file_status::Group::Staged,
            "unstaged" => file_status::Group::Unstaged,
            _ => return Err("无效的文件分组。".into()),
        };
        let result =
            project
                .files
                .set_group_staged(&project.repository, &snapshot_id, group, staged);
        let _ = project_windows::repository_changed(&app, &project.repository);
        result
    })
    .await
}

async fn run_git<T: Send + 'static>(
    window: tauri::WebviewWindow,
    runtime_id: String,
    task: impl FnOnce(&ProjectRuntime) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let project = project_windows::resolve(&window, &runtime_id)?;
    tauri::async_runtime::spawn_blocking(move || task(&project))
        .await
        .map_err(|error| format!("Git worker failed: {error}"))?
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(ProjectWindows::default())
        .manage(directory_picker::DirectoryPickerState::default())
        .setup(|app| {
            theme::setup(app);
            identity::setup(app)?;
            let path = app.path().app_data_dir()?.join("projects.json");
            app.manage(project_library::LibraryState::new(path));
            let menu = tauri::menu::Menu::default(app.handle())?;
            // Tauri inserts Close Window in both File and Window. Let the web tab shortcut own Cmd+W.
            let close_label = tauri::menu::PredefinedMenuItem::close_window(app, None)?.text()?;
            for item in menu.items()? {
                if let Some(submenu) = item.as_submenu() {
                    for child in submenu.items()? {
                        if let Some(predefined) = child.as_predefined_menuitem() {
                            if predefined.text()? == close_label {
                                submenu.remove(predefined)?;
                            }
                        }
                    }
                }
            }
            let project_browser = tauri::menu::MenuItem::with_id(
                app,
                "project-browser",
                "项目浏览器",
                true,
                Some("CmdOrCtrl+Shift+O"),
            )?;
            if let Some(first) = menu.items()?.first().and_then(|item| item.as_submenu()) {
                first.append(&project_browser)?;
            }
            app.set_menu(menu)?;
            project_windows::create_project_browser(app.handle())?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "project-browser" {
                if let Err(error) = project_windows::show_project_browser(app.clone()) {
                    app.dialog()
                        .message(error)
                        .title("无法打开项目浏览器")
                        .show(|_| {});
                }
            }
        })
        .on_window_event(|window, event| {
            let state = window.state::<ProjectWindows>();
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    state.close_requested(window, api)
                }
                tauri::WindowEvent::Destroyed => {
                    state.shutdown();
                    if window.app_handle().webview_windows().is_empty() {
                        window.app_handle().exit(0);
                    }
                }
                tauri::WindowEvent::ThemeChanged(theme) => {
                    theme::native_theme_changed(window, *theme)
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            theme::theme_load,
            theme::theme_save,
            identity::identity_load,
            identity::identity_create,
            identity::identity_delete,
            identity::identity_confirm,
            identity::identity_select,
            project_windows::window_context,
            project_windows::session_load,
            project_windows::project_open,
            project_windows::project_reopen,
            project_windows::project_close_prepare,
            project_windows::project_close_cancel,
            project_windows::project_close_commit,
            project_windows::application_exit_prepare,
            project_windows::application_exit_commit,
            project_windows::show_project_browser,
            project_library::library_load,
            project_library::library_create_folder,
            project_library::library_add_project,
            project_library::library_pick_directory,
            project_library::library_inspect_project,
            project_library::library_rename,
            project_library::library_delete,
            project_library::library_move,
            worktree_commands::worktree_context,
            worktree_commands::worktree_statuses,
            worktree_commands::worktree_create,
            worktree_commands::worktree_remove_context,
            worktree_commands::worktree_remove,
            worktree_commands::worktree_pick_directory,
            load_history,
            locate_history,
            search_history,
            open_repository_directory,
            open_worktree_file,
            operations::operation_context,
            operations::execute_operation,
            operations::cancel_operation,
            operations::repository_state,
            load_repository_info,
            load_local_branches,
            load_remote_branches,
            load_tags,
            load_stashes,
            load_commit,
            load_file_diff,
            load_file_status,
            load_worktree_diff,
            set_file_staged,
            set_file_group_staged,
            commands::list_shells,
            commands::open_terminal,
            commands::write_terminal,
            commands::resize_terminal,
            commands::acknowledge_terminal,
            commands::close_terminal
        ])
        .build(tauri::generate_context!())
        .expect("could not run GitTrace")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if matches!(
                &event,
                tauri::RunEvent::Reopen {
                    has_visible_windows: false,
                    ..
                }
            ) {
                if let Err(error) = project_windows::show_project_browser(app.clone()) {
                    app.dialog()
                        .message(error)
                        .title("无法打开项目浏览器")
                        .show(|_| {});
                }
            }
            if let tauri::RunEvent::ExitRequested { api, .. } = &event {
                if !app.state::<ProjectWindows>().exit_committed() {
                    api.prevent_exit();
                    let _ = app.emit("application-exit-requested", ());
                }
            }
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<ProjectWindows>().shutdown();
            }
        });
}
