use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Light,
    Dark,
    System,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub version: u32,
    pub mode: Mode,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            version: 1,
            mode: Mode::Light,
        }
    }
}

impl Config {
    fn validate(&self) -> Result<(), String> {
        if self.version != 1 {
            return Err(format!("不支持的主题配置版本：{}", self.version));
        }
        Ok(())
    }

    fn native(&self) -> Option<tauri::Theme> {
        match self.mode {
            Mode::Light => Some(tauri::Theme::Light),
            Mode::Dark => Some(tauri::Theme::Dark),
            Mode::System => None,
        }
    }
}

pub struct ConfigStore {
    path: Result<PathBuf, String>,
    current: Mutex<Option<Config>>,
}

impl ConfigStore {
    fn new(path: Result<PathBuf, String>) -> Self {
        Self {
            path,
            current: Mutex::new(None),
        }
    }

    fn ensure_loaded(&self, current: &mut Option<Config>) -> Result<(), String> {
        if current.is_some() {
            return Ok(());
        }
        let path = self.path.as_ref().map_err(Clone::clone)?;
        let config = match fs::read(path) {
            Ok(bytes) => {
                let config: Config = serde_json::from_slice(&bytes)
                    .map_err(|error| format!("主题配置解析失败（{}）：{error}", path.display()))?;
                config.validate()?;
                config
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let config = Config::default();
                let warning = self.write(&config)?;
                *current = Some(config.clone());
                if let Some(warning) = warning {
                    return Err(warning);
                }
                config
            }
            Err(error) => return Err(format!("无法读取主题配置（{}）：{error}", path.display())),
        };
        *current = Some(config);
        Ok(())
    }

    // A directory sync error follows the atomic commit. Return it separately so memory follows the committed file.
    fn write(&self, config: &Config) -> Result<Option<String>, String> {
        self.write_with_sync(config, |parent| fs::File::open(parent)?.sync_all())
    }

    fn write_with_sync(
        &self,
        config: &Config,
        sync: impl FnOnce(&std::path::Path) -> std::io::Result<()>,
    ) -> Result<Option<String>, String> {
        config.validate()?;
        let path = self.path.as_ref().map_err(Clone::clone)?;
        let parent = path.parent().ok_or("主题配置目录无效。")?;
        fs::create_dir_all(parent).map_err(|error| format!("无法创建主题配置目录：{error}"))?;
        let temporary = parent.join(format!(".theme-{}.tmp", uuid::Uuid::new_v4()));
        let result = (|| {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&temporary)?;
            let bytes = serde_json::to_vec_pretty(config).map_err(std::io::Error::other)?;
            file.write_all(&bytes)?;
            file.write_all(b"\n")?;
            file.sync_all()?;
            fs::rename(&temporary, path)
        })();
        if let Err(error) = result {
            let _ = fs::remove_file(&temporary);
            return Err(format!("无法保存主题配置（{}）：{error}", path.display()));
        }
        Ok(sync(parent).err().map(|error| {
            format!(
                "主题配置已保存，但持久化确认失败（{}）：{error}",
                path.display()
            )
        }))
    }

    fn load(&self, apply: impl FnOnce(&Config)) -> Result<Config, String> {
        let mut current = self.current.lock().map_err(|_| "主题配置状态不可用。")?;
        self.ensure_loaded(&mut current)?;
        let config = current.as_ref().expect("loaded theme");
        apply(config);
        Ok(config.clone())
    }

    fn save(
        &self,
        config: Config,
        apply: impl FnOnce(&Config),
        broadcast: impl FnOnce() -> Result<(), String>,
    ) -> Result<Config, String> {
        let mut current = self.current.lock().map_err(|_| "主题配置状态不可用。")?;
        config.validate()?;
        self.ensure_loaded(&mut current)?;
        let warning = self.write(&config)?;
        *current = Some(config.clone());
        apply(&config);
        broadcast().map_err(|error| format!("主题已保存并应用，但窗口通知失败：{error}"))?;
        if let Some(warning) = warning {
            return Err(warning);
        }
        Ok(config)
    }
}

pub fn setup(app: &mut tauri::App) {
    let path = app
        .path()
        .app_data_dir()
        .map(|path| path.join("theme.json"))
        .map_err(|error| format!("主题配置目录不可用：{error}"));
    let store = ConfigStore::new(path);
    // Keep startup usable. A failed initial read remains observable and retryable through theme_load.
    let _ = store.load(|config| app.set_theme(config.native()));
    app.manage(store);
}

