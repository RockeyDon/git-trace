import { describe, expect, it } from 'vitest';
import { rowScrollTop, virtualIndexes } from './virtual-list';

describe('sidebar shared scroll viewport', () => {
  it('uses the list position inside the viewport and bounds distant lists', () => {
    expect(virtualIndexes(100_000, 29_000, 290, 29)).toEqual(Array.from({ length: 26 }, (_, index) => index + 992));
    expect(virtualIndexes(100, -1_000, 290, 29)).toEqual([]);
    expect(virtualIndexes(100, 100_000, 290, 29)).toEqual([]);
  });

  it('pins keyboard targets in DOM order with bounded rendering', () => {
    const indexes = virtualIndexes(100_000, 29_000, 290, 29, [0, 99_999, 30_000, 30_000]);
    expect(indexes.length).toBe(29);
    expect(indexes[0]).toBe(0);
    expect(indexes.at(-2)).toBe(30_000);
    expect(indexes.at(-1)).toBe(99_999);
    expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
  });

  it('recovers after search shrinks the list at a distant scroll position', () => {
    expect(virtualIndexes(2, 29_000, 290, 29, [0, 1, 999])).toEqual([0, 1]);
    expect(virtualIndexes(2, 0, 290, 29, [0, 1])).toEqual([0, 1]);
    expect(virtualIndexes(0, 29_000, 290, 29, [0, -1])).toEqual([]);
  });

  it('reveals keyboard and current-branch targets using the shared scroll coordinates', () => {
    expect(rowScrollTop(0, 290, 100, 99, 29)).toBe(2_710);
    expect(rowScrollTop(2_710, 290, 100, 0, 29)).toBe(100);
    expect(rowScrollTop(100, 290, 100, 2, 29)).toBe(100);
    expect(rowScrollTop(0, 290, 100, 99, 37)).toBe(3_510);
  });
});
