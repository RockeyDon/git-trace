use super::context::{resolve, validate_target};
use super::runner::{git, quiet, Progress};
use super::types::{Context, OperationKind, OperationRequest, OperationState, TargetKind};
use crate::repository::Repository;

pub fn execute(
    repo: &Repository,
    request: &OperationRequest,
    context: &Context,
    progress: &Progress,
) -> Result<String, String> {
    match request.kind {
        OperationKind::Continue | OperationKind::Abort => recover(repo, request, context, progress),
        OperationKind::Merge
        | OperationKind::Rebase
        | OperationKind::Revert
        | OperationKind::Reset => {
            require_ready(context)?;
            let target = request
                .target
                .as_ref()
                .ok_or("Select a target commit or reference.")?;
            if !matches!(
                target.kind,
                TargetKind::LocalBranch
                    | TargetKind::RemoteBranch
                    | TargetKind::Tag
                    | TargetKind::Commit
            ) {
                return Err("This operation requires a commit, branch, or tag target.".to_string());
            }
            let object = validate_target(repo, target)?;
            let commit = resolve(repo, &format!("{object}^{{commit}}"))?;
            match request.kind {
                OperationKind::Merge | OperationKind::Rebase => {
                    if context.current_branch.as_deref() == Some(target.name.as_str()) {
                        return Err("Select a different branch to integrate.".to_string());
                    }
                    if context.head.as_deref() == Some(commit.as_str()) {
                        return Err(
                            "The selected target is already the current commit.".to_string()
                        );
                    }
                    require_clean(repo)?;
                    integrate(repo, request, &commit, progress)
                }
                OperationKind::Revert => {
                    require_clean(repo)?;
                    revert(repo, request, &commit, progress)
                }
                OperationKind::Reset => reset(repo, request, &commit, progress),
                _ => unreachable!(),
            }
        }
        _ => Err("Unsupported integration operation.".to_string()),
    }
}

fn require_ready(context: &Context) -> Result<(), String> {
    if context.state.is_some() {
        return Err("Continue or abort the operation already in progress first.".to_string());
    }
    if context.conflicts {
        return Err("Resolve the existing conflicts first.".to_string());
    }
    if context.current_branch.is_none() {
        return Err("Check out a local branch before this operation.".to_string());
    }
    if context.head.is_none() {
        return Err("This operation requires an existing commit.".to_string());
    }
    Ok(())
}

fn require_clean(repo: &Repository) -> Result<(), String> {
    let status = git(
        repo,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        &quiet(),
    )?;
    if !status.is_empty() {
        return Err(
            "Commit or stash all working tree and index changes before this operation.".to_string(),
        );
    }
    Ok(())
}

fn integrate(
    repo: &Repository,
    request: &OperationRequest,
    commit: &str,
    progress: &Progress,
) -> Result<String, String> {
    let strategy = request.strategy.as_deref().unwrap_or("normal");
    let result = match request.kind {
        OperationKind::Merge => {
            let mode = match strategy {
                "normal" | "merge" => "--ff",
                "no-ff" => "--no-ff",
                "ff-only" => "--ff-only",
                _ => return Err("Invalid merge strategy.".to_string()),
            };
            let default_message = format!(
                "Merge {}",
                request.target.as_ref().expect("validated target").name
            );
            let message = request.message.as_deref().unwrap_or(&default_message);
            if message.trim().is_empty() {
                return Err("A merge commit message cannot be empty.".to_string());
            }
            git(
                repo,
                &[
                    "merge",
                    "--no-overwrite-ignore",
                    mode,
                    "--commit",
                    "--no-autostash",
                    "--no-edit",
                    "--message",
                    message,
                    commit,
                ],
                progress,
            )
        }
        OperationKind::Rebase => {
            if !matches!(strategy, "normal" | "rebase") {
                return Err("Invalid rebase strategy.".to_string());
            }
            protect_ignored_paths(repo, commit)?;
            git(repo, &["rebase", "--no-autostash", commit], progress)
        }
        _ => unreachable!(),
    };
    finish(
        repo,
        result,
        if request.kind == OperationKind::Merge {
            "Merge completed."
        } else {
            "Rebase completed."
        },
    )
}

