use super::super::context::capture;
use super::super::types::Target;
use super::*;
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_REPO: AtomicU64 = AtomicU64::new(0);

#[test]
fn merge_and_rebase_preserve_ignored_obstructing_files() {
    for kind in [OperationKind::Merge, OperationKind::Rebase] {
        let repo = TestRepo::new();
        repo.commit("file", "base");
        repo.git(&["checkout", "-qb", "target"]);
        repo.commit("secret", "target content");
        repo.git(&["checkout", "-q", "main"]);
        repo.write(".git/info/exclude", "secret\n");
        repo.write("secret", "personal ignored content");
        let before = repo.git(&["rev-parse", "HEAD"]);
        assert!(repo
            .execute(&repo.request(kind, Some("refs/heads/target")))
            .is_err());
        assert_eq!(
            fs::read_to_string(repo.0.root.join("secret")).unwrap(),
            "personal ignored content"
        );
        assert_eq!(repo.git(&["rev-parse", "HEAD"]), before);
    }
}

struct TestRepo(Repository);

impl TestRepo {
    fn new() -> Self {
        let root = loop {
            let id = NEXT_REPO.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir()
                .join(format!("gittrace-integrate-{}-{id}", std::process::id()));
            match fs::create_dir(&path) {
                Ok(()) => break path,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => panic!("create integration fixture: {error}"),
            }
        };
        let fixture = Self(Repository { root });
        fixture.git(&["init", "--quiet", "--initial-branch=main"]);
        fixture.git(&["config", "user.name", "Integration Tester"]);
        fixture.git(&["config", "user.email", "integration@example.test"]);
        fixture.git(&["config", "commit.gpgsign", "false"]);
        fixture.git(&["config", "core.hooksPath", "/dev/null"]);
        fixture
    }

    fn git(&self, args: &[&str]) -> String {
        String::from_utf8(
            git(&self.0, args, &quiet()).unwrap_or_else(|error| panic!("git {args:?}: {error}")),
        )
        .unwrap()
        .trim_end()
        .to_string()
    }

    fn write(&self, path: &str, content: &str) {
        fs::write(self.0.root.join(path), content).unwrap();
    }

    fn commit(&self, path: &str, content: &str) -> String {
        self.write(path, content);
        self.git(&["add", "--", path]);
        self.git(&["commit", "--quiet", "--message", content]);
        self.git(&["rev-parse", "HEAD"])
    }

    fn context(&self) -> Context {
        capture(&self.0).unwrap().context
    }

    fn request(&self, kind: OperationKind, reference: Option<&str>) -> OperationRequest {
        OperationRequest {
            kind,
            target: reference.map(|name| Target {
                kind: if name.starts_with("refs/heads/") {
                    TargetKind::LocalBranch
                } else {
                    TargetKind::Commit
                },
                name: name.to_string(),
                oid: Some(self.git(&["rev-parse", "--verify", name])),
                snapshot_id: None,
                entry_id: None,
                group: None,
            }),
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
        }
    }

    fn execute(&self, request: &OperationRequest) -> Result<String, String> {
        execute(&self.0, request, &self.context(), &quiet())
    }

    fn divergent(&self, conflict: bool) -> (String, String) {
        let base = self.commit("file", "base\n");
        self.git(&["checkout", "--quiet", "-b", "feature"]);
        let feature = self.commit(if conflict { "file" } else { "feature" }, "feature\n");
        self.git(&["checkout", "--quiet", "main"]);
        self.commit(if conflict { "file" } else { "main" }, "main\n");
        (base, feature)
    }
}

impl Drop for TestRepo {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0.root);
    }
}

#[test]
fn merge_fast_forward_no_ff_and_ff_only_have_distinct_effects() {
    let repo = TestRepo::new();
    let base = repo.commit("file", "base\n");
    repo.git(&["checkout", "--quiet", "-b", "feature"]);
    let feature = repo.commit("feature", "feature\n");
    repo.git(&["checkout", "--quiet", "main"]);
    let mut request = repo.request(OperationKind::Merge, Some("refs/heads/feature"));
    request.strategy = Some("ff-only".into());
    repo.execute(&request).unwrap();
    assert_eq!(repo.git(&["rev-parse", "HEAD"]), feature);
    repo.git(&["reset", "--hard", &base]);
    request.strategy = Some("no-ff".into());
    request.message = Some("Merge selected feature".into());
    repo.execute(&request).unwrap();
    assert_eq!(
        repo.git(&["show", "--format=%s", "--no-patch", "HEAD"]),
        "Merge selected feature"
    );
    assert_eq!(repo.git(&["rev-parse", "HEAD^1"]), base);
    assert_eq!(repo.git(&["rev-parse", "HEAD^2"]), feature);
    repo.git(&["reset", "--hard", "HEAD^1"]);
    repo.commit("main", "main\n");
    let before = repo.git(&["rev-parse", "HEAD"]);
    request.strategy = Some("ff-only".into());
    assert!(repo.execute(&request).is_err());
    assert_eq!(repo.git(&["rev-parse", "HEAD"]), before);
    assert!(repo.context().state.is_none());
}

