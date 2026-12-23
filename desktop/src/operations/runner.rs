use crate::repository::Repository;
use nix::sys::signal::{killpg, Signal};
use nix::unistd::Pid;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::ffi::OsString;
use std::io::{Read, Write};
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex};

pub type Progress = Arc<dyn Fn(String) + Send + Sync>;
const OUTPUT_LIMIT: usize = 32 * 1024 * 1024;
const DIAGNOSTIC_LIMIT: usize = 64 * 1024;

#[derive(Default)]
pub(crate) struct Cancellation {
    state: Mutex<CancellationState>,
}

#[derive(Default)]
struct CancellationState {
    cancelled: bool,
    process_group: Option<u32>,
}

thread_local! {
    static CANCELLATION: RefCell<Option<Arc<Cancellation>>> = const { RefCell::new(None) };
}

impl Cancellation {
    pub(crate) fn cancel(&self) -> Result<(), String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "Cancellation state is unavailable.")?;
        state.cancelled = true;
        if let Some(group) = state.process_group {
            match killpg(Pid::from_raw(group as i32), Signal::SIGKILL) {
                Ok(()) | Err(nix::errno::Errno::ESRCH) => {}
                Err(error) => return Err(format!("Could not stop the Git process group: {error}")),
            }
        }
        Ok(())
    }

    fn is_cancelled(&self) -> bool {
        self.state
            .lock()
            .map(|state| state.cancelled)
            .unwrap_or(true)
    }
}

pub(crate) fn with_cancellation<T>(cancellation: Arc<Cancellation>, task: impl FnOnce() -> T) -> T {
    with_cancellation_scope(Some(cancellation), task)
}

pub fn check_cancelled() -> Result<(), String> {
    let cancelled = CANCELLATION.with(|slot| {
        slot.borrow()
            .as_ref()
            .is_some_and(|cancellation| cancellation.is_cancelled())
    });
    if cancelled {
        return Err("Git operation cancelled before applying changes.".to_string());
    }
    Ok(())
}

pub fn without_cancellation<T>(task: impl FnOnce() -> T) -> T {
    with_cancellation_scope(None, task)
}

fn with_cancellation_scope<T>(
    cancellation: Option<Arc<Cancellation>>,
    task: impl FnOnce() -> T,
) -> T {
    struct Restore(Option<Arc<Cancellation>>);
    impl Drop for Restore {
        fn drop(&mut self) {
            CANCELLATION.with(|slot| {
                slot.replace(self.0.take());
            });
        }
    }
    let previous = CANCELLATION.with(|slot| slot.replace(cancellation));
    let _restore = Restore(previous);
    task()
}

