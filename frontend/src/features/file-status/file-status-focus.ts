import type { Entry } from './file-status-store';

export type StatusFocus = { index: number; part: 'file' | 'stage' };

export function statusNavigationIndex(count: number, current: number, key: string, pageSize: number): number | null {
  if (!count) return null;
  const movements: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: pageSize, PageUp: -pageSize };
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return key in movements ? Math.max(0, Math.min(count - 1, current + movements[key])) : null;
}

export function statusFocusIndex(entries: readonly Entry[], focused: Entry | null, fallback: number): number {
  if (!entries.length) return -1;
  if (focused) {
    const same = entries.findIndex(entry => entry.id === focused.id || entry.path === focused.path && entry.group === focused.group);
    if (same >= 0) return same;
    const moved = entries.findIndex(entry => entry.path === focused.path);
    if (moved >= 0) return moved;
  }
  return Math.max(0, Math.min(fallback, entries.length - 1));
}
