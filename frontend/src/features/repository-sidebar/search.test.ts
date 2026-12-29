import { describe, expect, it } from 'vitest';
import { nextReferenceMatch, referenceMatches } from './search';
import type { SidebarState } from './store';

const state: SidebarState = {
  info: { data: null, loading: false, error: null },
  sections: {
    local: { expanded: false, loading: false, error: null,
      data: { currentBranch: 'main', detached: false, branches: [{ name: 'main', oid: 'a' }, { name: 'feature/Nested', oid: 'b' }] } },
    remote: { expanded: false, loading: false, error: null, data: [{ name: 'origin/main', oid: 'a' }] },
    tags: { expanded: false, loading: false, error: null, data: [{ name: 'v1.0', oid: 'c' }] },
    stashes: { expanded: false, loading: false, error: null, data: [{ id: 'stash@{9}', name: '保存草稿', branch: 'feature', oid: 'd' }] },
  },
};

describe('sidebar reference search', () => {
  it('searches loaded nested references even when the group is collapsed', () => {
    expect(referenceMatches(state, 'local', ' nested ')).toEqual([{ name: 'refs/heads/feature/Nested', label: 'feature/Nested', oid: 'b' }]);
    expect(referenceMatches(state, 'remote', 'MAIN')[0].name).toBe('refs/remotes/origin/main');
    expect(referenceMatches(state, 'tags', 'v1')[0].name).toBe('refs/tags/v1.0');
  });

  it('includes stash identity, branch and description', () => {
    for (const query of ['stash@{9}', 'FEATURE', '草稿']) expect(referenceMatches(state, 'stashes', query)[0].oid).toBe('d');
    expect(referenceMatches(state, 'stashes', 'missing')).toEqual([]);
  });

  it('cycles matches from the current logical reference and handles empty lists', () => {
    const matches = referenceMatches(state, 'local', '');
    expect(nextReferenceMatch(matches, null, false)?.name).toBe('refs/heads/main');
    expect(nextReferenceMatch(matches, null, true)?.name).toBe('refs/heads/feature/Nested');
    expect(nextReferenceMatch(matches, 'refs/heads/main', false)?.name).toBe('refs/heads/feature/Nested');
    expect(nextReferenceMatch(matches, 'refs/heads/main', true)?.name).toBe('refs/heads/feature/Nested');
    expect(nextReferenceMatch(matches, 'refs/heads/feature/Nested', false)?.name).toBe('refs/heads/main');
    expect(nextReferenceMatch([], null, false)).toBeNull();
  });
});
