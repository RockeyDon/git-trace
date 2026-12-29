import { describe, expect, it } from 'vitest';
import { findTextLines } from './find';

describe('full content text search', () => {
  it('finds all non-overlapping occurrences including off-screen rows', () => {
    const lines = Array.from({ length: 10000 }, (_, index) => index === 9999 ? 'Target target' : 'line');
    expect(findTextLines(lines, 'target')).toEqual([{ row: 9999, column: 0, length: 6 }, { row: 9999, column: 7, length: 6 }]);
  });
  it('treats special characters as literal text and keeps UTF-16 positions', () => {
    expect(findTextLines(['😀a.*中文.*'], '.*')).toEqual([{ row: 0, column: 3, length: 2 }, { row: 0, column: 7, length: 2 }]);
    expect(findTextLines(['anything'], '')).toEqual([]);
  });
});
