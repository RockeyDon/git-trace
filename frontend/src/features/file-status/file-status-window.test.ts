import { describe, expect, it } from 'vitest';
import type { Entry } from './file-status-store';
import { STATUS_ROW_HEIGHT, statusGroupLayout, statusRowWindow } from './file-status-window';

const entries = (count: number, group: Entry['group']): Entry[] => Array.from({ length: count }, (_, index) => ({
  id: `${group}-${index}`, path: `${index}.txt`, oldPath: null, group, status: 'M', actionable: true,
}));

describe('file status grouped virtualization', () => {
  it('keeps a bounded row window in each group for a large status snapshot', () => {
    const layout = statusGroupLayout([...entries(50_000, 'staged'), ...entries(50_000, 'unstaged')]);
    expect(layout[0].rowOffset).toBe(38);
    expect(layout[1].rowOffset).toBe(50_000 * STATUS_ROW_HEIGHT + 93);
    const scrollTop = layout[1].rowOffset + 25_000 * STATUS_ROW_HEIGHT;
    const windows = layout.map(group => statusRowWindow(group.entries.length, group.rowOffset, scrollTop, 320));
    expect(windows[0]).toEqual({ start: 50_000, end: 50_000 });
    expect(windows[1]).toEqual({ start: 24_994, end: 25_016 });
    expect(layout[1].entries.slice(windows[1].start, windows[1].end)[6].id).toBe('unstaged-25000');
  });

  it('keeps both groups visible around their boundary without losing row order', () => {
    const layout = statusGroupLayout([...entries(10, 'unstaged'), ...entries(10, 'staged')]);
    const scrollTop = 34 + 10 * STATUS_ROW_HEIGHT - 64;
    const staged = statusRowWindow(10, layout[0].rowOffset, scrollTop, 160);
    const unstaged = statusRowWindow(10, layout[1].rowOffset, scrollTop, 160);
    expect(staged.end).toBe(10);
    expect(unstaged.start).toBe(0);
    expect(unstaged.end).toBeGreaterThan(0);
    expect(layout.map(group => group.group)).toEqual(['staged', 'unstaged']);
    expect(layout[0].entries[0].id).toBe('staged-0');
  });

  it('accounts for an empty group and clamps old scroll positions after a refresh', () => {
    const layout = statusGroupLayout(entries(2, 'unstaged'));
    expect(layout[1].rowOffset).toBe(117);
    expect(statusRowWindow(2, layout[1].rowOffset, 100_000, 320)).toEqual({ start: 2, end: 2 });
    expect(statusRowWindow(2, layout[1].rowOffset, 0, 320)).toEqual({ start: 0, end: 2 });
    expect(statusRowWindow(0, 38, 0, 0)).toEqual({ start: 0, end: 0 });
  });
});
