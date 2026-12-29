use super::{OpenTerminalResult, TerminalEvent};
use crate::repository::Repository;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::collections::BTreeMap;
#[cfg(target_os = "macos")]
use std::collections::HashSet;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;
use tauri::ipc::Channel;

const MAX_CHUNK: usize = 8 * 1024;
const MAX_OUTSTANDING: usize = 64 * 1024;

#[derive(Default)]
pub struct CommandsState {
    inner: Mutex<StateInner>,
    generation: Mutex<u64>,
    shutting_down: AtomicBool,
}

#[derive(Default)]
struct StateInner {
    session: Option<Arc<TerminalSession>>,
    prepared: bool,
}

struct FlowState {
    closed: bool,
    reader_eof: bool,
    next_sequence: u64,
    outstanding: BTreeMap<u64, usize>,
    outstanding_bytes: usize,
    delivered_exit: bool,
}

pub(super) struct TerminalSession {
    id: String,
    process_group: Option<i32>,
    shell_name: String,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    flow: Mutex<FlowState>,
    changed: Condvar,
    channel: Channel<TerminalEvent>,
}

impl CommandsState {
    pub fn prepare_close(&self) -> Result<bool, String> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "Terminal state is unavailable")?;
        let busy = inner
            .session
            .as_ref()
            .map(|session| session.is_busy())
            .transpose()?
            .unwrap_or(false);
        inner.prepared = true;
        Ok(busy)
    }

    pub fn cancel_close(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.prepared = false;
        }
    }

    pub(super) fn write(&self, id: &str, data: &[u8]) -> Result<(), String> {
        let inner = self
            .inner
            .lock()
            .map_err(|_| "Terminal state is unavailable")?;
        if inner.prepared || self.shutting_down.load(Ordering::Acquire) {
            return Err("The project is closing.".into());
        }
        let session = inner
            .session
            .as_ref()
            .filter(|session| session.id == id)
            .ok_or("Terminal session was not found")?;
        session.write(data)
    }

    pub fn shutdown(&self) {
        self.shutting_down.store(true, Ordering::Release);
        let session = self
            .inner
            .lock()
            .ok()
            .and_then(|mut inner| inner.session.take());
        if let Some(session) = session {
            session.stop();
        }
    }

    pub(super) fn open(
        &self,
        repository: &Repository,
        shell_id: &str,
        cols: u16,
        rows: u16,
        channel: Channel<TerminalEvent>,
    ) -> Result<OpenTerminalResult, String> {
        if self.shutting_down.load(Ordering::Acquire) {
            return Err("Terminal service is shutting down".to_string());
        }
        let catalog = super::shells::discover()?;
        let shell = catalog
            .shells
            .iter()
            .find(|shell| shell.id == shell_id)
            .ok_or_else(|| "Shell is not in the current shell catalog".to_string())?;
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "Terminal state is unavailable".to_string())?;
        if inner.prepared {
            return Err("The project is closing.".into());
        }
        if inner.session.is_some() {
            return Err("A terminal session is already open".to_string());
        }
        if self.shutting_down.load(Ordering::Acquire) {
            return Err("Terminal service is shutting down".to_string());
        }

        let account = super::shells::account()?;
        let pty = native_pty_system()
            .openpty(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| format!("Could not open terminal: {error}"))?;
        let mut command = CommandBuilder::new(&shell.path);
        command.arg("-l");
        command.arg("-i");
        command.cwd(&repository.root);
        command.env("TERM", "xterm-256color");
        command.env("HOME", account.dir.to_string_lossy().as_ref());
        command.env("USER", &account.name);
        command.env("LOGNAME", &account.name);
        command.env("SHELL", &shell.path);
        command.env_remove("GIT_DIR");
        command.env_remove("GIT_WORK_TREE");
        command.env_remove("GIT_INDEX_FILE");
        command.env_remove("GIT_OBJECT_DIRECTORY");
        command.env_remove("GIT_ALTERNATE_OBJECT_DIRECTORIES");
        // Prevent inherited Git controls from redirecting the interactive shell's repository.
        for (key, _) in
            std::env::vars_os().filter(|(key, _)| key.to_string_lossy().starts_with("GIT_"))
        {
            command.env_remove(key);
        }
        let reader = pty
            .master
            .try_clone_reader()
            .map_err(|error| format!("Could not read terminal output: {error}"))?;
        let writer = pty
            .master
            .take_writer()
            .map_err(|error| format!("Could not write terminal input: {error}"))?;
        let child = pty
            .slave
            .spawn_command(command)
            .map_err(|error| format!("Could not start shell: {error}"))?;
        let child_pid = child.process_id();
        let mut generation = self
            .generation
            .lock()
            .map_err(|_| "Terminal state is unavailable".to_string())?;
        *generation = generation.wrapping_add(1);
        let id = format!("terminal-{}", *generation);
        let session = Arc::new(TerminalSession {
            id: id.clone(),
            process_group: child_pid.map(|pid| pid as i32),
            shell_name: std::path::Path::new(&shell.path)
                .file_name()
                .expect("validated shell path")
                .to_string_lossy()
                .into_owned(),
            writer: Mutex::new(Some(writer)),
            master: Mutex::new(Some(pty.master)),
            flow: Mutex::new(FlowState {
                closed: false,
                reader_eof: false,
                next_sequence: 0,
                outstanding: BTreeMap::new(),
                outstanding_bytes: 0,
                delivered_exit: false,
            }),
            changed: Condvar::new(),
            channel,
        });
        inner.session = Some(Arc::clone(&session));
        drop(inner);

        let child_slot = Arc::new(Mutex::new(Some(child)));
        let monitor_session = Arc::clone(&session);
        let monitor_child = Arc::clone(&child_slot);
        if let Err(error) = thread::Builder::new()
            .name(format!("terminal-child-{id}"))
            .spawn(move || {
                let child = monitor_child.lock().ok().and_then(|mut slot| slot.take());
                let status =
                    child.and_then(|child| watch_child(child, monitor_session.process_group));
                monitor_session.kill_process_groups();
                let code = status.and_then(|status| status.exit_code().try_into().ok());
                monitor_session.finish(code);
            })
        {
            session.stop();
            if let Some(mut child) = child_slot.lock().ok().and_then(|mut slot| slot.take()) {
                let _ = child.wait();
            }
            self.rollback_session(&id);
            return Err(error.to_string());
        }
        let reader_session = Arc::clone(&session);
        if let Err(error) = thread::Builder::new()
            .name(format!("terminal-reader-{id}"))
            .spawn(move || read_output(reader, reader_session))
        {
            self.rollback_session(&id);
            return Err(error.to_string());
        }
        Ok(OpenTerminalResult::new(id))
    }

    pub(super) fn with_session<T>(
        &self,
        id: &str,
        action: impl FnOnce(&TerminalSession) -> Result<T, String>,
    ) -> Result<T, String> {
        let inner = self
            .inner
            .lock()
            .map_err(|_| "Terminal state is unavailable".to_string())?;
        let session = inner
            .session
            .as_ref()
            .filter(|session| session.id == id)
            .cloned()
            .ok_or_else(|| "Terminal session was not found".to_string())?;
        drop(inner);
        action(&session)
    }

    pub(super) fn close(&self, id: &str) -> Result<(), String> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "Terminal state is unavailable".to_string())?;
        let session = inner
            .session
            .as_ref()
            .filter(|session| session.id == id)
            .cloned();
        let Some(session) = session else {
            return Ok(());
        };
        inner.session = None;
        drop(inner);
        session.stop();
        Ok(())
    }

    fn rollback_session(&self, id: &str) {
        let session = self.inner.lock().ok().and_then(|mut inner| {
            if inner
                .session
                .as_ref()
                .is_some_and(|session| session.id == id)
            {
                inner.session.take()
            } else {
                None
            }
        });
        if let Some(session) = session {
            session.stop();
        }
    }
}

