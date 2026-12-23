use super::context::{resolve, validate_branch_name, validate_direct_ref, validate_target};
use super::runner::{git, Progress};
use super::types::{Context, OperationKind, OperationRequest, TargetKind};
use crate::repository::Repository;

pub(super) fn require_clean(
    repo: &Repository,
    context: &Context,
    progress: &Progress,
) -> Result<(), String> {
    if context.state.is_some() || context.conflicts {
        return Err("Finish or abort the current operation before changing branches or integrating commits.".into());
    }
    if !git(
        repo,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        progress,
    )?
    .is_empty()
    {
        return Err("The working tree has changes. Commit or stash them before continuing.".into());
    }
    Ok(())
}

pub(super) fn short_local<'a>(repo: &Repository, name: &'a str) -> Result<&'a str, String> {
    let short = name.strip_prefix("refs/heads/").unwrap_or(name);
    validate_branch_name(repo, short)?;
    git(
        repo,
        &["check-ref-format", &format!("refs/heads/{short}")],
        &super::runner::quiet(),
    )?;
    Ok(short)
}

pub(super) fn local_branch(
    repo: &Repository,
    request: &OperationRequest,
    context: &Context,
) -> Result<String, String> {
    let name = request
        .branch
        .as_deref()
        .or_else(|| {
            request
                .target
                .as_ref()
                .filter(|target| target.kind == TargetKind::LocalBranch)
                .map(|target| target.name.as_str())
        })
        .or(context.current_branch.as_deref())
        .ok_or("Select a local branch.")?;
    let short = short_local(repo, name)?;
    let full = format!("refs/heads/{short}");
    validate_direct_ref(repo, &full)?;
    let branch = context
        .branches
        .iter()
        .find(|branch| branch.name == full)
        .ok_or("The selected local branch no longer exists.")?;
    if resolve(repo, &full)? != branch.oid {
        return Err("The selected branch changed. Refresh and try again.".into());
    }
    if let Some(target) = request
        .target
        .as_ref()
        .filter(|target| target.kind == TargetKind::LocalBranch && target.name == full)
    {
        validate_target(repo, target)?;
    }
    Ok(full)
}

fn available(context: &Context, branch: &str) -> Result<(), String> {
    if context.current_branch.as_deref() != Some(branch)
        && context
            .branches
            .iter()
            .any(|entry| entry.name == branch && entry.worktree.is_some())
    {
        return Err("The branch is checked out in another worktree.".into());
    }
    Ok(())
}

pub(super) fn checkout_local(
    repo: &Repository,
    branch: &str,
    context: &Context,
    progress: &Progress,
) -> Result<(), String> {
    require_clean(repo, context, progress)?;
    available(context, branch)?;
    let short = short_local(repo, branch)?;
    validate_direct_ref(repo, branch)?;
    git(
        repo,
        &[
            "checkout",
            "--no-overwrite-ignore",
            "--no-guess",
            short,
            "--",
        ],
        progress,
    )?;
    Ok(())
}

fn checkout_tracking(
    repo: &Repository,
    branch: &str,
    oid: &str,
    upstream: &str,
    progress: &Progress,
) -> Result<(), String> {
    git(
        repo,
        &[
            "checkout",
            "--no-overwrite-ignore",
            "--no-track",
            "-b",
            branch,
            oid,
            "--",
        ],
        progress,
    )?;
    git(
        repo,
        &["branch", "--set-upstream-to", upstream, branch],
        progress,
    )
    .map_err(|error| {
        format!("Created and checked out {branch}, but setting its upstream failed. {error}")
    })?;
    Ok(())
}

