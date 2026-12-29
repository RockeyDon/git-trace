use crate::repository::Repository;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager};
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Library {
    pub version: u32,
    pub entries: Vec<Entry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_session: Option<LastSession>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedProject {
    pub name: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub library_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LastSession {
    pub projects: Vec<SavedProject>,
    pub active: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    Folder,
    Project,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Position {
    pub column: u32,
    pub row: u32,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    pub id: String,
    pub kind: EntryKind,
    pub name: String,
    pub parent_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub position: Position,
}

#[derive(Clone)]
pub struct ProjectRecord {
    pub id: String,
    pub name: String,
    pub path: String,
}

pub struct LibraryState {
    path: PathBuf,
    library: Mutex<Option<Library>>,
}

impl Default for Library {
    fn default() -> Self {
        Self {
            version: 3,
            entries: Vec::new(),
            last_session: None,
        }
    }
}

impl LibraryState {
    pub fn consume_session(&self) -> Result<Option<LastSession>, String> {
        let mut cached = self.library.lock().map_err(|_| "项目库状态不可用。")?;
        self.ensure_loaded(&mut cached)?;
        let mut candidate = cached.as_ref().expect("loaded project library").clone();
        let session = candidate.last_session.take();
        if session.is_some() {
            self.save(&candidate)?;
            *cached = Some(candidate);
        }
        Ok(session)
    }

    pub fn save_session(&self, session: LastSession) -> Result<(), String> {
        self.update(move |library| {
            library.last_session = Some(session);
            Ok(())
        })?;
        Ok(())
    }
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            library: Mutex::new(None),
        }
    }

    pub fn load(&self) -> Result<Library, String> {
        let mut slot = self.library.lock().map_err(|_| "项目库状态不可用。")?;
        self.ensure_loaded(&mut slot)?;
        Ok(slot.as_ref().expect("loaded project library").clone())
    }

    fn ensure_loaded(&self, slot: &mut Option<Library>) -> Result<(), String> {
        if slot.is_some() {
            return Ok(());
        }
        let library = match fs::read(&self.path) {
            Ok(bytes) => {
                let (library, migrated) = decode_library(&bytes).map_err(|error| {
                    format!("项目库格式错误（{}）：{error}", self.path.display())
                })?;
                validate(&library)
                    .map_err(|error| format!("项目库无效（{}）：{error}", self.path.display()))?;
                if migrated {
                    self.save(&library)?;
                }
                library
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let empty = Library::default();
                self.save(&empty)?;
                empty
            }
            Err(error) => {
                return Err(format!(
                    "无法读取项目库（{}）：{error}",
                    self.path.display()
                ))
            }
        };
        *slot = Some(library);
        Ok(())
    }

    fn save(&self, library: &Library) -> Result<(), String> {
        let directory = self.path.parent().ok_or("项目库路径没有父目录。")?;
        fs::create_dir_all(directory).map_err(|error| format!("无法创建项目库目录：{error}"))?;
        let temporary = directory.join(format!(".projects-{}.tmp", Uuid::new_v4()));
        let result = (|| {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temporary)?;
            let bytes = serde_json::to_vec_pretty(library).map_err(std::io::Error::other)?;
            file.write_all(&bytes)?;
            file.write_all(b"\n")?;
            file.sync_all()?;
            fs::rename(&temporary, &self.path)
        })();
        if let Err(error) = result {
            // This path is created only for this transaction inside the project library directory.
            let _ = fs::remove_file(&temporary);
            return Err(format!(
                "无法保存项目库（{}）：{error}",
                self.path.display()
            ));
        }
        Ok(())
    }

    fn update(
        &self,
        action: impl FnOnce(&mut Library) -> Result<(), String>,
    ) -> Result<Library, String> {
        let mut slot = self.library.lock().map_err(|_| "项目库状态不可用。")?;
        self.ensure_loaded(&mut slot)?;
        let mut candidate = slot.as_ref().expect("loaded project library").clone();
        action(&mut candidate)?;
        validate(&candidate)?;
        self.save(&candidate)?;
        *slot = Some(candidate.clone());
        Ok(candidate)
    }

    pub fn get_project(&self, id: &str) -> Result<ProjectRecord, String> {
        let library = self.load()?;
        let entry = library
            .entries
            .iter()
            .find(|entry| entry.id == id)
            .ok_or("项目记录已不存在。")?;
        if entry.kind != EntryKind::Project {
            return Err("请选择一个项目。".into());
        }
        Ok(ProjectRecord {
            id: entry.id.clone(),
            name: entry.name.clone(),
            path: entry.path.clone().ok_or("项目缺少仓库路径。")?,
        })
    }

    fn create_folder(&self, parent_id: Option<String>, name: String) -> Result<Library, String> {
        self.update(|library| {
            let position = first_empty_position(library, parent_id.as_deref(), None)?;
            library.entries.push(Entry {
                id: Uuid::new_v4().to_string(),
                kind: EntryKind::Folder,
                name,
                parent_id,
                path: None,
                position,
            });
            Ok(())
        })
    }

    fn add_project(
        &self,
        parent_id: Option<String>,
        name: Option<String>,
        path: &Path,
    ) -> Result<Library, String> {
        // Validate the requested destination before initialization can change the selected directory.
        let library = self.load()?;
        validate_parent(&library, parent_id.as_deref())?;
        if let Some(name) = &name {
            validate_name(name)?;
        }
        let repository = Repository::discover_or_init(path)?;
        let shared = crate::repository_locks::for_repository(&repository)?;
        let _guard = shared.lock().map_err(|_| "仓库操作锁不可用。")?;
        let path = repository
            .root
            .to_str()
            .ok_or("仓库路径需要使用有效的 Unicode 字符。")?
            .to_owned();
        let name = name.unwrap_or_else(|| {
            repository
                .root
                .file_name()
                .map(|value| value.to_string_lossy().into_owned())
                .unwrap_or_else(|| "项目".into())
        });
        let discovered = crate::worktrees::list_worktrees(&repository)?;
        let existing = library
            .entries
            .iter()
            .any(|entry| entry.path.as_deref() == Some(&path));
        let (library, _) = self.register_worktrees(
            parent_id,
            &path,
            name,
            discovered
                .worktrees
                .iter()
                .map(|entry| entry.path.clone())
                .collect(),
        )?;
        if existing {
            let existing = library
                .entries
                .iter()
                .find(|entry| entry.path.as_deref() == Some(&path))
                .ok_or("项目登记已不存在。")?;
            return Err(format!(
                "PROJECT_ALREADY_ADDED:{}:该仓库已添加到“{}”。",
                existing.id,
                entry_location(&library, existing)
            ));
        }
        Ok(library)
    }

    pub(crate) fn register_worktrees(
        &self,
        parent_id: Option<String>,
        selected_path: &str,
        selected_name: String,
        paths: Vec<String>,
    ) -> Result<(Library, String), String> {
        validate_name(&selected_name)?;
        let mut selected_id = None;
        let library = self.update(|library| {
            validate_parent(library, parent_id.as_deref())?;
            let ordered = std::iter::once(selected_path.to_owned()).chain(paths);
            for path in ordered {
                if let Some(existing) = library
                    .entries
                    .iter()
                    .find(|entry| entry.path.as_deref() == Some(&path))
                {
                    if path == selected_path {
                        selected_id = Some(existing.id.clone());
                    }
                    continue;
                }
                let default_name = Path::new(&path)
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("worktree");
                let base = if path == selected_path {
                    selected_name.as_str()
                } else {
                    default_name
                };
                let base = if validate_name(base).is_ok() {
                    base
                } else {
                    "worktree"
                };
                let mut name = base.to_owned();
                let mut suffix = 2;
                while library.entries.iter().any(|entry| {
                    entry.parent_id == parent_id && entry.name.to_lowercase() == name.to_lowercase()
                }) {
                    let ending = format!(" ({suffix})");
                    let mut length = 0;
                    let prefix: String = base
                        .chars()
                        .take_while(|character| {
                            length += character.len_utf16();
                            length <= 255 - ending.len()
                        })
                        .collect();
                    name = format!("{prefix}{ending}");
                    suffix += 1;
                }
                let position = first_empty_position(library, parent_id.as_deref(), None)?;
                let id = Uuid::new_v4().to_string();
                if path == selected_path {
                    selected_id = Some(id.clone());
                }
                library.entries.push(Entry {
                    id,
                    kind: EntryKind::Project,
                    name,
                    parent_id: parent_id.clone(),
                    path: Some(path),
                    position,
                });
            }
            Ok(())
        })?;
        Ok((library, selected_id.ok_or("未找到已登记的 worktree。")?))
    }

    fn rename(&self, id: &str, name: String) -> Result<Library, String> {
        self.update(|library| {
            library
                .entries
                .iter_mut()
                .find(|entry| entry.id == id)
                .ok_or("条目已不存在。")?
                .name = name;
            Ok(())
        })
    }

    pub(crate) fn delete(&self, id: &str) -> Result<Library, String> {
        self.update(|library| {
            if !library.entries.iter().any(|entry| entry.id == id) {
                return Err("条目已不存在。".into());
            }
            let mut removed = HashSet::from([id.to_owned()]);
            loop {
                let before = removed.len();
                for entry in &library.entries {
                    if entry
                        .parent_id
                        .as_ref()
                        .is_some_and(|parent| removed.contains(parent))
                    {
                        removed.insert(entry.id.clone());
                    }
                }
                if removed.len() == before {
                    break;
                }
            }
            library.entries.retain(|entry| !removed.contains(&entry.id));
            Ok(())
        })
    }

    fn move_entry(
        &self,
        id: &str,
        parent_id: Option<String>,
        position: Option<Position>,
    ) -> Result<Library, String> {
        self.update(|library| {
            let existing = library
                .entries
                .iter()
                .find(|entry| entry.id == id)
                .ok_or("条目已不存在。")?;
            let position = match position {
                Some(position) => position,
                None if existing.parent_id == parent_id => existing.position,
                None => first_empty_position(library, parent_id.as_deref(), Some(id))?,
            };
            let entry = library
                .entries
                .iter_mut()
                .find(|entry| entry.id == id)
                .ok_or("条目已不存在。")?;
            entry.parent_id = parent_id;
            entry.position = position;
            Ok(())
        })
    }
}

