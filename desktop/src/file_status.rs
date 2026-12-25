use crate::repository::{
    checked, display, patch_io, read_diff_with_changes, run, DiffKind, FileDiff, Repository,
    MAX_DIFF_BYTES,
};
use serde::Serialize;
use std::ffi::OsStr;
use std::io::{Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::path::{Component, Path};
use std::process::{Command, Output, Stdio};
use std::sync::Mutex;

const MAX_STATUS_BYTES: usize = 16 * 1024 * 1024;
const MAX_STATUS_ENTRIES: usize = 100_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStatus {
    snapshot_id: String,
    entries: Vec<FileStatusEntry>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileStatusEntry {
    id: String,
    path: String,
    old_path: Option<String>,
    group: Group,
    status: char,
    actionable: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Group {
    Staged,
    Unstaged,
}

#[derive(Default)]
pub struct FileStatusState(Mutex<StatusState>);
pub(crate) type ResolvedFile = (Vec<u8>, Option<Vec<u8>>, String, u8);

#[derive(Default)]
struct StatusState {
    generation: u64,
    snapshot: Option<Snapshot>,
}

struct Item {
    path: Vec<u8>,
    old_path: Option<Vec<u8>>,
    group: Group,
    status: u8,
    actionable: bool,
}

struct Snapshot {
    porcelain: Vec<u8>,
    items: Vec<Item>,
    head: Option<String>,
}

impl FileStatusState {
    pub(crate) fn verify_commit_snapshot(
        &self,
        repository: &Repository,
        snapshot_id: &str,
    ) -> Result<(), String> {
        let state = self.lock()?;
        let snapshot = state
            .snapshot
            .as_ref()
            .filter(|_| snapshot_id == state.generation.to_string())
            .ok_or("文件状态已变化，请核对刷新后的暂存内容再提交。")?;
        snapshot.verify(repository)?;
        if snapshot.items.iter().any(|item| item.status == b'U') {
            return Err("存在未解决的冲突，请解决并暂存后再提交。".into());
        }
        if !snapshot
            .items
            .iter()
            .any(|item| item.group == Group::Staged)
        {
            return Err("没有已暂存的改动，请先暂存要提交的文件。".into());
        }
        Ok(())
    }

    pub(crate) fn resolve_operation(
        &self,
        repository: &Repository,
        snapshot_id: &str,
        entry_id: &str,
    ) -> Result<ResolvedFile, String> {
        let state = self.lock()?;
        let (snapshot, item) = state.resolve(snapshot_id, entry_id)?;
        snapshot.verify(repository)?;
        if !item.actionable || item.status == b'U' {
            return Err("该文件当前不支持此操作。".into());
        }
        Ok((
            item.path.clone(),
            item.old_path.clone(),
            if item.group == Group::Staged {
                "staged"
            } else {
                "unstaged"
            }
            .into(),
            item.status,
        ))
    }

    pub(crate) fn open_file(
        &self,
        repository: &Repository,
        snapshot_id: &str,
        entry_id: &str,
    ) -> Result<(), String> {
        let state = self.lock()?;
        let (snapshot, item) = state.resolve(snapshot_id, entry_id)?;
        snapshot.verify(repository)?;
        let path = local_path(&item.path)?;
        check_worktree_path(repository, path, false)?;
        let absolute = repository.root.join(path);
        if !absolute.try_exists().map_err(|error| error.to_string())? {
            return Err("文件不存在，无法打开。".into());
        }
        checked(
            run(
                std::process::Command::new("/usr/bin/open").arg(&absolute),
                "open file",
            )?,
            "open file",
        )?;
        Ok(())
    }

    pub fn load(&self, repository: &Repository) -> Result<FileStatus, String> {
        self.lock()?.refresh(repository)
    }

    pub fn diff(
        &self,
        repository: &Repository,
        snapshot_id: &str,
        entry_id: &str,
    ) -> Result<FileDiff, String> {
        let state = self.lock()?;
        let (snapshot, item) = state.resolve(snapshot_id, entry_id)?;
        snapshot.verify(repository)?;
        if item.status == b'U' {
            return Err("存在未解决的冲突，无法显示单侧差异。".into());
        }
        let path = local_path(&item.path)?;
        let untracked = item.status == b'?';
        let mut command = repository.git();
        command.args([
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--submodule=short",
            "--patch",
        ]);
        if untracked {
            check_worktree_path(repository, path, false)?;
            command.args(["--no-index", "--", "/dev/null"]).arg(path);
        } else {
            if item.group == Group::Staged {
                command.arg("--cached");
            }
            command.arg(if item.old_path.is_some() {
                "--find-renames"
            } else {
                "--no-renames"
            });
            command.arg("--").arg(path);
            if let Some(old_path) = &item.old_path {
                command.arg(local_path(old_path)?);
            }
        }
        read_diff_with_changes(command, untracked, |reader| {
            let mut bytes = Vec::new();
            reader
                .take(MAX_DIFF_BYTES as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(patch_io)?;
            if bytes.len() > MAX_DIFF_BYTES {
                return Ok((FileDiff::state(DiffKind::TooLarge), false));
            }
            let text = display(&bytes);
            let diff = if text.lines().any(|line| line.starts_with("Binary files ")) {
                FileDiff::state(DiffKind::Binary)
            } else if text.lines().any(|line| line.starts_with("@@ ")) {
                FileDiff {
                    kind: DiffKind::Text,
                    text,
                }
            } else {
                FileDiff::state(DiffKind::Empty)
            };
            Ok((diff, true))
        })
    }

    pub fn set_staged(
        &self,
        repository: &Repository,
        snapshot_id: &str,
        entry_id: &str,
        staged: bool,
    ) -> Result<FileStatus, String> {
        // This guard covers validation, mutation and refresh together. External Git processes still use Git's index lock.
        let mut state = self.lock()?;
        let (snapshot, item) = state.resolve(snapshot_id, entry_id)?;
        if !item.actionable || staged != (item.group == Group::Unstaged) {
            return Err("该文件不能执行此暂存操作，请刷新文件状态。".into());
        }
        snapshot.verify(repository)?;
        let mut paths = vec![item.path.as_slice()];
        if let Some(old_path) = &item.old_path {
            paths.push(old_path);
        }
        let mut command = repository.git();
        command.args(["-c", "core.hooksPath=/dev/null"]);
        if staged {
            for path in &paths {
                check_worktree_path(repository, local_path(path)?, true)?;
            }
            command.args(["update-index", "--add", "--remove", "-z", "--stdin"]);
            run_index(command, nul_paths(&paths), "stage file")?;
        } else if let Some(head) = &snapshot.head {
            let paths = paths
                .iter()
                .map(|p| local_path(p))
                .collect::<Result<Vec<_>, _>>()?;
            // Do not allow reset's pathspec to touch indexed descendants of an entry that became a directory.
            let mut indexed = repository.git();
            let indexed = checked(
                run(
                    indexed.args(["ls-files", "-z", "--"]).args(&paths),
                    "check index paths",
                )?,
                "check index paths",
            )?;
            if indexed
                .split(|&b| b == 0)
                .filter(|p| !p.is_empty())
                .any(|p| !paths.iter().any(|part| part.as_os_str().as_bytes() == p))
            {
                return Err("该路径包含其他暂存文件，无法安全地取消暂存。".into());
            }
            command.args(["reset", "-q", head, "--"]).args(&paths);
            checked(run(&mut command, "unstage file")?, "unstage file")?;
        } else {
            command.args(["update-index", "--force-remove", "-z", "--stdin"]);
            run_index(command, nul_paths(&paths), "unstage file")?;
        }
        state.snapshot = None;
        state.refresh(repository)
    }

    pub fn set_group_staged(
        &self,
        repository: &Repository,
        snapshot_id: &str,
        group: Group,
        staged: bool,
    ) -> Result<FileStatus, String> {
        let mut state = self.lock()?;
        let snapshot = state
            .snapshot
            .as_ref()
            .filter(|_| snapshot_id == state.generation.to_string())
            .ok_or("文件状态已变化，请刷新后重试。")?;
        snapshot.verify(repository)?;
        let items: Vec<_> = snapshot
            .items
            .iter()
            .filter(|item| item.group == group && item.actionable)
            .collect();
        if items.is_empty() {
            return state.refresh(repository);
        }
        let paths: Vec<&[u8]> = items
            .iter()
            .flat_map(|item| std::iter::once(item.path.as_slice()).chain(item.old_path.as_deref()))
            .collect();
        if staged {
            for item in &items {
                check_worktree_path(repository, local_path(&item.path)?, true)?;
                if let Some(old_path) = &item.old_path {
                    check_worktree_path(repository, local_path(old_path)?, true)?;
                }
            }
            let mut command = repository.git();
            command.args([
                "-c",
                "core.hooksPath=/dev/null",
                "update-index",
                "--add",
                "--remove",
                "-z",
                "--stdin",
            ]);
            run_index(command, nul_paths(&paths), "stage all files")?;
        } else if let Some(head) = &snapshot.head {
            let paths = paths
                .iter()
                .map(|path| local_path(path))
                .collect::<Result<Vec<_>, _>>()?;
            let mut command = repository.git();
            command.args([
                "reset",
                "-q",
                head,
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
            ]);
            run_index(
                command,
                nul_paths(
                    &paths
                        .iter()
                        .map(|path| path.as_os_str().as_bytes())
                        .collect::<Vec<_>>(),
                ),
                "unstage all files",
            )?;
        } else {
            let mut command = repository.git();
            command.args([
                "-c",
                "core.hooksPath=/dev/null",
                "update-index",
                "--force-remove",
                "-z",
                "--stdin",
            ]);
            run_index(command, nul_paths(&paths), "unstage all files")?;
        }
        state.snapshot = None;
        state.refresh(repository)
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, StatusState>, String> {
        self.0.lock().map_err(|_| "文件状态不可用。".to_string())
    }
}

impl StatusState {
    fn refresh(&mut self, repository: &Repository) -> Result<FileStatus, String> {
        let snapshot = Snapshot::read(repository)?;
        if !self
            .snapshot
            .as_ref()
            .is_some_and(|previous| previous.porcelain == snapshot.porcelain)
        {
            self.generation += 1;
        }
        let result = FileStatus {
            snapshot_id: self.generation.to_string(),
            entries: snapshot
                .items
                .iter()
                .enumerate()
                .map(|(index, item)| FileStatusEntry {
                    id: index.to_string(),
                    path: display(&item.path),
                    old_path: item.old_path.as_deref().map(display),
                    group: item.group,
                    status: char::from(item.status),
                    actionable: item.actionable,
                })
                .collect(),
        };
        self.snapshot = Some(snapshot);
        Ok(result)
    }

    fn resolve(&self, snapshot_id: &str, entry_id: &str) -> Result<(&Snapshot, &Item), String> {
        let stale = || "文件状态已变化，请刷新后重试。".to_string();
        let snapshot = self
            .snapshot
            .as_ref()
            .filter(|_| snapshot_id == self.generation.to_string())
            .ok_or_else(stale)?;
        let item = entry_id
            .parse::<usize>()
            .ok()
            .and_then(|index| snapshot.items.get(index))
            .ok_or_else(stale)?;
        Ok((snapshot, item))
    }
}

impl Snapshot {
    fn read(repository: &Repository) -> Result<Self, String> {
        let porcelain = status_bytes(repository)?;
        let (head, items) = parse_status(&porcelain)?;
        Ok(Self {
            porcelain,
            items,
            head,
        })
    }

    fn verify(&self, repository: &Repository) -> Result<(), String> {
        if status_bytes(repository)? != self.porcelain {
            return Err("文件状态已变化，请刷新后重试。".into());
        }
        Ok(())
    }
}

fn status_bytes(repository: &Repository) -> Result<Vec<u8>, String> {
    let mut command = repository.git();
    // Preserve the user's ignore rules without importing unrelated Git configuration into status or index operations.
    let mut config = repository.git();
    config
        .env_remove("GIT_CONFIG_GLOBAL")
        .env_remove("GIT_CONFIG_NOSYSTEM");
    config.args(["config", "--null", "--path", "--get", "core.excludesFile"]);
    let excludes = read_status_command(&mut config, MAX_STATUS_BYTES)?;
    if !(excludes.status.code() == Some(1)
        && excludes.stdout.is_empty()
        && excludes.stderr.is_empty())
    {
        let output = checked(excludes, "read Git ignore configuration")?;
        let value = output
            .strip_suffix(&[0])
            .ok_or_else(|| "Git returned an invalid ignore path.".to_string())?;
        let setting = [b"core.excludesFile=".as_slice(), value].concat();
        command.arg("-c").arg(OsStr::from_bytes(&setting));
    }
    command.args([
        "status",
        "--porcelain=v2",
        "-z",
        "--branch",
        "--no-ahead-behind",
        "--untracked-files=all",
        "--renames",
        "--ignore-submodules=none",
    ]);
    checked(
        read_status_command(&mut command, MAX_STATUS_BYTES)?,
        "load file status",
    )
}

fn read_status_command(command: &mut Command, limit: usize) -> Result<Output, String> {
    crate::repository::run_bounded(command, "load file status", limit)
}

fn parse_status(bytes: &[u8]) -> Result<(Option<String>, Vec<Item>), String> {
    let malformed = || "Git 返回了无效的文件状态。".to_string();
    let mut rows = bytes
        .strip_suffix(&[0])
        .ok_or_else(malformed)?
        .split(|&b| b == 0);
    let mut head = None;
    let mut items = Vec::new();
    while let Some(row) = rows.next() {
        check_status_entry_count(items.len())?;
        if let Some(oid) = row.strip_prefix(b"# branch.oid ") {
            let oid = match oid {
                b"(initial)" => None,
                value
                    if matches!(value.len(), 40 | 64)
                        && value.iter().all(u8::is_ascii_hexdigit) =>
                {
                    Some(display(value))
                }
                _ => return Err(malformed()),
            };
            if head.replace(oid).is_some() {
                return Err(malformed());
            }
        } else if row.starts_with(b"# ") {
            continue;
        } else if let Some(path) = row.strip_prefix(b"? ") {
            local_path(path)?;
            items.push(Item {
                path: path.to_vec(),
                old_path: None,
                group: Group::Unstaged,
                status: b'?',
                actionable: true,
            });
        } else {
            let kind = *row.first().ok_or_else(malformed)?;
            let field_count = match kind {
                b'1' => 9,
                b'2' => 10,
                b'u' => 11,
                _ => return Err(malformed()),
            };
            let fields: Vec<_> = row.splitn(field_count, |&b| b == b' ').collect();
            if fields.len() != field_count || fields[1].len() != 2 {
                return Err(malformed());
            }
            let path = fields[field_count - 1];
            local_path(path)?;
            let old_path = if kind == b'2' {
                let old = rows.next().ok_or_else(malformed)?;
                local_path(old)?;
                Some(old)
            } else {
                None
            };
            if kind == b'u' {
                items.push(Item {
                    path: path.to_vec(),
                    old_path: None,
                    group: Group::Unstaged,
                    status: b'U',
                    actionable: true,
                });
                continue;
            }
            for (group, status) in [
                (Group::Staged, fields[1][0]),
                (Group::Unstaged, fields[1][1]),
            ] {
                if status == b'.' {
                    continue;
                }
                let previous = if matches!(status, b'R' | b'C') {
                    Some(old_path.ok_or_else(malformed)?.to_vec())
                } else {
                    None
                };
                items.push(Item {
                    path: path.to_vec(),
                    old_path: previous,
                    group,
                    status,
                    actionable: fields[2] == b"N...",
                });
            }
        }
    }
    check_status_entry_count(items.len())?;
    Ok((head.ok_or_else(malformed)?, items))
}

fn check_status_entry_count(count: usize) -> Result<(), String> {
    if count > MAX_STATUS_ENTRIES {
        return Err(format!(
            "文件状态超过 {MAX_STATUS_ENTRIES} 条变更上限，请减少工作区变更后重试。"
        ));
    }
    Ok(())
}

fn local_path(bytes: &[u8]) -> Result<&Path, String> {
    let path = Path::new(std::ffi::OsStr::from_bytes(bytes));
    if bytes.is_empty()
        || path
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err("Git 返回了无效的仓库路径。".into());
    }
    Ok(path)
}

fn check_worktree_path(
    repository: &Repository,
    path: &Path,
    allow_missing: bool,
) -> Result<(), String> {
    for parent in path
        .ancestors()
        .skip(1)
        .filter(|part| !part.as_os_str().is_empty())
    {
        if std::fs::symlink_metadata(repository.root.join(parent))
            .is_ok_and(|stat| stat.is_symlink())
        {
            return Err("无法通过符号链接目录访问工作区文件。".into());
        }
    }
    match std::fs::symlink_metadata(repository.root.join(path)) {
        Ok(stat) if stat.file_type().is_file() || stat.is_symlink() => Ok(()),
        Err(error) if allow_missing && error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Ok(_) => Err("该路径已变为目录或特殊文件，请刷新文件状态。".into()),
        Err(error) => Err(format!("无法读取工作区文件：{error}")),
    }
}

fn nul_paths(paths: &[&[u8]]) -> Vec<u8> {
    paths
        .iter()
        .flat_map(|path| path.iter().copied().chain([0]))
        .collect()
}

fn run_index(mut command: Command, paths: Vec<u8>, action: &str) -> Result<(), String> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not start Git to {action}: {error}"))?;
    let write = child
        .stdin
        .take()
        .expect("piped Git stdin")
        .write_all(&paths);
    let output = child
        .wait_with_output()
        .map_err(|error| format!("Could not wait for Git to {action}: {error}"))?;
    checked(output, action)?;
    write.map_err(|error| format!("Could not send file paths to Git: {error}"))
}

#[cfg(test)]
mod tests;
