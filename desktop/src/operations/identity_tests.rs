use super::runner::{git, quiet};
use super::types::{OperationKind, OperationRequest, Target, TargetKind};
use super::OperationsState;
use crate::identity::{confirm, IdentityStore};
use crate::repository::Repository;
use std::path::PathBuf;

struct Fixture {
    directory: PathBuf,
    repo: Repository,
    identities: IdentityStore,
}

impl Fixture {
    fn new() -> Self {
        let directory = std::env::temp_dir().join(format!(
            "gittrace-operation-identity-{}",
            uuid::Uuid::new_v4()
        ));
        let root = directory.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        let fixture = Self {
            repo: Repository { root },
            identities: IdentityStore::new(directory.join("identities.json")),
            directory,
        };
        fixture.git(&["init", "-q", "--initial-branch=main"]);
        fixture.git(&["config", "user.name", "Original Author"]);
        fixture.git(&["config", "user.email", "original@example.invalid"]);
        fixture.git(&["config", "commit.gpgsign", "false"]);
        fixture.git(&["config", "core.hooksPath", "/dev/null"]);
        fixture.commit("file", "base\n");
        fixture
    }

    fn git(&self, args: &[&str]) -> String {
        String::from_utf8(git(&self.repo, args, &quiet()).unwrap())
            .unwrap()
            .trim()
            .into()
    }

    fn commit(&self, name: &str, text: &str) {
        std::fs::write(self.repo.root.join(name), text).unwrap();
        self.git(&["add", "--", name]);
        self.git(&["commit", "-qm", text]);
    }

    fn state(&self) -> OperationsState {
        OperationsState::for_repository(&self.repo)
            .unwrap()
            .with_identity(self.identities.clone())
    }

    fn confirm(&self) {
        confirm(&self.repo, &self.identities, None).unwrap();
    }

    fn use_identity(&self, name: &str, email: &str) {
        self.git(&["config", "user.name", name]);
        self.git(&["config", "user.email", email]);
        self.confirm();
    }

    fn request(&self, kind: OperationKind) -> OperationRequest {
        serde_json::from_value(serde_json::json!({ "kind": match kind {
            OperationKind::Merge => "merge",
            OperationKind::Pull => "pull",
            OperationKind::Rebase => "rebase",
            OperationKind::Revert => "revert",
            OperationKind::Continue => "continue",
            OperationKind::CreateStash => "createStash",
            OperationKind::CreateTag => "createTag",
            OperationKind::ApplyStash => "applyStash",
            OperationKind::Discard => "discard",
            _ => panic!("unsupported identity test request"),
        }}))
        .unwrap()
    }

    fn target(&self, name: &str) -> Target {
        Target {
            kind: TargetKind::LocalBranch,
            name: name.into(),
            oid: Some(self.git(&["rev-parse", name])),
            snapshot_id: None,
            entry_id: None,
            group: None,
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.directory);
    }
}

#[test]
fn identity_producing_operations_reject_unconfirmed_identity_before_git_mutation() {
    let fixture = Fixture::new();
    let state = fixture.state();
    let original = fixture.git(&["rev-parse", "HEAD"]);
    for kind in [
        OperationKind::Merge,
        OperationKind::Pull,
        OperationKind::Rebase,
        OperationKind::Revert,
        OperationKind::Continue,
        OperationKind::CreateStash,
        OperationKind::CreateTag,
    ] {
        let context = state.context(&fixture.repo).unwrap();
        assert!(context.identity_issue.is_some());
        assert!(context.identity.is_none());
        let mut request = fixture.request(kind);
        request.annotated = true;
        let result = state
            .execute(&fixture.repo, &context.token, &request, &quiet())
            .unwrap();
        assert!(!result.success, "{kind:?}");
        assert!(
            result.message.contains("身份"),
            "{kind:?}: {}",
            result.message
        );
        assert!(!result.changed);
        assert_eq!(fixture.git(&["rev-parse", "HEAD"]), original);
    }
}

