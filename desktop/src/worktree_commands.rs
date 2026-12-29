use crate::project_library::{self, Library, LibraryState, ProjectRecord};
use crate::repository::Repository;
use crate::{project_windows, repository_locks, worktrees};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::Manager;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeContext {
    source_path: String,
    common_dir: String,
    worktrees: Vec<worktrees::WorktreeInfo>,
    local_branches: Vec<worktrees::LocalBranch>,
    remote_branches: Vec<String>,
    default_start_point: String,
    default_name: String,
    default_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryStatus {
    id: String,
    branch: Option<String>,
    linked: bool,
    error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BranchMode {
    New,
    Existing,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedWorktree {
    library: Library,
    entry_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalContext {
    token: String,
    path: String,
    can_remove: bool,
    reason: Option<String>,
    branch: Option<String>,
    status: worktrees::WorktreeStatus,
}

fn saved_repository(
    app: &tauri::AppHandle,
    id: &str,
) -> Result<(ProjectRecord, Repository), String> {
    let record = app.state::<LibraryState>().get_project(id)?;
    let canonical = Path::new(&record.path)
        .canonicalize()
        .map_err(|error| format!("无法访问 worktree：{error}"))?;
    let repository = Repository::discover(&canonical)?;
    if repository.root != canonical {
        return Err("原 worktree 路径身份发生变化，请重新添加项目。".into());
    }
    Ok((record, repository))
}

#[tauri::command]
pub async fn worktree_context(
    app: tauri::AppHandle,
    id: String,
) -> Result<WorktreeContext, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (record, repository) = saved_repository(&app, &id)?;
        let shared = repository_locks::for_repository(&repository)?;
        let _guard = shared.lock().map_err(|_| "仓库操作锁不可用。")?;
        let list = worktrees::list_worktrees(&repository)?;
        let branches = worktrees::branches(&repository)?;
        let directory = repository
            .root
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("project");
        let default_path = repository
            .root
            .with_file_name(format!("{directory}-worktree"))
            .to_string_lossy()
            .into_owned();
        Ok(WorktreeContext {
            source_path: record.path,
            common_dir: list.common_dir,
            worktrees: list.worktrees,
            local_branches: branches.local_branches,
            remote_branches: branches.remote_branches,
            default_start_point: "HEAD".into(),
            default_name: format!("{} · worktree", record.name),
            default_path,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn worktree_statuses(
    app: tauri::AppHandle,
    ids: Vec<String>,
) -> Result<Vec<EntryStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut lists =
            std::collections::HashMap::<PathBuf, Result<worktrees::WorktreeList, String>>::new();
        ids.into_iter()
            .map(|id| {
                let status = (|| {
                    let (_, repository) = saved_repository(&app, &id)?;
                    let common = repository_locks::common_directory(&repository)?;
                    let list = lists
                        .entry(common)
                        .or_insert_with(|| worktrees::list_worktrees(&repository));
                    let list = list.as_ref().map_err(Clone::clone)?;
                    let path = repository.root.to_str().ok_or("worktree 路径编码无效。")?;
                    let entry = list
                        .worktrees
                        .iter()
                        .find(|entry| entry.path == path)
                        .ok_or("worktree 登记已不存在。")?;
                    if let Some(error) = &entry.error {
                        return Err(error.clone());
                    }
                    let branch = entry.branch.clone().or_else(|| {
                        entry
                            .head
                            .as_ref()
                            .map(|head| format!("{} · detached", &head[..head.len().min(8)]))
                    });
                    Ok::<_, String>((branch, !entry.is_main))
                })();
                Ok(match status {
                    Ok((branch, linked)) => EntryStatus {
                        id,
                        branch,
                        linked,
                        error: None,
                    },
                    Err(error) => EntryStatus {
                        id,
                        branch: None,
                        linked: false,
                        error: Some(error),
                    },
                })
            })
            .collect()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn worktree_create(
    app: tauri::AppHandle,
    id: String,
    name: String,
    path: String,
    branch_mode: BranchMode,
    branch: String,
    start_point: Option<String>,
) -> Result<CreatedWorktree, String> {
    tauri::async_runtime::spawn_blocking(move || {
        project_library::validate_name(&name)?;
        let (_, repository) = saved_repository(&app, &id)?;
        let shared = repository_locks::for_repository(&repository)?;
        let _guard = shared.lock().map_err(|_| "仓库操作锁不可用。")?;
        let (record, repository) = saved_repository(&app, &id)?;
        let library = app.state::<LibraryState>().load()?;
        let source = library
            .entries
            .iter()
            .find(|entry| entry.id == record.id)
            .ok_or("来源项目已移除。")?;
        let parent = source.parent_id.clone();
        let request = worktrees::WorktreeCreateRequest {
            path: path.clone(),
            branch,
            new_branch: matches!(branch_mode, BranchMode::New),
            start_point,
        };
        let created = worktrees::create_worktree(&repository, &request);
        let _ = project_windows::repository_changed(&app, &repository);
        created?;
        let target = Path::new(&path)
            .canonicalize()
            .map_err(|error| format!("worktree 已创建于 {path}，无法读取目录：{error}"))?;
        let target = target.to_str().ok_or("worktree 已创建，但路径编码无效。")?;
        let (library, entry_id) = app
            .state::<LibraryState>()
            .register_worktrees(parent, target, name, Vec::new())
            .map_err(|error| {
                format!(
                    "worktree 已创建于 {target}，项目库登记失败。重新添加该目录可恢复登记。{error}"
                )
            })?;
        Ok(CreatedWorktree {
            library: project_library::announce(&app, library)?,
            entry_id,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

fn removal_context(repository: &Repository) -> Result<RemovalContext, String> {
    let inspection = worktrees::inspect_worktree_removal(repository, &repository.root)?;
    let reason = if inspection.is_main {
        Some("主 worktree 通过“从项目列表移除”管理。".into())
    } else if inspection.locked {
        Some("该 worktree 已锁定，请先在 Git 中解除锁定后重新检查。".into())
    } else if inspection.prunable {
        Some("该 worktree 的 Git 登记已失效，请处理目录和登记后重新检查。".into())
    } else if !inspection.can_remove {
        Some(format!(
            "请先处理文件后重新检查。已暂存 {} 项，未暂存 {} 项，未跟踪 {} 项，忽略 {} 项。",
            inspection.status.staged_changes,
            inspection.status.unstaged_changes,
            inspection.status.untracked_files,
            inspection.status.ignored_files
        ))
    } else {
        None
    };
    Ok(RemovalContext {
        token: inspection.token,
        path: inspection.path,
        can_remove: inspection.can_remove,
        reason,
        branch: inspection.branch,
        status: inspection.status,
    })
}

#[tauri::command]
pub async fn worktree_remove_context(
    app: tauri::AppHandle,
    id: String,
) -> Result<RemovalContext, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (_, repository) = saved_repository(&app, &id)?;
        let shared = repository_locks::for_repository(&repository)?;
        let _guard = shared.lock().map_err(|_| "仓库操作锁不可用。")?;
        removal_context(&repository)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn worktree_remove(
    app: tauri::AppHandle,
    id: String,
    token: String,
    close_token: Option<String>,
) -> Result<Library, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| {
            let (_, repository) = saved_repository(&app, &id)?;
            let shared = repository_locks::for_repository(&repository)?;
            let _guard = shared.lock().map_err(|_| "仓库操作锁不可用。")?;
            let (_, repository) = saved_repository(&app, &id)?;
            let current = removal_context(&repository)?;
            if current.token != token {
                return Err("worktree 状态已变化，请重新检查后再删除。".into());
            }
            if !current.can_remove {
                return Err(current
                    .reason
                    .unwrap_or_else(|| "当前 worktree 无法删除。".into()));
            }
            let remaining = project_windows::remove_worktree(
                &app,
                &repository.root,
                close_token.as_deref(),
                || worktrees::remove_worktree(&repository, &repository.root, &token),
            )?;
            if let Some(survivor) = remaining
                .worktrees
                .iter()
                .find(|entry| Path::new(&entry.path).is_dir())
            {
                if let Ok(repository) = Repository::discover(Path::new(&survivor.path)) {
                    let _ = project_windows::repository_changed(&app, &repository);
                }
            }
            let library = app.state::<LibraryState>().delete(&id).map_err(|error| {
                format!(
                "worktree 已从磁盘删除，项目库记录清理失败，可使用“从项目列表移除”重试。{error}"
            )
            })?;
            project_library::announce(&app, library)
        })();
        if result.is_err() {
            if let Some(token) = close_token {
                let _ = app
                    .state::<project_windows::ProjectWindows>()
                    .cancel(&token);
            }
        }
        result
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn worktree_pick_directory(
    window: tauri::WebviewWindow,
    id: String,
    initial_path: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (_, repository) = saved_repository(window.app_handle(), &id)?;
        crate::directory_picker::pick(
            &window,
            initial_path.as_deref().map(Path::new),
            repository.root.parent(),
            "选择 worktree 存放位置",
        )
    })
    .await
    .map_err(|error| error.to_string())?
}
