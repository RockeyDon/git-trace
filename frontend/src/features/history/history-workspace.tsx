import { useCallback, useId, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { IconButton } from '../../shared/icon-button';
import { PanelHeader } from '../../shared/panel-header';
import { ResizeHandle } from '../../shared/resize-handle';
import { useRepositoryOperations } from '../repository-operations';
import { CommitInspection } from './commit-inspection';
import { CommitTable } from './commit-table';
import { PanelError, PanelMessage } from './history-message';
import { HistoryFilterControl } from './history-filter';
import { defaultHistoryFilter, type HistoryFilter, type HistoryStore } from './history';
import { useHistorySnapshot } from './use-history-workspace';
import { useSplit } from './use-split';
import { useShortcut } from '../../shared/shortcuts';
import { HistorySearch, type HistorySearchMarks } from './history-search';
import './history.css';
import { useProjectScope, useProjectActive } from '../../shared/project-scope';

export function HistoryWorkspace({ open, store }: { open: boolean; store: HistoryStore }) {
  const scope = useProjectScope();
  const active = useProjectActive();
  const headingId = useId();
  const state = useHistorySnapshot(store);
  const ops = useRepositoryOperations();
  const split = useSplit('y', .49, 145, 175);
  const { filter, history, rowCount } = state;
  const repo = history.kind === 'ready' ? history.data : null;
  const countLabel = repo ? `${repo.nextCursor ? '已加载 ' : '共 '}${rowCount.toLocaleString('zh-CN')} 条提交` : undefined;
  const [notice, setNotice] = useState<{ oid: string; error?: string } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchMarks, setSearchMarks] = useState<HistorySearchMarks | null>(null);
  useShortcut('content.find', () => setSearchOpen(true), { scope: 'history', target: () => split.ref.current, priority: 10, enabled: open });
  const focusGrid = () => active && split.ref.current?.querySelector<HTMLElement>('.history-scroll')?.focus({ preventScroll: true });
  const updateSearchMarks = useCallback((marks: HistorySearchMarks | null) => setSearchMarks(marks), []);
  const request = useRef(0);
  const canReveal = filter.scope !== 'all' || !filter.showRemotes;
  const networkDisabled = ops.busy || !repo || !ops.context?.remotes.length;

  useLayoutEffect(() => { store.setOpen(open); }, [open, store]);

  async function locate(oid: string, reveal = false) {
    const attempt = ++request.current;
    setNotice(null);
    if (reveal) await store.loadHistory(defaultHistoryFilter);
    if (attempt !== request.current) return;
    try {
      const found = await store.locateCommit(oid);
      if (!found && attempt === request.current) setNotice({ oid });
    } catch (error) {
      if (attempt === request.current && !(error instanceof DOMException && error.name === 'AbortError')) {
        setNotice({ oid, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  useEffect(() => {
    const handleLocate = (event: Event) => {
      if ((event as CustomEvent<{ runtimeId?: string }>).detail?.runtimeId !== scope?.runtimeId) return;
      const oid: unknown = (event as CustomEvent<{ oid?: string }>).detail?.oid;
      if (typeof oid === 'string') void locate(oid);
    };
    window.addEventListener('gittrace:locate-history', handleLocate);
    return () => {
      request.current++;
      window.removeEventListener('gittrace:locate-history', handleLocate);
    };
  }, [store, scope?.runtimeId]);

  function changeFilter(next: HistoryFilter) {
    if (next.scope === filter.scope && next.showRemotes === filter.showRemotes) return;
    setSearchOpen(false);
    setSearchMarks(null);
    request.current++;
    setNotice(null);
    void store.loadHistory(next, true);
  }

  return <main ref={split.ref} className="workspace-main" style={{ '--history-height': split.dimension } as CSSProperties} onKeyDown={event => {
    if (event.key === 'Escape' && event.target instanceof HTMLElement && event.target.getAttribute('role') === 'separator') {
      event.preventDefault(); focusGrid();
    }
  }}>
    <section className="history-panel" aria-labelledby={headingId}>
      <PanelHeader id={headingId} label="提交历史" icon="history" level={2} count={repo ? rowCount : undefined} countLabel={countLabel} primary>
        <div className="history-toolbar" role="group" aria-label="历史操作与筛选">
          <div className="history-network-actions" role="group" aria-label="当前分支远程操作">
            <IconButton icon="arrowUp" label="推送当前分支" shortcut="repository.push" disabled={networkDisabled} onClick={() => ops.open('push')} />
            <IconButton icon="arrowUp" className="history-pull" label="拉取当前分支" shortcut="repository.pull" disabled={networkDisabled} onClick={() => ops.open('pull')} />
            <IconButton icon="refresh" label="获取远程更新" shortcut="repository.fetch" disabled={networkDisabled} onClick={() => ops.open('fetch')} />
          </div>
          <IconButton icon="search" label="查找提交" shortcut="content.find" disabled={!repo}
            aria-expanded={searchOpen && Boolean(repo)} onClick={event => {
              if (searchOpen) event.currentTarget.focus({ preventScroll: true });
              setSearchOpen(value => !value);
            }} />
          <HistoryFilterControl filter={filter} onChange={changeFilter} />
        </div>
      </PanelHeader>
      {searchOpen && repo && <HistorySearch snapshot={repo.cursor} store={store} onMarksChange={updateSearchMarks}
        onClose={() => { setSearchOpen(false); setSearchMarks(null); focusGrid(); }} />}
      {notice && <div className="history-locate-notice" role="status" title={notice.error ?? notice.oid}>
        <span className="truncate">{notice.error ? `无法定位提交：${notice.error}` : canReveal ? '当前筛选下找不到该提交。' : '在此历史中找不到该提交。'}</span>
        {!notice.error && canReveal && <button type="button" onClick={() => void locate(notice.oid, true)}>显示全部（含远程）并定位</button>}
        {notice.error && <button type="button" onClick={() => void locate(notice.oid)}>重试</button>}
        <button type="button" aria-label="关闭定位提示" onClick={() => setNotice(null)}>×</button>
      </div>}
      {history.kind === 'error' ? <PanelError title="无法读取提交历史" message={history.message} retry={() => void store.loadHistory()} />
        : !repo ? <PanelMessage loading>读取中…</PanelMessage>
        : rowCount === 0 ? <PanelMessage>暂无提交</PanelMessage>
        : <CommitTable repo={repo} store={store} state={state} open={open} searchMarks={searchOpen ? searchMarks : null} />}
    </section>
    <ResizeHandle {...split.handle} tabIndex={-1} className="panel-handle" label="调整历史与下方面板高度" />
    <CommitInspection state={state} store={store} open={open} />
  </main>;
}
