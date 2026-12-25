import { describe, expect, it, vi } from 'vitest';
import { createIdentityStore, validateIdentityState, type IdentityApi, type IdentityState } from './store';

const state = (revision = 'one', status: IdentityState['status'] = 'confirmed'): IdentityState => ({
  identities: [{ id: 'alice', name: 'Alice', email: 'alice@example.com', repositoryCount: 1, repositories: ['/repo/.git'] }],
  selectedId: 'alice', effective: { name: 'Alice', email: 'alice@example.com' }, status, revision, issue: null,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const flush = async () => { for (let index = 0; index < 10; index++) await Promise.resolve(); };
function fixture() {
  let current = state();
  let changed = () => {};
  const dispose = vi.fn();
  const api = {
    load: vi.fn(async (): Promise<unknown> => current),
    create: vi.fn(async (): Promise<unknown> => current),
    remove: vi.fn(async (_id: string, _expectedRevision: string): Promise<unknown> => current),
    confirm: vi.fn(async (_revision: string): Promise<unknown> => current),
    select: vi.fn(async (_id: string, _revision: string): Promise<unknown> => current),
    listen: vi.fn(async (callback: () => void): Promise<() => void> => { changed = callback; return dispose; }),
  } satisfies IdentityApi;
  const store = createIdentityStore(api);
  return { api, store, dispose, change: (value: IdentityState) => { current = value; changed(); } };
}

describe('repository identity state', () => {
  it('validates the complete backend response without accepting malformed state', () => {
    expect(validateIdentityState(state())).toEqual(state());
    for (const value of [null, {}, { ...state(), revision: 1 }, { ...state(), status: 'ok' },
      { ...state(), identities: [{ ...state().identities[0], repositoryCount: 2 }] }, { ...state(), effective: { name: 'Alice' } }]) {
      expect(() => validateIdentityState(value)).toThrow('身份配置格式不符合约定');
    }
  });

  it('subscribes before loading and cleans up subscriptions', async () => {
    const { store, api, dispose } = fixture();
    const stop = store.start();
    expect(api.load).not.toHaveBeenCalled();
    await flush();
    expect(store.getSnapshot()).toMatchObject({ state: state(), loading: false, error: null });
    stop();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('ignores stale reads after another window reports a newer identity', async () => {
    const { store, api, change } = fixture();
    const older = deferred<IdentityState>();
    api.load.mockReturnValueOnce(older.promise);
    const stop = store.start();
    await flush();
    change(state('new'));
    await flush();
    older.resolve(state('old'));
    await flush();
    expect(store.getSnapshot().state?.revision).toBe('new');
    stop();
  });

  it('sends the current revision and refreshes the authoritative state after selection', async () => {
    const { store, api, change } = fixture();
    await store.load();
    const selecting = deferred<IdentityState>();
    api.select.mockReturnValueOnce(selecting.promise);
    const pending = store.select('alice');
    expect(api.select).toHaveBeenCalledWith('alice', 'one');
    change(state('new', 'unconfirmed'));
    selecting.resolve(state('old'));
    expect(await pending).toBe(true);
    expect(store.getSnapshot().state).toEqual(state('new', 'unconfirmed'));
  });

  it('refreshes after mutation errors and preserves the actionable error', async () => {
    const { store, api, change } = fixture();
    await store.load();
    change(state('changed', 'conflict'));
    api.confirm.mockRejectedValueOnce(new Error('仓库身份已变化，请重新确认'));
    expect(await store.confirm()).toBe(false);
    expect(store.getSnapshot()).toMatchObject({ state: state('changed', 'conflict'), error: '仓库身份已变化，请重新确认', busy: false });
  });

  it('serializes mutations and returns created state for the save-and-select flow', async () => {
    const { store, api } = fixture();
    await store.load();
    const creating = deferred<IdentityState>();
    api.create.mockReturnValueOnce(creating.promise);
    const pending = store.create('Bob', 'bob@example.com');
    expect(await store.remove('alice', 'one')).toBe(false);
    expect(api.remove).not.toHaveBeenCalled();
    creating.resolve(state());
    expect(await pending).toEqual(state());
    expect(store.getSnapshot().busy).toBe(false);
  });

  it('forwards the revision captured when deletion was confirmed instead of a newer state', async () => {
    const { store, api, change } = fixture();
    await store.load();
    const observedRevision = store.getSnapshot().state!.revision;
    change(state('new-bindings'));
    await store.load();
    await store.remove('alice', observedRevision);
    expect(api.remove).toHaveBeenCalledExactlyOnceWith('alice', 'one');
  });

  it('does not apply late reads or mutation responses after disposal', async () => {
    const { store, api } = fixture();
    const stop = store.start();
    await flush();
    const selecting = deferred<IdentityState>();
    api.select.mockReturnValueOnce(selecting.promise);
    const pending = store.select('alice');
    stop();
    selecting.resolve(state('late'));
    expect(await pending).toBe(false);
    expect(store.getSnapshot().state?.revision).toBe('one');
    expect(store.getSnapshot().busy).toBe(false);
  });

  it('does not overlap polling reads or poll during a mutation', async () => {
    const { store, api } = fixture();
    await store.load();
    const pendingRead = deferred<IdentityState>();
    api.load.mockReturnValueOnce(pendingRead.promise);
    const refreshing = store.refresh();
    expect(store.getSnapshot().loading).toBe(false);
    await store.refresh();
    expect(api.load).toHaveBeenCalledTimes(2);
    pendingRead.resolve(state('polled'));
    await refreshing;
    const mutation = deferred<IdentityState>();
    api.select.mockReturnValueOnce(mutation.promise);
    const selecting = store.select('alice');
    await store.refresh();
    expect(api.load).toHaveBeenCalledTimes(2);
    mutation.resolve(state());
    await selecting;
  });

  it('returns failure if disposal occurs during the authoritative post-save read', async () => {
    const { store, api } = fixture();
    const stop = store.start();
    await flush();
    const postSave = deferred<IdentityState>();
    api.load.mockReturnValueOnce(postSave.promise);
    const pending = store.create('Bob', 'bob@example.com');
    await flush();
    stop();
    postSave.resolve(state('late'));
    expect(await pending).toBeNull();
    expect(store.getSnapshot().state?.revision).toBe('one');
  });

  it('disposes a subscription which arrives after the provider unmounts', async () => {
    const { store, api, dispose } = fixture();
    const subscription = deferred<() => void>();
    api.listen.mockReturnValueOnce(subscription.promise);
    const stop = store.start();
    stop(); subscription.resolve(dispose);
    await flush();
    expect(dispose).toHaveBeenCalledOnce();
    expect(api.load).not.toHaveBeenCalled();
  });
});
