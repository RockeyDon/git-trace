import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { useElementSize } from '../../shared/element-size';
import { useProjectActive } from '../../shared/project-scope';
import { ResizeHandle } from '../../shared/resize-handle';
import { setTerminalDrag } from '../../shared/terminal-drag';
import { withinFloatingBoundary } from '../../shared/outside-interaction';
import { useShortcut } from '../../shared/shortcuts';
import { useRepositoryOperations, type Target } from '../repository-operations';
import { shortOid, shortRef } from './format';
import type { GraphRow } from './graph';
import { historyPageSize } from './history';
import type { CommitEntry, History, HistoryCursor, HistorySnapshot, HistoryStore, RepositoryRef } from './history';
import { RefBadge, RefOverflow } from './ref-overflow';
import { focusHistoryPart } from './navigation';
import { findTextLines } from './find';
import type { HistorySearchMarks } from './history-search';

const graphRowHeight = 30;
const graphPadding = 12;
const laneWidth = 15;
const graphMaxWidth = 420;
const overscan = 6;
const columns = [
  { label: '图', name: '提交拓扑图', width: 104, min: 48, max: graphMaxWidth },
  { label: '说明', name: '提交说明', width: 320, min: 180, max: 1200 },
  { label: 'ID', name: '提交 ID', width: 100, min: 70, max: 320 },
  { label: '作者', name: '提交作者', width: 126, min: 68, max: 420 },
  { label: '时间', name: '提交时间', width: 144, min: 94, max: 420 },
] as const;
const fixedColumnWidth = columns.reduce((sum, column, index) => index === 1 ? sum : sum + column.width, 0);

function GraphCell({ row, width }: { row: GraphRow; width: number }) {
  const x = (lane: number) => graphPadding + lane * laneWidth;
  const color = (index: number) => `var(--graph-lane-${index % 8 + 1})`;
  const origin = x(row.node.lane);
  const middle = graphRowHeight / 2;
  return <svg aria-hidden="true" width={width} height={graphRowHeight} className="graph-cell" fill="none" strokeWidth="1.9">
    {row.pass.filter(({ from, middle: via, to }) => Math.min(x(from.lane), x(via.lane), x(to.lane)) < width).map(({ from, middle: via, to }) =>
      <path key={from.lane} stroke={color(from.color)}
        d={`M ${x(from.lane)} 0 C ${x(from.lane)} 6, ${x(via.lane)} 9, ${x(via.lane)} 15 C ${x(via.lane)} 21, ${x(to.lane)} 24, ${x(to.lane)} 30`} />)}
    {row.arrivals.filter(track => origin < width || x(track.lane) < width).map(track => <path key={track.lane} stroke={color(track.color)}
      d={`M ${x(track.lane)} 0 C ${x(track.lane)} 6, ${origin} ${middle - 6}, ${origin} ${middle}`} />)}
    {row.outgoing.filter(({ track }) => origin < width || x(track.lane) < width).map(({ target, track }) => <path key={target} stroke={color(track.color)}
      d={`M ${origin} ${middle} C ${origin} ${middle + 6}, ${x(track.lane)} ${graphRowHeight - 6}, ${x(track.lane)} ${graphRowHeight}`} />)}
    {origin < width + 5 && <circle cx={origin} cy={middle} r="4" fill={color(row.node.color)} className="graph-node" />}
  </svg>;
}

