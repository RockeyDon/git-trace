use super::store::validate_pair;
use crate::repository::{checked, run_bounded, Repository};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Clone, Debug, Default, serde::Serialize, PartialEq, Eq, Hash)]
pub struct Pair {
    pub name: String,
    pub email: String,
}

#[derive(Debug, Hash)]
pub struct Actual {
    pub effective: Pair,
    pub author: Pair,
    pub committer: Pair,
    pub worktree: Pair,
    pub common: Pair,
    pub issue: Option<String>,
}

#[cfg(test)]
thread_local! { static TEST_GLOBAL: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) }; }

#[cfg(test)]
pub(super) fn with_global<T>(path: PathBuf, task: impl FnOnce() -> T) -> T {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            TEST_GLOBAL.with(|value| *value.borrow_mut() = None);
        }
    }
    TEST_GLOBAL.with(|value| *value.borrow_mut() = Some(path));
    let _reset = Reset;
    task()
}

pub fn command(repo: &Repository) -> Command {
    let mut command = repo.git();
    // Match the interactive operation runner while retaining repository/environment isolation.
    command
        .env_remove("GIT_CONFIG_NOSYSTEM")
        .env_remove("GIT_CONFIG_GLOBAL");
    #[cfg(test)]
    TEST_GLOBAL.with(|value| {
        if let Some(path) = value.borrow().as_ref() {
            command
                .env("GIT_CONFIG_GLOBAL", path)
                .env("GIT_CONFIG_NOSYSTEM", "1");
        }
    });
    command
}

fn output(command: &mut Command) -> Result<std::process::Output, String> {
    run_bounded(command, "读取 Git 提交身份", 1024 * 1024)
}

fn get(repo: &Repository, args: &[&str], key: &str) -> Result<Option<String>, String> {
    let output = output(command(repo).arg("config").args(args).args(["--get", key]))?;
    if output.status.code() == Some(1) && output.stdout.is_empty() && output.stderr.is_empty() {
        return Ok(None);
    }
    let bytes = checked(output, "读取 Git 身份配置")?;
    let value = String::from_utf8(bytes).map_err(|_| "Git 身份不是有效 UTF-8。")?;
    Ok(Some(value.strip_suffix('\n').unwrap_or(&value).to_string()))
}

fn pair(repo: &Repository, args: &[&str]) -> Result<Pair, String> {
    Ok(Pair {
        name: get(repo, args, "user.name")?.unwrap_or_default(),
        email: get(repo, args, "user.email")?.unwrap_or_default(),
    })
}

fn ident(repo: &Repository, key: &str) -> Result<Pair, String> {
    let output = output(command(repo).args(["var", key]))?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr);
        if [
            "unable to auto-detect email address",
            "empty ident name",
            "no email was given",
            "no name was given",
        ]
        .iter()
        .any(|message| error.contains(message))
        {
            return Ok(Pair::default());
        }
        return Err(format!("读取 Git {key} 失败：{}", error.trim()));
    }
    let text = String::from_utf8(output.stdout).map_err(|_| "Git 提交身份不是有效 UTF-8。")?;
    let (name, tail) = text
        .rsplit_once(" <")
        .ok_or("Git 提交身份格式不符合约定。")?;
    let (email, _) = tail
        .split_once("> ")
        .ok_or("Git 提交身份格式不符合约定。")?;
    Ok(Pair {
        name: name.to_string(),
        email: email.to_string(),
    })
}

