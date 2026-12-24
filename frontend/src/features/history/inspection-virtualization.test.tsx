import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CommitFiles } from './commit-files';
import { diffRowHeight, fileRowHeight, indexedDiffLine, indexDiff, inspectionRange, nextFileIndex, selectedDiffText } from './inspection-virtualization';
import { VirtualDiff } from '../../shared/virtual-diff';

describe('commit inspection virtualization', () => {
  it('bounds rendered ranges at the beginning, middle and end of a million rows', () => {
    for (const rowHeight of [fileRowHeight, diffRowHeight]) {
      for (const row of [0, 500_000, 999_999]) {
        const { first, last } = inspectionRange(1_000_000, row * rowHeight, 400, rowHeight);
        expect(first).toBeLessThanOrEqual(row);
        expect(last).toBeGreaterThan(row);
        expect(last - first).toBeLessThanOrEqual(Math.ceil(400 / rowHeight) + 16);
      }
      expect(inspectionRange(0, 1000, 400, rowHeight)).toEqual({ first: 0, last: 0 });
      expect(inspectionRange(2, 1000, 400, rowHeight)).toEqual({ first: 2, last: 2 });
    }
  });

  it('indexes only visible patch lines and reads exact text including tabs and missing final newlines', () => {
    const text = 'diff --git a/a b/a\n@@ -1 +1 @@\n-\told\n+中文\n context\ndiff --git a/b b/b\nrename from b\n@@ -1 +1 @@\n+last';
    const index = indexDiff(text);
    expect(index.starts.map(start => indexedDiffLine(text, start))).toEqual([
      { text: '-\told', tone: 'deleted' }, { text: '+中文', tone: 'added' },
      { text: ' context', tone: 'context' }, { text: '+last', tone: 'added' },
    ]);
    expect(index.columns).toBe(8);
  });

  it('keeps a bounded number of file buttons and diff code nodes for huge commits', () => {
    const files = Array.from({ length: 100_000 }, (_, index) => ({ path: `file-${index}`, status: 'M', oldPath: null }));
    const list = renderToStaticMarkup(createElement(CommitFiles, { files, selected: 0, select: () => {} }));
    expect(list.match(/<button /g)).toHaveLength(8);
    expect(list).toContain('aria-setsize="100000"');
    expect(list).toContain('aria-pressed="true"');
    expect(list).toContain('draggable="true"');
    const diff = { kind: 'text' as const, text: '@@ -0,0 +1,100000 @@\n' + '+line\n'.repeat(100_000) };
    const patch = renderToStaticMarkup(createElement(VirtualDiff, { diff }));
    expect(patch.match(/<code /g)).toHaveLength(8);
    expect(patch).toContain(`height:${(100_000 - 8) * diffRowHeight}px`);
  });

  it('copies logical selections across unmounted rows and omitted patch headers in either direction', () => {
    const text = 'diff --git a/a b/a\n@@ -1 +1 @@\n-old\n+中文😀\n context\ndiff --git a/b b/b\n@@ -1 +1 @@\n+last';
    const { starts } = indexDiff(text);
    const anchor = { row: 0, column: 2 };
    const focus = { row: 3, column: 3 };
    expect(selectedDiffText(text, starts, { anchor, focus })).toBe('ld\n+中文😀\n context\n+la');
    expect(selectedDiffText(text, starts, { anchor: focus, focus: anchor })).toBe('ld\n+中文😀\n context\n+la');
    expect(selectedDiffText(text, starts, { anchor, focus: anchor })).toBe('');
    expect(selectedDiffText(text, starts, { anchor: { row: 0, column: 0 }, focus: { row: 3, column: 5 } }))
      .toBe('-old\n+中文😀\n context\n+last');
  });

  it('navigates to unmounted files and clamps keyboard selection to the full list', () => {
    expect(nextFileIndex('End', 0, 100_000, 270)).toBe(99_999);
    expect(nextFileIndex('Home', 99_999, 100_000, 270)).toBe(0);
    expect(nextFileIndex('PageDown', 50_000, 100_000, 270)).toBe(50_010);
    expect(nextFileIndex('PageUp', 50_000, 100_000, 270)).toBe(49_990);
    expect(nextFileIndex('ArrowUp', 0, 100_000, 270)).toBe(0);
    expect(nextFileIndex('ArrowDown', 99_999, 100_000, 270)).toBe(99_999);
    expect(nextFileIndex('Tab', 4, 100_000, 270)).toBeNull();
    expect(nextFileIndex('End', null, 0, 270)).toBeNull();
  });

  it.each(['binary', 'empty', 'tooLarge'] as const)('retains %s diff messages', (kind) => {
    const markup = renderToStaticMarkup(createElement(VirtualDiff, { diff: { kind, text: '' } }));
    expect(markup).toContain(kind === 'binary' ? '二进制文件' : kind === 'tooLarge' ? '差异过大' : '无文本差异');
    expect(markup).not.toContain('<code');
  });
});