export function CommitTable({ repo, store, state, open, searchMarks }: {
  repo: History; store: HistoryStore; state: HistorySnapshot; open: boolean; searchMarks?: HistorySearchMarks | null;
}) {
  const active = useProjectActive();
  const rowPrefix = useId();
  const ops = useRepositoryOperations();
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
  const searchOids = useMemo(() => new Set(searchMarks?.oids), [searchMarks]);
  const [viewport, viewSize] = useElementSize(active && open);
  const [scrollTop, setScrollTop] = useState(0);
  const [focusedRow, setFocusedRow] = useState<{ index: number; commit: CommitEntry; graph: GraphRow; cursor: HistoryCursor } | null>(null);
  const [customWidths, setCustomWidths] = useState<number[] | null>(null);
  const columnWidths = customWidths ?? columns.map(({ width, min, max }, index) => index !== 1 || !viewSize.width
    ? width : Math.min(max, Math.max(min, viewSize.width - fixedColumnWidth)));
  const first = Math.max(0, Math.floor(scrollTop / graphRowHeight) - overscan);
  const last = Math.min(rowCount, Math.ceil((scrollTop + viewSize.height) / graphRowHeight) + overscan);
  const visible = Array.from({ length: Math.max(0, last - first) }, (_, offset) => first + offset);
  const pinned = focusedRow?.cursor === repo.cursor ? focusedRow : null;
  if (pinned && pinned.index < rowCount && !visible.includes(pinned.index)) visible.push(pinned.index);
  visible.sort((a, b) => a - b);
  const idleScrollTop = useRef(0);
  const selectedCommit = () => {
    const index = store.getSnapshot().selectedIndex;
    return store.getSnapshot().pages.get(Math.floor(index / historyPageSize) * historyPageSize)?.commits[index % historyPageSize];
  };
  useShortcut('selection.copy', event => {
    if (event.target !== viewport.current) return false;
    const commit = selectedCommit();
    if (!commit) return false;
    void ops.copyOid({ kind: 'commit', name: commit.oid, oid: commit.oid });
    return true;
  }, { enabled: open, scope: 'history', target: () => viewport.current });

  useLayoutEffect(() => store.bindViewport(() => {
    const panel = viewport.current;
    const top = panel?.scrollTop ?? 0;
    return { first: Math.floor(top / graphRowHeight), last: Math.ceil((top + (panel?.clientHeight ?? 0)) / graphRowHeight) };
  }), [store, viewport]);

  useEffect(() => {
    if (!active || !open) return;
    const top = viewport.current?.scrollTop ?? scrollTop;
    const height = viewport.current?.clientHeight ?? viewSize.height;
    const actualFirst = Math.max(0, Math.floor(top / graphRowHeight));
    const actualLast = Math.min(rowCount, Math.ceil((top + height) / graphRowHeight));
    store.visibleRange(actualFirst, actualLast);
    if (open && nextPage.kind !== 'error') void store.ensureRange(Math.max(0, actualFirst - overscan), Math.min(rowCount, actualLast + overscan));
  }, [active, scrollTop, viewSize.height, rowCount, pages, nextPage.kind, store, viewport, open]);

  useLayoutEffect(() => {
    const panel = viewport.current;
    if (!active || !open || !panel?.clientHeight || selectedIndex < 0) return;
    const start = selectedIndex * graphRowHeight;
    const end = start + graphRowHeight * 2;
    if (start < panel.scrollTop) panel.scrollTop = start;
    else if (end > panel.scrollTop + panel.clientHeight) panel.scrollTop = end - panel.clientHeight;
    setScrollTop(panel.scrollTop);
  }, [active, selectedIndex, state.selectionVersion, viewport, open, viewSize.height]);

  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (!active || event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
    if (event.key === 'Tab' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey
      || event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault(); focusHistoryPart(viewport.current, 'files'); return;
    }
    const menuKey = event.key === 'ContextMenu' && !event.shiftKey && !event.ctrlKey
      || event.key === 'F10' && event.shiftKey && !event.ctrlKey || event.key === 'Enter' && event.ctrlKey && !event.shiftKey;
    if (menuKey && !event.metaKey && !event.altKey) {
      const commit = selectedCommit();
      if (commit) {
        event.preventDefault();
        const anchor = viewport.current?.querySelector<HTMLElement>(`[data-commit-index="${store.getSnapshot().selectedIndex}"]`) ?? event.currentTarget;
        ops.showMenuAt(anchor, { kind: 'commit', name: commit.oid, oid: commit.oid, parents: commit.parents });
      }
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return;
    event.preventDefault();
    const current = store.getSnapshot().selectedIndex;
    if (event.key === 'ArrowDown' && current === rowCount - 1 && repo.nextCursor) {
      void store.loadNextPage(selected ?? undefined);
      return;
    }
    const page = Math.max(1, Math.floor((viewport.current?.clientHeight ?? graphRowHeight) / graphRowHeight) - 1);
    const offset = (event.key === 'ArrowUp' || event.key === 'PageUp' ? -1 : 1) * (event.key.startsWith('Page') ? page : 1);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? rowCount - 1 : Math.max(0, Math.min(rowCount - 1, current + offset));
    void store.selectIndex(index);
  }

  return <div ref={viewport} className="history-scroll" data-keyboard-scope="history" tabIndex={0} role="grid" aria-label="提交历史" onKeyDown={move}
    onContextMenu={event => {
      if (event.target !== event.currentTarget) return;
      const commit = selectedCommit();
      if (commit) ops.showMenu(event, { kind: 'commit', name: commit.oid, oid: commit.oid, parents: commit.parents });
    }}
    onFocusCapture={event => {
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-commit-index]') : null;
      if (!row) { if (event.target === event.currentTarget) setFocusedRow(null); return; }
      const index = Number(row.dataset.commitIndex);
      const page = pages.get(Math.floor(index / historyPageSize) * historyPageSize);
      const commit = page?.commits[index % historyPageSize];
      const graph = page?.graphRows[index % historyPageSize];
      if (commit && graph) setFocusedRow(previous => previous?.index === index && previous.cursor === repo.cursor
        ? previous : { index, commit, graph, cursor: repo.cursor });
    }} onBlur={event => {
      const root = event.currentTarget;
      requestAnimationFrame(() => { if (!withinFloatingBoundary(document.activeElement, [root])) setFocusedRow(null); });
    }}
    onScroll={({ currentTarget: panel }) => {
      setScrollTop(panel.scrollTop);
      if (idleScrollTop.current !== panel.scrollTop) {
        idleScrollTop.current = panel.scrollTop;
        store.visibleRange(Math.floor(panel.scrollTop / graphRowHeight), Math.ceil((panel.scrollTop + panel.clientHeight) / graphRowHeight), true);
      }
      if (panel.scrollTop > 0 && nextPage.kind === 'idle' && repo.nextCursor
        && panel.scrollHeight - panel.clientHeight - panel.scrollTop <= graphRowHeight * 3) void store.loadNextPage();
    }}
    aria-activedescendant={selectedIndex >= first && selectedIndex < last ? `${rowPrefix}-commit-row-${selectedIndex}` : undefined}
    aria-colcount={columns.length} aria-rowcount={repo.nextCursor ? -1 : rowCount + 1}
    style={{ '--column-widths': columnWidths.map((width) => `${width}px`).join(' '), '--grid-width': `${columnWidths.reduce((sum, width) => sum + width, 0)}px`,
      '--graph-row-height': `${graphRowHeight}px` } as CSSProperties}>
    <div className="commit-grid">
      <div className="grid-row grid-header" role="row" aria-rowindex={1}>
        {columns.map(({ label, name, min, max }, index) => <div key={name} role="columnheader" aria-label={name} className="grid-heading">
          <span className="truncate" title={name}>{label}</span>
          <ResizeHandle axis="x" tabIndex={-1} className="column-handle" label={`调整${name}列宽`} value={columnWidths[index]} min={min} max={max}
            onChange={(width) => setCustomWidths((previous) => (previous ?? columnWidths).map((value, i) => i === index ? width : value))} />
        </div>)}
      </div>
      {visible.map((index, position) => {
        const page = pages.get(Math.floor(index / historyPageSize) * historyPageSize);
        const commit = page?.commits[index % historyPageSize] ?? (pinned?.index === index ? pinned.commit : undefined);
        const graph = page?.graphRows[index % historyPageSize] ?? (pinned?.index === index ? pinned.graph : undefined);
        const spacer = <div aria-hidden="true" style={{ height: (index - (visible[position - 1] ?? -1) - 1) * graphRowHeight }} />;
        if (!commit) return <Fragment key={index}>{spacer}<div className="grid-row commit-placeholder" role="row" aria-rowindex={index + 2}>
          <span /><span role="gridcell">{nextPage.kind === 'error'
            ? <button type="button" title={nextPage.message} onClick={() => void store.ensureRange(first, last)}>读取失败，重试</button> : '读取中…'}</span>
        </div></Fragment>;
        const isActive = commit.oid === selected;
        const isSearchMatch = searchOids.has(commit.oid);
        const commitRefs = refs.get(commit.oid);
        const target: Target = { kind: 'commit', name: commit.oid, oid: commit.oid, parents: commit.parents };
        return <Fragment key={commit.oid}>{spacer}<div id={`${rowPrefix}-commit-row-${index}`} data-commit-index={index}
          data-search-match={isSearchMatch || undefined}
          className={`grid-row commit-row${isActive ? ' selected' : ''}${isSearchMatch ? ' search-match' : ''}`} role="row" aria-selected={isActive} aria-rowindex={index + 2}
          onClick={() => { store.selectCommit(commit.oid); viewport.current?.focus({ preventScroll: true }); }}
          onDoubleClick={() => ops.open('checkout', target)} onContextMenu={event => ops.showMenu(event, target)}
          draggable onDragStart={event => setTerminalDrag(event.dataTransfer, { kind: 'text', text: commit.oid })}>
          <span role="gridcell" className="graph-clip">{graph && <GraphCell row={graph} width={columnWidths[0]} />}</span>
          <span role="gridcell" className="subject-cell" title={commitRefs ? `${commit.subject}\n${commitRefs.map(({ name }) => name).join(' · ')}` : commit.subject}>
            {(commit.oid === repo.head || commitRefs) && <span className="ref-stack">
              {commit.oid === repo.head && <span className="ref-badge ref-head">HEAD</span>}
              {commitRefs?.slice(0, 2).map((ref) => open ? <RefBadge key={`${ref.kind}:${ref.name}`} refItem={ref} />
                : <span key={`${ref.kind}:${ref.name}`} className={`ref-badge ref-${ref.kind}`}>{shortRef(ref)}</span>)}
              {open && commitRefs && commitRefs.length > 2 && <RefOverflow refs={commitRefs} hiddenCount={commitRefs.length - 2} />}
            </span>}
            <span className="truncate">{markedText(commit.subject || '（无提交说明）', isSearchMatch ? searchMarks?.query : undefined)}</span>
          </span>
          <span role="gridcell" className="mono oid-cell" title={commit.oid}>{markedText(shortOid(commit.oid), isSearchMatch ? searchMarks?.query : undefined)}</span>
          <span role="gridcell" className="truncate" title={commit.author}>{markedText(commit.author, isSearchMatch ? searchMarks?.query : undefined)}</span>
          <time role="gridcell" className="date-cell truncate" dateTime={commit.date} title={commit.date}>{compactDate(commit.date)}</time>
        </div></Fragment>;
      })}
      <div aria-hidden="true" style={{ height: Math.max(0, rowCount - (visible.at(-1) ?? -1) - 1) * graphRowHeight }} />
      {(repo.nextCursor || nextPage.kind === 'error') && <div className="history-more">
        {nextPage.kind === 'pending' ? <span role="status">加载中…</span> : <>
          {nextPage.kind === 'error' && <span role="alert" title={nextPage.message}>加载提交失败</span>}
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

function markedText(text: string, query: string | undefined): ReactNode {
  if (!query) return text;
  const matches = findTextLines([text], query);
  if (!matches.length) return text;
  const parts: ReactNode[] = [];
  let start = 0;
  for (const match of matches) {
    if (match.column > start) parts.push(text.slice(start, match.column));
    parts.push(<mark key={match.column}>{text.slice(match.column, match.column + match.length)}</mark>);
    start = match.column + match.length;
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

function compactDate(date: string) {
  const isoDate = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(date);
  return isoDate ? `${isoDate[1]} ${isoDate[2]}` : date;
}
