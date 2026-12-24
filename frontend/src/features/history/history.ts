import type { FileDiff } from '../../shared/diff';
import { createGraphBuilder, type GraphCheckpoint, type GraphRow } from './graph';

export type CommitEntry = {
  oid: string; parents: string[]; subject: string; author: string; date: string; graphRoute?: string | null;
};
export type GraphRoute = { id: string; kind: 'merged' | 'unmerged'; distance: number };
export type GraphLayout = { head: string | null; routes: GraphRoute[] };
export type RepositoryRef = { name: string; oid: string; kind: 'branch' | 'remote' | 'tag' };
export type HistoryFilter = { scope: 'all' | 'current'; showRemotes: boolean };
export const defaultHistoryFilter: HistoryFilter = { scope: 'all', showRemotes: true };
export type HistoryCursor = { offset: number; tips: string[]; filter: HistoryFilter; graphLayout?: GraphLayout };
export type HistoryLocation = { index: number; cursor: HistoryCursor };
export type History = {
  repository: string; head: string | null; refs: RepositoryRef[]; commits: CommitEntry[];
  cursor: HistoryCursor; nextCursor: HistoryCursor | null;
};
export type ChangedFile = { status: string; path: string; oldPath: string | null };
export type CommitDetail = CommitEntry & { email: string; message: string; files: ChangedFile[] };
export type HistoryApi = {
  loadHistory(cursor: HistoryCursor | null, filter?: HistoryFilter): Promise<History>;
  locateHistory(oid: string, cursor: HistoryCursor): Promise<HistoryLocation | null>;
  loadCommit(oid: string): Promise<CommitDetail>;
  loadFileDiff(oid: string, fileIndex: number): Promise<FileDiff>;
};
export type LoadState<T> = { kind: 'idle' } | { kind: 'pending' } | { kind: 'ready'; data: T } | { kind: 'error'; message: string };
export type CachedPage = { commits: CommitEntry[]; graphRows: GraphRow[]; checkpoint: GraphCheckpoint };
export type HistorySnapshot = {
  history: LoadState<History>;
  filter: HistoryFilter;
  pages: ReadonlyMap<number, CachedPage>;
  rowCount: number;
  selectedIndex: number;
  selectionVersion: number;
  nextPage: LoadState<null>;
  commit: LoadState<CommitDetail>;
  diff: LoadState<FileDiff>;
  oid: string | null;
  fileIndex: number | null;
};

export const historyPageSize = 30;
export const historyIdleMs = 10 * 60 * 1000;
export const historyMaxCachedPages = 20;
const idle = { kind: 'idle' } as const;
const pending = { kind: 'pending' } as const;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
const pageStart = (index: number) => Math.floor(index / historyPageSize) * historyPageSize;

