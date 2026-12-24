import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../../../desktop/src/theme-bootstrap.js', import.meta.url), 'utf8');

function bootstrap(mode: 'light' | 'dark' | 'system' | null, systemDark: boolean, deferredRoot = false) {
  const root = { dataset: {} as Record<string, string>, style: { colorScheme: '', background: '', color: '', removeProperty: vi.fn() } };
  const document = { documentElement: deferredRoot ? null as typeof root | null : root };
  let mutation = () => {};
  let loaded = () => {};
  const disconnect = vi.fn();
  const observe = vi.fn();
  const context = { window: {}, document, matchMedia: () => ({ matches: systemDark }),
    MutationObserver: class {
      constructor(callback: () => void) { mutation = callback; }
      observe = observe;
      disconnect = disconnect;
    },
    addEventListener: (event: string, callback: () => void) => { if (event === 'DOMContentLoaded') loaded = callback; },
  };
  runInNewContext(source.replace('__GITTRACE_THEME_CONFIG__', JSON.stringify(mode ? { version: 1, mode } : null)), context);
  return { root, observe, disconnect, loaded, setSystem: (dark: boolean) => { systemDark = dark; },
    insertRoot: () => { document.documentElement = root; mutation(); } };
}

describe('document initial theme before application loading', () => {
  it.each([
    ['dark', false, 'dark'], ['light', true, 'light'], ['system', true, 'dark'], ['system', false, 'light'],
    [null, true, 'dark'], [null, false, 'light'],
  ] as const)('applies %s with systemDark=%s before CSS and IPC', (mode, systemDark, expected) => {
    const { root, observe } = bootstrap(mode, systemDark);
    expect(root.dataset.theme).toBe(expected);
    expect(root.style.colorScheme).toBe(expected);
    expect(root.style.background).toBe(`var(--canvas, ${expected === 'dark' ? '#1b2230' : '#fff'})`);
    expect(root.style.color).toBe(`var(--fg, ${expected === 'dark' ? '#d6deeb' : '#1d293b'})`);
    expect(observe).not.toHaveBeenCalled();
  });

  it('applies on the first root mutation and disconnects the observer', () => {
    const { root, observe, disconnect, insertRoot } = bootstrap('dark', false, true);
    expect(root.dataset.theme).toBeUndefined();
    expect(observe).toHaveBeenCalledOnce();
    insertRoot();
    expect(root.dataset.theme).toBe('dark');
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('reads the current system appearance when the root becomes available', () => {
    const { root, setSystem, insertRoot } = bootstrap('system', false, true);
    setSystem(true);
    insertRoot();
    expect(root.dataset.theme).toBe('dark');
    expect(root.style.background).toBe('var(--canvas, #1b2230)');
  });

  it('releases temporary inline colors after CSS loads so later changes use theme tokens', () => {
    const { root, loaded } = bootstrap('dark', false);
    loaded();
    expect(root.style.removeProperty.mock.calls).toEqual([['color-scheme'], ['background'], ['color']]);
    expect(root.dataset.theme).toBe('dark');
  });
});
