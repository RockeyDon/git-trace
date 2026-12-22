use super::*;
use std::fs;
use std::io::Cursor as IoCursor;
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_REPO: AtomicU64 = AtomicU64::new(0);

struct TestRepo(Repository);

impl TestRepo {
    fn new() -> Self {
        let base = std::env::temp_dir();
        let root = loop {
            let suffix = NEXT_REPO.fetch_add(1, Ordering::Relaxed);
            let root = base.join(format!("gittrace-test-{}-{suffix}", std::process::id()));
            match fs::create_dir(&root) {
                Ok(()) => break root,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => panic!("create test repository: {error}"),
            }
        };
        let repo = Self(Repository { root });
        repo.git(&["init", "--quiet", "--initial-branch=main"]);
        repo.git(&["config", "user.name", "GitTrace Tester"]);
        repo.git(&["config", "user.email", "tester@example.test"]);
        repo
    }

    fn git(&self, args: &[&str]) -> String {
        let result = self
            .0
            .git()
            .env("GIT_AUTHOR_DATE", "2025-01-02T03:04:05+05:30")
            .env("GIT_COMMITTER_DATE", "2025-01-02T03:04:05+05:30")
            .args(args)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "git {args:?}: {}",
            display(&result.stderr)
        );
        display(&result.stdout).trim_end().to_string()
    }

    fn write(&self, path: &str, data: impl AsRef<[u8]>) {
        let file = self.0.root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, data).unwrap();
    }

    fn commit(&self, subject: &str) -> String {
        self.git(&["add", "-A"]);
        self.git(&["commit", "-qm", subject]);
        self.git(&["rev-parse", "HEAD"])
    }

    fn index(&self, oid: &str, path: &str) -> usize {
        self.0
            .load_commit(oid)
            .unwrap()
            .files
            .iter()
            .position(|file| file.path == path)
            .unwrap()
    }
}

impl Drop for TestRepo {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0.root);
    }
}

#[test]
fn loads_unborn_history() {
    let repo = TestRepo::new();
    let history = repo.0.load_history(None).unwrap();
    assert_eq!(history.repository, repo.0.root.to_string_lossy());
    assert_eq!(history.head, None);
    assert!(history.commits.is_empty());
    assert!(history.refs.is_empty());
    assert_eq!(history.cursor.offset, 0);
    assert!(history.cursor.tips.is_empty());
    assert!(history.next_cursor.is_none());

    // The empty snapshot remains empty even if commits appear before it is replayed.
    repo.write("first", "first\n");
    repo.commit("first");
    let replay = repo.0.load_history(Some(history.cursor)).unwrap();
    assert!(replay.commits.is_empty());
    assert!(replay.head.is_none());
    assert!(replay.refs.is_empty());
    assert_eq!(replay.cursor.offset, 0);
    assert!(replay.cursor.tips.is_empty());
    assert!(replay.next_cursor.is_none());
}

