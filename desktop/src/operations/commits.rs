use super::context;
use super::runner::{self, Cancellation, Progress};
use super::types::{OperationRequest, OperationResult};
use super::OperationsState;
use crate::file_status::FileStatusState;
use crate::repository::{checked, run_bounded, Repository};
use std::sync::Arc;

struct Outcome {
    result: Result<String, String>,
    oid: Option<String>,
    uncertain: bool,
}

fn head(repo: &Repository) -> Result<Option<String>, String> {
    let output = run_bounded(
        repo.git()
            .args(["rev-parse", "--verify", "--quiet", "HEAD"]),
        "读取提交结果",
        8192,
    )?;
    if output.status.code() == Some(1) && output.stdout.is_empty() && output.stderr.is_empty() {
        return Ok(None);
    }
    let bytes = checked(output, "读取提交结果")?;
    let oid = String::from_utf8(bytes).map_err(|_| "Git 提交 ID 不是有效 UTF-8。")?;
    let oid = oid.trim();
    if !context::valid_oid(oid) {
        return Err("Git 返回了无效的提交 ID。".into());
    }
    Ok(Some(oid.to_string()))
}

fn recorded_commit(
    repo: &Repository,
    action: &str,
    parent: Option<&str>,
) -> Result<Option<String>, String> {
    let output = run_bounded(
        repo.git()
            .args(["reflog", "show", "-32", "--format=%H%x00%gs", "HEAD"]),
        "确认提交结果",
        64 * 1024,
    )?;
    let bytes = checked(output, "确认提交结果")?;
    let text = String::from_utf8(bytes).map_err(|_| "Git 提交记录不是有效 UTF-8。")?;
    for row in text.lines() {
        let Some((oid, subject)) = row.split_once('\0') else {
            continue;
        };
        let Some(suffix) = subject.strip_prefix(action) else {
            continue;
        };
        if !suffix.starts_with(':') && !suffix.starts_with(" (initial):") {
            continue;
        }
        if !context::valid_oid(oid) {
            return Err("Git 提交记录含无效对象 ID。".into());
        }
        if has_parent(repo, oid, parent)? {
            return Ok(Some(oid.into()));
        }
    }
    Ok(None)
}

fn has_parent(repo: &Repository, oid: &str, parent: Option<&str>) -> Result<bool, String> {
    let output = run_bounded(
        repo.git().args(["rev-list", "--parents", "-1", oid]),
        "校验提交父节点",
        8192,
    )?;
    let parents = checked(output, "校验提交父节点")?;
    let parents = String::from_utf8(parents).map_err(|_| "Git 父提交记录不是有效 UTF-8。")?;
    let fields: Vec<_> = parents.split_whitespace().collect();
    Ok(match parent {
        Some(parent) => fields.len() == 2 && fields[1] == parent,
        None => fields.len() == 1,
    })
}

fn execute(
    repo: &Repository,
    message: &str,
    before: Option<&str>,
    progress: &Progress,
    identity: &crate::identity::IdentitySnapshot,
) -> Outcome {
    let action = format!("gittrace commit {}", uuid::Uuid::new_v4());
    let result = runner::run_commit(repo, message.as_bytes(), progress, &action, identity);
    runner::without_cancellation(|| {
        let after = head(repo);
        let recorded = recorded_commit(repo, &action, before);
        let oid = recorded.ok().flatten().or_else(|| {
            let oid = after.as_ref().ok()?.as_ref()?;
            (result.is_ok() && has_parent(repo, oid, before).unwrap_or(false)).then(|| oid.clone())
        });
        if let Some(oid) = oid {
            let message = match result {
                Ok(_) => format!("已提交 {}。", &oid[..8]),
                Err(error) => format!("已提交 {}，后续处理未完成：{error}", &oid[..8]),
            };
            return Outcome {
                result: Ok(message),
                oid: Some(oid),
                uncertain: false,
            };
        }
        match (result, after) {
            (Err(error), Ok(after)) if after.as_deref() == before => Outcome {
                result: Err(error),
                oid: None,
                uncertain: false,
            },
            (result, after) => {
                let details = result
                    .err()
                    .unwrap_or_else(|| "Git 已报告提交完成。".into());
                let actual = match after {
                    Ok(Some(oid)) => format!("当前 HEAD 为 {oid}。"),
                    Ok(None) => "当前 HEAD 尚无提交。".into(),
                    Err(error) => format!("读取 HEAD 失败：{error}"),
                };
                Outcome {
                    result: Err(format!(
                        "提交结果需要核对，避免重复提交。{details}\n{actual}"
                    )),
                    oid: None,
                    uncertain: true,
                }
            }
        }
    })
}

impl OperationsState {
    pub(super) fn execute_commit(
        &self,
        repo: &Repository,
        request: &OperationRequest,
        before: context::Snapshot,
        files: Option<&FileStatusState>,
        progress: &Progress,
        cancellation: Arc<Cancellation>,
    ) -> Result<OperationResult, String> {
        let ready = || -> Result<(&str, crate::identity::IdentitySnapshot), String> {
            let message = request
                .message
                .as_deref()
                .filter(|message| !message.trim().is_empty())
                .ok_or("请填写提交说明。")?;
            if message.contains('\0') {
                return Err("提交说明不能包含空字符。".into());
            }
            if before.context.state.is_some() {
                return Err("请先继续或中止当前合并、变基或回退操作。".into());
            }
            if before.context.conflicts {
                return Err("存在未解决的冲突，请先解决并暂存。".into());
            }
            let store = self.identity.as_ref().ok_or("提交身份状态未初始化。")?;
            let identity = crate::identity::validate(repo, store)?;
            if request.identity_revision.as_deref() != Some(identity.revision.as_str()) {
                return Err("提交身份已变化，请核对当前姓名和邮箱后重新提交。".into());
            }
            let files = files.ok_or("文件状态未初始化。")?;
            let snapshot = request
                .status_snapshot
                .as_deref()
                .ok_or("请先读取并核对文件状态。")?;
            files.verify_commit_snapshot(repo, snapshot)?;
            Ok((message, identity))
        };
        let outcome = match ready() {
            Ok((message, identity)) => runner::with_cancellation(cancellation, || {
                execute(
                    repo,
                    message,
                    before.context.head.as_deref(),
                    progress,
                    &identity,
                )
            }),
            Err(error) => Outcome {
                result: Err(error),
                oid: None,
                uncertain: false,
            },
        };
        let success = outcome.result.is_ok();
        let mut message = outcome.result.unwrap_or_else(|error| error);
        let refreshed = self.capture(repo).and_then(|after| {
            let changed = before.fingerprint != after.fingerprint;
            self.remember(repo, after).map(|context| (context, changed))
        });
        let (context, changed) = match refreshed {
            Ok(refreshed) => refreshed,
            Err(error) => {
                message.push_str(&format!("\n刷新仓库状态失败：{error}"));
                (before.context, true)
            }
        };
        Ok(OperationResult {
            success,
            message,
            context,
            changed,
            stale: None,
            commit_oid: outcome.oid,
            commit_outcome_uncertain: outcome.uncertain.then_some(true),
        })
    }
}

#[cfg(test)]
mod tests;
