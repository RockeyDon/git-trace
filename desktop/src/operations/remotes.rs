use super::branches::{checkout_local, integrate, local_branch, require_clean, short_local};
use super::context::{capture, resolve, valid_oid, validate_direct_ref, validate_target};
use super::runner::{git, Progress};
use super::types::{Context, OperationKind, OperationRequest, TargetKind};
use crate::repository::Repository;
use std::sync::atomic::{AtomicU64, Ordering};

static FETCH_SEQUENCE: AtomicU64 = AtomicU64::new(0);

pub(super) fn selected_remote<'a>(
    request: &'a OperationRequest,
    context: &'a Context,
) -> Result<&'a str, String> {
    let name = request.remote.as_deref().ok_or("Select a remote.")?;
    if name.starts_with('-') || !context.remotes.iter().any(|remote| remote.name == name) {
        return Err("The selected remote does not exist.".into());
    }
    Ok(name)
}

pub(super) fn remote_target(
    request: &OperationRequest,
    context: &Context,
) -> Result<(String, String), String> {
    let target = request
        .target
        .as_ref()
        .filter(|target| target.kind == TargetKind::RemoteBranch)
        .ok_or("Select a remote branch.")?;
    let name = target
        .name
        .strip_prefix("refs/remotes/")
        .ok_or("Select a full remote branch reference.")?;
    let remote = context
        .remotes
        .iter()
        .filter(|remote| {
            !remote.name.starts_with('-') && name.starts_with(&format!("{}/", remote.name))
        })
        .max_by_key(|remote| remote.name.len())
        .ok_or("The selected branch has no configured remote.")?;
    if request
        .remote
        .as_deref()
        .is_some_and(|selected| selected != remote.name)
    {
        return Err("The remote does not match the selected branch.".into());
    }
    let branch = name[remote.name.len() + 1..].to_string();
    if branch == "HEAD" {
        return Err("Select a remote branch instead of the remote HEAD alias.".into());
    }
    Ok((remote.name.clone(), branch))
}

fn server_oid(
    repo: &Repository,
    remote: &str,
    reference: &str,
    progress: &Progress,
) -> Result<Option<String>, String> {
    let bytes = git(
        repo,
        &["ls-remote", "--refs", "--", remote, reference],
        progress,
    )?;
    let output = String::from_utf8(bytes)
        .map_err(|_| "The remote returned an invalid reference response.")?;
    let mut found = None;
    for line in output.lines() {
        let (oid, name) = line
            .split_once('\t')
            .ok_or("The remote returned an invalid reference response.")?;
        if name != reference || !valid_oid(oid) || found.is_some() {
            return Err("The remote returned an unexpected reference response.".into());
        }
        found = Some(oid.to_string());
    }
    Ok(found)
}

fn fetch_remote(
    repo: &Repository,
    remote: &str,
    branch: &str,
    progress: &Progress,
) -> Result<String, String> {
    let reference = format!("refs/heads/{}", short_local(repo, branch)?);
    let sequence = FETCH_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let time = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_nanos();
    let temporary = format!(
        "refs/gittrace/pull/{}-{time}-{sequence}",
        std::process::id()
    );
    let initial = resolve(repo, "HEAD")?;
    // Reserve the unique ref using compare-and-swap, then fetch into it without touching shared FETCH_HEAD.
    git(
        repo,
        &["update-ref", "--no-deref", &temporary, &initial, ""],
        progress,
    )?;
    let refspec = format!("+{reference}:{temporary}");
    let result = git(
        repo,
        &[
            "-c",
            "fetch.prune=false",
            "-c",
            "fetch.pruneTags=false",
            "fetch",
            "--no-prune",
            "--no-prune-tags",
            "--no-recurse-submodules",
            "--no-tags",
            "--no-write-fetch-head",
            "--",
            remote,
            &refspec,
        ],
        progress,
    )
    .and_then(|_| resolve(repo, &format!("{temporary}^{{commit}}")));
    let cleanup = super::runner::without_cancellation(|| {
        git(
            repo,
            &["update-ref", "--no-deref", "-d", &temporary],
            progress,
        )
    });
    match (result, cleanup) {
        (Ok(oid), Ok(_)) => Ok(oid),
        (Err(error), Ok(_)) => Err(error),
        (Ok(_), Err(error)) => Err(format!(
            "Fetch succeeded, but temporary reference cleanup failed. {error}"
        )),
        (Err(error), Err(cleanup)) => Err(format!(
            "{error} Temporary reference cleanup also failed. {cleanup}"
        )),
    }
}

fn verify_receiver(
    repo: &Repository,
    branch: &str,
    head: &str,
    progress: &Progress,
) -> Result<(), String> {
    let current = capture(repo)?.context;
    if current.current_branch.as_deref() != Some(branch) || current.head.as_deref() != Some(head) {
        return Err(
            "The receiving branch or HEAD changed. Refresh before integrating the fetched commits."
                .into(),
        );
    }
    validate_direct_ref(repo, branch)?;
    require_clean(repo, &current, progress)
}

