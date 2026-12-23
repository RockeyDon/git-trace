use super::context::{resolve, validate_target};
use super::runner::{git, run, run_with_index, Progress};
use super::types::{Context, OperationKind, OperationRequest, TargetKind};
use super::worktree::{apply_patch, check_leaf, TempIndex};
use crate::repository::Repository;
use std::ffi::OsString;
use std::os::unix::ffi::OsStrExt;

pub fn execute(
    repo: &Repository,
    request: &OperationRequest,
    context: &Context,
    progress: &Progress,
) -> Result<String, String> {
    match request.kind {
        OperationKind::CreateStash => create(repo, request, context, progress),
        OperationKind::ApplyStash | OperationKind::DeleteStash => {
            let target = request
                .target
                .as_ref()
                .filter(|target| target.kind == TargetKind::Stash)
                .ok_or("Select a stash entry.")?;
            let selector = target
                .name
                .strip_prefix("stash@{")
                .and_then(|value| value.strip_suffix('}'))
                .filter(|value| {
                    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
                })
                .ok_or("Invalid stash selector.")?;
            let selector = format!("stash@{{{selector}}}");
            if !target.oid.as_deref().is_some_and(super::context::valid_oid) {
                return Err("The stash requires its full object ID.".into());
            }
            let oid = validate_target(repo, target)?;
            if request.kind == OperationKind::DeleteStash {
                git(repo, &["stash", "drop", &selector], progress)?;
                return Ok("Stash deleted.".into());
            }
            let mut args = vec!["stash", "apply"];
            if request.reinstate_index {
                args.push("--index");
            }
            args.push(&oid);
            if let Err(error) = git(repo, &args, progress) {
                return Err(format!("{error}\nThe stash was retained. Resolve any working-tree conflicts before continuing."));
            }
            if request.drop_after {
                if resolve(repo, &selector)? != oid {
                    return Err("Stash applied, but its selector changed. The stash was retained. Refresh before deleting it.".into());
                }
                git(repo, &["stash", "drop", &selector], progress).map_err(|error| {
                    format!("Stash applied, but deleting the retained entry failed: {error}")
                })?;
            }
            Ok(if request.drop_after {
                "Stash applied and deleted."
            } else {
                "Stash applied and retained."
            }
            .into())
        }
        _ => Err("Unsupported stash operation.".into()),
    }
}

fn oid(bytes: Vec<u8>) -> Result<String, String> {
    String::from_utf8(bytes)
        .map(|value| value.trim().to_string())
        .map_err(|_| "Git returned an invalid object ID.".into())
}

fn commit(
    repo: &Repository,
    tree: &str,
    parents: &[&str],
    message: &str,
    progress: &Progress,
) -> Result<String, String> {
    let mut args = vec![OsString::from("commit-tree"), tree.into()];
    for parent in parents {
        args.extend(["-p".into(), (*parent).into()]);
    }
    oid(run(repo, &args, Some(message.as_bytes()), progress)?)
}

