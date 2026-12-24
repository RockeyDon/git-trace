export type FileDiff = { kind: 'text' | 'binary' | 'empty' | 'tooLarge'; text: string };

type DiffLine = { text: string; tone: 'added' | 'deleted' | 'context' | 'meta' };

export function* iterateDiffLines(text: string): Generator<DiffLine & { start: number }> {
  let inHunk = false;
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf('\n', start);
    const end = newline === -1 ? text.length : newline;
    const line = text.slice(start, end);
    if (line.startsWith('diff --git ')) inHunk = false;
    if (line.startsWith('@@ ')) {
      inHunk = true;
    } else if (inHunk) {
      const tone = line.startsWith('+') ? 'added' : line.startsWith('-') ? 'deleted' : line.startsWith('\\') ? 'meta' : 'context';
      yield { text: line, tone, start };
    }
    start = end + 1;
  }
}

export function visibleDiffLines(text: string): DiffLine[] {
  return Array.from(iterateDiffLines(text), ({ text: line, tone }) => ({ text: line, tone }));
}
