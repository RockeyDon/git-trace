import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FileDiff } from '../../shared/diff';
import { createHistoryStore as createStore, defaultHistoryFilter, historyIdleMs, historyMaxCachedPages } from './history';
import type { CommitDetail, CommitEntry, History, HistoryApi, HistoryCursor, HistoryFilter, HistoryLocation } from './history';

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
const firstCursor: HistoryCursor = { offset: 0, tips: ['head'], filter: defaultHistoryFilter, graphLayout: { head: 'head', routes: [] } };
const history: History = { repository: 'knowledge-admin', head: 'head', commits: [detail('other'), detail('head')], refs: [], cursor: firstCursor, nextCursor: null };
const cursor: HistoryCursor = { ...firstCursor, offset: 30 };
const firstPage = { ...history, commits: [...history.commits, ...Array.from({ length: 28 }, (_, i) => detail(`older-${i}`))], nextCursor: cursor };
const textDiff = (text: string): FileDiff => ({ kind: 'text', text });
const stores: ReturnType<typeof createStore>[] = [];
function createHistoryStore(api: Omit<HistoryApi, 'locateHistory'> & Partial<Pick<HistoryApi, 'locateHistory'>>) {
  const store = createStore({ locateHistory: async () => null, ...api });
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
  it('bounds continuously browsed pages and replays evicted graph data from the pinned snapshot', async () => {
    const rows = Array.from({ length: 1800 }, (_, index) => ({ ...detail(`commit-${index}`), parents: index < 1799 ? [`commit-${index + 1}`] : [] }));
    const loadHistory = vi.fn(async (cursor: HistoryCursor | null): Promise<History> => {
      const offset = cursor?.offset ?? 0;
      return { ...history, cursor: { ...firstCursor, offset }, commits: rows.slice(offset, offset + 30),
        nextCursor: offset + 30 < rows.length ? { ...firstCursor, offset: offset + 30 } : null };
    });
    const store = createHistoryStore({ loadHistory, loadCommit: async oid => detail(oid), loadFileDiff: async () => textDiff('') });
    await store.loadHistory();
    const original = store.getSnapshot().pages.get(0);
    for (let index = 1; index < 60; index++) {
      store.visibleRange(index * 30 - 10, index * 30, true);
      await store.loadNextPage();
      expect(store.getSnapshot().pages.size).toBeLessThanOrEqual(historyMaxCachedPages);
    }
    expect(store.getSnapshot().pages.has(0)).toBe(false);
    expect(store.getSnapshot().rowCount).toBe(1800);
    store.visibleRange(0, 10, true);
    await store.ensureRange(0, 20);
    expect(store.getSnapshot().pages.get(0)).toEqual(original);
    expect(loadHistory).toHaveBeenLastCalledWith(firstCursor);
  });

  it('releases hidden inspection data, ignores late responses and restores the selected file', async () => {
    const late = deferred<FileDiff>();
    const loadFileDiff = vi.fn<HistoryApi['loadFileDiff']>().mockResolvedValueOnce(textDiff('first')).mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(textDiff('restored'));
    const loadCommit = vi.fn(async (oid: string) => detail(oid));
    const store = createHistoryStore({ loadHistory: async () => history, loadCommit, loadFileDiff });
    await store.loadHistory();
    await Promise.resolve();
    store.selectFile(1);
    store.setOpen(false);
    late.resolve(textDiff('stale'));
    await late.promise;
    expect(store.getSnapshot()).toMatchObject({ oid: 'head', fileIndex: 1, commit: { kind: 'idle' }, diff: { kind: 'idle' } });
    store.setOpen(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(loadFileDiff).toHaveBeenLastCalledWith('head', 1);
    expect(store.getSnapshot().diff).toEqual({ kind: 'ready', data: textDiff('restored') });
    expect(loadCommit).toHaveBeenCalledTimes(2);
    const lateCommit = deferred<CommitDetail>();
    loadCommit.mockReturnValueOnce(lateCommit.promise);
    store.setOpen(false);
    store.setOpen(true);
    store.setOpen(false);
    lateCommit.resolve(detail('head'));
    await lateCommit.promise;
    expect(store.getSnapshot()).toMatchObject({ fileIndex: 1, commit: { kind: 'idle' }, diff: { kind: 'idle' } });
    store.setOpen(true);
    await Promise.resolve();
    expect(loadFileDiff).toHaveBeenLastCalledWith('head', 1);
  });

  it('keeps refreshed hidden histories lightweight until reopened', async () => {
    const loadCommit = vi.fn(async (oid: string) => detail(oid));
    const store = createHistoryStore({ loadHistory: async () => history, loadCommit, loadFileDiff: async () => textDiff('') });
    store.setOpen(false);
    await store.loadHistory();
    expect(loadCommit).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toMatchObject({ oid: 'head', commit: { kind: 'idle' }, diff: { kind: 'idle' } });
    store.setOpen(true);
    await Promise.resolve();
    expect(loadCommit).toHaveBeenCalledExactlyOnceWith('head');
  });

  it('requests one page at a time and appends without changing selected detail or metadata', async () => {
    const first = firstPage;
    const reply = deferred<History>();
    const loadHistory = vi.fn<(cursor: HistoryCursor | null) => Promise<History>>()
      .mockResolvedValueOnce(first).mockReturnValueOnce(reply.promise);
    const loadCommit = vi.fn(async (oid: string) => detail(oid));
    const store = createHistoryStore({ loadHistory, loadCommit, loadFileDiff: async () => textDiff('original') });
    await store.loadHistory();
    expect(loadHistory.mock.calls).toEqual([[null, defaultHistoryFilter]]);
    const loading = store.loadNextPage();
    await store.loadNextPage();
    reply.resolve({ ...history, head: null, commits: [detail('past')] });
    await loading;
    await store.loadNextPage();
    expect(loadHistory.mock.calls).toEqual([[null, defaultHistoryFilter], [cursor]]);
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
    expect(loadHistory.mock.calls).toEqual([[null, defaultHistoryFilter], [cursor], [cursor]]);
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

  it('reloads a layout snapshot explicitly rejected as expired', async () => {
    const loadHistory = vi.fn<(cursor: HistoryCursor | null) => Promise<History>>()
      .mockResolvedValueOnce(firstPage)
      .mockRejectedValueOnce('HISTORY_SNAPSHOT_EXPIRED: reload history')
      .mockResolvedValueOnce(firstPage);
    const store = createHistoryStore({ loadHistory, loadCommit: async oid => detail(oid), loadFileDiff: async () => textDiff('') });
    await store.loadHistory();
    await store.loadNextPage();
    expect(loadHistory.mock.calls).toEqual([[null, defaultHistoryFilter], [cursor], [null, defaultHistoryFilter]]);
    expect(store.getSnapshot()).toMatchObject({ nextPage: { kind: 'idle' }, oid: 'head', rowCount: 30 });
  });

  it('reports a missing layout contract instead of constructing an arbitrary graph', async () => {
    const store = createHistoryStore({ loadHistory: async () => ({ ...history, cursor: { ...firstCursor, graphLayout: undefined } }),
      loadCommit: async oid => detail(oid), loadFileDiff: async () => textDiff('') });
    await store.loadHistory();
    expect(store.getSnapshot()).toMatchObject({ history: { kind: 'error', message: 'Git returned a history snapshot without graph layout.' } });
    expect(store.getSnapshot().pages.size).toBe(0);
  });
});

describe('idle history cache', () => {
  const initialCursor = { ...firstCursor, tips: ['commit-0'] };
  function fixture() {
    const rows = Array.from({ length: 120 }, (_, index) => ({ ...detail(`commit-${index}`), parents: index < 119 ? [`commit-${index + 1}`] : [] }));
    const loadHistory = vi.fn(async (cursor: HistoryCursor | null): Promise<History> => {
      const offset = cursor?.offset ?? 0;
      return { ...history, head: 'commit-0', cursor: { ...initialCursor, offset }, commits: rows.slice(offset, offset + 30),
        nextCursor: offset + 30 < rows.length ? { ...initialCursor, offset: offset + 30 } : null };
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
    expect(loadHistory).toHaveBeenLastCalledWith(initialCursor);
    expect(store.getSnapshot().pages.get(0)?.graphRows).toEqual(originalFirst);
    store.visibleRange(100, 110, true);
    await store.ensureRange(95, 115);
    expect(loadHistory).toHaveBeenLastCalledWith({ ...initialCursor, offset: 90 });
    expect(store.getSnapshot().pages.get(90)?.graphRows).toEqual(originalLast);
  });

  it('retains reserved branch lanes when replaying an evicted first page', async () => {
    vi.useFakeTimers();
    const graphLayout = { head: 'commit-0', routes: [
      { id: 'near-tip', kind: 'unmerged' as const, distance: 3 }, { id: 'far-tip', kind: 'unmerged' as const, distance: 20 },
    ] };
    const rows: CommitEntry[] = Array.from({ length: 65 }, (_, index) => ({ ...detail(`commit-${index}`),
      parents: index < 64 ? [`commit-${index + 1}`] : [], graphRoute: 'head' }));
    rows[0] = { ...rows[0], parents: ['commit-2', 'deleted'] };
    rows[1] = { ...rows[1], oid: 'deleted', parents: ['commit-2'], graphRoute: null };
    const loadHistory = vi.fn(async (cursor: HistoryCursor | null): Promise<History> => {
      const offset = cursor?.offset ?? 0;
      return { ...history, head: 'commit-0', cursor: { ...initialCursor, graphLayout, offset }, commits: rows.slice(offset, offset + 30),
        nextCursor: offset + 30 < rows.length ? { ...initialCursor, graphLayout, offset: offset + 30 } : null };
    });
    const store = createHistoryStore({ loadHistory, loadCommit: async oid => detail(oid), loadFileDiff: async () => textDiff('') });
    await store.loadHistory();
    await store.loadNextPage();
    const original = store.getSnapshot().pages.get(0)!;
    expect(original.graphRows[1].node.lane).toBe(1);
    store.visibleRange(38, 49, true);
    await vi.advanceTimersByTimeAsync(historyIdleMs);
    expect(store.getSnapshot().pages.has(0)).toBe(false);
    store.visibleRange(0, 10, true);
    await store.ensureRange(0, 20);
    expect(store.getSnapshot().pages.get(0)).toEqual(original);
    expect(loadHistory).toHaveBeenLastCalledWith({ ...initialCursor, graphLayout });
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
      nextCursor: { ...initialCursor, offset: 30 } });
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
    response.resolve({ ...history, cursor: { ...initialCursor, offset: 30 }, commits: Array.from({ length: 30 }, (_, i) => detail(`late-${i}`)) });
    await request;
    expect([...store.getSnapshot().pages.keys()]).toEqual([0]);
    expect(store.getSnapshot().rowCount).toBe(60);
  });
});

describe('locating history commits', () => {
  const allRows = Array.from({ length: 120 }, (_, index) => ({ ...detail(`row-${index}`), parents: index < 119 ? [`row-${index + 1}`] : [] }));
  const pinned = { ...firstCursor, tips: ['row-0'] };
  const far = { index: 106, cursor: { ...pinned, offset: 90 } };
  const current: HistoryFilter = { scope: 'current', showRemotes: false };
  function page(cursor: HistoryCursor | null, filter = defaultHistoryFilter): History {
    const pageCursor = cursor ?? { ...pinned, filter };
    const { offset } = pageCursor;
    const rows = pageCursor.filter.scope === 'current' ? allRows.slice(0, 2) : allRows;
    return { ...history, head: 'row-0', cursor: pageCursor, commits: rows.slice(offset, offset + 30),
      nextCursor: offset + 30 < rows.length ? { ...pageCursor, offset: offset + 30 } : null };
  }
  function fixture() {
    const loadHistory = vi.fn(async (cursor: HistoryCursor | null, filter?: HistoryFilter) => page(cursor, filter));
    const locateHistory = vi.fn(async (_oid: string, cursor: HistoryCursor): Promise<HistoryLocation | null> => cursor.filter.scope === 'all' ? far : null);
    const store = createHistoryStore({ loadHistory, locateHistory, loadCommit: async (oid) => detail(oid), loadFileDiff: async () => textDiff('') });
    return { store, loadHistory, locateHistory };
  }

  it('locates a distant row without caching intermediate pages and preserves its graph', async () => {
    const { store, loadHistory, locateHistory } = fixture();
    const expected = fixture().store;
    await expected.loadHistory();
    for (let next = 0; next < 3; next++) await expected.loadNextPage();
    await store.loadHistory();
    expect(await store.locateCommit('ROW-106')).toBe(true);
    expect(locateHistory).toHaveBeenCalledExactlyOnceWith('row-106', pinned);
    expect(loadHistory.mock.calls.map(([cursor]) => cursor?.offset ?? 0)).toEqual([0, 30, 60, 90]);
    const state = store.getSnapshot();
    expect(state).toMatchObject({ oid: 'row-106', selectedIndex: 106, rowCount: 120, selectionVersion: 1 });
    expect([...state.pages.keys()]).toEqual([0, 90]);
    expect(state.pages.get(90)?.graphRows).toEqual(expected.getSnapshot().pages.get(90)?.graphRows);
    await store.ensureRange(62, 64);
    expect(store.getSnapshot().pages.get(60)?.graphRows).toEqual(expected.getSnapshot().pages.get(60)?.graphRows);
  });

  it('uses the active filter, reports hidden commits, and restores selection on repository refresh', async () => {
    const { store, loadHistory, locateHistory } = fixture();
    await store.loadHistory(current);
    expect(loadHistory).toHaveBeenLastCalledWith(null, current);
    expect(await store.locateCommit('row-106')).toBe(false);
    expect(locateHistory).toHaveBeenLastCalledWith('row-106', { ...pinned, filter: current });
    expect(store.getSnapshot()).toMatchObject({ oid: 'row-0', rowCount: 2 });

    await store.loadHistory(defaultHistoryFilter);
    await store.locateCommit('row-106');
    await store.loadHistory(undefined, true);
    expect(store.getSnapshot()).toMatchObject({ oid: 'row-106', selectedIndex: 106 });
  });

  it('does not let an older locate reply select through a newer click or filter change', async () => {
    const { store, locateHistory } = fixture();
    await store.loadHistory();
    for (const supersede of [() => store.selectCommit('row-15'), () => store.loadHistory(current)]) {
      const reply = deferred<HistoryLocation>();
      locateHistory.mockReturnValueOnce(reply.promise);
      const attempt = store.locateCommit('row-106');
      await supersede();
      reply.resolve(far);
      await expect(attempt).rejects.toMatchObject({ name: 'AbortError' });
      expect(store.getSnapshot().oid).not.toBe('row-106');
    }
  });

  it('stops graph replay after a newer selection arrives', async () => {
    const { store, loadHistory } = fixture();
    await store.loadHistory();
    const pending = deferred<History>();
    loadHistory.mockReturnValueOnce(pending.promise);
    const attempt = store.locateCommit('row-106');
    await Promise.resolve();
    store.selectCommit('row-15');
    pending.resolve(page({ ...pinned, offset: 30 }));
    await expect(attempt).rejects.toMatchObject({ name: 'AbortError' });
    expect(loadHistory).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot()).toMatchObject({ oid: 'row-15', selectedIndex: 15, rowCount: 30 });
  });
});
