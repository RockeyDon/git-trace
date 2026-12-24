use serde::Serialize;
use std::io::{self, BufReader, Read};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{ChildStdout, Command, ExitStatus, Output, Stdio};

const GIT: &str = "/usr/bin/git";
pub(crate) const MAX_DIFF_BYTES: usize = 1024 * 1024;
pub(crate) const MAX_ERROR_BYTES: u64 = 8192;

#[derive(Clone, Debug)]
pub struct Repository {
    pub(crate) root: PathBuf,
}

impl Repository {
    pub(crate) fn inspect_directory(path: &Path) -> Result<(PathBuf, bool), String> {
        let path = normalize_directory(path)?;
        match probe_repository(&path)? {
            Probe::Repository(root) => Ok((root, true)),
            Probe::NoRepository => Ok((path, false)),
            Probe::Bare => Err("Bare Git repositories are not supported.".into()),
            Probe::Invalid(error) => Err(error),
        }
    }

    pub fn discover_or_init(path: &Path) -> Result<Self, String> {
        let path = normalize_directory(path)?;
        match probe_repository(&path)? {
            Probe::Repository(root) => Ok(Self { root }),
            Probe::NoRepository => {
                let mut git = clean_git_environment();
                let output = git
                    .current_dir(&path)
                    .args(["init", "--quiet", "--initial-branch=main"])
                    .output()
                    .map_err(|error| {
                        format!("Could not start Git to initialize repository: {error}")
                    })?;
                if !output.status.success() {
                    return Err(git_failure(
                        "initialize repository",
                        output.status,
                        &output.stderr,
                    ));
                }
                Self::discover(&path)
            }
            Probe::Bare => Err("Bare Git repositories are not supported.".to_string()),
            Probe::Invalid(error) => Err(error),
        }
    }

    pub fn discover(path: &Path) -> Result<Self, String> {
        let path = normalize_directory(path)?;
        match probe_repository(&path)? {
            Probe::Repository(root) => Ok(Self { root }),
            Probe::NoRepository => Err("Directory is not inside a Git work tree.".to_string()),
            Probe::Bare => Err("Bare Git repositories are not supported.".to_string()),
            Probe::Invalid(error) => Err(error),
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

fn normalize_directory(path: &Path) -> Result<PathBuf, String> {
    let path = path
        .canonicalize()
        .map_err(|error| format!("Could not access project directory: {error}"))?;
    if !path.is_dir() {
        return Err("Project path is not a directory.".to_string());
    }
    if path
        .components()
        .any(|component| component.as_os_str() == ".git")
    {
        return Err("Git metadata directories are not project paths.".to_string());
    }
    Ok(path)
}

enum Probe {
    Repository(PathBuf),
    NoRepository,
    Bare,
    Invalid(String),
}

fn probe_repository(path: &Path) -> Result<Probe, String> {
    let mut bare = clean_git_environment();
    let output = bare
        .current_dir(path)
        .args(["rev-parse", "--is-bare-repository"])
        .output()
        .map_err(|error| format!("Could not start Git to discover repository: {error}"))?;
    if output.status.success() && output.stdout.trim_ascii() == b"true" {
        return Ok(Probe::Bare);
    }
    let mut git = clean_git_environment();
    let output = git
        .current_dir(path)
        .args(["rev-parse", "--show-toplevel", "--is-inside-work-tree"])
        .output()
        .map_err(|error| format!("Could not start Git to discover repository: {error}"))?;
    if !output.status.success() {
        return Ok(
            if has_git_metadata(path) || !is_missing_repository(&output.stderr) {
                Probe::Invalid("Git repository metadata is invalid.".to_string())
            } else {
                Probe::NoRepository
            },
        );
    }
    let lines: Vec<_> = output
        .stdout
        .split(|byte| *byte == b'\n')
        .filter(|line| !line.is_empty())
        .collect();
    let [root, inside] = lines.as_slice() else {
        return Ok(Probe::Invalid(
            "Git repository root contains an unsupported newline or Git returned malformed data."
                .to_string(),
        ));
    };
    if inside != b"true" {
        return Ok(Probe::Bare);
    }
    let root = PathBuf::from(display(root))
        .canonicalize()
        .map_err(|error| format!("Could not normalize repository root: {error}"))?;
    if !root.is_dir() {
        return Ok(Probe::Invalid(
            "Git repository root is not a directory.".to_string(),
        ));
    }
    Ok(Probe::Repository(root))
}

fn is_missing_repository(stderr: &[u8]) -> bool {
    String::from_utf8_lossy(stderr).contains("not a git repository")
}

fn has_git_metadata(path: &Path) -> bool {
    path.ancestors()
        .any(|ancestor| ancestor.join(".git").symlink_metadata().is_ok())
}

fn clean_git_environment() -> Command {
    let mut git = Command::new(GIT);
    for (key, _) in std::env::vars_os().filter(|(key, _)| key.as_bytes().starts_with(b"GIT_")) {
        git.env_remove(key);
    }
    git.env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .stdin(Stdio::null());
    git
}

#[cfg(test)]
mod tests;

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

pub(crate) fn run_bounded(
    command: &mut Command,
    action: &str,
    limit: usize,
) -> Result<Output, String> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not start Git to {action}: {error}"))?;
    let stdout = child.stdout.take().expect("piped Git stdout");
    let stderr = child.stderr.take().expect("piped Git stderr");
    let mut output = Vec::new();
    let mut errors = Vec::new();
    let mut failure = None;
    std::thread::scope(|scope| {
        let (sender, receiver) = std::sync::mpsc::channel();
        for (is_stdout, reader, maximum) in [
            (true, Box::new(stdout) as Box<dyn Read + Send>, limit),
            (false, Box::new(stderr) as Box<dyn Read + Send>, 64 * 1024),
        ] {
            let sender = sender.clone();
            scope.spawn(move || {
                let mut bytes = Vec::new();
                let result = reader
                    .take(maximum as u64 + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|error| format!("Could not read Git output to {action}: {error}"))
                    .and_then(|_| {
                        if bytes.len() > maximum {
                            let stream = if is_stdout {
                                "stdout 标准输出"
                            } else {
                                "stderr 错误输出"
                            };
                            Err(format!(
                                "Git {action} {stream}超过 {maximum} 字节上限，已终止读取。"
                            ))
                        } else {
                            Ok(bytes)
                        }
                    });
                let _ = sender.send((is_stdout, result));
            });
        }
        drop(sender);
        for (is_stdout, result) in receiver {
            match result {
                Ok(bytes) if is_stdout => output = bytes,
                Ok(bytes) => errors = bytes,
                Err(error) => {
                    if failure.is_none() {
                        failure = Some(error);
                        let _ = child.kill();
                    }
                }
            }
        }
    });
    let status = child
        .wait()
        .map_err(|error| format!("Could not reap Git after {action}: {error}"))?;
    if let Some(error) = failure {
        return Err(error);
    }
    Ok(Output {
        status,
        stdout: output,
        stderr: errors,
    })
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
