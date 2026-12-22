use crate::repository::{display, git_failure, Repository};
use nix::sys::signal::{killpg, Signal};
use nix::unistd::Pid;
use serde::Serialize;
use std::io::{self, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

const QUERY_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_OUTPUT_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryInfo {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBranches {
    pub current_branch: Option<String>,
    pub detached: bool,
    pub branches: Vec<SidebarRef>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarRef {
    pub name: String,
    pub oid: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashEntry {
    pub id: String,
    pub oid: String,
    pub branch: Option<String>,
    pub name: String,
}

impl Repository {
    pub fn load_repository_info(&self) -> Result<RepositoryInfo, String> {
        let deadline = Instant::now() + QUERY_TIMEOUT;
        let output = query(
            self.git().args(["rev-parse", "--show-toplevel"]),
            "load repository information",
            deadline,
        )?;
        let path = display(output.strip_suffix(b"\n").unwrap_or(&output));
        let name = Path::new(&path)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.clone());
        Ok(RepositoryInfo { name, path })
    }

    pub fn load_local_branches(&self) -> Result<LocalBranches, String> {
        let deadline = Instant::now() + QUERY_TIMEOUT;
        let head = run_bounded(
            self.git().args(["symbolic-ref", "--quiet", "HEAD"]),
            "load current branch",
            deadline,
        )?;
        let current_branch = if head.status.success() {
            let name = head.stdout.strip_suffix(b"\n").unwrap_or(&head.stdout);
            let name = name
                .strip_prefix(b"refs/heads/")
                .ok_or("Git returned an invalid current branch.")?;
            Some(display(name))
        } else if head.status.code() == Some(1) {
            None
        } else {
            return Err(git_failure(
                "load current branch",
                head.status,
                &head.stderr,
            ));
        };
        let branches = self.sidebar_refs("refs/heads/", "load local branches", deadline)?;
        Ok(LocalBranches {
            detached: current_branch.is_none(),
            current_branch,
            branches,
        })
    }

    pub fn load_remote_branches(&self) -> Result<Vec<SidebarRef>, String> {
        self.sidebar_refs(
            "refs/remotes/",
            "load remote branches",
            Instant::now() + QUERY_TIMEOUT,
        )
    }

    pub fn load_tags(&self) -> Result<Vec<SidebarRef>, String> {
        let deadline = Instant::now() + QUERY_TIMEOUT;
        let output = query(
            self.git().args([
                "for-each-ref",
                "--sort=refname",
                "--format=%(refname)%00%(objectname)%00%(objecttype)%00",
                "refs/tags/",
            ]),
            "load tags",
            deadline,
        )?;
        let records = ref_records(&output)?;
        let mut revisions = Vec::new();
        for fields in &records {
            if fields[2] == b"tag" {
                revisions.extend_from_slice(fields[1]);
                revisions.extend_from_slice(b"^{}\n");
            }
        }
        let peeled = if revisions.is_empty() {
            Vec::new()
        } else {
            let result = run_until(
                self.git().args(["cat-file", "--batch-check=%(objectname)"]),
                "peel tags",
                deadline,
                MAX_OUTPUT_BYTES,
                Some(&revisions),
            )?;
            if !result.status.success() {
                return Err(git_failure("peel tags", result.status, &result.stderr));
            }
            result.stdout
        };
        let mut peeled = peeled.split(|byte| *byte == b'\n');
        let tags = records
            .into_iter()
            .map(|fields| {
                let name = ref_name(fields[0], b"refs/tags/")?;
                let oid = if fields[2] == b"tag" {
                    // Batch ^{} follows nested annotated tags without a process per tag.
                    let oid = peeled.next().ok_or("Git returned too few peeled tags.")?;
                    if !matches!(oid.len(), 40 | 64) || !oid.iter().all(u8::is_ascii_hexdigit) {
                        return Err("Git returned an invalid peeled tag object ID.".into());
                    }
                    display(oid)
                } else {
                    display(fields[1])
                };
                Ok(SidebarRef { name, oid })
            })
            .collect::<Result<Vec<_>, String>>()?;
        if peeled.next() != Some(b"".as_slice()) || peeled.next().is_some() {
            return Err("Git returned invalid peeled tag records.".into());
        }
        Ok(tags)
    }

    pub fn load_stashes(&self) -> Result<Vec<StashEntry>, String> {
        let deadline = Instant::now() + QUERY_TIMEOUT;
        let exists = run_bounded(
            self.git()
                .args(["show-ref", "--verify", "--quiet", "refs/stash"]),
            "find stashes",
            deadline,
        )?;
        if exists.status.code() == Some(1) {
            return Ok(Vec::new());
        }
        if !exists.status.success() {
            return Err(git_failure("find stashes", exists.status, &exists.stderr));
        }
        let output = query(
            self.git().args([
                "reflog",
                "show",
                "--no-show-signature",
                "--no-notes",
                "--no-decorate",
                "--no-color",
                "--no-patch",
                "--format=%H%x00%gs",
                "-z",
                "refs/stash",
            ]),
            "load stashes",
            deadline,
        )?;
        if output.is_empty() {
            return Ok(Vec::new());
        }
        let records = output
            .strip_suffix(b"\0")
            .ok_or("Git returned an unterminated stash record.")?;
        let fields: Vec<_> = records.split(|byte| *byte == 0).collect();
        let (records, remainder) = fields.as_chunks::<2>();
        if !remainder.is_empty() {
            return Err("Git returned invalid stash records.".into());
        }
        records
            .iter()
            .enumerate()
            .map(|(index, fields)| {
                let subject = display(fields[1]);
                let (branch, name) = stash_subject(&subject);
                Ok(StashEntry {
                    id: format!("stash@{{{index}}}"),
                    oid: display(fields[0]),
                    branch,
                    name,
                })
            })
            .collect()
    }

    fn sidebar_refs(
        &self,
        namespace: &str,
        action: &str,
        deadline: Instant,
    ) -> Result<Vec<SidebarRef>, String> {
        let output = query(
            self.git().args([
                "for-each-ref",
                "--sort=refname",
                "--format=%(refname)%00%(objectname)%00%(symref)%00",
                namespace,
            ]),
            action,
            deadline,
        )?;
        ref_records(&output)?
            .into_iter()
            .filter(|fields| fields[2].is_empty())
            .map(|fields| {
                Ok(SidebarRef {
                    name: ref_name(fields[0], namespace.as_bytes())?,
                    oid: display(fields[1]),
                })
            })
            .collect()
    }
}

fn ref_name(bytes: &[u8], namespace: &[u8]) -> Result<String, String> {
    bytes
        .strip_prefix(namespace)
        .map(display)
        .ok_or_else(|| "Git returned a reference outside the requested namespace.".into())
}

fn ref_records(output: &[u8]) -> Result<Vec<[&[u8]; 3]>, String> {
    // Git forbids line breaks in reference names. NUL separates every field, including empty symbolic targets.
    if output.is_empty() {
        return Ok(Vec::new());
    }
    output
        .strip_suffix(b"\n")
        .ok_or("Git returned an unterminated reference record.")?
        .split(|byte| *byte == b'\n')
        .map(|record| {
            let fields: Vec<_> = record.split(|byte| *byte == 0).collect();
            match fields.as_slice() {
                [name, oid, extra, []] => Ok([*name, *oid, *extra]),
                _ => Err("Git returned invalid reference records.".into()),
            }
        })
        .collect()
}

fn stash_subject(subject: &str) -> (Option<String>, String) {
    let standard = subject
        .strip_prefix("On ")
        .or_else(|| subject.strip_prefix("WIP on "));
    if let Some(standard) = standard {
        let mut fields = standard.splitn(2, ": ");
        if let (Some(branch), Some(name)) = (fields.next(), fields.next()) {
            if !branch.is_empty() && branch != "(no branch)" {
                return (Some(branch.to_owned()), name.to_owned());
            }
        }
    }
    (None, subject.to_owned())
}

fn query(command: &mut Command, action: &str, deadline: Instant) -> Result<Vec<u8>, String> {
    let output = run_bounded(command, action, deadline)?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(git_failure(action, output.status, &output.stderr))
    }
}

fn run_bounded(command: &mut Command, action: &str, deadline: Instant) -> Result<Output, String> {
    run_until(command, action, deadline, MAX_OUTPUT_BYTES, None)
}

#[cfg(test)]
fn run_with_limits(
    command: &mut Command,
    action: &str,
    timeout: Duration,
    max_bytes: usize,
) -> Result<Output, String> {
    run_until(command, action, Instant::now() + timeout, max_bytes, None)
}

fn run_until(
    command: &mut Command,
    action: &str,
    deadline: Instant,
    max_bytes: usize,
    input: Option<&[u8]>,
) -> Result<Output, String> {
    if Instant::now() >= deadline {
        return Err(format!("Git timed out while trying to {action}."));
    }
    let mut child = command
        .process_group(0)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not start Git to {action}: {error}"))?;
    let group = Pid::from_raw(child.id() as i32);
    let result = (|| {
        let mut stdout = child.stdout.take().expect("piped Git stdout");
        let mut stderr = child.stderr.take().expect("piped Git stderr");
        let mut stdin = child.stdin.take();
        nonblocking(&stdout)
            .and_then(|_| nonblocking(&stderr))
            .map_err(|error| format!("Could not read Git to {action}: {error}"))?;
        if let Some(stdin) = &stdin {
            nonblocking(stdin)
                .map_err(|error| format!("Could not write Git input to {action}: {error}"))?;
        }
        let mut input = input.unwrap_or_default();
        let mut out = Vec::new();
        let mut err = Vec::new();
        let mut out_eof = false;
        let mut err_eof = false;
        let mut status = None;
        loop {
            if Instant::now() >= deadline {
                return Err(format!("Git timed out while trying to {action}."));
            }
            if let Some(pipe) = &mut stdin {
                match pipe.write(&input[..input.len().min(65536)]) {
                    Ok(count) => input = &input[count..],
                    Err(error)
                        if matches!(
                            error.kind(),
                            io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                        ) => {}
                    Err(error) => {
                        return Err(format!("Could not write Git input to {action}: {error}"))
                    }
                }
                if input.is_empty() {
                    stdin = None;
                }
            }
            let remaining = max_bytes.saturating_sub(out.len() + err.len());
            read_available(&mut stdout, &mut out, &mut out_eof, remaining)?;
            let remaining = max_bytes.saturating_sub(out.len() + err.len());
            read_available(&mut stderr, &mut err, &mut err_eof, remaining)?;
            if out.len() + err.len() > max_bytes {
                return Err(format!(
                    "Git output exceeded {max_bytes} bytes while trying to {action}."
                ));
            }
            if status.is_none() {
                status = child
                    .try_wait()
                    .map_err(|error| format!("Could not wait for Git to {action}: {error}"))?;
            }
            if out_eof && err_eof {
                if let Some(status) = status {
                    return Ok(Output {
                        status,
                        stdout: out,
                        stderr: err,
                    });
                }
            }
            let mut descriptors = [
                nix::libc::pollfd {
                    fd: if out_eof { -1 } else { stdout.as_raw_fd() },
                    events: nix::libc::POLLIN,
                    revents: 0,
                },
                nix::libc::pollfd {
                    fd: if err_eof { -1 } else { stderr.as_raw_fd() },
                    events: nix::libc::POLLIN,
                    revents: 0,
                },
                nix::libc::pollfd {
                    fd: stdin.as_ref().map_or(-1, AsRawFd::as_raw_fd),
                    events: nix::libc::POLLOUT,
                    revents: 0,
                },
            ];
            // The descriptors remain owned by this scope for the duration of poll.
            let polled =
                unsafe { nix::libc::poll(descriptors.as_mut_ptr(), descriptors.len() as _, 10) };
            if polled < 0 && io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                return Err(format!(
                    "Could not poll Git output to {action}: {}",
                    io::Error::last_os_error()
                ));
            }
        }
    })();
    // The group also contains helpers that might retain a pipe after the Git parent exits.
    let _ = killpg(group, Signal::SIGKILL);
    let _ = child.kill();
    let reaped = child
        .wait()
        .map_err(|error| format!("Could not reap Git to {action}: {error}"));
    match result {
        Ok(output) => reaped.map(|_| output),
        Err(error) => Err(error),
    }
}

fn nonblocking(pipe: &impl AsRawFd) -> io::Result<()> {
    // fcntl only changes flags on the live descriptor borrowed from the child pipe.
    let flags = unsafe { nix::libc::fcntl(pipe.as_raw_fd(), nix::libc::F_GETFL) };
    if flags < 0
        || unsafe {
            nix::libc::fcntl(
                pipe.as_raw_fd(),
                nix::libc::F_SETFL,
                flags | nix::libc::O_NONBLOCK,
            )
        } < 0
    {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn read_available(
    pipe: &mut impl Read,
    retained: &mut Vec<u8>,
    eof: &mut bool,
    remaining: usize,
) -> Result<(), String> {
    if *eof {
        return Ok(());
    }
    let mut buffer = [0; 65536];
    let length = buffer.len().min(remaining.saturating_add(1));
    match pipe.read(&mut buffer[..length]) {
        Ok(0) => *eof = true,
        Ok(count) => retained.extend_from_slice(&buffer[..count]),
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
            ) => {}
        Err(error) => return Err(format!("Could not read Git output: {error}")),
    }
    Ok(())
}

#[cfg(test)]
mod tests;
