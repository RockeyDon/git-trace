import { groups, type Entry } from './file-status-store';

export const STATUS_ROW_HEIGHT = 32;
export const STATUS_HEADING_HEIGHT = 34;
const GROUP_PADDING = 4;
const GROUP_GAP = 13;
const OVERSCAN = 6;

export function statusGroupLayout(entries: Entry[]) {
  let offset = 0;
  return groups.map(({ group, label }) => {
    const files = entries.filter(entry => entry.group === group);
    const rowOffset = offset + STATUS_HEADING_HEIGHT + (files.length ? GROUP_PADDING : 0);
    const height = STATUS_HEADING_HEIGHT + (files.length ? files.length * STATUS_ROW_HEIGHT + GROUP_PADDING * 2 : STATUS_ROW_HEIGHT);
    offset += height + GROUP_GAP;
    return { group, label, entries: files, rowOffset };
  });
}

export function statusRowWindow(count: number, rowOffset: number, scrollTop: number, viewportHeight: number) {
  const start = Math.max(0, Math.min(count, Math.floor((scrollTop - rowOffset) / STATUS_ROW_HEIGHT) - OVERSCAN));
  const end = Math.max(start, Math.min(count, Math.ceil((scrollTop + viewportHeight - rowOffset) / STATUS_ROW_HEIGHT) + OVERSCAN));
  return { start, end };
}
