import type { FileDiff } from '../../shared/diff';
import { createGraphBuilder, type GraphCheckpoint, type GraphRow } from './graph';

export type CommitEntry = { oid: string; parents: string[]; subject: string; author: string; date: string };
export type RepositoryRef = { name: string; oid: string; kind: 'branch' | 'remote' | 'tag' };
export type HistoryCursor = { offset: number; tips: string[] };
export type History = {
  repository: string; head: string | null; refs: RepositoryRef[]; commits: CommitEntry[];
  cursor: HistoryCursor; nextCursor: HistoryCursor | null;
};
export type ChangedFile = { status: string; path: string; oldPath: string | null };
export type CommitDetail = CommitEntry & { email: string; message: string; files: ChangedFile[] };
export type HistoryApi = {
  loadHistory(cursor: HistoryCursor | null): Promise<History>;
  loadCommit(oid: string): Promise<CommitDetail>;
  loadFileDiff(oid: string, fileIndex: number): Promise<FileDiff>;
};
export type LoadState<T> = { kind: 'idle' } | { kind: 'pending' } | { kind: 'ready'; data: T } | { kind: 'error'; message: string };
export type CachedPage = { commits: CommitEntry[]; graphRows: GraphRow[]; checkpoint: GraphCheckpoint };
export type HistorySnapshot = {
  history: LoadState<History>;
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
const idle = { kind: 'idle' } as const;
const pending = { kind: 'pending' } as const;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
const pageStart = (index: number) => Math.floor(index / historyPageSize) * historyPageSize;

export function createHistoryStore(api: HistoryApi) {
  let state: HistorySnapshot = {
    history: idle, pages: new Map(), rowCount: 0, selectedIndex: -1, selectionVersion: 0,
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
  let pageSettled = Promise.resolve();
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

  async function loadHistory() {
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
    update({ history: pending, pages: new Map(), rowCount: 0, selectedIndex: -1, nextPage: idle, commit: idle, diff: idle, oid: null, fileIndex: null });
    let history: History;
    try {
      history = await api.loadHistory(null);
    } catch (error) {
      if (request === historyRequest) update({ history: { kind: 'error', message: errorMessage(error) } });
      return;
    }
    if (request !== historyRequest) return;
    const graph = createGraphBuilder();
    const page = { commits: history.commits, graphRows: graph.append(history.commits), checkpoint: frontier };
    frontier = graph.checkpoint();
    const selectedIndex = Math.max(0, history.commits.findIndex(({ oid }) => oid === history.head));
    // The only owners of summary objects are cached pages. Metadata cannot keep an evicted first page alive.
    update({ history: { kind: 'ready', data: { ...history, commits: [] } }, pages: new Map([[0, page]]), rowCount: history.commits.length, selectedIndex });
    armIdleTimer();
    if (history.commits[selectedIndex]) void loadCommit(history.commits[selectedIndex].oid);
  }

  async function ensureRange(first: number, last: number, advanceFrom?: string) {
    const { history } = state;
    if (history.kind !== 'ready' || state.nextPage.kind === 'pending') return;
    if (compact && !advanceFrom) {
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
    let offset = missing === state.rowCount ? missing : checkpointOffset;
    const checkpoint = missing === state.rowCount ? frontier : state.pages.get(checkpointOffset)?.checkpoint;
    const graph = createGraphBuilder(checkpoint);
    try {
      while (offset <= ending) {
        const cached = state.pages.get(offset);
        const before = graph.checkpoint();
        const response = cached ? null : await api.loadHistory({ ...metadata.cursor, offset });
        if (generation !== historyRequest || request !== pageRequest || disposed) return;
        const commits = cached?.commits ?? response!.commits;
        const page = { commits, graphRows: graph.append(commits), checkpoint: before };
        const end = offset + commits.length;
        if (offset >= target) {
          const pages = new Map(state.pages);
          pages.set(offset, page);
          const extendsFrontier = end > state.rowCount;
          if (extendsFrontier) frontier = graph.checkpoint();
          const current = state.history.kind === 'ready' ? state.history.data : metadata;
          update({ pages, rowCount: Math.max(state.rowCount, end), history: { kind: 'ready', data: {
            ...current, nextCursor: extendsFrontier ? response!.nextCursor : current.nextCursor,
          } } });
          if (compact) retainVisible();
        }
        if (commits.length < historyPageSize) break;
        offset += historyPageSize;
      }
      update({ nextPage: idle });
      if (advanceFrom && state.oid === advanceFrom && selection === selectionRequest) void selectIndex(target);
    } catch (error) {
      if (generation === historyRequest && request === pageRequest) update({ nextPage: { kind: 'error', message: errorMessage(error) } });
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
    if (commit) {
      update({ selectedIndex: index, selectionVersion: state.selectionVersion + 1 });
      if (commit.oid !== state.oid) void loadCommit(commit.oid);
    }
  }

  async function loadCommit(oid: string) {
    const request = ++commitRequest;
    ++diffRequest;
    update({ oid, commit: pending, fileIndex: null, diff: idle });
    let commit: CommitDetail;
    try {
      commit = await api.loadCommit(oid);
    } catch (error) {
      if (request === commitRequest) update({ commit: { kind: 'error', message: errorMessage(error) } });
      return;
    }
    if (request !== commitRequest) return;
    update({ commit: { kind: 'ready', data: commit } });
    if (commit.files.length) void loadDiff(oid, 0);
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
    loadHistory, loadNextPage, ensureRange, visibleRange, selectIndex,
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