fn checkout(
    repo: &Repository,
    request: &OperationRequest,
    context: &Context,
    progress: &Progress,
) -> Result<String, String> {
    require_clean(repo, context, progress)?;
    let target = request.target.as_ref().ok_or("Select a checkout target.")?;
    if !matches!(
        target.kind,
        TargetKind::LocalBranch | TargetKind::RemoteBranch | TargetKind::Tag | TargetKind::Commit
    ) {
        return Err("This target cannot be checked out.".into());
    }
    let oid = validate_target(repo, target)?;
    if request.strategy.as_deref() == Some("detach") {
        if request.new_branch.is_some() || request.branch.is_some() {
            return Err("Detached checkout cannot also select a local branch.".into());
        }
        git(
            repo,
            &["checkout", "--no-overwrite-ignore", "--detach", &oid, "--"],
            progress,
        )?;
        return Ok(format!("Checked out {oid} with detached HEAD."));
    }
    if let Some(new_branch) = request.new_branch.as_deref() {
        let short = short_local(repo, new_branch)?;
        if target.kind == TargetKind::RemoteBranch
            && (request.strategy.as_deref() != Some("new") || request.set_upstream)
        {
            super::remotes::remote_target(request, context)?;
            checkout_tracking(repo, short, &oid, &target.name, progress)?;
        } else {
            git(
                repo,
                &[
                    "checkout",
                    "--no-overwrite-ignore",
                    "--no-track",
                    "-b",
                    short,
                    &oid,
                    "--",
                ],
                progress,
            )?;
        }
        return Ok(format!("Created and checked out {short}."));
    }
    if let Some(branch) = request.branch.as_deref() {
        let full = format!("refs/heads/{}", short_local(repo, branch)?);
        if !context.branches.iter().any(|entry| entry.name == full) {
            return Err("The selected local branch does not exist.".into());
        }
        checkout_local(repo, &full, context, progress)?;
        return Ok(format!("Checked out {full}."));
    }
    match target.kind {
        TargetKind::LocalBranch => {
            checkout_local(repo, &target.name, context, progress)?;
            Ok(format!("Checked out {}.", target.name))
        }
        TargetKind::RemoteBranch => {
            let (_, branch) = super::remotes::remote_target(request, context)?;
            let short = short_local(repo, &branch)?;
            checkout_tracking(repo, short, &oid, &target.name, progress)?;
            Ok(format!("Created tracking branch {short}."))
        }
        _ => {
            git(
                repo,
                &["checkout", "--no-overwrite-ignore", "--detach", &oid, "--"],
                progress,
            )?;
            Ok(format!("Checked out {oid} with detached HEAD."))
        }
    }
}

pub(super) fn integrate(
    repo: &Repository,
    oid: &str,
    strategy: &str,
    progress: &Progress,
) -> Result<(), String> {
    match strategy {
        "ff-only" => git(
            repo,
            &[
                "-c",
                "merge.autostash=false",
                "merge",
                "--no-overwrite-ignore",
                "--ff-only",
                "--no-edit",
                oid,
            ],
            progress,
        )?,
        "merge" => git(
            repo,
            &[
                "-c",
                "merge.autostash=false",
                "merge",
                "--no-overwrite-ignore",
                "--no-edit",
                oid,
            ],
            progress,
        )?,
        "rebase" => git(
            repo,
            &[
                "-c",
                "rebase.autoStash=false",
                "rebase",
                "--no-autostash",
                oid,
            ],
            progress,
        )?,
        _ => return Err("Choose ff-only, merge, or rebase as the integration strategy.".into()),
    };
    Ok(())
}