#[test]
fn history_is_topological_and_includes_only_requested_ref_namespaces_and_detached_head() {
    let repo = TestRepo::new();
    repo.write("base", "base\n");
    let base = repo.commit("base");
    let tree = repo.git(&["rev-parse", "HEAD^{tree}"]);
    let independent = |name| repo.git(&["commit-tree", &tree, "-m", name]);
    let remote = independent("remote only");
    let tag = independent("tag only");
    let extra = independent("extra namespace");
    let detached = repo.git(&["commit-tree", &tree, "-p", &base, "-m", "detached"]);
    repo.git(&["update-ref", "refs/remotes/upstream/main", &remote]);
    repo.git(&["update-ref", "refs/gittrace/unwanted", &extra]);
    repo.git(&["tag", "-am", "release", "v1", &tag]);
    repo.git(&["checkout", "--quiet", "--detach", &detached]);

    let history = repo.0.load_history(None).unwrap();
    assert_eq!(history.head.as_deref(), Some(detached.as_str()));
    let oids: Vec<_> = history
        .commits
        .iter()
        .map(|commit| commit.oid.as_str())
        .collect();
    assert_eq!(oids.len(), 4);
    assert!(oids.contains(&remote.as_str()));
    assert!(oids.contains(&tag.as_str()));
    assert!(!oids.contains(&extra.as_str()));
    assert!(
        oids.iter().position(|&oid| oid == detached).unwrap()
            < oids.iter().position(|&oid| oid == base).unwrap()
    );
    assert!(history
        .refs
        .iter()
        .any(|git_ref| git_ref.kind == RefKind::Branch
            && git_ref.name == "refs/heads/main"
            && git_ref.oid == base));
    assert!(history
        .refs
        .iter()
        .any(|git_ref| git_ref.kind == RefKind::Remote
            && git_ref.name == "refs/remotes/upstream/main"
            && git_ref.oid == remote));
    assert!(history
        .refs
        .iter()
        .any(|git_ref| git_ref.kind == RefKind::Tag
            && git_ref.name == "refs/tags/v1"
            && git_ref.oid == tag));
    assert!(history.next_cursor.is_none());
}

#[test]
fn history_pages_cross_sixty_commits_and_pin_refs_and_head() {
    let repo = TestRepo::new();
    repo.write("base", "base\n");
    let root = repo.commit("root");
    let tree = repo.git(&["rev-parse", "HEAD^{tree}"]);
    let mut expected = vec![root.clone()];
    for index in 1..65 {
        let oid = repo.git(&[
            "commit-tree",
            &tree,
            "-p",
            expected.last().unwrap(),
            "-m",
            &format!("commit {index}"),
        ]);
        expected.push(oid);
    }
    let tip = expected.last().unwrap().clone();
    repo.git(&["update-ref", "refs/heads/main", &tip]);
    // A second disconnected component exercises topo ordering across page boundaries.
    let side = repo.git(&["commit-tree", &tree, "-m", "side"]);
    repo.git(&["update-ref", "refs/remotes/upstream/side", &side]);
    let first = repo.0.load_history(None).unwrap();
    assert_eq!(first.commits.len(), PAGE_SIZE);
    assert_eq!(first.head.as_deref(), Some(tip.as_str()));
    assert!(!first.refs.is_empty());
    assert_eq!(first.cursor.offset, 0);
    let cursor = first.next_cursor.clone().unwrap();
    assert_eq!(cursor.offset, PAGE_SIZE);
    let pinned_tips = cursor.tips.clone();
    assert_eq!(first.cursor.tips, pinned_tips);
    let baseline = repo.git(&[
        "log",
        "--topo-order",
        "--format=%H",
        &pinned_tips[0],
        &pinned_tips[1],
        "--",
    ]);

    // Move/delete existing refs and add a new tip after the first page.
    repo.git(&["update-ref", "refs/heads/main", &root]);
    repo.git(&["update-ref", "-d", "refs/remotes/upstream/side"]);
    let newer = repo.git(&["commit-tree", &tree, "-p", &tip, "-m", "new history"]);
    repo.git(&["update-ref", "refs/heads/new", &newer]);
    let second = repo.0.load_history(Some(cursor)).unwrap();
    assert_eq!(second.commits.len(), PAGE_SIZE);
    assert_eq!(second.cursor.offset, PAGE_SIZE);
    assert_eq!(second.cursor.tips, pinned_tips);
    assert!(second.head.is_none());
    assert!(second.refs.is_empty());
    assert_eq!(second.next_cursor.as_ref().unwrap().tips, pinned_tips);
    assert_eq!(second.next_cursor.as_ref().unwrap().offset, 60);
    let third = repo.0.load_history(second.next_cursor.clone()).unwrap();
    assert_eq!(third.commits.len(), 6);
    assert_eq!(third.cursor.offset, PAGE_SIZE * 2);
    assert_eq!(third.cursor.tips, pinned_tips);
    assert!(third.next_cursor.is_none());

    for page in [&first, &second, &third] {
        let replay = repo.0.load_history(Some(page.cursor.clone())).unwrap();
        assert_eq!(replay.cursor.offset, page.cursor.offset);
        assert_eq!(replay.cursor.tips, page.cursor.tips);
        assert_eq!(
            format!("{:?}", replay.commits),
            format!("{:?}", page.commits)
        );
        assert!(replay.head.is_none());
        assert!(replay.refs.is_empty());
        assert_eq!(
            replay.next_cursor.as_ref().map(|cursor| cursor.offset),
            page.next_cursor.as_ref().map(|cursor| cursor.offset)
        );
    }
    let actual: Vec<_> = first
        .commits
        .iter()
        .chain(&second.commits)
        .chain(&third.commits)
        .map(|commit| commit.oid.as_str())
        .collect();
    assert_eq!(actual, baseline.lines().collect::<Vec<_>>());
    assert!(!actual.contains(&newer.as_str()));
}

