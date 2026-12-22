import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FileDiff } from '../../shared/diff';
import { createHistoryStore as createStore, historyIdleMs } from './history';
import type { CommitDetail, History, HistoryCursor } from './history';

function deferred<T>() {
  let resolve!: (data: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((success, failure) => { resolve = success; reject = failure; });
  return { promise, resolve, reject };
}

const detail = (oid: string): CommitDetail => ({
  oid, parents: [], subject: oid, author: 'name', email: 'name@example.com', date: '', message: oid,
  files: [{ path: 'main.ts', status: 'M', oldPath: null }, { path: 'second.ts', status: 'A', oldPath: null }],
});
const history: History = {
  repository: 'knowledge-admin', head: 'head', commits: [detail('other'), detail('head')], refs: [], cursor: { offset: 0, tips: ['head'] }, nextCursor: null,
};
const cursor: HistoryCursor = { offset: 30, tips: ['head'] };
const firstPage = { ...history, commits: [...history.commits, ...Array.from({ length: 28 }, (_, i) => detail(`older-${i}`))], nextCursor: cursor };
const textDiff = (text: string): FileDiff => ({ kind: 'text', text });
const stores: ReturnType<typeof createStore>[] = [];
function createHistoryStore(api: Parameters<typeof createStore>[0]) {
  const store = createStore(api);
  stores.push(store);
  return store;
}
afterEach(() => { for (const store of stores.splice(0)) store.dispose(); vi.useRealTimers(); });

describe('history browser selection', () => {
  it('selects HEAD even when it is not the first commit, then requests the first file', async () => {
    const loadCommit = vi.fn(async (oid: string) => detail(oid));
    const loadFileDiff = vi.fn(async (_oid: string, _fileIndex: number) => textDiff('initial'));
    const store = createHistoryStore({ loadHistory: async () => history, loadCommit, loadFileDiff });

    await store.loadHistory();
    await Promise.resolve();

    expect(loadCommit).toHaveBeenCalledExactlyOnceWith('head');
    expect(loadFileDiff).toHaveBeenCalledExactlyOnceWith('head', 0);
    expect(store.getSnapshot()).toMatchObject({ oid: 'head', fileIndex: 0, diff: { kind: 'ready', data: textDiff('initial') } });
  });

  it('ignores both fulfilled and failed older detail requests after reselecting the same commit', async () => {
    const first = deferred<CommitDetail>();
    const middle = deferred<CommitDetail>();
    const last = deferred<CommitDetail>();
    const loadCommit = vi.fn<(oid: string) => Promise<CommitDetail>>()
      .mockReturnValueOnce(first.promise).mockReturnValueOnce(middle.promise).mockReturnValueOnce(last.promise);
    const loadFileDiff = vi.fn(async (_oid: string, _fileIndex: number) => textDiff('fresh'));
    const store = createHistoryStore({ loadHistory: async () => history, loadCommit, loadFileDiff });
    await store.loadHistory();
    store.selectCommit('other');
    store.selectCommit('head');

    first.resolve({ ...detail('head'), subject: 'stale' });
    middle.reject('stale failure');
    await Promise.resolve();
    expect(store.getSnapshot()).toMatchObject({ oid: 'head', commit: { kind: 'pending' }, diff: { kind: 'idle' } });
    expect(loadFileDiff).not.toHaveBeenCalled();

    last.resolve(detail('head'));
    await Promise.resolve();
    expect(store.getSnapshot().commit).toEqual({ kind: 'ready', data: detail('head') });
    expect(loadFileDiff).toHaveBeenCalledExactlyOnceWith('head', 0);
  });

  it('ignores stale file diffs across file and commit changes', async () => {
    const first = deferred<FileDiff>();
    const second = deferred<FileDiff>();
    const third = deferred<FileDiff>();
    const loadFileDiff = vi.fn<(oid: string, index: number) => Promise<FileDiff>>()
      .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise);
    const store = createHistoryStore({ loadHistory: async () => history, loadCommit: async (oid) => detail(oid), loadFileDiff });
    await store.loadHistory();
    store.selectFile(1);

    first.resolve(textDiff('old file'));
    await Promise.resolve();
    expect(store.getSnapshot()).toMatchObject({ fileIndex: 1, diff: { kind: 'pending' } });

    store.selectCommit('other');
    second.reject('previous commit');
    third.resolve(textDiff('new commit'));
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot()).toMatchObject({ oid: 'other', fileIndex: 0, diff: { kind: 'ready', data: textDiff('new commit') } });
  });

  it('clears dependent selections on an empty history reload', async () => {
    const oldDiff = deferred<FileDiff>();
    const loadHistory = vi.fn<() => Promise<History>>().mockResolvedValueOnce(history).mockResolvedValueOnce({ ...history, head: null, commits: [] });
    const store = createHistoryStore({ loadHistory, loadCommit: async (oid) => detail(oid), loadFileDiff: () => oldDiff.promise });
    await store.loadHistory();
    await store.loadHistory();
    oldDiff.resolve(textDiff('stale'));
    await Promise.resolve();

    expect(store.getSnapshot()).toMatchObject({ oid: null, fileIndex: null, commit: { kind: 'idle' }, diff: { kind: 'idle' } });
  });
});

