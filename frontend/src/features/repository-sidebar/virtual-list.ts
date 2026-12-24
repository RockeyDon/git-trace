import { useLayoutEffect, useRef, useState } from 'react';

export function virtualIndexes(count: number, top: number, height: number, rowHeight: number, pinned: number[] = []) {
  const first = Math.min(count, Math.max(0, Math.floor(top / rowHeight) - 8));
  const last = Math.min(count, Math.max(first, Math.ceil((top + height) / rowHeight) + 8));
  return [...new Set([...Array.from({ length: last - first }, (_, index) => first + index), ...pinned])]
    .filter(index => index >= 0 && index < count).sort((a, b) => a - b);
}

export function rowScrollTop(scrollTop: number, viewportHeight: number, listTop: number, index: number, rowHeight: number) {
  const top = listTop + index * rowHeight;
  if (top < scrollTop) return Math.max(0, top);
  if (top + rowHeight > scrollTop + viewportHeight) return Math.max(0, top + rowHeight - viewportHeight);
  return scrollTop;
}

export function useVirtualList(count: number, resetKey: string) {
  const list = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState({ top: 0, height: 0, rowHeight: 29 });
  const measureRef = useRef<() => void>(() => {});
  const previousReset = useRef(resetKey);
  useLayoutEffect(() => {
    const element = list.current;
    const viewport = element?.closest<HTMLElement>('.repository-sidebar-groups');
    if (!element || !viewport) return;
    const measure = () => {
      if (!element.getClientRects().length) return;
      const rowHeight = element.querySelector('.repository-ref-row')?.getBoundingClientRect().height || 29;
      const top = viewport.getBoundingClientRect().top - element.getBoundingClientRect().top;
      const height = viewport.clientHeight;
      setGeometry(previous => previous.top === top && previous.height === height && previous.rowHeight === rowHeight
        ? previous : { top, height, rowHeight });
    };
    measureRef.current = measure;
    viewport.scrollTop = Math.min(viewport.scrollTop, Math.max(0, viewport.scrollHeight - viewport.clientHeight));
    if (previousReset.current !== resetKey) {
      previousReset.current = resetKey;
      const offset = element.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop;
      if (offset < viewport.scrollTop) viewport.scrollTop = offset;
    }
    measure();
    viewport.addEventListener('scroll', measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    for (const group of viewport.children) observer.observe(group);
    return () => {
      viewport.removeEventListener('scroll', measure);
      observer.disconnect();
      measureRef.current = () => {};
    };
  }, [count, resetKey]);
  function reveal(index: number) {
    const element = list.current;
    const viewport = element?.closest<HTMLElement>('.repository-sidebar-groups');
    if (!element || !viewport || !element.getClientRects().length) return false;
    const listTop = element.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop;
    viewport.scrollTop = rowScrollTop(viewport.scrollTop, viewport.clientHeight, listTop, index, geometry.rowHeight);
    measureRef.current();
    return true;
  }
  return { list, ...geometry, reveal };
}
