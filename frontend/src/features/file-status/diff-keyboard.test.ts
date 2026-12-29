import { describe, expect, it } from 'vitest';
import { moveDiffCaret } from '../../shared/virtual-diff';
import { indexDiff, selectedDiffText } from '../../shared/diff-virtualization';

const text = ['@@ -1 +1 @@', '+a😀bc', ' x', ...Array.from({ length: 100 }, (_, row) => `+row ${row}`)].join('\n');
const { starts } = indexDiff(text);

describe('diff logical keyboard cursor', () => {
  it('moves across Unicode characters and line boundaries', () => {
    expect(moveDiffCaret(text, starts, { row: 0, column: 2 }, 'ArrowRight', 10)).toEqual({ row: 0, column: 4 });
    expect(moveDiffCaret(text, starts, { row: 0, column: 4 }, 'ArrowLeft', 10)).toEqual({ row: 0, column: 2 });
    expect(moveDiffCaret(text, starts, { row: 0, column: 6 }, 'ArrowRight', 10)).toEqual({ row: 1, column: 0 });
    expect(moveDiffCaret(text, starts, { row: 1, column: 0 }, 'ArrowLeft', 10)).toEqual({ row: 0, column: 6 });
  });

  it('navigates beyond mounted rows and supports document boundaries', () => {
    expect(moveDiffCaret(text, starts, { row: 0, column: 5 }, 'PageDown', 40)).toEqual({ row: 40, column: 5 });
    expect(moveDiffCaret(text, starts, { row: 40, column: 5 }, 'PageUp', 80)).toEqual({ row: 0, column: 5 });
    expect(moveDiffCaret(text, starts, { row: 40, column: 2 }, 'Home', 10, true)).toEqual({ row: 0, column: 0 });
    expect(moveDiffCaret(text, starts, { row: 40, column: 2 }, 'End', 10, true)).toEqual({ row: 101, column: 7 });
    expect(moveDiffCaret(text, [], { row: 0, column: 0 }, 'Home', 10)).toBeNull();
    expect(moveDiffCaret(text, starts, { row: 0, column: 0 }, 'Tab', 10)).toBeNull();
  });

  it('uses the existing selection model for a range across virtual pages', () => {
    const anchor = { row: 0, column: 0 };
    const focus = moveDiffCaret(text, starts, anchor, 'PageDown', 40)!;
    expect(selectedDiffText(text, starts, { anchor, focus }).split('\n')).toHaveLength(41);
  });
});