#[test]
fn merge_conflicts_are_preserved_and_support_continue_and_abort() {
    for abort in [false, true] {
        let repo = TestRepo::new();
        repo.divergent(true);
        let before = repo.git(&["rev-parse", "HEAD"]);
        let request = repo.request(OperationKind::Merge, Some("refs/heads/feature"));
        assert!(repo
            .execute(&request)
            .unwrap_err()
            .contains("Conflicts remain"));
        assert_eq!(repo.context().state, Some(OperationState::Merge));
        let continue_request = repo.request(OperationKind::Continue, None);
        assert!(repo
            .execute(&continue_request)
            .unwrap_err()
            .contains("Resolve and stage"));
        if abort {
            repo.execute(&repo.request(OperationKind::Abort, None))
                .unwrap();
            assert_eq!(repo.git(&["rev-parse", "HEAD"]), before);
            assert_eq!(
                fs::read_to_string(repo.0.root.join("file")).unwrap(),
                "main\n"
            );
        } else {
            repo.write("file", "resolved\n");
            repo.git(&["add", "file"]);
            repo.execute(&continue_request).unwrap();
            assert_eq!(repo.git(&["rev-parse", "HEAD^1"]), before);
            assert_eq!(
                repo.git(&["rev-parse", "HEAD^2"]),
                repo.git(&["rev-parse", "feature"])
            );
        }
        assert!(repo.context().state.is_none());
        assert!(!repo.context().conflicts);
    }
}

#[test]
fn rebase_replays_current_branch_onto_target() {
    let repo = TestRepo::new();
    let (_, feature) = repo.divergent(false);
    let before = repo.git(&["rev-parse", "HEAD"]);
    repo.execute(&repo.request(OperationKind::Rebase, Some("refs/heads/feature")))
        .unwrap();
    assert_eq!(repo.git(&["rev-parse", "HEAD^1"]), feature);
    assert_ne!(repo.git(&["rev-parse", "HEAD"]), before);
    assert_eq!(repo.git(&["symbolic-ref", "HEAD"]), "refs/heads/main");
    assert!(repo.0.root.join("main").is_file());
    assert!(repo.0.root.join("feature").is_file());
}

#[test]
fn rebase_conflicts_can_continue_while_detached_or_abort() {
    for abort in [false, true] {
        let repo = TestRepo::new();
        let (_, feature) = repo.divergent(true);
        let before = repo.git(&["rev-parse", "HEAD"]);
        assert!(repo
            .execute(&repo.request(OperationKind::Rebase, Some("refs/heads/feature")))
            .is_err());
        assert_eq!(repo.context().state, Some(OperationState::Rebase));
        assert!(repo.context().current_branch.is_none());
        assert!(repo
            .execute(&repo.request(OperationKind::Continue, None))
            .is_err());
        if abort {
            repo.execute(&repo.request(OperationKind::Abort, None))
                .unwrap();
            assert_eq!(repo.git(&["rev-parse", "HEAD"]), before);
        } else {
            repo.write("file", "resolved\n");
            repo.git(&["add", "file"]);
            repo.execute(&repo.request(OperationKind::Continue, None))
                .unwrap();
            assert_eq!(repo.git(&["rev-parse", "HEAD^1"]), feature);
        }
        assert_eq!(repo.git(&["symbolic-ref", "HEAD"]), "refs/heads/main");
        assert!(repo.context().state.is_none());
    }
}

#[test]
fn revert_normal_and_root_commits_create_commits_with_configured_identity() {
    let repo = TestRepo::new();
    let root = repo.commit("root", "root\n");
    let second = repo.commit("second", "second\n");
    repo.execute(&repo.request(OperationKind::Revert, Some(&second)))
        .unwrap();
    assert!(!repo.0.root.join("second").exists());
    assert_eq!(repo.git(&["rev-parse", "HEAD^1"]), second);
    assert_eq!(
        repo.git(&["show", "--no-patch", "--format=%an <%ae>", "HEAD"]),
        "Integration Tester <integration@example.test>"
    );
    repo.execute(&repo.request(OperationKind::Revert, Some(&root)))
        .unwrap();
    assert!(!repo.0.root.join("root").exists());
    assert_eq!(repo.git(&["status", "--porcelain"]), "");
}

