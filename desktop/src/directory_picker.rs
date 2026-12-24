use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
pub struct DirectoryPickerState(Mutex<Option<PathBuf>>);

fn nearest_directory(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() {
        return None;
    }
    path.ancestors()
        .find(|candidate| candidate.is_dir() && std::fs::read_dir(candidate).is_ok())
        .map(Path::to_path_buf)
}

fn initial_directory(
    initial: Option<&Path>,
    source: Option<&Path>,
    recent: Option<&Path>,
    home: &Path,
) -> Result<PathBuf, String> {
    [initial, source, recent, Some(home)]
        .into_iter()
        .flatten()
        .find_map(nearest_directory)
        .ok_or_else(|| "找不到可访问的初始目录。".into())
}

pub(crate) fn pick(
    window: &tauri::WebviewWindow,
    initial: Option<&Path>,
    source: Option<&Path>,
    title: &str,
) -> Result<Option<String>, String> {
    let state = window.state::<DirectoryPickerState>();
    let recent = state.0.lock().map_err(|_| "目录选择状态不可用。")?.clone();
    let home = window
        .app_handle()
        .path()
        .home_dir()
        .map_err(|error| error.to_string())?;
    let directory = initial_directory(initial, source, recent.as_deref(), &home)?;
    let selected = window
        .dialog()
        .file()
        .set_parent(window)
        .set_title(title)
        .set_directory(directory)
        .blocking_pick_folder();
    let Some(selected) = selected else {
        return Ok(None);
    };
    let path = selected
        .into_path()
        .map_err(|error| format!("无法读取所选目录：{error}"))?;
    let path = path
        .canonicalize()
        .map_err(|error| format!("无法访问所选目录：{error}"))?;
    *state.0.lock().map_err(|_| "目录选择状态不可用。")? = path.parent().map(Path::to_path_buf);
    Ok(Some(
        path.to_str()
            .ok_or("所选目录需要使用有效的 Unicode 字符。")?
            .to_owned(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_nearest_existing_parent_and_uses_context_in_order() {
        let root = std::env::temp_dir().join(format!(
            "gittrace-directory-picker-{}",
            uuid::Uuid::new_v4()
        ));
        let source = root.join("deep/projects");
        let recent = root.join("recent");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::create_dir(&recent).unwrap();
        assert_eq!(
            initial_directory(
                Some(&source.join("future/worktree")),
                Some(&recent),
                None,
                &root
            )
            .unwrap(),
            source
        );
        assert_eq!(
            initial_directory(
                Some(Path::new("relative")),
                Some(&source),
                Some(&recent),
                &root
            )
            .unwrap(),
            source
        );
        assert_eq!(
            initial_directory(None, None, Some(&recent), &root).unwrap(),
            recent
        );
        assert_eq!(initial_directory(None, None, None, &root).unwrap(), root);
        let file = source.join("file");
        std::fs::write(&file, "content").unwrap();
        assert_eq!(
            initial_directory(Some(&file), None, None, &root).unwrap(),
            source
        );
        std::fs::remove_dir_all(&root).unwrap();
    }
}