fn background(theme: tauri::Theme) -> tauri::window::Color {
    match theme {
        tauri::Theme::Dark => tauri::window::Color(27, 34, 48, 255),
        _ => tauri::window::Color(255, 255, 255, 255),
    }
}

fn initialization_script(config: Option<&Config>) -> String {
    let value = config.map_or_else(
        || "null".to_string(),
        |config| serde_json::to_string(config).expect("theme serializes"),
    );
    include_str!("theme-bootstrap.js").replace("__GITTRACE_THEME_CONFIG__", &value)
}

pub fn window_builder<'a>(
    app: &'a tauri::AppHandle,
    label: &str,
) -> WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle> {
    // Snapshot only. WebKit construction can wait for the UI thread, so no store lock crosses build().
    let config = app.state::<ConfigStore>().load(|_| {}).ok();
    let initial = if config
        .as_ref()
        .is_some_and(|config| config.mode == Mode::Dark)
    {
        tauri::Theme::Dark
    } else {
        tauri::Theme::Light
    };
    let revealed = AtomicBool::new(false);
    WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .visible(false)
        .background_color(background(initial))
        .initialization_script(initialization_script(config.as_ref()))
        .disable_drag_drop_handler()
        .on_page_load(move |window, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished
                && !revealed.swap(true, Ordering::Relaxed)
            {
                let result = (|| {
                    window.set_background_color(Some(background(window.theme()?)))?;
                    window.show()?;
                    window.set_focus()
                })();
                if let Err(error) = result {
                    eprintln!("无法显示已加载的主题窗口：{error}");
                }
            }
        })
}

pub fn native_theme_changed(window: &tauri::Window, theme: tauri::Theme) {
    if let Err(error) = window.set_background_color(Some(background(theme))) {
        eprintln!("无法更新窗口背景：{error}");
    }
}

#[tauri::command]
pub async fn theme_load(app: tauri::AppHandle) -> Result<Config, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<ConfigStore>()
            .load(|config| app.set_theme(config.native()))
    })
    .await
    .map_err(|error| format!("主题读取任务失败：{error}"))?
}

