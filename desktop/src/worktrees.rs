use crate::repository::{checked, run, Repository};
use crate::repository_locks::common_directory;
use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeList {
    pub common_dir: String,
    pub worktrees: Vec<WorktreeInfo>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchList {
    pub local_branches: Vec<LocalBranch>,
    pub remote_branches: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBranch {
    pub name: String,
    pub worktree_path: Option<String>,
}

pub fn branches(repository: &Repository) -> Result<BranchList, String> {
    let worktrees = list_worktrees(repository)?;
    let output = run(
        repository.git().args([
            "for-each-ref",
            "--format=%(refname)",
            "refs/heads",
            "refs/remotes",
        ]),
        "list branches",
    )?;
    let bytes = checked(output, "list branches")?;
    let text =
        std::str::from_utf8(&bytes).map_err(|_| "Git 分支名需要使用有效的 Unicode 字符。")?;
    let mut result = BranchList {
        local_branches: Vec::new(),
        remote_branches: Vec::new(),
    };
    for reference in text.lines() {
        if let Some(name) = reference.strip_prefix("refs/heads/") {
            let worktree_path = worktrees
                .worktrees
                .iter()
                .find(|entry| entry.branch.as_deref() == Some(name))
                .map(|entry| entry.path.clone());
            result.local_branches.push(LocalBranch {
                name: name.to_owned(),
                worktree_path,
            });
        } else if let Some(name) = reference.strip_prefix("refs/remotes/") {
            if !name.ends_with("/HEAD") {
                result.remote_branches.push(name.to_owned());
            }
        }
    }
    Ok(result)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    pub path: String,
    pub is_main: bool,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub locked: bool,
    pub prunable: bool,
    pub unborn: bool,
    pub error: Option<String>,
    pub status: WorktreeStatus,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeStatus {
    pub clean: bool,
    pub staged_changes: u32,
    pub unstaged_changes: u32,
    pub untracked_files: u32,
    pub ignored_files: u32,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeCreateRequest {
    pub path: String,
    pub branch: String,
    pub new_branch: bool,
    pub start_point: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeRemovalInspection {
    pub path: String,
    pub token: String,
    pub can_remove: bool,
    pub is_main: bool,
    pub branch: Option<String>,
    pub locked: bool,
    pub prunable: bool,
    pub status: WorktreeStatus,
}

pub fn list_worktrees(repository: &Repository) -> Result<WorktreeList, String> {
    let common_dir = common_directory(repository)?;
    let output = run(
        repository
            .git()
            .args(["worktree", "list", "--porcelain", "-z"]),
        "list worktrees",
    )?;
    let bytes = checked(output, "list worktrees")?;
    let paths = parse_worktree_records(&bytes)?;
    let mut worktrees = Vec::with_capacity(paths.len());
    for (index, record) in paths.into_iter().enumerate() {
        let path = PathBuf::from(&record.path);
        let canonical = path.canonicalize().unwrap_or(path.clone());
        let (status, error) = if !canonical.is_dir() {
            (
                WorktreeStatus::default(),
                Some("Worktree 目录不存在或无法访问。".into()),
            )
        } else {
            match status_for_path(&canonical, &common_dir) {
                Ok(status) => (status, None),
                Err(error) => (WorktreeStatus::default(), Some(error)),
            }
        };
        worktrees.push(WorktreeInfo {
            path: canonical.to_string_lossy().into_owned(),
            is_main: index == 0,
            head: record.head,
            branch: record.branch,
            detached: record.detached,
            locked: record.locked,
            prunable: record.prunable,
            unborn: record.unborn,
            error,
            status,
        });
    }
    Ok(WorktreeList {
        common_dir: common_dir.to_string_lossy().into_owned(),
        worktrees,
    })
}

pub fn create_worktree(
    repository: &Repository,
    request: &WorktreeCreateRequest,
) -> Result<WorktreeList, String> {
    let path = PathBuf::from(&request.path);
    if !path.is_absolute() {
        return Err("Worktree 目标目录需要使用绝对路径。".into());
    }
    if path.exists() {
        if !path.is_dir() {
            return Err("Worktree 目标路径不是目录。".into());
        }
        let mut contents =
            std::fs::read_dir(&path).map_err(|error| format!("无法读取目标目录：{error}"))?;
        if contents
            .next()
            .transpose()
            .map_err(|error| format!("无法读取目标目录：{error}"))?
            .is_some()
        {
            return Err("Worktree 目标目录需要为空。".into());
        }
    }
    if request.branch.trim().is_empty() {
        return Err("Worktree 分支名不能为空。".into());
    }
    let validation = run(
        repository
            .git()
            .args(["check-ref-format", "--branch", &request.branch]),
        "validate branch name",
    )?;
    checked(validation, "validate branch name")?;
    if let Some(start_point) = &request.start_point {
        if start_point.starts_with('-') {
            return Err("起点引用不能以连字符开头。".into());
        }
    }
    if !request.new_branch {
        let reference = format!("refs/heads/{}", request.branch);
        checked(
            run(
                repository.git().args(["show-ref", "--verify", &reference]),
                "resolve local branch",
            )?,
            "resolve local branch",
        )?;
    }
    let mut command = repository.git();
    command.args(["worktree", "add", "--no-guess-remote"]);
    if request.new_branch {
        command.arg("-b").arg(&request.branch);
    }
    command.arg(&path);
    if request.new_branch {
        if let Some(start_point) = request
            .start_point
            .as_deref()
            .filter(|value| !value.is_empty())
        {
            command.arg(start_point);
        }
    } else {
        command.arg(&request.branch);
    }
    let output = run(&mut command, "create worktree")?;
    checked(output, "create worktree")?;
    list_worktrees(repository).map_err(|error| format!("Worktree 已创建，但刷新列表失败：{error}"))
}

pub fn inspect_worktree_removal(
    repository: &Repository,
    path: &Path,
) -> Result<WorktreeRemovalInspection, String> {
    let list = list_worktrees(repository)?;
    let canonical = path
        .canonicalize()
        .map_err(|error| format!("无法访问 worktree：{error}"))?;
    let entry = list
        .worktrees
        .iter()
        .find(|entry| Path::new(&entry.path) == canonical)
        .ok_or("该目录不是此仓库登记的 worktree。")?;
    let is_main = entry.is_main;
    let token = removal_token(repository, entry, &canonical)?;
    let can_remove = !is_main
        && !entry.locked
        && !entry.prunable
        && entry.status.clean
        && entry.status.ignored_files == 0;
    Ok(WorktreeRemovalInspection {
        path: entry.path.clone(),
        token,
        can_remove,
        is_main,
        branch: entry.branch.clone(),
        locked: entry.locked,
        prunable: entry.prunable,
        status: entry.status.clone(),
    })
}

pub fn remove_worktree(
    repository: &Repository,
    path: &Path,
    token: &str,
) -> Result<WorktreeList, String> {
    let inspection = inspect_worktree_removal(repository, path)?;
    if inspection.token != token {
        return Err("Worktree 状态已变化，请重新检查后再删除。".into());
    }
    if !inspection.can_remove {
        if inspection.is_main {
            return Err("不能删除主 worktree。".into());
        }
        if inspection.status.ignored_files > 0 {
            return Err("Worktree 含有被忽略的文件，未执行删除。".into());
        }
        return Err("Worktree 有未提交或未跟踪内容，未执行删除。".into());
    }
    let mut list = list_worktrees(repository)?;
    let survivor = list
        .worktrees
        .iter()
        .filter(|entry| entry.path != inspection.path && entry.error.is_none())
        .find_map(|entry| Repository::discover(Path::new(&entry.path)).ok())
        .ok_or("找不到可用于删除操作的其他 worktree。")?;
    let output = run(
        survivor
            .git()
            .args(["worktree", "remove", "--"])
            .arg(&inspection.path),
        "remove worktree",
    )?;
    checked(output, "remove worktree")?;
    // The successful mutation is the commit boundary. Keep subsequent reads outside the close transaction.
    list.worktrees.retain(|entry| entry.path != inspection.path);
    Ok(list)
}

#[derive(Default)]
struct ParsedWorktree {
    path: String,
    head: Option<String>,
    branch: Option<String>,
    detached: bool,
    locked: bool,
    prunable: bool,
    unborn: bool,
}

fn parse_worktree_records(bytes: &[u8]) -> Result<Vec<ParsedWorktree>, String> {
    let mut records = Vec::new();
    let mut current = ParsedWorktree::default();
    let mut saw_field = false;
    for field in bytes.split(|byte| *byte == 0) {
        if field.is_empty() {
            if saw_field {
                if current.path.is_empty() {
                    return Err("Git 返回了缺少路径的 worktree 记录。".into());
                }
                records.push(current);
                current = ParsedWorktree::default();
                saw_field = false;
            }
            continue;
        }
        saw_field = true;
        let text =
            std::str::from_utf8(field).map_err(|_| "Worktree 路径需要使用有效的 Unicode 字符。")?;
        if let Some(value) = text.strip_prefix("worktree ") {
            current.path = value.to_owned();
        } else if let Some(value) = text.strip_prefix("HEAD ") {
            current.unborn = value.bytes().all(|byte| byte == b'0');
            if !current.unborn {
                current.head = Some(value.to_owned());
            }
        } else if let Some(value) = text.strip_prefix("branch ") {
            current.branch = Some(
                value
                    .strip_prefix("refs/heads/")
                    .unwrap_or(value)
                    .to_owned(),
            );
        } else if text == "detached" {
            current.detached = true;
        } else if text == "unborn" {
            current.unborn = true;
        } else if text == "locked" || text.starts_with("locked ") {
            current.locked = true;
        } else if text == "prunable" || text.starts_with("prunable ") {
            current.prunable = true;
        } else {
            return Err(format!("Git 返回了无法识别的 worktree 字段：{text}"));
        }
    }
    if saw_field {
        if current.path.is_empty() {
            return Err("Git 返回了缺少路径的 worktree 记录。".into());
        }
        records.push(current);
    }
    Ok(records)
}

fn status_for_path(path: &Path, expected_common: &Path) -> Result<WorktreeStatus, String> {
    let repository = Repository::discover(path)?;
    if repository.root != path || common_directory(&repository)? != expected_common {
        return Err("Worktree 路径对应的仓库身份已变化。".into());
    }
    let output = run(
        repository.git().args([
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignored",
        ]),
        "inspect worktree status",
    )?;
    let bytes = checked(output, "inspect worktree status")?;
    let mut status = WorktreeStatus::default();
    let mut records = bytes
        .split(|byte| *byte == 0)
        .filter(|item| !item.is_empty());
    while let Some(item) = records.next() {
        if item.len() < 2 {
            continue;
        }
        match &item[..2] {
            b"!!" => status.ignored_files += 1,
            b"??" => status.untracked_files += 1,
            pair => {
                if pair[0] != b' ' {
                    status.staged_changes += 1;
                }
                if pair[1] != b' ' {
                    status.unstaged_changes += 1;
                }
                if pair.contains(&b'R') || pair.contains(&b'C') {
                    records.next();
                }
            }
        }
    }
    status.clean = status.staged_changes == 0
        && status.unstaged_changes == 0
        && status.untracked_files == 0
        && status.ignored_files == 0;
    Ok(status)
}

fn removal_token(
    repository: &Repository,
    entry: &WorktreeInfo,
    path: &Path,
) -> Result<String, String> {
    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    let common = common_directory(repository)?;
    common.hash(&mut hasher);
    hash_metadata(&common, &mut hasher)?;
    hash_metadata(&path.join(".git"), &mut hasher)?;
    let target = Repository::discover(path)?;
    let output = run(
        target.git().args([
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
            "--ignored",
        ]),
        "snapshot worktree",
    )?;
    checked(output, "snapshot worktree")?.hash(&mut hasher);
    hash_directory(path, &mut hasher)?;
    entry.head.hash(&mut hasher);
    entry.branch.hash(&mut hasher);
    entry.locked.hash(&mut hasher);
    entry.prunable.hash(&mut hasher);
    entry.status.clean.hash(&mut hasher);
    entry.status.staged_changes.hash(&mut hasher);
    entry.status.unstaged_changes.hash(&mut hasher);
    entry.status.untracked_files.hash(&mut hasher);
    entry.status.ignored_files.hash(&mut hasher);
    Ok(format!("{:016x}", hasher.finish()))
}

fn hash_metadata(path: &Path, hasher: &mut DefaultHasher) -> Result<(), String> {
    let metadata = std::fs::symlink_metadata(path)
        .map_err(|error| format!("无法检查 worktree 文件：{error}"))?;
    metadata.dev().hash(hasher);
    metadata.ino().hash(hasher);
    metadata.len().hash(hasher);
    metadata.mtime().hash(hasher);
    metadata.mtime_nsec().hash(hasher);
    Ok(())
}

fn hash_directory(path: &Path, hasher: &mut DefaultHasher) -> Result<(), String> {
    let mut entries = std::fs::read_dir(path)
        .map_err(|error| format!("无法检查 worktree 目录：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法检查 worktree 目录：{error}"))?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        if entry.file_name() == ".git" {
            continue;
        }
        entry.file_name().hash(hasher);
        hash_metadata(&entry.path(), hasher)?;
        if entry
            .file_type()
            .map_err(|error| error.to_string())?
            .is_dir()
        {
            hash_directory(&entry.path(), hasher)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("gittrace-worktrees-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn repo() -> (TempDir, Repository) {
        let temp = TempDir::new();
        let root = temp.path().join("repo");
        fs::create_dir(&root).unwrap();
        let repository = Repository::discover_or_init(&root).unwrap();
        let mut git = repository.git();
        git.args(["config", "user.email", "test@example.com"])
            .status()
            .unwrap();
        let mut git = repository.git();
        git.args(["config", "user.name", "Test"]).status().unwrap();
        fs::write(root.join("README"), "base\n").unwrap();
        let mut git = repository.git();
        git.args(["add", "."]).status().unwrap();
        let mut git = repository.git();
        git.args(["commit", "-m", "base", "--quiet"])
            .status()
            .unwrap();
        (temp, repository)
    }

    #[test]
    fn lists_main_and_created_worktree() {
        let (_temp, repository) = repo();
        let target = repository.root.parent().unwrap().join("feature");
        let list = create_worktree(
            &repository,
            &WorktreeCreateRequest {
                path: target.to_string_lossy().into(),
                branch: "feature".into(),
                new_branch: true,
                start_point: None,
            },
        )
        .unwrap();
        assert_eq!(list.worktrees.len(), 2);
        assert!(list
            .worktrees
            .iter()
            .any(|entry| entry.branch.as_deref() == Some("feature")));
    }

    #[test]
    fn removal_requires_clean_and_token() {
        let (_temp, repository) = repo();
        let target = repository.root.parent().unwrap().join("feature");
        create_worktree(
            &repository,
            &WorktreeCreateRequest {
                path: target.to_string_lossy().into(),
                branch: "feature".into(),
                new_branch: true,
                start_point: None,
            },
        )
        .unwrap();
        let inspection = inspect_worktree_removal(&repository, &target).unwrap();
        assert!(inspection.can_remove);
        assert!(remove_worktree(&repository, &target, "bad-token").is_err());
        let linked_repository = Repository::discover(&target).unwrap();
        assert!(
            !inspect_worktree_removal(&linked_repository, &target)
                .unwrap()
                .is_main
        );
        remove_worktree(&linked_repository, &target, &inspection.token).unwrap();
        assert!(!target.exists());
    }

    #[test]
    fn ignored_files_block_removal() {
        let (_temp, repository) = repo();
        let target = repository.root.parent().unwrap().join("feature");
        create_worktree(
            &repository,
            &WorktreeCreateRequest {
                path: target.to_string_lossy().into(),
                branch: "feature".into(),
                new_branch: true,
                start_point: None,
            },
        )
        .unwrap();
        fs::write(target.join(".gitignore"), "ignored\n").unwrap();
        let target_repository = Repository::discover(&target).unwrap();
        let mut git = target_repository.git();
        git.args(["add", ".gitignore"]).status().unwrap();
        let mut git = target_repository.git();
        git.args(["commit", "-m", "ignore", "--quiet"])
            .status()
            .unwrap();
        fs::write(target.join("ignored"), "keep\n").unwrap();
        let inspection = inspect_worktree_removal(&repository, &target).unwrap();
        assert!(!inspection.can_remove);
        assert!(inspection.status.ignored_files > 0);
    }

    #[test]
    fn status_uses_each_worktree_index() {
        let (_temp, repository) = repo();
        let target = repository.root.parent().unwrap().join("feature");
        create_worktree(
            &repository,
            &WorktreeCreateRequest {
                path: target.to_string_lossy().into(),
                branch: "feature".into(),
                new_branch: true,
                start_point: None,
            },
        )
        .unwrap();
        fs::write(target.join("README"), "changed\n").unwrap();
        let list = list_worktrees(&repository).unwrap();
        assert!(
            list.worktrees
                .iter()
                .find(|entry| entry.is_main)
                .unwrap()
                .status
                .clean
        );
        assert_eq!(
            list.worktrees
                .iter()
                .find(|entry| !entry.is_main)
                .unwrap()
                .status
                .unstaged_changes,
            1
        );
    }

    #[test]
    fn unborn_and_missing_worktrees_are_reported() {
        let temp = TempDir::new();
        let repository = Repository::discover_or_init(temp.path()).unwrap();
        let list = list_worktrees(&repository).unwrap();
        assert_eq!(list.worktrees.len(), 1);
        assert!(list.worktrees[0].unborn);
        let (_temp, repository) = repo();
        let target = repository.root.parent().unwrap().join("feature");
        create_worktree(
            &repository,
            &WorktreeCreateRequest {
                path: target.to_string_lossy().into(),
                branch: "feature".into(),
                new_branch: true,
                start_point: None,
            },
        )
        .unwrap();
        assert!(target.starts_with(repository.root.parent().unwrap()));
        fs::remove_dir_all(&target).unwrap();
        let list = list_worktrees(&repository).unwrap();
        let missing = list.worktrees.iter().find(|entry| !entry.is_main).unwrap();
        assert!(missing.prunable);
        assert!(missing.error.is_some());
    }

    #[test]
    fn existing_branch_and_locked_worktree() {
        let (_temp, repository) = repo();
        checked(
            run(
                repository.git().args(["branch", "topic"]),
                "create test branch",
            )
            .unwrap(),
            "create test branch",
        )
        .unwrap();
        let target = repository.root.parent().unwrap().join("topic");
        create_worktree(
            &repository,
            &WorktreeCreateRequest {
                path: target.to_string_lossy().into(),
                branch: "topic".into(),
                new_branch: false,
                start_point: None,
            },
        )
        .unwrap();
        let list = branches(&repository).unwrap();
        assert!(list
            .local_branches
            .iter()
            .find(|branch| branch.name == "topic")
            .unwrap()
            .worktree_path
            .is_some());
        checked(
            run(
                repository.git().args(["worktree", "lock"]).arg(&target),
                "lock test worktree",
            )
            .unwrap(),
            "lock test worktree",
        )
        .unwrap();
        let inspection = inspect_worktree_removal(&repository, &target).unwrap();
        assert!(inspection.locked);
        assert!(!inspection.can_remove);
    }

    #[test]
    fn stale_inspection_and_dirty_files_block_removal() {
        let (_temp, repository) = repo();
        let target = repository.root.parent().unwrap().join("feature");
        create_worktree(
            &repository,
            &WorktreeCreateRequest {
                path: target.to_string_lossy().into(),
                branch: "feature".into(),
                new_branch: true,
                start_point: None,
            },
        )
        .unwrap();
        let before = inspect_worktree_removal(&repository, &target).unwrap();
        fs::write(target.join("README"), "changed\n").unwrap();
        let dirty = inspect_worktree_removal(&repository, &target).unwrap();
        assert!(!dirty.can_remove);
        assert_ne!(before.token, dirty.token);
        fs::write(target.join("README"), "another change\n").unwrap();
        let changed = inspect_worktree_removal(&repository, &target).unwrap();
        assert_eq!(
            dirty.status.unstaged_changes,
            changed.status.unstaged_changes
        );
        assert_ne!(dirty.token, changed.token);
        assert!(remove_worktree(&repository, &target, &before.token).is_err());
        assert!(target.is_dir());
    }

    #[test]
    fn parses_detached_paths_and_lock_reasons() {
        let records = parse_worktree_records(
            b"worktree /tmp/a\n b\0HEAD abcdef\0detached\0locked manual reason\0\0worktree /tmp/missing\0HEAD 1234\0prunable missing path\0\0",
        ).unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(records[0].path, "/tmp/a\n b");
        assert!(records[0].detached);
        assert!(records[0].locked);
        assert!(records[1].prunable);
    }

    #[test]
    fn main_worktree_cannot_be_removed() {
        let (_temp, repository) = repo();
        let inspection = inspect_worktree_removal(&repository, &repository.root).unwrap();
        assert!(inspection.is_main);
        assert!(!inspection.can_remove);
        assert!(remove_worktree(&repository, &repository.root, &inspection.token).is_err());
        assert!(repository.root.is_dir());
    }

    #[test]
    fn existing_empty_directory_is_allowed_and_nonempty_is_rejected() {
        let (_temp, repository) = repo();
        let target = repository.root.parent().unwrap().join("existing");
        fs::create_dir(&target).unwrap();
        fs::write(target.join("keep"), "keep").unwrap();
        let request = WorktreeCreateRequest {
            path: target.to_string_lossy().into(),
            branch: "existing".into(),
            new_branch: true,
            start_point: None,
        };
        assert!(create_worktree(&repository, &request).is_err());
        fs::remove_file(target.join("keep")).unwrap();
        create_worktree(&repository, &request).unwrap();
        assert!(target.join("README").is_file());
    }

    #[test]
    fn replaced_registered_directory_reports_identity_error() {
        let (_temp, repository) = repo();
        let target = repository.root.parent().unwrap().join("replaced");
        create_worktree(
            &repository,
            &WorktreeCreateRequest {
                path: target.to_string_lossy().into(),
                branch: "replaced".into(),
                new_branch: true,
                start_point: None,
            },
        )
        .unwrap();
        assert!(target.starts_with(repository.root.parent().unwrap()));
        fs::remove_dir_all(&target).unwrap();
        fs::create_dir(&target).unwrap();
        Repository::discover_or_init(&target).unwrap();
        let list = list_worktrees(&repository).unwrap();
        let replaced = list.worktrees.iter().find(|entry| !entry.is_main).unwrap();
        assert!(replaced.error.is_some());
        assert!(!replaced.status.clean);
        assert!(
            !inspect_worktree_removal(&repository, &target)
                .unwrap()
                .can_remove
        );
    }
}
