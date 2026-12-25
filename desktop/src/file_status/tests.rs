use super::*;
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};

struct Fixture(Repository);
impl Fixture {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir().join(format!(
            "gittrace-status-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let repo = Self(Repository { root });
        repo.git(&["init", "-q", "--initial-branch=main"]);
        repo.git(&["config", "user.name", "GitTrace Test"]);
        repo.git(&["config", "user.email", "test@example.invalid"]);
        repo
    }
    fn git(&self, args: &[&str]) -> Vec<u8> {
        let output = run(self.0.git().args(args), "fixture").unwrap();
        checked(output, "fixture").unwrap()
    }
    fn write(&self, path: &str, text: impl AsRef<[u8]>) {
        fs::write(self.0.root.join(path), text).unwrap();
    }
    fn seed(&self, files: &[&str]) {
        for path in files {
            self.write(path, "base\n");
        }
        self.git(&["add", "--all"]);
        self.git(&["commit", "-qm", "seed"]);
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0.root);
    }
}

fn item<'a>(status: &'a FileStatus, path: &str, group: Group) -> &'a FileStatusEntry {
    status
        .entries
        .iter()
        .find(|item| item.path == path && item.group == group)
        .unwrap()
}

#[test]
fn honors_configured_ignore_file_without_hiding_other_files() {
    let repo = Fixture::new();
    repo.write(".git/custom ignore", "ignored\n");
    let ignore = repo.0.root.join(".git/custom ignore");
    repo.git(&["config", "core.excludesFile", ignore.to_str().unwrap()]);
    repo.write("ignored", "not shown");
    repo.write("visible", "shown");
    let files = FileStatusState::default().load(&repo.0).unwrap();
    assert_eq!(files.entries.len(), 1);
    assert_eq!(files.entries[0].path, "visible");
}

#[test]
fn reports_clean_and_dual_status_and_changes_only_one_index_entry() {
    let repo = Fixture::new();
    repo.seed(&["dual pattern[1]", "other"]);
    let state = FileStatusState::default();
    assert!(state.load(&repo.0).unwrap().entries.is_empty());
    repo.write("dual pattern[1]", "indexed\n");
    repo.write("other", "independent\n");
    repo.git(&["add", "--", "dual pattern[1]", "other"]);
    repo.write("dual pattern[1]", "worktree\n");
    let status = state.load(&repo.0).unwrap();
    let diff = |group| {
        state
            .diff(
                &repo.0,
                &status.snapshot_id,
                &item(&status, "dual pattern[1]", group).id,
            )
            .unwrap()
            .text
    };
    assert!(diff(Group::Staged).contains("+indexed"));
    assert!(diff(Group::Unstaged).contains("+worktree"));
    let status = state
        .set_staged(
            &repo.0,
            &status.snapshot_id,
            &item(&status, "dual pattern[1]", Group::Unstaged).id,
            true,
        )
        .unwrap();
    assert_eq!(repo.git(&["show", ":dual pattern[1]"]), b"worktree\n");
    state
        .set_staged(
            &repo.0,
            &status.snapshot_id,
            &item(&status, "dual pattern[1]", Group::Staged).id,
            false,
        )
        .unwrap();
    assert_eq!(repo.git(&["show", ":dual pattern[1]"]), b"base\n");
    assert_eq!(repo.git(&["show", ":other"]), b"independent\n");
    assert_eq!(
        fs::read(repo.0.root.join("dual pattern[1]")).unwrap(),
        b"worktree\n"
    );
}

