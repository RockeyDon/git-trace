import { describe, expect, it } from 'vitest';
import { chordAria, chordLabel, focusIdentity, isShortcutOwnerActive, matchesChord, orderShortcutCandidates,
  shortcutAllowedInOverlay, shortcutDefinitions, shortcutScope, shortcutWindow } from './shortcut-keys';
import type { KeyInput, ShortcutCandidate } from './shortcut-keys';

const key = (overrides: Partial<KeyInput> = {}): KeyInput => ({ key: 'Enter', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, ...overrides });

describe('exact keyboard chords', () => {
  it('matches Command+Enter with case-independent character keys', () => {
    expect(matchesChord(key(), { key: 'Enter', meta: true })).toBe(true);
    expect(matchesChord(key({ key: 'M', shiftKey: true }), shortcutDefinitions['composer.focus'].chord)).toBe(true);
  });

  it.each([{ shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: false }])('rejects extra or missing modifiers %j', modifier => {
    expect(matchesChord(key(modifier), shortcutDefinitions['commit.submit'].chord)).toBe(false);
  });

  it('gives each registered action a distinct chord', () => {
    const chords = Object.values(shortcutDefinitions).map(definition => chordAria(definition.chord));
    expect(new Set(chords).size).toBe(chords.length);
  });

  it('recognizes shifted number keys by their digit code', () => {
    expect(matchesChord(key({ key: '!', code: 'Digit1', shiftKey: true }), shortcutDefinitions['panel.sidebar'].chord)).toBe(true);
    expect(matchesChord(key({ key: '!', code: 'Digit1', shiftKey: true }), shortcutDefinitions['panel.toggleSidebar'].chord)).toBe(false);
  });

  it.each([
    ['app.tabsPrevious', '{', 'BracketLeft'], ['app.tabsNext', '}', 'BracketRight'],
  ] as const)('recognizes shifted bracket keys by physical code for %s', (id, character, code) => {
    const chord = shortcutDefinitions[id].chord;
    expect(matchesChord(key({ key: character, code, shiftKey: true }), chord)).toBe(true);
    expect(matchesChord(key({ key: character, code, shiftKey: false }), chord)).toBe(false);
    expect(matchesChord(key({ key: character, code, shiftKey: true, altKey: true }), chord)).toBe(false);
    expect(matchesChord(key({ key: character, code: 'Backslash', shiftKey: true }), chord)).toBe(false);
  });

  it('assigns close and reopen tab chords without replacing panel keys', () => {
    expect(chordAria(shortcutDefinitions['app.tabsClose'].chord)).toBe('Meta+w');
    expect(chordAria(shortcutDefinitions['app.tabsReopen'].chord)).toBe('Shift+Meta+t');
    expect(chordAria(shortcutDefinitions['panel.toggleSidebar'].chord)).toBe('Meta+1');
  });

  it.each([
    ['panel.toggleSidebar', 'panel.sidebar', '1'], ['panel.toggleStatus', 'panel.status', '2'],
    ['panel.toggleHistory', 'panel.history', '3'], ['panel.toggleCommands', 'panel.commands', '4'],
  ] as const)('assigns the short chord to frequent panel toggle %s', (toggle, focus, digit) => {
    expect(chordAria(shortcutDefinitions[toggle].chord)).toBe(`Meta+${digit}`);
    expect(chordAria(shortcutDefinitions[focus].chord)).toBe(`Shift+Meta+${digit}`);
  });

  it('uses accessible modifier names and readable labels', () => {
    expect(chordAria({ key: '4', meta: true, shift: true })).toBe('Shift+Meta+4');
    expect(chordLabel({ key: 'ArrowDown', meta: true, alt: true })).toBe('⌥⌘↓');
  });
});