#[test]
fn revert_runs_the_repositories_commit_hooks() {
    use std::os::unix::fs::PermissionsExt;
    let repo = TestRepo::new();
    repo.commit("file", "base\n");
    let selected = repo.commit("other", "other\n");
    let hook = repo.0.root.join(".git/hooks/post-commit");
    fs::write(
        &hook,
        "#!/bin/sh\nprintf invoked > .git/integration-hook-ran\n",
    )
    .unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    repo.git(&["config", "core.hooksPath", ".git/hooks"]);
    repo.execute(&repo.request(OperationKind::Revert, Some(&selected)))
        .unwrap();
    assert_eq!(
        fs::read_to_string(repo.0.root.join(".git/integration-hook-ran")).unwrap(),
        "invoked"
    );
}

#[test]
fn annotated_tag_targets_are_pinned_to_peeled_commits() {
    let repo = TestRepo::new();
    let base = repo.commit("file", "base\n");
    repo.git(&["tag", "--annotate", "--message", "release", "release"]);
    repo.commit("file", "later\n");
    let mut request = repo.request(OperationKind::Reset, Some(&base));
    request.target = Some(Target {
        kind: TargetKind::Tag,
        name: "refs/tags/release".into(),
        oid: Some(repo.git(&["rev-parse", "refs/tags/release^{}"])),
        snapshot_id: None,
        entry_id: None,
        group: None,
    });
    repo.execute(&request).unwrap();
    assert_eq!(repo.git(&["rev-parse", "HEAD"]), base);
}

#[test]
fn reverting_merge_requires_valid_mainline_and_reverts_that_parent_difference() {
    let repo = TestRepo::new();
    repo.divergent(false);
    repo.execute(&repo.request(OperationKind::Merge, Some("refs/heads/feature")))
        .unwrap();
    let merged = repo.git(&["rev-parse", "HEAD"]);
    let mut request = repo.request(OperationKind::Revert, Some(&merged));
    assert!(repo.execute(&request).unwrap_err().contains("mainline"));
    for parent in [0, 3] {
        request.mainline = Some(parent);
        assert!(repo.execute(&request).is_err());
    }
    request.mainline = Some(1);
    repo.execute(&request).unwrap();
    assert!(!repo.0.root.join("feature").exists());
    assert!(repo.0.root.join("main").exists());
    repo.git(&["reset", "--hard", &merged]);
    request.mainline = Some(2);
    repo.execute(&request).unwrap();
    assert!(repo.0.root.join("feature").exists());
    assert!(!repo.0.root.join("main").exists());
}

#[test]
fn revert_conflicts_can_continue_and_abort() {
    for abort in [false, true] {
        let repo = TestRepo::new();
        repo.commit("file", "base\n");
        let selected = repo.commit("file", "selected\n");
        let before = repo.commit("file", "later\n");
        assert!(repo
            .execute(&repo.request(OperationKind::Revert, Some(&selected)))
            .is_err());
        assert_eq!(repo.context().state, Some(OperationState::Revert));
        assert!(repo.context().conflicts);
        assert!(repo
            .execute(&repo.request(OperationKind::Continue, None))
            .is_err());
        if abort {
            repo.execute(&repo.request(OperationKind::Abort, None))
                .unwrap();
            assert_eq!(repo.git(&["rev-parse", "HEAD"]), before);
            assert_eq!(
                fs::read_to_string(repo.0.root.join("file")).unwrap(),
                "later\n"
            );
        } else {
            repo.write("file", "resolved\n");
            repo.git(&["add", "file"]);
            repo.execute(&repo.request(OperationKind::Continue, None))
                .unwrap();
            assert_eq!(repo.git(&["rev-parse", "HEAD^1"]), before);
        }
        assert!(repo.context().state.is_none());
        assert!(!repo.context().conflicts);
    }
}

