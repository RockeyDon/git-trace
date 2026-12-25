use super::super::context::capture;
use super::super::runner::quiet;
use super::*;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

static SEQUENCE: AtomicU64 = AtomicU64::new(0);
pub(crate) struct Fixture {
    pub repo: Repository,
    pub root: PathBuf,
}
impl Fixture {
    pub fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "gittrace-branches-{}-{}",
            std::process::id(),
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&root).unwrap();
        let repo = Repository {
            root: root.join("work"),
        };
        std::fs::create_dir_all(&repo.root).unwrap();
        let fixture = Self { repo, root };
        fixture.git(&["init", "-b", "main"]);
        fixture.git(&["config", "user.name", "Test"]);
        fixture.git(&["config", "user.email", "test@example.invalid"]);
        fixture.commit("base");
        fixture
    }
    pub fn git(&self, args: &[&str]) -> String {
        let output = Command::new("/usr/bin/git")
            .current_dir(&self.repo.root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{:?}: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().into()
    }
    pub fn commit(&self, text: &str) {
        std::fs::write(self.repo.root.join("file.txt"), text).unwrap();
        self.git(&["add", "."]);
        self.git(&["commit", "-m", text]);
    }
    pub fn request(&self, kind: &str, target: Option<(&str, &str)>) -> OperationRequest {
        let (target_kind, name) = target.unwrap_or(("commit", "HEAD"));
        let name = if name == "HEAD" {
            self.git(&["rev-parse", "HEAD"])
        } else {
            name.into()
        };
        let oid = self.git(&["rev-parse", &format!("{name}^{{}}")]);
        // Keep fixture independent of a serde_json test dependency.
        OperationRequest {
            kind: match kind {
                "checkout" => OperationKind::Checkout,
                "rename" => OperationKind::Rename,
                "track" => OperationKind::Track,
                "createTag" => OperationKind::CreateTag,
                "deleteTag" => OperationKind::DeleteTag,
                "deleteBranch" => OperationKind::DeleteBranch,
                "push" => OperationKind::Push,
                "pull" => OperationKind::Pull,
                "fetch" => OperationKind::Fetch,
                "deleteRemoteBranch" => OperationKind::DeleteRemoteBranch,
                _ => panic!("unknown operation"),
            },
            target: target.map(|_| super::super::types::Target {
                kind: match target_kind {
                    "localBranch" => TargetKind::LocalBranch,
                    "remoteBranch" => TargetKind::RemoteBranch,
                    "tag" => TargetKind::Tag,
                    _ => TargetKind::Commit,
                },
                name,
                oid: Some(oid),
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
    pub fn context(&self) -> Context {
        capture(&self.repo).unwrap().context
    }
    pub fn bare(&self) -> String {
        let path = self.root.join("remote.git");
        let result = Command::new("/usr/bin/git")
            .args(["init", "--bare"])
            .arg(&path)
            .output()
            .unwrap();
        assert!(result.status.success());
        let path = path.to_str().unwrap().to_string();
        self.git(&["remote", "add", "origin", &path]);
        self.git(&["push", "-u", "origin", "main"]);
        path
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
fn checkout_rename_tags_and_dirty_safety() {
    let fixture = Fixture::new();
    fixture.git(&["branch", "topic"]);
    let request = fixture.request("checkout", Some(("localBranch", "refs/heads/topic")));
    std::fs::write(fixture.repo.root.join("untracked"), "dirty").unwrap();
    assert!(
        execute(&fixture.repo, &request, &fixture.context(), &quiet())
            .unwrap_err()
            .contains("working tree")
    );
    std::fs::remove_file(fixture.repo.root.join("untracked")).unwrap();
    execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    assert_eq!(fixture.git(&["branch", "--show-current"]), "topic");
    let mut request = fixture.request("rename", Some(("localBranch", "refs/heads/topic")));
    request.new_branch = Some("renamed".into());
    execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    let mut request = fixture.request("createTag", Some(("commit", "HEAD")));
    request.new_branch = Some("release".into());
    request.annotated = true;
    request.message = Some("Release notes".into());
    execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    assert_eq!(fixture.git(&["cat-file", "-t", "refs/tags/release"]), "tag");
    let request = fixture.request("deleteTag", Some(("tag", "refs/tags/release")));
    execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    assert!(fixture.git(&["tag", "--list"]).is_empty());
    let request = fixture.request("deleteBranch", Some(("localBranch", "refs/heads/renamed")));
    assert!(
        execute(&fixture.repo, &request, &fixture.context(), &quiet())
            .unwrap_err()
            .contains("current branch")
    );
}

#[test]
fn validates_names_target_pin_and_worktree_occupancy() {
    let fixture = Fixture::new();
    for name in ["-f", "@{-1}", "bad..name", "refs/heads/../x"] {
        assert!(short_local(&fixture.repo, name).is_err(), "{name}");
    }
    fixture.git(&["branch", "topic"]);
    let mut request = fixture.request("checkout", Some(("localBranch", "refs/heads/topic")));
    request.target.as_mut().unwrap().oid = Some("0".repeat(40));
    assert!(execute(&fixture.repo, &request, &fixture.context(), &quiet()).is_err());
    let path = fixture.root.join("other");
    fixture.git(&["worktree", "add", path.to_str().unwrap(), "topic"]);
    let request = fixture.request("checkout", Some(("localBranch", "refs/heads/topic")));
    assert!(
        execute(&fixture.repo, &request, &fixture.context(), &quiet())
            .unwrap_err()
            .contains("another worktree")
    );
}

#[test]
fn remote_checkout_and_tracking_choices() {
    let fixture = Fixture::new();
    fixture.bare();
    fixture.git(&["push", "origin", "main:topic"]);
    fixture.git(&["fetch", "origin"]);
    let request = fixture.request(
        "checkout",
        Some(("remoteBranch", "refs/remotes/origin/topic")),
    );
    execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    assert_eq!(
        fixture.git(&["rev-parse", "--symbolic-full-name", "@{upstream}"]),
        "refs/remotes/origin/topic"
    );
    let request = fixture.request("track", Some(("localBranch", "refs/heads/topic")));
    execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    let mut request = fixture.request("track", Some(("remoteBranch", "refs/remotes/origin/main")));
    request.branch = Some("topic".into());
    execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    assert_eq!(
        fixture.git(&["rev-parse", "--symbolic-full-name", "@{upstream}"]),
        "refs/remotes/origin/main"
    );
}

#[test]
fn checkout_preserves_ignored_untracked_files_in_every_mode() {
    let fixture = Fixture::new();
    fixture.git(&["checkout", "-b", "topic"]);
    std::fs::write(
        fixture.repo.root.join("ignored.txt"),
        "tracked target content",
    )
    .unwrap();
    fixture.git(&["add", "ignored.txt"]);
    fixture.git(&["commit", "-m", "add target file"]);
    fixture.git(&["tag", "target-tag"]);
    fixture.git(&["checkout", "main"]);
    std::fs::write(fixture.repo.root.join(".git/info/exclude"), "ignored.txt\n").unwrap();
    std::fs::write(
        fixture.repo.root.join("ignored.txt"),
        "valuable ignored content",
    )
    .unwrap();
    let target_oid = fixture.git(&["rev-parse", "topic"]);
    fixture.git(&["update-ref", "refs/remotes/origin/topic", &target_oid]);
    fixture.git(&["remote", "add", "origin", "."]);
    for mode in ["local", "detached", "new", "remote"] {
        let mut request = match mode {
            "detached" => fixture.request("checkout", Some(("tag", "refs/tags/target-tag"))),
            "remote" => fixture.request(
                "checkout",
                Some(("remoteBranch", "refs/remotes/origin/topic")),
            ),
            _ => fixture.request("checkout", Some(("localBranch", "refs/heads/topic"))),
        };
        if mode == "new" {
            request.new_branch = Some("new-topic".into());
        }
        if mode == "remote" {
            request.new_branch = Some("remote-topic".into());
        }
        assert!(
            execute(&fixture.repo, &request, &fixture.context(), &quiet()).is_err(),
            "{mode}"
        );
        assert_eq!(
            std::fs::read_to_string(fixture.repo.root.join("ignored.txt")).unwrap(),
            "valuable ignored content",
            "{mode}"
        );
        assert_eq!(fixture.git(&["branch", "--show-current"]), "main");
    }
}

#[test]
fn symbolic_branch_and_tag_deletion_preserve_referents() {
    let fixture = Fixture::new();
    fixture.git(&["branch", "topic"]);
    fixture.git(&["symbolic-ref", "refs/heads/alias", "refs/heads/topic"]);
    fixture.git(&["tag", "real-tag"]);
    fixture.git(&["symbolic-ref", "refs/tags/alias-tag", "refs/tags/real-tag"]);
    for (kind, target_kind, name) in [
        ("deleteBranch", "localBranch", "refs/heads/alias"),
        ("deleteTag", "tag", "refs/tags/alias-tag"),
    ] {
        let request = fixture.request(kind, Some((target_kind, name)));
        assert!(
            execute(&fixture.repo, &request, &fixture.context(), &quiet())
                .unwrap_err()
                .contains("symbolic")
        );
    }
    let mut request = fixture.request("deleteBranch", None);
    request.branch = Some("alias".into());
    assert!(
        execute(&fixture.repo, &request, &fixture.context(), &quiet())
            .unwrap_err()
            .contains("symbolic")
    );
    assert_eq!(
        fixture.git(&["rev-parse", "refs/heads/topic"]),
        fixture.git(&["rev-parse", "refs/tags/real-tag"])
    );
    assert_eq!(
        fixture.git(&["symbolic-ref", "refs/heads/alias"]),
        "refs/heads/topic"
    );
    assert_eq!(
        fixture.git(&["symbolic-ref", "refs/tags/alias-tag"]),
        "refs/tags/real-tag"
    );
}
