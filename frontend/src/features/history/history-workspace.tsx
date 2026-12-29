import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { IconButton } from '../../shared/icon-button';
import { PanelHeader } from '../../shared/panel-header';
import { ResizeHandle } from '../../shared/resize-handle';
import { useRepositoryOperations } from '../repository-operations';
import { CheckField } from '../repository-operations/form-controls';
import { CommitInspection } from './commit-inspection';
import { CommitTable } from './commit-table';
import { PanelError, PanelMessage } from './history-message';
import { defaultHistoryFilter, type HistoryFilter, type HistoryStore } from './history';
import { useHistorySnapshot } from './use-history-workspace';
import { useSplit } from './use-split';
import { useShortcut } from '../../shared/shortcuts';
import { HistorySearch } from './history-search';
import { RefBadge } from './ref-overflow';
import './history.css';

export function HistoryWorkspace({ open, store }: { open: boolean; store: HistoryStore }) {
  const state = useHistorySnapshot(store);
  const ops = useRepositoryOperations();
  const split = useSplit('y', .49, 145, 175);
  const { filter, history, rowCount } = state;
  const repo = history.kind === 'ready' ? history.data : null;
  const countLabel = repo ? `${repo.nextCursor ? '已加载 ' : '共 '}${rowCount.toLocaleString('zh-CN')} 条提交` : undefined;
  const [notice, setNotice] = useState<{ oid: string; error?: string } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [layoutLabels, setLayoutLabels] = useState<string[]>([]);
  useShortcut('content.find', () => setSearchOpen(true), { scope: 'history', target: () => split.ref.current, priority: 10, enabled: open });
  const focusGrid = () => split.ref.current?.querySelector<HTMLElement>('.history-scroll')?.focus({ preventScroll: true });
  const selectedRefs = repo?.refs.filter(ref => ref.oid === state.oid) ?? [];
  const request = useRef(0);
  const canReveal = filter.scope !== 'all' || !filter.showRemotes;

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
      const oid: unknown = (event as CustomEvent<{ oid?: string }>).detail?.oid;
      if (typeof oid === 'string') void locate(oid);
    };
    window.addEventListener('gittrace:locate-history', handleLocate);
    return () => {
      request.current++;
      window.removeEventListener('gittrace:locate-history', handleLocate);
    };
  }, [store]);

  function changeFilter(next: HistoryFilter) {
    if (next.scope === filter.scope && next.showRemotes === filter.showRemotes) return;
    request.current++;
    setNotice(null);
    void store.loadHistory(next, true);
  }

  return <main ref={split.ref} className="workspace-main" style={{ '--history-height': split.dimension } as CSSProperties} onKeyDown={event => {
    if (event.key === 'Escape' && event.target instanceof HTMLElement && event.target.getAttribute('role') === 'separator') {
      event.preventDefault(); focusGrid();
    }
  }}>
    <section className="history-panel" aria-labelledby="history-heading">
      <PanelHeader id="history-heading" label="提交历史" icon="history" level={2} count={repo ? rowCount : undefined} countLabel={countLabel} primary>
        <div className="history-toolbar" role="group" aria-label="历史操作与筛选">
          <IconButton icon="refresh" label="获取远程更新" shortcut="repository.fetch" disabled={ops.busy || !repo} onClick={() => ops.open('fetch')} />
          <IconButton icon="search" label="查找提交" shortcut="content.find" disabled={!repo} onClick={() => setSearchOpen(true)} />
          <div className="history-scope" role="group" aria-label="历史范围">
            <button type="button" aria-pressed={filter.scope === 'all'} onClick={() => changeFilter({ ...filter, scope: 'all' })}>全部分支</button>
            <button type="button" aria-pressed={filter.scope === 'current'} onClick={() => changeFilter({ ...filter, scope: 'current' })}>当前分支</button>
          </div>
          <CheckField label="显示远程分支" value={filter.showRemotes} onChange={showRemotes => changeFilter({ ...filter, showRemotes })} />
          <button type="button" aria-expanded={moreOpen} onClick={() => {
            setMoreOpen(value => !value);
            setLayoutLabels(Array.from(split.ref.current?.querySelectorAll('[role="separator"]') ?? []).map(item => item.getAttribute('aria-label')!));
          }}>更多历史操作</button>
        </div>
      </PanelHeader>
      {moreOpen && <section className="history-more-actions" aria-label="历史引用与布局" onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); setMoreOpen(false); focusGrid(); }
      }}>
        <div aria-label="选中提交引用">{selectedRefs.length ? selectedRefs.map(ref => <RefBadge key={ref.name} refItem={ref} tabIndex={0} />)
          : <span>选中提交没有引用</span>}</div>
        <div aria-label="调整历史布局">{layoutLabels.map(label => <button type="button" key={label} onClick={() => {
          const handle = Array.from(split.ref.current?.querySelectorAll<HTMLElement>('[role="separator"]') ?? [])
            .find(element => element.getAttribute('aria-label') === label);
          setMoreOpen(false); handle?.focus({ preventScroll: true });
        }}>{label}</button>)}</div>
      </section>}
      {searchOpen && repo && <HistorySearch snapshot={repo.cursor} store={store} onClose={() => { setSearchOpen(false); focusGrid(); }} />}
      {notice && <div className="history-locate-notice" role="status" title={notice.error ?? notice.oid}>
        <span className="truncate">{notice.error ? `无法定位提交：${notice.error}` : canReveal ? '当前筛选下找不到该提交。' : '在此历史中找不到该提交。'}</span>
        {!notice.error && canReveal && <button type="button" onClick={() => void locate(notice.oid, true)}>显示全部（含远程）并定位</button>}
        {notice.error && <button type="button" onClick={() => void locate(notice.oid)}>重试</button>}
        <button type="button" aria-label="关闭定位提示" onClick={() => setNotice(null)}>×</button>
      </div>}
      {history.kind === 'error' ? <PanelError title="无法读取提交历史" message={history.message} retry={() => void store.loadHistory()} />
        : !repo ? <PanelMessage loading>读取中…</PanelMessage>
        : rowCount === 0 ? <PanelMessage>暂无提交</PanelMessage>
        : <CommitTable repo={repo} store={store} state={state} open={open} />}
    </section>
    <ResizeHandle {...split.handle} tabIndex={-1} className="panel-handle" label="调整历史与下方面板高度" />
    <CommitInspection state={state} store={store} open={open} />
  </main>;
}
