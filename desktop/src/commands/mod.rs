mod session;
mod shells;

use serde::Serialize;
use std::sync::Arc;
use tauri::ipc::Channel;
use tauri::Manager;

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
pub async fn list_shells() -> Result<shells::ShellCatalog, String> {
    tauri::async_runtime::spawn_blocking(shells::discover)
        .await
        .map_err(|error| format!("Shell discovery worker failed: {error}"))?
}

#[tauri::command]
pub async fn open_terminal(
    app: tauri::AppHandle,
    shell_id: String,
    cols: u16,
    rows: u16,
    on_event: Channel<TerminalEvent>,
) -> Result<OpenTerminalResult, String> {
    let state = Arc::clone(app.state::<Arc<CommandsState>>().inner());
    tauri::async_runtime::spawn_blocking(move || state.open(&shell_id, cols, rows, on_event))
        .await
        .map_err(|error| format!("Terminal worker failed: {error}"))?
}

#[tauri::command]
pub async fn write_terminal(
    app: tauri::AppHandle,
    session_id: String,
    data: String,
) -> Result<(), String> {
    let state = Arc::clone(app.state::<Arc<CommandsState>>().inner());
    tauri::async_runtime::spawn_blocking(move || {
        state.with_session(&session_id, |session| session.write(data.as_bytes()))
    })
    .await
    .map_err(|error| format!("Terminal worker failed: {error}"))?
}

#[tauri::command]
pub async fn resize_terminal(
    app: tauri::AppHandle,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let state = Arc::clone(app.state::<Arc<CommandsState>>().inner());
    tauri::async_runtime::spawn_blocking(move || {
        state.with_session(&session_id, |session| session.resize(cols, rows))
    })
    .await
    .map_err(|error| format!("Terminal worker failed: {error}"))?
}

#[tauri::command]
pub async fn acknowledge_terminal(
    app: tauri::AppHandle,
    session_id: String,
    sequence: u64,
) -> Result<(), String> {
    let state = Arc::clone(app.state::<Arc<CommandsState>>().inner());
    tauri::async_runtime::spawn_blocking(move || {
        state.with_session(&session_id, |session| session.acknowledge(sequence))
    })
    .await
    .map_err(|error| format!("Terminal worker failed: {error}"))?
}

#[tauri::command]
pub async fn close_terminal(app: tauri::AppHandle, session_id: String) -> Result<(), String> {
    let state = Arc::clone(app.state::<Arc<CommandsState>>().inner());
    tauri::async_runtime::spawn_blocking(move || state.close(&session_id))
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
