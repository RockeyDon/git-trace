import { describe, expect, it, vi } from 'vitest';
import { createThemeStore, resolveTheme, validateTheme, type ThemeConfig } from './store';

const config = (mode: ThemeConfig['mode']): ThemeConfig => ({ version: 1, mode });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture(initial: ThemeConfig = config('light')) {
  let saved = initial;
  let changed = () => {};
  let systemChanged = () => {};
  const media = { matches: false, addEventListener: vi.fn((_type: string, callback: () => void) => { systemChanged = callback; }),
    removeEventListener: vi.fn() };
  const deps = {
    load: vi.fn(async () => saved),
    save: vi.fn(async (value: ThemeConfig) => { saved = value; return value; }),
    listen: vi.fn(async (callback: () => void): Promise<() => void> => { changed = callback; return vi.fn(); }),
    media, apply: vi.fn(),
  };
  const store = createThemeStore(deps);
  return { deps, store, change: (value: ThemeConfig) => { saved = value; changed(); },
    system: (dark: boolean) => { media.matches = dark; systemChanged(); } };
}
const flush = async () => { for (let index = 0; index < 8; index++) await Promise.resolve(); };

describe('theme configuration and synchronization', () => {
  it('strictly validates modes and resolves the system preference', () => {
    for (const mode of ['light', 'dark', 'system'] as const) expect(validateTheme(config(mode))).toEqual(config(mode));
    for (const value of [null, {}, { version: 2, mode: 'dark' }, { version: 1, mode: 'auto' }, { ...config('light'), extra: true },
      { version: 1, mode: { toString: () => 'dark' } }]) {
      expect(() => validateTheme(value)).toThrow();
    }
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('subscribes before loading and removes listeners on stop', async () => {
    const { store, deps } = fixture(config('dark'));
    const stop = store.start();
    expect(deps.load).not.toHaveBeenCalled();
    await flush();
    expect(store.getSnapshot()).toMatchObject({ ready: true, mode: 'dark', resolved: 'dark', busy: false });
    expect(deps.apply).toHaveBeenLastCalledWith('dark');
    stop();
    expect(deps.media.removeEventListener).toHaveBeenCalledOnce();
    expect((await deps.listen.mock.results[0].value)).toHaveBeenCalledOnce();
  });

  it('follows system changes and toggles from the resolved appearance', async () => {
    const { store, system } = fixture(config('system'));
    const stop = store.start();
    await flush();
    system(true);
    expect(store.getSnapshot()).toMatchObject({ mode: 'system', resolved: 'dark' });
    await store.toggle();
    expect(store.getSnapshot()).toMatchObject({ mode: 'light', resolved: 'light' });
    system(true);
    expect(store.getSnapshot().resolved).toBe('light');
    stop();
  });

  it('ignores older responses when another window changes theme', async () => {
    const { store, deps, change } = fixture();
    const old = deferred<ThemeConfig>();
    deps.load.mockReturnValueOnce(old.promise);
    const stop = store.start();
    await flush();
    change(config('dark'));
    await flush();
    old.resolve(config('light'));
    await flush();
    expect(store.getSnapshot()).toMatchObject({ ready: true, mode: 'dark', busy: false });
    stop();
  });

  it('reloads the authoritative value after saving instead of applying a late response', async () => {
    const { store, deps, change } = fixture();
    const stop = store.start();
    await flush();
    const saving = deferred<ThemeConfig>();
    deps.save.mockReturnValueOnce(saving.promise);
    const pending = store.save('dark');
    change(config('system'));
    await flush();
    saving.resolve(config('dark'));
    await pending;
    expect(store.getSnapshot()).toMatchObject({ mode: 'system', busy: false });
    stop();
  });

  it('surfaces load and save failures, retains the last appearance, and permits retry', async () => {
    const { store, deps } = fixture();
    deps.load.mockRejectedValueOnce(new Error('读取失败'));
    await store.load();
    expect(store.getSnapshot()).toMatchObject({ ready: false, busy: false, error: '读取失败' });
    await store.load();
    deps.save.mockRejectedValueOnce(new Error('写入失败'));
    await store.save('dark');
    expect(store.getSnapshot()).toMatchObject({ ready: true, mode: 'light', resolved: 'light', busy: false, error: '写入失败' });
    await store.save('dark');
    expect(store.getSnapshot()).toMatchObject({ mode: 'dark', error: '' });
  });

  it('disposes a late subscription and ignores an in-flight read after stop', async () => {
    const { store, deps } = fixture();
    const subscription = deferred<() => void>();
    deps.listen.mockReturnValueOnce(subscription.promise);
    const stop = store.start();
    stop();
    const dispose = vi.fn();
    subscription.resolve(dispose);
    await flush();
    expect(dispose).toHaveBeenCalledOnce();
    expect(deps.load).not.toHaveBeenCalled();
    const loading = deferred<ThemeConfig>();
    deps.load.mockReturnValueOnce(loading.promise);
    const stopAgain = store.start();
    await flush();
    stopAgain();
    loading.resolve(config('dark'));
    await flush();
    expect(deps.apply).not.toHaveBeenCalled();
  });
});