impl TerminalSession {
    fn is_busy(&self) -> Result<bool, String> {
        let flow = self
            .flow
            .lock()
            .map_err(|_| "Could not inspect terminal state")?;
        if flow.closed || flow.delivered_exit {
            return Ok(false);
        }
        drop(flow);
        let pid = self
            .process_group
            .ok_or("Could not inspect terminal shell process")?;
        let master = self
            .master
            .lock()
            .map_err(|_| "Could not inspect terminal PTY")?;
        let foreground = master
            .as_ref()
            .and_then(|master| master.process_group_leader())
            .ok_or("Could not inspect terminal foreground process")?;
        if foreground != pid {
            return Ok(true);
        }
        let output = std::process::Command::new("/bin/ps")
            .args(["-axo", "pid=,ppid=,comm="])
            .output()
            .map_err(|error| format!("Could not inspect terminal child processes: {error}"))?;
        if !output.status.success() {
            return Err("Could not inspect terminal child processes".into());
        }
        let snapshot =
            String::from_utf8(output.stdout).map_err(|_| "Invalid terminal process snapshot")?;
        process_snapshot_busy(&snapshot, pid, &self.shell_name)
    }

    pub(super) fn write(&self, bytes: &[u8]) -> Result<(), String> {
        let mut writer = self
            .writer
            .lock()
            .map_err(|_| "Terminal writer is unavailable".to_string())?;
        writer
            .as_mut()
            .ok_or_else(|| "Terminal session is closed".to_string())?
            .write_all(bytes)
            .map_err(|error| format!("Could not write to terminal: {error}"))
    }

