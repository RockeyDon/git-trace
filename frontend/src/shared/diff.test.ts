import { describe, expect, it } from 'vitest';
import { iterateDiffLines, visibleDiffLines } from './diff';

describe('visible diff', () => {
  it('omits file headers and hunk coordinates while keeping exact code lines', () => {
    const text = 'diff --git a/file b/file\nindex abc..def 100644\n--- a/file\n+++ b/file\n@@ -1 +1 @@\n---old\n+++new\n context\n\\ No newline at end of file\n';
    expect(visibleDiffLines(text)).toEqual([
      { text: '---old', tone: 'deleted' },
      { text: '+++new', tone: 'added' },
      { text: ' context', tone: 'context' },
      { text: '\\ No newline at end of file', tone: 'meta' },
    ]);
  });

  it('also removes headers between multiple patch sections', () => {
    const text = 'diff --git a/a b/a\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/a b/a\nold mode 100644\nnew mode 120000\n@@ -2 +2 @@\n-c\n+d\n';
    expect(visibleDiffLines(text).map(line => line.text)).toEqual(['-a', '+b', '-c', '+d']);
  });

  it('does not hide code that contains a hunk marker', () => {
    const text = '@@ -6,7 +6,7 @@ function example()\n+@@ literal\n @@ context\n@@ -30 +30 @@\n-@@ deletion\n';
    expect(visibleDiffLines(text).map(line => line.text)).toEqual(['+@@ literal', ' @@ context', '-@@ deletion']);
  });

  it('has no code rows for a rename or mode-only change', () => {
    expect(visibleDiffLines('diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to b\n')).toEqual([]);
  });

  it('iterates lazily without splitting the complete patch and preserves final empty context rows', () => {
    const text = '@@ -1 +1 @@\n+first\n\n+last';
    const lines = iterateDiffLines(text);
    expect(lines.next().value).toEqual({ text: '+first', tone: 'added', start: 12 });
    expect(Array.from(lines).map(line => line.text)).toEqual(['', '+last']);
    expect(visibleDiffLines('@@ -1 +1 @@\n+last\n')).toEqual([{ text: '+last', tone: 'added' }]);
  });
});