#[test]
fn exact_page_sizes_have_no_empty_trailing_page() {
    let repo = TestRepo::new();
    repo.write("base", "base\n");
    let mut tip = repo.commit("root");
    let tree = repo.git(&["rev-parse", "HEAD^{tree}"]);
    for count in 2..=60 {
        tip = repo.git(&[
            "commit-tree",
            &tree,
            "-p",
            &tip,
            "-m",
            &format!("commit {count}"),
        ]);
        if count == 30 || count == 31 || count == 60 {
            repo.git(&["update-ref", "refs/heads/main", &tip]);
            let first = repo.0.load_history(None).unwrap();
            assert_eq!(first.commits.len(), PAGE_SIZE);
            if count == 30 {
                assert!(first.next_cursor.is_none());
            } else {
                let second = repo.0.load_history(first.next_cursor).unwrap();
                assert_eq!(second.commits.len(), count - PAGE_SIZE);
                assert!(second.next_cursor.is_none());
            }
        }
    }
}

#[test]
fn history_filters_non_commit_tags_and_supports_nested_tags() {
    let repo = TestRepo::new();
    repo.write("base", "base\n");
    let root = repo.commit("root");
    let tree = repo.git(&["rev-parse", "HEAD^{tree}"]);
    let blob = repo.git(&["rev-parse", "HEAD:base"]);
    repo.git(&["tag", "tree", &tree]);
    repo.git(&["tag", "-am", "blob", "blob", &blob]);
    repo.git(&["tag", "-am", "inner", "inner", &root]);
    repo.git(&["tag", "-am", "outer", "outer", "inner"]);
    let history = repo.0.load_history(None).unwrap();
    assert_eq!(history.commits.len(), 1);
    assert_eq!(history.commits[0].oid, root);
    assert_eq!(history.refs.len(), 5);
    assert!(history.next_cursor.is_none());
}

#[test]
fn history_tip_input_supports_many_refs_without_argument_limits() {
    let repo = TestRepo::new();
    repo.write("base", "base\n");
    let root = repo.commit("root");
    let candidates = vec![root.clone(); 10_000];
    assert_eq!(repo.0.commit_tips(&candidates).unwrap(), vec![root]);
}

#[test]
fn history_rejects_invalid_cursors_and_unavailable_tips() {
    let repo = TestRepo::new();
    for cursor in [
        Cursor {
            offset: 0,
            tips: vec!["--all".to_string()],
        },
        Cursor {
            offset: 1,
            tips: vec!["a".repeat(40)],
        },
        Cursor {
            offset: PAGE_SIZE,
            tips: Vec::new(),
        },
        Cursor {
            offset: PAGE_SIZE,
            tips: vec!["--all".to_string()],
        },
        Cursor {
            offset: usize::MAX,
            tips: vec!["a".repeat(40)],
        },
    ] {
        assert_eq!(
            repo.0.load_history(Some(cursor)).unwrap_err(),
            "Invalid history cursor."
        );
    }
    for offset in [0, PAGE_SIZE] {
        assert!(repo
            .0
            .load_history(Some(Cursor {
                offset,
                tips: vec!["a".repeat(40)]
            }))
            .is_err());
    }
}

