use super::runner::{git, run, run_with_index, Progress};
use super::types::{Context, OperationRequest, TargetKind};
use crate::repository::Repository;
use std::ffi::{OsStr, OsString};
use std::io::Write;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);
use crate::file_status::ResolvedFile;

pub(crate) fn index_path(repo: &Repository, progress: &Progress) -> Result<PathBuf, String> {
    let path = git(repo, &["rev-parse", "--git-path", "index"], progress)?;
    let path = PathBuf::from(OsString::from_vec(
        path.strip_suffix(b"\n").unwrap_or(&path).to_vec(),
    ));
    Ok(if path.is_absolute() {
        path
    } else {
        repo.root.join(path)
    })
}

pub(crate) struct TempIndex {
    pub path: PathBuf,
}

impl TempIndex {
    pub fn new(repo: &Repository) -> Result<Self, String> {
        let directory = git(
            repo,
            &["rev-parse", "--git-path", "gittrace-operation-index"],
            &super::runner::quiet(),
        )?;
        let directory = PathBuf::from(OsString::from_vec(
            directory.strip_suffix(b"\n").unwrap_or(&directory).to_vec(),
        ));
        let directory = if directory.is_absolute() {
            directory
        } else {
            repo.root.join(directory)
        };
        for _ in 0..100 {
            let path = directory.with_file_name(format!(
                "gittrace-index-{}-{}",
                std::process::id(),
                TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed)
            ));
            match std::fs::create_dir(&path) {
                Ok(()) => {
                    return Ok(Self {
                        path: path.join("index"),
                    })
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(format!("Could not create an isolated index: {error}")),
            }
        }
        Err("Could not allocate an isolated index.".into())
    }

    pub fn git(
        &self,
        repo: &Repository,
        args: &[&str],
        input: Option<&[u8]>,
        progress: &Progress,
    ) -> Result<Vec<u8>, String> {
        run_with_index(
            repo,
            &args.iter().map(OsString::from).collect::<Vec<_>>(),
            input,
            progress,
            &self.path,
        )
    }
}

impl Drop for TempIndex {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
        let _ = std::fs::remove_dir(self.path.parent().expect("temporary index directory"));
    }
}

#[derive(PartialEq, Eq)]
pub(crate) enum LeafState {
    Missing,
    File(Vec<u8>, u32),
    Symlink(PathBuf),
}

pub(crate) fn leaf_state(path: &Path) -> Result<LeafState, String> {
    use std::os::unix::fs::PermissionsExt;
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_symlink() => std::fs::read_link(path)
            .map(LeafState::Symlink)
            .map_err(|error| error.to_string()),
        Ok(metadata) if metadata.is_file() => std::fs::read(path)
            .map(|bytes| LeafState::File(bytes, metadata.permissions().mode()))
            .map_err(|error| error.to_string()),
        Ok(_) => {
            Err("The selected path became a directory or special file. Refresh file status.".into())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(LeafState::Missing),
        Err(error) => Err(error.to_string()),
    }
}

pub(crate) fn check_leaf(
    repo: &Repository,
    bytes: &[u8],
    allow_missing: bool,
) -> Result<PathBuf, String> {
    let path = PathBuf::from(OsStr::from_bytes(bytes));
    if bytes.is_empty()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("Invalid repository path.".into());
    }
    for parent in path
        .ancestors()
        .skip(1)
        .filter(|part| !part.as_os_str().is_empty())
    {
        if std::fs::symlink_metadata(repo.root.join(parent))
            .is_ok_and(|metadata| metadata.is_symlink())
        {
            return Err("A parent directory is a symbolic link. Refresh file status.".into());
        }
    }
    if !allow_missing && matches!(leaf_state(&repo.root.join(&path))?, LeafState::Missing) {
        return Err("The selected file no longer exists. Refresh file status.".into());
    }
    leaf_state(&repo.root.join(&path))?;
    Ok(path)
}

pub(crate) fn apply_patch(
    repo: &Repository,
    patch: &[u8],
    reverse: bool,
    cached: bool,
    check: bool,
    progress: &Progress,
) -> Result<(), String> {
    let mut args = vec!["apply", "--binary", "--whitespace=nowarn"];
    if reverse {
        args.push("--reverse");
    }
    if cached {
        args.push("--cached");
    }
    if check {
        args.push("--check");
    }
    run(
        repo,
        &args.iter().map(OsString::from).collect::<Vec<_>>(),
        Some(patch),
        progress,
    )
    .map(|_| ())
}

