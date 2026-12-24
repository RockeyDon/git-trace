import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSidebarStore, type LocalBranches, type SidebarApi } from './store';

const local = (name: string): LocalBranches => ({ currentBranch: name, detached: false, branches: [{ name, oid: name }] });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
function api(): SidebarApi {
  return {
    info: vi.fn(async () => ({ name: 'project', path: '/project' })),
    local: vi.fn(async () => local('main')),
    remote: vi.fn(async () => []),
    tags: vi.fn(async () => []),
    stashes: vi.fn(async () => []),
  };
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
afterEach(() => vi.useRealTimers());

describe('repository sidebar store', () => {
  it('loads only project metadata on open and lazily requests each expanded group', async () => {
    const source = api();
    const store = createSidebarStore(source);
    store.setOpen(true);
    await flush();
    expect(source.info).toHaveBeenCalledTimes(1);
    expect(source.local).not.toHaveBeenCalled();
    expect(source.remote).not.toHaveBeenCalled();
    expect(source.tags).not.toHaveBeenCalled();
    expect(source.stashes).not.toHaveBeenCalled();
    expect(Object.values(store.getSnapshot().sections).every(section => !section.expanded)).toBe(true);
    store.toggle('remote');
    await flush();
    expect(source.remote).toHaveBeenCalledTimes(1);
    expect(source.local).not.toHaveBeenCalled();
  });

  it('retains cached content while refreshing and reports refresh errors over that cache', async () => {
    const source = api();
    const store = createSidebarStore(source);
    store.setOpen(true);
    store.toggle('local');
    await flush();
    const pending = deferred<LocalBranches>();
    source.local = vi.fn(() => pending.promise);
    store.refreshExpanded();
    expect(store.getSnapshot().sections.local).toMatchObject({ loading: true, data: local('main'), error: null });
    pending.reject(new Error('unavailable'));
    await flush();
    expect(store.getSnapshot().sections.local).toMatchObject({ loading: false, data: local('main'), error: 'unavailable' });
    source.local = vi.fn(async () => local('next'));
    await store.retry('local');
    expect(store.getSnapshot().sections.local).toMatchObject({ data: local('next'), error: null });
  });

  it('releases collapsed groups and ignores late responses after collapse or reexpansion', async () => {
    const source = api();
    const first = deferred<LocalBranches>();
    source.local = () => first.promise;
    const store = createSidebarStore(source);
    store.toggle('local');
    store.toggle('local');
    first.resolve(local('cached'));
    await flush();
    expect(store.getSnapshot().sections.local).toMatchObject({ expanded: false, data: null, loading: false });
    const second = deferred<LocalBranches>();
    source.local = () => second.promise;
    store.toggle('local');
    store.toggle('local');
    const third = deferred<LocalBranches>();
    source.local = () => third.promise;
    store.toggle('local');
    third.resolve(local('latest'));
    await flush();
    second.resolve(local('stale'));
    await flush();
    expect(store.getSnapshot().sections.local.data).toEqual(local('latest'));
    store.toggle('local');
    expect(store.getSnapshot().sections.local).toMatchObject({ expanded: false, data: null, loading: false });
  });

  it('releases all groups while hidden and reloads the expanded groups when reopened', async () => {
    const source = api();
    const store = createSidebarStore(source);
    store.setOpen(true);
    store.toggle('local');
    store.toggle('tags');
    await flush();
    const late = deferred<LocalBranches>();
    source.local = vi.fn(() => late.promise);
    store.refreshExpanded();
    store.setOpen(false);
    expect(store.getSnapshot().sections.local).toMatchObject({ expanded: true, data: null, loading: false, error: null });
    expect(store.getSnapshot().sections.tags).toMatchObject({ expanded: true, data: null, loading: false, error: null });
    late.resolve(local('late'));
    await flush();
    expect(Object.values(store.getSnapshot().sections).every(section => section.data === null)).toBe(true);
    source.local = vi.fn(async () => local('reopened'));
    store.setOpen(true);
    await flush();
    expect(store.getSnapshot().sections.local.data).toEqual(local('reopened'));
    expect(source.tags).toHaveBeenCalledTimes(3);
    expect(source.remote).not.toHaveBeenCalled();
    expect(source.stashes).not.toHaveBeenCalled();
    expect(source.info).toHaveBeenCalledTimes(1);
  });

  it('times out at five seconds and never accepts the expired request result', async () => {
    vi.useFakeTimers();
    const source = api();
    const pending = deferred<LocalBranches>();
    source.local = () => pending.promise;
    const store = createSidebarStore(source);
    store.toggle('local');
    await vi.advanceTimersByTimeAsync(4999);
    expect(store.getSnapshot().sections.local.loading).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(store.getSnapshot().sections.local).toMatchObject({ loading: false, error: '加载超时，请重试' });
    pending.resolve(local('late'));
    await flush();
    expect(store.getSnapshot().sections.local.data).toBeNull();
    source.local = vi.fn(async () => local('retried'));
    await store.retry('local');
    expect(store.getSnapshot().sections.local.data).toEqual(local('retried'));
  });

  it('keeps groups independent and reports invalid API payloads', async () => {
    const source = api();
    const pending = deferred<LocalBranches>();
    source.local = () => pending.promise;
    source.tags = vi.fn(async () => [{ name: 'v1', oid: '1' }]);
    const store = createSidebarStore(source);
    store.toggle('local');
    store.toggle('tags');
    await flush();
    expect(store.getSnapshot().sections.tags.data).toEqual([{ name: 'v1', oid: '1' }]);
    expect(store.getSnapshot().sections.local.loading).toBe(true);
    pending.resolve({ branches: [] } as unknown as LocalBranches);
    await flush();
    expect(store.getSnapshot().sections.local.error).toBe('仓库数据格式不符合约定');
  });
});
