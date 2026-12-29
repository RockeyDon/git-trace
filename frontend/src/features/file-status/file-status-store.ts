import { invoke } from '@tauri-apps/api/core';
import type { FileDiff } from '../../shared/diff';

export type Group = 'staged' | 'unstaged';
export type Entry = { id: string; path: string; oldPath: string | null; group: Group; status: string; actionable: boolean };
export type Snapshot = { snapshotId: string; entries: Entry[] };
export type StatusApi = {
  loadStatus(): Promise<Snapshot>;
  loadDiff(snapshotId: string, entryId: string): Promise<FileDiff>;
  setStaged(snapshotId: string, entryId: string, staged: boolean): Promise<Snapshot>;
  setGroupStaged(snapshotId: string, group: Group, staged: boolean): Promise<Snapshot>;
};
export type LoadState<T> = { kind: 'idle' } | { kind: 'pending' } | { kind: 'ready'; data: T } | { kind: 'error'; message: string };
type PanelState = {
  snapshot: Snapshot | null;
  selected: Entry | null;
  loading: boolean;
  operation: string | null;
  loadError: string | null;
  actionError: string | null;
  diff: LoadState<FileDiff>;
};

export const createStatusApi = (runtimeId?: string): StatusApi => ({
  loadStatus: () => invoke('load_file_status', { runtimeId }),
  loadDiff: (snapshotId, entryId) => invoke('load_worktree_diff', { runtimeId, snapshotId, entryId }),
  setStaged: (snapshotId, entryId, staged) => invoke('set_file_staged', { runtimeId, snapshotId, entryId, staged }),
  setGroupStaged: (snapshotId, group, staged) => invoke('set_file_group_staged', { runtimeId, snapshotId, group, staged }),
});
export const groups = [{ group: 'staged', label: '已暂存' }, { group: 'unstaged', label: '未暂存' }] as const;
const idle = { kind: 'idle' } as const;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
export const entryPath = (entry: Entry) => entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path;

function matchSelection(entries: Entry[], selected: Entry | null, previousIndex: number) {
  if (selected) {
    const same = entries.find(({ path, group }) => path === selected.path && group === selected.group);
    if (same) return same;
    const moved = entries.find(({ path }) => path === selected.path);
    if (moved) return moved;
    // Unstaging a rename can split it into a deleted source and an untracked destination.
    const related = entries.find(({ oldPath }) => oldPath === selected.path)
      ?? (selected.oldPath && entries.find(({ path }) => path === selected.oldPath));
    if (related) return related;
  }
  const orderedEntries = groups.flatMap(({ group }) => entries.filter(entry => entry.group === group));
  return orderedEntries[Math.max(0, Math.min(previousIndex, orderedEntries.length - 1))] ?? null;
}

