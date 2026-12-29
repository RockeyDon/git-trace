use super::*;
use std::fs;
use std::io::Cursor as IoCursor;
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_REPO: AtomicU64 = AtomicU64::new(0);

pub(super) struct TestRepo(pub(super) Repository);

impl TestRepo {
    pub(super) fn new() -> Self {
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

    pub(super) fn git(&self, args: &[&str]) -> String {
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
    let history = repo.0.load_history(None, None).unwrap();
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
    let replay = repo.0.load_history(Some(history.cursor), None).unwrap();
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

    let history = repo.0.load_history(None, None).unwrap();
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
fn history_filter_selects_ancestry_and_controls_remote_roots_and_badges() {
    let repo = TestRepo::new();
    repo.write("base", "base\n");
    let base = repo.commit("base");
    let tree = repo.git(&["rev-parse", "HEAD^{tree}"]);
    let independent = |name| repo.git(&["commit-tree", &tree, "-p", &base, "-m", name]);
    let head = independent("detached HEAD");
    let local = independent("local only");
    let tag = independent("tag only");
    let remote = independent("remote only");
    repo.git(&["update-ref", "refs/heads/side", &local]);
    repo.git(&["update-ref", "refs/remotes/upstream/side", &remote]);
    repo.git(&["update-ref", "refs/remotes/upstream/base", &base]);
    repo.git(&["tag", "side", &tag]);
    repo.git(&["checkout", "--quiet", "--detach", &head]);

    for (scope, show_remotes, expected) in [
        (HistoryScope::All, false, vec![&head, &base, &local, &tag]),
        (
            HistoryScope::All,
            true,
            vec![&head, &base, &local, &tag, &remote],
        ),
        (HistoryScope::Current, false, vec![&head, &base]),
        (HistoryScope::Current, true, vec![&head, &base]),
    ] {
        let filter = HistoryFilter {
            scope,
            show_remotes,
        };
        let history = repo.0.load_history(None, Some(filter)).unwrap();
        let oids: Vec<_> = history.commits.iter().map(|commit| &commit.oid).collect();
        assert_eq!(oids.len(), expected.len());
        assert!(expected.iter().all(|oid| oids.contains(oid)));
        assert_eq!(
            history
                .refs
                .iter()
                .any(|git_ref| git_ref.kind == RefKind::Remote),
            show_remotes
        );
        assert_eq!(history.cursor.filter, filter);
        assert_eq!(
            repo.0
                .locate_history(&remote, history.cursor.clone())
                .unwrap()
                .is_some(),
            expected.contains(&&remote)
        );
        let different = HistoryFilter {
            show_remotes: !show_remotes,
            ..filter
        };
        assert!(repo
            .0
            .load_history(Some(history.cursor), Some(different))
            .is_err());
    }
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
    let first = repo.0.load_history(None, None).unwrap();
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
    let second = repo.0.load_history(Some(cursor), None).unwrap();
    assert_eq!(second.commits.len(), PAGE_SIZE);
    assert_eq!(second.cursor.offset, PAGE_SIZE);
    assert_eq!(second.cursor.tips, pinned_tips);
    assert!(second.head.is_none());
    assert!(second.refs.is_empty());
    assert_eq!(second.next_cursor.as_ref().unwrap().tips, pinned_tips);
    assert_eq!(second.next_cursor.as_ref().unwrap().offset, 60);
    let third = repo
        .0
        .load_history(second.next_cursor.clone(), None)
        .unwrap();
    assert_eq!(third.commits.len(), 6);
    assert_eq!(third.cursor.offset, PAGE_SIZE * 2);
    assert_eq!(third.cursor.tips, pinned_tips);
    assert!(third.next_cursor.is_none());

    for page in [&first, &second, &third] {
        let replay = repo
            .0
            .load_history(Some(page.cursor.clone()), None)
            .unwrap();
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
    let expected_index = 63;
    let location = repo
        .0
        .locate_history(
            &actual[expected_index].to_ascii_uppercase(),
            second.cursor.clone(),
        )
        .unwrap()
        .unwrap();
    assert_eq!(location.index, expected_index);
    assert_eq!(location.cursor.offset, 60);
    assert_eq!(location.cursor.tips, pinned_tips);
    assert_eq!(location.cursor.filter, first.cursor.filter);
    let result = repo.0.load_history(Some(location.cursor), None).unwrap();
    assert_eq!(
        result.commits[expected_index % PAGE_SIZE].oid,
        actual[expected_index]
    );
    assert!(repo
        .0
        .locate_history(&newer, first.cursor)
        .unwrap()
        .is_none());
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
            let first = repo.0.load_history(None, None).unwrap();
            assert_eq!(first.commits.len(), PAGE_SIZE);
            if count == 30 {
                assert!(first.next_cursor.is_none());
            } else {
                let second = repo.0.load_history(first.next_cursor, None).unwrap();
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
    let history = repo.0.load_history(None, None).unwrap();
    assert_eq!(history.commits.len(), 1);
    assert_eq!(history.commits[0].oid, root);
    assert_eq!(history.refs.len(), 5);
    assert_eq!(
        history
            .refs
            .iter()
            .find(|git_ref| git_ref.name == "refs/tags/outer")
            .unwrap()
            .oid,
        root
    );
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

fn cursor_layout(
    head: Option<&str>,
    routes: &[(&str, GraphRouteKind, usize)],
) -> Option<GraphLayout> {
    Some(GraphLayout {
        head: head.map(str::to_owned),
        routes: routes
            .iter()
            .map(|(id, kind, distance)| GraphRoute {
                id: (*id).to_owned(),
                kind: *kind,
                distance: *distance,
            })
            .collect(),
    })
}

#[test]
fn graph_keeps_head_first_parent_left_when_another_tip_precedes_head() {
    let repo = TestRepo::new();
    repo.write("base", "base\n");
    let root = repo.commit("root");
    let tree = repo.git(&["rev-parse", "HEAD^{tree}"]);
    let ahead = repo.git(&[
        "commit-tree",
        &tree,
        "-p",
        &root,
        "-m",
        "ahead of current branch",
    ]);
    repo.git(&["update-ref", "refs/heads/ahead", &ahead]);
    let history = repo.0.load_history(None, None).unwrap();
    assert_eq!(history.commits[0].oid, ahead);
    assert_eq!(
        history
            .cursor
            .graph_layout
            .as_ref()
            .unwrap()
            .head
            .as_deref(),
        Some(root.as_str())
    );
    assert_eq!(
        history.cursor.graph_layout.as_ref().unwrap().routes[0].id,
        ahead
    );
    assert_eq!(
        history.commits[0].graph_route.as_deref(),
        Some(
            history.cursor.graph_layout.as_ref().unwrap().routes[0]
                .id
                .as_str()
        )
    );
    assert_eq!(history.commits[0].parents, vec![root.clone()]);
    assert_eq!(history.commits[1].oid, root);
    assert_eq!(history.commits[1].graph_route.as_deref(), Some("head"));
}

#[test]
fn graph_orders_merged_routes_before_unmerged_routes_by_tip_row_distance() {
    let repo = TestRepo::new();
    repo.write("base", "base\n");
    let root = repo.commit("root");
    let tree = repo.git(&["rev-parse", "HEAD^{tree}"]);
    let child =
        |parent: &str, name: &str| repo.git(&["commit-tree", &tree, "-p", parent, "-m", name]);
    let middle = child(&root, "middle");
    let near = child(&middle, "near branch");
    let head = repo.git(&[
        "commit-tree",
        &tree,
        "-p",
        &middle,
        "-p",
        &near,
        "-m",
        "head merge",
    ]);
    let far = child(&root, "far branch");
    let close_unmerged = child(&middle, "close unmerged branch");
    let unrelated = repo.git(&["commit-tree", &tree, "-m", "unrelated"]);
    repo.git(&["update-ref", "refs/heads/main", &head]);
    repo.git(&["update-ref", "refs/heads/near", &near]);
    repo.git(&["update-ref", "refs/heads/far", &far]);
    repo.git(&["update-ref", "refs/heads/close-unmerged", &close_unmerged]);
    repo.git(&["update-ref", "refs/heads/unrelated", &unrelated]);
    repo.git(&["tag", "old-release", &root]);
    let history = repo.0.load_history(None, None).unwrap();
    let layout = history.cursor.graph_layout.as_ref().unwrap();
    assert_eq!(layout.head.as_deref(), Some(head.as_str()));
    assert_eq!(
        layout
            .routes
            .iter()
            .map(|route| route.kind)
            .collect::<Vec<_>>(),
        vec![
            GraphRouteKind::Merged,
            GraphRouteKind::Unmerged,
            GraphRouteKind::Unmerged,
            GraphRouteKind::Unmerged,
        ]
    );
    assert_eq!(layout.routes[0].id, near);
    assert_eq!(layout.routes[1].id, close_unmerged);
    assert_eq!(layout.routes[2].id, far);
    assert_eq!(layout.routes[3].id, unrelated);
    let mut row_indices = HashMap::new();
    visit_history(repo.0.git(), &history.cursor.tips, |index, oid| {
        row_indices.insert(oid.to_owned(), index);
        false
    })
    .unwrap();
    let head_index = row_indices[&head];
    for route in &layout.routes {
        assert_eq!(route.distance, row_indices[&route.id].abs_diff(head_index));
    }
    assert!(layout.routes[1].distance <= layout.routes[2].distance);
    for (oid, route) in [
        (&head, "head"),
        (&middle, "head"),
        (&root, "head"),
        (&near, layout.routes[0].id.as_str()),
        (&far, layout.routes[2].id.as_str()),
        (&close_unmerged, layout.routes[1].id.as_str()),
        (&unrelated, layout.routes[3].id.as_str()),
    ] {
        assert_eq!(
            history
                .commits
                .iter()
                .find(|commit| &commit.oid == oid)
                .unwrap()
                .graph_route
                .as_deref(),
            Some(route)
        );
    }
}

#[test]
fn graph_ranks_tip_rows_even_when_fork_distance_has_the_opposite_order() {
    let repo = TestRepo::new();
    let tree = repo.git(&["mktree"]);
    let commit_at = |parent: Option<&str>, subject: &str, date: &str| {
        let mut command = repo.0.git();
        command
            .env("GIT_AUTHOR_DATE", date)
            .env("GIT_COMMITTER_DATE", date)
            .args(["commit-tree", &tree, "-m", subject]);
        if let Some(parent) = parent {
            command.args(["-p", parent]);
        }
        let output = command.output().unwrap();
        assert!(output.status.success(), "{}", display(&output.stderr));
        display(&output.stdout).trim().to_owned()
    };
    let root = commit_at(None, "root", "2020-01-01T00:00:00Z");
    let middle = commit_at(Some(&root), "middle", "2021-01-01T00:00:00Z");
    let head = commit_at(Some(&middle), "head", "2026-01-01T00:00:00Z");
    let old_fork = commit_at(Some(&root), "old fork recent tip", "2025-01-01T00:00:00Z");
    let recent_fork = commit_at(Some(&middle), "recent fork old tip", "2022-01-01T00:00:00Z");
    repo.git(&["update-ref", "refs/heads/main", &head]);
    repo.git(&["update-ref", "refs/heads/old-fork", &old_fork]);
    repo.git(&["update-ref", "refs/heads/recent-fork", &recent_fork]);
    let history = repo.0.load_history(None, None).unwrap();
    let rows: Vec<_> = history.commits.iter().map(|commit| &commit.oid).collect();
    assert_eq!(rows, vec![&head, &old_fork, &recent_fork, &middle, &root]);
    let routes = &history.cursor.graph_layout.as_ref().unwrap().routes;
    assert_eq!(routes.len(), 2);
    assert_eq!(routes[0].id, old_fork);
    assert_eq!(routes[0].distance, 1);
    assert_eq!(routes[1].id, recent_fork);
    assert_eq!(routes[1].distance, 2);
    assert!(routes
        .iter()
        .all(|route| route.kind == GraphRouteKind::Unmerged));
}

#[test]
fn graph_lane_snapshot_survives_paging_and_moving_refs() {
    let repo = TestRepo::new();
    repo.write("base", "base\n");
    let root = repo.commit("root");
    let tree = repo.git(&["rev-parse", "HEAD^{tree}"]);
    let mut head = root.clone();
    for index in 0..65 {
        head = repo.git(&[
            "commit-tree",
            &tree,
            "-p",
            &head,
            "-m",
            &format!("main {index}"),
        ]);
    }
    let side = repo.git(&["commit-tree", &tree, "-p", &root, "-m", "old branch"]);
    repo.git(&["update-ref", "refs/heads/main", &head]);
    repo.git(&["update-ref", "refs/heads/old", &side]);
    let first = repo.0.load_history(None, None).unwrap();
    let graph_layout = first.cursor.graph_layout.clone();
    assert_eq!(
        graph_layout.as_ref().unwrap().head.as_deref(),
        Some(head.as_str())
    );
    repo.git(&["update-ref", "refs/heads/main", &root]);
    repo.git(&["update-ref", "-d", "refs/heads/old"]);
    let mut cursor = first.next_cursor;
    let mut rows = first.commits;
    while let Some(next) = cursor {
        let page = repo.0.load_history(Some(next), None).unwrap();
        assert_eq!(page.cursor.graph_layout, graph_layout);
        rows.extend(page.commits);
        cursor = page.next_cursor;
    }
    assert_eq!(rows.len(), 67);
    let by_oid: HashMap<_, _> = rows.iter().map(|row| (&row.oid, row)).collect();
    for row in &rows {
        assert_eq!(
            row.graph_route.as_deref(),
            Some(if row.oid == side {
                graph_layout.as_ref().unwrap().routes[0].id.as_str()
            } else {
                "head"
            })
        );
        if row.oid == root {
            assert!(row.parents.is_empty());
        } else {
            assert_eq!(row.parents.len(), 1);
            assert!(by_oid[&row.parents[0]].graph_route.is_some());
        }
    }
}

#[test]
fn history_rejects_invalid_cursors_and_unavailable_tips() {
    let repo = TestRepo::new();
    for cursor in [
        Cursor {
            offset: 0,
            tips: vec!["--all".to_string()],
            graph_tips: Vec::new(),
            graph_layout: cursor_layout(None, &[]),
            filter: HistoryFilter::default(),
        },
        Cursor {
            offset: 1,
            tips: vec!["a".repeat(40)],
            graph_tips: Vec::new(),
            graph_layout: cursor_layout(None, &[]),
            filter: HistoryFilter::default(),
        },
        Cursor {
            offset: PAGE_SIZE,
            tips: Vec::new(),
            graph_tips: Vec::new(),
            graph_layout: cursor_layout(None, &[]),
            filter: HistoryFilter::default(),
        },
        Cursor {
            offset: PAGE_SIZE,
            tips: vec!["--all".to_string()],
            graph_tips: Vec::new(),
            graph_layout: cursor_layout(None, &[]),
            filter: HistoryFilter::default(),
        },
        Cursor {
            offset: usize::MAX,
            tips: vec!["a".repeat(40)],
            graph_tips: Vec::new(),
            graph_layout: cursor_layout(None, &[]),
            filter: HistoryFilter::default(),
        },
    ] {
        assert_eq!(
            repo.0.load_history(Some(cursor), None).unwrap_err(),
            "Invalid history cursor."
        );
    }
    for offset in [0, PAGE_SIZE] {
        assert!(repo
            .0
            .load_history(
                Some(Cursor {
                    offset,
                    tips: vec!["a".repeat(40)],
                    graph_tips: Vec::new(),
                    graph_layout: cursor_layout(None, &[]),
                    filter: HistoryFilter::default(),
                }),
                None
            )
            .is_err());
    }
}

#[test]
fn old_cursor_without_graph_layout_returns_expired_snapshot_error() {
    let repo = TestRepo::new();
    let legacy: Cursor = serde_json::from_str(
        r#"{"offset":0,"tips":[],"graphTips":[],"filter":{"scope":"all","showRemotes":true}}"#,
    )
    .unwrap();
    assert_eq!(
        repo.0.load_history(Some(legacy), None).unwrap_err(),
        "HISTORY_SNAPSHOT_EXPIRED: History snapshot expired. Reload history."
    );
    let current = Cursor {
        offset: 0,
        tips: Vec::new(),
        graph_tips: vec!["a".repeat(40)],
        graph_layout: cursor_layout(None, &[]),
        filter: HistoryFilter::default(),
    };
    let encoded = serde_json::to_value(current).unwrap();
    assert!(encoded.get("graphLayout").is_some());
    assert!(encoded.get("graphTips").is_none());
}

#[test]
fn history_respects_shallow_boundaries() {
    let repo = TestRepo::new();
    repo.write("base", "base\n");
    repo.commit("root");
    repo.write("base", "next\n");
    let tip = repo.commit("tip");
    repo.write(".git/shallow", format!("{tip}\n"));
    let history = repo.0.load_history(None, None).unwrap();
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
fn bounded_commit_command_accepts_exact_limits_and_preserves_exit_status() {
    let output = run_commit_bounded(
        Command::new("sh").args([
            "-c",
            "printf '%016777216d' 0; printf '%065536d' 0 >&2; exit 7",
        ]),
        "test exact commit limits",
    )
    .unwrap();
    assert_eq!(output.stdout.len(), MAX_COMMIT_BYTES);
    assert_eq!(output.stderr.len(), MAX_COMMIT_ERROR_BYTES);
    assert_eq!(output.status.code(), Some(7));
}

#[test]
fn bounded_commit_command_kills_and_reaps_on_stderr_overflow() {
    let repo = TestRepo::new();
    let error = run_commit_bounded(
        Command::new("sh").current_dir(&repo.0.root).args([
            "-c",
            "printf '%s' \"$$\" > child.pid; printf '%065537d' 0 >&2; while :; do :; done",
        ]),
        "test commit diagnostics",
    )
    .unwrap_err();
    assert!(error.contains("stderr"), "{error}");
    assert!(
        error.contains(&MAX_COMMIT_ERROR_BYTES.to_string()),
        "{error}"
    );
    let pid = fs::read_to_string(repo.0.root.join("child.pid")).unwrap();
    let pid = nix::unistd::Pid::from_raw(pid.parse().unwrap());
    assert_eq!(
        nix::sys::wait::waitpid(pid, Some(nix::sys::wait::WaitPidFlag::WNOHANG)),
        Err(nix::errno::Errno::ECHILD)
    );
}

#[test]
fn commit_detail_rejects_oversize_messages_through_both_entry_points() {
    let repo = TestRepo::new();
    repo.write("file", "sample\n");
    repo.commit("base");
    let tree = repo.git(&["rev-parse", "HEAD^{tree}"]);
    let mut message = b"subject\n\n".to_vec();
    message.resize(MAX_COMMIT_BYTES + 1, b'x');
    repo.write("message", message);
    let oid = repo.git(&["commit-tree", &tree, "-F", "message"]);
    for error in [
        repo.0.load_commit(&oid).unwrap_err(),
        repo.0.load_file_diff(&oid, 0).unwrap_err(),
    ] {
        assert!(error.contains("stdout"), "{error}");
        assert!(error.contains(&MAX_COMMIT_BYTES.to_string()), "{error}");
    }
}

#[test]
fn changed_files_reject_oversize_output_through_both_entry_points() {
    let repo = TestRepo::new();
    repo.write("file", "sample\n");
    repo.commit("base");
    let blob = repo.git(&["rev-parse", "HEAD:file"]);
    let suffix = "x".repeat(170);
    let mut entries = Vec::new();
    for index in 0..98_000 {
        writeln!(entries, "100644 blob {blob}\t{index:06}{suffix}").unwrap();
    }
    let tree = checked(
        run_with_input(repo.0.git().arg("mktree"), &entries, "create test tree").unwrap(),
        "create test tree",
    )
    .unwrap();
    let tree = display(&tree).trim_end().to_string();
    let oid = repo.git(&["commit-tree", &tree, "-m", "large changed file list"]);
    for error in [
        repo.0.load_commit(&oid).unwrap_err(),
        repo.0.load_file_diff(&oid, 0).unwrap_err(),
    ] {
        assert!(error.contains("stdout"), "{error}");
        assert!(error.contains(&MAX_COMMIT_BYTES.to_string()), "{error}");
    }
}

#[test]
fn changed_file_limit_counts_entries_and_preserves_rename_indices() {
    let mut raw = b"R100\0old\0new\0".to_vec();
    for _ in 1..MAX_CHANGED_FILES {
        raw.extend_from_slice(b"M\0file\0");
    }
    let changes = parse_changes(&raw).unwrap();
    assert_eq!(changes.len(), MAX_CHANGED_FILES);
    assert_eq!(changes[0].old_path.as_deref(), Some(b"old".as_slice()));
    assert_eq!(changes[0].path, b"new");
    assert_eq!(changes[1].path, b"file");
    raw.extend_from_slice(b"A\0extra\0");
    let error = parse_changes(&raw).unwrap_err();
    assert!(error.contains(&MAX_CHANGED_FILES.to_string()), "{error}");
    assert!(error.contains("file limit"), "{error}");
}

#[test]
fn rejects_unterminated_and_malformed_nul_records() {
    assert!(records(b"A\0filename", 0, "changed files").is_err());
    assert!(parse_changes(b"A\0filename").is_err());
    assert!(parse_changes(b"R100\0old\0").is_err());
    assert!(parse_changes(b"A\0\0").is_err());
    assert!(parse_changes(b"").unwrap().is_empty());
    assert!(parse_status(b"R").is_err());
    assert!(read_change("A".into(), || Ok(Some(Vec::new()))).is_err());
    let selected = FileChange {
        status: "A".into(),
        path: b"file".to_vec(),
        old_path: None,
    };
    assert!(read_patch(IoCursor::new(b":short\0filename\0\0"), &selected).is_err());
}