#[tauri::command]
pub async fn theme_save(app: tauri::AppHandle, config: Config) -> Result<Config, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<ConfigStore>().save(
            config,
            |config| app.set_theme(config.native()),
            || {
                app.emit("theme-changed", ())
                    .map_err(|error| error.to_string())
            },
        )
    })
    .await
    .map_err(|error| format!("主题保存任务失败：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bootstrap_embeds_validated_modes_and_keeps_configuration_errors_observable() {
        for mode in [Mode::Light, Mode::Dark, Mode::System] {
            let config = Config { version: 1, mode };
            let script = initialization_script(Some(&config));
            assert!(!script.contains("__GITTRACE_THEME_CONFIG__"));
            let value = script
                .lines()
                .find_map(|line| line.trim().strip_prefix("const config = "))
                .unwrap();
            let embedded: Config = serde_json::from_str(value.trim_end_matches(';')).unwrap();
            assert_eq!(embedded, config);
        }
        let script = initialization_script(None);
        assert!(script.contains("const config = null;"));
        assert!(!script.contains("window.__GITTRACE_THEME__"));
        assert!(script.contains("new MutationObserver"));
        assert!(script.contains("root.dataset.theme = theme;"));
        assert!(script.contains("var(--canvas,"));
    }

    #[test]
    fn native_background_matches_document_canvas_for_both_appearances() {
        assert_eq!(
            background(tauri::Theme::Dark),
            tauri::window::Color(27, 34, 48, 255)
        );
        assert_eq!(
            background(tauri::Theme::Light),
            tauri::window::Color(255, 255, 255, 255)
        );
    }

    struct Directory(PathBuf);
    impl Directory {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("gittrace-theme-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn store(&self) -> ConfigStore {
            ConfigStore::new(Ok(self.0.join("theme.json")))
        }
    }
    impl Drop for Directory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn creates_light_default_and_round_trips_all_modes() {
        let directory = Directory::new();
        assert_eq!(directory.store().load(|_| {}).unwrap(), Config::default());
        for mode in [Mode::Light, Mode::Dark, Mode::System] {
            let config = Config { version: 1, mode };
            assert_eq!(
                directory
                    .store()
                    .save(config.clone(), |_| {}, || Ok(()))
                    .unwrap(),
                config
            );
            assert_eq!(directory.store().load(|_| {}).unwrap(), config);
        }
    }

    #[test]
    fn rejects_invalid_files_on_load_and_save_without_overwriting() {
        let directory = Directory::new();
        for bytes in [
            "{",
            r#"{"version":2,"mode":"dark"}"#,
            r#"{"version":1,"mode":"auto"}"#,
            r#"{"version":1,"mode":"dark","extra":1}"#,
        ] {
            let path = directory.0.join("theme.json");
            fs::write(&path, bytes).unwrap();
            let store = directory.store();
            assert!(store.load(|_| panic!("invalid theme applied")).is_err());
            assert!(store
                .save(
                    Config::default(),
                    |_| panic!("invalid theme applied"),
                    || panic!("invalid theme broadcast")
                )
                .is_err());
            assert_eq!(fs::read_to_string(path).unwrap(), bytes);
        }
    }

    #[test]
    fn failed_write_preserves_memory_and_does_not_apply_or_broadcast() {
        let directory = Directory::new();
        let store = directory.store();
        let initial = store.load(|_| {}).unwrap();
        fs::remove_file(directory.0.join("theme.json")).unwrap();
        fs::create_dir(directory.0.join("theme.json")).unwrap();
        assert!(store
            .save(
                Config {
                    version: 1,
                    mode: Mode::Dark
                },
                |_| panic!("applied"),
                || panic!("broadcast")
            )
            .is_err());
        assert_eq!(store.load(|_| {}).unwrap(), initial);
        assert!(fs::read_dir(&directory.0).unwrap().all(|entry| !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .ends_with(".tmp")));
    }

    #[test]
    fn directory_sync_failure_reports_committed_file() {
        let directory = Directory::new();
        let store = directory.store();
        let config = Config {
            version: 1,
            mode: Mode::Dark,
        };
        let warning = store
            .write_with_sync(&config, |_| Err(std::io::Error::other("sync failed")))
            .unwrap();
        assert!(warning.unwrap().contains("已保存"));
        assert_eq!(directory.store().load(|_| {}).unwrap(), config);
    }

    #[test]
    fn broadcast_failure_reports_committed_state_and_native_modes_are_explicit() {
        let directory = Directory::new();
        let store = directory.store();
        let config = Config {
            version: 1,
            mode: Mode::Dark,
        };
        let error = store
            .save(
                config.clone(),
                |saved| assert_eq!(saved.native(), Some(tauri::Theme::Dark)),
                || Err("event failed".into()),
            )
            .unwrap_err();
        assert!(error.contains("已保存并应用"));
        assert_eq!(store.load(|_| {}).unwrap(), config);
        assert_eq!(directory.store().load(|_| {}).unwrap(), config);
        assert_eq!(Config::default().native(), Some(tauri::Theme::Light));
        assert_eq!(
            Config {
                version: 1,
                mode: Mode::System
            }
            .native(),
            None
        );
    }

    #[test]
    fn unavailable_path_and_initial_parse_errors_remain_retryable() {
        let store = ConfigStore::new(Err("directory unavailable".into()));
        assert_eq!(store.load(|_| {}).unwrap_err(), "directory unavailable");
        let directory = Directory::new();
        let store = directory.store();
        fs::write(directory.0.join("theme.json"), "{").unwrap();
        assert!(store.load(|_| {}).is_err());
        assert!(store.load(|_| {}).is_err());
        fs::write(
            directory.0.join("theme.json"),
            r#"{"version":1,"mode":"system"}"#,
        )
        .unwrap();
        assert_eq!(store.load(|_| {}).unwrap().mode, Mode::System);
    }

    #[test]
    fn saves_serialize_apply_and_broadcast() {
        let directory = Directory::new();
        let store = directory.store();
        let events = Mutex::new(Vec::new());
        std::thread::scope(|scope| {
            for mode in [Mode::Dark, Mode::System] {
                let store = &store;
                let events = &events;
                scope.spawn(move || {
                    store
                        .save(
                            Config { version: 1, mode },
                            |_| events.lock().unwrap().push((mode, "apply")),
                            || {
                                events.lock().unwrap().push((mode, "broadcast"));
                                Ok(())
                            },
                        )
                        .unwrap();
                });
            }
        });
        let events = events.lock().unwrap();
        assert_eq!(events.len(), 4);
        assert_eq!(events[0].0, events[1].0);
        assert_eq!(events[2].0, events[3].0);
        assert_eq!((events[0].1, events[1].1), ("apply", "broadcast"));
        let current = store.load(|_| {}).unwrap();
        assert_eq!(current.mode, events[3].0);
    }
}