describe('history pages', () => {
  it('requests one page at a time and appends without changing selected detail or metadata', async () => {
    const first = firstPage;
    const reply = deferred<History>();
    const loadHistory = vi.fn<(cursor: HistoryCursor | null) => Promise<History>>()
      .mockResolvedValueOnce(first).mockReturnValueOnce(reply.promise);
    const loadCommit = vi.fn(async (oid: string) => detail(oid));
    const store = createHistoryStore({ loadHistory, loadCommit, loadFileDiff: async () => textDiff('original') });
    await store.loadHistory();
    expect(loadHistory.mock.calls).toEqual([[null]]);
    const loading = store.loadNextPage();
    await store.loadNextPage();
    reply.resolve({ ...history, head: null, commits: [detail('past')] });
    await loading;
    await store.loadNextPage();
    expect(loadHistory.mock.calls).toEqual([[null], [cursor]]);
    expect(loadCommit).toHaveBeenCalledExactlyOnceWith('head');
    expect(store.getSnapshot()).toMatchObject({ history: { data: { head: 'head', commits: [] } }, fileIndex: 0 });
    expect(store.getSnapshot().pages.get(0)?.commits).toEqual(first.commits);
    expect(store.getSnapshot().pages.get(30)?.commits).toEqual([detail('past')]);
  });

  it('retains the current page on a failure and retries the same cursor', async () => {
    const loadHistory = vi.fn<(cursor: HistoryCursor | null) => Promise<History>>()
      .mockResolvedValueOnce(firstPage).mockRejectedValueOnce('page failed')
      .mockResolvedValueOnce({ ...history, commits: [detail('past')] });
    const store = createHistoryStore({ loadHistory, loadCommit: async (oid) => detail(oid), loadFileDiff: async () => textDiff('') });
    await store.loadHistory();
    await store.loadNextPage();
    expect(store.getSnapshot()).toMatchObject({ nextPage: { kind: 'error', message: 'page failed' }, oid: 'head', history: { data: { nextCursor: cursor } } });
    await store.loadNextPage('head');
    expect(loadHistory.mock.calls).toEqual([[null], [cursor], [cursor]]);
    expect(store.getSnapshot()).toMatchObject({ nextPage: { kind: 'idle' }, oid: 'past' });
  });

  it('ignores a previous history’s late page after reloading', async () => {
    const reply = deferred<History>();
    const loadHistory = vi.fn<(cursor: HistoryCursor | null) => Promise<History>>()
      .mockResolvedValueOnce(firstPage).mockReturnValueOnce(reply.promise).mockResolvedValueOnce(history);
    const store = createHistoryStore({ loadHistory, loadCommit: async (oid) => detail(oid), loadFileDiff: async () => textDiff('') });
    await store.loadHistory();
    const loading = store.loadNextPage();
    await store.loadHistory();
    reply.resolve({ ...history, commits: [detail('stale')] });
    await loading;
    expect(store.getSnapshot()).toMatchObject({ history: { data: { ...history, commits: [] } }, oid: 'head' });
  });
});

