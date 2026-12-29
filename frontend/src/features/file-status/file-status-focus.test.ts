import { describe, expect, it } from 'vitest';
import { statusFocusIndex, statusNavigationIndex } from './file-status-focus';
import type { Entry } from './file-status-store';

const entries: Entry[] = Array.from({ length: 10000 }, (_, index) => ({
  id: `${index}`, path: `${index}.txt`, oldPath: null, group: index < 5000 ? 'staged' : 'unstaged', status: 'M', actionable: index !== 5000,
}));

describe('virtual file status keyboard order', () => {
  it('navigates virtual rows and leaves Tab to the browser', () => {
    expect(statusNavigationIndex(10000, 4, 'PageDown', 24)).toBe(28);
    expect(statusNavigationIndex(10000, 4, 'PageUp', 24)).toBe(0);
    expect(statusNavigationIndex(10000, 4999, 'ArrowDown', 24)).toBe(5000);
    expect(statusNavigationIndex(10000, 9999, 'ArrowDown', 24)).toBe(9999);
    expect(statusNavigationIndex(10000, 5, 'Home', 24)).toBe(0);
    expect(statusNavigationIndex(10000, 5, 'End', 24)).toBe(9999);
    expect(statusNavigationIndex(10000, 5, 'Tab', 24)).toBeNull();
    expect(statusNavigationIndex(0, 0, 'Home', 24)).toBeNull();
  });

  it('retains the focused group when a file has staged and unstaged changes', () => {
    const file = entries[0];
    const otherGroup: Entry = { ...file, id: 'other', group: 'unstaged' };
    expect(statusFocusIndex([file, otherGroup], otherGroup, 0)).toBe(1);
    expect(statusFocusIndex([file, { ...otherGroup, id: 'refreshed' }], otherGroup, 0)).toBe(1);
  });

  it('restores moved files or the nearest remaining row after disappearance', () => {
    const file = entries[0];
    const moved: Entry = { ...file, id: 'moved', group: 'unstaged' };
    expect(statusFocusIndex([entries[1], moved], file, 0)).toBe(1);
    expect(statusFocusIndex(entries.slice(1, 4), file, 5)).toBe(2);
    expect(statusFocusIndex([], file, 0)).toBe(-1);
  });
});
