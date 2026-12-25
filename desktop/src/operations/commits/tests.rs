use super::*;
use crate::identity::{confirm, IdentityStore};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::time::{Duration, Instant};

struct Fixture {
    directory: PathBuf,
    repo: Repository,
    state: Arc<OperationsState>,
    files: FileStatusState,
}

impl Fixture {
    fn new() -> Self {
        let directory =
            std::env::temp_dir().join(format!("gittrace-commit-{}", uuid::Uuid::new_v4()));
        let root = directory.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        let repo = Repository { root };
        let git = |args: &[&str]| runner::git(&repo, args, &runner::quiet()).unwrap();
        git(&["init", "-q", "--initial-branch=main"]);
        git(&["config", "user.name", "Commit Tester"]);
        git(&["config", "user.email", "commit@example.invalid"]);
        git(&["config", "commit.gpgsign", "false"]);
        git(&["config", "core.hooksPath", ".git/hooks"]);
        let identities = IdentityStore::new(directory.join("identities.json"));
        confirm(&repo, &identities, None).unwrap();
        let state = Arc::new(
            OperationsState::for_repository(&repo)
                .unwrap()
                .with_identity(identities),
        );
        Self {
            directory,
            repo,
            state,
            files: FileStatusState::default(),
        }
    }

    fn git(&self, args: &[&str]) -> String {
        String::from_utf8(runner::git(&self.repo, args, &runner::quiet()).unwrap())
            .unwrap()
            .trim()
            .into()
    }

    fn stage(&self, text: &str) {
        std::fs::write(self.repo.root.join("file"), text).unwrap();
        self.git(&["add", "file"]);
    }

    fn prepared(&self, message: &str) -> (super::super::types::Context, OperationRequest) {
        let status = serde_json::to_value(self.files.load(&self.repo).unwrap()).unwrap();
        let context = self.state.context(&self.repo).unwrap();
        let request = serde_json::from_value(serde_json::json!({
            "kind":"commit", "message":message,
            "identityRevision":context.identity.as_ref().unwrap().revision,
            "statusSnapshot":status["snapshotId"],
        }))
        .unwrap();
        (context, request)
    }

    fn execute(&self, message: &str) -> OperationResult {
        let (context, request) = self.prepared(message);
        self.state
            .execute_with_files(
                &self.repo,
                &context.token,
                &request,
                &runner::quiet(),
                &self.files,
            )
            .unwrap()
    }

