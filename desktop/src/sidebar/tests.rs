use super::*;
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_REPO: AtomicU64 = AtomicU64::new(0);

struct TestRepo(Repository);

impl TestRepo {
    fn new() -> Self {
        let root = loop {
            let index = NEXT_REPO.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir()
                .join(format!("gittrace-sidebar-{}-{index}", std::process::id()));
            match fs::create_dir(&path) {
                Ok(()) => break path,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => panic!("create sidebar test repository: {error}"),
            }
        };
        let repo = Self(Repository { root });
        repo.git(&["init", "--quiet", "--initial-branch=main"]);
        repo.git(&["config", "user.name", "Sidebar Tester"]);
        repo.git(&["config", "user.email", "sidebar@example.test"]);
        repo
    }

    fn git(&self, args: &[&str]) -> String {
        let output = self.0.git().args(args).output().unwrap();
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            display(&output.stderr)
        );
        display(&output.stdout).trim_end().to_owned()
    }

    fn commit(&self) -> String {
        fs::write(self.0.root.join("file"), "base\n").unwrap();
        self.git(&["add", "file"]);
        self.git(&["commit", "--quiet", "-m", "base: subject"]);
        self.git(&["rev-parse", "HEAD"])
    }

    fn stash(&self, content: &str, message: Option<&str>) -> String {
        fs::write(self.0.root.join("file"), content).unwrap();
        match message {
            Some(message) => self.git(&["stash", "push", "--quiet", "-m", message]),
            None => self.git(&["stash", "push", "--quiet"]),
        };
        self.git(&["rev-parse", "refs/stash"])
    }
}

impl Drop for TestRepo {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0.root);
    }
}

#[test]
fn repository_information_and_unborn_branch_are_independent_of_history() {
    let repo = TestRepo::new();
    let info = repo.0.load_repository_info().unwrap();
    assert_eq!(
        Path::new(&info.path),
        fs::canonicalize(&repo.0.root).unwrap()
    );
    assert_eq!(
        info.name,
        repo.0.root.file_name().unwrap().to_string_lossy()
    );
    let branches = repo.0.load_local_branches().unwrap();
    assert_eq!(branches.current_branch.as_deref(), Some("main"));
    assert!(!branches.detached);
    assert!(branches.branches.is_empty());
    assert!(repo.0.load_remote_branches().unwrap().is_empty());
    assert!(repo.0.load_tags().unwrap().is_empty());
    assert!(repo.0.load_stashes().unwrap().is_empty());
}

#[test]
fn local_branches_preserve_hierarchy_and_current_branch_with_shared_oid() {
    let repo = TestRepo::new();
    let oid = repo.commit();
    repo.git(&["branch", "feat/same-oid"]);
    repo.git(&["branch", "another"]);
    repo.git(&["checkout", "--quiet", "feat/same-oid"]);
    repo.git(&["update-ref", "refs/remotes/origin/other", &oid]);
    repo.git(&["tag", "release"]);
    let result = repo.0.load_local_branches().unwrap();
    assert_eq!(result.current_branch.as_deref(), Some("feat/same-oid"));
    assert!(!result.detached);
    assert_eq!(
        result
            .branches
            .iter()
            .map(|branch| branch.name.as_str())
            .collect::<Vec<_>>(),
        ["another", "feat/same-oid", "main"]
    );
    assert!(result.branches.iter().all(|branch| branch.oid == oid));
    repo.git(&["checkout", "--quiet", "--detach", "HEAD"]);
    let detached = repo.0.load_local_branches().unwrap();
    assert!(detached.detached);
    assert!(detached.current_branch.is_none());
    assert_eq!(detached.branches.len(), 3);
}

#[test]
fn remote_branches_exclude_symbolic_refs_and_other_groups() {
    let repo = TestRepo::new();
    let oid = repo.commit();
    repo.git(&["update-ref", "refs/remotes/origin/feat/nested", &oid]);
    repo.git(&["update-ref", "refs/remotes/upstream/main", &oid]);
    repo.git(&[
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/feat/nested",
    ]);
    repo.git(&["tag", "v1"]);
    let result = repo.0.load_remote_branches().unwrap();
    assert_eq!(
        result
            .iter()
            .map(|branch| branch.name.as_str())
            .collect::<Vec<_>>(),
        ["origin/feat/nested", "upstream/main"]
    );
    assert!(result.iter().all(|branch| branch.oid == oid));
}

#[test]
fn tags_include_lightweight_and_recursively_peeled_annotated_tags() {
    let repo = TestRepo::new();
    let oid = repo.commit();
    repo.git(&["tag", "lightweight"]);
    repo.git(&["tag", "-a", "annotated", "-m", "tag message"]);
    repo.git(&["tag", "-a", "nested", "annotated", "-m", "nested tag"]);
    repo.git(&["tag", "releases/版本"]);
    let result = repo.0.load_tags().unwrap();
    assert_eq!(
        result
            .iter()
            .map(|tag| tag.name.as_str())
            .collect::<Vec<_>>(),
        ["annotated", "lightweight", "nested", "releases/版本"]
    );
    assert!(result.iter().all(|tag| tag.oid == oid));
}

#[test]
fn non_utf8_ref_names_have_consistent_lossy_display() {
    // APFS cannot create invalid UTF-8 ref filenames; validate the byte decoder directly.
    let bytes =
        b"refs/heads/feat/non-utf8-\xff\x000000000000000000000000000000000000000000\x00\x00\n";
    let records = ref_records(bytes).unwrap();
    let name = ref_name(records[0][0], b"refs/heads/").unwrap();
    assert_eq!(name, "feat/non-utf8-�");
    assert_eq!(name, display(b"feat/non-utf8-\xff"));
}