pub fn execute(
    repo: &Repository,
    request: &OperationRequest,
    context: &Context,
    progress: &Progress,
) -> Result<String, String> {
    match request.kind {
        OperationKind::Checkout => checkout(repo, request, context, progress),
        OperationKind::Track => {
            let branch = local_branch(repo, request, context)?;
            available(context, &branch)?;
            let short = short_local(repo, &branch)?;
            if let Some(target) = request
                .target
                .as_ref()
                .filter(|target| target.kind == TargetKind::RemoteBranch)
            {
                validate_target(repo, target)?;
                super::remotes::remote_target(request, context)?;
                git(
                    repo,
                    &["branch", "--set-upstream-to", &target.name, short],
                    progress,
                )?;
            } else if request.remote.is_some() || request.remote_branch.is_some() {
                let remote = super::remotes::selected_remote(request, context)?;
                let remote_branch = request
                    .remote_branch
                    .as_deref()
                    .ok_or("Select an upstream remote branch.")?;
                let remote_branch = short_local(repo, remote_branch)?;
                let upstream = format!("refs/remotes/{remote}/{remote_branch}");
                validate_direct_ref(repo, &upstream)?;
                if !context
                    .branches
                    .iter()
                    .any(|branch| branch.name == upstream)
                {
                    return Err("The upstream remote branch does not exist. Fetch it first.".into());
                }
                git(
                    repo,
                    &["branch", "--set-upstream-to", &upstream, short],
                    progress,
                )?;
            } else {
                git(repo, &["branch", "--unset-upstream", short], progress)?;
            }
            Ok(format!("Updated upstream for {short}."))
        }
        OperationKind::Rename => {
            let branch = local_branch(repo, request, context)?;
            available(context, &branch)?;
            let old = short_local(repo, &branch)?;
            let new = short_local(
                repo,
                request
                    .new_branch
                    .as_deref()
                    .ok_or("Enter the new branch name.")?,
            )?;
            git(repo, &["branch", "-m", old, new], progress)?;
            Ok(format!("Renamed {old} to {new}."))
        }
        OperationKind::DeleteBranch => {
            let branch = local_branch(repo, request, context)?;
            if context.current_branch.as_deref() == Some(&branch) {
                return Err("The current branch cannot be deleted.".into());
            }
            available(context, &branch)?;
            let short = short_local(repo, &branch)?;
            git(
                repo,
                &[
                    "branch",
                    if request.force { "-D" } else { "-d" },
                    "--",
                    short,
                ],
                progress,
            )?;
            Ok(format!("Deleted local branch {short}."))
        }
        OperationKind::CreateTag => {
            let name = request
                .new_branch
                .as_deref()
                .or(request.branch.as_deref())
                .ok_or("Enter the tag name.")?;
            if name.starts_with('-') {
                return Err("Invalid tag name.".into());
            }
            git(
                repo,
                &["check-ref-format", &format!("refs/tags/{name}")],
                progress,
            )?;
            let target = request
                .target
                .as_ref()
                .ok_or("Select a commit for the tag.")?;
            if !matches!(
                target.kind,
                TargetKind::Commit
                    | TargetKind::LocalBranch
                    | TargetKind::RemoteBranch
                    | TargetKind::Tag
            ) {
                return Err("This target cannot be tagged.".into());
            }
            let oid = validate_target(repo, target)?;
            if request.annotated {
                let message = request
                    .message
                    .as_deref()
                    .filter(|value| !value.trim().is_empty())
                    .ok_or("Enter an annotated tag message.")?;
                git(
                    repo,
                    &[
                        "-c",
                        "tag.gpgSign=false",
                        "tag",
                        "-a",
                        "-m",
                        message,
                        "--",
                        name,
                        &oid,
                    ],
                    progress,
                )?;
            } else {
                git(
                    repo,
                    &["-c", "tag.gpgSign=false", "tag", "--", name, &oid],
                    progress,
                )?;
            }
            Ok(format!("Created local tag {name}."))
        }
        OperationKind::DeleteTag => {
            let target = request
                .target
                .as_ref()
                .filter(|target| target.kind == TargetKind::Tag)
                .ok_or("Select a tag to delete.")?;
            let tag_object = resolve(repo, &target.name)?;
            validate_target(repo, target)?;
            if request.remote.is_some() {
                super::remotes::delete_tag(repo, request, context, progress)?;
            }
            let name = target
                .name
                .strip_prefix("refs/tags/")
                .ok_or("Select a full tag reference.")?;
            git(
                repo,
                &["update-ref", "--no-deref", "-d", &target.name, &tag_object],
                progress,
            )?;
            Ok(format!("Deleted local tag {name}."))
        }
        _ => Err("Unsupported branch operation.".into()),
    }
}

#[cfg(test)]
#[path = "branches/tests.rs"]
pub(super) mod tests;
