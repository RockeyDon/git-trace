import { invoke } from '@tauri-apps/api/core';
import { validateLibrary, type Library } from './library';

export type WorktreeStatus = { id: string; branch: string | null; linked: boolean; error: string | null };
export type WorktreeContext = {
  sourcePath: string; commonDir: string;
  worktrees: { path: string; branch: string | null; head: string | null }[];
  localBranches: { name: string; worktreePath: string | null }[]; remoteBranches: string[];
  defaultStartPoint: string; defaultName: string; defaultPath: string;
};
export type RemovalStatus = { clean: boolean; stagedChanges: number; unstagedChanges: number; untrackedFiles: number; ignoredFiles: number };
export type RemovalContext = { token: string; path: string; branch: string | null; canRemove: boolean; reason: string | null; status: RemovalStatus };
export type CreateWorktree = { id: string; name: string; path: string; branchMode: 'new' | 'existing'; branch: string; startPoint: string };

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Worktree 返回了无效数据。');
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Worktree 返回了无效文本。');
  return value;
}

function nullableText(value: unknown): string | null { return value === null ? null : text(value); }
function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Worktree 返回了无效状态。');
  return value;
}

export function validateWorktreeStatuses(value: unknown): WorktreeStatus[] {
  if (!Array.isArray(value)) throw new Error('Worktree 状态列表无效。');
  const ids = new Set<string>();
  return value.map(item => {
    const status = record(item);
    const id = text(status.id);
    if (!id || ids.has(id)) throw new Error('Worktree 状态标识无效。');
    ids.add(id);
    return { id, branch: nullableText(status.branch), linked: flag(status.linked), error: nullableText(status.error) };
  });
}

export function validateWorktreeContext(value: unknown): WorktreeContext {
  const context = record(value);
  if (!Array.isArray(context.localBranches) || !Array.isArray(context.remoteBranches) || !Array.isArray(context.worktrees)) throw new Error('Worktree 分支列表无效。');
  return {
    sourcePath: text(context.sourcePath), commonDir: text(context.commonDir),
    worktrees: context.worktrees.map(value => {
      const worktree = record(value);
      return { path: text(worktree.path), branch: nullableText(worktree.branch), head: nullableText(worktree.head) };
    }),
    localBranches: context.localBranches.map(value => {
      const branch = record(value);
      return { name: text(branch.name), worktreePath: nullableText(branch.worktreePath) };
    }),
    remoteBranches: context.remoteBranches.map(text), defaultStartPoint: text(context.defaultStartPoint),
    defaultName: text(context.defaultName), defaultPath: text(context.defaultPath),
  };
}

export function validateRemovalContext(value: unknown): RemovalContext {
  const context = record(value);
  const source = record(context.status);
  const count = (value: unknown) => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Worktree 文件数量无效。');
    return value;
  };
  const status = { clean: flag(source.clean), stagedChanges: count(source.stagedChanges), unstagedChanges: count(source.unstagedChanges),
    untrackedFiles: count(source.untrackedFiles), ignoredFiles: count(source.ignoredFiles) };
  return { token: text(context.token), path: text(context.path), branch: nullableText(context.branch), canRemove: flag(context.canRemove),
    reason: nullableText(context.reason), status };
}

export async function loadWorktreeStatuses(ids: string[]): Promise<WorktreeStatus[]> {
  const statuses = validateWorktreeStatuses(await invoke('worktree_statuses', { ids }));
  if (statuses.length !== ids.length || statuses.some(status => !ids.includes(status.id))) throw new Error('Worktree 状态列表与项目不匹配。');
  return statuses;
}
export async function loadWorktreeContext(id: string): Promise<WorktreeContext> {
  return validateWorktreeContext(await invoke('worktree_context', { id }));
}
export async function loadRemovalContext(id: string): Promise<RemovalContext> {
  return validateRemovalContext(await invoke('worktree_remove_context', { id }));
}
export async function createWorktree(request: CreateWorktree): Promise<{ library: Library; entryId: string }> {
  const result = record(await invoke('worktree_create', request));
  const library = validateLibrary(result.library);
  const entryId = text(result.entryId);
  if (!library.entries.some(entry => entry.id === entryId && entry.kind === 'project')) throw new Error('创建结果缺少 worktree 项目。');
  return { library, entryId };
}
export async function removeWorktree(id: string, token: string, closeToken?: string): Promise<Library> {
  return validateLibrary(await invoke('worktree_remove', { id, token, closeToken }));
}
