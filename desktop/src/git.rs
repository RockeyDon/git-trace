use serde::{Deserialize, Serialize};
use std::ffi::OsStr;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::ops::Range;
use std::os::unix::ffi::OsStrExt;
use std::path::PathBuf;
use std::process::{Command, ExitStatus, Output, Stdio};

const REPOSITORY: &str = "/Users/rockeydon/Projects/ai-precisecheck/knowledge-admin";
const GIT: &str = "/usr/bin/git";
const PAGE_SIZE: usize = 30;
const MAX_CURSOR_OFFSET: usize = 9_007_199_254_740_991 - PAGE_SIZE;
const MAX_DIFF_BYTES: usize = 1024 * 1024;
const MAX_ERROR_BYTES: u64 = 8192;
const SUMMARY_FORMAT: &str = "--format=%H%x00%P%x00%s%x00%an%x00%cI";
const DETAIL_FORMAT: &str = "--format=%H%x00%P%x00%s%x00%an%x00%cI%x00%ae%x00%B";
const COMMIT_ARGS: &[&str] = &[
    "--no-patch",
    "--no-notes",
    "--no-show-signature",
    "--no-decorate",
    "--encoding=UTF-8",
    "-z",
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    repository: String,
    head: Option<String>,
    refs: Vec<GitRef>,
    commits: Vec<CommitSummary>,
    cursor: Cursor,
    next_cursor: Option<Cursor>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Cursor {
    offset: usize,
    tips: Vec<String>,
}

impl Cursor {
    fn validate(&self) -> Result<(), String> {
        if self.offset > MAX_CURSOR_OFFSET
            || !self.offset.is_multiple_of(PAGE_SIZE)
            || (self.tips.is_empty() && self.offset != 0)
            || self.tips.iter().any(|tip| !is_oid(tip.as_bytes()))
        {
            return Err("Invalid history cursor.".to_string());
        }
        Ok(())
    }
}

#[derive(Debug, Serialize)]
struct GitRef {
    name: String,
    oid: String,
    kind: RefKind,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum RefKind {
    Branch,
    Remote,
    Tag,
}

#[derive(Debug, Serialize)]
struct CommitSummary {
    oid: String,
    parents: Vec<String>,
    subject: String,
    author: String,
    date: String,
}

#[derive(Debug, Serialize)]
pub struct CommitDetail {
    #[serde(flatten)]
    summary: CommitSummary,
    email: String,
    message: String,
    files: Vec<FileSummary>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileSummary {
    status: String,
    path: String,
    old_path: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct FileDiff {
    kind: DiffKind,
    text: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum DiffKind {
    Text,
    Binary,
    Empty,
    TooLarge,
}

impl FileDiff {
    fn state(kind: DiffKind) -> Self {
        Self {
            kind,
            text: String::new(),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
struct FileChange {
    status: String,
    path: Vec<u8>,
    old_path: Option<Vec<u8>>,
}

impl From<FileChange> for FileSummary {
    fn from(file: FileChange) -> Self {
        Self {
            status: file.status,
            path: display(&file.path),
            old_path: file.old_path.as_deref().map(display),
        }
    }
}

pub struct Repository {
    root: PathBuf,
}

impl Repository {
    pub fn fixed() -> Self {
        Self {
            root: PathBuf::from(REPOSITORY),
        }
    }

    fn git(&self) -> Command {
        let mut git = Command::new(GIT);
        // Launching from a terminal with Git-specific environment must not redirect this repository or enable tracing.
        for (key, _) in std::env::vars_os().filter(|(key, _)| key.as_bytes().starts_with(b"GIT_")) {
            git.env_remove(key);
        }
        git.current_dir(&self.root)
            .arg("--git-dir")
            .arg(self.root.join(".git"))
            .args([
                "--no-pager",
                "--no-optional-locks",
                "--no-replace-objects",
                "--literal-pathspecs",
                "-c",
                "core.quotePath=true",
                "-c",
                "core.fsmonitor=false",
            ])
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_ATTR_NOSYSTEM", "1")
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_ALLOW_PROTOCOL", "")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("LC_ALL", "C")
            .stdin(Stdio::null());
        git
    }

    pub fn load_history(&self, cursor: Option<Cursor>) -> Result<History, String> {
        let (head, refs, tips, offset) = match cursor {
            Some(cursor) => {
                cursor.validate()?;
                (None, Vec::new(), cursor.tips, cursor.offset)
            }
            None => {
                let (head, refs) = self.history_metadata()?;
                let mut candidates: Vec<_> =
                    refs.iter().map(|git_ref| git_ref.oid.clone()).collect();
                candidates.extend(head.iter().cloned());
                let tips = self.commit_tips(&candidates)?;
                (head, refs, tips, 0)
            }
        };

        let commits = if tips.is_empty() {
            Vec::new()
        } else {
            let mut log = self.git();
            // Replaying the pinned revision stream trades repeated Git traversal for page-sized
            // application memory. Never resolve moving ref names on subsequent pages.
            log.arg("log")
                .args(COMMIT_ARGS)
                .args(["--topo-order", SUMMARY_FORMAT, "--stdin"])
                .arg(format!("--skip={offset}"))
                .arg(format!("--max-count={}", PAGE_SIZE + 1));
            let input = tips.join("\n") + "\n";
            let history = checked(
                run_with_input(&mut log, input.as_bytes(), "load commit history")?,
                "load commit history",
            )?;
            let fields = records(&history, 0, "history")?;
            let (rows, remainder) = fields.as_chunks::<5>();
            if !remainder.is_empty() || rows.len() > PAGE_SIZE + 1 {
                return Err(malformed("history"));
            }
            rows.iter()
                .map(|row| parse_summary(row))
                .collect::<Result<Vec<_>, _>>()?
        };
        let cursor = Cursor { offset, tips };
        let mut commits = commits;
        let next_cursor = if commits.len() > PAGE_SIZE {
            commits.truncate(PAGE_SIZE);
            Some(Cursor {
                offset: offset + PAGE_SIZE,
                tips: cursor.tips.clone(),
            })
        } else {
            None
        };
        Ok(History {
            repository: self.root.to_string_lossy().into_owned(),
            head,
            refs,
            commits,
            cursor,
            next_cursor,
        })
    }

    fn history_metadata(&self) -> Result<(Option<String>, Vec<GitRef>), String> {
        let mut head_command = self.git();
        head_command.args(["rev-parse", "--verify", "--quiet", "HEAD"]);
        let output = run(&mut head_command, "inspect repository HEAD")?;
        let head = if output.status.code() == Some(1)
            && output.stdout.is_empty()
            && output.stderr.is_empty()
        {
            None // A valid repository with an unborn HEAD may still have other refs.
        } else {
            let oid = checked(output, "inspect repository HEAD")?;
            Some(parse_oid(
                oid.strip_suffix(b"\n").ok_or_else(|| malformed("HEAD"))?,
            )?)
        };

        let refs = checked(
            run(
                self.git().args([
                    "for-each-ref",
                    "--format=%(refname)%00%(objectname)%00%(*objectname)",
                    "refs/heads/",
                    "refs/remotes/",
                    "refs/tags/",
                ]),
                "list refs",
            )?,
            "list refs",
        )?;
        Ok((head, parse_refs(&refs)?))
    }

    fn commit_tips(&self, candidates: &[String]) -> Result<Vec<String>, String> {
        if candidates.is_empty() {
            return Ok(Vec::new());
        }
        // ^{} recursively peels annotated tags. Tags of trees and blobs remain visible in
        // metadata, but cannot seed a commit history. Stdin avoids argv limits with many refs.
        let input: String = candidates
            .iter()
            .map(|oid| format!("{oid}^{{}}\n"))
            .collect();
        let output = checked(
            run_with_input(
                self.git()
                    .args(["cat-file", "--batch-check=%(objectname) %(objecttype)"]),
                input.as_bytes(),
                "resolve history tips",
            )?,
            "resolve history tips",
        )?;
        let rows = records(&output, b'\n', "history tips")?;
        if rows.len() != candidates.len() {
            return Err(malformed("history tips"));
        }
        let mut tips = Vec::new();
        for row in rows {
            let fields: Vec<_> = row.split(|&byte| byte == b' ').collect();
            let [oid, kind] = fields.as_slice() else {
                return Err(malformed("history tip"));
            };
            let oid = parse_oid(oid)?;
            match *kind {
                b"commit" => tips.push(oid),
                b"tree" | b"blob" => {}
                _ => return Err(malformed("history tip")),
            }
        }
        // A canonical ordering also makes tie-breaking stable when multiple refs share tips.
        tips.sort_unstable();
        tips.dedup();
        Ok(tips)
    }

    fn commit(&self, oid: &str) -> Result<CommitDetail, String> {
        if !is_oid(oid.as_bytes()) {
            return Err("Invalid commit ID: expected a full hexadecimal object ID.".to_string());
        }
        let oid = oid.to_ascii_lowercase();
        let commitish = format!("{oid}^{{commit}}");
        let action = format!("load commit {oid}");
        let bytes = checked(
            run(
                self.git()
                    .arg("show")
                    .args(COMMIT_ARGS)
                    .args([DETAIL_FORMAT, &commitish, "--"]),
                &action,
            )?,
            &action,
        )?;
        let fields = records(&bytes, 0, "commit")?;
        if fields.len() != 7 {
            return Err(malformed("commit"));
        }
        let summary = parse_summary(&fields[..5])?;
        if summary.oid != oid {
            return Err(format!("Object {oid} is not a full commit ID."));
        }
        Ok(CommitDetail {
            summary,
            email: display(fields[5]),
            message: display(fields[6]),
            files: Vec::new(),
        })
    }

    fn tree_diff(&self, commit: &CommitSummary, options: &[&str], paths: &[&OsStr]) -> Command {
        let mut diff = self.git();
        diff.args([
            "diff-tree",
            "--no-commit-id",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-relative",
            "--ignore-submodules=none",
            "-r",
            "-z",
        ])
        .args(options);
        if let Some(parent) = commit.parents.first() {
            diff.arg(parent);
        } else {
            // Git's --root provides the empty-tree comparison without writing an object (also works in SHA-256 repos).
            diff.arg("--root");
        }
        diff.arg(&commit.oid).arg("--").args(paths);
        diff
    }

    fn changes(&self, commit: &CommitSummary) -> Result<Vec<FileChange>, String> {
        let raw = checked(
            run(
                &mut self.tree_diff(commit, &["--name-status", "--find-renames"], &[]),
                "list changed files",
            )?,
            "list changed files",
        )?;
        let fields = records(&raw, 0, "changed files")?;
        let mut fields = fields.into_iter();
        let mut changes = Vec::new();
        while let Some(status) = fields.next() {
            let status = parse_status(status)?;
            changes.push(read_change(status, || {
                Ok(fields.next().map(<[u8]>::to_vec))
            })?);
        }
        Ok(changes)
    }

    pub fn load_commit(&self, oid: &str) -> Result<CommitDetail, String> {
        let mut detail = self.commit(oid)?;
        detail.files = self
            .changes(&detail.summary)?
            .into_iter()
            .map(FileSummary::from)
            .collect();
        Ok(detail)
    }

    pub fn load_file_diff(&self, oid: &str, file_index: usize) -> Result<FileDiff, String> {
        let detail = self.commit(oid)?;
        let files = self.changes(&detail.summary)?;
        let file = files
            .get(file_index)
            .ok_or_else(|| format!("Changed file index {file_index} is out of range."))?;
        let mut paths = vec![OsStr::from_bytes(&file.path)];
        if let Some(old_path) = &file.old_path {
            paths.push(OsStr::from_bytes(old_path));
        }
        let options = [
            "--patch-with-raw",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--submodule=short",
            "--no-abbrev",
            "--output-indicator-new=+",
            "--output-indicator-old=-",
            "--output-indicator-context= ",
            if file.old_path.is_some() {
                "--find-renames"
            } else {
                "--no-renames"
            },
        ];
        if let Some(diff) = render_patch(self.tree_diff(&detail.summary, &options, &paths), file)? {
            return Ok(diff);
        }
        // A narrow pathspec can alter which paths diffcore pairs up. Fall back to canonical rename discovery.
        if file.old_path.is_some() {
            if let Some(diff) = render_patch(self.tree_diff(&detail.summary, &options, &[]), file)?
            {
                return Ok(diff);
            }
        }
        Err("Git changed-file list and patch metadata disagree.".to_string())
    }
}

fn run(git: &mut Command, action: &str) -> Result<Output, String> {
    git.output()
        .map_err(|error| format!("Could not start Git to {action}: {error}"))
}

fn run_with_input(git: &mut Command, input: &[u8], action: &str) -> Result<Output, String> {
    let mut child = git
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not start Git to {action}: {error}"))?;
    let mut stdin = child.stdin.take().expect("piped Git stdin");
    // Drain stdout and stderr while writing, including repositories with many refs.
    std::thread::scope(|scope| {
        let writer = scope.spawn(move || stdin.write_all(input));
        let output = child
            .wait_with_output()
            .map_err(|error| format!("Could not wait for Git to {action}: {error}"))?;
        let written = writer
            .join()
            .map_err(|_| format!("Could not write Git input to {action}."))?;
        if output.status.success() {
            written.map_err(|error| format!("Could not write Git input to {action}: {error}"))?;
        }
        Ok(output)
    })
}

fn checked(output: Output, action: &str) -> Result<Vec<u8>, String> {
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(git_failure(action, output.status, &output.stderr))
    }
}

fn git_failure(action: &str, status: ExitStatus, stderr: &[u8]) -> String {
    let stderr = display(&stderr[..stderr.len().min(MAX_ERROR_BYTES as usize)]);
    let stderr = stderr.trim();
    if stderr.is_empty() {
        format!("Git could not {action} ({status}).")
    } else {
        format!("Git could not {action}: {stderr}")
    }
}

fn display(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

fn malformed(section: &str) -> String {
    format!("Git returned malformed {section} data.")
}

fn is_oid(bytes: &[u8]) -> bool {
    matches!(bytes.len(), 40 | 64) && bytes.iter().all(u8::is_ascii_hexdigit)
}

fn parse_oid(bytes: &[u8]) -> Result<String, String> {
    if is_oid(bytes) {
        Ok(display(bytes))
    } else {
        Err(malformed("object ID"))
    }
}

fn records<'a>(bytes: &'a [u8], separator: u8, section: &str) -> Result<Vec<&'a [u8]>, String> {
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    let body = bytes
        .strip_suffix(&[separator])
        .ok_or_else(|| malformed(section))?;
    Ok(body.split(|&byte| byte == separator).collect())
}

fn parse_summary(fields: &[&[u8]]) -> Result<CommitSummary, String> {
    let parents = if fields[1].is_empty() {
        Vec::new()
    } else {
        fields[1]
            .split(|&byte| byte == b' ')
            .map(parse_oid)
            .collect::<Result<_, _>>()?
    };
    if fields[4].is_empty() {
        return Err(malformed("commit date"));
    }
    Ok(CommitSummary {
        oid: parse_oid(fields[0])?,
        parents,
        subject: display(fields[2]),
        author: display(fields[3]),
        date: display(fields[4]),
    })
}

fn parse_refs(bytes: &[u8]) -> Result<Vec<GitRef>, String> {
    records(bytes, b'\n', "refs")?
        .into_iter()
        .map(|line| {
            let fields: Vec<_> = line.split(|&byte| byte == 0).collect();
            let [name, raw_oid, peeled_oid] = fields.as_slice() else {
                return Err(malformed("ref"));
            };
            let kind = if name.starts_with(b"refs/heads/") && name.len() > b"refs/heads/".len() {
                RefKind::Branch
            } else if name.starts_with(b"refs/remotes/") && name.len() > b"refs/remotes/".len() {
                RefKind::Remote
            } else if name.starts_with(b"refs/tags/") && name.len() > b"refs/tags/".len() {
                RefKind::Tag
            } else {
                return Err(malformed("ref name"));
            };
            let raw_oid = parse_oid(raw_oid)?;
            let oid = if peeled_oid.is_empty() {
                raw_oid
            } else {
                parse_oid(peeled_oid)?
            };
            Ok(GitRef {
                name: display(name),
                oid,
                kind,
            })
        })
        .collect()
}

fn parse_status(bytes: &[u8]) -> Result<String, String> {
    match bytes {
        [b'A' | b'D' | b'M' | b'T' | b'U' | b'X' | b'B'] => Ok(display(bytes)),
        [b'R' | b'C' | b'M', digits @ ..]
            if !digits.is_empty() && digits.len() <= 3 && digits.iter().all(u8::is_ascii_digit) =>
        {
            Ok(display(bytes))
        }
        _ => Err(malformed("file status")),
    }
}

fn read_change(
    status: String,
    mut next: impl FnMut() -> Result<Option<Vec<u8>>, String>,
) -> Result<FileChange, String> {
    let mut path = || {
        next()?
            .filter(|path| !path.is_empty())
            .ok_or_else(|| malformed("file path"))
    };
    let first = path()?;
    if matches!(status.as_bytes()[0], b'R' | b'C') {
        Ok(FileChange {
            status,
            path: path()?,
            old_path: Some(first),
        })
    } else {
        Ok(FileChange {
            status,
            path: first,
            old_path: None,
        })
    }
}

struct PatchRead {
    result: Option<FileDiff>,
    eof: bool,
}

fn render_patch(mut command: Command, selected: &FileChange) -> Result<Option<FileDiff>, String> {
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not start Git to load file diff: {error}"))?;
    let mut stdout = BufReader::new(child.stdout.take().expect("piped Git stdout"));
    let mut stderr = child.stderr.take().expect("piped Git stderr");
    std::thread::scope(|scope| {
        let stderr_reader = scope.spawn(move || {
            let mut retained = Vec::new();
            stderr
                .by_ref()
                .take(MAX_ERROR_BYTES)
                .read_to_end(&mut retained)?;
            io::copy(&mut stderr, &mut io::sink())?;
            Ok::<_, io::Error>(retained)
        });
        let result = read_patch(&mut stdout, selected);
        let process_error = |error| format!("Could not wait for Git file diff: {error}");
        let killed = !matches!(&result, Ok(read) if read.eof)
            && child.try_wait().map_err(process_error)?.is_none()
            && child.kill().is_ok();
        drop(stdout);
        let status = child.wait().map_err(process_error)?;
        let stderr = stderr_reader
            .join()
            .map_err(|_| "Could not read Git diagnostics.".to_string())?
            .map_err(patch_io)?;
        if !status.success() && !killed {
            return Err(git_failure("load file diff", status, &stderr));
        }
        result.map(|read| read.result)
    })
}

fn patch_io(error: io::Error) -> String {
    format!("Could not read Git file diff: {error}")
}

fn read_nul(reader: &mut impl BufRead) -> Result<Option<Vec<u8>>, String> {
    let mut bytes = Vec::new();
    if reader.read_until(0, &mut bytes).map_err(patch_io)? == 0 {
        return Ok(None);
    }
    if bytes.pop() != Some(0) {
        return Err(malformed("patch header"));
    }
    Ok(Some(bytes))
}

fn read_patch(mut reader: impl BufRead, selected: &FileChange) -> Result<PatchRead, String> {
    let mut start = 0;
    let mut wanted = None;
    loop {
        let Some(header) = read_nul(&mut reader)? else {
            return if start == 0 {
                Ok(PatchRead {
                    result: None,
                    eof: true,
                })
            } else {
                Err(malformed("patch separator"))
            };
        };
        if header.is_empty() && start > 0 {
            break;
        }
        let mode_ok =
            |mode: &[u8]| mode.len() == 6 && mode.iter().all(|byte| (b'0'..=b'7').contains(byte));
        let fields: Vec<_> = header.split(|&byte| byte == b' ').collect();
        let [old_mode, new_mode, old_oid, new_oid, status] = fields.as_slice() else {
            return Err(malformed("patch header"));
        };
        let old_mode = old_mode
            .strip_prefix(b":")
            .ok_or_else(|| malformed("patch header"))?;
        if !mode_ok(old_mode) || !mode_ok(new_mode) || !is_oid(old_oid) || !is_oid(new_oid) {
            return Err(malformed("patch header"));
        }
        let change = read_change(parse_status(status)?, || read_nul(&mut reader))?;
        // Git emits separate deletion and addition patch sections for a single type-change entry.
        let end = start + if change.status == "T" { 2 } else { 1 };
        if change == *selected {
            wanted = Some(start..end);
        }
        start = end;
    }
    if let Some(wanted) = wanted {
        read_sections(reader, wanted)
    } else {
        Ok(PatchRead {
            result: None,
            eof: false,
        })
    }
}

fn read_sections(mut reader: impl BufRead, wanted: Range<usize>) -> Result<PatchRead, String> {
    let mut section = None;
    let mut start_of_line = true;
    let mut binary = false;
    let mut patch = Vec::new();
    let mut line_part = Vec::with_capacity(8192);
    let eof = loop {
        line_part.clear();
        // read_until alone is not bounded: one generated patch line can be arbitrarily large.
        if reader
            .by_ref()
            .take(8192)
            .read_until(b'\n', &mut line_part)
            .map_err(patch_io)?
            == 0
        {
            break true;
        }
        if start_of_line && line_part.starts_with(b"diff --git ") {
            let next = section.map_or(0, |index| index + 1);
            if next >= wanted.end {
                break false;
            }
            section = Some(next);
        } else if section.is_none() {
            return Err(malformed("patch body"));
        }
        if section.is_some_and(|index| wanted.contains(&index)) {
            binary |= start_of_line && line_part.starts_with(b"Binary files ");
            if patch.len() + line_part.len() > MAX_DIFF_BYTES {
                return Ok(PatchRead {
                    result: Some(FileDiff::state(DiffKind::TooLarge)),
                    eof: false,
                });
            }
            patch.extend_from_slice(&line_part);
        }
        start_of_line = line_part.ends_with(b"\n");
    };
    let result = if patch.is_empty() {
        FileDiff::state(DiffKind::Empty)
    } else if binary {
        FileDiff::state(DiffKind::Binary)
    } else {
        let text = display(&patch);
        if text.len() > MAX_DIFF_BYTES {
            FileDiff::state(DiffKind::TooLarge)
        } else {
            FileDiff {
                kind: DiffKind::Text,
                text,
            }
        }
    };
    Ok(PatchRead {
        result: Some(result),
        eof,
    })
}

#[cfg(test)]
mod tests;
