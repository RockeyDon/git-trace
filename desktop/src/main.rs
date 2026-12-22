mod commands;
mod file_status;
mod history;
mod repository;

use file_status::{FileStatus, FileStatusState};
use history::{CommitDetail, Cursor, History};
use repository::{FileDiff, Repository};
use tauri::Manager;

#[tauri::command]
async fn load_history(cursor: Option<Cursor>) -> Result<History, String> {
    run_git(move |repository| repository.load_history(cursor)).await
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
        .manage(std::sync::Arc::new(commands::CommandsState::default()))
        .invoke_handler(tauri::generate_handler![
            load_history,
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
