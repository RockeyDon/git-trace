import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useProjectActive } from './project-scope';
import type { FileDiff } from './diff';
import { useElementSize } from './element-size';
import { diffRowHeight, indexedDiffLine, indexDiff, diffRange, orderedDiffSelection, selectedDiffText } from './diff-virtualization';
import type { DiffPosition, DiffSelection } from './diff-virtualization';
import './diff-content.css';
import { useShortcut } from './shortcuts';
import { SearchBar } from './search-bar';
import { findTextLines } from '../features/history/find';

export function moveDiffCaret(text: string, starts: readonly number[], point: DiffPosition, key: string, page: number, documentEdge = false): DiffPosition | null {
  if (!starts.length) return null;
  let { row, column } = point;
  const line = () => indexedDiffLine(text, starts[row]).text;
  if (key === 'Home') { if (documentEdge) row = 0; column = 0; }
  else if (key === 'End') { if (documentEdge) row = starts.length - 1; column = line().length; }
  else if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'PageUp' || key === 'PageDown') {
    const delta = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : key === 'PageUp' ? -page : page;
    row = Math.max(0, Math.min(starts.length - 1, row + delta));
    column = Math.min(column, line().length);
  } else if (key === 'ArrowLeft') {
    if (column > 0) { column--; if (/[\udc00-\udfff]/.test(line()[column])) column--; }
    else if (row > 0) { row--; column = line().length; }
  } else if (key === 'ArrowRight') {
    if (column < line().length) column += (line().codePointAt(column) ?? 0) > 0xffff ? 2 : 1;
    else if (row < starts.length - 1) { row++; column = 0; }
  } else return null;
  if (column > 0 && /[\udc00-\udfff]/.test(line()[column] ?? '')) column--;
  return { row, column };
}

