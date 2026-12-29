use super::*;

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("gittrace-library-test-{}", Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn state(&self) -> LibraryState {
        LibraryState::new(self.0.join("data/projects.json"))
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn persists_nested_entries_rename_and_move() {
    let fixture = Fixture::new();
    let state = fixture.state();
    assert!(state.load().unwrap().entries.is_empty());
    let library = state.create_folder(None, "工作".into()).unwrap();
    let parent = library.entries[0].id.clone();
    let library = state
        .create_folder(Some(parent.clone()), "前端".into())
        .unwrap();
    let child = library.entries[1].id.clone();
    state.rename(&child, "客户端".into()).unwrap();
    state.move_entry(&child, None, None).unwrap();
    let reopened = fixture.state().load().unwrap();
    assert_eq!(reopened.entries[1].name, "客户端");
    assert_eq!(reopened.entries[1].parent_id, None);
    assert_eq!(reopened.entries[0].id, parent);
}

#[test]
fn rejects_invalid_names_and_case_insensitive_collisions() {
    for name in [
        "", ".", "..", "abc/def", "abc\\def", "CON", "NUL.txt", "COM1", "LPT9.log", "a.", "a ",
        "\n", "a:b",
    ] {
        assert!(validate_name(name).is_err(), "accepted {name:?}");
    }
    for name in ["研发项目", "知识库-admin", "COM10", "a b", ".config"] {
        validate_name(name).unwrap();
    }
    let fixture = Fixture::new();
    let state = fixture.state();
    state.create_folder(None, "Team".into()).unwrap();
    assert!(state.create_folder(None, "team".into()).is_err());
    assert_eq!(state.load().unwrap().entries.len(), 1);
}

#[test]
fn rejects_cycles_missing_parents_and_move_collisions() {
    let fixture = Fixture::new();
    let state = fixture.state();
    let first = state.create_folder(None, "one".into()).unwrap().entries[0]
        .id
        .clone();
    let child = state
        .create_folder(Some(first.clone()), "two".into())
        .unwrap()
        .entries[1]
        .id
        .clone();
    assert!(state.move_entry(&first, Some(child.clone()), None).is_err());
    assert!(state.move_entry(&first, Some(first.clone()), None).is_err());
    assert!(state
        .move_entry(&child, Some("missing".into()), None)
        .is_err());
    state.create_folder(None, "two".into()).unwrap();
    assert!(state.move_entry(&child, None, None).is_err());
    assert_eq!(state.load().unwrap().entries[1].parent_id, Some(first));
}

#[test]
fn initializes_repository_deduplicates_and_deletes_only_records() {
    let fixture = Fixture::new();
    let repository = fixture.0.join("repo");
    fs::create_dir(&repository).unwrap();
    fs::write(repository.join("keep.txt"), "keep me").unwrap();
    let state = fixture.state();
    let parent = state.create_folder(None, "团队".into()).unwrap().entries[0]
        .id
        .clone();
    let library = state
        .add_project(Some(parent.clone()), Some("项目".into()), &repository)
        .unwrap();
    let project = library.entries[1].id.clone();
    assert!(repository.join(".git").exists());
    let nested = repository.join("nested");
    fs::create_dir(&nested).unwrap();
    assert!(state
        .add_project(None, Some("duplicate".into()), &nested)
        .unwrap_err()
        .contains("项目 / 团队 / 项目"));
    assert_eq!(state.get_project(&project).unwrap().name, "项目");
    assert!(state.get_project(&parent).is_err());
    assert!(state.delete(&parent).unwrap().entries.is_empty());
    assert!(repository.join(".git").exists());
    assert_eq!(
        fs::read_to_string(repository.join("keep.txt")).unwrap(),
        "keep me"
    );
}

#[test]
fn saving_failure_does_not_publish_candidate() {
    let fixture = Fixture::new();
    let state = fixture.state();
    state.create_folder(None, "saved".into()).unwrap();
    // Replace the destination with a directory to force the atomic rename to fail.
    fs::remove_file(&state.path).unwrap();
    fs::create_dir(&state.path).unwrap();
    assert!(state.create_folder(None, "unsaved".into()).is_err());
    assert_eq!(state.load().unwrap().entries.len(), 1);
}

#[test]
fn corrupt_or_unsupported_library_is_preserved_and_can_be_retried() {
    let fixture = Fixture::new();
    fs::create_dir(fixture.0.join("data")).unwrap();
    let state = fixture.state();
    fs::write(&state.path, "invalid json").unwrap();
    assert!(state.load().unwrap_err().contains("projects.json"));
    assert_eq!(fs::read_to_string(&state.path).unwrap(), "invalid json");
    fs::write(&state.path, r#"{"version":4,"entries":[]}"#).unwrap();
    assert!(state.load().unwrap_err().contains("版本"));
    fs::write(&state.path, r#"{"version":1,"entries":[]}"#).unwrap();
    assert!(state.load().unwrap().entries.is_empty());
}

#[test]
fn persists_sparse_positions_and_preserves_them_on_rename_delete_and_reload() {
    let fixture = Fixture::new();
    let state = fixture.state();
    let id = state.create_folder(None, "first".into()).unwrap().entries[0]
        .id
        .clone();
    let other = state.create_folder(None, "second".into()).unwrap().entries[1]
        .id
        .clone();
    let target = Position { column: 12, row: 9 };
    state.move_entry(&id, None, Some(target)).unwrap();
    state.rename(&id, "renamed".into()).unwrap();
    state.delete(&other).unwrap();
    let reloaded = fixture.state().load().unwrap();
    assert_eq!(reloaded.entries[0].position, target);
    let next = state.create_folder(None, "new".into()).unwrap();
    assert_eq!(next.entries[1].position, Position { column: 0, row: 0 });
}

#[test]
fn rejects_occupied_grid_without_publishing_or_saving_move() {
    let fixture = Fixture::new();
    let state = fixture.state();
    let first = state.create_folder(None, "first".into()).unwrap().entries[0]
        .id
        .clone();
    let library = state.create_folder(None, "second".into()).unwrap();
    let second = library.entries[1].id.clone();
    let before = fs::read(&state.path).unwrap();
    assert!(state
        .move_entry(&second, None, Some(library.entries[0].position))
        .unwrap_err()
        .contains("占用"));
    assert_eq!(fs::read(&state.path).unwrap(), before);
    let moved = state.move_entry(&second, Some(first), None).unwrap();
    assert_eq!(moved.entries[1].position, Position { column: 0, row: 0 });
}

#[test]
fn migrates_legacy_library_and_rejects_missing_or_duplicate_positions_in_current_version() {
    let fixture = Fixture::new();
    let state = fixture.state();
    fs::create_dir_all(state.path.parent().unwrap()).unwrap();
    let legacy = serde_json::json!({"version":1,"entries":[
        {"id":"a","kind":"folder","name":"A","parentId":null},
        {"id":"b","kind":"folder","name":"B","parentId":null},
        {"id":"c","kind":"folder","name":"C","parentId":"a"}
    ]});
    fs::write(&state.path, legacy.to_string()).unwrap();
    let migrated = state.load().unwrap();
    assert_eq!(migrated.version, 3);
    assert_eq!(migrated.entries[0].position, Position { column: 0, row: 0 });
    assert_eq!(migrated.entries[1].position, Position { column: 1, row: 0 });
    assert_eq!(migrated.entries[2].position, Position { column: 0, row: 0 });
    assert_eq!(
        serde_json::from_slice::<Library>(&fs::read(&state.path).unwrap())
            .unwrap()
            .version,
        3
    );
    let mut invalid = serde_json::to_value(&migrated).unwrap();
    invalid["entries"][0]
        .as_object_mut()
        .unwrap()
        .remove("position");
    assert!(decode_library(&serde_json::to_vec(&invalid).unwrap()).is_err());
    let mut collision = migrated.clone();
    collision.entries[1].position = collision.entries[0].position;
    assert!(validate(&collision).is_err());
}

#[test]
fn migrates_version_two_preserving_entries() {
    let fixture = Fixture::new();
    let state = fixture.state();
    let mut previous = state.create_folder(None, "keep".into()).unwrap();
    previous.version = 2;
    fs::write(&state.path, serde_json::to_vec(&previous).unwrap()).unwrap();
    let migrated = fixture.state().load().unwrap();
    assert_eq!(migrated.version, 3);
    assert_eq!(migrated.entries[0].name, "keep");
    assert!(migrated.last_session.is_none());
}

#[test]
fn consumes_restoration_before_any_later_library_write() {
    let fixture = Fixture::new();
    let state = fixture.state();
    state.create_folder(None, "keep".into()).unwrap();
    let path = fixture.0.join("project").to_string_lossy().into_owned();
    state
        .save_session(LastSession {
            projects: vec![SavedProject {
                name: "project".into(),
                path: path.clone(),
                library_id: Some("project-id".into()),
            }],
            active: path.clone(),
        })
        .unwrap();
    let consumed = state.consume_session().unwrap().unwrap();
    assert_eq!(consumed.projects[0].path, path);
    assert_eq!(
        consumed.projects[0].library_id.as_deref(),
        Some("project-id")
    );
    assert_eq!(consumed.active, path);
    assert!(state.consume_session().unwrap().is_none());
    assert!(fixture.state().consume_session().unwrap().is_none());
    state.create_folder(None, "later".into()).unwrap();
    let restarted = fixture.state().load().unwrap();
    assert!(restarted.last_session.is_none());
    assert_eq!(restarted.entries.len(), 2);
}

#[test]
fn failed_session_consume_preserves_cache_until_durable_clear_succeeds() {
    let fixture = Fixture::new();
    let state = fixture.state();
    state
        .save_session(LastSession {
            projects: Vec::new(),
            active: "library".into(),
        })
        .unwrap();
    fs::remove_file(&state.path).unwrap();
    fs::create_dir(&state.path).unwrap();
    assert!(state.consume_session().is_err());
    assert!(state.load().unwrap().last_session.is_some());
    fs::remove_dir(&state.path).unwrap();
    assert!(state.consume_session().unwrap().is_some());
    assert!(state.consume_session().unwrap().is_none());
}

#[test]
fn invalid_destination_prevents_repository_initialization() {
    let fixture = Fixture::new();
    let directory = fixture.0.join("untouched");
    fs::create_dir(&directory).unwrap();
    assert!(fixture
        .state()
        .add_project(Some("missing".into()), None, &directory)
        .is_err());
    assert!(!directory.join(".git").exists());
}

#[test]
fn adding_linked_worktree_imports_siblings_and_preserves_existing_entries() {
    let fixture = Fixture::new();
    let run = |args: &[&str]| {
        let output = std::process::Command::new("/usr/bin/git")
            .current_dir(&fixture.0)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    run(&["init", "--quiet", "--initial-branch=main", "main"]);
    run(&[
        "-C",
        "main",
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "initial",
    ]);
    run(&[
        "-C",
        "main",
        "worktree",
        "add",
        "--quiet",
        "-b",
        "fix",
        "../linked",
    ]);
    let state = fixture.state();
    let library = state
        .add_project(None, Some("临时修复".into()), &fixture.0.join("linked"))
        .unwrap();
    assert_eq!(library.entries.len(), 2);
    let linked = library
        .entries
        .iter()
        .find(|entry| entry.name == "临时修复")
        .unwrap();
    let linked_id = linked.id.clone();
    let original_main = library
        .entries
        .iter()
        .find(|entry| entry.name == "main")
        .unwrap()
        .id
        .clone();
    let folder = state
        .create_folder(None, "归档".into())
        .unwrap()
        .entries
        .last()
        .unwrap()
        .id
        .clone();
    let position = Position { column: 5, row: 7 };
    state
        .move_entry(&original_main, Some(folder.clone()), Some(position))
        .unwrap();
    state.rename(&original_main, "保留名称".into()).unwrap();
    run(&[
        "-C", "main", "worktree", "add", "--quiet", "-b", "feature", "../extra",
    ]);
    assert!(state
        .add_project(None, None, &fixture.0.join("linked"))
        .unwrap_err()
        .contains(&linked_id));
    let library = state.load().unwrap();
    assert_eq!(library.entries.len(), 4);
    let main = library
        .entries
        .iter()
        .find(|entry| entry.id == original_main)
        .unwrap();
    assert_eq!(main.name, "保留名称");
    assert_eq!(main.position, position);
    assert_eq!(main.parent_id, Some(folder));
    assert!(library
        .entries
        .iter()
        .any(|entry| entry.name == "extra" && entry.parent_id.is_none()));
    assert_eq!(fixture.state().load().unwrap().entries.len(), 4);
}

#[test]
fn registration_resolves_long_case_insensitive_names_and_preserves_existing_id() {
    let fixture = Fixture::new();
    let state = fixture.state();
    let name = "a".repeat(255);
    state.create_folder(None, name.to_uppercase()).unwrap();
    let (library, id) = state
        .register_worktrees(None, "/example/main", name, vec!["/example/linked".into()])
        .unwrap();
    assert_eq!(library.entries.len(), 3);
    assert!(library.entries[1].name.ends_with(" (2)"));
    assert!(library.entries[1].name.encode_utf16().count() <= 255);
    let (same, same_id) = state
        .register_worktrees(None, "/example/main", "different".into(), Vec::new())
        .unwrap();
    assert_eq!(id, same_id);
    assert_eq!(same.entries[1].name, library.entries[1].name);
}

#[test]
fn directory_inspection_is_read_only_and_resolves_existing_repository_identity() {
    let fixture = Fixture::new();
    let directory = fixture.0.join("plain");
    fs::create_dir(&directory).unwrap();
    let state = fixture.state();
    let inspection = inspect_project(&state, &directory).unwrap();
    assert!(!inspection.is_repository);
    assert_eq!(inspection.name, "plain");
    assert!(inspection.existing_id.is_none());
    assert!(!directory.join(".git").exists());
    assert!(state.load().unwrap().entries.is_empty());
    let library = state.add_project(None, None, &directory).unwrap();
    let child = directory.join("nested");
    fs::create_dir(&child).unwrap();
    let inspection = inspect_project(&state, &child).unwrap();
    assert!(inspection.is_repository);
    assert_eq!(
        inspection.path,
        directory.canonicalize().unwrap().to_str().unwrap()
    );
    assert_eq!(
        inspection.existing_id.as_deref(),
        Some(library.entries[0].id.as_str())
    );
    let before = fs::read(&state.path).unwrap();
    assert!(inspect_project(&state, &directory.join(".git")).is_err());
    assert!(inspect_project(&state, &fixture.0.join("missing")).is_err());
    assert_eq!(fs::read(&state.path).unwrap(), before);
}
