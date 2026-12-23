use super::*;
use crate::operations::runner::quiet;
use crate::operations::types::OperationRequest;
use std::fs;

pub(crate) struct Fixture(pub Repository);
impl Fixture {
    pub fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "gittrace-discard-{}-{}",
            std::process::id(),
            TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let fixture = Self(Repository { root });
        fixture.git(&["init", "-q", "--initial-branch=main"]);
        fixture.git(&["config", "user.name", "GitTrace Test"]);
        fixture.git(&["config", "user.email", "test@example.invalid"]);
        fixture
    }
    pub fn git(&self, args: &[&str]) -> Vec<u8> {
        git(&self.0, args, &quiet()).unwrap()
    }
    pub fn write(&self, path: &str, text: impl AsRef<[u8]>) {
        fs::write(self.0.root.join(path), text).unwrap();
    }
    pub fn seed(&self) {
        self.write(
            "file",
            (0..20)
                .map(|number| format!("line {number}\n"))
                .collect::<String>(),
        );
        self.git(&["add", "."]);
        self.git(&["commit", "-qm", "seed"]);
    }
    pub fn context(&self) -> Context {
        crate::operations::context::capture(&self.0)
            .unwrap()
            .context
    }
    pub fn discard(
        &self,
        path: &str,
        old: Option<&str>,
        group: &str,
        status: u8,
    ) -> Result<String, String> {
        let request: OperationRequest = serde_json::from_value(serde_json::json!({
            "kind": "discard", "target": {"kind":"file", "name":path,"group":group,"snapshotId":"1","entryId":"0"}
        }))
        .unwrap();
        execute_resolved(
            &self.0,
            &request,
            &self.context(),
            &quiet(),
            (
                path.as_bytes().to_vec(),
                old.map(|path| path.as_bytes().to_vec()),
                group.into(),
                status,
            ),
        )
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0.root);
    }
}

#[test]
fn staged_discard_preserves_disjoint_unstaged_changes_and_rejects_overlap() {
    let repo = Fixture::new();
    repo.seed();
    let base = String::from_utf8(repo.git(&["show", "HEAD:file"])).unwrap();
    let staged = base.replace("line 1\n", "staged one\n");
    repo.write("file", &staged);
    repo.git(&["add", "file"]);
    repo.write("file", staged.replace("line 18\n", "unstaged eighteen\n"));
    repo.discard("file", None, "staged", b'M').unwrap();
    assert_eq!(repo.git(&["show", ":file"]), base.as_bytes());
    assert_eq!(
        fs::read(repo.0.root.join("file")).unwrap(),
        base.replace("line 18\n", "unstaged eighteen\n").as_bytes()
    );
    repo.write("file", &staged);
    repo.git(&["add", "file"]);
    repo.write("file", staged.replace("staged one", "overlapping"));
    let index = repo.git(&["show", ":file"]);
    let worktree = fs::read(repo.0.root.join("file")).unwrap();
    assert!(repo.discard("file", None, "staged", b'M').is_err());
    assert_eq!(repo.git(&["show", ":file"]), index);
    assert_eq!(fs::read(repo.0.root.join("file")).unwrap(), worktree);
}

#[test]
fn unstaged_discard_preserves_index_and_binary() {
    let repo = Fixture::new();
    repo.seed();
    repo.write("file", b"staged\0binary");
    repo.git(&["add", "file"]);
    repo.write("file", b"unstaged\0binary");
    repo.discard("file", None, "unstaged", b'M').unwrap();
    assert_eq!(repo.git(&["show", ":file"]), b"staged\0binary");
    assert_eq!(
        fs::read(repo.0.root.join("file")).unwrap(),
        b"staged\0binary"
    );
    repo.discard("file", None, "staged", b'M').unwrap();
    assert_eq!(repo.git(&["diff", "HEAD", "--", "file"]), b"");
}

#[test]
fn discard_new_deleted_renamed_and_unborn_entries() {
    let repo = Fixture::new();
    repo.write("new", "added\n");
    repo.git(&["add", "new"]);
    repo.discard("new", None, "staged", b'A').unwrap();
    assert!(!repo.0.root.join("new").exists());
    repo.seed();
    fs::remove_file(repo.0.root.join("file")).unwrap();
    repo.discard("file", None, "unstaged", b'D').unwrap();
    assert!(repo.0.root.join("file").exists());
    repo.git(&["rm", "file"]);
    repo.discard("file", None, "staged", b'D').unwrap();
    repo.git(&["mv", "file", "renamed"]);
    repo.discard("renamed", Some("file"), "staged", b'R')
        .unwrap();
    assert!(repo.0.root.join("file").exists());
    assert!(!repo.0.root.join("renamed").exists());
    assert!(repo.git(&["status", "--porcelain"]).is_empty());
}

#[test]
fn untracked_discard_removes_exact_leaf_and_rejects_parent_symlink() {
    let repo = Fixture::new();
    fs::create_dir(repo.0.root.join("directory")).unwrap();
    repo.write("directory/a", "a");
    repo.write("directory/b", "b");
    repo.discard("directory/a", None, "unstaged", b'?').unwrap();
    assert!(repo.0.root.join("directory/b").exists());
    assert!(repo.discard("directory", None, "unstaged", b'?').is_err());
    std::os::unix::fs::symlink("directory", repo.0.root.join("link")).unwrap();
    assert!(check_leaf(&repo.0, b"link/b", false).is_err());
    assert!(check_leaf(&repo.0, b"../outside", false).is_err());
}

