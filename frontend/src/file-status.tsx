import { invoke } from '@tauri-apps/api/core';
import { useId, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { CSSProperties } from 'react';
import { DiffContent } from './diff-content';
import { useElementSize } from './element-size';
import { startFocusedPolling } from './focus-poll';
import { ResizeHandle } from './history-controls';
import type { FileDiff, LoadState } from './history';
import './file-status.css';

type Group = 'staged' | 'unstaged';
type Entry = { id: string; path: string; oldPath: string | null; group: Group; status: string; actionable: boolean };
type Snapshot = { snapshotId: string; entries: Entry[] };
type StatusApi = {
  loadStatus(): Promise<Snapshot>;
  loadDiff(snapshotId: string, entryId: string): Promise<FileDiff>;
  setStaged(snapshotId: string, entryId: string, staged: boolean): Promise<Snapshot>;
};
type PanelState = {
  snapshot: Snapshot | null;
  selected: Entry | null;
  loading: boolean;
  operation: string | null;
  loadError: string | null;
  actionError: string | null;
  diff: LoadState<FileDiff>;
};

const statusApi: StatusApi = {
  loadStatus: () => invoke('load_file_status'),
  loadDiff: (snapshotId, entryId) => invoke('load_worktree_diff', { snapshotId, entryId }),
  setStaged: (snapshotId, entryId, staged) => invoke('set_file_staged', { snapshotId, entryId, staged }),
};
const groups = [{ group: 'staged', label: '已暂存' }, { group: 'unstaged', label: '未暂存' }] as const;
const idle = { kind: 'idle' } as const;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
const entryPath = (entry: Entry) => entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path;

function matchSelection(entries: Entry[], selected: Entry | null) {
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
  return entries[0] ?? null;
}

export function createFileStatusStore(api: StatusApi) {
  let state: PanelState = { snapshot: null, selected: null, loading: false, operation: null, loadError: null, actionError: null, diff: idle };
  const listeners = new Set<() => void>();
  let active = false;
  let opening = 0;
  let statusRequest = 0;
  let diffRequest = 0;
  let diffInFlight: number | undefined;

  function update(patch: Partial<PanelState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  async function loadDiff(entry = state.selected, quiet = false) {
    if (!active || !state.snapshot || state.loading || state.operation !== null || state.loadError !== null || !entry || !state.snapshot.entries.includes(entry)) return;
    const request = ++diffRequest;
    diffInFlight = request;
    const { snapshotId } = state.snapshot;
    if (!quiet) update({ selected: entry, diff: { kind: 'pending' } });
    try {
      const data = await api.loadDiff(snapshotId, entry.id);
      if (request === diffRequest) update({ diff: { kind: 'ready', data } });
    } catch (error) {
      if (request === diffRequest) update({ diff: { kind: 'error', message: errorMessage(error) } });
    } finally {
      if (diffInFlight === request) diffInFlight = undefined;
    }
  }

  function acceptSnapshot(snapshot: Snapshot, preferred = state.selected, preserveDiff = false) {
    const selected = matchSelection(snapshot.entries, preferred);
    const same = selected && preferred && selected.path === preferred.path && selected.group === preferred.group && selected.oldPath === preferred.oldPath;
    update({ snapshot, selected, loading: false, operation: null, diff: preserveDiff && same ? state.diff : idle });
    return Boolean(preserveDiff && same && state.diff.kind === 'ready');
  }

  async function refresh(clearActionError = true, preferred = state.selected, quiet = false) {
    if (!active || state.operation !== null) return;
    if (quiet && (state.loading || diffInFlight === diffRequest)) return;
    const request = ++statusRequest;
    ++diffRequest;
    update({ loading: true, loadError: null, diff: quiet ? state.diff : idle, actionError: clearActionError ? null : state.actionError });
    try {
      const snapshot = await api.loadStatus();
      if (request !== statusRequest) return;
      const preserveDiff = acceptSnapshot(snapshot, preferred, quiet);
      void loadDiff(undefined, preserveDiff);
    } catch (error) {
      if (request === statusRequest) update({ loading: false, loadError: errorMessage(error) });
    }
  }

  async function changeStage(entry: Entry) {
    const { snapshot, selected } = state;
    if (!active || !snapshot || state.loading || state.operation !== null || state.loadError !== null || !entry.actionable || !snapshot.entries.includes(entry)) return;
    const startedIn = opening;
    const staged = entry.group === 'unstaged';
    const target: Group = staged ? 'staged' : 'unstaged';
    const preferred = selected?.id === entry.id ? { ...entry, group: target } : selected;
    ++diffRequest;
    update({ operation: entry.id, actionError: null });
    try {
      const next = await api.setStaged(snapshot.snapshotId, entry.id, staged);
      if (active && startedIn === opening) {
        acceptSnapshot(next, preferred);
        void loadDiff();
      } else {
        // The operation may have completed after a reopen. Load that opening's own status before displaying a result.
        update({ operation: null, selected: preferred, diff: idle });
        if (active) await refresh(false, preferred);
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
    close() { active = false; ++statusRequest; ++diffRequest; },
    refresh: () => refresh(),
    poll: () => refresh(false, state.selected, true),
    select(entry: Entry) { if (state.selected?.id !== entry.id || state.diff.kind === 'idle') return loadDiff(entry); },
    retryDiff: () => loadDiff(),
    changeStage,
  };
}

const statusLabels: Record<string, [code: string, label: string, tone: string]> = {
  A: ['A', '新增', 'added'], D: ['D', '删除', 'deleted'], M: ['M', '修改', 'modified'], R: ['R', '重命名', 'renamed'],
  C: ['C', '复制', 'renamed'], T: ['T', '类型变更', 'modified'], '?': ['?', '未跟踪', 'added'], U: ['!', '冲突', 'deleted'],
  '!': ['!', '已忽略', 'neutral'],
};

function statusLabel(status: string) {
  if (['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(status)) return statusLabels.U;
  return statusLabels[status[0]] ?? [status, status, 'neutral'];
}

export function FileStatusPanel({ open }: { open: boolean }) {
  const [store] = useState(() => createFileStatusStore(statusApi));
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const heading = useId();
  const diffHeading = useId();
  const [panel, size] = useElementSize<HTMLElement>(open);
  const [listRatio, setListRatio] = useState(.38);
  const width = Math.max(0, size.width - 6);
  const minimum = Math.min(135, Math.floor(width / 2));
  const maximum = Math.max(minimum, width - Math.min(145, Math.floor(width / 2)));
  const listWidth = Math.max(minimum, Math.min(maximum, Math.round(width * listRatio)));
  useLayoutEffect(() => {
    if (!open) return;
    void store.open();
    const stop = startFocusedPolling(window, () => void store.poll());
    return () => { stop(); store.close(); };
  }, [open, store]);

  if (!open) return null;
  const { snapshot, selected, loading, operation, loadError, actionError, diff } = state;
  const busy = loading || operation !== null;
  const unavailable = busy || loadError !== null;

  return <section ref={panel} className="worktree-panel" aria-labelledby={heading}>
    <header className="panel-heading worktree-heading">
      <h2 id={heading}>文件状态</h2>
      {snapshot && <span className="panel-count">{snapshot.entries.length}</span>}
      {loading && !snapshot && <span className="worktree-progress" role="status"><span className="spinner" aria-hidden="true" />正在读取…</span>}
      {operation !== null && <span className="worktree-progress" role="status">正在更新暂存区…</span>}
    </header>
    {(actionError !== null || loadError !== null) && <div className="worktree-errors" role="alert">
      {actionError !== null && <p>{actionError}</p>}
      {loadError !== null && <p>无法读取文件状态：{loadError}</p>}
    </div>}
    {snapshot?.entries.length ? <div className="worktree-body" style={{ '--worktree-list-width': width ? `${listWidth}px` : '38%' } as CSSProperties}>
      <div className="panel-scroll worktree-list" aria-label="变更文件" aria-busy={busy}>
        {groups.map(({ group, label }) => {
          const entries = snapshot.entries.filter((entry) => entry.group === group);
          return <section key={group} aria-label={label}>
            <h3 className="worktree-group-heading">{label}<span className="panel-count">{entries.length}</span></h3>
            {!entries.length ? <p className="worktree-group-empty">无文件</p> : <ul>{entries.map((entry) => {
              const [code, status, tone] = statusLabel(entry.status);
              const path = entryPath(entry);
              const verb = group === 'staged' ? '取消暂存' : '暂存';
              return <li className="worktree-row" key={entry.path}>
                <button className="file-row" type="button" title={`${path} · ${status}`} aria-label={`${path} · ${status}`}
                  aria-pressed={entry.id === selected?.id} aria-disabled={unavailable} onClick={() => void store.select(entry)}>
                  <span className={`file-status status-${tone}`} aria-hidden="true">{code}</span>
                  <span className="file-name truncate">{path}</span>
                </button>
                {entry.actionable ? <button className="worktree-button" type="button" aria-label={`${verb}：${path}`} aria-disabled={unavailable}
                  onClick={() => void store.changeStage(entry)}>{verb}</button>
                  : <span className="worktree-unavailable" title="GitTrace 不支持对该变更执行暂存操作">不可操作</span>}
              </li>;
            })}</ul>}
          </section>;
        })}
      </div>
      <ResizeHandle axis="x" className="panel-handle" label="调整文件列表与差异宽度" min={minimum} max={maximum} value={listWidth}
        onChange={(value) => { if (width) setListRatio(value / width); }} />
      <section className="diff-panel worktree-diff" aria-labelledby={diffHeading}>
        <div className="panel-heading">
          <h2 id={diffHeading}>{selected?.group === 'staged' ? '已暂存差异' : selected ? '未暂存差异' : '文件差异'}</h2>
          {selected && <span className="diff-path mono truncate" title={entryPath(selected)}>{entryPath(selected)}</span>}
        </div>
        <div className="panel-scroll diff-scroll" key={JSON.stringify([selected?.group, selected?.path, selected?.oldPath])}
          tabIndex={0} aria-label="工作区统一差异内容">
          {diff.kind === 'ready' ? <DiffContent diff={diff.data} />
            : diff.kind === 'error' ? <div className="panel-message panel-error">
              <div role="alert"><strong>无法读取文件差异</strong><p>{diff.message}</p></div>
              <button type="button" onClick={() => void store.retryDiff()} disabled={unavailable}>重试</button>
            </div>
            : <div className="panel-message" role={diff.kind === 'pending' ? 'status' : undefined}>
              {busy ? '文件状态更新后可查看差异' : diff.kind === 'pending' ? <><span className="spinner" aria-hidden="true" />正在读取文件差异…</>
                : loadError !== null ? '等待自动刷新后可查看文件差异' : '选择一个变更文件以查看差异'}
            </div>}
        </div>
      </section>
    </div> : <div className="panel-message" role="status">
      {loading || loadError !== null ? null : snapshot ? '工作区干净，没有变更' : '正在读取文件状态…'}
    </div>}
  </section>;
}
