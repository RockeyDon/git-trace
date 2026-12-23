import { useId, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { CSSProperties } from 'react';
import { DiffContent } from '../../shared/diff-content';
import { useElementSize } from '../../shared/element-size';
import { IconButton } from '../../shared/icon-button';
import { Icon, type IconName } from '../../shared/icons';
import { PanelHeader } from '../../shared/panel-header';
import { ResizeHandle } from '../../shared/resize-handle';
import { startFocusedPolling } from './focus-poll';
import { useRepositoryOperations, type Target } from '../repository-operations';
import { setTerminalDrag } from '../../shared/terminal-drag';
import { createFileStatusStore, entryPath, groups, statusLabel } from './file-status-store';
import './file-status.css';

const statusIcons: Record<string, IconName> = { A: 'stage', D: 'unstage', M: 'edit', T: 'edit', R: 'rename', C: 'copy' };

export function FileStatusPanel({ open }: { open: boolean }) {
  const [store] = useState(() => createFileStatusStore());
  const operations = useRepositoryOperations();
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

  if (!open) return null;
  const { snapshot, selected, loading, operation, loadError, actionError, diff } = state;
  const busy = loading || operation !== null;
  const unavailable = busy || operations.busy || loadError !== null;

  return <section ref={panel} className="worktree-panel" aria-labelledby={heading}>
    <PanelHeader id={heading} label="文件状态" icon="file" count={snapshot?.entries.length}
      countLabel={snapshot ? `${snapshot.entries.length} 项变更` : undefined} primary>
      {loading && !snapshot && <span className="worktree-progress" role="status"><span className="spinner" aria-hidden="true" />读取中…</span>}
      {operation !== null && <span className="worktree-progress" role="status" aria-label="正在更新暂存区">更新中…</span>}
    </PanelHeader>
    {(actionError !== null || loadError !== null) && <div className="worktree-errors" role="alert">
      {actionError !== null && <p>{actionError}</p>}
      {loadError !== null && <p>无法读取文件状态：{loadError}</p>}
    </div>}
    {snapshot?.entries.length ? <div className="worktree-body" style={{ '--worktree-list-width': width ? `${listWidth}px` : '38%' } as CSSProperties}>
      <div className="panel-scroll worktree-list" aria-label="变更文件" aria-busy={busy}>
        {groups.map(({ group, label }) => {
          const entries = snapshot.entries.filter((entry) => entry.group === group);
          return <section key={group} className="worktree-group" data-group={group} aria-label={label}>
            <h3 className="worktree-group-heading"><Icon name={group === 'staged' ? 'check' : 'edit'} />
              {label}<span className="panel-count">{entries.length}</span>
              {group === 'unstaged' && <IconButton icon="stash" label="贮藏未暂存改动" disabled={unavailable || !entries.length}
                onClick={() => operations.open('createStash')} />}
            </h3>
            {!entries.length ? <p className="worktree-group-empty">无文件</p> : <ul>{entries.map((entry) => {
              const [code, status, tone] = statusLabel(entry.status);
              const path = entryPath(entry);
              const verb = group === 'staged' ? '取消暂存' : entry.status === 'U' ? '标为已解决' : '暂存';
              const target: Target = { kind: 'file', name: entry.path, snapshotId: snapshot.snapshotId, entryId: entry.id, group };
              return <li className="worktree-row" key={entry.path}>
                <button className="file-row" type="button" title={`${path} · ${status}`} aria-label={`${path} · ${status}`}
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
        <div className="panel-scroll diff-scroll" key={JSON.stringify([selected?.group, selected?.path, selected?.oldPath])}
          tabIndex={0} aria-label="工作区统一差异内容">
          {diff.kind === 'ready' ? <DiffContent diff={diff.data} />
            : diff.kind === 'error' ? <div className="panel-message panel-error">
              <div role="alert"><strong>无法读取文件差异</strong><p>{diff.message}</p></div>
              <button type="button" onClick={() => void store.retryDiff()} disabled={unavailable}>重试</button>
            </div>
            : <div className="panel-message" role={diff.kind === 'pending' ? 'status' : undefined}>
              {busy ? '更新中…' : diff.kind === 'pending' ? <><span className="spinner" aria-hidden="true" />读取中…</>
                : loadError !== null ? '等待刷新' : '请选择文件'}
            </div>}
        </div>
      </section>
    </div> : <div className="panel-message" role="status">
      {loading || loadError !== null ? null : snapshot ? '无变更' : '读取中…'}
    </div>}
  </section>;
}
