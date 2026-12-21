mod git;

use git::{CommitDetail, Cursor, FileDiff, History, Repository};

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

async fn run_git<T: Send + 'static>(
    task: impl FnOnce(Repository) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || task(Repository::fixed()))
        .await
        .map_err(|error| format!("Git worker failed: {error}"))?
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            load_history,
            load_commit,
            load_file_diff
        ])
        .run(tauri::generate_context!())
        .expect("could not run GitTrace");
}
