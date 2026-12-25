export interface Identity { id: string; name: string; email: string; repositoryCount: number; repositories: string[] }
export interface IdentityState {
  identities: Identity[];
  selectedId: string | null;
  effective: { name: string; email: string } | null;
  status: 'confirmed' | 'unconfirmed' | 'conflict' | 'missing';
  revision: string;
  issue: string | null;
}
export interface IdentityApi {
  load(): Promise<unknown>;
  create(name: string, email: string): Promise<unknown>;
  remove(id: string, expectedRevision: string): Promise<unknown>;
  confirm(expectedRevision: string): Promise<unknown>;
  select(id: string, expectedRevision: string): Promise<unknown>;
  listen(changed: () => void): Promise<() => void>;
}
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const pair = (value: unknown): value is Record<string, unknown> & { name: string; email: string } => record(value)
  && typeof value.name === 'string' && typeof value.email === 'string';

export function validateIdentityState(value: unknown): IdentityState {
  if (!record(value) || !Array.isArray(value.identities) || !value.identities.every(identity => pair(identity)
    && record(identity) && typeof identity.id === 'string' && !!identity.id && Number.isSafeInteger(identity.repositoryCount)
    && Number(identity.repositoryCount) >= 0 && Array.isArray(identity.repositories)
    && identity.repositories.every(path => typeof path === 'string') && identity.repositories.length === identity.repositoryCount)
    || !(value.selectedId === null || typeof value.selectedId === 'string')
    || !(value.effective === null || pair(value.effective)) || typeof value.status !== 'string'
    || !['confirmed', 'unconfirmed', 'conflict', 'missing'].includes(value.status) || typeof value.revision !== 'string' || !value.revision
    || !(value.issue === null || typeof value.issue === 'string')) throw new Error('身份配置格式不符合约定');
  return value as unknown as IdentityState;
}

export function createIdentityStore(api: IdentityApi) {
  let snapshot = { state: null as IdentityState | null, loading: false, busy: false, error: null as string | null };
  const subscribers = new Set<() => void>();
  let generation = 0;
  let lifetime = 0;
  const publish = (patch: Partial<typeof snapshot>) => {
    snapshot = { ...snapshot, ...patch };
    subscribers.forEach(listener => listener());
  };
  const message = (error: unknown) => error instanceof Error ? error.message : String(error);
  let reading = false;
  const load = async (background = false) => {
    const current = ++generation;
    reading = true;
    publish({ loading: !background, error: null });
    try {
      const state = validateIdentityState(await api.load());
      if (current === generation) publish({ state, loading: false });
    } catch (error) { if (current === generation) publish({ loading: false, error: message(error) }); }
    finally { if (current === generation) reading = false; }
  };
  const mutate = async (run: () => Promise<unknown>) => {
    if (snapshot.busy || snapshot.loading || !snapshot.state) return false;
    const currentLifetime = lifetime;
    ++generation;
    publish({ busy: true, error: null });
    try {
      validateIdentityState(await run());
      if (currentLifetime !== lifetime) return false;
      await load();
      return currentLifetime === lifetime && snapshot.error === null;
    } catch (error) {
      if (currentLifetime === lifetime) {
        const failure = message(error);
        await load();
        if (currentLifetime === lifetime) publish({ error: failure });
      }
      return false;
    } finally { if (currentLifetime === lifetime) publish({ busy: false }); }
  };
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { subscribers.add(listener); return () => { subscribers.delete(listener); }; },
    start: () => {
      const currentLifetime = ++lifetime;
      let stop: (() => void) | undefined;
      void api.listen(() => { if (currentLifetime === lifetime) void load(); }).then(dispose => {
        if (currentLifetime !== lifetime) { dispose(); return; }
        stop = dispose;
        return load();
      }).catch(error => { if (currentLifetime === lifetime) publish({ error: message(error), loading: false }); });
      return () => { ++lifetime; ++generation; reading = false; stop?.(); publish({ loading: false, busy: false }); };
    },
    load,
    refresh: () => reading || snapshot.busy ? Promise.resolve() : load(snapshot.state !== null),
    create: async (name: string, email: string) => await mutate(() => api.create(name, email)) ? snapshot.state : null,
    remove: (id: string, expectedRevision: string) => mutate(() => api.remove(id, expectedRevision)),
    confirm: () => mutate(() => api.confirm(snapshot.state!.revision)),
    select: (id: string) => mutate(() => api.select(id, snapshot.state!.revision)),
  };
}
