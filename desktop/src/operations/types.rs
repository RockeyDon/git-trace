use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum OperationKind {
    Commit,
    Checkout,
    Pull,
    Merge,
    Rebase,
    Push,
    Track,
    Rename,
    DeleteBranch,
    DeleteRemoteBranch,
    DeleteTag,
    CreateTag,
    ApplyStash,
    DeleteStash,
    Revert,
    Reset,
    Discard,
    CreateStash,
    Fetch,
    Continue,
    Abort,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TargetKind {
    LocalBranch,
    RemoteBranch,
    Tag,
    Commit,
    Stash,
    File,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub kind: TargetKind,
    pub name: String,
    pub oid: Option<String>,
    pub snapshot_id: Option<String>,
    pub entry_id: Option<String>,
    pub group: Option<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationRequest {
    pub kind: OperationKind,
    pub target: Option<Target>,
    pub branch: Option<String>,
    pub remote: Option<String>,
    pub remote_branch: Option<String>,
    pub new_branch: Option<String>,
    pub strategy: Option<String>,
    #[serde(default)]
    pub force: bool,
    #[serde(default)]
    pub set_upstream: bool,
    #[serde(default)]
    pub annotated: bool,
    pub message: Option<String>,
    pub identity_revision: Option<String>,
    pub status_snapshot: Option<String>,
    pub mainline: Option<u32>,
    pub reset_mode: Option<String>,
    #[serde(default = "default_true")]
    pub include_untracked: bool,
    #[serde(default = "default_true")]
    pub drop_after: bool,
    #[serde(default)]
    pub reinstate_index: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Context {
    pub token: String,
    pub head: Option<String>,
    pub current_branch: Option<String>,
    pub state: Option<OperationState>,
    pub conflicts: bool,
    pub remotes: Vec<Remote>,
    pub branches: Vec<Branch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub identity_issue: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub identity: Option<crate::identity::IdentitySnapshot>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum OperationState {
    Merge,
    Rebase,
    Revert,
}

#[derive(Clone, Debug, Serialize)]
pub struct Remote {
    pub name: String,
    pub url: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Branch {
    pub name: String,
    pub oid: String,
    pub upstream: Option<String>,
    pub worktree: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationResult {
    pub success: bool,
    pub message: String,
    pub context: Context,
    pub changed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stale: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit_oid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit_outcome_uncertain: Option<bool>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationProgress {
    pub message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryState {
    pub signature: String,
}