    fn hook(&self, name: &str, text: &str) {
        let path = self.repo.root.join(".git/hooks").join(name);
        std::fs::write(&path, format!("#!/bin/sh\n{text}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.directory);
    }
}

#[test]
fn root_commit_preserves_multiline_message_and_commits_only_staged_content() {
    let fixture = Fixture::new();
    fixture.stage("staged content\n");
    std::fs::write(fixture.repo.root.join("file"), "unstaged content\n").unwrap();
    std::fs::write(fixture.repo.root.join("untracked"), "untracked\n").unwrap();
    let result = fixture.execute("Subject 主题\n\nDetailed body\nsecond line");
    assert!(result.success, "{}", result.message);
    assert_eq!(
        result.commit_oid.as_deref(),
        Some(fixture.git(&["rev-parse", "HEAD"]).as_str())
    );
    assert_eq!(fixture.git(&["show", "HEAD:file"]), "staged content");
    assert_eq!(
        fixture.git(&["log", "-1", "--format=%B"]),
        "Subject 主题\n\nDetailed body\nsecond line"
    );
    assert_eq!(
        fixture.git(&["log", "-1", "--format=%an <%ae>|%cn <%ce>"]),
        "Commit Tester <commit@example.invalid>|Commit Tester <commit@example.invalid>"
    );
    assert_eq!(fixture.git(&["diff", "--name-only"]), "file");
    assert!(fixture
        .git(&["status", "--porcelain"])
        .contains("?? untracked"));
}

#[test]
fn normal_commit_supports_detached_head_and_repeated_token_never_recommits() {
    let fixture = Fixture::new();
    fixture.stage("base\n");
    assert!(fixture.execute("base").success);
    fixture.git(&["checkout", "--detach", "-q"]);
    fixture.stage("second\n");
    let (context, request) = fixture.prepared("detached");
    assert!(context.current_branch.is_none());
    let first = fixture
        .state
        .execute_with_files(
            &fixture.repo,
            &context.token,
            &request,
            &runner::quiet(),
            &fixture.files,
        )
        .unwrap();
    assert!(first.success, "{}", first.message);
    let repeated = fixture
        .state
        .execute_with_files(
            &fixture.repo,
            &context.token,
            &request,
            &runner::quiet(),
            &fixture.files,
        )
        .unwrap();
    assert!(!repeated.success);
    assert_eq!(repeated.stale, Some(true));
    assert_eq!(fixture.git(&["rev-list", "--count", "HEAD"]), "2");
}

#[test]
fn empty_message_and_missing_staged_content_are_rejected() {
    let fixture = Fixture::new();
    assert!(fixture.execute("message").message.contains("没有已暂存"));
    fixture.stage("file\n");
    assert!(fixture.execute(" \n\t").message.contains("提交说明"));
    assert!(head(&fixture.repo).unwrap().is_none());
}

#[test]
fn displayed_status_and_identity_revisions_are_checked_even_with_fresh_context() {
    let fixture = Fixture::new();
    fixture.stage("first staged\n");
    let (_, request) = fixture.prepared("first");
    fixture.stage("second staged\n");
    let fresh = fixture.state.context(&fixture.repo).unwrap();
    let result = fixture
        .state
        .execute_with_files(
            &fixture.repo,
            &fresh.token,
            &request,
            &runner::quiet(),
            &fixture.files,
        )
        .unwrap();
    assert!(!result.success);
    assert!(
        result.message.contains("文件状态已变化"),
        "{}",
        result.message
    );
    let (_, mut request) = fixture.prepared("second");
    request.identity_revision = Some("stale identity".into());
    let fresh = fixture.state.context(&fixture.repo).unwrap();
    let result = fixture
        .state
        .execute_with_files(
            &fixture.repo,
            &fresh.token,
            &request,
            &runner::quiet(),
            &fixture.files,
        )
        .unwrap();
    assert!(!result.success);
    assert!(result.message.contains("提交身份已变化"));
    assert!(head(&fixture.repo).unwrap().is_none());
}

#[test]
fn active_operation_and_conflicts_require_recovery_flow() {
    let fixture = Fixture::new();
    fixture.stage("base\n");
    assert!(fixture.execute("base").success);
    fixture.stage("new\n");
    std::fs::write(
        fixture.repo.root.join(".git/MERGE_HEAD"),
        fixture.git(&["rev-parse", "HEAD"]),
    )
    .unwrap();
    let result = fixture.execute("must not merge");
    assert!(!result.success);
    assert!(result.message.contains("继续或中止"));
    std::fs::remove_file(fixture.repo.root.join(".git/MERGE_HEAD")).unwrap();
    let oid = fixture.git(&["rev-parse", "HEAD:file"]);
    fixture.git(&["update-index", "--force-remove", "file"]);
    let input = format!("100644 {oid} 1\tfile\n100644 {oid} 2\tfile\n100644 {oid} 3\tfile\n");
    runner::run(
        &fixture.repo,
        &["update-index".into(), "--index-info".into()],
        Some(input.as_bytes()),
        &runner::quiet(),
    )
    .unwrap();
    let result = fixture.execute("must not commit conflicts");
    assert!(!result.success);
    assert!(result.message.contains("冲突"));
}

#[test]
fn hooks_run_and_precommit_refusal_leaves_draft_retryable() {
    let fixture = Fixture::new();
    fixture.stage("base\n");
    fixture.hook("pre-commit", "echo 'hook refused' >&2\nexit 1");
    let result = fixture.execute("rejected message");
    assert!(!result.success);
    assert!(result.commit_oid.is_none());
    assert_ne!(result.commit_outcome_uncertain, Some(true));
    assert!(result.message.contains("hook refused"));
    assert!(head(&fixture.repo).unwrap().is_none());
}

#[test]
fn postcommit_cancellation_reports_created_commit_without_duplicate_retry() {
    let fixture = Fixture::new();
    fixture.stage("base\n");
    fixture.hook(
        "post-commit",
        &[
            "printf 'CREATED_' >&2",
            "attempt=0",
            "while [ ! -f .git/progress-observed ] && [ \"$attempt\" -lt 500 ]; do",
            "  sleep 0.01",
            "  attempt=$((attempt + 1))",
            "done",
            "[ -f .git/progress-observed ] || exit 1",
            "printf 'COMMIT_WAITING\\n' >&2",
            "sleep 30",
        ]
        .join("\n"),
    );
    let (context, request) = fixture.prepared("created before cancellation");
    let state = fixture.state.clone();
    let token = context.token.clone();
    let observed = fixture.repo.root.join(".git/progress-observed");
    let diagnostics = std::sync::Mutex::new(String::new());
    let cancellation_accepted = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let accepted = cancellation_accepted.clone();
    let progress: Progress = Arc::new(move |message| {
        let mut diagnostics = diagnostics.lock().unwrap();
        diagnostics.push_str(&message);
        if diagnostics.contains("CREATED_") {
            std::fs::write(&observed, "observed").unwrap();
        }
        if diagnostics.contains("CREATED_COMMIT_WAITING") {
            accepted.store(
                state.cancel(&token).unwrap(),
                std::sync::atomic::Ordering::SeqCst,
            );
        }
    });
    let started = Instant::now();
    let result = fixture
        .state
        .execute_with_files(
            &fixture.repo,
            &context.token,
            &request,
            &progress,
            &fixture.files,
        )
        .unwrap();
    assert!(cancellation_accepted.load(std::sync::atomic::Ordering::SeqCst));
    assert!(started.elapsed() < Duration::from_secs(10));
    assert!(result.success, "{}", result.message);
    assert!(result.commit_oid.is_some());
    assert!(result.message.contains("后续处理未完成"));
    assert_eq!(fixture.git(&["rev-list", "--count", "HEAD"]), "1");
}

#[test]
fn committed_result_survives_repository_refresh_failure() {
    let fixture = Fixture::new();
    fixture.stage("base\n");
    fixture.hook("post-commit", "rm .git/index\nmkdir .git/index");
    let result = fixture.execute("created before refresh failure");
    assert!(result.success, "{}", result.message);
    assert!(result.commit_oid.is_some());
    assert!(result.message.contains("刷新仓库状态失败"));
}

#[test]
fn successful_commit_with_reflog_disabled_returns_actual_oid() {
    let fixture = Fixture::new();
    fixture.git(&["config", "core.logAllRefUpdates", "false"]);
    fixture.stage("base\n");
    let result = fixture.execute("without reflog");
    assert!(result.success, "{}", result.message);
    assert_eq!(result.commit_oid, head(&fixture.repo).unwrap());
    assert_ne!(result.commit_outcome_uncertain, Some(true));
}

#[test]
fn changed_index_or_head_invalidates_original_operation_token() {
    let fixture = Fixture::new();
    fixture.stage("base\n");
    assert!(fixture.execute("base").success);
    fixture.stage("next\n");
    let (context, request) = fixture.prepared("stale index");
    fixture.stage("new index same path and status\n");
    let result = fixture
        .state
        .execute_with_files(
            &fixture.repo,
            &context.token,
            &request,
            &runner::quiet(),
            &fixture.files,
        )
        .unwrap();
    assert_eq!(result.stale, Some(true));
    assert!(result.commit_oid.is_none());
    let (context, request) = fixture.prepared("stale head");
    fixture.git(&["commit", "-qm", "external commit"]);
    let result = fixture
        .state
        .execute_with_files(
            &fixture.repo,
            &context.token,
            &request,
            &runner::quiet(),
            &fixture.files,
        )
        .unwrap();
    assert_eq!(result.stale, Some(true));
    assert_eq!(
        fixture.git(&["log", "-1", "--format=%s"]),
        "external commit"
    );
}

#[test]
fn commit_process_pins_validated_identity_when_hook_changes_repository_config() {
    let fixture = Fixture::new();
    fixture.stage("base\n");
    let hook = [
        "git config user.name Changed",
        "git config user.email changed@example.invalid",
        "printf '%s|%s|%s|%s' \"$GIT_AUTHOR_NAME\" \"$GIT_AUTHOR_EMAIL\" \"$GIT_COMMITTER_NAME\" \"$GIT_COMMITTER_EMAIL\" > identity-env",
    ].join("\n");
    fixture.hook("pre-commit", &hook);
    let result = fixture.execute("pinned identity");
    assert!(result.success, "{}", result.message);
    assert_eq!(
        std::fs::read_to_string(fixture.repo.root.join("identity-env")).unwrap(),
        "Commit Tester|commit@example.invalid|Commit Tester|commit@example.invalid"
    );
    assert_eq!(
        fixture.git(&["log", "-1", "--format=%an <%ae>|%cn <%ce>"]),
        "Commit Tester <commit@example.invalid>|Commit Tester <commit@example.invalid>"
    );
    assert!(result.context.identity.is_none());
    assert!(result.context.identity_issue.is_some());
}
