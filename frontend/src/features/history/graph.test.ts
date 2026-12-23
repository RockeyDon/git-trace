import { describe, expect, it } from 'vitest';
import { createGraphBuilder, type GraphRow, type Track } from './graph';
import type { GraphLayout } from './history';

const commit = (oid: string, parents: string[] = [], graphRoute?: string) => ({ oid, parents, graphRoute });
const layout: GraphLayout = { head: 'head', routes: [
  { id: 'near', kind: 'unmerged', distance: 3 },
  { id: 'far', kind: 'unmerged', distance: 12 },
  { id: 'merged', kind: 'merged', distance: 20 },
] };
const positions = (tracks: Track[]) => tracks.map(({ lane, color }) => [lane, color]).sort((a, b) => a[0] - b[0]);

function expectContinuous(rows: GraphRow[]) {
  let previous: Track[] = [];
  for (const row of rows) {
    const top = [...row.arrivals, ...row.pass.map(pass => pass.from)];
    expect(positions(top)).toEqual(positions(previous));
    const middle = [row.node, ...row.pass.map(pass => pass.middle)];
    expect(new Set(middle.map(track => track.lane)).size).toBe(middle.length);
    const bottom = new Map<number, Track>();
    for (const track of [...row.outgoing.map(link => link.track), ...row.pass.map(pass => pass.to)]) {
      if (bottom.has(track.lane)) expect(bottom.get(track.lane)).toBe(track);
      bottom.set(track.lane, track);
    }
    previous = [...bottom.values()];
  }
}

