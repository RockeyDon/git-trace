mod commands;
mod file_status;
mod history;
mod operations;
mod repository;
mod sidebar;

use file_status::{FileStatus, FileStatusState};
use history::{CommitDetail, Cursor, History, HistoryFilter, HistoryLocation};
use repository::{FileDiff, Repository};
use sidebar::{LocalBranches, RepositoryInfo, SidebarRef, StashEntry};
use tauri::Manager;

#[tauri::command]
async fn load_history(
    cursor: Option<Cursor>,
    filter: Option<HistoryFilter>,
) -> Result<History, String> {
    run_git(move |repository| repository.load_history(cursor, filter)).await
}

#[tauri::command]
async fn locate_history(oid: String, cursor: Cursor) -> Result<Option<HistoryLocation>, String> {
    run_git(move |repository| repository.locate_history(&oid, cursor)).await
}

#[tauri::command]
async fn open_repository_directory() -> Result<(), String> {
    run_git(|repository| {
        let output = std::process::Command::new("/usr/bin/open")
            .arg(repository.root)
            .output()
            .map_err(|error| error.to_string())?;
        repository::checked(output, "open repository directory")?;
        Ok(())
    })
    .await
}

#[tauri::command]
async fn open_worktree_file(
    app: tauri::AppHandle,
    snapshot_id: String,
    entry_id: String,
) -> Result<(), String> {
    run_git(move |repository| {
        app.state::<FileStatusState>()
            .open_file(&repository, &snapshot_id, &entry_id)
    })
    .await
}

#[tauri::command]
async fn load_repository_info() -> Result<RepositoryInfo, String> {
    run_git(|repository| repository.load_repository_info()).await
}

#[tauri::command]
async fn load_local_branches() -> Result<LocalBranches, String> {
    run_git(|repository| repository.load_local_branches()).await
}

#[tauri::command]
async fn load_remote_branches() -> Result<Vec<SidebarRef>, String> {
    run_git(|repository| repository.load_remote_branches()).await
}

#[tauri::command]
async fn load_tags() -> Result<Vec<SidebarRef>, String> {
    run_git(|repository| repository.load_tags()).await
}

#[tauri::command]
async fn load_stashes() -> Result<Vec<StashEntry>, String> {
    run_git(|repository| repository.load_stashes()).await
}

#[tauri::command]
async fn load_commit(oid: String) -> Result<CommitDetail, String> {
    run_git(move |repository| repository.load_commit(&oid)).await
}

#[tauri::command]
async fn load_file_diff(oid: String, file_index: usize) -> Result<FileDiff, String> {
    run_git(move |repository| repository.load_file_diff(&oid, file_index)).await
}

#[tauri::command]
async fn load_file_status(app: tauri::AppHandle) -> Result<FileStatus, String> {
    run_git(move |repository| app.state::<FileStatusState>().load(&repository)).await
}

#[tauri::command]
async fn load_worktree_diff(
    app: tauri::AppHandle,
    snapshot_id: String,
    entry_id: String,
) -> Result<FileDiff, String> {
    run_git(move |repository| {
        app.state::<FileStatusState>()
            .diff(&repository, &snapshot_id, &entry_id)
    })
    .await
}

#[tauri::command]
async fn set_file_staged(
    app: tauri::AppHandle,
    snapshot_id: String,
    entry_id: String,
    staged: bool,
) -> Result<FileStatus, String> {
    run_git(move |repository| {
        let coordinator = app.state::<std::sync::Arc<operations::OperationsState>>();
        let _guard = coordinator.mutation_guard()?;
        app.state::<FileStatusState>()
            .set_staged(&repository, &snapshot_id, &entry_id, staged)
    })
    .await
}

async fn run_git<T: Send + 'static>(
    task: impl FnOnce(Repository) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || task(Repository::fixed()))
        .await
        .map_err(|error| format!("Git worker failed: {error}"))?
}

fn main() {
    tauri::Builder::default()
        .manage(FileStatusState::default())
        .manage(std::sync::Arc::new(operations::OperationsState::default()))
        .manage(std::sync::Arc::new(commands::CommandsState::default()))
        .invoke_handler(tauri::generate_handler![
            load_history,
            locate_history,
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
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<std::sync::Arc<commands::CommandsState>>()
                    .shutdown();
            }
        });
}
