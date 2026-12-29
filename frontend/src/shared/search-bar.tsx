import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import './search-bar.css';

export type SearchBarProps = {
  label: string;
  query: string;
  onQuery: (query: string) => void;
  onClose: () => void;
  count?: string;
  onNext?: (backward: boolean) => void;
  busy?: boolean;
  showClose?: boolean;
  children?: ReactNode;
};

export function SearchBar({ label, query, onQuery, onClose, count, onNext, busy = false, showClose = true, children }: SearchBarProps) {
  const input = useRef<HTMLInputElement>(null);
  const description = useId();
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); input.current?.select(); }, []);
  return <section className="content-search" aria-label={label} data-content-search="true" aria-busy={busy} onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key.toLowerCase() === 'f' && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      event.preventDefault(); event.stopPropagation(); input.current?.focus(); input.current?.select(); return;
    }
    if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      event.preventDefault(); event.stopPropagation(); onClose(); return;
    }
    if (event.target === input.current && event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault(); event.stopPropagation(); if (!busy) onNext?.(event.shiftKey);
    }
  }}>
    <div className="content-search-row">
      <input ref={input} className="operation-input" type="search" aria-label={label} aria-describedby={description}
        placeholder={label} value={query} onChange={event => onQuery(event.currentTarget.value)} spellCheck={false} />
      <span id={description} className="content-search-count" role="status">{busy ? '查找中…' : count ?? '输入文字查找'}</span>
      {onNext && <>
        <button type="button" className="operation-button" aria-label={`上一个${label}结果`} disabled={busy || !query} onClick={() => onNext(true)}>↑</button>
        <button type="button" className="operation-button" aria-label={`下一个${label}结果`} disabled={busy || !query} onClick={() => onNext(false)}>↓</button>
      </>}
      {showClose && <button type="button" className="operation-button" aria-label={`关闭${label}`} onClick={onClose}>关闭</button>}
    </div>
    {children}
  </section>;
}
