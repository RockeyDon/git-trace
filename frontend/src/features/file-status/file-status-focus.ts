import type { Entry } from './file-status-store';

export type StatusFocus = { index: number; part: 'file' | 'stage' };

export function nextStatusFocus(entries: readonly Entry[], current: StatusFocus, backwards: boolean, unavailable: boolean): StatusFocus | null {
  if (!entries[current.index]) return null;
  if (!backwards && current.part === 'file' && entries[current.index].actionable && !unavailable) return { ...current, part: 'stage' };
  if (backwards && current.part === 'stage') return { ...current, part: 'file' };
  const index = current.index + (backwards ? -1 : 1);
  if (!entries[index]) return null;
  return { index, part: backwards && entries[index].actionable && !unavailable ? 'stage' : 'file' };
}
