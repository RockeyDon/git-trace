mod git;
mod store;
#[cfg(test)]
mod tests;

use crate::repository::Repository;
use serde::Serialize;
use std::hash::{Hash, Hasher};
pub use store::IdentityStore;
use tauri::{Emitter, Manager};

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IdentitySnapshot {
    pub id: String,
    pub name: String,
    pub email: String,
    pub revision: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentityEntry {
    pub id: String,
    pub name: String,
    pub email: String,
    pub repository_count: usize,
    pub repositories: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub identities: Vec<IdentityEntry>,
    pub selected_id: Option<String>,
    pub effective: git::Pair,
    pub status: String,
    pub revision: String,
    pub issue: Option<String>,
    #[serde(skip)]
    pub identity: Option<IdentitySnapshot>,
}

fn common_key(repo: &Repository) -> Result<String, String> {
    crate::repository_locks::common_directory(repo)?
        .to_str()
        .map(str::to_owned)
        .ok_or("共享仓库目录不是有效 UTF-8。".into())
}

fn state(repo: &Repository, library: &store::Library) -> Result<State, String> {
    let common = common_key(repo)?;
    let actual = git::read(repo, std::path::Path::new(&common))?;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    serde_json::to_vec(library)
        .map_err(|error| error.to_string())?
        .hash(&mut hasher);
    common.hash(&mut hasher);
    actual.hash(&mut hasher);
    let revision = format!("{:016x}", hasher.finish());
    let selected_id = library.bindings.get(&common).cloned();
    let selected = library
        .identities
        .iter()
        .find(|entry| Some(&entry.id) == selected_id.as_ref());
    let missing = store::validate_pair(&actual.effective.name, &actual.effective.email).is_err();
    let confirmed = actual.issue.is_none()
        && selected.is_some_and(|entry| {
            entry.name == actual.effective.name && entry.email == actual.effective.email
        });
    let status = if missing {
        "missing"
    } else if actual.issue.is_some() {
        "conflict"
    } else if confirmed {
        "confirmed"
    } else {
        "unconfirmed"
    };
    let issue = actual.issue.or_else(|| {
        (!confirmed).then(|| {
            if selected.is_some() {
                "仓库实际 Git 身份已变化，请重新确认或选择身份。".into()
            } else {
                "请确认此仓库使用的 Git 提交身份。".into()
            }
        })
    });
    let identity = selected
        .filter(|_| confirmed)
        .map(|entry| IdentitySnapshot {
            id: entry.id.clone(),
            name: entry.name.clone(),
            email: entry.email.clone(),
            revision: revision.clone(),
        });
    Ok(State {
        identities: library
            .identities
            .iter()
            .map(|entry| IdentityEntry {
                id: entry.id.clone(),
                name: entry.name.clone(),
                email: entry.email.clone(),
                repository_count: library
                    .bindings
                    .values()
                    .filter(|id| *id == &entry.id)
                    .count(),
                repositories: library
                    .bindings
                    .iter()
                    .filter(|(_, id)| *id == &entry.id)
                    .map(|(path, _)| path.clone())
                    .collect(),
            })
            .collect(),
        selected_id,
        effective: actual.effective,
        status: status.into(),
        revision,
        issue,
        identity,
    })
}

pub fn inspect(repo: &Repository, store: &IdentityStore) -> Result<State, String> {
    let _guard = store.mutation.lock().map_err(|_| "身份配置状态不可用。")?;
    state(repo, &store.read()?)
}

pub fn validate(repo: &Repository, store: &IdentityStore) -> Result<IdentitySnapshot, String> {
    let current = inspect(repo, store)?;
    current.identity.ok_or_else(|| {
        current
            .issue
            .unwrap_or_else(|| "请先确认仓库提交身份。".into())
    })
}

fn check_revision(current: &State, expected: Option<&str>) -> Result<(), String> {
    if expected.is_some_and(|revision| revision != current.revision) {
        return Err("身份状态已变化，请刷新后重试。".into());
    }
    Ok(())
}

fn select(
    repo: &Repository,
    store: &IdentityStore,
    id: Option<&str>,
    expected: Option<&str>,
) -> Result<State, String> {
    let _guard = store.mutation.lock().map_err(|_| "身份配置状态不可用。")?;
    let mut library = store.read()?;
    let baseline = library.clone();
    let current = state(repo, &library)?;
    check_revision(&current, expected)?;
    let id = match id {
        Some(id) => id.to_string(),
        None => {
            if current.status == "conflict" || current.status == "missing" {
                return Err(current
                    .issue
                    .unwrap_or_else(|| "当前 Git 身份无法确认。".into()));
            }
            library.add(current.effective.name, current.effective.email)?
        }
    };
    let chosen = library
        .identities
        .iter()
        .find(|entry| entry.id == id)
        .ok_or("所选身份已删除，请刷新后重试。")?
        .clone();
    let desired = git::Pair {
        name: chosen.name,
        email: chosen.email,
    };
    let common = common_key(repo)?;
    let actual = git::read(repo, std::path::Path::new(&common))?;
    if (!actual.worktree.name.is_empty() && actual.worktree.name != desired.name)
        || (!actual.worktree.email.is_empty() && actual.worktree.email != desired.email)
    {
        return Err("当前 worktree 存在不同的身份覆盖，请先处理 config.worktree。".into());
    }
    git::validate_target(repo, &desired)?;
    let mut edit = git::ConfigEdit::prepare(repo, std::path::Path::new(&common), &desired)?;
    check_revision(&state(repo, &baseline)?, Some(&current.revision))?;
    edit.commit()?;
    let actual = git::read(repo, std::path::Path::new(&common))?;
    if actual.effective != desired || actual.issue.is_some() {
        return Err(format!(
            "仓库 user.name / user.email 已写入，但实际身份仍被覆盖，请处理后重新确认。{}",
            actual.issue.unwrap_or_default()
        ));
    }
    library.bindings.insert(common, id);
    store
        .write(&mut library)
        .map_err(|error| format!("仓库 Git 身份已更新，但保存身份绑定失败：{error}"))?;
    state(repo, &library)
}

pub fn confirm(
    repo: &Repository,
    store: &IdentityStore,
    expected: Option<&str>,
) -> Result<State, String> {
    select(repo, store, None, expected)
}

pub fn select_identity(
    repo: &Repository,
    store: &IdentityStore,
    id: &str,
    expected: Option<&str>,
) -> Result<State, String> {
    select(repo, store, Some(id), expected)
}

pub fn setup(app: &mut tauri::App) -> tauri::Result<()> {
    app.manage(IdentityStore::new(
        app.path().app_data_dir()?.join("identities.json"),
    ));
    Ok(())
}

async fn run(
    window: tauri::WebviewWindow,
    runtime_id: String,
    mutate: bool,
    task: impl FnOnce(&Repository, &IdentityStore) -> Result<State, String> + Send + 'static,
) -> Result<State, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let project = crate::project_windows::resolve(&window, &runtime_id)?;
        let _guard = project.operations.mutation_guard()?;
        let store = window.state::<IdentityStore>();
        let result = task(&project.repository, &store);
        if mutate {
            if let Err(error) = window.app_handle().emit("identity-changed", ()) {
                return Err(match result {
                    Ok(_) => format!("身份已更新，但窗口通知失败：{error}"),
                    Err(original) => format!("{original}；身份状态通知失败：{error}"),
                });
            }
        }
        result
    })
    .await
    .map_err(|error| format!("身份操作任务失败：{error}"))?
}