fn pull(
    repo: &Repository,
    request: &OperationRequest,
    context: &Context,
    progress: &Progress,
) -> Result<String, String> {
    require_clean(repo, context, progress)?;
    let strategy = request.strategy.as_deref().unwrap_or("ff-only");
    if !matches!(strategy, "ff-only" | "merge" | "rebase") {
        return Err("Choose ff-only, merge, or rebase as the pull strategy.".into());
    }
    let mut receiving_branch = context.current_branch.clone();
    let (remote, remote_branch) = if request
        .target
        .as_ref()
        .is_some_and(|target| target.kind == TargetKind::RemoteBranch)
    {
        validate_target(repo, request.target.as_ref().unwrap())?;
        if context.current_branch.is_none() {
            return Err("Check out a local branch before pulling a remote branch.".into());
        }
        remote_target(request, context)?
    } else {
        let branch = local_branch(repo, request, context)?;
        let entry = context
            .branches
            .iter()
            .find(|entry| entry.name == branch)
            .ok_or("Select a local branch.")?;
        let (remote, remote_branch) = if request.remote.is_some() {
            let remote = selected_remote(request, context)?.to_string();
            let remote_branch = request
                .remote_branch
                .clone()
                .or_else(|| {
                    entry
                        .upstream
                        .as_deref()
                        .and_then(|upstream| {
                            upstream.strip_prefix(&format!("refs/remotes/{remote}/"))
                        })
                        .map(str::to_string)
                })
                .ok_or("Select a remote branch to pull.")?;
            (remote, remote_branch)
        } else {
            let short = short_local(repo, &branch)?;
            // Read configured server branch directly, since tracking names can differ under custom fetch refspecs.
            let remote = config(repo, &format!("branch.{short}.remote"), progress)?;
            if remote.starts_with('-') || !context.remotes.iter().any(|entry| entry.name == remote)
            {
                return Err("The branch needs a configured upstream remote.".into());
            }
            let reference = config(repo, &format!("branch.{short}.merge"), progress)?;
            let remote_branch = reference
                .strip_prefix("refs/heads/")
                .ok_or("The upstream must be a server branch.")?
                .to_string();
            (remote, remote_branch)
        };
        short_local(repo, &remote_branch)?;
        if context.current_branch.as_deref() != Some(&branch) {
            checkout_local(repo, &branch, context, progress)?;
        }
        receiving_branch = Some(branch);
        (remote, remote_branch)
    };
    short_local(repo, &remote_branch)?;
    let receiving_branch =
        receiving_branch.ok_or("Check out a local receiving branch before pulling.")?;
    let expected_head = &context
        .branches
        .iter()
        .find(|branch| branch.name == receiving_branch)
        .ok_or("The receiving branch was not present when the operation was confirmed.")?
        .oid;
    verify_receiver(repo, &receiving_branch, expected_head, progress)?;
    let oid = fetch_remote(repo, &remote, &remote_branch, progress)?;
    progress(format!(
        "Fetched {remote}/{remote_branch}. Integrating with {strategy}.\n"
    ));
    verify_receiver(repo, &receiving_branch, expected_head, progress)
        .map_err(|error| format!("Fetch succeeded. Integration was cancelled. {error}"))?;
    integrate(repo, &oid, strategy, progress).map_err(|error| {
        format!("Fetch succeeded. Integration failed and its current state is preserved. {error}")
    })?;
    Ok(format!("Pulled {remote}/{remote_branch} with {strategy}."))
}

fn config(repo: &Repository, key: &str, progress: &Progress) -> Result<String, String> {
    let bytes = git(repo, &["config", "--get", key], progress)?;
    let text =
        String::from_utf8(bytes).map_err(|_| "The upstream configuration is not valid UTF-8.")?;
    let value = text.strip_suffix('\n').unwrap_or(&text);
    if value.is_empty() || value.contains(['\n', '\r', '\0']) {
        return Err("The upstream configuration is invalid.".into());
    }
    Ok(value.to_string())
}

fn push(
    repo: &Repository,
    request: &OperationRequest,
    context: &Context,
    progress: &Progress,
) -> Result<String, String> {
    let branch = local_branch(repo, request, context)?;
    let short = short_local(repo, &branch)?;
    let oid = resolve(repo, &branch)?;
    let remote = selected_remote(request, context)?;
    let destination = short_local(repo, request.remote_branch.as_deref().unwrap_or(short))?;
    let reference = format!("refs/heads/{destination}");
    let refspec = format!("{oid}:{reference}");
    let lease = if request.force {
        let tracking = format!("refs/remotes/{remote}/{destination}");
        let expected = &context.branches.iter().find(|branch| branch.name == tracking)
            .ok_or("Force push requires a confirmed remote-tracking branch. Fetch and review the destination first.")?.oid;
        validate_direct_ref(repo, &tracking)?;
        Some(format!("--force-with-lease={reference}:{expected}"))
    } else {
        None
    };
    let mut args = vec![
        "-c",
        "push.followTags=false",
        "push",
        "--porcelain",
        "--no-follow-tags",
        "--recurse-submodules=no",
    ];
    if let Some(lease) = lease.as_deref() {
        args.push(lease);
    }
    args.extend(["--", remote, &refspec]);
    git(repo, &args, progress)?;
    if request.set_upstream {
        // Set tracking only after a successful push. Explicit configuration also supports remotes with custom fetch refspecs.
        git(
            repo,
            &["config", &format!("branch.{short}.remote"), remote],
            progress,
        )
        .map_err(|error| {
            format!("Push succeeded, but setting the upstream remote failed. {error}")
        })?;
        git(
            repo,
            &["config", &format!("branch.{short}.merge"), &reference],
            progress,
        )
        .map_err(|error| {
            format!("Push succeeded, but setting the upstream branch failed. {error}")
        })?;
    }
    Ok(format!("Pushed {short} to {remote}/{destination}."))
}

