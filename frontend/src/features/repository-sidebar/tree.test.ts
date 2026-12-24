import { describe, expect, it } from 'vitest';
import { buildRefTree, currentAncestors, visibleTree } from './tree';

const ref = (name: string) => ({ name, oid: name });

describe('repository reference tree', () => {
  it('deduplicates names independently from same-path folders at every depth', () => {
    const tree = buildRefTree([ref('topic'), ref('topic'), ref('topic/child'), ref('topic/child'), ref('topic/child/nested')]);
    const rows = visibleTree(tree, new Set(['folder:topic', 'folder:topic/child']));
    expect(rows.map(row => row.node.id)).toEqual([
      'folder:topic', 'folder:topic/child', 'ref:topic/child/nested', 'ref:topic/child', 'ref:topic',
    ]);
    expect(new Set(rows.map(row => row.node.id)).size).toBe(rows.length);
  });

  it('builds and searches one hundred thousand siblings', () => {
    const refs = Array.from({ length: 100_000 }, (_, index) => ref(`branch-${String(index).padStart(6, '0')}`));
    const tree = buildRefTree(refs);
    expect(tree.length).toBe(100_000);
    expect(tree[0].path).toBe('branch-000000');
    expect(tree.at(-1)?.path).toBe('branch-099999');
    expect(visibleTree(tree, new Set(), 'branch-099999').map(row => row.node.path)).toEqual(['branch-099999']);
  });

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
