use super::*;
use crate::history::tests::TestRepo;

fn summary(index: usize, subject: &str, author: &str) -> Vec<u8> {
    format!("{index:040x}\0\0{subject}\0{author}\02026-12-29T00:00:00Z\0").into_bytes()
}

fn create_history(repo: &TestRepo, count: usize) {
    let mut input = Vec::new();
    for index in 0..count {
        let message = format!("entry {index} 中文 [a.*] project");
        write!(input, "commit refs/heads/main\nmark :{}\nauthor Search Author <search@example.test> 1 +0000\n", index + 1).unwrap();
        write!(
            input,
            "committer Search Author <search@example.test> 1 +0000\ndata {}\n{message}\n",
            message.len()
        )
        .unwrap();
        if index > 0 {
            writeln!(input, "from :{index}").unwrap();
        }
        writeln!(input).unwrap();
    }
    let result = run_with_input(
        repo.0.git().args(["fast-import", "--quiet"]),
        &input,
        "create search fixture",
    )
    .unwrap();
    assert!(result.status.success(), "{}", display(&result.stderr));
}

#[test]
fn search_matches_unicode_author_oid_and_literal_metacharacters() {
    let mut bytes = summary(123, "Hello 中文 [a.*]", "Mixed AUTHOR");
    bytes.extend(summary(124, "other", "Someone"));
    for query in [
        "HELLO",
        "中文",
        "[a.*]",
        "mixed author",
        "000000000000000000000000000000000000007b",
    ] {
        let result = search_results(&bytes, query, 0).unwrap();
        assert_eq!(result.matches.len(), 1, "query {query}");
        assert_eq!(result.matches[0].oid, format!("{:040x}", 123));
        assert_eq!(result.scanned, 2);
        assert_eq!(result.next_position, None);
    }
    assert!(search_results(&bytes, "H.*o", 0)
        .unwrap()
        .matches
        .is_empty());
}

#[test]
fn search_stops_at_thirty_matches_with_exact_continuation_position() {
    let bytes: Vec<_> = (0..100)
        .flat_map(|index| {
            summary(
                index,
                if index % 2 == 0 { "needle" } else { "other" },
                "author",
            )
        })
        .collect();
    let result = search_results(&bytes, "needle", 17).unwrap();
    assert_eq!(result.matches.len(), 30);
    assert_eq!(result.scanned, 59);
    assert_eq!(result.next_position, Some(76));
}

#[test]
fn search_scans_at_most_three_hundred_commits_and_reports_sparse_continuation() {
    let bytes: Vec<_> = (0..301)
        .flat_map(|index| summary(index, "other", "author"))
        .collect();
    let result = search_results(&bytes, "missing", 7).unwrap();
    assert!(result.matches.is_empty());
    assert_eq!(result.scanned, 300);
    assert_eq!(result.next_position, Some(307));
    let empty = search_results(&[], "missing", 999).unwrap();
    assert_eq!(empty.scanned, 0);
    assert_eq!(empty.next_position, None);
}

#[test]
fn search_rejects_malformed_and_excess_summary_output() {
    assert!(search_results(b"no terminator", "x", 0).is_err());
    let bytes: Vec<_> = (0..302)
        .flat_map(|index| summary(index, "subject", "author"))
        .collect();
    assert!(search_results(&bytes, "subject", 0).is_err());
    assert!(search_results(&vec![0; (SEARCH_SCAN_LIMIT + 1) * 5 + 1], "x", 0).is_err());
}

#[test]
fn search_validates_summaries_after_match_limit_and_lookahead() {
    for count in [SEARCH_MATCH_LIMIT, SEARCH_SCAN_LIMIT] {
        let mut bytes: Vec<_> = (0..count)
            .flat_map(|index| summary(index, "subject", "author"))
            .collect();
        bytes
            .extend_from_slice(b"invalid-oid\x00\x00subject\x00author\x002026-12-29T00:00:00Z\x00");
        assert!(search_results(&bytes, "subject", 0).is_err());
    }
}

