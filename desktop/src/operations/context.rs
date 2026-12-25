use super::runner::{git, quiet};
use super::types::{Branch, Context, OperationState, Remote, Target, TargetKind};
use crate::repository::Repository;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::os::unix::ffi::OsStrExt;
use std::path::PathBuf;

pub(crate) struct Snapshot {
    pub context: Context,
    pub fingerprint: String,
}

fn text(bytes: Vec<u8>) -> Result<String, String> {
    String::from_utf8(bytes)
        .map_err(|_| "Git returned a non-UTF-8 reference or configuration value.".to_string())
}

pub fn resolve(repo: &Repository, revision: &str) -> Result<String, String> {
    Ok(text(git(
        repo,
        &["rev-parse", "--verify", "--end-of-options", revision],
        &quiet(),
    )?)?
    .trim()
    .to_string())
}

pub fn validate_branch_name(repo: &Repository, name: &str) -> Result<(), String> {
    if name.starts_with('-') || name == "HEAD" {
        return Err("Invalid branch name.".to_string());
    }
    git(
        repo,
        &["check-ref-format", &format!("refs/heads/{name}")],
        &quiet(),
    )
    .map(|_| ())
}

pub fn validate_direct_ref(repo: &Repository, name: &str) -> Result<(), String> {
    git(repo, &["check-ref-format", name], &quiet())?;
    let output = repo
        .git()
        .args(["symbolic-ref", "--quiet", "--no-recurse", name])
        .output()
        .map_err(|error| format!("Could not inspect the selected reference: {error}"))?;
    match output.status.code() {
        Some(0) => Err(
            "The selected reference is symbolic. Select a direct branch or tag reference."
                .to_string(),
        ),
        Some(1) => Ok(()),
        _ => Err(crate::repository::git_failure(
            "inspect the selected reference",
            output.status,
            &output.stderr,
        )),
    }
}

pub fn validate_target(repo: &Repository, target: &Target) -> Result<String, String> {
    let required_prefix = match target.kind {
        TargetKind::LocalBranch => Some("refs/heads/"),
        TargetKind::RemoteBranch => Some("refs/remotes/"),
        TargetKind::Tag => Some("refs/tags/"),
        TargetKind::Commit | TargetKind::Stash => None,
        TargetKind::File => {
            return Err("A file target must be validated against its file snapshot.".to_string())
        }
    };
    if required_prefix.is_some_and(|prefix| !target.name.starts_with(prefix)) {
        return Err("The target must use its full reference name.".to_string());
    }
    if required_prefix.is_some() {
        validate_direct_ref(repo, &target.name)?;
    }
    if matches!(target.kind, TargetKind::Commit) && !valid_oid(&target.name) {
        return Err("A commit target must use a full object ID.".to_string());
    }
    if matches!(target.kind, TargetKind::Stash) && !target.name.starts_with("stash@{") {
        return Err("Invalid stash target.".to_string());
    }
    if let Some(expected) = target.oid.as_deref() {
        if !valid_oid(expected) {
            return Err("The target has an invalid object ID.".to_string());
        }
    }
    let revision = if target.kind == TargetKind::Tag {
        format!("{}^{{}}", target.name)
    } else {
        target.name.clone()
    };
    let actual = resolve(repo, &revision)?;
    if target
        .oid
        .as_deref()
        .is_some_and(|expected| !actual.eq_ignore_ascii_case(expected))
    {
        return Err("The selected target changed. Refresh and try again.".to_string());
    }
    Ok(actual)
}