#[test]
fn untracked_and_unborn_handle_text_binary_large_and_symlink() {
    let repo = Fixture::new();
    repo.write("new\nfile", "new content\n");
    repo.write("binary", b"\0file");
    repo.write("big", "x".repeat(MAX_DIFF_BYTES + 1));
    std::os::unix::fs::symlink("new\nfile", repo.0.root.join("link")).unwrap();
    let state = FileStatusState::default();
    let status = state.load(&repo.0).unwrap();
    let diff = |path| {
        state
            .diff(
                &repo.0,
                &status.snapshot_id,
                &item(&status, path, Group::Unstaged).id,
            )
            .unwrap()
    };
    assert!(diff("new\nfile").text.contains("+new content"));
    assert_eq!(diff("binary").kind, DiffKind::Binary);
    assert_eq!(diff("big").kind, DiffKind::TooLarge);
    assert!(!diff("link").text.contains("new content"));
    let status = state
        .set_staged(
            &repo.0,
            &status.snapshot_id,
            &item(&status, "new\nfile", Group::Unstaged).id,
            true,
        )
        .unwrap();
    assert!(state
        .diff(
            &repo.0,
            &status.snapshot_id,
            &item(&status, "new\nfile", Group::Staged).id
        )
        .unwrap()
        .text
        .contains("+new content"));
    let status = state
        .set_staged(
            &repo.0,
            &status.snapshot_id,
            &item(&status, "new\nfile", Group::Staged).id,
            false,
        )
        .unwrap();
    assert_eq!(item(&status, "new\nfile", Group::Unstaged).status, '?');
    assert_eq!(
        fs::read(repo.0.root.join("new\nfile")).unwrap(),
        b"new content\n"
    );
}

#[test]
fn handles_staged_rename_and_unstaged_delete() {
    let repo = Fixture::new();
    repo.seed(&["original", "delete"]);
    repo.git(&["mv", "original", "renamed"]);
    fs::remove_file(repo.0.root.join("delete")).unwrap();
    let state = FileStatusState::default();
    let status = state.load(&repo.0).unwrap();
    let rename = item(&status, "renamed", Group::Staged);
    assert_eq!(rename.old_path.as_deref(), Some("original"));
    assert_eq!(
        state
            .diff(&repo.0, &status.snapshot_id, &rename.id)
            .unwrap()
            .kind,
        DiffKind::Empty
    );
    let status = state
        .set_staged(&repo.0, &status.snapshot_id, &rename.id, false)
        .unwrap();
    assert!(!repo.0.root.join("original").exists());
    assert!(repo.0.root.join("renamed").exists());
    assert_eq!(repo.git(&["diff", "--cached", "--name-only"]), b"");
    let status = state
        .set_staged(
            &repo.0,
            &status.snapshot_id,
            &item(&status, "delete", Group::Unstaged).id,
            true,
        )
        .unwrap();
    assert_eq!(item(&status, "delete", Group::Staged).status, 'D');
}

#[test]
fn stages_and_unstages_a_whole_group_with_newline_paths() {
    let repo = Fixture::new();
    repo.seed(&["tracked", "other"]);
    repo.write("tracked", "updated\n");
    repo.write("new\nfile", "new content\n");
    repo.write("other", "also updated\n");
    let state = FileStatusState::default();
    let status = state.load(&repo.0).unwrap();
    let status = state
        .set_group_staged(&repo.0, &status.snapshot_id, Group::Unstaged, true)
        .unwrap();
    assert_eq!(status.entries.len(), 3);
    assert!(status
        .entries
        .iter()
        .all(|item| item.group == Group::Staged));
    assert_eq!(repo.git(&["show", ":new\nfile"]), b"new content\n");
    let status = state
        .set_group_staged(&repo.0, &status.snapshot_id, Group::Staged, false)
        .unwrap();
    assert_eq!(status.entries.len(), 3);
    assert!(status
        .entries
        .iter()
        .all(|item| item.group == Group::Unstaged));
    assert_eq!(repo.git(&["diff", "--cached", "--name-only"]), b"");
}

