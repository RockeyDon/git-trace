use serde::Serialize;
use std::io::{self, BufReader, Read};
use std::os::unix::ffi::OsStrExt;
use std::path::PathBuf;
use std::process::{ChildStdout, Command, ExitStatus, Output, Stdio};

const REPOSITORY: &str = "/Users/rockeydon/Projects/ai-precisecheck/knowledge-admin";
const GIT: &str = "/usr/bin/git";
pub(crate) const MAX_DIFF_BYTES: usize = 1024 * 1024;
pub(crate) const MAX_ERROR_BYTES: u64 = 8192;

pub struct Repository {
    pub(crate) root: PathBuf,
}

impl Repository {
    pub fn fixed() -> Self {
        Self {
            root: PathBuf::from(REPOSITORY),
        }
    }

    pub(crate) fn git(&self) -> Command {
        let mut git = Command::new(GIT);
        // Launching from a terminal with Git-specific environment must not redirect this repository or enable tracing.
        for (key, _) in std::env::vars_os().filter(|(key, _)| key.as_bytes().starts_with(b"GIT_")) {
            git.env_remove(key);
        }
        git.current_dir(&self.root)
            .arg("--git-dir")
            .arg(self.root.join(".git"))
            .arg("--work-tree")
            .arg(&self.root)
            .args([
                "--no-pager",
                "--no-optional-locks",
                "--no-replace-objects",
                "--literal-pathspecs",
                "-c",
                "core.quotePath=true",
                "-c",
                "core.fsmonitor=false",
            ])
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_ATTR_NOSYSTEM", "1")
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_ALLOW_PROTOCOL", "")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("LC_ALL", "C")
            .stdin(Stdio::null());
        git
    }
}

#[derive(Debug, Serialize)]
pub struct FileDiff {
    pub(crate) kind: DiffKind,
    pub(crate) text: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DiffKind {
    Text,
    Binary,
    Empty,
    TooLarge,
}

impl FileDiff {
    pub(crate) fn state(kind: DiffKind) -> Self {
        Self {
            kind,
            text: String::new(),
        }
    }
}

pub(crate) fn run(git: &mut Command, action: &str) -> Result<Output, String> {
    git.output()
        .map_err(|error| format!("Could not start Git to {action}: {error}"))
}

pub(crate) fn checked(output: Output, action: &str) -> Result<Vec<u8>, String> {
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(git_failure(action, output.status, &output.stderr))
    }
}

pub(crate) fn git_failure(action: &str, status: ExitStatus, stderr: &[u8]) -> String {
    let stderr = display(&stderr[..stderr.len().min(MAX_ERROR_BYTES as usize)]);
    let stderr = stderr.trim();
    if stderr.is_empty() {
        format!("Git could not {action} ({status}).")
    } else {
        format!("Git could not {action}: {stderr}")
    }
}

pub(crate) fn display(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

// The reader bounds what it retains from stdout and reports whether it reached EOF.
// Stop the child if the reader didn't reach EOF, and always reap it and drain stderr.
pub(crate) fn read_diff<T>(
    command: Command,
    read: impl FnOnce(&mut BufReader<ChildStdout>) -> Result<(T, bool), String>,
) -> Result<T, String> {
    read_diff_with_changes(command, false, read)
}

pub(crate) fn read_diff_with_changes<T>(
    mut command: Command,
    allow_changes_exit: bool,
    read: impl FnOnce(&mut BufReader<ChildStdout>) -> Result<(T, bool), String>,
) -> Result<T, String> {
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not start Git to load file diff: {error}"))?;
    let mut stdout = BufReader::new(child.stdout.take().expect("piped Git stdout"));
    let mut stderr = child.stderr.take().expect("piped Git stderr");
    std::thread::scope(|scope| {
        let stderr_reader = scope.spawn(move || {
            let mut retained = Vec::new();
            stderr
                .by_ref()
                .take(MAX_ERROR_BYTES)
                .read_to_end(&mut retained)?;
            io::copy(&mut stderr, &mut io::sink())?;
            Ok::<_, io::Error>(retained)
        });
        let result = read(&mut stdout);
        let process_error = |error| format!("Could not wait for Git file diff: {error}");
        let killed = !matches!(&result, Ok((_, true)))
            && child.try_wait().map_err(process_error)?.is_none()
            && child.kill().is_ok();
        drop(stdout);
        let status = child.wait().map_err(process_error)?;
        let stderr = stderr_reader
            .join()
            .map_err(|_| "Could not read Git diagnostics.".to_string())?
            .map_err(patch_io)?;
        if !(status.success()
            || killed
            || allow_changes_exit && status.code() == Some(1) && stderr.is_empty())
        {
            return Err(git_failure("load file diff", status, &stderr));
        }
        result.map(|(value, _)| value)
    })
}

pub(crate) fn patch_io(error: io::Error) -> String {
    format!("Could not read Git file diff: {error}")
}
