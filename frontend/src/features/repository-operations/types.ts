export type OperationKind = 'checkout' | 'pull' | 'merge' | 'rebase' | 'push' | 'track' | 'rename' | 'deleteBranch' | 'deleteRemoteBranch'
  | 'deleteTag' | 'createTag' | 'applyStash' | 'deleteStash' | 'revert' | 'reset' | 'discard' | 'createStash' | 'fetch' | 'continue' | 'abort' | 'commit';

export type TargetKind = 'localBranch' | 'remoteBranch' | 'tag' | 'commit' | 'stash' | 'file';
export type Target = { kind: TargetKind; name: string; oid?: string; snapshotId?: string; entryId?: string; group?: string; parents?: readonly string[]; label?: string };

export type OperationRequest = {
  kind: OperationKind; target?: Target; branch?: string; remote?: string; remoteBranch?: string; newBranch?: string;
  strategy?: string; force?: boolean; setUpstream?: boolean; annotated?: boolean; message?: string; mainline?: number;
  resetMode?: 'soft' | 'mixed' | 'hard'; includeUntracked?: boolean; dropAfter?: boolean; reinstateIndex?: boolean;
  identityRevision?: string; statusSnapshot?: string;
};
export type OperationState = 'merge' | 'rebase' | 'revert';
export type Remote = { name: string; url: string };
export type Branch = { name: string; oid: string; upstream: string | null; worktree: string | null };
export type Context = { token: string; head: string | null; currentBranch: string | null; state: OperationState | null; conflicts: boolean;
  remotes: Remote[]; branches: Branch[]; identityIssue?: string; identity?: { id: string; name: string; email: string; revision: string } };
export type OperationResult = { success: boolean; message: string; context: Context; changed: boolean; stale?: boolean;
  commitOid?: string; commitOutcomeUncertain?: boolean };
export type OperationProgress = { message: string };
export type RepositoryState = { signature: string };
