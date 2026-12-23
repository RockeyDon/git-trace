use super::super::branches::tests::Fixture;
use super::super::runner::quiet;
use super::*;
use std::process::Command;

fn remote_git(path: &str, args: &[&str]) -> String {
    let output = Command::new("/usr/bin/git")
        .arg("--git-dir")
        .arg(path)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().into()
}

#[test]
fn fetch_push_force_tracking_and_delete_server_branch() {
    let fixture = Fixture::new();
    let bare = fixture.bare();
    fixture.git(&["branch", "topic"]);
    let mut request = fixture.request("push", Some(("localBranch", "refs/heads/topic")));
    request.remote = Some("origin".into());
    request.remote_branch = Some("published".into());
    request.set_upstream = true;
    execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    assert_eq!(
        remote_git(&bare, &["rev-parse", "refs/heads/published"]),
        fixture.git(&["rev-parse", "topic"])
    );
    assert_eq!(
        fixture.git(&["config", "branch.topic.merge"]),
        "refs/heads/published"
    );
    fixture.commit("new tip");
    fixture.git(&["push", "origin", "main:published"]);
    assert!(execute(&fixture.repo, &request, &fixture.context(), &quiet()).is_err());
    request.force = true;
    execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    assert_eq!(
        remote_git(&bare, &["rev-parse", "refs/heads/published"]),
        fixture.git(&["rev-parse", "topic"])
    );
    remote_git(
        &bare,
        &[
            "update-ref",
            "refs/tags/remote-tag",
            &fixture.git(&["rev-parse", "topic"]),
        ],
    );
    fixture.git(&["config", "remote.origin.skipFetchAll", "true"]);
    fixture.git(&["config", "remote.origin.prune", "true"]);
    fixture.git(&[
        "update-ref",
        "refs/remotes/origin/keep-stale",
        &fixture.git(&["rev-parse", "topic"]),
    ]);
    let request = fixture.request("fetch", None);
    execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    assert_eq!(
        fixture.git(&["rev-parse", "remote-tag"]),
        fixture.git(&["rev-parse", "topic"])
    );
    assert!(!fixture
        .git(&["for-each-ref", "refs/remotes/origin/keep-stale"])
        .is_empty());
    let request = fixture.request(
        "deleteRemoteBranch",
        Some(("remoteBranch", "refs/remotes/origin/published")),
    );
    execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    assert!(remote_git(&bare, &["for-each-ref", "refs/heads/published"]).is_empty());
    assert!(fixture
        .git(&["for-each-ref", "refs/remotes/origin/published"])
        .is_empty());
}

#[test]
fn pull_switches_selected_local_and_preserves_failed_integration() {
    let fixture = Fixture::new();
    fixture.bare();
    fixture.git(&["branch", "topic"]);
    fixture.git(&["config", "branch.topic.remote", "origin"]);
    fixture.git(&["config", "branch.topic.merge", "refs/heads/main"]);
    fixture.commit("remote update");
    fixture.git(&["push", "origin", "main"]);
    fixture.git(&["checkout", "-b", "unrelated"]);
    let request = fixture.request("pull", Some(("localBranch", "refs/heads/topic")));
    execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    assert_eq!(fixture.git(&["branch", "--show-current"]), "topic");
    assert_eq!(
        fixture.git(&["rev-parse", "HEAD"]),
        fixture.git(&["rev-parse", "refs/remotes/origin/main"])
    );
    fixture.commit("local divergence");
    fixture.git(&["checkout", "main"]);
    fixture.commit("server divergence");
    fixture.git(&["push", "origin", "main"]);
    fixture.git(&["checkout", "unrelated"]);
    let request = fixture.request("pull", Some(("localBranch", "refs/heads/topic")));
    let error = execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap_err();
    assert!(error.contains("Fetch succeeded"), "{error}");
    assert_eq!(fixture.git(&["branch", "--show-current"]), "topic");
    assert!(fixture
        .git(&["for-each-ref", "refs/gittrace/pull/"])
        .is_empty());
    assert_eq!(
        fixture.git(&["log", "-1", "--format=%s"]),
        "local divergence"
    );
}