export function createFileStatusStore(api: StatusApi = createStatusApi()) {
  let state: PanelState = { snapshot: null, selected: null, loading: false, operation: null, loadError: null, actionError: null, diff: idle };
  const listeners = new Set<() => void>();
  let active = false;
  let opening = 0;
  let statusRequest = 0;
  let diffRequest = 0;
  let diffInFlight: number | undefined;
  let backgroundRefresh: Promise<void> | undefined;
  let selectionRequest = 0;
  let repositoryBusy = false;
  let writeReserved = false;

  function update(patch: Partial<PanelState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  async function loadDiff(entry = state.selected, quiet = false) {
    if (!active || !state.snapshot || state.loading || state.operation !== null || repositoryBusy || state.loadError !== null
      || !entry || !state.snapshot.entries.includes(entry)) return;
    const request = ++diffRequest;
    diffInFlight = request;
    const { snapshotId } = state.snapshot;
    if (!quiet) update({ selected: entry, diff: { kind: 'pending' } });
    try {
      const data = await api.loadDiff(snapshotId, entry.id);
      if (request === diffRequest && !(quiet && state.diff.kind === 'ready' && state.diff.data.kind === data.kind && state.diff.data.text === data.text)) {
        update({ diff: { kind: 'ready', data } });
      }
    } catch (error) {
      if (request === diffRequest) update({ diff: { kind: 'error', message: errorMessage(error) } });
    } finally {
      if (diffInFlight === request) diffInFlight = undefined;
    }
  }

  function acceptSnapshot(snapshot: Snapshot, preferred = state.selected, preserveDiff = false) {
    const previousEntries = groups.flatMap(({ group }) => state.snapshot?.entries.filter(entry => entry.group === group) ?? []);
    const previousIndex = state.selected ? previousEntries.indexOf(state.selected) : 0;
    const selected = matchSelection(snapshot.entries, preferred, previousIndex);
    const same = selected && preferred && selected.path === preferred.path && selected.group === preferred.group && selected.oldPath === preferred.oldPath;
    update({ snapshot, selected, loading: false, loadError: null, operation: null, diff: preserveDiff && same ? state.diff : idle });
    return Boolean(preserveDiff && same && (state.diff.kind === 'ready' || state.diff.kind === 'error'));
  }

  async function refresh(clearActionError = true, preferred = state.selected, quiet = false) {
    if (!active || state.operation !== null || repositoryBusy) return;
    if (quiet && (state.loading || diffInFlight === diffRequest)) return;
    const request = ++statusRequest;
    const selection = selectionRequest;
    ++diffRequest;
    if (!quiet) update({ loading: true, loadError: null, diff: idle, actionError: clearActionError ? null : state.actionError });
    try {
      const snapshot = await api.loadStatus();
      if (request !== statusRequest) return;
      const preserveDiff = acceptSnapshot(snapshot, selection === selectionRequest ? preferred : state.selected, quiet);
      void loadDiff(undefined, preserveDiff);
    } catch (error) {
      if (request === statusRequest) update({ loading: false, loadError: errorMessage(error) });
    }
  }

  function latestEntry(entry: Entry) {
    return state.snapshot?.entries.find(item => item.path === entry.path && item.group === entry.group && item.oldPath === entry.oldPath);
  }

  async function changeStage(entry: Entry) {
    if (!active || state.loading || state.operation !== null || repositoryBusy || writeReserved || state.loadError !== null || !entry.actionable) return;
    writeReserved = true;
    try { await executeStage(entry); }
    finally { writeReserved = false; }
  }

  async function executeStage(entry: Entry) {
    const startedIn = opening;
    if (backgroundRefresh) {
      await backgroundRefresh;
      if (!active || startedIn !== opening) return;
      const latest = latestEntry(entry);
      if (!latest?.actionable || latest.status !== entry.status) {
        update({ actionError: '文件状态已变化，请重新选择。' });
        return;
      }
      entry = latest;
    }
    const { snapshot, selected } = state;
    if (!active || !snapshot || state.loading || state.operation !== null || repositoryBusy || state.loadError !== null
      || !entry.actionable || !snapshot.entries.includes(entry)) return;
    const staged = entry.group === 'unstaged';
    const target: Group = staged ? 'staged' : 'unstaged';
    const preferred = selected?.id === entry.id ? { ...entry, group: target } : selected;
    const selection = selectionRequest;
    ++diffRequest;
    update({ operation: entry.id, actionError: null, diff: state.selected ? { kind: 'pending' } : idle });
    try {
      const next = await api.setStaged(snapshot.snapshotId, entry.id, staged);
      if (active && startedIn === opening) {
        acceptSnapshot(next, selection === selectionRequest ? preferred : state.selected);
        void loadDiff();
      } else {
        // The operation may have completed after a reopen. Load that opening's own status before displaying a result.
        const currentSelection = selection === selectionRequest ? preferred : state.selected;
        update({ operation: null, selected: currentSelection, diff: idle });
        if (active) await refresh(false, currentSelection);
      }
    } catch (error) {
      update({ operation: null, actionError: `${staged ? '暂存' : '取消暂存'}失败：${errorMessage(error)}` });
      if (active) await refresh(false);
    }
  }

  async function changeGroupStage(group: Group, staged: boolean) {
    if (!active || state.loading || state.operation !== null || repositoryBusy || writeReserved || state.loadError !== null) return;
    writeReserved = true;
    try { await executeGroupStage(group, staged); }
    finally { writeReserved = false; }
  }

  async function executeGroupStage(group: Group, staged: boolean) {
    const startedIn = opening;
    if (backgroundRefresh) {
      await backgroundRefresh;
      if (!active || startedIn !== opening) return;
    }
    const snapshot = state.snapshot;
    if (!active || !snapshot || state.loading || state.operation !== null || repositoryBusy || state.loadError !== null) return;
    if (!snapshot.entries.some(entry => entry.group === group && entry.actionable)) return;
    ++diffRequest;
    update({ operation: `group-${group}`, actionError: null, diff: state.selected ? { kind: 'pending' } : idle });
    try {
      const next = await api.setGroupStaged(snapshot.snapshotId, group, staged);
      if (active && startedIn === opening) {
        acceptSnapshot(next);
        void loadDiff();
      } else {
        update({ operation: null, diff: idle });
        if (active) await refresh(false);
      }
    } catch (error) {
      update({ operation: null, actionError: `${staged ? '暂存' : '取消暂存'}失败：${errorMessage(error)}` });
      if (active) await refresh(false);
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    open() { active = true; ++opening; return refresh(false); },
    close() {
      active = false;
      ++statusRequest;
      ++diffRequest;
      ++selectionRequest;
      backgroundRefresh = undefined;
      update({ snapshot: null, diff: idle, loading: false });
    },
    refresh: () => refresh(),
    setRepositoryBusy(busy: boolean) {
      if (repositoryBusy === busy) return;
      repositoryBusy = busy;
      ++diffRequest;
      if (busy) update({ diff: state.selected ? { kind: 'pending' } : idle });
      else if (active) void refresh(false);
    },
    poll() {
      if (backgroundRefresh) return;
      const pending = refresh(false, state.selected, true).finally(() => { if (backgroundRefresh === pending) backgroundRefresh = undefined; });
      backgroundRefresh = pending;
      return pending;
    },
    async select(entry: Entry) {
      if (!active || !state.snapshot) return;
      const latest = latestEntry(entry);
      if (!latest) return;
      if (state.selected === latest && state.diff.kind !== 'idle') return;
      ++selectionRequest;
      ++diffRequest;
      update({ selected: latest, diff: { kind: 'pending' } });
      if (!backgroundRefresh) return loadDiff(latest);
    },
    retryDiff: () => loadDiff(),
    changeStage,
    changeGroupStage,
  };
}


export const statusLabels: Record<string, [code: string, label: string, tone: string]> = {
  A: ['A', '新增', 'added'], D: ['D', '删除', 'deleted'], M: ['M', '修改', 'modified'], R: ['R', '重命名', 'renamed'],
  C: ['C', '复制', 'renamed'], T: ['T', '类型变更', 'modified'], '?': ['?', '未跟踪', 'added'], U: ['!', '冲突', 'deleted'], '!': ['!', '已忽略', 'neutral'],
};
export function statusLabel(status: string) {
  if (['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(status)) return statusLabels.U;
  return statusLabels[status[0]] ?? [status, status, 'neutral'];
}
