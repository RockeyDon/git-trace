use super::*;
use crate::operations::runner::quiet;
use crate::operations::worktree::tests::Fixture;
use std::fs;

fn request(value: serde_json::Value) -> OperationRequest {
    serde_json::from_value(value).unwrap()
}
fn create_request() -> OperationRequest {
    request(serde_json::json!({"kind":"createStash"}))
}
fn stash_request(repo: &Fixture, kind: &str) -> OperationRequest {
    request(
        serde_json::json!({"kind":kind,"target":{"kind":"stash","name":"stash@{0}","oid":resolve(&repo.0,"stash@{0}").unwrap()}}),
    )
}
fn execute_request(repo: &Fixture, request: &OperationRequest) -> Result<String, String> {
    execute(&repo.0, request, &repo.context(), &quiet())
}

#[test]
fn saves_only_unstaged_same_file_and_untracked_preserving_index_bytes() {
    let repo = Fixture::new();
    repo.seed();
    let base = String::from_utf8(repo.git(&["show", "HEAD:file"])).unwrap();
    let staged = base.replace("line 1\n", "staged\n");
    let worktree = staged.replace("staged\n", "unstaged same line\n");
    repo.write("file", &staged);
    repo.git(&["add", "file"]);
    repo.write("file", &worktree);
    repo.write("untracked", b"new\0binary");
    let index = fs::read(repo.0.root.join(".git/index")).unwrap();
    execute_request(&repo, &create_request()).unwrap();
    assert_eq!(fs::read(repo.0.root.join(".git/index")).unwrap(), index);
    assert_eq!(
        fs::read(repo.0.root.join("file")).unwrap(),
        staged.as_bytes()
    );
    assert!(!repo.0.root.join("untracked").exists());
    assert_eq!(repo.git(&["show", "stash@{0}^1:file"]), staged.as_bytes());
    assert_eq!(repo.git(&["show", "stash@{0}^2:file"]), staged.as_bytes());
    assert_eq!(repo.git(&["show", "stash@{0}:file"]), worktree.as_bytes());
    assert_eq!(repo.git(&["diff", "stash@{0}^1", "stash@{0}^2"]), b"");
    let mut apply = stash_request(&repo, "applyStash");
    apply.reinstate_index = true;
    execute_request(&repo, &apply).unwrap();
    assert_eq!(repo.git(&["show", ":file"]), staged.as_bytes());
    assert_eq!(
        fs::read(repo.0.root.join("file")).unwrap(),
        worktree.as_bytes()
    );
    assert_eq!(
        fs::read(repo.0.root.join("untracked")).unwrap(),
        b"new\0binary"
    );
    assert!(resolve(&repo.0, "refs/stash").is_err());
}

#[test]
fn stash_excludes_staged_only_files_and_can_keep_untracked() {
    let repo = Fixture::new();
    repo.seed();
    repo.write("staged", "staged only");
    repo.git(&["add", "staged"]);
    repo.write("file", "worktree\n");
    repo.write("untracked", "keep");
    let mut create = create_request();
    create.include_untracked = false;
    execute_request(&repo, &create).unwrap();
    assert!(repo.0.root.join("untracked").exists());
    assert_eq!(
        repo.git(&["diff", "--name-only", "stash@{0}^1", "stash@{0}"]),
        b"file\n"
    );
    assert_eq!(repo.git(&["show", ":staged"]), b"staged only");
    let mut apply = stash_request(&repo, "applyStash");
    apply.drop_after = false;
    execute_request(&repo, &apply).unwrap();
    assert!(resolve(&repo.0, "refs/stash").is_ok());
}

#[test]
fn stash_conflict_keeps_entry_and_rejects_stale_selectors() {
    let repo = Fixture::new();
    repo.seed();
    repo.write("file", "stash contents\n");
    execute_request(&repo, &create_request()).unwrap();
    let stale_apply = stash_request(&repo, "applyStash");
    let stale_delete = stash_request(&repo, "deleteStash");
    repo.write("file", "another stash\n");
    execute_request(&repo, &create_request()).unwrap();
    assert!(execute_request(&repo, &stale_apply).is_err());
    assert!(execute_request(&repo, &stale_delete).is_err());
    let current = resolve(&repo.0, "refs/stash").unwrap();
    repo.write("file", "conflicting committed contents\n");
    repo.git(&["add", "file"]);
    repo.git(&["commit", "-qm", "conflict"]);
    let error = execute_request(&repo, &stash_request(&repo, "applyStash")).unwrap_err();
    assert!(error.contains("retained"));
    assert_eq!(resolve(&repo.0, "refs/stash").unwrap(), current);
    assert!(!repo.git(&["ls-files", "--unmerged"]).is_empty());
}

#[test]
fn stash_untracked_only_deletion_and_rename_roundtrip() {
    let repo = Fixture::new();
    repo.seed();
    repo.write("untracked", "leaf\n");
    execute_request(&repo, &create_request()).unwrap();
    execute_request(&repo, &stash_request(&repo, "applyStash")).unwrap();
    assert_eq!(fs::read(repo.0.root.join("untracked")).unwrap(), b"leaf\n");
    fs::remove_file(repo.0.root.join("untracked")).unwrap();
    fs::rename(repo.0.root.join("file"), repo.0.root.join("renamed")).unwrap();
    execute_request(&repo, &create_request()).unwrap();
    assert!(repo.0.root.join("file").exists());
    assert!(!repo.0.root.join("renamed").exists());
    execute_request(&repo, &stash_request(&repo, "applyStash")).unwrap();
    assert!(!repo.0.root.join("file").exists());
    assert!(repo.0.root.join("renamed").exists());
}

#[test]
fn delete_stash_requires_current_full_oid_and_numeric_selector() {
    let repo = Fixture::new();
    repo.seed();
    repo.write("file", "change\n");
    execute_request(&repo, &create_request()).unwrap();
    let mut delete = stash_request(&repo, "deleteStash");
    delete.target.as_mut().unwrap().oid = None;
    assert!(execute_request(&repo, &delete).is_err());
    delete = stash_request(&repo, "deleteStash");
    delete.target.as_mut().unwrap().name = "stash@{0}^1".into();
    assert!(execute_request(&repo, &delete).is_err());
    execute_request(&repo, &stash_request(&repo, "deleteStash")).unwrap();
    assert!(resolve(&repo.0, "refs/stash").is_err());
}