describe('idle history cache', () => {
  function fixture() {
    const rows = Array.from({ length: 120 }, (_, index) => ({ ...detail(`commit-${index}`), parents: index < 119 ? [`commit-${index + 1}`] : [] }));
    const loadHistory = vi.fn(async (cursor: HistoryCursor | null): Promise<History> => {
      const offset = cursor?.offset ?? 0;
      return { ...history, head: 'commit-0', cursor: { offset, tips: ['commit-0'] }, commits: rows.slice(offset, offset + 30),
        nextCursor: offset + 30 < rows.length ? { offset: offset + 30, tips: ['commit-0'] } : null };
    });
    const store = createHistoryStore({ loadHistory, loadCommit: async (oid) => detail(oid), loadFileDiff: async () => textDiff('selected') });
    return { store, loadHistory };
  }

  it('releases both ends only after ten idle minutes and reloads either direction with the same graph', async () => {
    vi.useFakeTimers();
    const { store, loadHistory } = fixture();
    await store.loadHistory();
    await store.loadNextPage();
    await store.loadNextPage();
    await store.loadNextPage();
    const originalFirst = store.getSnapshot().pages.get(0)?.graphRows;
    const originalLast = store.getSnapshot().pages.get(90)?.graphRows;
    store.visibleRange(38, 49, true);
    await vi.advanceTimersByTimeAsync(historyIdleMs - 1);
    expect(store.getSnapshot().pages.size).toBe(4);
    await vi.advanceTimersByTimeAsync(1);
    expect([...store.getSnapshot().pages.keys()]).toEqual([30]);
    expect(store.getSnapshot()).toMatchObject({ rowCount: 120, selectedIndex: 0, oid: 'commit-0', diff: { data: textDiff('selected') } });
    expect(store.getSnapshot().history).toMatchObject({ data: { commits: [] } });
    const requestsBefore = loadHistory.mock.calls.length;
    await store.ensureRange(25, 61);
    expect(loadHistory.mock.calls).toHaveLength(requestsBefore);
    expect([...store.getSnapshot().pages.keys()]).toEqual([30]);

    store.visibleRange(2, 12, true);
    await store.ensureRange(0, 20);
    expect(loadHistory).toHaveBeenLastCalledWith({ offset: 0, tips: ['commit-0'] });
    expect(store.getSnapshot().pages.get(0)?.graphRows).toEqual(originalFirst);
    store.visibleRange(100, 110, true);
    await store.ensureRange(95, 115);
    expect(loadHistory).toHaveBeenLastCalledWith({ offset: 90, tips: ['commit-0'] });
    expect(store.getSnapshot().pages.get(90)?.graphRows).toEqual(originalLast);
  });

  it('restarts the timer when the vertical viewport moves and cancels it on disposal', async () => {
    vi.useFakeTimers();
    const { store } = fixture();
    await store.loadHistory();
    await store.loadNextPage();
    store.visibleRange(0, 10, true);
    await vi.advanceTimersByTimeAsync(historyIdleMs - 1);
    store.visibleRange(1, 11, true);
    await vi.advanceTimersByTimeAsync(2);
    expect(store.getSnapshot().pages.size).toBe(2);
    store.dispose();
    await vi.advanceTimersByTimeAsync(historyIdleMs);
    expect(store.getSnapshot().pages.size).toBe(2);
  });

  it('retains both visible boundary pages and releases all other page and graph data', async () => {
    vi.useFakeTimers();
    const { store } = fixture();
    await store.loadHistory();
    await store.loadNextPage();
    await store.loadNextPage();
    store.visibleRange(27, 36, true);
    await vi.advanceTimersByTimeAsync(historyIdleMs);
    expect([...store.getSnapshot().pages.keys()]).toEqual([0, 30]);
    expect(store.getSnapshot().rowCount).toBe(90);
    expect(store.getSnapshot().pages.get(60)).toBeUndefined();
  });

  it('samples the current viewport before eviction even if its scroll event has not run yet', async () => {
    vi.useFakeTimers();
    const { store } = fixture();
    await store.loadHistory();
    await store.loadNextPage();
    await store.loadNextPage();
    store.visibleRange(1, 12, true);
    const unbind = store.bindViewport(() => ({ first: 38, last: 49 }));
    await vi.advanceTimersByTimeAsync(historyIdleMs);
    expect([...store.getSnapshot().pages.keys()]).toEqual([30]);
    unbind();
  });

  it('allows Home and explicit load-more to restore pages after idle collection', async () => {
    vi.useFakeTimers();
    const { store } = fixture();
    await store.loadHistory();
    await store.loadNextPage();
    store.visibleRange(38, 49, true);
    await vi.advanceTimersByTimeAsync(historyIdleMs);
    expect([...store.getSnapshot().pages.keys()]).toEqual([30]);
    await store.selectIndex(0);
    expect(store.getSnapshot().oid).toBe('commit-0');
    expect(store.getSnapshot().selectionVersion).toBe(1);
    expect(store.getSnapshot().pages.has(0)).toBe(true);
    store.visibleRange(38, 49, true);
    await vi.advanceTimersByTimeAsync(historyIdleMs);
    await store.loadNextPage();
    expect(store.getSnapshot().rowCount).toBe(90);
  });

  it('does not replace a newer selection when an older row is being reloaded', async () => {
    vi.useFakeTimers();
    const { store, loadHistory } = fixture();
    await store.loadHistory();
    await store.loadNextPage();
    store.visibleRange(38, 49, true);
    await vi.advanceTimersByTimeAsync(historyIdleMs);
    const response = deferred<History>();
    loadHistory.mockReturnValueOnce(response.promise);
    const oldSelection = store.selectIndex(0);
    store.selectCommit('commit-35');
    response.resolve({ ...history, commits: Array.from({ length: 30 }, (_, index) => detail(`commit-${index}`)),
      nextCursor: { offset: 30, tips: ['commit-0'] } });
    await oldSelection;
    expect(store.getSnapshot()).toMatchObject({ oid: 'commit-35', selectedIndex: 35 });
  });

  it('waits for an in-flight page before honoring a newer jump to a missing page', async () => {
    vi.useFakeTimers();
    const { store, loadHistory } = fixture();
    await store.loadHistory();
    await store.loadNextPage();
    await store.loadNextPage();
    store.visibleRange(38, 49, true);
    await vi.advanceTimersByTimeAsync(historyIdleMs);
    const response = deferred<History>();
    loadHistory.mockReturnValueOnce(response.promise);
    const earlier = store.selectIndex(0);
    const newer = store.selectIndex(75);
    response.resolve({ ...history, commits: Array.from({ length: 30 }, (_, index) => detail(`commit-${index}`)) });
    await Promise.all([earlier, newer]);
    expect(store.getSnapshot()).toMatchObject({ oid: 'commit-75', selectedIndex: 75 });
  });

  it('does not let an in-flight page retain offscreen data when the idle timer expires', async () => {
    vi.useFakeTimers();
    const { store, loadHistory } = fixture();
    await store.loadHistory();
    store.visibleRange(0, 10, true);
    const response = deferred<History>();
    loadHistory.mockReturnValueOnce(response.promise);
    const request = store.loadNextPage();
    await vi.advanceTimersByTimeAsync(historyIdleMs);
    response.resolve({ ...history, cursor: { offset: 30, tips: ['commit-0'] }, commits: Array.from({ length: 30 }, (_, i) => detail(`late-${i}`)) });
    await request;
    expect([...store.getSnapshot().pages.keys()]).toEqual([0]);
    expect(store.getSnapshot().rowCount).toBe(60);
  });
});