fn decode_library(bytes: &[u8]) -> Result<(Library, bool), String> {
    let mut document: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
    let version = document.get("version").and_then(serde_json::Value::as_u64);
    let migrated = matches!(version, Some(1 | 2));
    if version == Some(1) {
        let entries = document
            .get_mut("entries")
            .and_then(serde_json::Value::as_array_mut)
            .ok_or("项目库条目格式错误。")?;
        let mut offsets = HashMap::<Option<String>, u32>::new();
        for value in entries {
            let entry = value.as_object_mut().ok_or("项目库条目格式错误。")?;
            if entry.contains_key("position") {
                return Err("旧版项目库包含不支持的位置字段。".into());
            }
            let parent = match entry.get("parentId") {
                Some(serde_json::Value::Null) => None,
                Some(serde_json::Value::String(id)) => Some(id.clone()),
                _ => return Err("项目库父级格式错误。".into()),
            };
            let offset = offsets.entry(parent).or_default();
            entry.insert(
                "position".into(),
                serde_json::json!({"column": *offset % 8, "row": *offset / 8}),
            );
            *offset = offset.checked_add(1).ok_or("项目库条目过多。")?;
        }
        document["version"] = 2.into();
    }
    if migrated {
        document["version"] = 3.into();
    }
    serde_json::from_value(document)
        .map(|library| (library, migrated))
        .map_err(|error| error.to_string())
}

