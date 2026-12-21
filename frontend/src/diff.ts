type DiffLine = { text: string; tone: 'hunk' | 'added' | 'deleted' | 'context' | 'meta' };

export function visibleDiffLines(text: string): DiffLine[] {
  let inHunk = false;
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.flatMap((line): DiffLine[] => {
    if (line.startsWith('diff --git ')) inHunk = false;
    if (line.startsWith('@@ ')) {
      inHunk = true;
      return [{ text: line, tone: 'hunk' }];
    }
    if (!inHunk) return [];
    const tone = line.startsWith('+') ? 'added' : line.startsWith('-') ? 'deleted' : line.startsWith('\\') ? 'meta' : 'context';
    return [{ text: line, tone }];
  });
}