export function VirtualDiff({ diff, label = '统一差异内容', onReturn, onForward, searchScope }: {
  diff: FileDiff; label?: string; onReturn?: () => void; onForward?: () => void; searchScope?: string;
}) {
  const active = useProjectActive();
  const [viewport, size] = useElementSize(active);
  const [scrollTop, setScrollTop] = useState(0);
  const [selection, setSelection] = useState<DiffSelection | null>(null);
  const [dragging, setDragging] = useState(false);
  const [caret, setCaret] = useState<DiffPosition>({ row: 0, column: 0 });
  const [keyboardCaret, setKeyboardCaret] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(-1);
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const index = useMemo(() => indexDiff(diff.kind === 'text' ? diff.text : ''), [diff]);
  const matches = useMemo(() => {
    if (!query) return [];
    function* lines() { for (const start of index.starts) yield indexedDiffLine(diff.text, start).text; }
    return findTextLines(lines(), query);
  }, [diff, index, query]);
  useShortcut('content.find', () => setSearchOpen(true), { scope: searchScope, priority: 30, target: () => root.current });
  const closeSearch = () => { setSearchOpen(false); if (active) viewport.current?.focus({ preventScroll: true }); };
  const revealMatch = (at: number) => {
    const match = matches[at];
    if (!match) return;
    setMatchIndex(at); setKeyboardCaret(true);
    select({ anchor: { row: match.row, column: match.column }, focus: { row: match.row, column: match.column + match.length } });
  };
  useEffect(() => { setMatchIndex(-1); if (matches.length) revealMatch(0); else if (searchOpen) select(null); }, [matches]);
  const { first, last } = diffRange(index.starts.length, Math.max(0, scrollTop - 4), size.height, diffRowHeight);
  const message = diff.kind === 'binary' ? '二进制文件' : diff.kind === 'tooLarge' ? '差异过大' : '无文本差异';

  function select(next: DiffSelection | null) {
    selectionRef.current = next;
    setSelection(next);
    if (next) setCaret(next.focus);
  }

  function positionAt(x: number, y: number): DiffPosition {
    const panel = viewport.current!;
    const bounds = panel.getBoundingClientRect();
    const row = Math.max(0, Math.min(index.starts.length - 1, Math.floor((y - bounds.top + panel.scrollTop - 4) / diffRowHeight)));
    const code = panel.querySelector<HTMLElement>(`[data-diff-row="${row}"]`);
    const text = indexedDiffLine(diff.text, index.starts[row]).text;
    if (!code) return { row, column: x < bounds.left + 15 ? 0 : text.length };
    // DOM ranges measure the actual font, tabs and Unicode without retaining off-screen text nodes.
    const range = document.createRange();
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    const left = code.getBoundingClientRect().left + 15;
    if (x <= left) return { row, column: 0 };
    let column = 0;
    for (const node of nodes) {
      const length = Math.min(node.length, text.length - column);
      if (!length) break;
      range.setStart(node, 0);
      range.setEnd(node, length);
      if (x >= range.getBoundingClientRect().right) { column += length; continue; }
      let low = 0;
      let high = length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        range.setStart(node, middle);
        range.setEnd(node, middle + 1);
        const rect = range.getBoundingClientRect();
        if (x < rect.left + rect.width / 2) high = middle;
        else low = middle + 1;
      }
      if (low > 0 && low < length && /[\udc00-\udfff]/.test(node.data[low])) low--;
      return { row, column: column + low };
    }
    return { row, column: text.length };
  }

  function extend(x: number, y: number) {
    const current = selectionRef.current;
    if (current) select({ anchor: current.anchor, focus: positionAt(x, y) });
  }

  function selectWord(point: DiffPosition, wholeLine: boolean) {
    const text = indexedDiffLine(diff.text, index.starts[point.row]).text;
    let start = point.column;
    let end = point.column;
    const word = (character: string) => /[\p{L}\p{N}_]/u.test(character);
    if (wholeLine) { start = 0; end = text.length; }
    else {
      while (start > 0 && word(text[start - 1])) start--;
      while (end < text.length && word(text[end])) end++;
      if (start === end) end = Math.min(text.length, start + 1);
    }
    select({ anchor: { row: point.row, column: start }, focus: { row: point.row, column: end } });
  }

  function begin(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType !== 'mouse') select(null);
    if (event.button !== 0 || event.pointerType !== 'mouse' || !index.starts.length) return;
    const panel = event.currentTarget;
    const bounds = panel.getBoundingClientRect();
    if (event.clientX >= bounds.left + panel.clientWidth || event.clientY >= bounds.top + panel.clientHeight) return;
    event.preventDefault();
    setKeyboardCaret(false);
    panel.focus({ preventScroll: true });
    window.getSelection()?.removeAllRanges();
    const point = positionAt(event.clientX, event.clientY);
    const anchor = event.shiftKey && selectionRef.current ? selectionRef.current.anchor : point;
    select({ anchor, focus: point });
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    setDragging(true);
    panel.setPointerCapture(event.pointerId);
  }

  useEffect(() => {
    if (!active || !dragging) return;
    let frame = 0;
    const tick = () => {
      const pointer = drag.current;
      const panel = viewport.current;
      if (pointer && panel) {
        const bounds = panel.getBoundingClientRect();
        const vertical = pointer.y < bounds.top + 16 ? pointer.y - bounds.top - 16
          : pointer.y > bounds.top + panel.clientHeight - 16 ? pointer.y - bounds.top - panel.clientHeight + 16 : 0;
        const horizontal = pointer.x < bounds.left ? pointer.x - bounds.left : pointer.x > bounds.left + panel.clientWidth ? pointer.x - bounds.left - panel.clientWidth : 0;
        if (vertical || horizontal) {
          panel.scrollBy(Math.max(-40, Math.min(40, horizontal)), Math.max(-40, Math.min(40, vertical)));
          extend(pointer.x, Math.max(bounds.top + 1, Math.min(bounds.top + panel.clientHeight - 1, pointer.y)));
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); drag.current = null; };
  }, [active, diff, index, dragging]);

  useEffect(() => { select(null); setCaret({ row: 0, column: 0 }); setKeyboardCaret(false); }, [diff]);
  useLayoutEffect(() => {
    if (!active || !keyboardCaret) return;
    const panel = viewport.current;
    if (!panel) return;
    const top = caret.row * diffRowHeight + 4;
    if (top < panel.scrollTop) panel.scrollTop = top;
    else if (top + diffRowHeight > panel.scrollTop + panel.clientHeight) panel.scrollTop = top + diffRowHeight - panel.clientHeight;
    setScrollTop(panel.scrollTop);
    const marker = panel.querySelector<HTMLElement>('.diff-caret');
    if (marker) {
      const bounds = panel.getBoundingClientRect();
      const position = marker.getBoundingClientRect();
      if (position.left < bounds.left + 15) panel.scrollLeft -= bounds.left + 15 - position.left;
      else if (position.right > bounds.left + panel.clientWidth - 15) panel.scrollLeft += position.right - bounds.left - panel.clientWidth + 15;
    }
  }, [active, caret, keyboardCaret, first, last]);
  useLayoutEffect(() => {
    if (active && drag.current) extend(drag.current.x, drag.current.y);
  }, [active, scrollTop]);
  const ordered = selection ? orderedDiffSelection(selection) : null;
  return <div ref={root} className="diff-content-root">{searchOpen && <SearchBar label={`查找${label}`} query={query} onQuery={setQuery}
    onClose={closeSearch} count={`${matches.length ? matchIndex + 1 : 0} / ${matches.length}`}
    onNext={backward => revealMatch((matchIndex + (backward ? matches.length - 1 : 1)) % matches.length)} />}
  <div ref={viewport} className="panel-scroll diff-scroll" tabIndex={0} aria-label={label}
    onPointerDown={begin}
    onClick={event => {
      if (event.detail >= 2 && index.starts.length) selectWord(positionAt(event.clientX, event.clientY), event.detail >= 3);
    }}
    onPointerMove={event => {
      if (!drag.current || drag.current.pointerId !== event.pointerId) return;
      drag.current.x = event.clientX;
      drag.current.y = event.clientY;
      extend(event.clientX, event.clientY);
    }}
    onPointerUp={event => {
      if (drag.current?.pointerId !== event.pointerId) return;
      drag.current = null;
      setDragging(false);
      event.currentTarget.releasePointerCapture(event.pointerId);
    }}
    onPointerCancel={() => { drag.current = null; setDragging(false); }}
    onLostPointerCapture={() => { drag.current = null; setDragging(false); }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.altKey) return;
      if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey) {
        const action = event.shiftKey ? onReturn : onForward;
        if (action) { event.preventDefault(); action(); }
        return;
      }
      const command = event.metaKey && !event.ctrlKey && !event.shiftKey;
      if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        event.preventDefault();
        const current = selectionRef.current;
        if (current && (current.anchor.row !== current.focus.row || current.anchor.column !== current.focus.column)) select(null);
        else onReturn?.();
        return;
      }
      if (command && event.key.toLowerCase() === 'a' && index.starts.length) {
        event.preventDefault();
        const row = index.starts.length - 1;
        select({ anchor: { row: 0, column: 0 }, focus: { row, column: indexedDiffLine(diff.text, index.starts[row]).text.length } });
        return;
      }
      if (command && event.key.toLowerCase() === 'c' && selectionRef.current && navigator.clipboard?.writeText) {
        event.preventDefault();
        void navigator.clipboard.writeText(selectedDiffText(diff.text, index.starts, selectionRef.current));
        return;
      }
      if (event.ctrlKey || event.metaKey && event.key !== 'Home' && event.key !== 'End') return;
      const current = selectionRef.current?.focus ?? caret;
      const next = moveDiffCaret(diff.text, index.starts, current, event.key,
        Math.max(1, Math.floor(size.height / diffRowHeight)), event.metaKey);
      if (!next) return;
      event.preventDefault();
      setKeyboardCaret(true);
      setCaret(next);
      select(event.shiftKey ? { anchor: selectionRef.current?.anchor ?? current, focus: next } : null);
    }}
    onCopy={event => {
      if (!selectionRef.current) return;
      event.preventDefault();
      event.clipboardData.setData('text/plain', selectedDiffText(diff.text, index.starts, selectionRef.current));
    }}
    onScroll={event => {
      setScrollTop(event.currentTarget.scrollTop);
      if (drag.current) extend(drag.current.x, drag.current.y);
    }}>
    {!index.starts.length ? <div className="panel-message">{message}</div>
      : <pre className="unified-diff mono virtual-diff" style={{ minWidth: `max(100%, calc(${index.columns}ch + 27px))` }}>
        <span aria-hidden="true" className="diff-spacer" style={{ height: first * diffRowHeight }} />
        {index.starts.slice(first, last).map((start, offset) => {
          const line = indexedDiffLine(diff.text, start);
          const row = first + offset;
          const from = ordered && row >= ordered[0].row && row <= ordered[1].row ? row === ordered[0].row ? ordered[0].column : 0 : 0;
          const to = ordered && row >= ordered[0].row && row <= ordered[1].row ? row === ordered[1].row ? ordered[1].column : line.text.length : 0;
          const cursor = keyboardCaret && caret.row === row ? caret.column : -1;
          const boundaries = [...new Set([0, from, to, line.text.length, ...(cursor >= 0 ? [cursor] : [])])].sort((a, b) => a - b);
          return <code className={`diff-line diff-${line.tone}`} data-diff-row={row} key={start}>
            {boundaries.map((column, part) => <span key={column}>
              {cursor === column && <span className="diff-caret" aria-hidden="true" />}
              {column >= from && column < to
                ? <mark className="diff-text-selection">{line.text.slice(column, boundaries[part + 1] ?? column)}</mark>
                : line.text.slice(column, boundaries[part + 1] ?? column)}
            </span>)}{'\n'}
          </code>;
        })}
        <span aria-hidden="true" className="diff-spacer" style={{ height: (index.starts.length - last) * diffRowHeight }} />
      </pre>}
  </div></div>;
}