fn first_empty_position(
    library: &Library,
    parent_id: Option<&str>,
    except: Option<&str>,
) -> Result<Position, String> {
    let occupied: HashSet<_> = library
        .entries
        .iter()
        .filter(|entry| {
            entry.parent_id.as_deref() == parent_id && Some(entry.id.as_str()) != except
        })
        .map(|entry| entry.position)
        .collect();
    for offset in 0..=occupied.len() {
        let offset = u32::try_from(offset).map_err(|_| "项目库条目过多。")?;
        let position = Position {
            column: offset % 8,
            row: offset / 8,
        };
        if !occupied.contains(&position) {
            return Ok(position);
        }
    }
    Err("无法分配空闲网格。".into())
}

pub(crate) fn validate_name(name: &str) -> Result<(), String> {
    let invalid = name.is_empty()
        || name == "."
        || name == ".."
        || name.ends_with([' ', '.'])
        || name.encode_utf16().count() > 255
        || name.chars().all(char::is_whitespace)
        || name
            .chars()
            .any(|character| character.is_control() || "<>:\"/\\|?*".contains(character));
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|tail| {
                matches!(
                    tail,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        });
    if invalid || reserved {
        return Err("名称不符合文件夹命名规则，请检查非法字符、保留名称和末尾空格。".into());
    }
    Ok(())
}

