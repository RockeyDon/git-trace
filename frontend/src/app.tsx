import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { historyApi } from './api';
import { visibleDiffLines } from './diff';
import type { GraphRow } from './graph';
import { RefOverflow, ResizeHandle } from './history-controls';
import { createHistoryStore, historyPageSize } from './history';
import type { ChangedFile, CommitDetail, History, LoadState, RepositoryRef } from './history';

const repositoryName = 'knowledge-admin';
const sections = [
  { kind: 'branch', title: '本地分支' },
  { kind: 'remote', title: '远端分支' },
  { kind: 'tag', title: '标签' },
] as const;
const graphColors = ['#4676d3', '#009a7a', '#8a60bd', '#d17b26', '#c34f76', '#278baf', '#ad694a', '#62852e'];
const graphRowHeight = 30;
const graphPadding = 12;
const laneWidth = 15;
const splitSize = 6;
const graphMaxWidth = 420;
const overscan = 6;
const columns = [
  { label: '图', width: 104, min: 48, max: graphMaxWidth },
  { label: '提交说明', width: 320, min: 180, max: 1200 },
  { label: '提交 ID', width: 100, min: 70, max: 320 },
  { label: '作者', width: 126, min: 68, max: 420 },
  { label: '提交时间', width: 144, min: 94, max: 420 },
] as const;
const fixedColumnWidth = columns.reduce((sum, column, index) => index === 1 ? sum : sum + column.width, 0);
const shortOid = (oid: string) => oid.slice(0, 8);
const shortRef = (ref: RepositoryRef) => ref.name.replace(/^refs\/(?:heads|remotes|tags)\//, '');
type Store = ReturnType<typeof createHistoryStore>;
type Snapshot = ReturnType<Store['getSnapshot']>;

function useElementSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    function measure() {
      if (!element) return;
      const width = element.clientWidth;
      const height = element.clientHeight;
      setSize((previous) => previous.width === width && previous.height === height ? previous : { width, height });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

function useSplit(axis: 'x' | 'y', initial: number, firstMin: number, secondMin: number) {
  const [ref, size] = useElementSize();
  const [ratio, setRatio] = useState(initial);
  const total = Math.max(0, (axis === 'x' ? size.width : size.height) - splitSize);
  const min = Math.min(firstMin, Math.floor(total / 2));
  const max = Math.max(min, total - Math.min(secondMin, Math.floor(total / 2)));
  const value = Math.max(min, Math.min(max, Math.round(total * ratio)));
  return {
    ref,
    dimension: total > 0 ? `${value}px` : `${initial * 100}%`,
    handle: { axis, min, max, value, onChange: (next: number) => { if (total > 0) setRatio(next / total); } },
  };
}

const iconPaths = {
  history: <><circle cx="12" cy="12" r="8" /><path d="M12 7.8v4.5l3 1.7" /></>,
  branch: <><circle cx="7" cy="5" r="2" /><circle cx="17" cy="6" r="2" /><circle cx="7" cy="19" r="2" /><path d="M7 7v10m10-9c0 5-10 2-10 7" /></>,
  remote: <><rect x="3.5" y="4.5" width="17" height="11" rx="2" /><path d="M8 19.5h8M12 15.5v4" /></>,
  tag: <><path d="M3.5 4.5h8l8 8-7 7-9-9z" /><circle cx="7.5" cy="8.5" r=".8" /></>,
  repository: <><path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /></>,
  commit: <><path d="M12 3v5m0 8v5" /><circle cx="12" cy="12" r="4" /></>,
  diff: <><path d="m9 7-5 5 5 5m6-10 5 5-5 5" /></>,
  file: <path d="M7 3.5h6l5 5V19a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5a1.5 1.5 0 0 1 1-1.5zm6 0v5h5" />,
};

function Icon({ name }: { name: keyof typeof iconPaths }) {
  return <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true">{iconPaths[name]}</svg>;
}

function PanelMessage({ children, loading = false }: { children: ReactNode; loading?: boolean }) {
  return <div className="panel-message" role={loading ? 'status' : undefined}>
    {loading && <span className="spinner" aria-hidden="true" />}{children}
  </div>;
}

function PanelError({ title, message, retry }: { title: string; message: string; retry?: () => void }) {
  return <div className="panel-message panel-error">
    <div role="alert"><strong>{title}</strong><p>{message}</p></div>
    {retry && <button type="button" onClick={retry}>重试</button>}
  </div>;
}

function Sidebar({ history, head }: { history: LoadState<History>; head: string | null }) {
  const repo = history.kind === 'ready' ? history.data : null;
  return <aside className="sidebar" aria-label="仓库与引用">
    <div className="workspace-brand">
      <div className="brand-symbol"><Icon name="branch" /></div>
      <div><div className="brand-name">GitTrace</div><div className="brand-caption">Git 历史浏览器</div></div>
    </div>
    <div className="sidebar-scroll">
      <div className="side-group repo-group">
        <h2>仓库</h2>
        <div className="side-item repo-name" title={repo?.repository ?? repositoryName}><Icon name="repository" /><span>{repositoryName}</span></div>
        <div className="side-item history-nav" aria-current="page"><Icon name="history" /><span>全部历史</span></div>
      </div>
      {sections.map(({ kind, title }) => {
        const refs = repo?.refs.filter((ref) => ref.kind === kind) ?? [];
        return <section className="side-group refs-group" key={kind}>
          <h2>{title}{repo && <span className="side-count">{refs.length}</span>}</h2>
          {refs.length > 0 ? <ul>{refs.map((ref) => <li className="side-item" key={ref.name} title={`${ref.name} → ${ref.oid}`}>
            <Icon name={kind} /><span className="truncate">{shortRef(ref)}</span>
            {kind === 'branch' && ref.oid === head && <span className="head-dot" aria-label="指向 HEAD" />}
          </li>)}</ul> : <p className="side-empty">{repo ? '无' : history.kind === 'error' ? '未能读取' : '正在读取…'}</p>}
        </section>;
      })}
    </div>
    <div className="sidebar-footer"><span className="readonly-dot" />只读浏览</div>
  </aside>;
}

function GraphCell({ row, width }: { row: GraphRow; width: number }) {
  const x = (lane: number) => graphPadding + lane * laneWidth;
  const color = (index: number) => graphColors[index % graphColors.length];
  const origin = x(row.node.lane);
  const middle = graphRowHeight / 2;
  return <svg aria-hidden="true" width={width} height={graphRowHeight} className="graph-cell" fill="none" strokeWidth="1.9">
    {row.pass.filter((track) => x(track.lane) < width).map((track) => <path key={track.lane} d={`M ${x(track.lane)} 0 V ${graphRowHeight}`} stroke={color(track.color)} />)}
    {row.incoming && origin < width && <path d={`M ${origin} 0 V ${middle}`} stroke={color(row.node.color)} />}
    {row.outgoing.filter(({ track }) => origin < width || x(track.lane) < width).map(({ target, track }) => <path key={target} stroke={color(track.color)}
      d={`M ${origin} ${middle} C ${origin} ${middle + 6}, ${x(track.lane)} ${graphRowHeight - 6}, ${x(track.lane)} ${graphRowHeight}`} />)}
    {origin < width + 5 && <circle cx={origin} cy={middle} r="4" fill={color(row.node.color)} className="graph-node" />}
  </svg>;
}

function RefBadge({ refItem }: { refItem: RepositoryRef }) {
  return <span className={`ref-badge ref-${refItem.kind}`} title={refItem.name}>
    <Icon name={refItem.kind} /><span className="truncate">{shortRef(refItem)}</span>
  </span>;
}

function CommitGrid({ repo, store, state }: { repo: History; store: Store; state: Snapshot }) {
  const { pages, rowCount, selectedIndex, nextPage, oid: selected } = state;
  const refs = useMemo(() => {
    const byOid = new Map<string, RepositoryRef[]>();
    for (const ref of repo.refs) {
      const matches = byOid.get(ref.oid);
      if (matches) matches.push(ref);
      else byOid.set(ref.oid, [ref]);
    }
    return byOid;
  }, [repo.refs]);
  const [viewport, viewSize] = useElementSize();
  const [scrollTop, setScrollTop] = useState(0);
  const [customWidths, setCustomWidths] = useState<number[] | null>(null);
  const columnWidths = customWidths ?? columns.map(({ width, min, max }, index) => index !== 1 || !viewSize.width
    ? width : Math.min(max, Math.max(min, viewSize.width - fixedColumnWidth)));
  const first = Math.max(0, Math.floor(scrollTop / graphRowHeight) - overscan);
  const last = Math.min(rowCount, Math.ceil((scrollTop + viewSize.height) / graphRowHeight) + overscan);
  const visible = Array.from({ length: Math.max(0, last - first) }, (_, offset) => first + offset);
  const idleScrollTop = useRef(0);

  useLayoutEffect(() => store.bindViewport(() => {
    const panel = viewport.current;
    const top = panel?.scrollTop ?? 0;
    return { first: Math.floor(top / graphRowHeight), last: Math.ceil((top + (panel?.clientHeight ?? 0)) / graphRowHeight) };
  }), [store, viewport]);

  useEffect(() => {
    const top = viewport.current?.scrollTop ?? scrollTop;
    const height = viewport.current?.clientHeight ?? viewSize.height;
    const actualFirst = Math.max(0, Math.floor(top / graphRowHeight));
    const actualLast = Math.min(rowCount, Math.ceil((top + height) / graphRowHeight));
    store.visibleRange(actualFirst, actualLast);
    if (nextPage.kind !== 'error') void store.ensureRange(Math.max(0, actualFirst - overscan), Math.min(rowCount, actualLast + overscan));
  }, [scrollTop, viewSize.height, rowCount, pages, nextPage.kind, store, viewport]);

  useLayoutEffect(() => {
    if (document.activeElement === document.body) viewport.current?.focus({ preventScroll: true });
  }, [viewport]);

  useLayoutEffect(() => {
    const panel = viewport.current;
    if (!panel || selectedIndex < 0) return;
    const start = selectedIndex * graphRowHeight;
    const end = start + graphRowHeight * 2;
    if (start < panel.scrollTop) panel.scrollTop = start;
    else if (end > panel.scrollTop + panel.clientHeight) panel.scrollTop = end - panel.clientHeight;
  }, [selectedIndex, state.selectionVersion, viewport]);

  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const current = store.getSnapshot().selectedIndex;
    if (event.key === 'ArrowDown' && current === rowCount - 1 && repo.nextCursor) {
      void store.loadNextPage(selected ?? undefined);
      return;
    }
    const offset = event.key === 'ArrowUp' ? -1 : 1;
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? rowCount - 1 : Math.max(0, Math.min(rowCount - 1, current + offset));
    void store.selectIndex(index);
  }

  return <div ref={viewport} className="history-scroll" tabIndex={0} role="grid" aria-label="提交历史，使用上下键浏览" onKeyDown={move}
    onScroll={({ currentTarget: panel }) => {
      setScrollTop(panel.scrollTop);
      if (idleScrollTop.current !== panel.scrollTop) {
        idleScrollTop.current = panel.scrollTop;
        store.visibleRange(Math.floor(panel.scrollTop / graphRowHeight), Math.ceil((panel.scrollTop + panel.clientHeight) / graphRowHeight), true);
      }
      if (panel.scrollTop > 0 && nextPage.kind === 'idle' && repo.nextCursor
        && panel.scrollHeight - panel.clientHeight - panel.scrollTop <= graphRowHeight * 3) void store.loadNextPage();
    }}
    aria-activedescendant={selectedIndex >= first && selectedIndex < last ? `commit-row-${selectedIndex}` : undefined}
    aria-colcount={5} aria-rowcount={repo.nextCursor ? -1 : rowCount + 1}
    style={{ '--column-widths': columnWidths.map((width) => `${width}px`).join(' '), '--grid-width': `${columnWidths.reduce((sum, width) => sum + width, 0)}px`,
      '--graph-row-height': `${graphRowHeight}px` } as CSSProperties}>
    <div className="commit-grid">
      <div className="grid-row grid-header" role="row" aria-rowindex={1}>
        {columns.map(({ label, min, max }, index) => <div key={label} role="columnheader" className="grid-heading">
          <span className="truncate">{label}</span>
          <ResizeHandle axis="x" className="column-handle" label={`调整${label}列宽`} value={columnWidths[index]} min={min} max={max}
            onChange={(width) => setCustomWidths((previous) => (previous ?? columnWidths).map((value, i) => i === index ? width : value))} />
        </div>)}
      </div>
      <div aria-hidden="true" style={{ height: first * graphRowHeight }} />
      {visible.map((index) => {
        const page = pages.get(Math.floor(index / historyPageSize) * historyPageSize);
        const commit = page?.commits[index % historyPageSize];
        if (!commit) return <div className="grid-row commit-placeholder" key={index} role="row" aria-rowindex={index + 2}>
          <span /><span role="gridcell">{nextPage.kind === 'error'
            ? <button type="button" title={nextPage.message} onClick={() => void store.ensureRange(first, last)}>读取失败，点击重试</button> : '正在读取…'}</span>
        </div>;
        const isActive = commit.oid === selected;
        const commitRefs = refs.get(commit.oid);
        return <div key={commit.oid} id={`commit-row-${index}`}
          className={`grid-row commit-row${isActive ? ' selected' : ''}`} role="row" aria-selected={isActive} aria-rowindex={index + 2}
          onClick={() => { store.selectCommit(commit.oid); viewport.current?.focus({ preventScroll: true }); }}>
          <span role="gridcell" className="graph-clip"><GraphCell row={page!.graphRows[index % historyPageSize]} width={columnWidths[0]} /></span>
          <span role="gridcell" className="subject-cell" title={commitRefs ? `${commit.subject}\n${commitRefs.map(({ name }) => name).join(' · ')}` : commit.subject}>
            {(commit.oid === repo.head || commitRefs) && <span className="ref-stack">
              {commit.oid === repo.head && <span className="ref-badge ref-head">HEAD</span>}
              {commitRefs?.slice(0, 2).map((ref) => <RefBadge key={`${ref.kind}:${ref.name}`} refItem={ref} />)}
              {commitRefs && commitRefs.length > 2 && <RefOverflow refs={commitRefs} hiddenCount={commitRefs.length - 2} />}
            </span>}
            <span className="truncate">{commit.subject || '（无提交说明）'}</span>
          </span>
          <span role="gridcell" className="mono oid-cell" title={commit.oid}>{shortOid(commit.oid)}</span>
          <span role="gridcell" className="truncate" title={commit.author}>{commit.author}</span>
          <time role="gridcell" className="date-cell truncate" dateTime={commit.date} title={commit.date}>{compactDate(commit.date)}</time>
        </div>;
      })}
      <div aria-hidden="true" style={{ height: (rowCount - last) * graphRowHeight }} />
      {(repo.nextCursor || nextPage.kind === 'error') && <div className="history-more">
        {nextPage.kind === 'pending' ? <span role="status">正在加载更早的提交…</span> : <>
          {nextPage.kind === 'error' && <span role="alert" title={nextPage.message}>加载更早的提交失败</span>}
          <button type="button" onClick={() => {
            if (nextPage.kind === 'error' && visible.some(index => !pages.has(Math.floor(index / historyPageSize) * historyPageSize))) {
              void store.ensureRange(first, last);
            }
            else void store.loadNextPage();
          }}>{nextPage.kind === 'error' ? '重试' : '加载更多'}</button>
        </>}
      </div>}
    </div>
  </div>;
}

function compactDate(date: string) {
  const isoDate = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(date);
  return isoDate ? `${isoDate[1]} ${isoDate[2]}` : date;
}

function HistoryPanel({ state, store }: { state: Snapshot; store: Store }) {
  const { history, oid } = state;
  const repo = history.kind === 'ready' ? history.data : null;
  return <section className="history-panel" aria-labelledby="history-heading">
    <header className="view-header">
      <div className="history-title"><Icon name="history" /><h1 id="history-heading">全部历史</h1>
        {repo && <span className="commit-count">{repo.nextCursor ? '已浏览 ' : ''}{state.rowCount.toLocaleString('zh-CN')} 条提交</span>}</div>
      {state.rowCount > 0 && <div className="shortcut"><kbd>↑</kbd><kbd>↓</kbd><span>切换提交</span></div>}
    </header>
    {history.kind === 'error' ? <PanelError title="无法读取提交历史" message={history.message} retry={store.loadHistory} />
      : !repo ? <PanelMessage loading>正在读取提交历史…</PanelMessage>
      : state.rowCount === 0 ? <PanelMessage>仓库没有提交记录</PanelMessage>
      : <CommitGrid repo={repo} store={store} state={state} />}
  </section>;
}

function PanelHeading({ icon, children }: { icon: keyof typeof iconPaths; children: ReactNode }) {
  return <div className="panel-heading"><Icon name={icon} />{children}</div>;
}

function CommitMetadata({ commit }: { commit: CommitDetail }) {
  const newline = commit.message.indexOf('\n');
  const firstLine = newline === -1 ? commit.message : commit.message.slice(0, newline);
  const body = firstLine.trimEnd() === commit.subject ? commit.message.slice(firstLine.length).trim() : commit.message.trim();
  return <div className="metadata">
    <h3>{commit.subject || '（无提交说明）'}</h3>
    {body && <p className="commit-message">{body}</p>}
    <dl className="metadata-fields">
      <dt>提交 ID</dt><dd className="mono">{commit.oid}</dd>
      <dt>作者</dt><dd>{commit.author}{commit.email && <span className="secondary"> &lt;{commit.email}&gt;</span>}</dd>
      <dt>时间</dt><dd><time className="mono" dateTime={commit.date}>{commit.date}</time></dd>
      <dt>父提交</dt><dd className="mono parent-hashes">{commit.parents.length ? commit.parents.map((oid) => <span key={oid} title={oid}>{shortOid(oid)}</span>) : '无'}</dd>
    </dl>
  </div>;
}

const fileStatus: Record<string, { label: string; tone: string }> = {
  A: { label: '新增', tone: 'added' }, M: { label: '修改', tone: 'modified' }, D: { label: '删除', tone: 'deleted' },
  R: { label: '重命名', tone: 'renamed' }, C: { label: '复制', tone: 'renamed' }, T: { label: '类型变更', tone: 'modified' },
  U: { label: '未合并', tone: 'deleted' },
};

function FileName({ file }: { file: ChangedFile }) {
  const split = file.path.lastIndexOf('/') + 1;
  return <span className="file-name truncate"><span className="file-directory">{file.path.slice(0, split)}</span>{file.path.slice(split)}</span>;
}

function LowerPanel({ state, store }: { state: Snapshot; store: Store }) {
  const horizontal = useSplit('x', .34, 170, 230);
  const vertical = useSplit('y', .47, 50, 50);
  const { commit, diff, fileIndex, oid } = state;
  const files = commit.kind === 'ready' ? commit.data.files : null;
  const merge = commit.kind === 'ready' && commit.data.parents.length > 1;
  const file = fileIndex !== null ? files?.[fileIndex] : null;

  return <section ref={horizontal.ref} className="lower-panel" aria-label="提交详情与文件差异" style={{ '--inspection-width': horizontal.dimension } as CSSProperties}>
    <div ref={vertical.ref} className="inspection-column" style={{ '--detail-height': vertical.dimension } as CSSProperties}>
      <section className="detail-panel" aria-labelledby="detail-heading">
        <PanelHeading icon="commit"><h2 id="detail-heading">提交详情</h2></PanelHeading>
        <div className="panel-scroll" key={oid}>
          {commit.kind === 'ready' ? <CommitMetadata commit={commit.data} />
            : commit.kind === 'error' ? <PanelError title="无法读取提交详情" message={commit.message} retry={store.retryCommit} />
            : commit.kind === 'pending' ? <PanelMessage loading>正在读取提交详情…</PanelMessage>
            : <PanelMessage>选择一条提交以查看详情</PanelMessage>}
        </div>
      </section>
      <ResizeHandle {...vertical.handle} className="panel-handle" label="调整提交详情与变更文件高度" />
      <section className="file-panel" aria-labelledby="files-heading">
        <PanelHeading icon="file"><h2 id="files-heading">变更文件</h2>{files && <span className="panel-count">{files.length}</span>}
          {merge && <span className="panel-count" title="合并提交与第一父提交比较">与第一父提交比较</span>}
        </PanelHeading>
        <div className="panel-scroll" key={oid}>
          {files ? files.length ? <ul className="file-list">{files.map((entry, index) => {
            const statusCode = entry.status.slice(0, 1);
            const status = fileStatus[statusCode];
            const path = entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path;
            return <li key={index}><button type="button" className="file-row" aria-pressed={index === fileIndex} title={path}
              onClick={() => store.selectFile(index)}>
              <span className={`file-status status-${status?.tone ?? 'neutral'}`} aria-label={status?.label ?? entry.status}>{statusCode}</span>
              <FileName file={entry} />
            </button></li>;
          })}</ul> : <PanelMessage>本次提交没有文件变更</PanelMessage>
            : commit.kind === 'error' ? <PanelMessage>提交详情读取失败，无法显示文件</PanelMessage>
            : commit.kind === 'pending' ? <PanelMessage loading>正在读取变更文件…</PanelMessage>
            : <PanelMessage>暂无变更文件</PanelMessage>}
        </div>
      </section>
    </div>
    <ResizeHandle {...horizontal.handle} className="panel-handle" label="调整变更文件与文件差异宽度" />
    <section className="diff-panel" aria-labelledby="diff-heading">
      <PanelHeading icon="diff"><h2 id="diff-heading">文件差异</h2>{file && <span className="diff-path mono truncate"
        title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>{file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}</span>}</PanelHeading>
      <div className="panel-scroll diff-scroll" key={`${oid}:${fileIndex}`} tabIndex={0} aria-label="统一差异内容">
        {diff.kind === 'pending' ? <PanelMessage loading>正在读取文件差异…</PanelMessage>
          : diff.kind === 'error' ? <PanelError title="无法读取文件差异" message={diff.message} retry={store.retryDiff} />
          : diff.kind === 'ready' && diff.data.kind === 'text' && diff.data.text ? <UnifiedDiff text={diff.data.text} />
          : diff.kind === 'ready' && diff.data.kind === 'binary' ? <PanelMessage>二进制文件，不展示文本差异</PanelMessage>
          : diff.kind === 'ready' && diff.data.kind === 'tooLarge' ? <PanelMessage>文件差异过大，未加载内容</PanelMessage>
          : diff.kind === 'ready' ? <PanelMessage>该文件没有文本差异</PanelMessage>
          : commit.kind === 'pending' ? <PanelMessage loading>正在等待变更文件…</PanelMessage>
          : commit.kind === 'error' ? <PanelMessage>提交详情读取失败，无法显示差异</PanelMessage>
          : <PanelMessage>{files?.length === 0 ? '本次提交没有文件差异' : '选择一个变更文件以查看差异'}</PanelMessage>}
      </div>
    </section>
  </section>;
}

function UnifiedDiff({ text }: { text: string }) {
  const lines = visibleDiffLines(text);
  if (!lines.length) return <PanelMessage>该文件没有文本差异</PanelMessage>;
  return <pre className="unified-diff mono">{lines.map(({ text: line, tone }, index) =>
    <code className={`diff-line diff-${tone}`} key={index}>{line}{'\n'}</code>)}</pre>;
}

export function App() {
  const [store] = useState(() => createHistoryStore(historyApi));
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const split = useSplit('y', .49, 145, 175);
  useEffect(() => { void store.loadHistory(); return () => store.dispose(); }, [store]);

  const head = state.history.kind === 'ready' ? state.history.data.head : null;
  return <div className="workspace">
    <Sidebar history={state.history} head={head} />
    <main ref={split.ref} className="workspace-main" style={{ '--history-height': split.dimension } as CSSProperties}>
      <HistoryPanel state={state} store={store} />
      <ResizeHandle {...split.handle} className="panel-handle" label="调整历史与下方面板高度" />
      <LowerPanel state={state} store={store} />
    </main>
  </div>;
}