    pub(super) fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        self.master
            .lock()
            .map_err(|_| "Terminal is unavailable".to_string())?
            .as_ref()
            .ok_or_else(|| "Terminal session is closed".to_string())?
            .resize(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| format!("Could not resize terminal: {error}"))
    }

    pub(super) fn acknowledge(&self, sequence: u64) -> Result<(), String> {
        let mut flow = self
            .flow
            .lock()
            .map_err(|_| "Terminal flow state is unavailable".to_string())?;
        acknowledge_flow(&mut flow, sequence);
        self.changed.notify_all();
        Ok(())
    }

    fn stop(&self) {
        self.kill_process_groups();
        if let Ok(mut flow) = self.flow.lock() {
            flow.closed = true;
            self.changed.notify_all();
        }
        if let Ok(mut writer) = self.writer.lock() {
            writer.take();
        }
        if let Ok(mut master) = self.master.lock() {
            master.take();
        }
    }

    fn kill_process_groups(&self) {
        #[cfg(target_os = "macos")]
        if let Some(pid) = self.process_group {
            for descendant in process_descendants(pid) {
                let _ = nix::sys::signal::kill(
                    nix::unistd::Pid::from_raw(descendant),
                    nix::sys::signal::Signal::SIGKILL,
                );
            }
        }
        if let Ok(master) = self.master.lock() {
            if let Some(group) = master
                .as_ref()
                .and_then(|master| master.process_group_leader())
            {
                let _ = nix::sys::signal::killpg(
                    nix::unistd::Pid::from_raw(group),
                    nix::sys::signal::Signal::SIGKILL,
                );
            }
        }
        if let Some(pid) = self.process_group {
            let _ = nix::sys::signal::killpg(
                nix::unistd::Pid::from_raw(pid),
                nix::sys::signal::Signal::SIGKILL,
            );
        }
    }

    fn finish(&self, code: Option<i32>) {
        let mut flow = match self.flow.lock() {
            Ok(flow) => flow,
            Err(_) => return,
        };
        while !flow.closed && (!flow.reader_eof || flow.outstanding_bytes != 0) {
            flow = match self.changed.wait(flow) {
                Ok(flow) => flow,
                Err(_) => return,
            };
        }
        if flow.closed {
            return;
        }
        if let Ok(mut writer) = self.writer.lock() {
            writer.take();
        }
        if let Ok(mut master) = self.master.lock() {
            master.take();
        }
        flow.delivered_exit = true;
        let _ = self.channel.send(TerminalEvent::Exit {
            session_id: self.id.clone(),
            code,
        });
        flow.closed = true;
        self.changed.notify_all();
    }
}

