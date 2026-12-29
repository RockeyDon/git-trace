mod session;
mod shells;

use serde::Serialize;
use tauri::ipc::Channel;

pub use session::CommandsState;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TerminalEvent {
    Output {
        #[serde(rename = "sessionId")]
        session_id: String,
        data: Vec<u8>,
        sequence: u64,
    },
    Exit {
        #[serde(rename = "sessionId")]
        session_id: String,
        code: Option<i32>,
    },
    Error {
        #[serde(rename = "sessionId")]
        session_id: String,
        message: String,
    },
}

#[tauri::command]
pub async fn list_shells(
    window: tauri::WebviewWindow,
    runtime_id: String,
) -> Result<shells::ShellCatalog, String> {
    let _project = crate::project_windows::resolve(&window, &runtime_id)?;
    tauri::async_runtime::spawn_blocking(shells::discover)
        .await
        .map_err(|error| format!("Shell discovery worker failed: {error}"))?
}

#[tauri::command]
pub async fn open_terminal(
    window: tauri::WebviewWindow,
    runtime_id: String,
    shell_id: String,
    cols: u16,
    rows: u16,
    on_event: Channel<TerminalEvent>,
) -> Result<OpenTerminalResult, String> {
    let project = crate::project_windows::resolve(&window, &runtime_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        project
            .commands
            .open(&project.repository, &shell_id, cols, rows, on_event)
    })
    .await
    .map_err(|error| format!("Terminal worker failed: {error}"))?
}

#[tauri::command]
pub async fn write_terminal(
    window: tauri::WebviewWindow,
    runtime_id: String,
    session_id: String,
    data: String,
) -> Result<(), String> {
    let project = crate::project_windows::resolve(&window, &runtime_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        project.commands.write(&session_id, data.as_bytes())
    })
    .await
    .map_err(|error| format!("Terminal worker failed: {error}"))?
}

#[tauri::command]
pub async fn resize_terminal(
    window: tauri::WebviewWindow,
    runtime_id: String,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let project = crate::project_windows::resolve(&window, &runtime_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        project
            .commands
            .with_session(&session_id, |session| session.resize(cols, rows))
    })
    .await
    .map_err(|error| format!("Terminal worker failed: {error}"))?
}

#[tauri::command]
pub async fn acknowledge_terminal(
    window: tauri::WebviewWindow,
    runtime_id: String,
    session_id: String,
    sequence: u64,
) -> Result<(), String> {
    let project = crate::project_windows::resolve(&window, &runtime_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        project
            .commands
            .with_session(&session_id, |session| session.acknowledge(sequence))
    })
    .await
    .map_err(|error| format!("Terminal worker failed: {error}"))?
}

#[tauri::command]
pub async fn close_terminal(
    window: tauri::WebviewWindow,
    runtime_id: String,
    session_id: String,
) -> Result<(), String> {
    let project = crate::project_windows::resolve(&window, &runtime_id)?;
    tauri::async_runtime::spawn_blocking(move || project.commands.close(&session_id))
        .await
        .map_err(|error| format!("Terminal worker failed: {error}"))?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTerminalResult {
    session_id: String,
}

impl OpenTerminalResult {
    fn new(session_id: String) -> Self {
        Self { session_id }
    }
}