#[test]
fn remote_pull_keeps_upstream_and_tag_delete_is_explicit() {
    let fixture = Fixture::new();
    let bare = fixture.bare();
    fixture.git(&["tag", "release"]);
    fixture.git(&["push", "origin", "refs/tags/release"]);
    let mut request = fixture.request("deleteTag", Some(("tag", "refs/tags/release")));
    super::super::branches::execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    assert!(!remote_git(&bare, &["for-each-ref", "refs/tags/release"]).is_empty());
    fixture.git(&["fetch", "--tags", "origin"]);
    request.remote = Some("origin".into());
    super::super::branches::execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    assert!(remote_git(&bare, &["for-each-ref", "refs/tags/release"]).is_empty());
    assert!(fixture
        .git(&["for-each-ref", "refs/tags/release"])
        .is_empty());
    fixture.git(&["checkout", "-b", "local"]);
    let request = fixture.request("pull", Some(("remoteBranch", "refs/remotes/origin/main")));
    execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap();
    assert!(fixture
        .git(&["config", "--get-regexp", "^branch\\."])
        .lines()
        .all(|line| !line.starts_with("branch.local.")));
}

#[test]
fn deletion_lease_rejects_unfetched_server_changes() {
    let fixture = Fixture::new();
    let bare = fixture.bare();
    fixture.git(&["push", "origin", "main:delete-me"]);
    let request = fixture.request(
        "deleteRemoteBranch",
        Some(("remoteBranch", "refs/remotes/origin/delete-me")),
    );
    fixture.commit("unfetched");
    fixture.git(&["push", "origin", "main"]);
    remote_git(
        &bare,
        &[
            "update-ref",
            "refs/heads/delete-me",
            &fixture.git(&["rev-parse", "main"]),
        ],
    );
    assert!(execute(&fixture.repo, &request, &fixture.context(), &quiet()).is_err());
    assert!(!remote_git(&bare, &["for-each-ref", "refs/heads/delete-me"]).is_empty());
    assert!(!fixture
        .git(&["for-each-ref", "refs/remotes/origin/delete-me"])
        .is_empty());
}

#[test]
fn force_push_lease_rejects_server_change_during_push() {
    use std::os::unix::fs::PermissionsExt;
    let fixture = Fixture::new();
    let bare = fixture.bare();
    fixture.git(&["push", "origin", "main:topic"]);
    let base = fixture.git(&["rev-parse", "HEAD"]);
    fixture.commit("concurrent server change");
    let concurrent = fixture.git(&["rev-parse", "HEAD"]);
    // Make the object available to the bare remote without moving the tested destination.
    fixture.git(&["push", "origin", "main:race-object"]);
    fixture.git(&["reset", "--hard", &base]);
    fixture.commit("local force update");
    let hook = fixture.repo.root.join(".git/hooks/pre-push");
    std::fs::write(&hook, format!("#!/bin/sh\n/usr/bin/git --git-dir=\"{bare}\" update-ref refs/heads/topic {concurrent}\n")).unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut request = fixture.request("push", Some(("localBranch", "refs/heads/main")));
    request.remote = Some("origin".into());
    request.remote_branch = Some("topic".into());
    request.force = true;
    assert!(execute(&fixture.repo, &request, &fixture.context(), &quiet()).is_err());
    assert_eq!(
        remote_git(&bare, &["rev-parse", "refs/heads/topic"]),
        concurrent
    );
}

#[test]
fn force_push_rejects_remote_changes_since_confirmation() {
    let fixture = Fixture::new();
    let bare = fixture.bare();
    fixture.git(&["push", "origin", "main:topic"]);
    let base = fixture.git(&["rev-parse", "HEAD"]);
    fixture.commit("server update");
    let server = fixture.git(&["rev-parse", "HEAD"]);
    fixture.git(&["push", "origin", "main:server-object"]);
    fixture.git(&["reset", "--hard", &base]);
    fixture.commit("local force update");
    let mut request = fixture.request("push", Some(("localBranch", "refs/heads/main")));
    request.remote = Some("origin".into());
    request.remote_branch = Some("topic".into());
    request.force = true;
    let confirmed = fixture.context();
    remote_git(&bare, &["update-ref", "refs/heads/topic", &server]);
    assert!(execute(&fixture.repo, &request, &confirmed, &quiet()).is_err());
    assert_eq!(
        remote_git(&bare, &["rev-parse", "refs/heads/topic"]),
        server
    );
    request.remote_branch = Some("unobserved".into());
    assert!(
        execute(&fixture.repo, &request, &fixture.context(), &quiet())
            .unwrap_err()
            .contains("confirmed remote-tracking")
    );
    assert!(remote_git(&bare, &["for-each-ref", "refs/heads/unobserved"]).is_empty());
}

