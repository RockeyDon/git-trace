import { describe, expect, it } from 'vitest';
import { createGraphBuilder } from './graph';

const commit = (oid: string, ...parents: string[]) => ({ oid, parents });

describe('incremental history graph', () => {
  it('keeps merge forks connected across intervening rows and converges back to their base', () => {
    const history = [commit('merge', 'main', 'topic'), commit('main', 'base'), commit('topic', 'base'), commit('base')];
    const [merge, main, topic, base] = createGraphBuilder().append(history);

    expect(merge.incoming).toBe(false);
    expect(merge.outgoing).toEqual([{ target: 'main', track: main.node }, { target: 'topic', track: topic.node }]);
    expect(main.node).toEqual(merge.node);
    expect(main.pass).toEqual([topic.node]);
    expect(topic.pass).toEqual([base.node]);
    expect(topic.outgoing).toEqual([{ target: 'base', track: base.node }]);
    expect(base).toMatchObject({ incoming: true, pass: [], outgoing: [] });
    const paged = createGraphBuilder();
    expect(paged.append(history.slice(0, 2)).concat(paged.append(history.slice(2)))).toEqual([merge, main, topic, base]);
  });

  it('preserves a parent lane through an intervening page of unrelated history', () => {
    const graph = createGraphBuilder();
    const [a] = graph.append([commit('a', 'b')]);
    const [unrelated] = graph.append([commit('unrelated')]);
    const [b, root] = graph.append([commit('b'), commit('root')]);

    expect(a.outgoing).toEqual([{ target: 'b', track: b.node }]);
    expect(unrelated.pass).toEqual([b.node]);
    expect(b.node).toEqual(a.node);
    expect(b.outgoing).toEqual([]);
    expect(root.incoming).toBe(false);
    expect(root.node.lane).toBe(0);
  });

  it('preserves unique octopus merge links and does not shift existing lanes', () => {
    const history = [commit('m', 'a', 'b', 'c', 'c'), commit('b'), commit('other'), commit('c'), commit('a')];
    const [merge, b, other, c, a] = createGraphBuilder().append(history);

    expect(merge.outgoing.map(({ target, track }) => [target, track.lane])).toEqual([['a', 0], ['b', 1], ['c', 2]]);
    expect(b.node.lane).toBe(1);
    expect(other.node.lane).toBe(1);
    expect(other.pass).toEqual([a.node, c.node]);
    expect(c.node.lane).toBe(2);
  });
});
