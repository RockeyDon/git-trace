import { describe, expect, it } from 'vitest';
import { adjacentEmptyPosition, ancestors, canMove, childEntries, descendantCounts, firstEmptyPosition, validateLibrary, type Library } from './library';

const library: Library = { version: 3, entries: [
  { id: 'folder', kind: 'folder', name: '分组', parentId: null, position: { column: 0, row: 0 } },
  { id: 'nested', kind: 'folder', name: '子分组', parentId: 'folder', position: { column: 0, row: 0 } },
  { id: 'project', kind: 'project', name: '项目', parentId: 'nested', path: '/repo', position: { column: 0, row: 1 } },
  { id: 'root-project', kind: 'project', name: '应用', parentId: null, path: '/root', position: { column: 1, row: 0 } },
] };

describe('project library contract', () => {
  it('validates entries and reconstructs breadcrumbs without losing native paths', () => {
    expect(validateLibrary(library)).toEqual(library);
    expect(ancestors(library, 'nested').map(entry => entry.id)).toEqual(['folder', 'nested']);
    expect(childEntries(library, null).map(entry => entry.id)).toEqual(['folder', 'root-project']);
    expect(descendantCounts(library, 'folder')).toEqual({ folders: 1, projects: 1 });
  });

  it('rejects malformed records, duplicate ids, invalid parents, positions and cycles', () => {
    const values = [null, { version: 1, entries: [] }, { version: 2, entries: [] }, { version: 3, entries: [library.entries[0], library.entries[0]] },
      { version: 3, entries: [{ ...library.entries[2], path: undefined }] },
      { version: 3, entries: [{ ...library.entries[0], parentId: 'missing' }] },
      { version: 3, entries: [{ ...library.entries[0], parentId: 'nested' }, library.entries[1]] },
      { version: 3, entries: [{ ...library.entries[0], parentId: 'root-project' }, library.entries[3]] },
      { version: 3, entries: [{ ...library.entries[0], position: { column: -1, row: 1 } }] },
      { version: 3, entries: [{ ...library.entries[0], position: { column: 1, row: 1 } },
        { ...library.entries[3], parentId: 'missing', position: { column: 1, row: 1 } }] }];
    values.forEach((value, index) => expect(() => validateLibrary(value), `case ${index}`).toThrow());
  });

  it('allows valid moves and rejects self, descendant, project and unchanged targets', () => {
    expect(canMove(library, 'project', null, { column: 2, row: 0 })).toBe(true);
    expect(canMove(library, 'root-project', 'folder')).toBe(true);
    expect(canMove(library, 'root-project', null, { column: 0, row: 0 })).toBe(false);
    expect(canMove(library, 'folder', 'folder')).toBe(false);
    expect(canMove(library, 'folder', 'nested')).toBe(false);
    expect(canMove(library, 'folder', 'root-project')).toBe(false);
    expect(canMove(library, 'project', 'nested')).toBe(false);
    expect(canMove(library, 'missing', null)).toBe(false);
  });

  it('keeps persisted geometry order and allocates the first row-major empty cell', () => {
    expect(childEntries(library, 'nested').map(entry => entry.id)).toEqual(['project']);
    expect(firstEmptyPosition(library, null)).toEqual({ column: 2, row: 0 });
    expect(firstEmptyPosition(library, 'folder')).toEqual({ column: 1, row: 0 });
  });

  it('moves one grid cell only when it is empty and inside the nonnegative grid', () => {
    const folder = library.entries[0];
    expect(adjacentEmptyPosition(library, folder, 'ArrowRight')).toBeNull();
    expect(adjacentEmptyPosition(library, folder, 'ArrowLeft')).toBeNull();
    expect(adjacentEmptyPosition(library, folder, 'ArrowUp')).toBeNull();
    expect(adjacentEmptyPosition(library, folder, 'ArrowDown')).toEqual({ column: 0, row: 1 });
    expect(adjacentEmptyPosition(library, folder, 'Enter')).toBeNull();
    expect(adjacentEmptyPosition(library, library.entries[3], 'ArrowRight')).toEqual({ column: 2, row: 0 });
  });

  it('rejects duplicate cells within one parent', () => {
    expect(() => validateLibrary({ version: 3, entries: [
      { ...library.entries[0], position: { column: 4, row: 4 } },
      { ...library.entries[3], position: { column: 4, row: 4 } },
    ] })).toThrow('重复的网格位置');
  });

  it('preserves v3 restore order and validates the active project', () => {
    const lastSession = { projects: [{ name: '应用', path: '/repo', libraryId: 'project' }], active: '/repo' };
    expect(validateLibrary({ ...library, lastSession }).lastSession).toEqual(lastSession);
    expect(validateLibrary({ ...library, lastSession: { projects: [], active: 'library' } }).lastSession?.projects).toEqual([]);
    for (const invalid of [false, {}, { ...lastSession, active: '/missing' },
      { ...lastSession, projects: [...lastSession.projects, ...lastSession.projects] },
      { ...lastSession, projects: [{ name: '', path: '/repo' }] }, { ...lastSession, projects: [{ ...lastSession.projects[0], libraryId: '' }] }]) {
      expect(() => validateLibrary({ ...library, lastSession: invalid })).toThrow('恢复会话');
    }
  });
});