pub(crate) fn execute_resolved(
    repo: &Repository,
    request: &OperationRequest,
    context: &Context,
    progress: &Progress,
    resolved: ResolvedFile,
) -> Result<String, String> {
    if context.conflicts || context.state.is_some() {
        return Err(
            "Finish the current operation and resolve conflicts before discarding changes.".into(),
        );
    }
    let target = request
        .target
        .as_ref()
        .filter(|target| target.kind == TargetKind::File)
        .ok_or("Select a file-status entry.")?;
    let (path, old_path, group, status) = resolved;
    if target
        .group
        .as_deref()
        .is_some_and(|requested| requested != group)
    {
        return Err("The selected file group changed. Refresh file status.".into());
    }
    let renamed = old_path.is_some();
    let mut paths = vec![check_leaf(repo, &path, true)?];
    if let Some(old_path) = old_path {
        paths.push(check_leaf(repo, &old_path, true)?);
    }
    if status == b'?' && group == "unstaged" {
        check_leaf(repo, &path, false)?;
        std::fs::remove_file(repo.root.join(&paths[0]))
            .map_err(|error| format!("Could not remove the selected untracked file: {error}"))?;
        return Ok("Untracked file removed.".into());
    }
    if !matches!(group.as_str(), "staged" | "unstaged") {
        return Err("Invalid file-status group.".into());
    }
    let staged = group == "staged";
    let mut args: Vec<OsString> = [
        "diff",
        "--binary",
        "--full-index",
        "--no-ext-diff",
        "--no-textconv",
    ]
    .iter()
    .map(OsString::from)
    .collect();
    args.push(
        if renamed {
            "--find-renames"
        } else {
            "--no-renames"
        }
        .into(),
    );
    if staged {
        args.push("--cached".into());
    }
    args.push("--".into());
    args.extend(paths.iter().map(|path| path.as_os_str().to_owned()));
    let patch = run(repo, &args, None, progress)?;
    if patch.is_empty() {
        return Err("The selected changes no longer exist. Refresh file status.".into());
    }
    if !staged {
        apply_patch(repo, &patch, true, false, true, progress)?;
        apply_patch(repo, &patch, true, false, false, progress)?;
        return Ok("Unstaged changes discarded. Staged changes were preserved.".into());
    }
    // Reserve Git's real index lock before reading it. Prepare the replacement off to the side.
    let index_path = index_path(repo, progress)?;
    let mut lock = IndexLock::new(&index_path)?;
    let before_index =
        std::fs::read(&index_path).map_err(|error| format!("Could not read Git index: {error}"))?;
    let index = TempIndex::new(repo)?;
    std::fs::write(&index.path, &before_index).map_err(|error| error.to_string())?;
    let before_files = paths
        .iter()
        .map(|path| leaf_state(&repo.root.join(path)))
        .collect::<Result<Vec<_>, _>>()?;
    let base_tree = object_id(index.git(repo, &["write-tree"], None, progress)?)?;
    let base = tree_commit(repo, &base_tree, progress)?;
    let nul_paths: Vec<_> = paths
        .iter()
        .flat_map(|path| path.as_os_str().as_bytes().iter().copied().chain([0]))
        .collect();
    index.git(
        repo,
        &["update-index", "--add", "--remove", "-z", "--stdin"],
        Some(&nul_paths),
        progress,
    )?;
    let ours_tree = object_id(index.git(repo, &["write-tree"], None, progress)?)?;
    let ours = tree_commit(repo, &ours_tree, progress)?;
    std::fs::write(&index.path, &before_index).map_err(|error| error.to_string())?;
    if let Some(head) = &context.head {
        let mut reset_args: Vec<OsString> = ["reset", "-q", head, "--"]
            .iter()
            .map(OsString::from)
            .collect();
        reset_args.extend(paths.iter().map(|path| path.as_os_str().to_owned()));
        run_with_index(repo, &reset_args, None, progress, &index.path)?;
    } else {
        index.git(
            repo,
            &["update-index", "--force-remove", "-z", "--stdin"],
            Some(&nul_paths),
            progress,
        )?;
    }
    let theirs_tree = object_id(index.git(repo, &["write-tree"], None, progress)?)?;
    let theirs = tree_commit(repo, &theirs_tree, progress)?;
    let merged = git(
        repo,
        &[
            "merge-tree",
            "--write-tree",
            "--merge-base",
            &base,
            &ours,
            &theirs,
        ],
        progress,
    )
    .map_err(|error| {
        format!("Discard overlaps unstaged changes. No changes were discarded. {error}")
    })?;
    let merged_tree = object_id(
        merged
            .split(|byte| *byte == b'\n')
            .next()
            .unwrap_or_default()
            .to_vec(),
    )?;
    let patch = git(
        repo,
        &[
            "diff-tree",
            "-p",
            "--binary",
            "--full-index",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            &ours_tree,
            &merged_tree,
            "--",
        ],
        progress,
    )?;
    let after_index = std::fs::read(&index.path).map_err(|error| error.to_string())?;
    lock.file
        .as_mut()
        .ok_or("Index lock is closed.")?
        .write_all(&after_index)
        .map_err(|error| error.to_string())?;
    lock.file
        .as_mut()
        .ok_or("Index lock is closed.")?
        .sync_all()
        .map_err(|error| error.to_string())?;
    if std::fs::read(&index_path).map_err(|error| error.to_string())? != before_index {
        return Err("The index changed while preparing discard. Refresh and try again.".into());
    }
    for (path, before) in paths.iter().zip(&before_files) {
        check_leaf(repo, path.as_os_str().as_bytes(), true)?;
        if leaf_state(&repo.root.join(path))? != *before {
            return Err(
                "The working tree changed while preparing discard. Refresh and try again.".into(),
            );
        }
    }
    if !patch.is_empty() {
        apply_patch(repo, &patch, false, false, true, progress)?;
    }
    super::runner::check_cancelled()?;
    super::runner::without_cancellation(|| {
        if !patch.is_empty() {
            apply_patch(repo, &patch, false, false, false, progress)?;
        }
        let applied_state = paths
            .iter()
            .map(|path| leaf_state(&repo.root.join(path)))
            .collect::<Result<Vec<_>, _>>();
        finish_discard(
            repo,
            &mut lock,
            &index_path,
            &paths,
            &patch,
            applied_state,
            progress,
        )
    })?;
    Ok("Staged changes discarded. Additional unstaged changes were preserved.".into())
}