#[test]
fn staged_discard_respects_existing_index_lock() {
    let repo = Fixture::new();
    repo.seed();
    repo.write("file", "change\n");
    repo.git(&["add", "file"]);
    repo.write(".git/index.lock", "external lock");
    assert!(repo.discard("file", None, "staged", b'M').is_err());
    assert_eq!(fs::read(repo.0.root.join("file")).unwrap(), b"change\n");
    assert_eq!(
        fs::read(repo.0.root.join(".git/index.lock")).unwrap(),
        b"external lock"
    );
}

#[test]
fn installed_index_guard_preserves_a_subsequent_writers_lock() {
    let repo = Fixture::new();
    repo.seed();
    let index = index_path(&repo.0, &quiet()).unwrap();
    let mut lock = IndexLock::new(&index).unwrap();
    lock.file
        .as_mut()
        .unwrap()
        .write_all(&fs::read(&index).unwrap())
        .unwrap();
    lock.install(&index).unwrap();
    repo.write(".git/index.lock", "subsequent writer");
    drop(lock);
    assert_eq!(
        fs::read(repo.0.root.join(".git/index.lock")).unwrap(),
        b"subsequent writer"
    );
}

#[test]
fn failed_post_apply_inspection_still_installs_prepared_index() {
    let repo = Fixture::new();
    repo.seed();
    let base = repo.git(&["show", "HEAD:file"]);
    repo.write("file", "staged change\n");
    repo.git(&["add", "file"]);
    let patch = repo.git(&["diff", "--cached", "--binary", "--full-index"]);
    let index = index_path(&repo.0, &quiet()).unwrap();
    let mut lock = IndexLock::new(&index).unwrap();
    let prepared = TempIndex::new(&repo.0).unwrap();
    fs::copy(&index, &prepared.path).unwrap();
    prepared
        .git(
            &repo.0,
            &["apply", "--reverse", "--cached"],
            Some(&patch),
            &quiet(),
        )
        .unwrap();
    lock.file
        .as_mut()
        .unwrap()
        .write_all(&fs::read(&prepared.path).unwrap())
        .unwrap();
    apply_patch(&repo.0, &patch, true, false, false, &quiet()).unwrap();
    finish_discard(
        &repo.0,
        &mut lock,
        &index,
        &[PathBuf::from("file")],
        &patch,
        Err("injected inspection failure".into()),
        &quiet(),
    )
    .unwrap();
    assert_eq!(repo.git(&["show", ":file"]), base);
    assert_eq!(fs::read(repo.0.root.join("file")).unwrap(), base);
}

#[test]
fn failed_index_install_reports_unverifiable_recovery_and_keeps_original_index() {
    let repo = Fixture::new();
    repo.seed();
    let index = index_path(&repo.0, &quiet()).unwrap();
    let before = fs::read(&index).unwrap();
    let mut lock = IndexLock::new(&index).unwrap();
    let invalid_destination = repo.0.root.join(".git/occupied-directory");
    fs::create_dir(&invalid_destination).unwrap();
    let error = finish_discard(
        &repo.0,
        &mut lock,
        &invalid_destination,
        &[PathBuf::from("file")],
        b"",
        Err("injected inspection failure".into()),
        &quiet(),
    )
    .unwrap_err();
    assert!(error.contains("original index was retained"));
    assert!(error.contains("could not safely complete"));
    assert_eq!(fs::read(&index).unwrap(), before);
}

#[test]
fn staged_discard_rejects_overlap_without_relocating_to_duplicate_context() {
    let repo = Fixture::new();
    let base = "a\nb\nc\nold\nd\ne\nf\nseparator\na\nb\nc\nnew\nd\ne\nf\n";
    repo.write("file", base);
    repo.git(&["add", "file"]);
    repo.git(&["commit", "-qm", "duplicate contexts"]);
    repo.write("file", base.replacen("old\n", "new\n", 1));
    repo.git(&["add", "file"]);
    let current = base.replacen("old\n", "personal\n", 1);
    repo.write("file", &current);
    let index_before = fs::read(repo.0.root.join(".git/index")).unwrap();
    assert!(repo.discard("file", None, "staged", b'M').is_err());
    assert_eq!(
        fs::read(repo.0.root.join("file")).unwrap(),
        current.as_bytes()
    );
    assert_eq!(
        fs::read(repo.0.root.join(".git/index")).unwrap(),
        index_before
    );
}

#[test]
fn staged_delete_restores_absent_index_and_worktree_path() {
    let repo = Fixture::new();
    repo.seed();
    let original = repo.git(&["show", "HEAD:file"]);
    repo.git(&["rm", "file"]);
    assert_eq!(repo.git(&["status", "--porcelain"]), b"D  file\n");
    repo.discard("file", None, "staged", b'D').unwrap();
    assert_eq!(repo.git(&["show", ":file"]), original);
    assert_eq!(fs::read(repo.0.root.join("file")).unwrap(), original);
    assert!(repo.git(&["status", "--porcelain"]).is_empty());
}