describe('shortcut ownership and help scope', () => {
  const entry = (id: string, layer: ShortcutCandidate['layer'], extra: Partial<ShortcutCandidate> = {}): ShortcutCandidate => ({
    id, layer, chord: { key: 'f', meta: true }, ...extra,
  });

  it('orders overlay, control, region and application ownership before numeric priority', () => {
    const entries = [entry('app', 'application', { priority: 100 }), entry('region', 'region'), entry('control', 'control'), entry('overlay', 'overlay')];
    expect(orderShortcutCandidates(entries).map(candidate => candidate.id)).toEqual(['overlay', 'control', 'region', 'app']);
  });

  it('uses the closest control before a wider containing control', () => {
    const entries = [entry('parent', 'control', { owner: {}, distance: 3, priority: 99 }), entry('child', 'control', { owner: {}, distance: 1 })];
    expect(orderShortcutCandidates(entries)[0].id).toBe('child');
  });

  it('reports duplicate enabled registrations in the same scope and owner', () => {
    expect(() => orderShortcutCandidates([entry('first', 'region', { scope: 'history' }), entry('second', 'region', { scope: 'history', priority: 1 })]))
      .toThrow('快捷键注册冲突');
  });

  it('allows independent controls, separate regions and dynamically disabled alternatives', () => {
    expect(() => orderShortcutCandidates([entry('a', 'control', { owner: {} }), entry('b', 'control', { owner: {} })])).not.toThrow();
    expect(() => orderShortcutCandidates([entry('a', 'region', { scope: 'history' }), entry('b', 'region', { scope: 'status' })])).not.toThrow();
    expect(() => orderShortcutCandidates([entry('a', 'region'), entry('b', 'region', { enabled: false })])).not.toThrow();
    expect(orderShortcutCandidates([entry('disabled', 'region', { enabled: false }), entry('enabled', 'region')])[0].id).toBe('enabled');
  });

  it('removes background project registrations before conflict detection and dispatch', () => {
    const foreground = entry('foreground', 'application', { projectOwner: { runtimeId: 'a', active: true } });
    const background = entry('background', 'application', { projectOwner: { runtimeId: 'b', active: false }, priority: 99 });
    expect(orderShortcutCandidates([background, foreground])).toEqual([foreground]);
    expect(orderShortcutCandidates([background])).toEqual([]);
    expect(orderShortcutCandidates([{ ...background, enabled: false }])).toEqual([]);
  });

  it('keeps global owners available and restricts project owners to the configured active entry', () => {
    expect(isShortcutOwnerActive(null, 'a')).toBe(true);
    expect(isShortcutOwnerActive(undefined, null)).toBe(true);
    expect(isShortcutOwnerActive({ runtimeId: 'a', active: true }, 'a')).toBe(true);
    expect(isShortcutOwnerActive({ runtimeId: 'a', active: true }, 'b')).toBe(false);
    expect(isShortcutOwnerActive({ runtimeId: 'a', active: true }, null)).toBe(false);
    expect(isShortcutOwnerActive({ runtimeId: 'a', active: false }, 'a')).toBe(false);
  });

  it.each(['app.tabsPrevious', 'app.tabsNext', 'app.tabsClose', 'app.tabsReopen', 'app.projectBrowser'] as const)(
    'allows %s in editors, terminals and operation progress while giving confirmation modals priority', id => {
      expect(shortcutDefinitions[id].allowInInput).toBe(true);
      expect(shortcutDefinitions[id].terminal).toBe(true);
      expect(shortcutAllowedInOverlay(id, null)).toBe(true);
      expect(shortcutAllowedInOverlay(id, 'operation')).toBe(true);
      expect(shortcutAllowedInOverlay(id, 'modal')).toBe(false);
    },
  );

  it('blocks project actions behind an operation overlay while retaining help', () => {
    expect(shortcutAllowedInOverlay('repository.push', 'operation')).toBe(false);
    expect(shortcutAllowedInOverlay('panel.toggleSidebar', 'operation')).toBe(false);
    expect(shortcutAllowedInOverlay('app.help', 'modal')).toBe(true);
  });

  it('includes the library tab action and separates library and repository help', () => {
    expect(shortcutDefinitions['app.projectBrowser'].label).toBe('切到项目库');
    expect(chordAria(shortcutDefinitions['app.projectBrowser'].chord)).toBe('Shift+Meta+o');
    expect(shortcutWindow('library.cut')).toBe('library');
    expect(shortcutWindow('repository.push')).toBe('project');
    expect(shortcutScope('status.stageAll')).toEqual(['status']);
    expect(shortcutScope('composer.focus')).toBeNull();
  });

  it('prefers a stable logical focus identity to volatile indices and generated DOM IDs', () => {
    expect(focusIdentity({ 'data-focus-key': 'status:unstaged:src/a.ts', 'data-file-index': '4', id: 'react-1' }))
      .toEqual([['data-focus-key', 'status:unstaged:src/a.ts']]);
    expect(focusIdentity({ 'aria-label': '提交说明', id: null })).toEqual([['aria-label', '提交说明']]);
    expect(focusIdentity({})).toEqual([]);
  });
});