#[test]
fn repository_search_paginates_without_duplicates_and_pins_original_snapshot() {
    let repo = TestRepo::new();
    create_history(&repo, 341);
    let history = repo.0.load_history(None, None).unwrap();
    let snapshot = history.cursor;
    let mut position = 0;
    let mut ids = HashSet::new();
    loop {
        let page = repo
            .0
            .search_history(snapshot.clone(), "PROJECT", position)
            .unwrap();
        assert!(page.scanned <= 300);
        assert!(page.matches.len() <= 30);
        for item in page.matches {
            assert!(ids.insert(item.oid));
        }
        match page.next_position {
            Some(next) => {
                assert!(next > position);
                position = next;
            }
            None => break,
        }
    }
    assert_eq!(ids.len(), 341);
    let first = repo
        .0
        .search_history(snapshot.clone(), "does not exist", 0)
        .unwrap();
    assert_eq!(first.scanned, 300);
    assert!(first.matches.is_empty());
    assert_eq!(first.next_position, Some(300));
    let last = repo
        .0
        .search_history(snapshot.clone(), "does not exist", 300)
        .unwrap();
    assert_eq!(last.scanned, 41);
    assert_eq!(last.next_position, None);
    let sparse = repo
        .0
        .search_history(snapshot.clone(), "entry 0 中文", 0)
        .unwrap();
    assert!(sparse.matches.is_empty());
    let sparse_end = repo
        .0
        .search_history(
            snapshot.clone(),
            "entry 0 中文",
            sparse.next_position.unwrap(),
        )
        .unwrap();
    assert_eq!(sparse_end.matches.len(), 1);
    assert!(sparse_end.matches[0].subject.starts_with("entry 0 中文"));
    assert_eq!(sparse_end.next_position, None);
    let eof = repo
        .0
        .search_history(snapshot.clone(), "project", 341)
        .unwrap();
    assert_eq!(eof.scanned, 0);
    assert_eq!(eof.next_position, None);
    let next = repo.git(&[
        "commit-tree",
        &repo.git(&["rev-parse", "HEAD^{tree}"]),
        "-p",
        "HEAD",
        "-m",
        "newly added unique",
    ]);
    repo.git(&["update-ref", "refs/heads/main", &next]);
    let pinned = repo
        .0
        .search_history(snapshot, "newly added unique", 0)
        .unwrap();
    assert!(pinned.matches.is_empty());
}

#[test]
fn repository_search_uses_pinned_filter_and_handles_non_page_aligned_positions() {
    let repo = TestRepo::new();
    create_history(&repo, 3);
    let tree = repo.git(&["rev-parse", "HEAD^{tree}"]);
    let remote = repo.git(&["commit-tree", &tree, "-m", "unique remote summary"]);
    repo.git(&["update-ref", "refs/remotes/origin/side", &remote]);
    let local = repo
        .0
        .load_history(
            None,
            Some(HistoryFilter {
                scope: HistoryScope::Current,
                show_remotes: false,
            }),
        )
        .unwrap();
    assert!(repo
        .0
        .search_history(local.cursor.clone(), "unique remote", 0)
        .unwrap()
        .matches
        .is_empty());
    let offset = repo.0.search_history(local.cursor, "project", 1).unwrap();
    assert_eq!(offset.scanned, 2);
    assert_eq!(offset.matches.len(), 2);
    let all = repo.0.load_history(None, None).unwrap();
    let found = repo
        .0
        .search_history(all.cursor, "unique remote", 0)
        .unwrap();
    assert_eq!(found.matches.len(), 1);
    assert_eq!(found.matches[0].oid, remote);
}

#[test]
fn repository_search_validates_query_cursor_position_and_empty_history() {
    let repo = TestRepo::new();
    let snapshot = repo.0.load_history(None, None).unwrap().cursor;
    let empty = repo.0.search_history(snapshot.clone(), "query", 0).unwrap();
    assert!(empty.matches.is_empty());
    assert_eq!(empty.scanned, 0);
    assert_eq!(empty.next_position, None);
    for query in ["", "  ", &"中".repeat(513)] {
        assert!(repo.0.search_history(snapshot.clone(), query, 0).is_err());
    }
    assert!(repo
        .0
        .search_history(snapshot.clone(), "x", MAX_SEARCH_POSITION + 1)
        .is_err());
    assert!(repo.0.search_history(snapshot.clone(), "x", 1).is_err());
    let mut invalid = snapshot.clone();
    invalid.offset = 1;
    assert!(repo.0.search_history(invalid, "x", 0).is_err());
    let mut expired = snapshot.clone();
    expired.graph_layout = None;
    assert!(repo
        .0
        .search_history(expired, "x", 0)
        .unwrap_err()
        .contains("HISTORY_SNAPSHOT_EXPIRED"));
    let mut lost_object = snapshot;
    lost_object.tips = vec!["f".repeat(40)];
    assert!(repo
        .0
        .search_history(lost_object, "x", 0)
        .unwrap_err()
        .contains("HISTORY_SNAPSHOT_EXPIRED"));
}

#[test]
fn bounded_search_runner_reports_timeout_output_overflow_and_git_failure() {
    let mut timeout = Command::new("/bin/sleep");
    timeout.arg("2");
    let start = Instant::now();
    assert!(
        run_search(&mut timeout, &[], Duration::from_millis(20), 1024)
            .unwrap_err()
            .contains("timed out")
    );
    assert!(start.elapsed() < Duration::from_secs(1));
    let mut oversized = Command::new("/usr/bin/printf");
    oversized.arg("abcdefghijklmnopqrstuvwxyz");
    assert!(run_search(&mut oversized, &[], SEARCH_TIMEOUT, 8)
        .unwrap_err()
        .contains("exceeds"));
    let mut oversized_errors = Command::new("/bin/sh");
    oversized_errors.args(["-c", "exec /usr/bin/yes error >&2"]);
    assert!(run_search(&mut oversized_errors, &[], SEARCH_TIMEOUT, 1024)
        .unwrap_err()
        .contains("stream 2 exceeds"));
    let mut failed = Command::new("/usr/bin/false");
    assert!(!run_search(&mut failed, &[], SEARCH_TIMEOUT, 1024)
        .unwrap()
        .status
        .success());
}
