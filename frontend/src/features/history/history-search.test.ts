import { expect, it } from 'vitest';
import { validateSearchPage } from './history-search';

const match = { oid: 'a'.repeat(40), parents: [], subject: 'change', author: 'Author', date: '2026-12-29' };

it('accepts bounded search results and continuation through an unmatched batch', () => {
  expect(validateSearchPage({ matches: [match], scanned: 30, nextPosition: 60 }, 30).matches).toEqual([match]);
  expect(validateSearchPage({ matches: [], scanned: 300, nextPosition: 600 }, 300).nextPosition).toBe(600);
  expect(validateSearchPage({ matches: [], scanned: 0, nextPosition: null }, 0).nextPosition).toBeNull();
});

it.each([
  null, {}, { matches: [], scanned: 301, nextPosition: null }, { matches: [], scanned: 3, nextPosition: 0 },
  { matches: Array(31).fill(match), scanned: 31, nextPosition: null },
  { matches: [{ ...match, oid: 'bad' }], scanned: 1, nextPosition: null },
  { matches: [{ ...match, parents: [3] }], scanned: 1, nextPosition: null },
])('rejects malformed or unbounded search responses', value => {
  expect(() => validateSearchPage(value, 0)).toThrow('历史搜索返回格式无效');
});