fn process_snapshot_busy(snapshot: &str, shell_pid: i32, shell_name: &str) -> Result<bool, String> {
    let mut shell_found = false;
    let mut busy = false;
    for line in snapshot.lines() {
        let mut fields = line.trim().splitn(2, char::is_whitespace);
        let pid = fields.next().and_then(|value| value.parse::<i32>().ok());
        let mut remaining = fields
            .next()
            .unwrap_or_default()
            .trim()
            .splitn(2, char::is_whitespace);
        let parent = remaining.next().and_then(|value| value.parse::<i32>().ok());
        let command = remaining.next().unwrap_or_default().trim();
        let (Some(pid), Some(parent)) = (pid, parent) else {
            return Err("Invalid terminal process snapshot".into());
        };
        if command.is_empty() {
            return Err("Invalid terminal process snapshot".into());
        }
        if parent == shell_pid {
            busy = true;
        }
        if pid == shell_pid {
            shell_found = true;
            let current = std::path::Path::new(command)
                .file_name()
                .and_then(|name| name.to_str());
            busy |= current != Some(shell_name);
        }
    }
    if !shell_found {
        return Err("Could not inspect terminal shell process".into());
    }
    Ok(busy)
}

fn watch_child(
    mut child: Box<dyn Child + Send + Sync>,
    process_group: Option<i32>,
) -> Option<portable_pty::ExitStatus> {
    loop {
        #[cfg(target_os = "macos")]
        let descendants = process_group.map(process_descendants).unwrap_or_default();
        match child.try_wait() {
            Ok(Some(status)) => {
                #[cfg(target_os = "macos")]
                for pid in descendants {
                    let _ = nix::sys::signal::kill(
                        nix::unistd::Pid::from_raw(pid),
                        nix::sys::signal::Signal::SIGKILL,
                    );
                }
                return Some(status);
            }
            Ok(None) => thread::sleep(Duration::from_millis(20)),
            Err(_) => return child.wait().ok(),
        }
    }
}

#[cfg(target_os = "macos")]
fn process_descendants(root: i32) -> Vec<i32> {
    let mut seen = HashSet::new();
    let mut pending = vec![root];
    while let Some(parent) = pending.pop() {
        let mut children = vec![0 as nix::libc::pid_t; 4096];
        let count = unsafe {
            nix::libc::proc_listchildpids(
                parent,
                children.as_mut_ptr().cast(),
                (children.len() * std::mem::size_of::<nix::libc::pid_t>()) as i32,
            )
        };
        if count <= 0 {
            continue;
        }
        for child in children
            .into_iter()
            .take(count as usize)
            .filter(|pid| *pid > 0)
        {
            if seen.insert(child) {
                pending.push(child);
            }
        }
    }
    seen.into_iter().collect()
}

fn acknowledge_flow(flow: &mut FlowState, sequence: u64) {
    let sequences: Vec<_> = flow
        .outstanding
        .range(..=sequence)
        .map(|(&key, _)| key)
        .collect();
    for key in sequences {
        if let Some(bytes) = flow.outstanding.remove(&key) {
            flow.outstanding_bytes = flow.outstanding_bytes.saturating_sub(bytes);
        }
    }
}