describe('incremental history graph', () => {
  it('keeps the current first-parent chain left even when HEAD is below another tip', () => {
    const rows = createGraphBuilder(undefined, layout).append([
      commit('ahead', ['head'], 'near'), commit('head', ['main'], 'head'), commit('main', ['base'], 'head'), commit('base', [], 'head'),
    ]);
    expect(rows.map(row => row.node.lane)).toEqual([1, 0, 0, 0]);
    expect(rows[1].arrivals[0].lane).toBe(1);
    expectContinuous(rows);
  });

  it('orders overlapping dead-end tracks by tip row distance and puts merged tracks inside them', () => {
    const rows = createGraphBuilder(undefined, layout).append([
      commit('near-tip', ['near-parent'], 'near'),
      commit('far-tip', ['far-parent'], 'far'),
      commit('head', ['main', 'merged-tip'], 'head'),
      commit('merged-tip', ['base'], 'merged'),
      commit('near-parent', ['base'], 'near'),
      commit('far-parent', ['base'], 'far'),
      commit('main', ['base'], 'head'),
      commit('base', [], 'head'),
    ]);
    expect(rows[2].outgoing[1].track.lane).toBe(1);
    expect(rows[2].pass.map(pass => pass.to.lane)).toEqual([2, 3]);
    expect(rows[3].node.lane).toBe(1);
    expect(rows[4].node.lane).toBe(2);
    expect(rows[5].node.lane).toBe(2);
    expect(rows[7].arrivals).toHaveLength(1);
    expectContinuous(rows);
  });

  it('reuses the same column for disjoint branches irrespective of their rank', () => {
    const rows = createGraphBuilder(undefined, layout).append([
      commit('near-tip', ['near-root'], 'near'), commit('near-root', [], 'near'),
      commit('far-tip', ['far-root'], 'far'), commit('far-root', [], 'far'),
      commit('head', [], 'head'),
    ]);
    expect(rows.map(row => row.node.lane)).toEqual([1, 1, 1, 1, 0]);
    expect(rows[0].node.color).not.toBe(rows[2].node.color);
    expectContinuous(rows);
  });

  it('compacts released columns and shares only tracks with the same parent target', () => {
    const rows = createGraphBuilder(undefined, layout).append([
      commit('near-tip', ['near-root'], 'near'), commit('far-tip', ['base'], 'far'),
      commit('near-root', [], 'near'), commit('head', ['base'], 'head'), commit('base', [], 'head'),
    ]);
    expect(rows[2].pass[0].from.lane).toBe(2);
    expect(rows[2].pass[0].middle.lane).toBe(2);
    expect(rows[2].pass[0].to.lane).toBe(1);
    expect(rows[3].pass[0].middle.lane).toBe(1);
    expect(rows[3].outgoing[0].track).toBe(rows[3].pass[0].to);
    expect(rows[4].arrivals.map(track => track.lane)).toEqual([0]);
    expectContinuous(rows);
  });

  it('keeps merged branches without refs inside a live dead-end track', () => {
    const rows = createGraphBuilder(undefined, layout).append([
      commit('near-tip', ['near-parent'], 'near'), commit('head', ['main', 'deleted'], 'head'),
      commit('deleted', ['base']), commit('main', ['base'], 'head'),
      commit('near-parent', ['base'], 'near'), commit('base', [], 'head'),
    ]);
    expect(rows[2].node.lane).toBe(1);
    expect(rows[2].pass.some(pass => pass.middle.lane === 2)).toBe(true);
    expectContinuous(rows);
  });

  it('preserves octopus merges, duplicate-parent suppression and stable checkpoint replay', () => {
    const commits = [commit('head', ['main', 'b', 'c', 'c'], 'head'), commit('b', ['base']), commit('c', ['base']),
      commit('main', ['base'], 'head'), commit('base', [], 'head')];
    const expected = createGraphBuilder(undefined, layout).append(commits);
    expect(expected[0].outgoing.map(link => link.target)).toEqual(['main', 'b', 'c']);
    expectContinuous(expected);
    for (let split = 1; split < commits.length; split++) {
      const graph = createGraphBuilder(undefined, layout);
      const first = graph.append(commits.slice(0, split));
      const checkpoint = graph.checkpoint();
      const restored = createGraphBuilder(checkpoint);
      expect(first.concat(restored.append(commits.slice(split)))).toEqual(expected);
      expect(checkpoint).toEqual(graph.checkpoint());
    }
  });

  it('does not reserve columns for hundreds of inactive refs', () => {
    const crowded: GraphLayout = { head: 'head', routes: Array.from({ length: 200 }, (_, index) =>
      ({ id: `branch-${index}`, kind: 'unmerged', distance: index })) };
    const rows = createGraphBuilder(undefined, crowded).append([
      commit('head', ['main', 'deleted'], 'head'), commit('deleted', ['base']), commit('main', ['base'], 'head'), commit('base', [], 'head'),
    ]);
    expect(rows[1].node.lane).toBe(1);
    expectContinuous(rows);
  });

  it('routes nested merges to their shared parent without duplicate lanes', () => {
    const rows = createGraphBuilder(undefined, layout).append([
      commit('tip', ['a', 'b'], 'near'), commit('head', ['base'], 'head'),
      commit('a', ['base'], 'near'), commit('b', ['base']), commit('base', [], 'head'),
    ]);
    expect(rows[3].node.lane).toBeGreaterThan(0);
    expect(rows[4].arrivals).toHaveLength(1);
    expectContinuous(rows);
  });

  it('connects a merge directly to its adjacent second parent using the waiting inner track', () => {
    const rows = createGraphBuilder(undefined, layout).append([
      commit('head', ['merge', 'parent'], 'head'),
      commit('merge', ['other', 'parent']),
      commit('parent', ['base'], 'merged'),
      commit('other', ['base']),
      commit('base', [], 'head'),
    ]);
    const merge = rows[1];
    const parent = rows[2];
    const link = merge.outgoing.find(link => link.target === 'parent')!;
    expect(link.track).toBe(merge.pass.find(pass => pass.to === link.track)!.to);
    expect(link.track.lane).toBe(parent.node.lane);
    expect(link.track.lane).toBeLessThanOrEqual(Math.max(merge.node.lane, parent.node.lane));
    expect(parent.arrivals).toHaveLength(1);
    expectContinuous(rows);
  });

  it('retains direct shared-parent connections across a page boundary', () => {
    const commits = [commit('head', ['main', 'parent'], 'head'), commit('main', ['base', 'parent'], 'head'),
      commit('parent', ['base'], 'merged'), commit('base', [], 'head')];
    const expected = createGraphBuilder(undefined, layout).append(commits);
    const builder = createGraphBuilder(undefined, layout);
    const first = builder.append(commits.slice(0, 2));
    const restored = createGraphBuilder(builder.checkpoint());
    expect(first.concat(restored.append(commits.slice(2)))).toEqual(expected);
    const link = expected[1].outgoing.find(link => link.target === 'parent')!;
    expect(link.track.lane).toBe(expected[2].node.lane);
    expectContinuous(expected);
  });
});
