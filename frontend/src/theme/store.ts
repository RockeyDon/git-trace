export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = Exclude<ThemeMode, 'system'>;
export interface ThemeConfig { version: 1; mode: ThemeMode }
interface Media {
  matches: boolean;
  addEventListener(type: 'change', listener: () => void): void;
  removeEventListener(type: 'change', listener: () => void): void;
}

export function validateTheme(value: unknown): ThemeConfig {
  if (typeof value !== 'object' || value === null) throw new Error('主题配置格式不符合约定');
  const config = value as Record<string, unknown>;
  if (config.version !== 1 || typeof config.mode !== 'string' || !['light', 'dark', 'system'].includes(config.mode)
    || Object.keys(config).some(key => key !== 'version' && key !== 'mode')) throw new Error('主题配置格式不符合约定');
  return { version: 1, mode: config.mode as ThemeMode };
}

export function resolveTheme(mode: ThemeMode, systemDark: boolean): ResolvedTheme {
  return mode === 'system' ? (systemDark ? 'dark' : 'light') : mode;
}

export function createThemeStore(deps: {
  load: () => Promise<unknown>;
  save: (config: ThemeConfig) => Promise<unknown>;
  listen: (changed: () => void) => Promise<() => void>;
  media: Media;
  apply: (theme: ResolvedTheme) => void;
}) {
  let state = { ready: false, mode: 'light' as ThemeMode, resolved: 'light' as ResolvedTheme, busy: false, error: '' };
  let generation = 0;
  let lifetime = 0;
  let loading = false;
  let saving = false;
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<typeof state>) => {
    state = { ...state, ...patch, busy: loading || saving };
    listeners.forEach(listener => listener());
  };
  const fail = (error: unknown) => publish({ error: error instanceof Error ? error.message : String(error) });
  const apply = (mode: ThemeMode) => {
    const resolved = resolveTheme(mode, deps.media.matches);
    deps.apply(resolved);
    publish({ mode, resolved, ready: true });
  };
  const load = async () => {
    const current = ++generation;
    loading = true;
    publish({ error: '' });
    try {
      const config = validateTheme(await deps.load());
      if (current === generation) apply(config.mode);
    } catch (error) { if (current === generation) fail(error); }
    finally { if (current === generation) { loading = false; publish({}); } }
  };
  const save = async (mode: ThemeMode) => {
    if (!state.ready || state.busy || mode === state.mode) return;
    const currentLifetime = lifetime;
    saving = true;
    publish({ error: '' });
    try {
      validateTheme(await deps.save({ version: 1, mode }));
      // Another window may have saved again before this command returned.
      if (currentLifetime === lifetime) await load();
    } catch (error) { if (currentLifetime === lifetime) fail(error); }
    finally { saving = false; publish({}); }
  };
  const systemChanged = () => { if (state.ready) apply(state.mode); };
  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    start: () => {
      lifetime++;
      let active = true;
      let unlisten: (() => void) | undefined;
      deps.media.addEventListener('change', systemChanged);
      void deps.listen(() => { if (active) void load(); }).then(stop => {
        if (!active) { stop(); return; }
        unlisten = stop;
        return load();
      }).catch(error => { if (active) fail(error); });
      return () => {
        active = false;
        lifetime++;
        generation++;
        loading = false;
        unlisten?.();
        deps.media.removeEventListener('change', systemChanged);
      };
    },
    load, save,
    toggle: () => save(state.resolved === 'light' ? 'dark' : 'light'),
  };
}