#[test]
fn history_respects_shallow_boundaries() {
    let repo = TestRepo::new();
    repo.write("base", "base\n");
    repo.commit("root");
    repo.write("base", "next\n");
    let tip = repo.commit("tip");
    repo.write(".git/shallow", format!("{tip}\n"));
    let history = repo.0.load_history(None).unwrap();
    assert_eq!(history.commits.len(), 1);
    assert_eq!(history.commits[0].oid, tip);
    assert!(history.commits[0].parents.is_empty());
    assert!(history.next_cursor.is_none());
}

#[test]
fn root_diff_preserves_whitespace_and_literal_pathspec_characters() {
    let repo = TestRepo::new();
    let path = "-weird\tline\nbreak[*].txt";
    repo.write(path, "hello\n");
    repo.write(":(exclude)magic", "literal\n");
    let oid = repo.commit("Root subject\n\nBody line");
    let detail = repo.0.load_commit(&oid.to_ascii_uppercase()).unwrap();
    assert_eq!(detail.summary.oid, oid);
    assert!(detail.summary.parents.is_empty());
    assert_eq!(detail.summary.subject, "Root subject");
    assert_eq!(detail.summary.author, "GitTrace Tester");
    assert_eq!(detail.summary.date, "2025-01-02T03:04:05+05:30");
    assert_eq!(detail.email, "tester@example.test");
    assert_eq!(detail.message, "Root subject\n\nBody line\n");
    assert!(detail
        .files
        .iter()
        .all(|file| file.status == "A" && file.old_path.is_none()));
    for (path, content, other) in [
        (path, "+hello", "+literal"),
        (":(exclude)magic", "+literal", "+hello"),
    ] {
        let patch = repo.0.load_file_diff(&oid, repo.index(&oid, path)).unwrap();
        assert_eq!(patch.kind, DiffKind::Text);
        assert!(patch.text.contains("--- /dev/null"));
        assert!(patch.text.contains(content));
        assert!(!patch.text.contains(other));
    }
}

#[test]
fn merge_lists_and_renders_changes_relative_to_the_first_parent() {
    let repo = TestRepo::new();
    repo.write("base", "base\n");
    repo.commit("base");
    repo.git(&["checkout", "--quiet", "-b", "side"]);
    repo.write("side-only", "side changed\n");
    let side = repo.commit("side");
    repo.git(&["checkout", "--quiet", "main"]);
    repo.write("main-only", "main changed\n");
    let main = repo.commit("main");
    repo.git(&["merge", "--no-ff", "--quiet", "-m", "merge", "side"]);
    let oid = repo.git(&["rev-parse", "HEAD"]);
    let detail = repo.0.load_commit(&oid).unwrap();
    assert_eq!(detail.summary.parents, vec![main, side]);
    assert_eq!(detail.files.len(), 1);
    assert_eq!(detail.files[0].path, "side-only");
    let patch = repo.0.load_file_diff(&oid, 0).unwrap();
    assert_eq!(patch.kind, DiffKind::Text);
    assert!(patch.text.contains("+side changed"));
    assert!(!patch.text.contains("main-only"));
}