fn read_output(mut reader: Box<dyn Read + Send>, session: Arc<TerminalSession>) {
    let mut buffer = [0u8; MAX_CHUNK];
    loop {
        let count = match reader.read(&mut buffer) {
            Ok(0) => break,
            Err(error) if error.raw_os_error() == Some(nix::libc::EIO) => break,
            Err(error) => {
                let _ = session.channel.send(TerminalEvent::Error {
                    session_id: session.id.clone(),
                    message: format!("Could not read terminal output: {error}"),
                });
                break;
            }
            Ok(count) => count,
        };
        let mut flow = match session.flow.lock() {
            Ok(flow) => flow,
            Err(_) => return,
        };
        while !flow.closed && flow.outstanding_bytes + count > MAX_OUTSTANDING {
            flow = match session
                .changed
                .wait_timeout(flow, Duration::from_millis(200))
            {
                Ok((flow, _)) => flow,
                Err(_) => return,
            };
        }
        if flow.closed {
            return;
        }
        flow.next_sequence = flow.next_sequence.wrapping_add(1);
        let sequence = flow.next_sequence;
        flow.outstanding.insert(sequence, count);
        flow.outstanding_bytes += count;
        drop(flow);
        if session
            .channel
            .send(TerminalEvent::Output {
                session_id: session.id.clone(),
                data: buffer[..count].to_vec(),
                sequence,
            })
            .is_err()
        {
            session.stop();
            return;
        }
    }
    if let Ok(mut flow) = session.flow.lock() {
        flow.reader_eof = true;
        session.changed.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use portable_pty::{native_pty_system, Child, CommandBuilder, PtyPair, PtySize};
    use std::path::Path;

    #[test]
    #[cfg(target_os = "macos")]
    fn descendant_listing_includes_a_single_child() {
        let mut child = std::process::Command::new("/bin/sleep")
            .arg("10")
            .spawn()
            .unwrap();
        let descendants = process_descendants(std::process::id() as i32);
        let pid = child.id() as i32;
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(descendants.contains(&pid));
    }

    fn open_test_shell(cwd: Option<&Path>) -> (PtyPair, Box<dyn Child + Send>) {
        let pty = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("open test pty");
        let mut command = CommandBuilder::new("/bin/sh");
        command.arg("-i");
        command.env("PS1", "GITTRACE_PROMPT> ");
        if let Some(cwd) = cwd {
            command.cwd(cwd);
        }
        let child = pty.slave.spawn_command(command).expect("spawn test shell");
        (pty, child)
    }

    fn read_until(reader: &std::sync::mpsc::Receiver<Vec<u8>>, output: &mut Vec<u8>, marker: &str) {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !String::from_utf8_lossy(output).contains(marker) {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            output.extend(
                reader
                    .recv_timeout(remaining)
                    .expect("terminal output deadline"),
            );
        }
    }

    fn output_stream(master: &dyn MasterPty) -> std::sync::mpsc::Receiver<Vec<u8>> {
        let mut reader = master.try_clone_reader().expect("clone test reader");
        let (sender, receiver) = std::sync::mpsc::sync_channel(32);
        thread::spawn(move || {
            let mut bytes = [0; 4096];
            while let Ok(length) = reader.read(&mut bytes) {
                if length == 0 || sender.send(bytes[..length].to_vec()).is_err() {
                    break;
                }
            }
        });
        receiver
    }

    #[test]
    fn acknowledgements_release_cumulative_output_bytes() {
        let mut flow = FlowState {
            closed: false,
            reader_eof: false,
            next_sequence: 3,
            outstanding: BTreeMap::from([(1, 8192), (2, 4096), (3, 2048)]),
            outstanding_bytes: 14336,
            delivered_exit: false,
        };

        acknowledge_flow(&mut flow, 2);

        assert_eq!(flow.outstanding_bytes, 2048);
        assert_eq!(flow.outstanding, BTreeMap::from([(3, 2048)]));
        acknowledge_flow(&mut flow, 1);
        assert_eq!(flow.outstanding_bytes, 2048);
        acknowledge_flow(&mut flow, 3);
        assert_eq!(flow.outstanding_bytes, 0);
        assert!(flow.outstanding.is_empty());
    }

    #[test]
    fn output_window_limits_each_reader_chunk() {
        const {
            assert!(MAX_CHUNK <= MAX_OUTSTANDING);
        }
        assert_eq!(MAX_OUTSTANDING / MAX_CHUNK, 8);
    }

    #[test]
    fn shutting_down_one_project_does_not_close_another_terminal_service() {
        let first = CommandsState::default();
        let second = CommandsState::default();
        *first.generation.lock().unwrap() = 12;
        first.shutdown();
        assert!(first.shutting_down.load(Ordering::Acquire));
        assert!(!second.shutting_down.load(Ordering::Acquire));
        assert_eq!(*second.generation.lock().unwrap(), 0);
        assert!(second.inner.lock().unwrap().session.is_none());
    }

    fn test_session(master: Box<dyn MasterPty + Send>, process_id: Option<u32>) -> TerminalSession {
        let writer = master.take_writer().unwrap();
        TerminalSession {
            id: "busy-test".into(),
            process_group: process_id.map(|pid| pid as i32),
            shell_name: "sh".into(),
            writer: Mutex::new(Some(writer)),
            master: Mutex::new(Some(master)),
            flow: Mutex::new(FlowState {
                closed: false,
                reader_eof: false,
                next_sequence: 0,
                outstanding: BTreeMap::new(),
                outstanding_bytes: 0,
                delivered_exit: false,
            }),
            changed: Condvar::new(),
            channel: Channel::new(|_| Ok(())),
        }
    }

    #[test]
    fn process_snapshot_detects_children_and_exec_replacing_shell() {
        assert!(!process_snapshot_busy("100 1 /bin/sh\n200 1 /bin/ps\n", 100, "sh").unwrap());
        assert!(process_snapshot_busy("100 1 /bin/sh\n200 100 /bin/sleep\n", 100, "sh").unwrap());
        assert!(process_snapshot_busy("100 1 /bin/sleep\n", 100, "sh").unwrap());
        assert!(process_snapshot_busy("200 1 /bin/ps\n", 100, "sh").is_err());
        assert!(process_snapshot_busy("invalid\n", 100, "sh").is_err());
    }

    #[test]
    fn close_reservation_distinguishes_idle_shell_from_foreground_and_background_jobs() {
        let (pty, mut child) = open_test_shell(None);
        drop(pty.slave);
        let reader = output_stream(pty.master.as_ref());
        let mut output = Vec::new();
        read_until(&reader, &mut output, "GITTRACE_PROMPT>");
        let session = Arc::new(test_session(pty.master, child.process_id()));
        let state = CommandsState::default();
        state.inner.lock().unwrap().session = Some(session.clone());
        assert!(!state.prepare_close().unwrap());
        assert!(state.write(&session.id, b"echo blocked\n").is_err());
        state.cancel_close();
        let master = session.master.lock().unwrap().take();
        assert!(state.prepare_close().is_err());
        assert!(!state.inner.lock().unwrap().prepared);
        *session.master.lock().unwrap() = master;
        state.write(&session.id, b"sleep 12345\n").unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !session.is_busy().unwrap() && std::time::Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(state.prepare_close().unwrap());
        state.cancel_close();
        output.clear();
        state.write(&session.id, b"\x03").unwrap();
        read_until(&reader, &mut output, "GITTRACE_PROMPT>");
        assert!(!session.is_busy().unwrap());
        state.write(&session.id, b"sleep 12345 &\n").unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !session.is_busy().unwrap() && std::time::Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(state.prepare_close().unwrap());
        assert!(state.write(&session.id, b"echo blocked\n").is_err());
        state.shutdown();
        child.wait().unwrap();
    }

    #[test]
    fn interactive_pty_uses_requested_directory_and_resizes() {
        use std::fs;
        use std::sync::atomic::{AtomicU64, Ordering};

        static NEXT_DIRECTORY: AtomicU64 = AtomicU64::new(0);
        let directory = std::env::temp_dir().join(format!(
            "gittrace-pty-{}-{}",
            std::process::id(),
            NEXT_DIRECTORY.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&directory).expect("create test directory");
        fs::create_dir(directory.join(".git")).expect("create temporary repository");
        let (pty, mut child) = open_test_shell(Some(&directory));
        drop(pty.slave);
        pty.master
            .resize(PtySize {
                rows: 31,
                cols: 97,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("resize test pty");
        assert_eq!(pty.master.get_size().expect("read pty size").cols, 97);
        assert_eq!(pty.master.get_size().expect("read pty size").rows, 31);

        let reader = output_stream(pty.master.as_ref());
        let mut output = Vec::new();
        read_until(&reader, &mut output, "GITTRACE_PROMPT>");
        let mut writer = pty.master.take_writer().expect("take pty writer");
        writer
            .write_all(b"printf 'GITTRACE_READY\\n'; pwd; exit\n")
            .expect("write test input");
        read_until(&reader, &mut output, "GITTRACE_READY\r\n");
        let status = child.wait().expect("wait for test shell");
        while let Ok(bytes) = reader.recv_timeout(Duration::from_millis(200)) {
            output.extend(bytes);
        }
        let output = String::from_utf8_lossy(&output);
        assert!(status.success());
        assert!(output.contains("GITTRACE_READY"));
        assert!(output.contains(directory.to_string_lossy().as_ref()));
        fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[test]
    fn interactive_pty_delivers_interrupt_to_foreground_job() {
        use std::thread;
        use std::time::Duration;

        let (pty, mut child) = open_test_shell(None);
        drop(pty.slave);
        let reader = output_stream(pty.master.as_ref());
        let mut output = Vec::new();
        read_until(&reader, &mut output, "GITTRACE_PROMPT>");
        let mut writer = pty.master.take_writer().expect("take pty writer");
        writer
            .write_all(b"sleep 10\n")
            .expect("start foreground job");
        thread::sleep(Duration::from_millis(200));
        writer.write_all(&[0x03]).expect("send terminal interrupt");
        let mut interrupted = Vec::new();
        read_until(&reader, &mut interrupted, "GITTRACE_PROMPT>");
        writer
            .write_all(b"printf 'GITTRACE_AFTER_INTERRUPT\\n'; exit\n")
            .expect("finish test shell");
        read_until(&reader, &mut output, "GITTRACE_AFTER_INTERRUPT\r\n");
        let status = child.wait().expect("wait for test shell");
        assert!(status.success());
        assert!(String::from_utf8_lossy(&output).contains("GITTRACE_AFTER_INTERRUPT"));
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn closing_session_terminates_background_job_and_reaps_shell() {
        let (pty, mut child) = open_test_shell(None);
        drop(pty.slave);
        let reader = output_stream(pty.master.as_ref());
        let mut output = Vec::new();
        read_until(&reader, &mut output, "GITTRACE_PROMPT>");
        let mut writer = pty.master.take_writer().unwrap();
        writer.write_all(b"sleep 12345 &\n").unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let job_pid = loop {
            if let Some(pid) = process_descendants(child.process_id().unwrap() as i32).first() {
                break *pid;
            }
            if std::time::Instant::now() > deadline {
                child.kill().unwrap();
                child.wait().unwrap();
                panic!("No background child");
            }
            thread::sleep(Duration::from_millis(10));
        };
        let session = TerminalSession {
            id: "cleanup-test".into(),
            process_group: child.process_id().map(|pid| pid as i32),
            shell_name: "sh".into(),
            writer: Mutex::new(Some(writer)),
            master: Mutex::new(Some(pty.master)),
            flow: Mutex::new(FlowState {
                closed: false,
                reader_eof: false,
                next_sequence: 0,
                outstanding: BTreeMap::new(),
                outstanding_bytes: 0,
                delivered_exit: false,
            }),
            changed: Condvar::new(),
            channel: Channel::new(|_| Ok(())),
        };
        session.stop();
        child.wait().unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while nix::sys::signal::kill(nix::unistd::Pid::from_raw(job_pid), None).is_ok()
            && std::time::Instant::now() < deadline
        {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(nix::sys::signal::kill(nix::unistd::Pid::from_raw(job_pid), None).is_err());
    }
}
