import { describe, expect, it } from 'vitest';
import { forgetDeletedProjects, mergeRestoredTabs, nextAfterClose, rememberClosed, validateProjectContext,
  type ClosedProject, type ProjectTab } from './tab-session';

const tabs: ProjectTab[] = [
  { key: 'alpha', id: 'saved-alpha', name: 'Alpha', path: '/projects/alpha' },
  { key: 'beta', name: 'Beta', path: '/projects/beta' },
  { key: 'gamma', name: 'Gamma', path: '/projects/gamma' },
];

describe('startup session restoration', () => {
  it('restores the saved active project and rejects a missing active runtime', () => {
    expect(mergeRestoredTabs(tabs, [], 'beta', null).active).toBe('beta');
    expect(mergeRestoredTabs(tabs, [], 'missing', null).active).toBe('library');
  });

  it('preserves an early open and its activation over saved selection', () => {
    const opened = { ...tabs[1], key: 'new-beta', branch: 'main' };
    const result = mergeRestoredTabs(tabs, [opened], 'alpha', 'new-beta');
    expect(result.tabs).toEqual([tabs[0], opened, tabs[2]]);
    expect(result.active).toBe('new-beta');
  });

  it('appends a new early project and preserves explicit library activation', () => {
    const opened = { key: 'delta', name: 'Delta', path: '/projects/delta' };
    expect(mergeRestoredTabs(tabs, [opened], 'alpha', 'delta')).toEqual({ tabs: [...tabs, opened], active: 'delta' });
    expect(mergeRestoredTabs(tabs, [opened], 'alpha', 'library').active).toBe('library');
  });
});

describe('project library deletion', () => {
  const before = tabs.map(tab => ({ ...tab, id: `saved-${tab.key}` }));
  const closed = before.map((entry, position) => ({ ...entry, position }));

  it('removes deleted project records and keeps unrelated unsaved recent projects', () => {
    const unsaved = { name: 'Unsaved', path: '/elsewhere', position: 3 };
    expect(forgetDeletedProjects([...closed, unsaved], before, [before[0], before[2]])).toEqual([closed[0], closed[2], unsaved]);
  });

  it('removes a deleted path reopened without a library id', () => {
    const unsaved = { name: 'Beta', path: before[1].path, position: 1 };
    expect(forgetDeletedProjects([unsaved], before, [before[0], before[2]])).toEqual([]);
  });

  it('keeps recent projects across rename and unrelated additions', () => {
    const after = [...before.map(entry => ({ ...entry, name: 'Renamed' })), { id: 'new', name: 'New', path: '/new' }];
    expect(forgetDeletedProjects(closed, before, after)).toEqual(closed);
  });
});

describe('next tab after closing the active project', () => {
  it('selects the right neighbor when both neighbors exist', () => {
    expect(nextAfterClose(tabs, 'beta')).toBe('gamma');
  });

  it('selects the right neighbor when closing the first tab', () => {
    expect(nextAfterClose(tabs, 'alpha')).toBe('beta');
  });

  it('selects the left neighbor when closing the last tab', () => {
    expect(nextAfterClose(tabs, 'gamma')).toBe('beta');
  });

  it('returns to the library when closing the only tab', () => {
    expect(nextAfterClose([tabs[0]], 'alpha')).toBe('library');
  });
});

describe('recently closed projects', () => {
  const closed: ClosedProject[] = [
    { id: 'saved-alpha', name: 'Old Alpha', path: '/projects/alpha', position: 0 },
    { name: 'Beta', path: '/projects/beta', position: 1 },
    { name: 'Gamma', path: '/projects/gamma', position: 2 },
  ];

  it('deduplicates canonical paths and moves the latest close to the newest position', () => {
    const tab = { ...tabs[0], name: 'Renamed Alpha' };
    expect(rememberClosed(closed, tab, 2)).toEqual([
      closed[1], closed[2], { id: 'saved-alpha', name: 'Renamed Alpha', path: '/projects/alpha', position: 2 },
    ]);
    expect(closed[0]).toEqual({ id: 'saved-alpha', name: 'Old Alpha', path: '/projects/alpha', position: 0 });
  });

  it('keeps distinct paths even when project names match', () => {
    const tab = { key: 'other-alpha', name: 'Old Alpha', path: '/other/alpha' };
    expect(rememberClosed(closed, tab, 1)).toEqual([
      ...closed, { id: undefined, name: 'Old Alpha', path: '/other/alpha', position: 1 },
    ]);
  });

  it('retains the original close position for restoration after the tab list shrinks', () => {
    expect(rememberClosed([], tabs[2], 8)).toEqual([
      { id: undefined, name: 'Gamma', path: '/projects/gamma', position: 8 },
    ]);
  });

  it('records project metadata without runtime or transient tab state', () => {
    const tab = {
      ...tabs[0], branch: 'main', error: 'previous failure',
      project: { name: 'Alpha', path: '/projects/alpha', runtimeId: 'old-runtime' },
    };
    expect(rememberClosed([], tab, 0)).toEqual([
      { id: 'saved-alpha', name: 'Alpha', path: '/projects/alpha', position: 0 },
    ]);
  });
});

describe('project context validation', () => {
  const context = { name: 'Alpha', path: '/projects/alpha', runtimeId: 'runtime-alpha' };

  it('accepts an unsaved project with the required fields', () => {
    expect(validateProjectContext(context)).toEqual({ ...context, id: undefined, error: undefined });
  });

  it('accepts saved project metadata and errors', () => {
    const saved = { ...context, id: 'saved-alpha', error: 'Repository unavailable' };
    expect(validateProjectContext(saved)).toEqual(saved);
    expect(validateProjectContext({ ...context, error: '' }).error).toBe('');
  });

  it('returns a fresh context containing only contracted fields', () => {
    const input = { ...context, branch: 'main' };
    const result = validateProjectContext(input);
    expect(result).not.toBe(input);
    expect(result).toEqual({ ...context, id: undefined, error: undefined });
  });

  it.each([undefined, null, false, 1, 'project', []])('rejects a non-context value %j', value => {
    expect(() => validateProjectContext(value)).toThrow('项目上下文格式不符合约定');
  });

  it.each(['name', 'path', 'runtimeId'] as const)('requires a nonempty string for %s', field => {
    for (const value of [undefined, null, '', false, 1, [], {}]) {
      expect(() => validateProjectContext({ ...context, [field]: value })).toThrow('项目上下文格式不符合约定');
    }
  });

  it.each([null, '', false, 1, [], {}])('rejects an invalid optional project id %j', id => {
    expect(() => validateProjectContext({ ...context, id })).toThrow('项目上下文格式不符合约定');
  });

  it.each([null, false, 1, [], {}])('rejects an invalid optional error %j', error => {
    expect(() => validateProjectContext({ ...context, error })).toThrow('项目上下文格式不符合约定');
  });
});