fn create(
    repo: &Repository,
    request: &OperationRequest,
    context: &Context,
    progress: &Progress,
) -> Result<String, String> {
    if context.conflicts || context.state.is_some() {
        return Err(
            "Finish the current operation and resolve conflicts before creating a stash.".into(),
        );
    }
    let head = context
        .head
        .as_deref()
        .ok_or("Create an initial commit before creating a stash.")?;
    let patch = git(
        repo,
        &[
            "diff",
            "--binary",
            "--full-index",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--",
        ],
        progress,
    )?;
    let untracked = if request.include_untracked {
        git(
            repo,
            &["ls-files", "--others", "--exclude-standard", "-z"],
            progress,
        )?
    } else {
        Vec::new()
    };
    let paths: Vec<_> = untracked
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
        .collect();
    if patch.is_empty() && paths.is_empty() {
        return Err("There are no unstaged changes to stash.".into());
    }
    let changed = git(
        repo,
        &["diff", "--name-only", "-z", "--no-renames", "--"],
        progress,
    )?;
    for path in changed
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
    {
        check_leaf(repo, path, true)?;
    }
    let raw = git(
        repo,
        &["diff", "--raw", "-z", "--no-renames", "--"],
        progress,
    )?;
    if raw
        .split(|byte| *byte == 0)
        .step_by(2)
        .any(|row| row.starts_with(b":160000 ") || row.get(8..14) == Some(b"160000"))
    {
        return Err("Commit or discard changes inside submodules before creating a stash.".into());
    }
    let mut leaves = Vec::new();
    for path in &paths {
        let path = check_leaf(repo, path, false)?;
        leaves.push((
            path.clone(),
            super::worktree::leaf_state(&repo.root.join(path))?,
        ));
    }
    let index = TempIndex::new(repo)?;
    let index_path = super::worktree::index_path(repo, progress)?;
    let original_index =
        std::fs::read(&index_path).map_err(|error| format!("Could not read Git index: {error}"))?;
    std::fs::write(&index.path, &original_index).map_err(|error| error.to_string())?;
    let index_tree = oid(index.git(repo, &["write-tree"], None, progress)?)?;
    index.git(repo, &["add", "-u", "--", "."], None, progress)?;
    let worktree = oid(index.git(repo, &["write-tree"], None, progress)?)?;
    let base = commit(
        repo,
        &index_tree,
        &[head],
        "gittrace unstaged stash base\n",
        progress,
    )?;
    let saved_index = commit(
        repo,
        &index_tree,
        &[&base],
        "gittrace unstaged stash index\n",
        progress,
    )?;
    let untracked_commit = if paths.is_empty() {
        None
    } else {
        index.git(repo, &["read-tree", "--empty"], None, progress)?;
        run_with_index(
            repo,
            &[
                "update-index".into(),
                "--add".into(),
                "-z".into(),
                "--stdin".into(),
            ],
            Some(&untracked),
            progress,
            &index.path,
        )?;
        let tree = oid(index.git(repo, &["write-tree"], None, progress)?)?;
        Some(commit(
            repo,
            &tree,
            &[],
            "gittrace untracked stash files\n",
            progress,
        )?)
    };
    let mut parents = vec![base.as_str(), saved_index.as_str()];
    if let Some(untracked) = &untracked_commit {
        parents.push(untracked);
    }
    let message = request
        .message
        .as_deref()
        .filter(|message| !message.trim().is_empty())
        .unwrap_or("Unstaged changes");
    if message.contains('\0') {
        return Err("The stash message contains a NUL byte.".into());
    }
    let stash = commit(repo, &worktree, &parents, message, progress)?;
    // A second read catches edits that happened while the isolated worktree tree was being built.
    if git(
        repo,
        &[
            "diff",
            "--binary",
            "--full-index",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--",
        ],
        progress,
    )? != patch
        || std::fs::read(&index_path).map_err(|error| error.to_string())? != original_index
    {
        return Err(
            "The working tree or index changed while preparing the stash. Refresh and try again."
                .into(),
        );
    }
    for (path, before) in &leaves {
        check_leaf(repo, path.as_os_str().as_bytes(), false)?;
        if super::worktree::leaf_state(&repo.root.join(path))? != *before {
            return Err("An untracked file changed while preparing the stash.".into());
        }
    }
    if !patch.is_empty() {
        apply_patch(repo, &patch, true, false, true, progress)?;
    }
    let previous = resolve(repo, "refs/stash").unwrap_or_else(|_| "0".repeat(stash.len()));
    let reflog_message = format!(
        "On {}: {}",
        context
            .current_branch
            .as_deref()
            .map(|branch| branch.strip_prefix("refs/heads/").unwrap_or(branch))
            .unwrap_or("detached HEAD"),
        message.replace(['\n', '\r'], " ")
    );
    super::runner::check_cancelled()?;
    super::runner::without_cancellation(|| {
        git(
            repo,
            &[
                "update-ref",
                "--create-reflog",
                "-m",
                &reflog_message,
                "refs/stash",
                &stash,
                &previous,
            ],
            progress,
        )?;
        if !patch.is_empty() {
            apply_patch(repo, &patch, true, false, false, progress)
            .map_err(|error| format!("The stash was saved as {stash}, but clearing tracked changes failed. The stash was retained. {error}"))?;
        }
        for (path, before) in leaves {
            check_leaf(repo, path.as_os_str().as_bytes(), false)?;
            if super::worktree::leaf_state(&repo.root.join(&path))? != before {
                return Err(format!("The stash was saved as {stash}. An untracked file changed and was retained in the working tree."));
            }
            std::fs::remove_file(repo.root.join(path)).map_err(|error| {
                format!("The stash was saved, but removing an untracked file failed: {error}")
            })?;
        }
        Ok(())
    })?;
    Ok(format!(
        "Unstaged changes saved in {stash}. Staged changes were preserved."
    ))
}

#[cfg(test)]
mod tests;