fn validate_parent(library: &Library, parent_id: Option<&str>) -> Result<(), String> {
    if let Some(parent) = parent_id {
        if !library
            .entries
            .iter()
            .any(|entry| entry.id == parent && entry.kind == EntryKind::Folder)
        {
            return Err("目标文件夹已不存在。".into());
        }
    }
    Ok(())
}

fn validate(library: &Library) -> Result<(), String> {
    if library.version != 3 {
        return Err(format!("不支持的项目库版本 {}。", library.version));
    }
    if let Some(session) = &library.last_session {
        let mut paths = HashSet::new();
        for project in &session.projects {
            validate_name(&project.name)?;
            if project.library_id.as_deref().is_some_and(str::is_empty) {
                return Err("恢复会话的项目记录 ID 为空。".into());
            }
            if !Path::new(&project.path).is_absolute() || !paths.insert(project.path.as_str()) {
                return Err("恢复会话的项目路径无效或重复。".into());
            }
        }
        if session.active != "library" && !paths.contains(session.active.as_str()) {
            return Err("恢复会话的活动项目不存在。".into());
        }
    }
    let mut ids = HashMap::new();
    let mut names = HashSet::new();
    let mut paths = HashSet::new();
    let mut positions = HashSet::new();
    for entry in &library.entries {
        if entry.id.is_empty() || ids.insert(entry.id.as_str(), entry).is_some() {
            return Err("条目 ID 为空或重复。".into());
        }
        validate_name(&entry.name)?;
        if !positions.insert((entry.parent_id.as_deref(), entry.position)) {
            return Err("目标网格已被占用，请选择空白网格。".into());
        }
        if !names.insert((entry.parent_id.as_deref(), entry.name.to_lowercase())) {
            return Err(format!("目标文件夹中已有名为“{}”的条目。", entry.name));
        }
        match (&entry.kind, &entry.path) {
            (EntryKind::Folder, None) => (),
            (EntryKind::Project, Some(path))
                if Path::new(path).is_absolute() && paths.insert(path) => {}
            _ => return Err("条目类型、仓库路径无效或仓库路径重复。".into()),
        }
    }
    for entry in &library.entries {
        let mut seen = HashSet::from([entry.id.as_str()]);
        let mut parent = entry.parent_id.as_deref();
        while let Some(id) = parent {
            let ancestor = ids.get(id).ok_or("父文件夹不存在。")?;
            if ancestor.kind != EntryKind::Folder {
                return Err("父条目必须是文件夹。".into());
            }
            if !seen.insert(id) {
                return Err("文件夹不能移动到自身或其子文件夹中。".into());
            }
            parent = ancestor.parent_id.as_deref();
        }
    }
    Ok(())
}

