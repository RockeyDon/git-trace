import { describe, expect, it } from 'vitest';
import { chordAria, chordLabel, focusIdentity, matchesChord, orderShortcutCandidates, shortcutDefinitions, shortcutScope, shortcutWindow } from './shortcut-keys';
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

  it('includes the native window action and separates library and repository help', () => {
    expect(shortcutDefinitions['app.projectBrowser'].documentOnly).toBe(true);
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
