export { diffRowHeight, indexDiff, indexedDiffLine, orderedDiffSelection, selectedDiffText } from '../../shared/diff-virtualization';

export const fileRowHeight = 27;

export function nextFileIndex(key: string, selected: number | null, count: number, height: number) {
  if (!count) return null;
  const page = Math.max(1, Math.floor(height / fileRowHeight));
  const offsets: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page };
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (!(key in offsets)) return null;
  return Math.max(0, Math.min(count - 1, (selected ?? 0) + offsets[key]));
}

export function inspectionRange(count: number, scrollTop: number, height: number, rowHeight: number) {
  const first = Math.min(count, Math.max(0, Math.floor(scrollTop / rowHeight) - 8));
  const last = Math.min(count, Math.max(first, Math.ceil((scrollTop + height) / rowHeight) + 8));
  return { first, last };
}

