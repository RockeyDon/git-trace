import { useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { CSSProperties, KeyboardEvent } from 'react';
import { VirtualDiff } from '../../shared/virtual-diff';
import { useElementSize } from '../../shared/element-size';
import { IconButton } from '../../shared/icon-button';
import { Icon, type IconName } from '../../shared/icons';
import { PanelHeader } from '../../shared/panel-header';
import { ResizeHandle } from '../../shared/resize-handle';
import { startFocusedPolling } from './focus-poll';
import { useRepositoryOperations, type Target } from '../repository-operations';
import { setTerminalDrag } from '../../shared/terminal-drag';
import { createFileStatusStore, entryPath, statusLabel } from './file-status-store';
import { STATUS_HEADING_HEIGHT, STATUS_ROW_HEIGHT, statusGroupLayout, statusRowWindow } from './file-status-window';
import { nextStatusFocus, type StatusFocus } from './file-status-focus';
import type { Entry } from './file-status-store';
import { useIdentity } from '../../identity/provider';
import { IdentityControl } from '../../identity/identity-control';
import './file-status.css';

const statusIcons: Record<string, IconName> = { A: 'stage', D: 'unstage', M: 'edit', T: 'edit', R: 'rename', C: 'copy' };

export function FileStatusPanel({ open }: { open: boolean }) {
  const [store] = useState(() => createFileStatusStore());
  const operations = useRepositoryOperations();
  const identity = useIdentity();
  const [message, setMessage] = useState('');
  const [composerHeight, setComposerHeight] = useState(210);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [commitNotice, setCommitNotice] = useState<string | null>(null);
  const [commitProgress, setCommitProgress] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const draftIdentityRevision = useRef<string | null>(null);
  const [repositoryPath, setRepositoryPath] = useState<string>();
  useLayoutEffect(() => {
    let active = true;
    void invoke<{ path: string }>('load_repository_info').then(info => { if (active) setRepositoryPath(info.path); });
    return () => { active = false; };
  }, []);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const heading = useId();
  const diffHeading = useId();
  const [panel, size] = useElementSize<HTMLElement>(open);
  const [list, listSize] = useElementSize<HTMLDivElement>(open && Boolean(state.snapshot?.entries.length));
  const [scrollTop, setScrollTop] = useState(0);
  const revealedSelection = useRef<string | null>(null);
  const statusGroups = useMemo(() => statusGroupLayout(state.snapshot?.entries ?? [], listSize.height), [state.snapshot?.entries, listSize.height]);
  const orderedEntries = useMemo(() => statusGroups.flatMap(group => group.entries), [statusGroups]);
  const [focusedEntry, setFocusedEntry] = useState<Entry | null>(null);
  const pendingFocus = useRef<StatusFocus | null>(null);
  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    const button = list.current?.querySelector<HTMLButtonElement>(`button[data-status-index="${target.index}"][data-status-part="${target.part}"]`);
    if (button) {
      button.focus({ preventScroll: true });
      pendingFocus.current = null;
    }
  }, [focusedEntry, scrollTop, orderedEntries, list]);
  useLayoutEffect(() => {
    const element = list.current;
    const selected = state.selected;
    if (!open) revealedSelection.current = null;
    if (!element || !selected || element.clientHeight === 0) return;
    const selectionKey = JSON.stringify([selected.group, selected.path]);
    if (revealedSelection.current === selectionKey) return;
    const group = statusGroups.find(group => group.group === selected.group);
    const index = group?.entries.findIndex(entry => entry.path === selected.path) ?? -1;
    if (!group || index < 0) return;
    revealedSelection.current = selectionKey;
    const top = group.rowOffset + index * STATUS_ROW_HEIGHT;
    if (top < element.scrollTop + STATUS_HEADING_HEIGHT) element.scrollTop = Math.max(0, top - STATUS_HEADING_HEIGHT);
    else if (top + STATUS_ROW_HEIGHT > element.scrollTop + element.clientHeight) element.scrollTop = top + STATUS_ROW_HEIGHT - element.clientHeight;
    setScrollTop(element.scrollTop);
  }, [list, open, state.selected?.group, state.selected?.path, statusGroups, listSize.height]);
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
  useLayoutEffect(() => {
    const refresh = () => { if (open) void store.poll(); };
    window.addEventListener('gittrace:repository-changed', refresh);
    return () => window.removeEventListener('gittrace:repository-changed', refresh);
  }, [open, store]);
  useLayoutEffect(() => {
    if (message.trim() && draftIdentityRevision.current === null && identity.state?.revision && !identity.loading) {
      draftIdentityRevision.current = identity.state.revision;
    }
  }, [identity.loading, identity.state?.revision, message]);

  if (!open) return null;
  const { snapshot, selected, loading, operation, loadError, actionError, diff } = state;
  const busy = loading || operation !== null;
  const unavailable = busy || operations.busy || loadError !== null;
  const staged = snapshot?.entries.filter(entry => entry.group === 'staged').length ?? 0;
  const unstaged = snapshot?.entries.filter(entry => entry.group === 'unstaged').length ?? 0;
  const stagedActionable = snapshot?.entries.some(entry => entry.group === 'staged' && entry.actionable) ?? false;
  const unstagedActionable = snapshot?.entries.some(entry => entry.group === 'unstaged' && entry.actionable) ?? false;
  const identityRevision = identity.state?.status === 'confirmed' ? identity.state.revision : null;
  const identityReady = !identity.loading && !identity.busy && !identity.error && identityRevision
    && operations.context?.identity?.revision === identityRevision && !operations.context.identityIssue;
  const canCommit = Boolean(message.trim() && staged && snapshot?.snapshotId && identityReady)
    && !unavailable && !operations.busy && Boolean(operations.context) && !operations.context?.state
    && !operations.context?.conflicts && !uncertain;
  const identityChanged = Boolean(draftIdentityRevision.current && identity.state?.revision
    && draftIdentityRevision.current !== identity.state.revision && message.trim());

  async function submitCommit() {
    if (!canCommit || !snapshot || !identityRevision) return;
    const submitted = message;
    setCommitError(null);
    setCommitNotice(null);
    setCommitProgress('正在创建提交…');
    try {
      const result = await operations.commit(submitted, identityRevision, snapshot.snapshotId);
      if (!result) return;
      if (result.commitOid) {
        setMessage(current => {
          if (current !== submitted) return current;
          draftIdentityRevision.current = null;
          return '';
        });
        setUncertain(false);
        setCommitError(result.message && !result.success ? result.message : null);
        setCommitNotice(result.message || `已创建提交 ${result.commitOid.slice(0, 8)}`);
        setCommitProgress(null);
        void store.refresh();
        return;
      }
      if (result.commitOutcomeUncertain) setUncertain(true);
      setCommitError(result.message);
    } catch (failure) {
      setCommitError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setCommitProgress(null);
    }
  }

  function focusRow(target: StatusFocus) {
    const entry = orderedEntries[target.index];
    const group = statusGroups.find(group => group.group === entry.group)!;
    const index = group.entries.indexOf(entry);
    const element = list.current;
    if (!element) return;
    const top = group.rowOffset + index * STATUS_ROW_HEIGHT;
    if (top < element.scrollTop + STATUS_HEADING_HEIGHT) element.scrollTop = Math.max(0, top - STATUS_HEADING_HEIGHT);
    else if (top + STATUS_ROW_HEIGHT > element.scrollTop + element.clientHeight) element.scrollTop = top + STATUS_ROW_HEIGHT - element.clientHeight;
    pendingFocus.current = target;
    setFocusedEntry(entry);
    setScrollTop(element.scrollTop);
    const button = element.querySelector<HTMLButtonElement>(`button[data-status-index="${target.index}"][data-status-part="${target.part}"]`);
    if (button) {
      button.focus({ preventScroll: true });
      pendingFocus.current = null;
    }
  }

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || !(event.target instanceof HTMLButtonElement)) return;
    const button = event.target;
    if (button.dataset.statusStash) {
      const stagedCount = statusGroups[0].entries.length;
      const index = event.shiftKey ? stagedCount - 1 : stagedCount;
      if (!orderedEntries[index]) return;
      event.preventDefault();
      focusRow({ index, part: event.shiftKey && orderedEntries[index].actionable && !unavailable ? 'stage' : 'file' });
      return;
    }
    const part = button.dataset.statusPart;
    if (part !== 'file' && part !== 'stage') return;
    const current: StatusFocus = { index: Number(button.dataset.statusIndex), part };
    const next = nextStatusFocus(orderedEntries, current, event.shiftKey, unavailable);
    if (!next) return;
    event.preventDefault();
    if (!unavailable && orderedEntries[current.index].group !== orderedEntries[next.index].group) {
      list.current?.querySelector<HTMLButtonElement>('[data-status-stash]')?.focus({ preventScroll: true });
    } else focusRow(next);
  }

  return <section ref={panel} className="worktree-panel" aria-labelledby={heading}>
    <PanelHeader id={heading} label="文件状态" icon="file" count={snapshot?.entries.length}
      countLabel={snapshot ? `共 ${snapshot.entries.length} 项变更，已暂存 ${staged} 项，未暂存 ${unstaged} 项` : undefined} primary>
      {loading && !snapshot && <span className="worktree-progress" role="status"><span className="spinner" aria-hidden="true" />读取中…</span>}
      {operation !== null && <span className="worktree-progress" role="status" aria-label="正在更新暂存区">更新中…</span>}
    </PanelHeader>
    {(actionError !== null || loadError !== null) && <div className="worktree-errors" role="alert">
      {actionError !== null && <p>{actionError}</p>}
      {loadError !== null && <p>无法读取文件状态：{loadError}</p>}
    </div>}
    <div className="worktree-upper">{snapshot?.entries.length ? <div className="worktree-body"
      style={{ '--worktree-list-width': width ? `${listWidth}px` : '38%' } as CSSProperties}>
      <div ref={list} className="panel-scroll worktree-list" aria-label="变更文件" aria-busy={busy}
        onKeyDown={moveFocus}
        onFocusCapture={event => {
          const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button[data-status-index]') : null;
          setFocusedEntry(button ? orderedEntries[Number(button.dataset.statusIndex)] ?? null : null);
        }}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusedEntry(null); }}
        onScroll={event => setScrollTop(event.currentTarget.scrollTop)}>
        {statusGroups.map(({ group, label, entries, rowOffset, height }) => {
          const { start, end } = statusRowWindow(entries.length, rowOffset, scrollTop, listSize.height);
          const indices = Array.from({ length: end - start }, (_, index) => start + index);
          const pinned = focusedEntry?.group === group ? entries.findIndex(entry => entry.path === focusedEntry.path) : -1;
          if (pinned >= 0 && (pinned < start || pinned >= end)) indices.push(pinned);
          indices.sort((a, b) => a - b);
          const groupStart = group === 'staged' ? 0 : statusGroups[0].entries.length;
          return <section key={group} className="worktree-group" data-group={group} aria-label={label} style={{ minHeight: height }}>
            <h3 className="worktree-group-heading"><Icon name={group === 'staged' ? 'check' : 'edit'} />
              {label}<span className="panel-count">{entries.length}</span>
              {group === 'unstaged' && <>
                <IconButton icon="stage" label={`全部暂存 ${entries.length} 项未暂存改动`} tooltip="全部暂存"
                  disabled={unavailable || !unstagedActionable} onClick={() => void store.changeGroupStage('unstaged', true)} />
                <IconButton icon="stash" label="贮藏未暂存改动" disabled={unavailable || !entries.length}
                  data-status-stash="true" onClick={() => operations.open('createStash')} />
              </>}
              {group === 'staged' && <IconButton icon="unstage" label={`全部取消暂存 ${entries.length} 项改动`} tooltip="全部取消暂存"
                disabled={unavailable || !stagedActionable} onClick={() => void store.changeGroupStage('staged', false)} />}
            </h3>
            {!entries.length ? <p className="worktree-group-empty">无文件</p> : <ul style={{ height: entries.length * STATUS_ROW_HEIGHT + 8 }}>
              {indices.map(index => {
               const entry = entries[index];
              const [code, status, tone] = statusLabel(entry.status);
              const path = entryPath(entry);
              const verb = group === 'staged' ? '取消暂存' : entry.status === 'U' ? '标为已解决' : '暂存';
              const target: Target = { kind: 'file', name: entry.path, snapshotId: snapshot.snapshotId, entryId: entry.id, group };
               return <li className="worktree-row" key={entry.path} aria-posinset={index + 1} aria-setsize={entries.length}
                 style={{ top: index * STATUS_ROW_HEIGHT + 4 }}>
                 <button className="file-row" type="button" title={`${path} · ${status}`} aria-label={`${path} · ${status}`}
                   data-status-index={groupStart + index} data-status-part="file"
                  aria-pressed={entry.id === selected?.id} aria-disabled={unavailable} onClick={() => void store.select(entry)}
                  onContextMenu={event => operations.showMenu(event, target)} draggable
                  onDragStart={event => {
                    const root = repositoryPath;
                    if (root) setTerminalDrag(event.dataTransfer, { kind: 'text', text: `${root}/${entry.path}` });
                    else event.preventDefault();
                  }}>
                  <span className={`file-status status-${tone}`} title={status} aria-hidden="true">
                    {statusIcons[code] ? <Icon name={statusIcons[code]} /> : code}
                  </span>
                  <span className="file-name truncate">{path}</span>
                </button>
                 {entry.actionable ? <IconButton className="worktree-button" icon={group === 'staged' ? 'unstage' : 'stage'} label={`${verb}：${path}`} tooltip={verb}
                   data-status-index={groupStart + index} data-status-part="stage" tabIndex={unavailable ? -1 : 0}
                  aria-disabled={unavailable} onClick={() => void store.changeStage(entry)} />
                  : <span className="worktree-unavailable" title="GitTrace 不支持对该变更执行暂存操作">不可操作</span>}
              </li>;
            })}</ul>}
          </section>;
        })}
      </div>
      <ResizeHandle axis="x" className="panel-handle" label="调整文件列表与差异宽度" min={minimum} max={maximum} value={listWidth}
        onChange={(value) => { if (width) setListRatio(value / width); }} />
      <section className="diff-panel worktree-diff" aria-labelledby={diffHeading}>
        <PanelHeader id={diffHeading} label="差异" icon="diff" level={3}
          title={selected ? `${selected.group === 'staged' ? '已暂存' : '未暂存'}：${entryPath(selected)}` : '选择一个变更文件'}
          ariaLabel={selected ? `${selected.group === 'staged' ? '已暂存' : '未暂存'}差异：${entryPath(selected)}` : '文件差异'}>
          {selected && <span className="diff-path mono truncate" title={entryPath(selected)}>{entryPath(selected)}</span>}
        </PanelHeader>
        {diff.kind === 'ready' ? <VirtualDiff key={JSON.stringify([selected?.group, selected?.path, selected?.oldPath])}
          diff={diff.data} label="工作区统一差异内容" /> : <div className="panel-scroll diff-scroll"
           tabIndex={0} aria-label="工作区统一差异内容">
          {diff.kind === 'error' ? <div className="panel-message panel-error">
              <div role="alert"><strong>无法读取文件差异</strong><p>{diff.message}</p></div>
              <button type="button" onClick={() => void store.retryDiff()} disabled={unavailable}>重试</button>
            </div>
            : <div className="panel-message" role={diff.kind === 'pending' ? 'status' : undefined}>
              {busy ? '更新中…' : diff.kind === 'pending' ? <><span className="spinner" aria-hidden="true" />读取中…</>
                : loadError !== null ? '等待刷新' : '请选择文件'}
            </div>}
        </div>}
      </section>
    </div> : <div className="panel-message" role="status">
      {loading || loadError !== null ? null : snapshot ? '无变更' : '读取中…'}
    </div>}</div>
    <ResizeHandle axis="y" className="commit-composer-handle" label="调整文件状态与提交编辑器高度"
      min={Math.min(220, Math.max(120, size.height * .42))}
      max={Math.max(Math.min(220, Math.max(120, size.height * .42)), size.height - 200)} value={Math.max(120, size.height - composerHeight)}
      onChange={value => setComposerHeight(Math.max(200, size.height - value))} />
    <section className="commit-composer" aria-label="创建提交" style={{ '--commit-composer-height': `${composerHeight}px` } as CSSProperties}>
      <div className="commit-identity-column">
        <IdentityControl composer />
        {identityChanged && <p className="commit-identity-changed" role="status">提交身份已变化，请核对当前身份后提交。</p>}
        {identity.state?.status === 'confirmed' && !identityReady && !identity.loading && !identity.busy && !identity.error
          && <p className="commit-identity-changed" role="status">正在同步仓库身份状态…</p>}
        <div className="commit-repository-meta">
          <span className="commit-branch">{operations.context?.currentBranch
            ? operations.context.currentBranch.replace(/^refs\/heads\//, '')
            : operations.context ? operations.context.head ? '游离 HEAD' : '尚无提交' : '未读取分支'}</span>
          <span>{staged} 项已暂存</span>
        </div>
      </div>
      <div className="commit-message-column">
        <label htmlFor={`${heading}-message`}>提交说明</label>
        <div className="commit-message-editor">
          <textarea id={`${heading}-message`} aria-label="提交说明" value={message} spellCheck={false}
            disabled={operations.busy} onChange={event => {
              if (!message && event.target.value) draftIdentityRevision.current = identity.state?.revision ?? '';
              if (!event.target.value) draftIdentityRevision.current = null;
              setMessage(event.target.value);
              setCommitError(null);
              setCommitNotice(null);
            }}
            onKeyDown={event => { if (event.key === 'Enter' && event.metaKey && !event.nativeEvent.isComposing) {
              event.preventDefault(); void submitCommit();
             } }} placeholder="输入提交说明…" />
          <button type="button" className="commit-submit" disabled={!canCommit} onClick={() => void submitCommit()}>提交</button>
        </div>
        <div className="commit-execution">
          {operations.committing && <span role="status">{operations.progress.at(-1) ?? commitProgress}</span>}
          {operations.committing && operations.progress.length > 0 && <button type="button" className="commit-cancel"
            onClick={() => void operations.cancelExecution()}>取消提交</button>}
          {operations.cancellation?.phase === 'warning' && <span role="alert">{operations.cancellation.message}</span>}
        </div>
        {commitNotice && <div className="commit-notice" role="status">{commitNotice}</div>}
        {(commitError || uncertain) && <div className="commit-feedback" role="alert">
          <span>{uncertain ? `${commitError ?? '提交结果未确认。'} 请检查最新提交后再决定是否重试。` : commitError}</span>
          {uncertain && <button type="button" disabled={operations.busy} onClick={() => {
            setUncertain(false); setCommitError(null); void store.poll(); void operations.reloadContext();
          }}>已检查历史，允许再次提交</button>}
        </div>}
      </div>
    </section>
  </section>;
}
