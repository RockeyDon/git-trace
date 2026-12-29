import { describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { createWorktree, loadWorktreeStatuses, validateRemovalContext, validateWorktreeContext, validateWorktreeStatuses } from './worktree';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const context = {
  worktrees: [{ path: '/repo', branch: 'main', head: '1234567890abcdef' }],
  sourcePath: '/repo', commonDir: '/repo/.git', localBranches: [{ name: 'main', worktreePath: '/repo' }, { name: 'feature', worktreePath: null }],
  remoteBranches: ['origin/main'], defaultStartPoint: 'HEAD', defaultName: '项目 · worktree', defaultPath: '/repo-worktree',
};
const removal = { token: 'token', path: '/repo-wt', branch: 'feature', canRemove: false, reason: '存在未跟踪文件',
  status: { clean: false, stagedChanges: 0, unstagedChanges: 1, untrackedFiles: 2, ignoredFiles: 3 } };

describe('worktree command contracts', () => {
  it('preserves occupied branches and runtime status errors', () => {
    expect(validateWorktreeContext(context)).toEqual(context);
    const statuses = [{ id: 'main', branch: 'main', linked: false, error: null },
      { id: 'missing', branch: null, linked: false, error: '目录不存在' }];
    expect(validateWorktreeStatuses(statuses)).toEqual(statuses);
    expect(validateRemovalContext(removal)).toEqual(removal);
  });

  it('rejects malformed context, duplicate statuses and missing removal confirmations', () => {
    expect(() => validateWorktreeContext({ ...context, localBranches: [{ name: 'main' }] })).toThrow();
    expect(() => validateWorktreeContext({ ...context, remoteBranches: [null] })).toThrow();
    const status = { id: 'one', branch: 'main', linked: false, error: null };
    expect(() => validateWorktreeStatuses([status, status])).toThrow();
    expect(() => validateWorktreeStatuses([{ ...status, linked: 'false' }])).toThrow();
    expect(() => validateRemovalContext({ token: 'token', path: '/repo-wt' })).toThrow();
    expect(() => validateRemovalContext({ ...removal, branch: 1 })).toThrow();
    expect(() => validateRemovalContext({ ...removal, status: { ...removal.status, ignoredFiles: -1 } })).toThrow();
    expect(() => validateRemovalContext({ ...removal, status: { ...removal.status, ignoredFiles: 0.5 } })).toThrow();
  });

  it('requires statuses for precisely the requested projects', async () => {
    vi.mocked(invoke).mockResolvedValueOnce([{ id: 'different', branch: null, linked: true, error: null }]);
    await expect(loadWorktreeStatuses(['requested'])).rejects.toThrow('不匹配');
  });

  it('requires successful create results to identify a project record', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ library: { version: 3, entries: [] }, entryId: 'missing' });
    await expect(createWorktree({ id: 'source', name: 'feature', path: '/feature', branchMode: 'new', branch: 'feature', startPoint: 'HEAD' }))
      .rejects.toThrow('缺少 worktree');
  });
});