#[test]
fn actual_identity_changes_and_reconfirmation_expire_operation_contexts() {
    let fixture = Fixture::new();
    fixture.confirm();
    let state = fixture.state();
    let original = state.context(&fixture.repo).unwrap();
    assert_eq!(original.identity.as_ref().unwrap().name, "Original Author");
    fixture.git(&["config", "user.email", "changed@example.invalid"]);
    let request = fixture.request(OperationKind::CreateStash);
    let stale = state
        .execute(&fixture.repo, &original.token, &request, &quiet())
        .unwrap();
    assert_eq!(stale.stale, Some(true));
    assert!(stale.context.identity_issue.is_some());
    assert!(stale.context.identity.is_none());
    let token = stale.context.token;
    fixture.confirm();
    let stale = state
        .execute(&fixture.repo, &token, &request, &quiet())
        .unwrap();
    assert_eq!(stale.stale, Some(true));
    assert_eq!(
        stale.context.identity.as_ref().unwrap().email,
        "changed@example.invalid"
    );
}

#[test]
fn deleting_selected_identity_expires_context_without_changing_git_config() {
    let fixture = Fixture::new();
    fixture.confirm();
    let state = fixture.state();
    let context = state.context(&fixture.repo).unwrap();
    let config = std::fs::read(fixture.repo.root.join(".git/config")).unwrap();
    let path = fixture.directory.join("identities.json");
    let mut library: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    library["identities"] = serde_json::json!([]);
    library["bindings"] = serde_json::json!({});
    library["revision"] = serde_json::json!(library["revision"].as_u64().unwrap() + 1);
    std::fs::write(path, serde_json::to_vec(&library).unwrap()).unwrap();
    let result = state
        .execute(
            &fixture.repo,
            &context.token,
            &fixture.request(OperationKind::CreateStash),
            &quiet(),
        )
        .unwrap();
    assert_eq!(result.stale, Some(true));
    assert!(result.context.identity_issue.is_some());
    assert!(result.context.identity.is_none());
    assert_eq!(
        std::fs::read(fixture.repo.root.join(".git/config")).unwrap(),
        config
    );
}

#[test]
fn unconfirmed_identity_allows_lightweight_tags_and_existing_stash_application() {
    let fixture = Fixture::new();
    std::fs::write(fixture.repo.root.join("file"), "stashed\n").unwrap();
    fixture.git(&["stash", "push", "-qm", "existing stash"]);
    let state = fixture.state();
    let context = state.context(&fixture.repo).unwrap();
    assert!(context.identity_issue.is_some());
    let mut request = fixture.request(OperationKind::CreateTag);
    request.new_branch = Some("lightweight-identity-test".into());
    request.target = Some(fixture.target("refs/heads/main"));
    let result = state
        .execute(&fixture.repo, &context.token, &request, &quiet())
        .unwrap();
    assert!(result.success, "{}", result.message);
    let mut request = fixture.request(OperationKind::ApplyStash);
    request.target = Some(Target {
        kind: TargetKind::Stash,
        name: "stash@{0}".into(),
        oid: Some(fixture.git(&["rev-parse", "refs/stash"])),
        snapshot_id: None,
        entry_id: None,
        group: None,
    });
    request.drop_after = false;
    let result = state
        .execute(&fixture.repo, &result.context.token, &request, &quiet())
        .unwrap();
    assert!(result.success, "{}", result.message);
    assert_eq!(
        std::fs::read_to_string(fixture.repo.root.join("file")).unwrap(),
        "stashed\n"
    );
}

#[test]
fn invalid_identity_configuration_reports_issue_and_only_blocks_producing_operations() {
    let fixture = Fixture::new();
    std::fs::write(fixture.directory.join("identities.json"), "{").unwrap();
    let state = fixture.state();
    let context = state.context(&fixture.repo).unwrap();
    assert!(context
        .identity_issue
        .as_ref()
        .unwrap()
        .contains("解析失败"));
    let mut request = fixture.request(OperationKind::CreateTag);
    request.new_branch = Some("lightweight-invalid-config".into());
    request.target = Some(fixture.target("refs/heads/main"));
    let result = state
        .execute(&fixture.repo, &context.token, &request, &quiet())
        .unwrap();
    assert!(result.success, "{}", result.message);
    request.new_branch = Some("annotated-invalid-config".into());
    request.annotated = true;
    request.message = Some("annotated".into());
    let result = state
        .execute(&fixture.repo, &result.context.token, &request, &quiet())
        .unwrap();
    assert!(!result.success);
    assert!(result.message.contains("解析失败"));
    assert_eq!(
        fixture.git(&["tag", "--list", "annotated-invalid-config"]),
        ""
    );
}