#[test]
fn reset_modes_preserve_or_replace_index_and_worktree_as_requested() {
    for mode in [None, Some("mixed"), Some("soft"), Some("hard")] {
        let repo = TestRepo::new();
        let base = repo.commit("file", "base\n");
        repo.commit("file", "committed\n");
        repo.write("file", "staged\n");
        repo.git(&["add", "file"]);
        repo.write("file", "unstaged\n");
        repo.write("untracked", "keep\n");
        let mut request = repo.request(OperationKind::Reset, Some(&base));
        request.reset_mode = mode.map(str::to_string);
        repo.execute(&request).unwrap();
        assert_eq!(repo.git(&["rev-parse", "HEAD"]), base);
        assert_eq!(
            repo.git(&["show", ":file"]),
            if mode == Some("soft") {
                "staged"
            } else {
                "base"
            }
        );
        assert_eq!(
            fs::read_to_string(repo.0.root.join("file")).unwrap(),
            if mode == Some("hard") {
                "base\n"
            } else {
                "unstaged\n"
            }
        );
        assert!(repo.0.root.join("untracked").is_file());
    }
}

#[test]
fn integration_rejects_dirty_index_worktree_and_untracked_files() {
    for kind in [
        OperationKind::Merge,
        OperationKind::Rebase,
        OperationKind::Revert,
    ] {
        for dirty in ["unstaged", "staged", "untracked"] {
            let repo = TestRepo::new();
            let (_, feature) = repo.divergent(false);
            let before = repo.git(&["rev-parse", "HEAD"]);
            repo.write(if dirty == "untracked" { "new" } else { "file" }, "dirty\n");
            if dirty == "staged" {
                repo.git(&["add", "file"]);
            }
            let target = if kind == OperationKind::Revert {
                feature.as_str()
            } else {
                "refs/heads/feature"
            };
            assert!(repo
                .execute(&repo.request(kind, Some(target)))
                .unwrap_err()
                .contains("Commit or stash"));
            assert_eq!(repo.git(&["rev-parse", "HEAD"]), before);
            assert!(repo.context().state.is_none());
        }
    }
}

#[test]
fn initial_operations_reject_detached_head_and_recovery_rejects_no_state() {
    let repo = TestRepo::new();
    let base = repo.commit("file", "base\n");
    repo.git(&["checkout", "--quiet", "--detach"]);
    for kind in [
        OperationKind::Merge,
        OperationKind::Rebase,
        OperationKind::Revert,
        OperationKind::Reset,
    ] {
        assert!(repo
            .execute(&repo.request(kind, Some(&base)))
            .unwrap_err()
            .contains("local branch"));
    }
    for kind in [OperationKind::Continue, OperationKind::Abort] {
        assert!(repo
            .execute(&repo.request(kind, None))
            .unwrap_err()
            .contains("no operation"));
    }
}

#[test]
fn same_branch_same_commit_and_changed_target_are_rejected_without_mutation() {
    let repo = TestRepo::new();
    repo.commit("file", "base\n");
    repo.git(&["branch", "same"]);
    for kind in [OperationKind::Merge, OperationKind::Rebase] {
        assert!(repo
            .execute(&repo.request(kind, Some("refs/heads/main")))
            .unwrap_err()
            .contains("different branch"));
        assert!(repo
            .execute(&repo.request(kind, Some("refs/heads/same")))
            .unwrap_err()
            .contains("already the current"));
    }
    let request = repo.request(OperationKind::Reset, Some("refs/heads/same"));
    let changed = repo.commit("other", "other\n");
    repo.git(&["update-ref", "refs/heads/same", &changed]);
    assert!(repo.execute(&request).unwrap_err().contains("changed"));
    assert_eq!(repo.git(&["rev-parse", "HEAD"]), changed);
}

#[test]
fn malformed_strategy_mode_mainline_and_target_are_rejected() {
    let repo = TestRepo::new();
    let (_, feature) = repo.divergent(false);
    for kind in [OperationKind::Merge, OperationKind::Rebase] {
        let mut request = repo.request(kind, Some("refs/heads/feature"));
        request.strategy = Some("unexpected".into());
        assert!(repo.execute(&request).unwrap_err().contains("strategy"));
    }
    let mut reset = repo.request(OperationKind::Reset, Some(&feature));
    reset.reset_mode = Some("unexpected".into());
    assert!(repo.execute(&reset).unwrap_err().contains("reset mode"));
    let mut revert = repo.request(OperationKind::Revert, Some(&feature));
    revert.mainline = Some(1);
    assert!(repo.execute(&revert).unwrap_err().contains("only"));
    reset.target.as_mut().unwrap().kind = TargetKind::File;
    assert!(repo
        .execute(&reset)
        .unwrap_err()
        .contains("requires a commit"));
}
