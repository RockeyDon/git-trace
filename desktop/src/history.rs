use crate::repository::{
    checked, display, git_failure, patch_io, read_diff, run, DiffKind, FileDiff, Repository,
    MAX_DIFF_BYTES, MAX_ERROR_BYTES,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::ops::Range;
use std::os::unix::ffi::OsStrExt;
use std::process::{Command, Output, Stdio};

const PAGE_SIZE: usize = 30;
const MAX_COMMIT_BYTES: usize = 16 * 1024 * 1024;
#[cfg(test)]
const MAX_COMMIT_ERROR_BYTES: usize = 64 * 1024;
const MAX_CHANGED_FILES: usize = 100_000;
const MAX_CURSOR_OFFSET: usize = 9_007_199_254_740_991 - PAGE_SIZE;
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

mod search;
pub use search::HistorySearch;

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
    #[serde(default, rename = "graphTips", skip_serializing)]
    graph_tips: Vec<String>,
    #[serde(default, rename = "graphLayout")]
    graph_layout: Option<GraphLayout>,
    #[serde(default)]
    filter: HistoryFilter,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GraphLayout {
    head: Option<String>,
    routes: Vec<GraphRoute>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GraphRoute {
    id: String,
    kind: GraphRouteKind,
    distance: usize,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
enum GraphRouteKind {
    Merged,
    Unmerged,
}

impl Cursor {
    fn validate(&self) -> Result<(), String> {
        if self.offset > MAX_CURSOR_OFFSET
            || !self.offset.is_multiple_of(PAGE_SIZE)
            || (self.tips.is_empty() && self.offset != 0)
            || self.tips.iter().any(|tip| !is_oid(tip.as_bytes()))
            || self.graph_tips.iter().any(|tip| !is_oid(tip.as_bytes()))
        {
            return Err("Invalid history cursor.".to_string());
        }
        let layout = self.graph_layout.as_ref().ok_or_else(|| {
            "HISTORY_SNAPSHOT_EXPIRED: History snapshot expired. Reload history.".to_string()
        })?;
        if layout
            .head
            .as_ref()
            .is_some_and(|head| !is_oid(head.as_bytes()))
            || layout
                .routes
                .iter()
                .any(|route| !is_oid(route.id.as_bytes()))
        {
            return Err("Invalid history cursor.".to_string());
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HistoryFilter {
    scope: HistoryScope,
    show_remotes: bool,
}

impl Default for HistoryFilter {
    fn default() -> Self {
        Self {
            scope: HistoryScope::All,
            show_remotes: true,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum HistoryScope {
    All,
    Current,
}

#[derive(Debug, Serialize)]
pub struct HistoryLocation {
    index: usize,
    cursor: Cursor,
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
    #[serde(rename = "graphRoute")]
    graph_route: Option<String>,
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

impl Repository {
    pub fn load_history(
        &self,
        cursor: Option<Cursor>,
        filter: Option<HistoryFilter>,
    ) -> Result<History, String> {
        let (head, refs, cursor) = match cursor {
            Some(cursor) => {
                cursor.validate()?;
                if filter.is_some_and(|filter| filter != cursor.filter) {
                    return Err("History cursor does not match the requested filter.".to_string());
                }
                (None, Vec::new(), cursor)
            }
            None => {
                let filter = filter.unwrap_or_default();
                let (head, refs) = self.history_metadata(filter.show_remotes)?;
                let tips = match filter.scope {
                    HistoryScope::Current => head.iter().cloned().collect(),
                    HistoryScope::All => {
                        let candidates: Vec<_> = refs
                            .iter()
                            .map(|git_ref| git_ref.oid.clone())
                            .chain(head.iter().cloned())
                            .collect();
                        self.commit_tips(&candidates)?
                    }
                };
                let graph_layout = Some(self.graph_layout(head.as_deref(), &tips)?);
                (
                    head,
                    refs,
                    Cursor {
                        offset: 0,
                        tips,
                        graph_tips: Vec::new(),
                        graph_layout,
                        filter,
                    },
                )
            }
        };

        let offset = cursor.offset;
        let mut commits = if cursor.tips.is_empty() {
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
            let input = cursor.tips.join("\n") + "\n";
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
        let next_cursor = if commits.len() > PAGE_SIZE {
            commits.truncate(PAGE_SIZE);
            Some(Cursor {
                offset: offset + PAGE_SIZE,
                ..cursor.clone()
            })
        } else {
            None
        };
        let graph_layout = cursor.graph_layout.as_ref().expect("validated layout");
        self.assign_graph_routes(&mut commits, graph_layout)?;
        Ok(History {
            repository: self.root.to_string_lossy().into_owned(),
            head,
            refs,
            commits,
            cursor,
            next_cursor,
        })
    }

    pub fn locate_history(
        &self,
        oid: &str,
        cursor: Cursor,
    ) -> Result<Option<HistoryLocation>, String> {
        cursor.validate()?;
        if !is_oid(oid.as_bytes()) {
            return Err("Invalid commit ID: expected a full hexadecimal object ID.".to_string());
        }
        if cursor.tips.is_empty() {
            return Ok(None);
        }
        let index = find_history_index(self.git(), &cursor.tips, oid)?;
        Ok(index.map(|index| HistoryLocation {
            index,
            cursor: Cursor {
                offset: index / PAGE_SIZE * PAGE_SIZE,
                ..cursor
            },
        }))
    }

    fn history_metadata(
        &self,
        show_remotes: bool,
    ) -> Result<(Option<String>, Vec<GitRef>), String> {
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

        let mut refs_command = self.git();
        refs_command.args([
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00%(*objectname)%00%(*objecttype)",
            "refs/heads/",
            "refs/tags/",
        ]);
        if show_remotes {
            refs_command.arg("refs/remotes/");
        }
        let refs = checked(run(&mut refs_command, "list refs")?, "list refs")?;
        let (mut refs, nested) = parse_refs(&refs)?;
        let candidates: Vec<_> = nested
            .iter()
            .map(|&index| refs[index].oid.clone())
            .collect();
        for (index, (oid, _)) in nested.into_iter().zip(self.peeled_objects(&candidates)?) {
            refs[index].oid = oid;
        }
        Ok((head, refs))
    }

    fn commit_tips(&self, candidates: &[String]) -> Result<Vec<String>, String> {
        let mut tips: Vec<_> = self
            .peeled_objects(candidates)?
            .into_iter()
            .filter_map(|(oid, commit)| commit.then_some(oid))
            .collect();
        // A canonical ordering also makes tie-breaking stable when multiple refs share tips.
        tips.sort_unstable();
        tips.dedup();
        Ok(tips)
    }

    fn graph_layout(&self, head: Option<&str>, tips: &[String]) -> Result<GraphLayout, String> {
        let mut side_tips: HashSet<_> = tips.iter().cloned().collect();
        if let Some(head) = head {
            visit_first_parent(self.git(), head, |oid| {
                side_tips.remove(oid);
                side_tips.is_empty()
            })?;
        }
        let mut indices: HashMap<String, usize> =
            side_tips.iter().map(|tip| (tip.clone(), 0)).collect();
        if let Some(head) = head {
            indices.insert(head.to_string(), 0);
        }
        if indices.is_empty() {
            return Ok(GraphLayout {
                head: None,
                routes: Vec::new(),
            });
        }
        let mut remaining = indices.len();
        visit_history(self.git(), tips, |index, oid| {
            if let Some(position) = indices.get_mut(oid) {
                *position = index;
                remaining -= 1;
            }
            remaining == 0
        })?;
        if remaining != 0 {
            return Err("History snapshot is missing a graph route.".to_string());
        }
        let head_index = head.map_or(0, |head| indices[head]);
        let mut routes = Vec::new();
        for tip in side_tips {
            let kind = if let Some(head) = head {
                let output = run(
                    self.git().args(["merge-base", "--is-ancestor", &tip, head]),
                    "classify branch route",
                )?;
                match output.status.code() {
                    Some(0) => GraphRouteKind::Merged,
                    Some(1) => GraphRouteKind::Unmerged,
                    _ => {
                        checked(output, "classify branch route")?;
                        unreachable!()
                    }
                }
            } else {
                GraphRouteKind::Unmerged
            };
            routes.push(GraphRoute {
                distance: indices[&tip].abs_diff(head_index),
                id: tip,
                kind,
            });
        }
        routes.sort_unstable_by(|left, right| {
            (left.kind, left.distance, &left.id).cmp(&(right.kind, right.distance, &right.id))
        });
        Ok(GraphLayout {
            head: head.map(str::to_string),
            routes,
        })
    }

    fn assign_graph_routes(
        &self,
        commits: &mut [CommitSummary],
        layout: &GraphLayout,
    ) -> Result<(), String> {
        let mut routes: HashMap<String, Option<String>> = commits
            .iter()
            .map(|commit| (commit.oid.clone(), None))
            .collect();
        let mut remaining = routes.len();
        let sources = layout
            .head
            .iter()
            .map(|head| (head.as_str(), "head"))
            .chain(
                layout
                    .routes
                    .iter()
                    .map(|route| (route.id.as_str(), route.id.as_str())),
            );
        for (tip, route) in sources {
            if remaining == 0 {
                break;
            }
            visit_first_parent(self.git(), tip, |oid| {
                if let Some(slot) = routes.get_mut(oid) {
                    if slot.is_none() {
                        *slot = Some(route.to_string());
                        remaining -= 1;
                    }
                }
                remaining == 0
            })?;
        }
        for commit in commits {
            commit.graph_route = routes.remove(&commit.oid).flatten();
        }
        Ok(())
    }

    fn peeled_objects(&self, candidates: &[String]) -> Result<Vec<(String, bool)>, String> {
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
        rows.into_iter()
            .map(|row| {
                let fields: Vec<_> = row.split(|&byte| byte == b' ').collect();
                let [oid, kind] = fields.as_slice() else {
                    return Err(malformed("history tip"));
                };
                let oid = parse_oid(oid)?;
                match *kind {
                    b"commit" => Ok((oid, true)),
                    b"tree" | b"blob" => Ok((oid, false)),
                    _ => Err(malformed("history tip")),
                }
            })
            .collect()
    }

    fn commit(&self, oid: &str) -> Result<CommitDetail, String> {
        if !is_oid(oid.as_bytes()) {
            return Err("Invalid commit ID: expected a full hexadecimal object ID.".to_string());
        }
        let oid = oid.to_ascii_lowercase();
        let commitish = format!("{oid}^{{commit}}");
        let action = format!("load commit {oid}");
        let bytes = checked(
            run_commit_bounded(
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
            run_commit_bounded(
                &mut self.tree_diff(commit, &["--name-status", "--find-renames"], &[]),
                "list changed files",
            )?,
            "list changed files",
        )?;
        parse_changes(&raw)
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

fn visit_first_parent(
    mut git: Command,
    tip: &str,
    mut visit: impl FnMut(&str) -> bool,
) -> Result<(), String> {
    let action = "read branch graph";
    let mut child = git
        .args(["rev-list", "--first-parent", tip, "--"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not start Git to {action}: {error}"))?;
    let mut stdout = BufReader::new(child.stdout.take().expect("piped Git stdout"));
    let mut stderr = child.stderr.take().expect("piped Git stderr");
    std::thread::scope(|scope| {
        let diagnostics = scope.spawn(move || {
            let mut bytes = Vec::new();
            stderr
                .by_ref()
                .take(MAX_ERROR_BYTES)
                .read_to_end(&mut bytes)?;
            io::copy(&mut stderr, &mut io::sink())?;
            Ok::<_, io::Error>(bytes)
        });
        let result = (|| {
            let mut line = Vec::with_capacity(65);
            loop {
                line.clear();
                if stdout
                    .by_ref()
                    .take(66)
                    .read_until(b'\n', &mut line)
                    .map_err(|error| format!("Could not read Git branch graph: {error}"))?
                    == 0
                {
                    return Ok(false);
                }
                let oid = parse_oid(
                    line.strip_suffix(b"\n")
                        .ok_or_else(|| malformed("branch graph"))?,
                )?;
                if visit(&oid) {
                    return Ok(true);
                }
            }
        })();
        let process_error = |error| format!("Could not wait for Git to {action}: {error}");
        let killed = !matches!(result, Ok(false))
            && child.try_wait().map_err(process_error)?.is_none()
            && child.kill().is_ok();
        drop(stdout);
        let status = child.wait().map_err(process_error)?;
        let stderr = diagnostics
            .join()
            .map_err(|_| "Could not read Git diagnostics.".to_string())?
            .map_err(|error| format!("Could not read Git diagnostics: {error}"))?;
        if !status.success() && !killed {
            return Err(git_failure(action, status, &stderr));
        }
        result.map(|_| ())
    })
}

fn visit_history(
    mut git: Command,
    tips: &[String],
    mut visit: impl FnMut(usize, &str) -> bool,
) -> Result<(), String> {
    let action = "rank history routes";
    let mut child = git
        .args(["rev-list", "--topo-order", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not start Git to {action}: {error}"))?;
    let mut stdin = child.stdin.take().expect("piped Git stdin");
    let mut stdout = BufReader::new(child.stdout.take().expect("piped Git stdout"));
    let mut stderr = child.stderr.take().expect("piped Git stderr");
    std::thread::scope(|scope| {
        let writer = scope.spawn(move || -> io::Result<()> {
            for tip in tips {
                writeln!(stdin, "{tip}")?;
            }
            Ok(())
        });
        let diagnostics = scope.spawn(move || {
            let mut bytes = Vec::new();
            stderr
                .by_ref()
                .take(MAX_ERROR_BYTES)
                .read_to_end(&mut bytes)?;
            io::copy(&mut stderr, &mut io::sink())?;
            Ok::<_, io::Error>(bytes)
        });
        let result = (|| {
            let mut line = Vec::with_capacity(65);
            for index in 0..=MAX_CURSOR_OFFSET {
                line.clear();
                if stdout
                    .by_ref()
                    .take(66)
                    .read_until(b'\n', &mut line)
                    .map_err(|error| format!("Could not read Git history: {error}"))?
                    == 0
                {
                    return Ok(false);
                }
                let oid = parse_oid(
                    line.strip_suffix(b"\n")
                        .ok_or_else(|| malformed("history route"))?,
                )?;
                if visit(index, &oid) {
                    return Ok(true);
                }
            }
            Err("History exceeds the maximum supported offset.".to_string())
        })();
        let process_error = |error| format!("Could not wait for Git to {action}: {error}");
        let killed = !matches!(result, Ok(false))
            && child.try_wait().map_err(process_error)?.is_none()
            && child.kill().is_ok();
        drop(stdout);
        let status = child.wait().map_err(process_error)?;
        let stderr = diagnostics
            .join()
            .map_err(|_| "Could not read Git diagnostics.".to_string())?
            .map_err(|error| format!("Could not read Git diagnostics: {error}"))?;
        let written = writer
            .join()
            .map_err(|_| format!("Could not write Git input to {action}."))?;
        if status.success() {
            written.map_err(|error| format!("Could not write Git input to {action}: {error}"))?;
        } else if !killed {
            return Err(git_failure(action, status, &stderr));
        }
        result.map(|_| ())
    })
}

fn find_history_index(git: Command, tips: &[String], oid: &str) -> Result<Option<usize>, String> {
    let mut found = None;
    visit_history(git, tips, |index, candidate| {
        if candidate.eq_ignore_ascii_case(oid) {
            found = Some(index);
            true
        } else {
            false
        }
    })?;
    Ok(found)
}

fn run_commit_bounded(command: &mut Command, action: &str) -> Result<Output, String> {
    crate::repository::run_bounded(command, action, MAX_COMMIT_BYTES)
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
        graph_route: None,
    })
}

fn parse_refs(bytes: &[u8]) -> Result<(Vec<GitRef>, Vec<usize>), String> {
    let mut nested = Vec::new();
    let refs = records(bytes, b'\n', "refs")?
        .into_iter()
        .enumerate()
        .map(|(index, line)| {
            let fields: Vec<_> = line.split(|&byte| byte == 0).collect();
            let [name, raw_oid, peeled_oid, peeled_kind] = fields.as_slice() else {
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
            if *peeled_kind == b"tag" {
                nested.push(index);
            }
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
        .collect::<Result<_, String>>()?;
    Ok((refs, nested))
}

fn parse_changes(raw: &[u8]) -> Result<Vec<FileChange>, String> {
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    let body = raw
        .strip_suffix(b"\0")
        .ok_or_else(|| malformed("changed files"))?;
    let mut fields = body.split(|&byte| byte == 0);
    let mut changes = Vec::new();
    while let Some(status) = fields.next() {
        if changes.len() == MAX_CHANGED_FILES {
            return Err(format!(
                "Changed file list exceeds the {MAX_CHANGED_FILES} file limit."
            ));
        }
        let status = parse_status(status)?;
        changes.push(read_change(status, || {
            Ok(fields.next().map(<[u8]>::to_vec))
        })?);
    }
    Ok(changes)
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

fn render_patch(command: Command, selected: &FileChange) -> Result<Option<FileDiff>, String> {
    read_diff(command, |stdout| {
        let patch = read_patch(stdout, selected)?;
        Ok((patch.result, patch.eof))
    })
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