fn protect_ignored_paths(repo: &Repository, commit: &str) -> Result<(), String> {
    let ignored = git(
        repo,
        &[
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "-z",
        ],
        &quiet(),
    )?;
    if ignored.is_empty() {
        return Ok(());
    }
    let tracked = git(
        repo,
        &["ls-tree", "-r", "--name-only", "-z", commit],
        &quiet(),
    )?;
    for path in ignored
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
    {
        for target in tracked
            .split(|byte| *byte == 0)
            .filter(|path| !path.is_empty())
        {
            if path == target
                || path.starts_with(&[target, b"/"].concat())
                || target.starts_with(&[path, b"/"].concat())
            {
                return Err("An ignored working-tree path would be overwritten by rebase. Move it before retrying.".into());
            }
        }
    }
    Ok(())
}

fn revert(
    repo: &Repository,
    request: &OperationRequest,
    commit: &str,
    progress: &Progress,
) -> Result<String, String> {
    let parents = git(
        repo,
        &["rev-list", "--parents", "--max-count=1", commit],
        &quiet(),
    )?;
    let parent_count = String::from_utf8_lossy(&parents)
        .split_whitespace()
        .count()
        .saturating_sub(1);
    let mut arguments = vec!["revert", "--no-edit"];
    let mainline;
    if parent_count > 1 {
        let parent = request
            .mainline
            .ok_or("Select a mainline parent before reverting a merge commit.")?;
        if parent == 0 || parent as usize > parent_count {
            return Err("The selected mainline parent does not exist.".to_string());
        }
        mainline = parent.to_string();
        arguments.extend(["--mainline", mainline.as_str()]);
    } else if request.mainline.is_some() {
        return Err("A mainline parent can only be selected for a merge commit.".to_string());
    }
    arguments.push(commit);
    finish(
        repo,
        git(repo, &arguments, progress),
        "Revert commit created.",
    )
}

fn reset(
    repo: &Repository,
    request: &OperationRequest,
    commit: &str,
    progress: &Progress,
) -> Result<String, String> {
    let mode = match request.reset_mode.as_deref().unwrap_or("mixed") {
        "soft" => "--soft",
        "mixed" => "--mixed",
        "hard" => "--hard",
        _ => return Err("Invalid reset mode.".to_string()),
    };
    finish(
        repo,
        git(repo, &["reset", mode, commit, "--"], progress),
        "Branch reset completed.",
    )
}

fn recover(
    repo: &Repository,
    request: &OperationRequest,
    context: &Context,
    progress: &Progress,
) -> Result<String, String> {
    let state = context
        .state
        .ok_or("There is no operation to continue or abort.")?;
    let continuing = request.kind == OperationKind::Continue;
    if continuing && context.conflicts {
        return Err("Resolve and stage all conflicts before continuing.".to_string());
    }
    let command = match state {
        OperationState::Merge => "merge",
        OperationState::Rebase => "rebase",
        OperationState::Revert => "revert",
    };
    let action = if continuing { "--continue" } else { "--abort" };
    finish(
        repo,
        git(repo, &[command, action], progress),
        if continuing {
            "Operation continued successfully."
        } else {
            "Operation aborted."
        },
    )
}

fn finish(
    repo: &Repository,
    result: Result<Vec<u8>, String>,
    success: &str,
) -> Result<String, String> {
    result.map(|_| success.to_string()).map_err(|error| {
        // Keep Git's partially completed operation available for explicit resolution or abort.
        let conflicts = git(repo, &["ls-files", "--unmerged", "-z"], &quiet()).is_ok_and(|output| !output.is_empty());
        if conflicts { format!("{error}\nConflicts remain. Resolve and stage the conflicted files, then continue, or abort the operation.") }
        else { error }
    })
}

#[cfg(test)]
mod tests;
