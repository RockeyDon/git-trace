use crate::repository::{checked, Repository};
use std::collections::HashMap;
use std::os::unix::ffi::OsStringExt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, Weak};

type Registry = Mutex<HashMap<PathBuf, Weak<Mutex<()>>>>;
static LOCKS: OnceLock<Registry> = OnceLock::new();

pub fn common_directory(repository: &Repository) -> Result<PathBuf, String> {
    let output = repository
        .git()
        .args(["rev-parse", "--path-format=absolute", "--git-common-dir"])
        .output()
        .map_err(|error| format!("Could not discover shared repository directory: {error}"))?;
    let mut bytes = checked(output, "discover shared repository directory")?;
    if bytes.last() == Some(&b'\n') {
        bytes.pop();
    }
    if bytes.is_empty() {
        return Err("Git returned an empty shared repository directory.".into());
    }
    PathBuf::from(std::ffi::OsString::from_vec(bytes))
        .canonicalize()
        .map_err(|error| format!("Could not normalize shared repository directory: {error}"))
}

pub fn for_repository(repository: &Repository) -> Result<Arc<Mutex<()>>, String> {
    let common = common_directory(repository)?;
    let mut registry = LOCKS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|_| "Shared repository locks are unavailable.".to_string())?;
    registry.retain(|_, lock| lock.strong_count() > 0);
    if let Some(lock) = registry.get(&common).and_then(Weak::upgrade) {
        return Ok(lock);
    }
    let lock = Arc::new(Mutex::new(()));
    registry.insert(common, Arc::downgrade(&lock));
    Ok(lock)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn linked_worktrees_share_lock_and_other_repositories_remain_independent() {
        let directory =
            std::env::temp_dir().join(format!("gittrace-shared-locks-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let run = |args: &[&str]| {
            let output = Command::new("/usr/bin/git")
                .current_dir(&directory)
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        run(&["init", "--quiet", "main"]);
        run(&[
            "-C",
            "main",
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "Initial",
        ]);
        run(&[
            "-C",
            "main",
            "worktree",
            "add",
            "--quiet",
            "-b",
            "linked",
            "../linked",
        ]);
        run(&["init", "--quiet", "other"]);
        let main = Repository::discover(&directory.join("main")).unwrap();
        let linked = Repository::discover(&directory.join("linked")).unwrap();
        let other = Repository::discover(&directory.join("other")).unwrap();
        let main_lock = for_repository(&main).unwrap();
        let linked_lock = for_repository(&linked).unwrap();
        let other_lock = for_repository(&other).unwrap();
        assert!(Arc::ptr_eq(&main_lock, &linked_lock));
        assert!(!Arc::ptr_eq(&main_lock, &other_lock));
        let guard = main_lock.lock().unwrap();
        assert!(linked_lock.try_lock().is_err());
        assert!(other_lock.try_lock().is_ok());
        drop(guard);
        assert!(linked_lock.try_lock().is_ok());
        std::fs::remove_dir_all(&directory).unwrap();
    }
}