#[test]
fn renames_and_file_type_changes_render_the_exact_file() {
    let repo = TestRepo::new();
    let old = "old\tfile";
    let new = "new\nfile";
    repo.write(old, "same contents\n");
    std::os::unix::fs::symlink("somewhere", repo.0.root.join("kind")).unwrap();
    repo.commit("before");
    repo.git(&["mv", "--", old, new]);
    fs::remove_file(repo.0.root.join("kind")).unwrap();
    repo.write("kind", "now regular\n");
    let oid = repo.commit("after");
    let detail = repo.0.load_commit(&oid).unwrap();
    let rename = &detail.files[repo.index(&oid, new)];
    assert_eq!(rename.status, "R100");
    assert_eq!(rename.old_path.as_deref(), Some(old));
    let patch = repo.0.load_file_diff(&oid, repo.index(&oid, new)).unwrap();
    assert_eq!(patch.kind, DiffKind::Text);
    assert!(patch.text.contains("rename from \"old\\tfile\""));
    assert!(patch.text.contains("rename to \"new\\nfile\""));
    let patch = repo
        .0
        .load_file_diff(&oid, repo.index(&oid, "kind"))
        .unwrap();
    assert_eq!(patch.kind, DiffKind::Text);
    assert!(patch.text.contains("-somewhere"));
    assert!(patch.text.contains("+now regular"));
    assert!(!patch.text.contains("rename from"));
}

#[test]
fn directory_file_collisions_do_not_mix_patches() {
    let repo = TestRepo::new();
    repo.write("name", "old plain file\n");
    repo.commit("before");
    fs::remove_file(repo.0.root.join("name")).unwrap();
    repo.write("name/subfile", "new subfile\n");
    let oid = repo.commit("after");
    let deleted = repo
        .0
        .load_file_diff(&oid, repo.index(&oid, "name"))
        .unwrap();
    assert!(deleted.text.contains("-old plain file"));
    assert!(!deleted.text.contains("new subfile"));
    let added = repo
        .0
        .load_file_diff(&oid, repo.index(&oid, "name/subfile"))
        .unwrap();
    assert!(added.text.contains("+new subfile"));
    assert!(!added.text.contains("old plain file"));
}

#[test]
fn distinguishes_binary_empty_and_oversize_patches() {
    let repo = TestRepo::new();
    repo.write("binary", b"\x00\x01\x02");
    repo.write("large", vec![b'x'; MAX_DIFF_BYTES + 4096]);
    let oid = repo.commit("contents");
    for (path, kind) in [("binary", DiffKind::Binary), ("large", DiffKind::TooLarge)] {
        let file = repo.0.load_file_diff(&oid, repo.index(&oid, path)).unwrap();
        assert_eq!(file.kind, kind);
        assert!(file.text.is_empty());
    }
    let empty = read_sections(IoCursor::new(b""), 0..1)
        .unwrap()
        .result
        .unwrap();
    assert_eq!(empty.kind, DiffKind::Empty);
    assert!(empty.text.is_empty());
}

#[test]
fn reports_malformed_ids_missing_commits_and_invalid_file_indices() {
    let repo = TestRepo::new();
    repo.write("file", "sample\n");
    let oid = repo.commit("root");
    let tree = repo.git(&["rev-parse", "HEAD^{tree}"]);
    repo.git(&["tag", "-am", "tag", "v1"]);
    let tag = repo.git(&["rev-parse", "refs/tags/v1"]);
    assert!(repo
        .0
        .load_commit("--all")
        .unwrap_err()
        .contains("Invalid commit ID"));
    assert!(repo
        .0
        .load_commit(&oid[..12])
        .unwrap_err()
        .contains("Invalid commit ID"));
    assert!(repo
        .0
        .load_commit(&"f".repeat(oid.len()))
        .unwrap_err()
        .contains("Git could not load commit"));
    assert!(repo.0.load_commit(&tree).is_err());
    assert!(repo
        .0
        .load_commit(&tag)
        .unwrap_err()
        .contains("not a full commit ID"));
    assert!(repo
        .0
        .load_file_diff(&oid, 1)
        .unwrap_err()
        .contains("out of range"));
}

#[test]
fn rejects_unterminated_and_malformed_nul_records() {
    assert!(records(b"A\0filename", 0, "changed files").is_err());
    assert!(parse_status(b"R").is_err());
    assert!(read_change("A".into(), || Ok(Some(Vec::new()))).is_err());
    let selected = FileChange {
        status: "A".into(),
        path: b"file".to_vec(),
        old_path: None,
    };
    assert!(read_patch(IoCursor::new(b":short\0filename\0\0"), &selected).is_err());
}
