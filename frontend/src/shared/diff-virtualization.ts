import { iterateDiffLines } from './diff';

export const diffRowHeight = 20;

export function diffRange(count: number, scrollTop: number, height: number, rowHeight: number) {
  const first = Math.min(count, Math.max(0, Math.floor(scrollTop / rowHeight) - 8));
  const last = Math.min(count, Math.max(first, Math.ceil((scrollTop + height) / rowHeight) + 8));
  return { first, last };
}

export function indexDiff(text: string) {
  const starts: number[] = [];
  let columns = 0;
  for (const line of iterateDiffLines(text)) {
    starts.push(line.start);
    let width = 0;
    for (const character of line.text) width += character === '\t' ? 4 - width % 4 : character.codePointAt(0)! > 255 ? 2 : 1;
    columns = Math.max(columns, width);
  }
  return { starts, columns };
}

export function indexedDiffLine(text: string, start: number) {
  const end = text.indexOf('\n', start);
  const line = text.slice(start, end === -1 ? text.length : end);
  const tone = line.startsWith('+') ? 'added' : line.startsWith('-') ? 'deleted' : line.startsWith('\\') ? 'meta' : 'context';
  return { text: line, tone };
}

export type DiffPosition = { row: number; column: number };
export type DiffSelection = { anchor: DiffPosition; focus: DiffPosition };

export function orderedDiffSelection(selection: DiffSelection) {
  const { anchor, focus } = selection;
  return anchor.row < focus.row || (anchor.row === focus.row && anchor.column <= focus.column) ? [anchor, focus] : [focus, anchor];
}

export function selectedDiffText(text: string, starts: readonly number[], selection: DiffSelection) {
  const [first, last] = orderedDiffSelection(selection);
  const lines: string[] = [];
  for (let row = first.row; row <= last.row && row < starts.length; row++) {
    const line = indexedDiffLine(text, starts[row]).text;
    lines.push(line.slice(row === first.row ? first.column : 0, row === last.row ? last.column : undefined));
  }
  return lines.join('\n');
}