#[test]
fn pull_rechecks_receiver_and_uses_private_fetch_reference() {
    use std::sync::Arc;
    for change in ["branch", "head", "dirty", "fetch-head"] {
        let fixture = Fixture::new();
        fixture.bare();
        let base = fixture.git(&["rev-parse", "HEAD"]);
        fixture.git(&["branch", "topic"]);
        fixture.git(&["branch", "unrelated"]);
        fixture.git(&["config", "branch.topic.remote", "origin"]);
        fixture.git(&["config", "branch.topic.merge", "refs/heads/main"]);
        fixture.commit("server update");
        let server = fixture.git(&["rev-parse", "HEAD"]);
        fixture.git(&["push", "origin", "main"]);
        fixture.git(&["checkout", "topic"]);
        let request = fixture.request("pull", Some(("localBranch", "refs/heads/topic")));
        let path = fixture.repo.root.clone();
        let callback_server = server.clone();
        let callback_base = base.clone();
        let progress: Progress = Arc::new(move |message| {
            if !message.starts_with("Fetched origin/main. Integrating") {
                return;
            }
            let args = match change {
                "branch" => vec!["checkout", "unrelated"],
                "head" => vec!["update-ref", "refs/heads/topic", &callback_server],
                "dirty" => {
                    std::fs::write(path.join("file.txt"), "external edit").unwrap();
                    return;
                }
                "fetch-head" => {
                    std::fs::write(path.join(".git/FETCH_HEAD"), format!("{callback_base}\n"))
                        .unwrap();
                    return;
                }
                _ => unreachable!(),
            };
            let output = Command::new("/usr/bin/git")
                .current_dir(&path)
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        });
        let result = execute(&fixture.repo, &request, &fixture.context(), &progress);
        if change == "fetch-head" {
            result.unwrap();
            assert_eq!(fixture.git(&["rev-parse", "HEAD"]), server);
            assert_eq!(fixture.git(&["rev-parse", "FETCH_HEAD"]), base);
        } else {
            assert!(result.unwrap_err().contains("Fetch succeeded"), "{change}");
            if change == "branch" {
                assert_eq!(fixture.git(&["branch", "--show-current"]), "unrelated");
                assert_eq!(fixture.git(&["rev-parse", "refs/heads/unrelated"]), base);
            }
            if change == "dirty" {
                assert_eq!(
                    std::fs::read_to_string(fixture.repo.root.join("file.txt")).unwrap(),
                    "external edit"
                );
                assert_eq!(fixture.git(&["rev-parse", "HEAD"]), base);
            }
        }
        assert!(
            fixture
                .git(&["for-each-ref", "refs/gittrace/pull/"])
                .is_empty(),
            "{change}"
        );
    }
}

#[test]
fn remote_symbolic_alias_cannot_delete_server_or_referent() {
    let fixture = Fixture::new();
    let bare = fixture.bare();
    fixture.git(&["push", "origin", "main:alias"]);
    fixture.git(&[
        "symbolic-ref",
        "refs/remotes/origin/alias",
        "refs/remotes/origin/main",
    ]);
    let request = fixture.request(
        "deleteRemoteBranch",
        Some(("remoteBranch", "refs/remotes/origin/alias")),
    );
    assert!(
        execute(&fixture.repo, &request, &fixture.context(), &quiet())
            .unwrap_err()
            .contains("symbolic")
    );
    assert!(!remote_git(&bare, &["for-each-ref", "refs/heads/alias"]).is_empty());
    assert!(!fixture
        .git(&["for-each-ref", "refs/remotes/origin/main"])
        .is_empty());
}

#[test]
fn pull_merge_preserves_ignored_untracked_content() {
    let fixture = Fixture::new();
    fixture.bare();
    fixture.git(&["branch", "topic"]);
    fixture.git(&["config", "branch.topic.remote", "origin"]);
    fixture.git(&["config", "branch.topic.merge", "refs/heads/main"]);
    std::fs::write(fixture.repo.root.join("ignored.txt"), "server content").unwrap();
    fixture.git(&["add", "ignored.txt"]);
    fixture.git(&["commit", "-m", "track previously ignored path"]);
    fixture.git(&["push", "origin", "main"]);
    fixture.git(&["checkout", "topic"]);
    std::fs::write(fixture.repo.root.join(".git/info/exclude"), "ignored.txt\n").unwrap();
    std::fs::write(
        fixture.repo.root.join("ignored.txt"),
        "valuable local content",
    )
    .unwrap();
    let request = fixture.request("pull", Some(("localBranch", "refs/heads/topic")));
    let error = execute(&fixture.repo, &request, &fixture.context(), &quiet()).unwrap_err();
    assert!(error.contains("Fetch succeeded"), "{error}");
    assert_eq!(
        std::fs::read_to_string(fixture.repo.root.join("ignored.txt")).unwrap(),
        "valuable local content"
    );
    assert!(fixture
        .git(&["for-each-ref", "refs/gittrace/pull/"])
        .is_empty());
}