#[test]
fn stashes_preserve_newest_first_order_and_parse_standard_and_custom_subjects() {
    let repo = TestRepo::new();
    repo.commit();
    repo.git(&["checkout", "--quiet", "-b", "feat/work"]);
    let old = repo.stash("first\n", None);
    let named = repo.stash("second\n", Some("no2: more details"));
    repo.git(&["stash", "store", "-m", "custom: raw: subject", &old]);
    let result = repo.0.load_stashes().unwrap();
    assert_eq!(
        result
            .iter()
            .map(|entry| entry.id.as_str())
            .collect::<Vec<_>>(),
        ["stash@{0}", "stash@{1}", "stash@{2}"]
    );
    assert_eq!(result[0].oid, old);
    assert_eq!(result[0].branch, None);
    assert_eq!(result[0].name, "custom: raw: subject");
    assert_eq!(result[1].oid, named);
    assert_eq!(result[1].branch.as_deref(), Some("feat/work"));
    assert_eq!(result[1].name, "no2: more details");
    assert_eq!(result[2].oid, old);
    assert_eq!(result[2].branch.as_deref(), Some("feat/work"));
    assert!(result[2].name.ends_with("base: subject"));
}

#[test]
fn stash_subject_fallback_preserves_raw_details() {
    assert_eq!(
        stash_subject("On main: no2"),
        (Some("main".into()), "no2".into())
    );
    assert_eq!(
        stash_subject("WIP on feat/x: abc123 summary: details"),
        (Some("feat/x".into()), "abc123 summary: details".into())
    );
    for raw in [
        "raw subject",
        "On main",
        "On : missing branch",
        "On (no branch): detached",
        "WIP on (no branch): abc123 summary",
    ] {
        assert_eq!(stash_subject(raw), (None, raw.into()));
    }
}

#[test]
fn all_queries_report_repository_errors() {
    let repo = TestRepo::new();
    let missing = Repository {
        root: repo.0.root.join("missing"),
    };
    assert!(missing.load_repository_info().is_err());
    assert!(missing.load_local_branches().is_err());
    assert!(missing.load_remote_branches().is_err());
    assert!(missing.load_tags().is_err());
    assert!(missing.load_stashes().is_err());
    let invalid = Repository {
        root: repo.0.root.join("not-a-repository"),
    };
    fs::create_dir(&invalid.root).unwrap();
    assert!(invalid
        .load_repository_info()
        .unwrap_err()
        .contains("not a git repository"));
    assert!(invalid.load_stashes().is_err());
}

#[test]
fn runner_reports_git_failures_and_output_overflow_without_truncating() {
    let repo = TestRepo::new();
    let error = query(
        repo.0.git().arg("not-a-git-command"),
        "test invalid command",
        Instant::now() + QUERY_TIMEOUT,
    )
    .unwrap_err();
    assert!(error.contains("test invalid command"));
    assert!(error.contains("not-a-git-command"));
    for redirect in ["", " >&2"] {
        let mut command = Command::new("/bin/sh");
        command.args([
            "-c",
            &format!("while :; do printf '0123456789abcdef'{redirect}; done"),
        ]);
        let error = run_with_limits(
            &mut command,
            "test output limit",
            Duration::from_secs(1),
            100,
        )
        .unwrap_err();
        assert!(error.contains("exceeded 100 bytes"), "{error}");
    }
}

#[test]
fn runner_deadline_kills_and_reaps_parent() {
    let repo = TestRepo::new();
    let marker = repo.0.root.join("child-pid");
    let mut command = Command::new("/bin/sh");
    command
        .args(["-c", "echo $$ > \"$1\"; sleep 30 & wait", "sidebar-test"])
        .arg(&marker);
    let start = Instant::now();
    let error = run_with_limits(
        &mut command,
        "test deadline",
        Duration::from_millis(150),
        1024,
    )
    .unwrap_err();
    assert!(error.contains("timed out"), "{error}");
    assert!(start.elapsed() < Duration::from_secs(2));
    let pid = fs::read_to_string(marker)
        .unwrap()
        .trim()
        .parse::<i32>()
        .unwrap();
    assert_eq!(
        nix::sys::wait::waitpid(Pid::from_raw(pid), None),
        Err(nix::errno::Errno::ECHILD)
    );
}

#[test]
fn runner_deadline_also_covers_output_held_by_descendants_after_parent_exits() {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", "sleep 30 & exit 0"]);
    let start = Instant::now();
    let error = run_with_limits(
        &mut command,
        "test inherited pipes",
        Duration::from_millis(100),
        1024,
    )
    .unwrap_err();
    assert!(error.contains("timed out"), "{error}");
    assert!(start.elapsed() < Duration::from_secs(2));
}

#[test]
fn runner_drains_stdout_and_stderr_before_returning_status() {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", "printf 'out'; printf 'err' >&2; exit 7"]);
    let output = run_with_limits(&mut command, "test pipes", Duration::from_secs(1), 1024).unwrap();
    assert_eq!(output.status.code(), Some(7));
    assert_eq!(output.stdout, b"out");
    assert_eq!(output.stderr, b"err");
}

#[test]
fn runner_streams_large_batch_input_while_draining_output() {
    let input = vec![b'x'; 1024 * 1024];
    let output = run_until(
        &mut Command::new("/bin/cat"),
        "test batch input",
        Instant::now() + Duration::from_secs(2),
        input.len(),
        Some(&input),
    )
    .unwrap();
    assert!(output.status.success());
    assert_eq!(output.stdout, input);
    assert!(output.stderr.is_empty());
}