fn delete_remote_branch(
    repo: &Repository,
    request: &OperationRequest,
    context: &Context,
    progress: &Progress,
) -> Result<String, String> {
    let target = request
        .target
        .as_ref()
        .filter(|target| target.kind == TargetKind::RemoteBranch)
        .ok_or("Select a remote branch to delete.")?;
    let oid = validate_target(repo, target)?;
    let (remote, branch) = remote_target(request, context)?;
    let branch = short_local(repo, &branch)?;
    let reference = format!("refs/heads/{branch}");
    let lease = format!("--force-with-lease={reference}:{oid}");
    let refspec = format!(":{reference}");
    git(
        repo,
        &[
            "-c",
            "push.followTags=false",
            "push",
            "--porcelain",
            "--no-follow-tags",
            "--recurse-submodules=no",
            &lease,
            "--",
            &remote,
            &refspec,
        ],
        progress,
    )?;
    // Push may already remove the tracking ref. An expected-old delete also preserves a concurrently refreshed ref.
    if let Ok(current) = resolve(repo, &target.name) {
        if current == oid {
            git(repo, &["update-ref", "--no-deref", "-d", &target.name, &oid], progress)
                .map_err(|error| format!("The server branch was deleted, but removing its tracking reference failed. {error}"))?;
        }
    }
    Ok(format!("Deleted server branch {remote}/{branch}."))
}

pub(super) fn delete_tag(
    repo: &Repository,
    request: &OperationRequest,
    context: &Context,
    progress: &Progress,
) -> Result<String, String> {
    let target = request
        .target
        .as_ref()
        .filter(|target| target.kind == TargetKind::Tag)
        .ok_or("Select a tag to delete.")?;
    validate_target(repo, target)?;
    let remote = selected_remote(request, context)?;
    // Annotated tags advertise their tag object ID rather than their peeled commit ID in ls-remote --refs.
    let expected = server_oid(repo, remote, &target.name, progress)?
        .ok_or("The tag does not exist on the selected remote.")?;
    let local_object = resolve(repo, &target.name)?;
    if local_object != expected {
        return Err(
            "The remote tag differs from the selected local tag. Refresh before deleting it."
                .into(),
        );
    }
    let lease = format!("--force-with-lease={}:{}", target.name, expected);
    let refspec = format!(":{}", target.name);
    git(
        repo,
        &[
            "-c",
            "push.followTags=false",
            "push",
            "--porcelain",
            "--no-follow-tags",
            "--recurse-submodules=no",
            &lease,
            "--",
            remote,
            &refspec,
        ],
        progress,
    )?;
    Ok(format!("Deleted {} from {remote}.", target.name))
}

pub fn execute(
    repo: &Repository,
    request: &OperationRequest,
    context: &Context,
    progress: &Progress,
) -> Result<String, String> {
    match request.kind {
        OperationKind::Fetch => {
            // Enumerate explicitly so remote.<name>.skipFetchAll cannot silently omit a configured remote.
            let mut failures = Vec::new();
            for remote in &context.remotes {
                super::runner::check_cancelled()?;
                if remote.name.starts_with('-') {
                    return Err("Invalid configured remote name.".into());
                }
                let result = git(
                    repo,
                    &[
                        "-c",
                        "fetch.prune=false",
                        "-c",
                        "fetch.pruneTags=false",
                        "fetch",
                        "--progress",
                        "--tags",
                        "--no-prune",
                        "--no-prune-tags",
                        "--no-recurse-submodules",
                        "--",
                        &remote.name,
                    ],
                    progress,
                );
                if let Err(error) = result {
                    failures.push(format!("{}: {error}", remote.name));
                }
            }
            if !failures.is_empty() {
                return Err(format!(
                    "部分远程获取失败，已完成的更新已保留。\n{}",
                    failures.join("\n")
                ));
            }
            Ok("Fetched all remotes and tags.".into())
        }
        OperationKind::Push => push(repo, request, context, progress),
        OperationKind::Pull => pull(repo, request, context, progress),
        OperationKind::DeleteRemoteBranch => delete_remote_branch(repo, request, context, progress),
        _ => Err("Unsupported remote operation.".into()),
    }
}

#[cfg(test)]
#[path = "remotes/tests.rs"]
mod tests;