#[test]
fn confirmed_identity_is_used_for_stash_objects_and_annotated_tag() {
    let fixture = Fixture::new();
    fixture.use_identity("Chosen Committer", "chosen@example.invalid");
    let state = fixture.state();
    std::fs::write(fixture.repo.root.join("file"), "unstaged\n").unwrap();
    let context = state.context(&fixture.repo).unwrap();
    let result = state
        .execute(
            &fixture.repo,
            &context.token,
            &fixture.request(OperationKind::CreateStash),
            &quiet(),
        )
        .unwrap();
    assert!(result.success, "{}", result.message);
    for object in ["refs/stash", "refs/stash^1", "refs/stash^2"] {
        assert_eq!(
            fixture.git(&["show", "-s", "--format=%an <%ae>|%cn <%ce>", object]),
            "Chosen Committer <chosen@example.invalid>|Chosen Committer <chosen@example.invalid>"
        );
    }
    let context = state.context(&fixture.repo).unwrap();
    let mut request = fixture.request(OperationKind::CreateTag);
    request.new_branch = Some("identity-tag".into());
    request.annotated = true;
    request.message = Some("identity tag".into());
    request.target = Some(fixture.target("refs/heads/main"));
    let result = state
        .execute(&fixture.repo, &context.token, &request, &quiet())
        .unwrap();
    assert!(result.success, "{}", result.message);
    assert_eq!(
        fixture.git(&[
            "for-each-ref",
            "--format=%(taggername) <%(taggeremail:trim)>",
            "refs/tags/identity-tag"
        ]),
        "Chosen Committer <chosen@example.invalid>"
    );
}

#[test]
fn confirmed_rebase_keeps_original_author_and_uses_selected_committer() {
    let fixture = Fixture::new();
    fixture.git(&["checkout", "-qb", "feature"]);
    fixture.commit("feature", "feature\n");
    fixture.git(&["checkout", "-q", "main"]);
    fixture.commit("main", "main\n");
    fixture.git(&["checkout", "-q", "feature"]);
    fixture.use_identity("Chosen Committer", "chosen@example.invalid");
    let state = fixture.state();
    let context = state.context(&fixture.repo).unwrap();
    let mut request = fixture.request(OperationKind::Rebase);
    request.target = Some(fixture.target("refs/heads/main"));
    let result = state
        .execute(&fixture.repo, &context.token, &request, &quiet())
        .unwrap();
    assert!(result.success, "{}", result.message);
    assert_eq!(
        fixture.git(&["show", "-s", "--format=%an <%ae>|%cn <%ce>", "HEAD"]),
        "Original Author <original@example.invalid>|Chosen Committer <chosen@example.invalid>"
    );
}

#[test]
fn staged_discard_validates_actual_file_group_when_client_group_is_absent() {
    let fixture = Fixture::new();
    std::fs::write(fixture.repo.root.join("file"), "staged\n").unwrap();
    fixture.git(&["add", "file"]);
    let state = fixture.state();
    let files = crate::file_status::FileStatusState::default();
    let snapshot = serde_json::to_value(files.load(&fixture.repo).unwrap()).unwrap();
    let entry = snapshot["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["group"] == "staged")
        .unwrap();
    let context = state.context(&fixture.repo).unwrap();
    let mut request = fixture.request(OperationKind::Discard);
    request.target = Some(Target {
        kind: TargetKind::File,
        name: entry["path"].as_str().unwrap().into(),
        oid: None,
        snapshot_id: Some(snapshot["snapshotId"].as_str().unwrap().into()),
        entry_id: Some(entry["id"].as_str().unwrap().into()),
        group: None,
    });
    let before = fixture.git(&["diff", "--cached"]);
    let result = state
        .execute_with_files(&fixture.repo, &context.token, &request, &quiet(), &files)
        .unwrap();
    assert!(!result.success);
    assert!(result.message.contains("身份"));
    assert_eq!(fixture.git(&["diff", "--cached"]), before);
    assert_eq!(
        std::fs::read_to_string(fixture.repo.root.join("file")).unwrap(),
        "staged\n"
    );
}