export function createHistoryStore(api: HistoryApi) {
  let state: HistorySnapshot = {
    history: idle, filter: defaultHistoryFilter, pages: new Map(), rowCount: 0, selectedIndex: -1, selectionVersion: 0,
    nextPage: idle, commit: idle, diff: idle, oid: null, fileIndex: null,
  };
  const listeners = new Set<() => void>();
  let historyRequest = 0;
  let pageRequest = 0;
  let commitRequest = 0;
  let selectionRequest = 0;
  let diffRequest = 0;
  let frontier = createGraphBuilder().checkpoint();
  let viewport = { first: 0, last: 1 };
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let lastActivity = 0;
  let compact = false;
  let disposed = false;
  let open = true;
  let pageSettled = Promise.resolve();
  let historySettled = Promise.resolve();
  let readViewport: (() => { first: number; last: number }) | undefined;

  function update(patch: Partial<HistorySnapshot>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function retainVisible() {
    const firstPage = pageStart(viewport.first);
    const lastPage = pageStart(Math.max(viewport.first, viewport.last - 1));
    const pages = new Map([...state.pages].filter(([offset]) => offset >= firstPage && offset <= lastPage));
    if (pages.size !== state.pages.size) update({ pages });
  }

  function limitPages(pages: Map<number, CachedPage>, requested: number) {
    const first = pageStart(viewport.first);
    const last = pageStart(Math.max(viewport.first, viewport.last - 1));
    const candidates = [...pages.keys()].filter(offset => offset !== requested && (offset < first || offset > last))
      .sort((a, b) => Math.abs(b - requested) - Math.abs(a - requested));
    for (const offset of candidates) {
      if (pages.size <= historyMaxCachedPages) break;
      pages.delete(offset);
    }
    return pages;
  }

  function armIdleTimer() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (disposed) return;
      if (readViewport) viewport = readViewport();
      compact = true;
      retainVisible();
    }, Math.max(0, historyIdleMs - (Date.now() - lastActivity)));
  }

  function markActivity() {
    lastActivity = Date.now();
    compact = false;
    armIdleTimer();
  }

  function visibleRange(first: number, last: number, moved = false) {
    viewport = { first: Math.max(0, first), last: Math.max(first + 1, last) };
    if (moved || lastActivity === 0) {
      markActivity();
    }
    if (compact) retainVisible();
  }

  function loadHistory(filter = state.filter, preserveSelection = false) {
    const previous = preserveSelection ? state.oid : null;
    const listing = historySettled = fetchHistory(filter, previous);
    const generation = historyRequest;
    const selection = selectionRequest;
    if (!previous) return listing;
    return listing.then(async () => {
      if (generation !== historyRequest || selection !== selectionRequest || previous === state.oid
        || state.history.kind !== 'ready' || !state.history.data.nextCursor) return;
      try { await locateCommit(previous); } catch { /* Reload still selects HEAD if restoration fails. */ }
    });
  }

  async function fetchHistory(filter: HistoryFilter, previous: string | null) {
    disposed = false;
    const request = ++historyRequest;
    ++pageRequest;
    ++commitRequest;
    ++selectionRequest;
    ++diffRequest;
    clearTimeout(idleTimer);
    compact = false;
    lastActivity = Date.now();
    viewport = { first: 0, last: 1 };
    frontier = createGraphBuilder().checkpoint();
    update({ history: pending, filter, pages: new Map(), rowCount: 0, selectedIndex: -1, nextPage: idle, commit: idle, diff: idle, oid: null, fileIndex: null });
    let history: History;
    try {
      history = await api.loadHistory(null, filter);
    } catch (error) {
      if (request === historyRequest) update({ history: { kind: 'error', message: errorMessage(error) } });
      return;
    }
    if (request !== historyRequest) return;
    if (!history.cursor.graphLayout) {
      update({ history: { kind: 'error', message: 'Git returned a history snapshot without graph layout.' } });
      return;
    }
    const graph = createGraphBuilder(undefined, history.cursor.graphLayout);
    frontier = graph.checkpoint();
    const page = { commits: history.commits, graphRows: graph.append(history.commits), checkpoint: frontier };
    frontier = graph.checkpoint();
    const preserved = history.commits.findIndex(({ oid }) => oid === previous);
    const selectedIndex = preserved >= 0 ? preserved : Math.max(0, history.commits.findIndex(({ oid }) => oid === history.head));
    // The only owners of summary objects are cached pages. Metadata cannot keep an evicted first page alive.
    update({ history: { kind: 'ready', data: { ...history, commits: [] } }, pages: new Map([[0, page]]), rowCount: history.commits.length, selectedIndex });
    armIdleTimer();
    if (history.commits[selectedIndex]) void loadCommit(history.commits[selectedIndex].oid);
  }

  async function ensureRange(first: number, last: number, advanceFrom?: string, jump?: { location: HistoryLocation; isCurrent(): boolean }) {
    const { history } = state;
    if (history.kind !== 'ready' || state.nextPage.kind === 'pending') return;
    if (compact && !advanceFrom && !jump) {
      first = Math.max(first, viewport.first);
      last = Math.min(last, viewport.last);
    }
    if (last <= first) return;
    const metadata = history.data;
    const target = pageStart(Math.max(0, first));
    const ending = pageStart(Math.max(first, last - 1));
    let missing = target;
    while (missing <= ending && state.pages.has(missing)) missing += historyPageSize;
    if (missing > ending || (missing >= state.rowCount && !metadata.nextCursor)) return;
    const request = ++pageRequest;
    const generation = historyRequest;
    const selection = selectionRequest;
    let settle!: () => void;
    pageSettled = new Promise<void>(resolve => { settle = resolve; });
    update({ nextPage: pending });
    // Rebuild from a retained checkpoint, or replay from zero while keeping only the requested pages.
    const checkpointOffset = [...state.pages.keys()].reduce((nearest, offset) => offset <= missing ? Math.max(nearest, offset) : nearest, 0);
    const useFrontier = state.rowCount <= missing;
    let offset = useFrontier ? state.rowCount : checkpointOffset;
    const checkpoint = useFrontier ? frontier : state.pages.get(checkpointOffset)?.checkpoint;
    const graph = createGraphBuilder(checkpoint, metadata.cursor.graphLayout);
    try {
      while (offset <= ending) {
        const cached = state.pages.get(offset);
        const before = graph.checkpoint();
        const cursor = jump?.location.cursor.offset === offset ? jump.location.cursor : { ...metadata.cursor, offset };
        const response = cached ? null : await api.loadHistory(cursor);
        if (generation !== historyRequest || request !== pageRequest || disposed) return;
        if (jump && !jump.isCurrent()) break;
        const commits = cached?.commits ?? response!.commits;
        const page = { commits, graphRows: graph.append(commits), checkpoint: before };
        const end = offset + commits.length;
        if (offset >= target) {
          const pages = new Map(state.pages);
          pages.set(offset, page);
          const extendsFrontier = end > state.rowCount;
          if (extendsFrontier) frontier = graph.checkpoint();
          const current = state.history.kind === 'ready' ? state.history.data : metadata;
          update({ pages: limitPages(pages, offset), rowCount: Math.max(state.rowCount, end), history: { kind: 'ready', data: {
            ...current, nextCursor: extendsFrontier ? response!.nextCursor : current.nextCursor,
          } } });
          if (compact && !jump) retainVisible();
        }
        if (commits.length < historyPageSize) break;
        offset += historyPageSize;
      }
      update({ nextPage: idle });
      if (advanceFrom && state.oid === advanceFrom && selection === selectionRequest) void selectIndex(target);
    } catch (error) {
      if (generation === historyRequest && request === pageRequest) {
        if (errorMessage(error).startsWith('HISTORY_SNAPSHOT_EXPIRED')) {
          await loadHistory(state.filter, true);
          return;
        }
        update({ nextPage: jump && !jump.isCurrent() ? idle : { kind: 'error', message: errorMessage(error) } });
      }
    } finally {
      settle();
    }
  }

  async function loadNextPage(advanceFrom?: string) {
    if (state.history.kind !== 'ready' || !state.history.data.nextCursor) return;
    markActivity();
    const offset = state.history.data.nextCursor.offset;
    await ensureRange(offset, offset + historyPageSize, advanceFrom);
  }

  async function selectIndex(index: number) {
    if (index < 0 || index >= state.rowCount) return;
    markActivity();
    const request = ++selectionRequest;
    if (state.nextPage.kind === 'pending') await pageSettled;
    if (request !== selectionRequest || disposed) return;
    await ensureRange(index, index + 1);
    if (request !== selectionRequest || disposed) return;
    const commit = state.pages.get(pageStart(index))?.commits[index % historyPageSize];
    if (commit) setSelection(index, commit.oid);
  }

  function setSelection(index: number, oid: string) {
    update({ selectedIndex: index, selectionVersion: state.selectionVersion + 1 });
    if (oid !== state.oid) void loadCommit(oid);
  }

  async function locateCommit(oid: string): Promise<boolean> {
    const request = ++selectionRequest;
    const generation = historyRequest;
    const isCurrent = () => !disposed && generation === historyRequest && request === selectionRequest;
    const checkCurrent = () => {
      if (!isCurrent()) throw new DOMException('History selection was superseded.', 'AbortError');
    };
    const target = oid.toLowerCase();
    if (state.history.kind === 'pending') await historySettled;
    checkCurrent();
    if (state.history.kind === 'error') throw new Error(state.history.message);
    if (state.history.kind !== 'ready') return false;
    markActivity();
    for (const [offset, page] of state.pages) {
      const index = page.commits.findIndex(commit => commit.oid === target);
      if (index >= 0) { setSelection(offset + index, target); return true; }
    }
    const snapshot = state.history.data.cursor;
    let location: HistoryLocation | null;
    try { location = await api.locateHistory(target, snapshot); }
    catch (error) {
      checkCurrent();
      if (errorMessage(error).startsWith('HISTORY_SNAPSHOT_EXPIRED')) {
        await loadHistory(state.filter, true);
        return locateCommit(oid);
      }
      throw error;
    }
    checkCurrent();
    if (!location) return false;
    const { cursor } = location;
    if (!Number.isSafeInteger(location.index) || location.index < 0 || cursor.offset !== pageStart(location.index)
      || cursor.filter.scope !== snapshot.filter.scope || cursor.filter.showRemotes !== snapshot.filter.showRemotes
      || cursor.tips.length !== snapshot.tips.length || cursor.tips.some((tip, index) => tip !== snapshot.tips[index])
      || JSON.stringify(cursor.graphLayout) !== JSON.stringify(snapshot.graphLayout)) {
      throw new Error('Git returned an invalid history location.');
    }
    while (state.nextPage.kind === 'pending') {
      await pageSettled;
      checkCurrent();
    }
    markActivity();
    await ensureRange(location.index, location.index + 1, undefined, { location, isCurrent });
    checkCurrent();
    const commit = state.pages.get(location.cursor.offset)?.commits[location.index % historyPageSize];
    if (!commit && state.nextPage.kind === 'error') throw new Error(state.nextPage.message);
    if (commit?.oid !== target) throw new Error('History location did not match the requested commit.');
    markActivity();
    setSelection(location.index, target);
    return true;
  }

  async function loadCommit(oid: string, preferredFile = 0) {
    const request = ++commitRequest;
    ++diffRequest;
    if (!open) {
      update({ oid, commit: idle, fileIndex: preferredFile, diff: idle });
      return;
    }
    update({ oid, commit: pending, fileIndex: preferredFile, diff: idle });
    let commit: CommitDetail;
    try {
      commit = await api.loadCommit(oid);
    } catch (error) {
      if (request === commitRequest) update({ commit: { kind: 'error', message: errorMessage(error) } });
      return;
    }
    if (request !== commitRequest) return;
    update({ commit: { kind: 'ready', data: commit }, fileIndex: null });
    if (commit.files.length) void loadDiff(oid, commit.files[preferredFile] ? preferredFile : 0);
  }

  async function loadDiff(oid: string, fileIndex: number) {
    const request = ++diffRequest;
    update({ fileIndex, diff: pending });
    try {
      const diff = await api.loadFileDiff(oid, fileIndex);
      if (request === diffRequest) update({ diff: { kind: 'ready', data: diff } });
    } catch (error) {
      if (request === diffRequest) update({ diff: { kind: 'error', message: errorMessage(error) } });
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    loadHistory, loadNextPage, ensureRange, visibleRange, selectIndex, locateCommit,
    setOpen(next: boolean) {
      if (open === next) return;
      open = next;
      if (next) {
        if (state.oid) void loadCommit(state.oid, state.fileIndex ?? 0);
      } else {
        ++commitRequest;
        ++diffRequest;
        compact = true;
        retainVisible();
        update({ commit: idle, diff: idle });
      }
    },
    bindViewport(reader: () => { first: number; last: number }) {
      readViewport = reader;
      return () => { if (readViewport === reader) readViewport = undefined; };
    },
    selectCommit(oid: string) {
      ++selectionRequest;
      markActivity();
      for (const [offset, page] of state.pages) {
        const index = page.commits.findIndex(commit => commit.oid === oid);
        if (index >= 0) { update({ selectedIndex: offset + index, selectionVersion: state.selectionVersion + 1 }); break; }
      }
      if (oid !== state.oid) void loadCommit(oid);
    },
    selectFile(fileIndex: number) {
      const { oid, commit } = state;
      if (oid !== null && commit.kind === 'ready' && commit.data.files[fileIndex] && fileIndex !== state.fileIndex) void loadDiff(oid, fileIndex);
    },
    retryCommit() { if (state.oid !== null) void loadCommit(state.oid); },
    retryDiff() { if (state.oid !== null && state.fileIndex !== null) void loadDiff(state.oid, state.fileIndex); },
    dispose() {
      disposed = true;
      readViewport = undefined;
      clearTimeout(idleTimer);
      ++historyRequest;
      ++pageRequest;
      ++commitRequest;
      ++selectionRequest;
      ++diffRequest;
    },
  };
}

export type HistoryStore = ReturnType<typeof createHistoryStore>;
