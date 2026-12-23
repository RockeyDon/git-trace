import { describe, expect, it } from 'vitest';
import { checkoutDefaults, networkDefaults, operationDefaults, splitRemote } from './defaults';
import { menuItems } from './menu';
import type { Context, Target } from './types';

const context: Context = {
  token: 'snapshot', head: 'full-id', currentBranch: 'refs/heads/main', state: null, conflicts: false,
  remotes: [{name: 'origin', url: '.'}, {name: 'north', url: '.'}, {name: 'north/team', url: '.'}],
  branches: [{name: 'refs/heads/main', upstream: 'refs/remotes/origin/trunk', oid: 'full-id', worktree: null}],
};

describe('operation menu', () => {
  it('keeps actions scoped to the right-clicked row and styles destructive choices', () => {
    expect(menuItems({kind: 'remoteBranch', name: 'refs/remotes/origin/main'}, context).map(({action, danger}) => [action, danger]))
      .toEqual([['checkout', false], ['pull', false], ['deleteRemoteBranch', true]]);
    expect(menuItems({kind: 'commit', name: 'full-id'}, context).map(({action}) => action))
      .toEqual(['checkout', 'merge', 'rebase', 'createTag', 'revert', 'reset', 'copyOid']);
    expect(menuItems({kind: 'stash', name: 'stash@{0}', oid: 'full-id'}, context).map(({action}) => action)).toEqual(['applyStash', 'deleteStash']);
  });
  it('disables current branch deletion and writes during a pending Git operation without disabling copy', () => {
    expect(menuItems({kind: 'localBranch', name: context.currentBranch!}, context).find(item => item.action === 'deleteBranch')?.disabled).toBe(true);
    const commit = menuItems({kind: 'commit', name: 'full-id'}, {...context, state: 'rebase', conflicts: true});
    expect(commit.filter(item => !item.disabled).map(item => item.action)).toEqual(['copyOid']);
  });
  it('allows reset to HEAD but blocks detached or occupied branch mutations', () => {
    const target: Target = {kind: 'commit', name: 'full-id', oid: 'full-id'};
    expect(menuItems(target, context).find(item => item.action === 'reset')?.disabled).toBe(false);
    const detached = menuItems(target, {...context, currentBranch: null});
    for (const action of ['merge', 'rebase', 'revert', 'reset']) expect(detached.find(item => item.action === action)?.disabled).toBe(true);
    const occupied = {...context, branches: [...context.branches, {name: 'refs/heads/topic', oid: 'topic-id', upstream: null, worktree: '/another'}]};
    const menu = menuItems({kind: 'localBranch', name: 'refs/heads/topic'}, occupied);
    for (const action of ['checkout', 'pull', 'deleteBranch']) expect(menu.find(item => item.action === action)?.disabled).toBe(true);
  });
});

describe('operation defaults', () => {
  const remote: Target = {kind: 'remoteBranch', name: 'refs/remotes/north/team/feature/inline'};
  it('uses the longest configured remote name, preserving nested branch names', () => {
    expect(splitRemote(remote.name, context)).toEqual({remote: 'north/team', branch: 'feature/inline'});
    expect(checkoutDefaults(context, remote)).toMatchObject({strategy: 'new', newBranch: 'feature/inline', setUpstream: true});
  });
  it('uses the selected local branch upstream rather than assuming the same remote branch name', () => {
    expect(networkDefaults(context)).toEqual({branch: 'refs/heads/main', remote: 'origin', remoteBranch: 'trunk', hasUpstream: true});
    expect(networkDefaults(context, remote)).toMatchObject({branch: 'refs/heads/main', remote: 'north/team', remoteBranch: 'feature/inline'});
    expect(checkoutDefaults(context, {kind: 'tag', name: 'refs/tags/release'}).strategy).toBe('detach');
  });
  it('uses the requested pull, reset and stash defaults without implicit hard reset or index restoration', () => {
    expect(operationDefaults).toEqual({pullStrategy: 'ff-only', resetMode: 'mixed', includeUntracked: true, dropAfter: true, reinstateIndex: false});
  });
});
