use super::*;
use std::fs;
use std::process::Command;

struct Fixture {
    directory: std::path::PathBuf,
    repo: Repository,
    store: IdentityStore,
}
impl Fixture {
    fn new() -> Self {
        let directory =
            std::env::temp_dir().join(format!("gittrace-identity-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let root = directory.join("repo");
        let output = Command::new("/usr/bin/git")
            .args(["init", "--quiet"])
            .arg(&root)
            .output()
            .unwrap();
        assert!(output.status.success());
        let repo = Repository::discover(&root).unwrap();
        let store = IdentityStore::new(directory.join("identities.json"));
        let fixture = Self {
            directory,
            repo,
            store,
        };
        fixture.git(&["config", "user.name", "Test Person"]);
        fixture.git(&["config", "user.email", "test@example.com"]);
        fixture
    }
    fn git(&self, args: &[&str]) {
        let output = self.repo.git().args(args).output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.directory);
    }
}

#[test]
fn initial_identity_requires_confirmation_then_external_changes_invalidate_it() {
    let fixture = Fixture::new();
    let initial = inspect(&fixture.repo, &fixture.store).unwrap();
    assert_eq!(initial.status, "unconfirmed");
    assert!(validate(&fixture.repo, &fixture.store).is_err());
    let confirmed = select(&fixture.repo, &fixture.store, None, Some(&initial.revision)).unwrap();
    assert_eq!(confirmed.status, "confirmed");
    assert_eq!(confirmed.identities.len(), 1);
    assert_eq!(confirmed.identities[0].repository_count, 1);
    fixture.git(&["config", "user.email", "changed@example.com"]);
    assert_eq!(
        inspect(&fixture.repo, &fixture.store).unwrap().status,
        "unconfirmed"
    );
    assert!(select(
        &fixture.repo,
        &fixture.store,
        None,
        Some(&confirmed.revision)
    )
    .is_err());
}

#[test]
fn selecting_preserves_other_config_and_honors_existing_lock() {
    let fixture = Fixture::new();
    fixture.git(&["config", "custom.setting", "preserved"]);
    let mut library = fixture.store.read().unwrap();
    let id = library
        .add("Another".into(), "another@example.com".into())
        .unwrap();
    fixture.store.write(&mut library).unwrap();
    let common = crate::repository_locks::common_directory(&fixture.repo).unwrap();
    fs::write(common.join("config.lock"), "owned by another process").unwrap();
    assert!(select(&fixture.repo, &fixture.store, Some(&id), None).is_err());
    assert_eq!(
        fs::read_to_string(common.join("config.lock")).unwrap(),
        "owned by another process"
    );
    fs::remove_file(common.join("config.lock")).unwrap();
    assert_eq!(
        select(&fixture.repo, &fixture.store, Some(&id), None)
            .unwrap()
            .status,
        "confirmed"
    );
    let output = fixture
        .repo
        .git()
        .args(["config", "--get", "custom.setting"])
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8(output.stdout).unwrap().trim(),
        "preserved"
    );
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(
        fs::metadata(fixture.directory.join("identities.json"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
}

#[test]
fn author_override_is_reported_as_conflict_and_never_confirmed() {
    let fixture = Fixture::new();
    fixture.git(&["config", "author.email", "override@example.com"]);
    let initial = inspect(&fixture.repo, &fixture.store).unwrap();
    assert_eq!(initial.status, "conflict");
    assert!(initial
        .issue
        .as_ref()
        .unwrap()
        .contains("override@example.com"));
    assert!(select(&fixture.repo, &fixture.store, None, Some(&initial.revision)).is_err());
    assert!(fixture.store.read().unwrap().bindings.is_empty());
}

#[test]
fn strict_library_validation_rejects_corruption_without_overwrite() {
    let fixture = Fixture::new();
    let path = fixture.directory.join("identities.json");
    for text in [
        "{",
        r#"{"version":2,"revision":0,"identities":[],"bindings":{}}"#,
        r#"{"version":1,"revision":0,"identities":[],"bindings":{},"unknown":true}"#,
    ] {
        fs::write(&path, text).unwrap();
        assert!(inspect(&fixture.repo, &fixture.store).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), text);
    }
}

#[test]
fn reads_global_identity_and_includes_using_command_scoped_environment() {
    let fixture = Fixture::new();
    fixture.git(&["config", "--unset-all", "user.name"]);
    fixture.git(&["config", "--unset-all", "user.email"]);
    let global = fixture.directory.join("global-config");
    fs::write(&global, "[include]\npath = included-config\n").unwrap();
    fs::write(
        fixture.directory.join("included-config"),
        "[user]\nname = Global Person\nemail = global@example.com\n",
    )
    .unwrap();
    git::with_global(global, || {
        let current = inspect(&fixture.repo, &fixture.store).unwrap();
        assert_eq!(current.effective.name, "Global Person");
        assert_eq!(current.effective.email, "global@example.com");
        assert_eq!(current.status, "unconfirmed");
        assert_eq!(
            confirm(&fixture.repo, &fixture.store, Some(&current.revision))
                .unwrap()
                .status,
            "confirmed"
        );
    });
}

#[test]
fn linked_worktrees_share_persistent_binding_and_detect_worktree_overrides() {
    let fixture = Fixture::new();
    fixture.git(&["commit", "--quiet", "--allow-empty", "-m", "Initial"]);
    let linked_path = fixture.directory.join("linked");
    fixture.git(&[
        "worktree",
        "add",
        "--quiet",
        "-b",
        "linked",
        linked_path.to_str().unwrap(),
    ]);
    let linked = Repository::discover(&linked_path).unwrap();
    let original = confirm(&fixture.repo, &fixture.store, None).unwrap();
    let restarted = IdentityStore::new(fixture.directory.join("identities.json"));
    let current = inspect(&linked, &restarted).unwrap();
    assert_eq!(current.status, "confirmed");
    assert_eq!(current.selected_id, original.selected_id);
    assert_eq!(current.identities[0].repository_count, 1);
    fixture.git(&["config", "extensions.worktreeConfig", "true"]);
    let output = linked
        .git()
        .args(["config", "--worktree", "user.email", "worktree@example.com"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let conflict = inspect(&linked, &restarted).unwrap();
    assert_eq!(conflict.status, "conflict");
    assert!(conflict.issue.unwrap().contains("worktree@example.com"));
    assert!(select_identity(
        &linked,
        &restarted,
        original.selected_id.as_deref().unwrap(),
        None
    )
    .is_err());
}

#[test]
fn deletion_removes_bindings_without_changing_git_configuration() {
    let fixture = Fixture::new();
    let confirmed = confirm(&fixture.repo, &fixture.store, None).unwrap();
    let common = crate::repository_locks::common_directory(&fixture.repo).unwrap();
    let original = fs::read(common.join("config")).unwrap();
    let mut library = fixture.store.read().unwrap();
    library
        .remove(confirmed.selected_id.as_deref().unwrap())
        .unwrap();
    fixture.store.write(&mut library).unwrap();
    assert_eq!(fs::read(common.join("config")).unwrap(), original);
    let current = inspect(&fixture.repo, &fixture.store).unwrap();
    assert!(current.identities.is_empty());
    assert!(current.selected_id.is_none());
    assert_eq!(current.status, "unconfirmed");
}

#[test]
fn validates_trims_and_deduplicates_pairs() {
    let mut library = store::Library::default();
    let id = library
        .add(" Person ".into(), " person@example.com ".into())
        .unwrap();
    assert_eq!(
        library
            .add("Person".into(), "person@example.com".into())
            .unwrap(),
        id
    );
    assert_eq!(library.identities[0].name, "Person");
    for (name, email) in [
        ("", "a@b"),
        ("A", "invalid"),
        ("A", "@b"),
        ("A", "a@"),
        ("A", "a b@c"),
        ("A\nB", "a@b"),
        ("A<B", "a@b"),
    ] {
        assert!(library.add(name.into(), email.into()).is_err());
    }
}

#[test]
fn failed_second_config_edit_preserves_original_pair_and_permissions() {
    use std::os::unix::fs::PermissionsExt;
    let fixture = Fixture::new();
    let common = crate::repository_locks::common_directory(&fixture.repo).unwrap();
    let path = common.join("config");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
    let original = fs::read(&path).unwrap();
    let invalid = git::Pair {
        name: "New Person".into(),
        email: "invalid\0argument".into(),
    };
    assert!(git::ConfigEdit::prepare(&fixture.repo, &common, &invalid).is_err());
    assert_eq!(fs::read(&path).unwrap(), original);
    assert!(!common.join("config.lock").exists());
    let confirmed = confirm(&fixture.repo, &fixture.store, None).unwrap();
    assert_eq!(confirmed.status, "confirmed");
    assert_eq!(
        fs::metadata(path).unwrap().permissions().mode() & 0o777,
        0o640
    );
}

#[test]
fn binding_save_failure_keeps_actual_git_change_unconfirmed() {
    let fixture = Fixture::new();
    let mut library = fixture.store.read().unwrap();
    let id = library
        .add("Another".into(), "another@example.com".into())
        .unwrap();
    fixture.store.write(&mut library).unwrap();
    let lock = fixture.directory.join("identities.json.lock");
    fs::write(&lock, "another process").unwrap();
    let error = select_identity(&fixture.repo, &fixture.store, &id, None)
        .err()
        .unwrap();
    assert!(error.contains("Git 身份已更新"));
    let current = inspect(&fixture.repo, &fixture.store).unwrap();
    assert_eq!(current.effective.email, "another@example.com");
    assert_eq!(current.status, "unconfirmed");
    assert!(current.selected_id.is_none());
    assert_eq!(fs::read_to_string(lock).unwrap(), "another process");
}

#[test]
fn committer_override_is_explicit_and_select_preflight_preserves_config() {
    let fixture = Fixture::new();
    fixture.git(&["config", "committer.name", "Overridden Committer"]);
    let current = inspect(&fixture.repo, &fixture.store).unwrap();
    assert_eq!(current.status, "conflict");
    assert!(current.issue.unwrap().contains("Overridden Committer"));
    let mut library = fixture.store.read().unwrap();
    let id = library
        .add("Another".into(), "another@example.com".into())
        .unwrap();
    fixture.store.write(&mut library).unwrap();
    let common = crate::repository_locks::common_directory(&fixture.repo).unwrap();
    let original = fs::read(common.join("config")).unwrap();
    assert!(select_identity(&fixture.repo, &fixture.store, &id, None).is_err());
    assert_eq!(fs::read(common.join("config")).unwrap(), original);
}

#[test]
fn stale_library_writer_cannot_overwrite_another_process_update() {
    let fixture = Fixture::new();
    let other = IdentityStore::new(fixture.directory.join("identities.json"));
    let mut first = fixture.store.read().unwrap();
    let mut second = other.read().unwrap();
    first
        .add("First".into(), "first@example.com".into())
        .unwrap();
    second
        .add("Second".into(), "second@example.com".into())
        .unwrap();
    fixture.store.write(&mut first).unwrap();
    assert!(other.write(&mut second).is_err());
    assert_eq!(other.read().unwrap().identities[0].name, "First");
    assert!(!fixture.directory.join("identities.json.lock").exists());
}

#[test]
fn stale_delete_preserves_identity_and_new_repository_binding() {
    let fixture = Fixture::new();
    let confirmed = confirm(&fixture.repo, &fixture.store, None).unwrap();
    let id = confirmed.selected_id.as_deref().unwrap();
    let mut library = fixture.store.read().unwrap();
    let second = fixture.directory.join("another-repository.git");
    library
        .bindings
        .insert(second.to_str().unwrap().into(), id.into());
    fixture.store.write(&mut library).unwrap();
    assert!(delete_identity(&fixture.repo, &fixture.store, id, Some(&confirmed.revision)).is_err());
    let current = inspect(&fixture.repo, &fixture.store).unwrap();
    assert_eq!(current.status, "confirmed");
    assert_eq!(current.identities.len(), 1);
    assert_eq!(current.identities[0].repository_count, 2);
    assert_eq!(fixture.store.read().unwrap().bindings.len(), 2);
    let deleted =
        delete_identity(&fixture.repo, &fixture.store, id, Some(&current.revision)).unwrap();
    assert!(deleted.identities.is_empty());
    assert!(fixture.store.read().unwrap().bindings.is_empty());
    assert_eq!(deleted.effective, current.effective);
}