fn entry_location(library: &Library, entry: &Entry) -> String {
    let mut names = vec![entry.name.as_str()];
    let mut parent = entry.parent_id.as_deref();
    while let Some(id) = parent {
        let Some(ancestor) = library.entries.iter().find(|item| item.id == id) else {
            break;
        };
        names.push(&ancestor.name);
        parent = ancestor.parent_id.as_deref();
    }
    names.push("项目");
    names.reverse();
    names.join(" / ")
}

pub(crate) fn announce(app: &tauri::AppHandle, library: Library) -> Result<Library, String> {
    app.emit_to("main", "project-library-changed", ())
        .map_err(|error| format!("项目库已保存，界面通知失败：{error}"))?;
    Ok(library)
}

#[tauri::command]
pub async fn library_load(app: tauri::AppHandle) -> Result<Library, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<LibraryState>().load())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn library_create_folder(
    app: tauri::AppHandle,
    parent_id: Option<String>,
    name: String,
) -> Result<Library, String> {
    tauri::async_runtime::spawn_blocking(move || {
        announce(
            &app,
            app.state::<LibraryState>().create_folder(parent_id, name)?,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn library_add_project(
    app: tauri::AppHandle,
    parent_id: Option<String>,
    name: Option<String>,
    path: String,
) -> Result<Library, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let result = app
            .state::<LibraryState>()
            .add_project(parent_id, name, Path::new(&path));
        if result
            .as_ref()
            .is_err_and(|error| error.starts_with("PROJECT_ALREADY_ADDED:"))
        {
            announce(&app, app.state::<LibraryState>().load()?)?;
        }
        let library = result?;
        announce(&app, library)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInspection {
    path: String,
    name: String,
    is_repository: bool,
    existing_id: Option<String>,
}

fn inspect_project(state: &LibraryState, path: &Path) -> Result<ProjectInspection, String> {
    let (path, is_repository) = Repository::inspect_directory(path)?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("项目")
        .to_owned();
    let path = path
        .to_str()
        .ok_or("项目路径需要使用有效的 Unicode 字符。")?
        .to_owned();
    let existing_id = state
        .load()?
        .entries
        .iter()
        .find(|entry| entry.path.as_deref() == Some(&path))
        .map(|entry| entry.id.clone());
    Ok(ProjectInspection {
        path,
        name,
        is_repository,
        existing_id,
    })
}

#[tauri::command]
pub async fn library_inspect_project(
    app: tauri::AppHandle,
    path: String,
) -> Result<ProjectInspection, String> {
    tauri::async_runtime::spawn_blocking(move || {
        inspect_project(&app.state::<LibraryState>(), Path::new(&path))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn library_pick_directory(
    window: tauri::WebviewWindow,
    initial_path: Option<String>,
    source_id: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source = source_id
            .map(|id| window.state::<LibraryState>().get_project(&id))
            .transpose()?;
        let source = source
            .as_ref()
            .and_then(|record| Path::new(&record.path).parent());
        crate::directory_picker::pick(
            &window,
            initial_path.as_deref().map(Path::new),
            source,
            "选择项目目录",
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn library_rename(
    app: tauri::AppHandle,
    id: String,
    name: String,
) -> Result<Library, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let library = app.state::<LibraryState>().rename(&id, name.clone())?;
        let rename = crate::project_windows::rename_project(&app, &id, &name);
        let library = announce(&app, library)?;
        rename.map_err(|error| format!("项目库已保存，项目窗口名称更新失败：{error}"))?;
        Ok(library)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn library_delete(app: tauri::AppHandle, id: String) -> Result<Library, String> {
    tauri::async_runtime::spawn_blocking(move || {
        announce(&app, app.state::<LibraryState>().delete(&id)?)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn library_move(
    app: tauri::AppHandle,
    id: String,
    parent_id: Option<String>,
    position: Option<Position>,
) -> Result<Library, String> {
    tauri::async_runtime::spawn_blocking(move || {
        announce(
            &app,
            app.state::<LibraryState>()
                .move_entry(&id, parent_id, position)?,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests;
