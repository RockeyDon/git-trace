import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { SearchBar } from '../../shared/search-bar';
import type { CommitEntry, HistoryCursor, HistoryStore } from './history';

type SearchPage = { matches: CommitEntry[]; nextPosition: number | null; scanned: number };

export function validateSearchPage(value: unknown, position: number): SearchPage {
  if (!value || typeof value !== 'object') throw new Error('历史搜索返回格式无效');
  const data = value as SearchPage;
  if (!Array.isArray(data.matches) || data.matches.length > 30 || !Number.isSafeInteger(data.scanned) || data.scanned < 0 || data.scanned > 300
    || data.nextPosition !== null && (!Number.isSafeInteger(data.nextPosition) || data.nextPosition <= position)
    || data.matches.some(match => !match || typeof match.oid !== 'string' || !/^[a-f0-9]{40,64}$/.test(match.oid) || typeof match.subject !== 'string'
      || typeof match.author !== 'string' || !Array.isArray(match.parents) || match.parents.some(parent => typeof parent !== 'string' || !/^[a-f0-9]{40,64}$/.test(parent))
      || typeof match.date !== 'string')) throw new Error('历史搜索返回格式无效');
  return data;
}

export function HistorySearch({ snapshot, store, onClose }: { snapshot: HistoryCursor; store: HistoryStore; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [pages, setPages] = useState<{ position: number; data: SearchPage }[]>([]);
  const [page, setPage] = useState(0);
  const [active, setActive] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const current = pages[page];
  async function load(position: number, fresh = false) {
    const token = ++generation.current;
    setBusy(true); setError('');
    try {
      const result = await invoke<unknown>('search_history', { snapshot, query: query.trim(), position });
      if (token !== generation.current) return;
      const data = validateSearchPage(result, position);
      const retained = fresh ? [] : pages.slice(Math.max(0, page - 1), page + 1);
      setPages([...retained, { position, data }]); setPage(retained.length); setActive(-1);
    } catch (failure) { if (token === generation.current) setError(String(failure)); }
    finally { if (token === generation.current) setBusy(false); }
  }
  useEffect(() => {
    generation.current++; setPages([]); setPage(0); setActive(-1);
    if (!query.trim()) { setBusy(false); return; }
    const timer = setTimeout(() => void load(0, true), 200);
    return () => { clearTimeout(timer); generation.current++; };
  }, [query, snapshot]);
  async function choose(index: number) {
    const match = current?.data.matches[index];
    if (!match) return;
    setActive(index);
    const token = generation.current;
    try { if (!await store.locateCommit(match.oid) && token === generation.current) setError('在当前历史范围中找不到该提交'); }
    catch (failure) { if (token === generation.current) setError(String(failure)); }
  }
  return <section className="history-search" aria-label="查找提交" onKeyDown={event => {
    if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.nativeEvent.isComposing
      && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const length = current?.data.matches.length ?? 0;
      if (length) {
        const index = (active + (event.key === 'ArrowDown' ? 1 : length - 1) + length) % length;
        setActive(index); event.currentTarget.querySelector<HTMLElement>(`[data-search-result="${index}"]`)?.focus();
      }
    }
  }}>
    <SearchBar label="查找提交" query={query} onQuery={setQuery} onClose={onClose} busy={busy}
      count={current ? `本页 ${current.data.matches.length} 条 · 本批扫描 ${current.data.scanned} 条` : ''}
      onNext={backward => {
        const length = current?.data.matches.length ?? 0;
        if (length) void choose((active + (backward ? length - 1 : 1) + length) % length);
      }} />
    <p>在当前分支筛选范围内按提交 ID、作者和说明搜索。</p>
    {error && <p role="alert">{error}</p>}
    <ul>{current?.data.matches.map((match, index) => <li key={match.oid}>
      <button type="button" data-search-result={index} aria-current={active === index || undefined} onClick={() => void choose(index)}>
        {match.subject} · {match.author} · {match.oid.slice(0, 8)}
      </button>
    </li>)}</ul>
    {page > 0 && <button type="button" disabled={busy} onClick={() => { setPage(value => value - 1); setActive(-1); }}>上一页结果</button>}
    {page < pages.length - 1 && <button type="button" disabled={busy} onClick={() => { setPage(value => value + 1); setActive(-1); }}>下一页结果</button>}
    {current?.data.nextPosition !== null && current && page === pages.length - 1
      && <button type="button" disabled={busy} onClick={() => void load(current.data.nextPosition!)}>继续查找</button>}
  </section>;
}