#[test]
fn stale_snapshot_and_index_lock_never_overwrite_other_writes() {
    let repo = Fixture::new();
    repo.seed(&["file"]);
    let state = FileStatusState::default();
    repo.write("file", "first\n");
    repo.git(&["add", "file"]);
    let stale = state.load(&repo.0).unwrap();
    repo.write("file", "second\n");
    repo.git(&["add", "file"]);
    let unstage = |status: &FileStatus| {
        state.set_staged(
            &repo.0,
            &status.snapshot_id,
            &item(status, "file", Group::Staged).id,
            false,
        )
    };
    assert!(unstage(&stale).unwrap_err().contains("刷新"));
    let current = state.load(&repo.0).unwrap();
    assert!(unstage(&stale).unwrap_err().contains("刷新"));
    repo.write(".git/index.lock", "lock");
    assert!(unstage(&current).unwrap_err().contains("index.lock"));
    assert_eq!(repo.git(&["show", ":file"]), b"second\n");
}

#[test]
fn a_conflict_is_listed_once_and_resolution_can_be_staged() {
    let repo = Fixture::new();
    repo.seed(&["file"]);
    repo.git(&["checkout", "-qb", "other"]);
    repo.write("file", "other\n");
    repo.git(&["commit", "-qam", "other"]);
    repo.git(&["checkout", "-q", "main"]);
    repo.write("file", "main\n");
    repo.git(&["commit", "-qam", "main"]);
    assert!(!run(repo.0.git().args(["merge", "other"]), "merge fixture")
        .unwrap()
        .status
        .success());
    let state = FileStatusState::default();
    let status = state.load(&repo.0).unwrap();
    assert_eq!(status.entries.len(), 1);
    let conflicted = item(&status, "file", Group::Unstaged);
    assert_eq!(conflicted.status, 'U');
    assert!(conflicted.actionable);
    repo.write("file", "resolved\n");
    let status = state.load(&repo.0).unwrap();
    let conflicted = item(&status, "file", Group::Unstaged);
    state
        .set_staged(&repo.0, &status.snapshot_id, &conflicted.id, true)
        .unwrap();
    assert!(repo.git(&["ls-files", "--unmerged"]).is_empty());
    assert_eq!(repo.git(&["show", ":file"]), b"resolved\n");
}

#[test]
fn bounded_status_output_preserves_exact_limit_and_git_errors() {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", "printf 1234; printf failure >&2; exit 7"]);
    let output = read_status_command(&mut command, 4).unwrap();
    assert_eq!(output.stdout, b"1234");
    assert_eq!(output.stderr, b"failure");
    assert_eq!(output.status.code(), Some(7));
    assert!(checked(output, "load file status")
        .unwrap_err()
        .contains("failure"));
}

#[test]
fn oversized_status_streams_are_terminated_and_reaped() {
    let repo = Fixture::new();
    for (stream, redirect, limit) in [
        ("标准输出", "", 128),
        ("错误输出", " >&2", MAX_STATUS_BYTES),
    ] {
        let pid_path = repo.0.root.join("child-pid");
        let script = format!(
            "printf '%s' $$ > \"$1\"; while :; do printf '0123456789abcdef'{redirect}; done"
        );
        let mut command = Command::new("/bin/sh");
        command
            .args(["-c", &script, "status-limit-test"])
            .arg(&pid_path);
        let started = std::time::Instant::now();
        let error = read_status_command(&mut command, limit).unwrap_err();
        assert!(error.contains(stream), "{error}");
        assert!(error.contains("上限"), "{error}");
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
        let pid = fs::read_to_string(pid_path).unwrap();
        let status = Command::new("/bin/kill")
            .args(["-0", pid.trim()])
            .output()
            .unwrap();
        assert!(
            !status.status.success(),
            "status child {pid} was not reaped"
        );
    }
}

#[test]
fn status_entry_limit_rejects_whole_snapshot_without_truncation() {
    let mut bytes = b"# branch.oid (initial)\0".to_vec();
    for index in 0..MAX_STATUS_ENTRIES {
        bytes.extend_from_slice(format!("? file-{index}\0").as_bytes());
    }
    assert_eq!(parse_status(&bytes).unwrap().1.len(), MAX_STATUS_ENTRIES);
    bytes.extend_from_slice(b"? overflow\0");
    let error = parse_status(&bytes).err().unwrap();
    assert!(error.contains("100000"));
    assert!(error.contains("上限"));
}