pub fn read(repo: &Repository, common: &Path) -> Result<Actual, String> {
    let effective = pair(repo, &[])?;
    let author = ident(repo, "GIT_AUTHOR_IDENT")?;
    let committer = ident(repo, "GIT_COMMITTER_IDENT")?;
    let common_path = common.join("config");
    let common = pair(
        repo,
        &[
            "--file",
            common_path.to_str().ok_or("Git 配置路径不是有效 UTF-8。")?,
            "--includes",
        ],
    )?;
    let enabled = get(repo, &["--bool"], "extensions.worktreeConfig")?.as_deref() == Some("true");
    let worktree = if enabled {
        pair(repo, &["--worktree"])?
    } else {
        Pair::default()
    };
    let issue = if validate_pair(&effective.name, &effective.email).is_err() {
        Some("当前 Git 的 user.name 或 user.email 缺失或无效，请选择或创建身份。".into())
    } else if (!worktree.name.is_empty() && worktree.name != common.name)
        || (!worktree.email.is_empty() && worktree.email != common.email)
    {
        Some(format!("当前 worktree 身份为 {} <{}>，与共享仓库 {} <{}> 不同，请处理 config.worktree 的 user.name / user.email。",
            effective.name, effective.email, common.name, common.email))
    } else if author != effective || committer != effective {
        Some(format!("实际作者为 {} <{}>，提交者为 {} <{}>，与 user.name / user.email 的 {} <{}> 不同，请处理 author.*、committer.* 或邮件环境覆盖。",
            author.name, author.email, committer.name, committer.email, effective.name, effective.email))
    } else {
        None
    };
    Ok(Actual {
        effective,
        author,
        committer,
        worktree,
        common,
        issue,
    })
}

pub fn validate_target(repo: &Repository, target: &Pair) -> Result<(), String> {
    for (key, expected) in [
        ("author.name", &target.name),
        ("author.email", &target.email),
        ("committer.name", &target.name),
        ("committer.email", &target.email),
    ] {
        if get(repo, &[], key)?.is_some_and(|value| value != *expected) {
            return Err(format!("Git {key} 覆盖与所选身份不同，请先处理该配置。"));
        }
    }
    Ok(())
}

pub struct ConfigEdit {
    path: PathBuf,
    lock: PathBuf,
    original: Vec<u8>,
    permissions: std::fs::Permissions,
    committed: bool,
}

impl ConfigEdit {
    pub fn prepare(repo: &Repository, common: &Path, identity: &Pair) -> Result<Self, String> {
        let path = common.join("config");
        let metadata = path
            .symlink_metadata()
            .map_err(|error| format!("读取仓库配置失败：{error}"))?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err("仓库 config 必须是普通文件，无法安全修改符号链接配置。".into());
        }
        let lock = common.join("config.lock");
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&lock)
            .map_err(|error| {
                format!("无法锁定仓库配置，请检查其他 Git 进程或 config.lock：{error}")
            })?;
        let mut edit = Self {
            path,
            lock,
            original: Vec::new(),
            permissions: metadata.permissions(),
            committed: false,
        };
        let metadata = edit
            .path
            .symlink_metadata()
            .map_err(|error| error.to_string())?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err("仓库 config 已变化，无法安全修改。".into());
        }
        edit.permissions = metadata.permissions();
        edit.original = fs::read(&edit.path).map_err(|error| error.to_string())?;
        file.write_all(&edit.original)
            .map_err(|error| error.to_string())?;
        drop(file);
        for (key, value) in [
            ("user.name", &identity.name),
            ("user.email", &identity.email),
        ] {
            let output = output(
                command(repo)
                    .arg("config")
                    .arg("--file")
                    .arg(&edit.lock)
                    .args(["--replace-all", key, value]),
            )?;
            checked(output, "写入仓库身份配置")?;
        }
        fs::set_permissions(&edit.lock, edit.permissions.clone())
            .map_err(|error| error.to_string())?;
        fs::File::open(&edit.lock)
            .and_then(|file| file.sync_all())
            .map_err(|error| error.to_string())?;
        Ok(edit)
    }

    pub fn commit(&mut self) -> Result<(), String> {
        fs::rename(&self.lock, &self.path).map_err(|error| format!("写入仓库身份失败：{error}"))?;
        self.committed = true;
        fs::File::open(self.path.parent().ok_or("Git 配置目录无效。")?)
            .and_then(|file| file.sync_all())
            .map_err(|error| format!("仓库身份已写入，但持久化确认失败：{error}"))
    }
}

impl Drop for ConfigEdit {
    fn drop(&mut self) {
        if !self.committed {
            let _ = fs::remove_file(&self.lock);
        }
    }
}