#[tauri::command]
pub async fn identity_load(
    window: tauri::WebviewWindow,
    runtime_id: String,
) -> Result<State, String> {
    run(window, runtime_id, false, inspect).await
}

#[tauri::command]
pub async fn identity_create(
    window: tauri::WebviewWindow,
    runtime_id: String,
    name: String,
    email: String,
) -> Result<State, String> {
    run(window, runtime_id, true, move |repo, store| {
        let _guard = store.mutation.lock().map_err(|_| "身份配置状态不可用。")?;
        let mut library = store.read()?;
        library.add(name, email)?;
        store.write(&mut library)?;
        state(repo, &library)
    })
    .await
}

#[tauri::command]
pub async fn identity_delete(
    window: tauri::WebviewWindow,
    runtime_id: String,
    id: String,
    expected_revision: Option<String>,
) -> Result<State, String> {
    run(window, runtime_id, true, move |repo, store| {
        delete_identity(repo, store, &id, expected_revision.as_deref())
    })
    .await
}

pub fn delete_identity(
    repo: &Repository,
    store: &IdentityStore,
    id: &str,
    expected: Option<&str>,
) -> Result<State, String> {
    let _guard = store.mutation.lock().map_err(|_| "身份配置状态不可用。")?;
    let mut library = store.read()?;
    check_revision(&state(repo, &library)?, expected)?;
    library.remove(id)?;
    store.write(&mut library)?;
    state(repo, &library)
}

#[tauri::command]
pub async fn identity_confirm(
    window: tauri::WebviewWindow,
    runtime_id: String,
    expected_revision: Option<String>,
) -> Result<State, String> {
    run(window, runtime_id, true, move |repo, store| {
        confirm(repo, store, expected_revision.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn identity_select(
    window: tauri::WebviewWindow,
    runtime_id: String,
    id: String,
    expected_revision: Option<String>,
) -> Result<State, String> {
    run(window, runtime_id, true, move |repo, store| {
        select_identity(repo, store, &id, expected_revision.as_deref())
    })
    .await
}
