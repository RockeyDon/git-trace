import type { Context, OperationKind, Target, TargetKind } from './types';
import { shortcutAria, shortcutLabel } from '../../shared/shortcuts';

export const labels: Record<OperationKind, string> = {
  checkout: '检出', pull: '拉取', merge: '合并到当前分支', rebase: '将当前分支变基到此处', push: '推送', track: '设置上游', rename: '重命名分支',
  deleteBranch: '删除本地分支', deleteRemoteBranch: '删除远程分支', deleteTag: '删除标签', createTag: '创建标签', applyStash: '应用贮藏',
  deleteStash: '删除贮藏', revert: '还原提交', reset: '重置到此提交', discard: '丢弃文件改动', createStash: '贮藏未暂存改动', fetch: '获取',
  continue: '继续操作', abort: '中止操作', commit: '提交',
};

export const dangerous = new Set<OperationKind>(['deleteBranch', 'deleteRemoteBranch', 'deleteTag', 'deleteStash', 'reset', 'discard', 'abort']);

export type MenuAction = OperationKind | 'openFile' | 'copyOid';
const menus: Record<TargetKind, readonly MenuAction[]> = {
  localBranch: ['checkout', 'pull', 'merge', 'rebase', 'push', 'track', 'rename', 'deleteBranch'],
  remoteBranch: ['checkout', 'pull', 'deleteRemoteBranch'],
  tag: ['checkout', 'deleteTag'],
  stash: ['applyStash', 'deleteStash'],
  commit: ['checkout', 'merge', 'rebase', 'createTag', 'revert', 'reset', 'copyOid'],
  file: ['openFile', 'discard'],
};

export function menuItems(target: Target, context: Context | null, busy = false) {
  const current = context?.currentBranch;
  const display = (name: string) => name.replace(/^refs\/(heads|remotes|tags)\//, '');
  const head = current ? display(current) : context?.head?.slice(0, 8) ?? 'HEAD';
  const branch = display(target.name);
  const occupied = target.kind === 'localBranch' && target.name !== current
    && Boolean(context?.branches.find(item => item.name === target.name)?.worktree);
  return menus[target.kind].map(action => ({
    action,
    shortcut: action === 'copyOid' ? shortcutLabel('selection.copy') : undefined,
    shortcutAria: action === 'copyOid' ? shortcutAria('selection.copy') : undefined,
    label: action === 'copyOid' ? '复制 ID' : action === 'openFile' ? '打开' : action === 'pull' && target.kind === 'remoteBranch'
      ? `拉取到 ${head}` : action === 'checkout' ? `检出 ${target.kind === 'commit' ? target.name.slice(0, 8) : branch}`
      : action === 'merge' ? `合并到 ${head}` : action === 'rebase' ? `变基到 ${target.kind === 'commit' ? target.name.slice(0, 8) : branch}` : labels[action],
    danger: action !== 'openFile' && action !== 'copyOid' && dangerous.has(action),
    disabled: action === 'copyOid' ? !(target.oid ?? target.name) : action === 'openFile' ? !target.entryId
      : busy || (action === 'discard' && !target.entryId) || Boolean(context?.state)
         || (action === 'deleteBranch' && context?.currentBranch === target.name)
         || (['checkout', 'merge', 'rebase'].includes(action) && target.kind === 'localBranch' && current === target.name)
          || (['merge', 'rebase', 'revert', 'reset'].includes(action) && !current)
          || (occupied && ['checkout', 'pull', 'deleteBranch'].includes(action))
          || (['merge', 'rebase'].includes(action) && target.kind === 'commit' && target.oid === context?.head)
        || (action === 'fetch' || action === 'pull' || action === 'push' || action === 'deleteRemoteBranch') && context?.remotes.length === 0,
  }));
}
