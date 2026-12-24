import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { FileDiff } from './diff';
import { useElementSize } from './element-size';
import { diffRowHeight, indexedDiffLine, indexDiff, diffRange, orderedDiffSelection, selectedDiffText } from './diff-virtualization';
import type { DiffPosition, DiffSelection } from './diff-virtualization';
import './diff-content.css';

export function VirtualDiff({ diff, label = '统一差异内容' }: { diff: FileDiff; label?: string }) {
  const [viewport, size] = useElementSize();
  const [scrollTop, setScrollTop] = useState(0);
  const [selection, setSelection] = useState<DiffSelection | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const index = useMemo(() => indexDiff(diff.kind === 'text' ? diff.text : ''), [diff]);
  const { first, last } = diffRange(index.starts.length, Math.max(0, scrollTop - 4), size.height, diffRowHeight);
  const message = diff.kind === 'binary' ? '二进制文件' : diff.kind === 'tooLarge' ? '差异过大' : '无文本差异';

  function select(next: DiffSelection | null) {
    selectionRef.current = next;
    setSelection(next);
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
    if (!dragging) return;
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
  }, [diff, index, dragging]);

  useEffect(() => { select(null); }, [diff]);
  useLayoutEffect(() => {
    if (drag.current) extend(drag.current.x, drag.current.y);
  }, [scrollTop]);
  const ordered = selection ? orderedDiffSelection(selection) : null;
  return <div ref={viewport} className="panel-scroll diff-scroll" tabIndex={0} aria-label={label}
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
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key.toLowerCase() === 'a' && index.starts.length) {
        event.preventDefault();
        const row = index.starts.length - 1;
        select({ anchor: { row: 0, column: 0 }, focus: { row, column: indexedDiffLine(diff.text, index.starts[row]).text.length } });
      }
      if (event.key.toLowerCase() === 'c' && selectionRef.current && navigator.clipboard?.writeText) {
        event.preventDefault();
        void navigator.clipboard.writeText(selectedDiffText(diff.text, index.starts, selectionRef.current));
      }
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
          return <code className={`diff-line diff-${line.tone}`} data-diff-row={row} key={start}>
            {line.text.slice(0, from)}{to > from && <mark className="diff-text-selection">{line.text.slice(from, to)}</mark>}{line.text.slice(to)}{'\n'}
          </code>;
        })}
        <span aria-hidden="true" className="diff-spacer" style={{ height: (index.starts.length - last) * diffRowHeight }} />
      </pre>}
  </div>;
}
