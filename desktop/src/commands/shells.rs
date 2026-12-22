use nix::sys::signal::{killpg, Signal};
use nix::unistd::{Pid, Uid, User};
use serde::Serialize;
use std::collections::HashSet;
use std::io::Read;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_STDOUT: usize = 1024 * 1024;
const PATH_MARKER: &str = "\x1eGITTRACE_PATH\x1f";
const SHELL_NAMES: [&str; 6] = ["zsh", "bash", "fish", "sh", "dash", "ksh"];

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShellInfo {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShellCatalog {
    pub(crate) default_id: String,
    pub(crate) shells: Vec<ShellInfo>,
}

pub(crate) fn account() -> Result<User, String> {
    User::from_uid(Uid::current())
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "无法读取当前用户的登录账户".into())
}

fn shell_info(candidate: &Path) -> Result<ShellInfo, String> {
    let name = candidate
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Shell 路径无效")?;
    if !SHELL_NAMES.contains(&name) {
        return Err("仅支持 sh、zsh、bash、dash、ksh、fish".into());
    }
    let canonical = candidate
        .canonicalize()
        .map_err(|error| format!("Shell 不可用（{}）：{error}", candidate.display()))?;
    let metadata = canonical.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file() || metadata.permissions().mode() & 0o111 == 0 {
        return Err(format!(
            "Shell 必须是具有执行权限的普通文件：{}",
            canonical.display()
        ));
    }
    let path = canonical
        .to_str()
        .ok_or("Shell 路径不是有效 UTF-8")?
        .to_owned();
    Ok(ShellInfo {
        id: path.clone(),
        name: name.into(),
        path,
    })
}

fn read_bounded(mut stdout: impl Read) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    (&mut stdout)
        .take((MAX_STDOUT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > MAX_STDOUT {
        return Err("登录 Shell 输出超过 1 MiB".into());
    }
    Ok(bytes)
}

fn login_path(user: &User) -> Result<String, String> {
    let mut child = Command::new(&user.shell)
        .args([
            "-l",
            "-c",
            "printf '\\036GITTRACE_PATH\\037%s\\036' \"$PATH\"",
        ])
        .current_dir(&user.dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .map_err(|error| format!("启动登录 Shell 失败：{error}"))?;
    let process_id = Pid::from_raw(child.id() as i32);
    let deadline = Instant::now() + DISCOVERY_TIMEOUT;
    let result = (|| {
        let stdout = child.stdout.take().ok_or("无法读取登录环境")?;
        let (sender, receiver) = mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("shell-discovery-stdout".into())
            .spawn(move || {
                let _ = sender.send(read_bounded(stdout));
            })
            .map_err(|error| format!("读取登录环境失败：{error}"))?;
        let mut output = None;
        let mut status = None;
        loop {
            if Instant::now() >= deadline {
                return Err("扫描 Shell 超时（5 秒）".into());
            }
            if output.is_none() {
                match receiver.recv_timeout(
                    Duration::from_millis(10)
                        .min(deadline.saturating_duration_since(Instant::now())),
                ) {
                    Ok(bytes) => output = Some(bytes?),
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        return Err("读取登录环境失败".into())
                    }
                }
            } else {
                std::thread::sleep(
                    Duration::from_millis(10)
                        .min(deadline.saturating_duration_since(Instant::now())),
                );
            }
            if status.is_none() {
                status = child.try_wait().map_err(|error| error.to_string())?;
            }
            if let Some(status) = status {
                if !status.success() {
                    return Err("登录 Shell 读取环境失败".into());
                }
                if let Some(bytes) = output {
                    return parse_login_path(&bytes);
                }
            }
        }
    })();
    // Login startup scripts can leave descendants holding stdout open. Kill the whole group on every exit path.
    let _ = killpg(process_id, Signal::SIGKILL);
    let _ = child.wait();
    result
}

fn parse_login_path(bytes: &[u8]) -> Result<String, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "登录 Shell 返回的 PATH 不是有效 UTF-8")?;
    text.rsplit_once(PATH_MARKER)
        .and_then(|(_, tail)| tail.split_once('\x1e'))
        .map(|(path, _)| path.to_owned())
        .ok_or_else(|| "登录 Shell 未返回有效 PATH".into())
}

pub(crate) fn discover() -> Result<ShellCatalog, String> {
    let user = account()?;
    // Validate the original basename before resolving symlinks (for example /bin/sh -> dash).
    let default_shell = shell_info(&user.shell)?;
    let path = login_path(&user)?;
    let list = std::fs::read_to_string("/etc/shells")
        .map_err(|error| format!("读取系统 Shell 清单失败：{error}"))?;
    let candidates = list
        .lines()
        .map(|line| line.split('#').next().unwrap_or_default().trim())
        .filter(|line| !line.is_empty())
        .map(PathBuf::from)
        .chain(std::env::split_paths(&path).flat_map(|directory| {
            let directory = if directory.is_absolute() {
                directory
            } else {
                user.dir.join(directory)
            };
            SHELL_NAMES.map(|name| directory.join(name))
        }));
    let default_id = default_shell.id.clone();
    let mut seen = HashSet::from([default_id.clone()]);
    let mut shells = vec![default_shell];
    for candidate in candidates {
        if !candidate.is_absolute() {
            continue;
        }
        if let Ok(shell) = shell_info(&candidate) {
            if seen.insert(shell.id.clone()) {
                shells.push(shell);
            }
        }
    }
    Ok(ShellCatalog { default_id, shells })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_DIRECTORY: AtomicU64 = AtomicU64::new(0);

    #[test]
    fn parses_marked_path_amid_startup_output() {
        assert_eq!(
            parse_login_path(b"welcome\n\x1eGITTRACE_PATH\x1f/bin:/usr/bin\x1egoodbye").unwrap(),
            "/bin:/usr/bin"
        );
        assert!(parse_login_path(b"/bin:/usr/bin").is_err());
        assert!(parse_login_path(b"\x1eGITTRACE_PATH\x1f/bin").is_err());
    }

    #[test]
    fn bounds_login_stdout() {
        assert_eq!(
            read_bounded(&vec![b'x'; MAX_STDOUT][..]).unwrap().len(),
            MAX_STDOUT
        );
        assert!(read_bounded(&vec![b'x'; MAX_STDOUT + 1][..]).is_err());
    }

    #[test]
    fn preserves_supported_symlink_name_and_validates_target() {
        let directory = std::env::temp_dir().join(format!(
            "gittrace-shells-{}-{}",
            std::process::id(),
            NEXT_DIRECTORY.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&directory).unwrap();
        let target = directory.join("actual-executable");
        fs::write(&target, "#!/bin/sh\n").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o700)).unwrap();
        for name in ["fish", "sh"] {
            let alias = directory.join(name);
            symlink(&target, &alias).unwrap();
            let shell = shell_info(&alias).unwrap();
            assert_eq!(shell.name, name);
            assert_eq!(shell.path, target.canonicalize().unwrap().to_str().unwrap());
            assert_eq!(shell.id, shell.path);
        }
        assert!(shell_info(&target).is_err());
        fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();
        assert!(shell_info(&directory.join("fish")).is_err());
        let shell_directory = directory.join("bash");
        fs::create_dir(&shell_directory).unwrap();
        assert!(shell_info(&shell_directory).is_err());
        fs::remove_dir_all(directory).unwrap();
    }
}
