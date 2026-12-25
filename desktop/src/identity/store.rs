use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Identity {
    pub id: String,
    pub name: String,
    pub email: String,
}

pub fn validate_pair(name: &str, email: &str) -> Result<(), String> {
    if name.trim().is_empty() || email.trim().is_empty() {
        return Err("身份名称和邮箱不能为空。".into());
    }
    if name != name.trim() || email != email.trim() {
        return Err("身份名称和邮箱不能含首尾空白。".into());
    }
    if email.chars().any(char::is_whitespace)
        || email.split('@').count() != 2
        || email.starts_with('@')
        || email.ends_with('@')
    {
        return Err("请输入有效的邮箱地址。".into());
    }
    if name
        .chars()
        .chain(email.chars())
        .any(|value| value.is_control() || matches!(value, '<' | '>'))
    {
        return Err("身份名称和邮箱不能包含控制字符或尖括号。".into());
    }
    Ok(())
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Library {
    pub version: u32,
    pub revision: u64,
    pub identities: Vec<Identity>,
    pub bindings: BTreeMap<String, String>,
}

impl Default for Library {
    fn default() -> Self {
        Self {
            version: 1,
            revision: 0,
            identities: Vec::new(),
            bindings: BTreeMap::new(),
        }
    }
}

impl Library {
    fn validate(&self) -> Result<(), String> {
        if self.version != 1 {
            return Err(format!("不支持的身份配置版本：{}", self.version));
        }
        let mut ids = HashSet::new();
        let mut pairs = HashSet::new();
        for identity in &self.identities {
            if uuid::Uuid::parse_str(&identity.id).is_err() || !ids.insert(identity.id.as_str()) {
                return Err("身份配置含无效或重复标识。".into());
            }
            validate_pair(&identity.name, &identity.email)?;
            if !pairs.insert((&identity.name, &identity.email)) {
                return Err("身份配置含重复名称和邮箱。".into());
            }
        }
        for (path, id) in &self.bindings {
            if !std::path::Path::new(path).is_absolute() || !ids.contains(id.as_str()) {
                return Err("身份配置含无效仓库绑定。".into());
            }
        }
        Ok(())
    }

    pub fn remove(&mut self, id: &str) -> Result<(), String> {
        if !self.identities.iter().any(|entry| entry.id == id) {
            return Err("身份已删除，请刷新后重试。".into());
        }
        self.identities.retain(|entry| entry.id != id);
        self.bindings.retain(|_, value| value != id);
        Ok(())
    }

    pub fn add(&mut self, name: String, email: String) -> Result<String, String> {
        let name = name.trim().to_string();
        let email = email.trim().to_string();
        validate_pair(&name, &email)?;
        if let Some(identity) = self
            .identities
            .iter()
            .find(|identity| identity.name == name && identity.email == email)
        {
            return Ok(identity.id.clone());
        }
        let id = uuid::Uuid::new_v4().to_string();
        self.identities.push(Identity {
            id: id.clone(),
            name,
            email,
        });
        Ok(id)
    }
}

struct LibraryLock {
    path: PathBuf,
    _file: fs::File,
}
impl Drop for LibraryLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

#[derive(Clone)]
pub struct IdentityStore {
    path: PathBuf,
    pub(super) mutation: Arc<Mutex<()>>,
}

impl IdentityStore {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            mutation: Arc::new(Mutex::new(())),
        }
    }

    pub(super) fn read(&self) -> Result<Library, String> {
        match fs::read(&self.path) {
            Ok(bytes) => {
                let library: Library = serde_json::from_slice(&bytes)
                    .map_err(|error| format!("身份配置解析失败：{error}"))?;
                library.validate()?;
                Ok(library)
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Library::default()),
            Err(error) => Err(format!("读取身份配置失败：{error}")),
        }
    }

    pub(super) fn write(&self, library: &mut Library) -> Result<(), String> {
        library.validate()?;
        let parent = self.path.parent().ok_or("身份配置目录无效。")?;
        fs::create_dir_all(parent).map_err(|error| format!("创建身份配置目录失败：{error}"))?;
        let lock_path = parent.join("identities.json.lock");
        let lock = OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&lock_path)
            .map_err(|error| format!("无法锁定身份配置，请检查 identities.json.lock：{error}"))?;
        let _lock = LibraryLock {
            path: lock_path,
            _file: lock,
        };
        if self.read()?.revision != library.revision {
            return Err("身份配置已由其他进程更新，请刷新后重试。".into());
        }
        library.revision = library
            .revision
            .checked_add(1)
            .ok_or("身份配置版本计数已耗尽。")?;
        let temporary = parent.join(format!(".identities-{}.tmp", uuid::Uuid::new_v4()));
        let result = (|| {
            let mut file = OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o600)
                .open(&temporary)?;
            file.write_all(&serde_json::to_vec_pretty(library).map_err(std::io::Error::other)?)?;
            file.write_all(b"\n")?;
            file.sync_all()?;
            fs::rename(&temporary, &self.path)?;
            fs::File::open(parent)?.sync_all()
        })();
        if let Err(error) = result {
            let _ = fs::remove_file(&temporary);
            return Err(format!("保存身份配置失败：{error}"));
        }
        Ok(())
    }
}