fn finish_discard(
    repo: &Repository,
    lock: &mut IndexLock,
    index_path: &Path,
    paths: &[PathBuf],
    patch: &[u8],
    applied_state: Result<Vec<LeafState>, String>,
    progress: &Progress,
) -> Result<(), String> {
    // Complete the prepared index install even if the optional rollback snapshot failed.
    if let Err(error) = lock.install(index_path) {
        let unchanged = applied_state.as_ref().is_ok_and(|states| {
            paths.iter().zip(states).all(|(path, before)| {
                check_leaf(repo, path.as_os_str().as_bytes(), true).is_ok()
                    && leaf_state(&repo.root.join(path)).is_ok_and(|now| now == *before)
            })
        });
        let rollback = if unchanged {
            if patch.is_empty() {
                Ok(())
            } else {
                apply_patch(repo, patch, true, false, true, progress)
                    .and_then(|_| apply_patch(repo, patch, true, false, false, progress))
            }
        } else {
            Err(applied_state.err().unwrap_or_else(|| {
                "The working tree changed after applying the inverse patch.".into()
            }))
        };
        return Err(format!(
            "Could not install the updated index: {error}. Working-tree rollback {}.",
            if rollback.is_ok() {
                "completed"
            } else {
                "could not safely complete. The original index was retained. Review the working-tree changes immediately"
            }
        ));
    }
    Ok(())
}

fn object_id(bytes: Vec<u8>) -> Result<String, String> {
    let value =
        String::from_utf8(bytes).map_err(|_| "Git returned an invalid object ID.".to_string())?;
    let value = value.trim();
    if !super::context::valid_oid(value) {
        return Err("Git returned an invalid object ID.".into());
    }
    Ok(value.into())
}

fn tree_commit(repo: &Repository, tree: &str, progress: &Progress) -> Result<String, String> {
    object_id(run(
        repo,
        &["commit-tree".into(), tree.into()],
        Some(b"gittrace discard merge tree\n"),
        progress,
    )?)
}

struct IndexLock {
    path: PathBuf,
    file: Option<std::fs::File>,
    installed: bool,
}
impl IndexLock {
    fn new(index: &Path) -> Result<Self, String> {
        let mut path = index.as_os_str().to_owned();
        path.push(".lock");
        let path = PathBuf::from(path);
        let file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|error| format!("Could not lock the Git index: {error}"))?;
        Ok(Self {
            path,
            file: Some(file),
            installed: false,
        })
    }
    fn install(&mut self, index: &Path) -> Result<(), String> {
        self.file.take();
        std::fs::rename(&self.path, index).map_err(|error| error.to_string())?;
        self.installed = true;
        Ok(())
    }
}
impl Drop for IndexLock {
    fn drop(&mut self) {
        if !self.installed {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

#[cfg(test)]
pub(crate) mod tests;