pub fn valid_oid(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn git_path(repo: &Repository, path: &str) -> Result<PathBuf, String> {
    let path = text(git(repo, &["rev-parse", "--git-path", path], &quiet())?)?;
    let path = PathBuf::from(path.trim_end_matches('\n'));
    Ok(if path.is_absolute() {
        path
    } else {
        repo.root.join(path)
    })
}

fn hash_file(path: &std::path::Path, hash: &mut DefaultHasher) -> Result<(), String> {
    match std::fs::File::open(path) {
        Ok(mut file) => {
            true.hash(hash);
            let mut buffer = [0; 65536];
            loop {
                let length = file
                    .read(&mut buffer)
                    .map_err(|error| format!("Could not read {}: {error}", path.display()))?;
                if length == 0 {
                    break;
                }
                hash.write(&buffer[..length]);
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false.hash(hash),
        Err(error) => return Err(format!("Could not read {}: {error}", path.display())),
    }
    Ok(())
}

pub(crate) fn repository_state(repo: &Repository) -> Result<super::types::RepositoryState, String> {
    let progress = quiet();
    let mut hash = DefaultHasher::new();
    for args in [
        vec![
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
        ],
        vec![
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00%(upstream)%00%(worktreepath)",
        ],
        vec!["worktree", "list", "--porcelain", "-z"],
    ] {
        git(repo, &args, &progress)?.hash(&mut hash);
    }
    let files = git(
        repo,
        &[
            "ls-files",
            "--modified",
            "--deleted",
            "--others",
            "--exclude-standard",
            "-z",
        ],
        &progress,
    )?;
    let mut paths: Vec<_> = files
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
        .map(|path| repo.root.join(std::ffi::OsStr::from_bytes(path)))
        .collect();
    for path in [
        "index",
        "HEAD",
        "MERGE_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
        "config",
    ] {
        paths.push(git_path(repo, path)?);
    }
    for path in paths {
        path.hash(&mut hash);
        match std::fs::symlink_metadata(&path) {
            Ok(metadata) => {
                metadata.len().hash(&mut hash);
                metadata.modified().ok().hash(&mut hash);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false.hash(&mut hash),
            Err(error) => return Err(format!("Could not inspect {}: {error}", path.display())),
        }
    }
    Ok(super::types::RepositoryState {
        signature: format!("{:016x}", hash.finish()),
    })
}

pub(crate) fn capture(repo: &Repository) -> Result<Snapshot, String> {
    let progress = quiet();
    let status = git(
        repo,
        &[
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
        ],
        &progress,
    )?;
    let head = resolve(repo, "HEAD").ok();
    let branch_output = git(repo, &["symbolic-ref", "--quiet", "HEAD"], &progress);
    let current_branch = branch_output
        .ok()
        .map(text)
        .transpose()?
        .map(|value| value.trim().to_string());
    let refs = git(
        repo,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00%(upstream)%00%(worktreepath)",
        ],
        &progress,
    )?;
    let mut branches = Vec::new();
    for row in refs
        .split(|byte| *byte == b'\n')
        .filter(|row| !row.is_empty())
    {
        let fields: Vec<_> = row.split(|byte| *byte == 0).collect();
        if fields.len() != 4 {
            return Err("Git returned an invalid reference record.".to_string());
        }
        let name = text(fields[0].to_vec())?;
        if name.starts_with("refs/heads/") || name.starts_with("refs/remotes/") {
            branches.push(Branch {
                name,
                oid: text(fields[1].to_vec())?,
                upstream: if fields[2].is_empty() {
                    None
                } else {
                    Some(text(fields[2].to_vec())?)
                },
                worktree: if fields[3].is_empty() {
                    None
                } else {
                    Some(text(fields[3].to_vec())?)
                },
            });
        }
    }
    let mut remotes = Vec::new();
    for name in text(git(repo, &["remote"], &progress)?)?.lines() {
        let url = text(git(repo, &["remote", "get-url", "--", name], &progress)?)?
            .trim_end_matches('\n')
            .to_string();
        remotes.push(Remote {
            name: name.to_string(),
            url,
        });
    }
    let mut hash = DefaultHasher::new();
    status.hash(&mut hash);
    refs.hash(&mut hash);
    head.hash(&mut hash);
    current_branch.hash(&mut hash);
    for remote in &remotes {
        remote.name.hash(&mut hash);
        remote.url.hash(&mut hash);
    }
    git(repo, &["worktree", "list", "--porcelain", "-z"], &progress)?.hash(&mut hash);
    hash_file(&git_path(repo, "index")?, &mut hash)?;
    hash_file(&git_path(repo, "config")?, &mut hash)?;
    let mut state = None;
    for (path, operation_state) in [
        ("MERGE_HEAD", OperationState::Merge),
        ("REVERT_HEAD", OperationState::Revert),
        ("rebase-merge/head-name", OperationState::Rebase),
        ("rebase-apply/head-name", OperationState::Rebase),
    ] {
        let path = git_path(repo, path)?;
        if path.exists() {
            state = Some(operation_state);
        }
        hash_file(&path, &mut hash)?;
    }
    // Only dirty and untracked content needs hashing. Git status detects changes to clean tracked files.
    // Content hashing catches repeated edits that leave an already dirty porcelain record unchanged.
    let files = git(
        repo,
        &[
            "ls-files",
            "--modified",
            "--deleted",
            "--others",
            "--exclude-standard",
            "-z",
        ],
        &progress,
    )?;
    for path in files
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
    {
        path.hash(&mut hash);
        let path = repo.root.join(std::ffi::OsStr::from_bytes(path));
        let metadata = std::fs::symlink_metadata(&path);
        match metadata {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                std::fs::read_link(&path)
                    .map_err(|error| error.to_string())?
                    .hash(&mut hash);
            }
            Ok(metadata) if metadata.is_file() => hash_file(&path, &mut hash)?,
            Ok(metadata) => {
                metadata.len().hash(&mut hash);
                metadata.modified().ok().hash(&mut hash);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false.hash(&mut hash),
            Err(error) => return Err(format!("Could not inspect {}: {error}", path.display())),
        }
    }
    let conflicts = status
        .split(|byte| *byte == 0)
        .any(|row| row.starts_with(b"u "));
    Ok(Snapshot {
        context: Context {
            token: String::new(),
            head,
            current_branch,
            state,
            conflicts,
            remotes,
            branches,
            identity_issue: None,
            identity: None,
        },
        fingerprint: format!("{:016x}", hash.finish()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct Fixture(Repository);

    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "gittrace-operations-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir_all(&root).unwrap();
            let output = std::process::Command::new("/usr/bin/git")
                .args(["init", "-q", "--initial-branch=main"])
                .arg(&root)
                .output()
                .unwrap();
            assert!(output.status.success());
            let fixture = Self(Repository { root });
            fixture.git(&["config", "user.name", "GitTrace Test"]);
            fixture.git(&["config", "user.email", "gittrace@example.invalid"]);
            fixture.git(&["config", "commit.gpgsign", "false"]);
            fixture.git(&["config", "core.hooksPath", "/dev/null"]);
            std::fs::write(fixture.0.root.join("file"), "initial\n").unwrap();
            fixture.git(&["add", "file"]);
            fixture.git(&["commit", "-qm", "initial"]);
            fixture
        }

        fn git(&self, args: &[&str]) {
            git(&self.0, args, &quiet()).unwrap();
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0.root);
        }
    }

    #[test]
    fn captures_detached_head_and_dirty_content_changes() {
        let fixture = Fixture::new();
        let initial = capture(&fixture.0).unwrap();
        assert_eq!(
            initial.context.current_branch.as_deref(),
            Some("refs/heads/main")
        );
        assert!(initial.context.head.is_some());
        assert_eq!(
            initial.fingerprint,
            capture(&fixture.0).unwrap().fingerprint
        );
        std::fs::write(fixture.0.root.join("file"), "dirty first\n").unwrap();
        let first = capture(&fixture.0).unwrap();
        std::fs::write(fixture.0.root.join("file"), "dirty again\n").unwrap();
        assert_ne!(first.fingerprint, capture(&fixture.0).unwrap().fingerprint);
        fixture.git(&["checkout", "--detach", "HEAD"]);
        assert!(capture(&fixture.0)
            .unwrap()
            .context
            .current_branch
            .is_none());
    }

    #[test]
    fn captures_upstream_and_linked_worktree() {
        let fixture = Fixture::new();
        fixture.git(&[
            "remote",
            "add",
            "origin",
            "https://example.invalid/repo.git",
        ]);
        fixture.git(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
        fixture.git(&["branch", "--set-upstream-to=origin/main", "main"]);
        fixture.git(&["branch", "topic"]);
        let linked = fixture.0.root.join("linked");
        fixture.git(&["worktree", "add", linked.to_str().unwrap(), "topic"]);
        let snapshot = capture(&fixture.0).unwrap();
        let main = snapshot
            .context
            .branches
            .iter()
            .find(|branch| branch.name == "refs/heads/main")
            .unwrap();
        assert_eq!(main.upstream.as_deref(), Some("refs/remotes/origin/main"));
        let topic = snapshot
            .context
            .branches
            .iter()
            .find(|branch| branch.name == "refs/heads/topic")
            .unwrap();
        assert_eq!(
            std::fs::canonicalize(topic.worktree.as_ref().unwrap()).unwrap(),
            std::fs::canonicalize(&linked).unwrap()
        );
        assert_eq!(snapshot.context.remotes[0].name, "origin");
    }

    #[test]
    fn stale_token_refuses_execution_after_dirty_edit() {
        let fixture = Fixture::new();
        let state = crate::operations::OperationsState::default();
        let before = state.context(&fixture.0).unwrap();
        std::fs::write(fixture.0.root.join("file"), "changed\n").unwrap();
        let request = super::super::types::OperationRequest {
            kind: super::super::types::OperationKind::Fetch,
            target: None,
            branch: None,
            remote: None,
            remote_branch: None,
            new_branch: None,
            strategy: None,
            force: false,
            set_upstream: false,
            annotated: false,
            message: None,
            identity_revision: None,
            status_snapshot: None,
            mainline: None,
            reset_mode: None,
            include_untracked: true,
            drop_after: true,
            reinstate_index: false,
        };
        let result = state
            .execute(&fixture.0, &before.token, &request, &quiet())
            .unwrap();
        assert!(!result.success);
        assert!(result.changed);
        assert_eq!(result.stale, Some(true));
        assert!(result.message.contains("repository changed"));
        assert_ne!(result.context.token, before.token);
    }

    #[test]
    fn rejects_revision_expressions_as_branch_targets() {
        let fixture = Fixture::new();
        let target = Target {
            kind: TargetKind::LocalBranch,
            name: "refs/heads/main~0".to_string(),
            oid: Some(resolve(&fixture.0, "HEAD").unwrap()),
            snapshot_id: None,
            entry_id: None,
            group: None,
        };
        assert!(validate_target(&fixture.0, &target).is_err());
    }

    #[test]
    fn rejects_symbolic_branch_targets() {
        let fixture = Fixture::new();
        fixture.git(&["symbolic-ref", "refs/heads/alias", "refs/heads/main"]);
        let target = Target {
            kind: TargetKind::LocalBranch,
            name: "refs/heads/alias".to_string(),
            oid: Some(resolve(&fixture.0, "HEAD").unwrap()),
            snapshot_id: None,
            entry_id: None,
            group: None,
        };
        assert!(validate_direct_ref(&fixture.0, "refs/heads/main").is_ok());
        assert!(validate_target(&fixture.0, &target)
            .unwrap_err()
            .contains("symbolic"));
    }
}