fn wait_child(
    child: &mut Child,
    cancellation: Option<&Cancellation>,
) -> Result<ExitStatus, String> {
    let Some(cancellation) = cancellation else {
        return child
            .wait()
            .map_err(|error| format!("Could not wait for Git: {error}"));
    };
    loop {
        // Reaping and clearing the registered group share the cancellation lock, preventing a stale signal after PID reuse.
        let mut state = cancellation
            .state
            .lock()
            .map_err(|_| "Cancellation state is unavailable.")?;
        match child.try_wait() {
            Ok(Some(status)) => {
                state.process_group = None;
                return Ok(status);
            }
            Ok(None) => {}
            Err(error) => {
                state.process_group = None;
                return Err(format!("Could not wait for Git: {error}"));
            }
        }
        drop(state);
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}

pub fn quiet() -> Progress {
    Arc::new(|_| {})
}

pub fn git(repo: &Repository, args: &[&str], progress: &Progress) -> Result<Vec<u8>, String> {
    run(
        repo,
        &args.iter().map(OsString::from).collect::<Vec<_>>(),
        None,
        progress,
    )
}

pub fn run(
    repo: &Repository,
    args: &[OsString],
    input: Option<&[u8]>,
    progress: &Progress,
) -> Result<Vec<u8>, String> {
    run_inner(repo, args, input, progress, None)
}

pub fn run_with_index(
    repo: &Repository,
    args: &[OsString],
    input: Option<&[u8]>,
    progress: &Progress,
    index: &std::path::Path,
) -> Result<Vec<u8>, String> {
    run_inner(repo, args, input, progress, Some(index))
}

fn run_inner(
    repo: &Repository,
    args: &[OsString],
    input: Option<&[u8]>,
    progress: &Progress,
    index: Option<&std::path::Path>,
) -> Result<Vec<u8>, String> {
    let mut command = repo.git();
    if let Some(index) = index {
        command.env("GIT_INDEX_FILE", index);
    }
    // Interactive operations use the user's identity, credential helpers, hooks and transport configuration.
    command
        .env_remove("GIT_CONFIG_NOSYSTEM")
        .env_remove("GIT_CONFIG_GLOBAL")
        .env_remove("GIT_ATTR_NOSYSTEM")
        .env_remove("GIT_NO_LAZY_FETCH")
        .env_remove("GIT_ALLOW_PROTOCOL")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_EDITOR", "true")
        .env("GIT_SEQUENCE_EDITOR", "true")
        .args(args)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let cancellation = CANCELLATION.with(|slot| slot.borrow().clone());
    execute_command(command, input, progress, cancellation)
}

fn execute_command(
    mut command: Command,
    input: Option<&[u8]>,
    progress: &Progress,
    cancellation: Option<Arc<Cancellation>>,
) -> Result<Vec<u8>, String> {
    command.process_group(0);
    let mut child = if let Some(cancellation) = &cancellation {
        let mut state = cancellation
            .state
            .lock()
            .map_err(|_| "Cancellation state is unavailable.")?;
        if state.cancelled {
            return Err("Git operation cancelled.".to_string());
        }
        let child = command
            .spawn()
            .map_err(|error| format!("Could not start Git: {error}"))?;
        state.process_group = Some(child.id());
        child
    } else {
        command
            .spawn()
            .map_err(|error| format!("Could not start Git: {error}"))?
    };
    let mut stdout = child.stdout.take().expect("piped stdout");
    let mut stderr = child.stderr.take().expect("piped stderr");
    let stdin = child.stdin.take();
    std::thread::scope(|scope| {
        let writer = scope.spawn(move || -> Result<(), String> {
            if let (Some(mut stdin), Some(input)) = (stdin, input) {
                stdin
                    .write_all(input)
                    .map_err(|error| format!("Could not write Git input: {error}"))?;
            }
            Ok(())
        });
        let diagnostics = scope.spawn(move || -> Result<Vec<u8>, String> {
            let mut ring = VecDeque::with_capacity(DIAGNOSTIC_LIMIT);
            let mut buffer = [0; 4096];
            loop {
                let length = stderr
                    .read(&mut buffer)
                    .map_err(|error| format!("Could not read Git diagnostics: {error}"))?;
                if length == 0 {
                    break;
                }
                progress(String::from_utf8_lossy(&buffer[..length]).into_owned());
                for byte in &buffer[..length] {
                    if ring.len() == DIAGNOSTIC_LIMIT {
                        ring.pop_front();
                    }
                    ring.push_back(*byte);
                }
            }
            Ok(ring.into_iter().collect())
        });
        let mut output = Vec::new();
        let mut oversized = false;
        let mut buffer = [0; 8192];
        let read_result = loop {
            match stdout.read(&mut buffer) {
                Ok(0) => break Ok(()),
                Ok(length) => {
                    if output.len() + length <= OUTPUT_LIMIT {
                        output.extend_from_slice(&buffer[..length]);
                    } else {
                        oversized = true;
                    }
                }
                Err(error) => break Err(format!("Could not read Git output: {error}")),
            }
        };
        if read_result.is_err() {
            let _ = killpg(Pid::from_raw(child.id() as i32), Signal::SIGKILL);
        }
        let input_result = writer
            .join()
            .map_err(|_| "Git input worker failed.".to_string());
        let diagnostics = diagnostics
            .join()
            .map_err(|_| "Git diagnostic worker failed.".to_string());
        // Retain the unreaped leader and registered group until inherited streams close.
        let status = wait_child(&mut child, cancellation.as_deref());
        read_result?;
        let status = status?;
        if !status.success()
            && cancellation
                .as_ref()
                .is_some_and(|cancellation| cancellation.is_cancelled())
        {
            return Err(
                "Git operation cancelled. Review the refreshed repository state before continuing."
                    .to_string(),
            );
        }
        let diagnostics = diagnostics??;
        if !status.success() {
            let details = String::from_utf8_lossy(&diagnostics);
            return Err(format!("Git failed ({status}): {}", details.trim()));
        }
        input_result??;
        if oversized {
            return Err("Git output exceeded the 32 MiB limit.".to_string());
        }
        Ok(output)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn cancellation_stops_current_process_and_does_not_affect_another_scope() {
        let cancellation = Arc::new(Cancellation::default());
        let worker_cancellation = cancellation.clone();
        let started = Instant::now();
        let worker = std::thread::spawn(move || {
            let mut command = Command::new("/bin/sleep");
            command
                .arg("30")
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            execute_command(command, None, &quiet(), Some(worker_cancellation))
        });
        while cancellation.state.lock().unwrap().process_group.is_none() {
            assert!(
                started.elapsed() < Duration::from_secs(5),
                "sleep process did not start"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
        cancellation.cancel().unwrap();
        let error = worker.join().unwrap().unwrap_err();
        assert!(error.contains("cancelled"));
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(cancellation.state.lock().unwrap().process_group.is_none());

        let mut command = Command::new("/usr/bin/true");
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        assert!(execute_command(
            command,
            None,
            &quiet(),
            Some(Arc::new(Cancellation::default()))
        )
        .is_ok());
    }

    #[test]
    fn cancelled_scope_cannot_start_a_followup_command() {
        let cancellation = Arc::new(Cancellation::default());
        cancellation.cancel().unwrap();
        let mut command = Command::new("/usr/bin/true");
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        assert!(execute_command(command, None, &quiet(), Some(cancellation))
            .unwrap_err()
            .contains("cancelled"));
    }

    #[test]
    fn atomic_scope_finishes_and_restores_pending_cancellation() {
        let cancellation = Arc::new(Cancellation::default());
        with_cancellation(cancellation.clone(), || {
            without_cancellation(|| {
                cancellation.cancel().unwrap();
                assert!(CANCELLATION.with(|slot| slot.borrow().is_none()));
                assert!(check_cancelled().is_ok());
            });
            assert!(check_cancelled().unwrap_err().contains("cancelled"));
            assert!(CANCELLATION.with(|slot| slot.borrow().is_some()));
        });
        assert!(CANCELLATION.with(|slot| slot.borrow().is_none()));
    }
}
