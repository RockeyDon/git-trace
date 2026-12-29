use super::*;
use std::sync::mpsc;
use std::time::{Duration, Instant};

const SEARCH_SCAN_LIMIT: usize = 300;
const SEARCH_MATCH_LIMIT: usize = 30;
const SEARCH_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_SEARCH_POSITION: usize = 9_007_199_254_740_991 - SEARCH_SCAN_LIMIT;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySearch {
    matches: Vec<CommitSummary>,
    next_position: Option<usize>,
    scanned: usize,
}

impl Repository {
    pub fn search_history(
        &self,
        snapshot: Cursor,
        query: &str,
        position: usize,
    ) -> Result<HistorySearch, String> {
        snapshot.validate()?;
        if query.trim().is_empty() || query.chars().count() > 512 {
            return Err(
                "History search requires a nonempty query of at most 512 characters.".to_string(),
            );
        }
        if position > MAX_SEARCH_POSITION {
            return Err("Invalid history search position.".to_string());
        }
        if snapshot.tips.is_empty() {
            if position != 0 {
                return Err("Invalid history search position for an empty snapshot.".to_string());
            }
            return Ok(HistorySearch {
                matches: Vec::new(),
                next_position: None,
                scanned: 0,
            });
        }
        let mut command = self.git();
        command
            .arg("log")
            .args(COMMIT_ARGS)
            .args(["--topo-order", SUMMARY_FORMAT, "--stdin"])
            .arg(format!("--skip={position}"))
            .arg(format!("--max-count={}", SEARCH_SCAN_LIMIT + 1));
        let output = run_search(
            &mut command,
            &snapshot.tips,
            SEARCH_TIMEOUT,
            MAX_COMMIT_BYTES,
        )?;
        if !output.status.success() {
            let message = git_failure("search commit history", output.status, &output.stderr);
            if display(&output.stderr).contains("bad object")
                || display(&output.stderr).contains("bad revision")
            {
                return Err(format!(
                    "HISTORY_SNAPSHOT_EXPIRED: {message}. Reload history."
                ));
            }
            return Err(message);
        }
        search_results(&output.stdout, query, position)
    }
}

fn search_results(bytes: &[u8], query: &str, position: usize) -> Result<HistorySearch, String> {
    let max_fields = (SEARCH_SCAN_LIMIT + 1) * 5;
    if bytes
        .iter()
        .filter(|&&byte| byte == 0)
        .take(max_fields + 1)
        .count()
        > max_fields
    {
        return Err(malformed("history search"));
    }
    let fields = records(bytes, 0, "history search")?;
    let (rows, remainder) = fields.as_chunks::<5>();
    if !remainder.is_empty() || rows.len() > SEARCH_SCAN_LIMIT + 1 {
        return Err(malformed("history search"));
    }
    let commits = rows
        .iter()
        .map(|row| parse_summary(row))
        .collect::<Result<Vec<_>, _>>()?;
    let needle = query.to_lowercase();
    let mut matches = Vec::new();
    let mut scanned = 0;
    for commit in commits.into_iter().take(SEARCH_SCAN_LIMIT) {
        scanned += 1;
        if [&commit.subject, &commit.author, &commit.oid]
            .iter()
            .any(|value| value.to_lowercase().contains(&needle))
        {
            matches.push(commit);
            if matches.len() == SEARCH_MATCH_LIMIT {
                break;
            }
        }
    }
    let next_position = (scanned < rows.len()).then_some(position + scanned);
    Ok(HistorySearch {
        matches,
        next_position,
        scanned,
    })
}

fn run_search(
    command: &mut Command,
    tips: &[String],
    timeout: Duration,
    limit: usize,
) -> Result<Output, String> {
    let action = "search commit history";
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not start Git to {action}: {error}"))?;
    let mut stdin = child.stdin.take().expect("piped Git stdin");
    let stdout = child.stdout.take().expect("piped Git stdout");
    let stderr = child.stderr.take().expect("piped Git stderr");
    let deadline = Instant::now() + timeout;
    std::thread::scope(|scope| {
        let (sender, receiver) = mpsc::channel();
        let written = sender.clone();
        scope.spawn(move || {
            let result = (|| {
                for tip in tips {
                    writeln!(stdin, "{tip}")?;
                }
                Ok(Vec::new())
            })();
            drop(stdin);
            let _ = written.send((0, result));
        });
        for (stream, reader, maximum) in [
            (1, Box::new(stdout) as Box<dyn Read + Send>, limit),
            (
                2,
                Box::new(stderr) as Box<dyn Read + Send>,
                MAX_ERROR_BYTES as usize,
            ),
        ] {
            let sender = sender.clone();
            scope.spawn(move || {
                let mut bytes = Vec::new();
                let result = reader
                    .take(maximum as u64 + 1)
                    .read_to_end(&mut bytes)
                    .and_then(|_| {
                        if bytes.len() > maximum {
                            Err(io::Error::other(format!(
                                "Git search stream {stream} exceeds {maximum} bytes."
                            )))
                        } else {
                            Ok(bytes)
                        }
                    });
                let _ = sender.send((stream, result));
            });
        }
        drop(sender);
        let mut output = Vec::new();
        let mut errors = Vec::new();
        let mut write_error = None;
        let result = (|| {
            for _ in 0..3 {
                let remaining = deadline.saturating_duration_since(Instant::now());
                let (stream, result) = receiver.recv_timeout(remaining).map_err(|_| {
                    "Git history search timed out or its output reader stopped.".to_string()
                })?;
                match (stream, result) {
                    (0, Err(error)) => write_error = Some(error),
                    (1, Ok(bytes)) => output = bytes,
                    (2, Ok(bytes)) => errors = bytes,
                    (_, Err(error)) => return Err(format!("Could not {action}: {error}")),
                    _ => {}
                }
            }
            loop {
                if let Some(status) = child
                    .try_wait()
                    .map_err(|error| format!("Could not wait for Git search: {error}"))?
                {
                    if status.success() {
                        if let Some(error) = write_error {
                            return Err(format!("Could not write Git search input: {error}"));
                        }
                    }
                    return Ok(Output {
                        status,
                        stdout: output,
                        stderr: errors,
                    });
                }
                if Instant::now() >= deadline {
                    return Err("Git history search timed out.".to_string());
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        })();
        if result.is_err() {
            let _ = child.kill();
        }
        let reaped = child
            .wait()
            .map_err(|error| format!("Could not reap Git search: {error}"));
        match result {
            Err(error) => Err(error),
            Ok(output) => {
                reaped?;
                Ok(output)
            }
        }
    })
}

#[cfg(test)]
mod tests;
