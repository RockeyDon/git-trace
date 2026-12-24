use super::*;
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_REPOSITORY: AtomicU64 = AtomicU64::new(0);

struct Fixture {
    root: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "gittrace-discovery-{}-{}",
            std::process::id(),
            NEXT_REPOSITORY.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        Self { root }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn git(path: &Path, args: &[&str]) -> Output {
    Command::new(GIT)
        .current_dir(path)
        .args(args)
        .output()
        .unwrap()
}

#[test]
fn initializes_empty_directory_and_normalizes_root() {
    let fixture = Fixture::new();
    let nested = fixture.root.join("project");
    fs::create_dir(&nested).unwrap();
    let repository = Repository::discover_or_init(&nested).unwrap();
    assert_eq!(repository.root, nested.canonicalize().unwrap());
    assert!(nested.join(".git").is_dir());
    let branch = git(&nested, &["symbolic-ref", "--short", "HEAD"]);
    assert!(branch.status.success());
    assert_eq!(branch.stdout.trim_ascii(), b"main");
    assert_eq!(Repository::discover(&nested).unwrap().root, repository.root);
}

#[test]
fn discovers_repository_from_nested_directory() {
    let fixture = Fixture::new();
    assert!(git(&fixture.root, &["init", "--quiet", "repo"])
        .status
        .success());
    let nested = fixture.root.join("repo/src/deep");
    fs::create_dir_all(&nested).unwrap();
    let repository = Repository::discover(&nested).unwrap();
    assert_eq!(
        repository.root,
        fixture.root.join("repo").canonicalize().unwrap()
    );
}

#[test]
fn rejects_bare_repository_and_missing_path_without_initializing() {
    let fixture = Fixture::new();
    let bare = fixture.root.join("bare.git");
    assert!(git(
        &fixture.root,
        &["init", "--bare", "--quiet", bare.to_str().unwrap()]
    )
    .status
    .success());
    assert!(Repository::discover(&bare)
        .unwrap_err()
        .contains("Bare Git repositories"));
    assert!(Repository::discover_or_init(&bare)
        .unwrap_err()
        .contains("Bare Git repositories"));
    let missing = fixture.root.join("missing");
    assert!(Repository::discover(&missing).is_err());
    assert!(Repository::discover_or_init(&missing).is_err());
    assert!(!missing.exists());
}

#[test]
fn rejects_git_metadata_subdirectories() {
    let fixture = Fixture::new();
    assert!(git(&fixture.root, &["init", "--quiet", "repo"])
        .status
        .success());
    let objects = fixture.root.join("repo/.git/objects");
    assert!(Repository::discover(&objects)
        .unwrap_err()
        .contains("metadata directories"));
    assert!(Repository::discover_or_init(&objects)
        .unwrap_err()
        .contains("metadata directories"));
}

#[test]
fn rejects_corrupt_git_metadata_without_initializing_over_it() {
    let fixture = Fixture::new();
    let project = fixture.root.join("project");
    fs::create_dir(&project).unwrap();
    fs::write(project.join(".git"), "gitdir: /path/that/does/not/exist\n").unwrap();
    assert!(Repository::discover(&project)
        .unwrap_err()
        .contains("metadata is invalid"));
    assert!(Repository::discover_or_init(&project)
        .unwrap_err()
        .contains("metadata is invalid"));
    assert!(project.join(".git").is_file());
}

#[test]
fn rejects_corrupt_ancestor_metadata_without_initializing_nested_project() {
    let fixture = Fixture::new();
    let parent = fixture.root.join("parent");
    let nested = parent.join("nested");
    fs::create_dir_all(&nested).unwrap();
    fs::write(parent.join(".git"), "gitdir: /path/that/does/not/exist\n").unwrap();
    assert!(Repository::discover_or_init(&nested)
        .unwrap_err()
        .contains("metadata is invalid"));
    assert!(!nested.join(".git").exists());
}

#[test]
fn discovers_worktree_git_file() {
    let fixture = Fixture::new();
    let main = fixture.root.join("main");
    assert!(git(&fixture.root, &["init", "--quiet", "main"])
        .status
        .success());
    fs::write(main.join("file"), "content").unwrap();
    assert!(git(&main, &["add", "file"]).status.success());
    let mut commit = Command::new(GIT);
    commit.current_dir(&main).args([
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-qm",
        "initial",
    ]);
    assert!(commit.output().unwrap().status.success());
    let worktree = fixture.root.join("worktree");
    assert!(git(
        &main,
        &[
            "worktree",
            "add",
            "--detach",
            "--quiet",
            worktree.to_str().unwrap()
        ]
    )
    .status
    .success());
    assert!(worktree.join(".git").is_file());
    assert_eq!(
        Repository::discover(&worktree).unwrap().root,
        worktree.canonicalize().unwrap()
    );
}
