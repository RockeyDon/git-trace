import { describe, expect, it } from 'vitest';
import { nextStatusFocus } from './file-status-focus';
import type { Entry } from './file-status-store';

const entries: Entry[] = Array.from({ length: 10000 }, (_, index) => ({
  id: `${index}`, path: `${index}.txt`, oldPath: null, group: index < 5000 ? 'staged' : 'unstaged', status: 'M', actionable: index !== 5000,
}));

describe('virtual file status keyboard order', () => {
  it('visits both targets and crosses rows outside the mounted viewport in either direction', () => {
    expect(nextStatusFocus(entries, { index: 4998, part: 'file' }, false, false)).toEqual({ index: 4998, part: 'stage' });
    expect(nextStatusFocus(entries, { index: 4998, part: 'stage' }, false, false)).toEqual({ index: 4999, part: 'file' });
    expect(nextStatusFocus(entries, { index: 5001, part: 'file' }, true, false)).toEqual({ index: 5000, part: 'file' });
    expect(nextStatusFocus(entries, { index: 5000, part: 'file' }, true, false)).toEqual({ index: 4999, part: 'stage' });
    expect(nextStatusFocus(entries, { index: 4999, part: 'stage' }, true, false)).toEqual({ index: 4999, part: 'file' });
  });

  it('skips unavailable stage actions and respects list boundaries', () => {
    expect(nextStatusFocus(entries, { index: 5000, part: 'file' }, false, false)).toEqual({ index: 5001, part: 'file' });
    expect(nextStatusFocus(entries, { index: 4, part: 'file' }, false, true)).toEqual({ index: 5, part: 'file' });
    expect(nextStatusFocus(entries, { index: 4, part: 'file' }, true, true)).toEqual({ index: 3, part: 'file' });
    expect(nextStatusFocus(entries, { index: 0, part: 'file' }, true, false)).toBeNull();
    expect(nextStatusFocus(entries, { index: 9999, part: 'stage' }, false, false)).toBeNull();
    expect(nextStatusFocus([], { index: 0, part: 'file' }, false, false)).toBeNull();
  });
});
