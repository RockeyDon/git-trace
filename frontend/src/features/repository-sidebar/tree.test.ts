import { describe, expect, it } from 'vitest';
import { buildRefTree, currentAncestors, visibleTree } from './tree';

const ref = (name: string) => ({ name, oid: name });

describe('repository reference tree', () => {
  it('preserves a reference and a directory with the same path', () => {
    const tree = buildRefTree([ref('topic'), ref('topic/child'), ref('main')]);
    expect(tree.filter(node => node.path === 'topic').map(node => node.id)).toEqual(['folder:topic', 'ref:topic']);
    expect(visibleTree(tree, new Set()).map(row => row.node.id)).toEqual(['folder:topic', 'ref:main', 'ref:topic']);
    expect(visibleTree(tree, new Set(['folder:topic'])).map(row => row.node.path)).toEqual(['topic', 'topic/child', 'main', 'topic']);
  });

  it('opens ancestors of the exact current local reference', () => {
    const tree = buildRefTree([ref('feature/nested/current'), ref('feature/other'), ref('main')]);
    const expanded = currentAncestors('feature/nested/current');
    expect([...expanded]).toEqual(['folder:feature', 'folder:feature/nested']);
    expect(visibleTree(tree, expanded).some(row => row.node.path === 'feature/nested/current')).toBe(true);
    expect([...currentAncestors(null)]).toEqual([]);
  });

  it('matches full paths without case and restores manual expansion after clearing', () => {
    const tree = buildRefTree([ref('Feature/Nested/One'), ref('Feature/Other'), ref('main')]);
    const expanded = new Set<string>();
    expect(visibleTree(tree, expanded, 'feature/nested/o').map(row => row.node.path))
      .toEqual(['Feature', 'Feature/Nested', 'Feature/Nested/One']);
    expect(visibleTree(tree, expanded, 'FEATURE/').filter(row => row.node.kind === 'ref').map(row => row.node.path))
      .toEqual(['Feature/Nested/One', 'Feature/Other']);
    expect(expanded.size).toBe(0);
    expect(visibleTree(tree, expanded).map(row => row.node.path)).toEqual(['Feature', 'main']);
    expect(visibleTree(tree, expanded, 'missing')).toEqual([]);
  });
});
