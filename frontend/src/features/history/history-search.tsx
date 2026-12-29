import { useEffect, useRef, useState } from 'react';
import { useProjectInvoke } from '../../shared/project-scope';
import { SearchBar } from '../../shared/search-bar';
import type { CommitEntry, HistoryCursor, HistoryStore } from './history';

type SearchPage = { matches: CommitEntry[]; nextPosition: number | null; scanned: number };
type SearchResult = { matches: CommitEntry[]; nextPosition: number | null; scanned: number };
export type HistorySearchMarks = { query: string; oids: readonly string[] };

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

export function HistorySearch({ snapshot, store, onClose, onMarksChange }: {
  snapshot: HistoryCursor; store: HistoryStore; onClose: () => void;
  onMarksChange: (marks: HistorySearchMarks | null) => void;
}) {
  const invoke = useProjectInvoke();
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<SearchResult | null>(null);
  const [active, setActive] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);

  async function load(position: number, fresh = false): Promise<SearchPage | null> {
    const token = ++generation.current;
    setBusy(true); setError('');
    try {
      const value = await invoke<unknown>('search_history', { snapshot, query: query.trim(), position });
      if (token !== generation.current) return null;
      const data = validateSearchPage(value, position);
      setResult(previous => {
        if (fresh || !previous) return { matches: data.matches, scanned: data.scanned, nextPosition: data.nextPosition };
        const seen = new Set(previous.matches.map(match => match.oid));
        return {
          matches: [...previous.matches, ...data.matches.filter(match => !seen.has(match.oid))],
          scanned: previous.scanned + data.scanned,
          nextPosition: data.nextPosition,
        };
      });
      if (fresh) setActive(-1);
      return data;
    } catch (failure) {
      if (token === generation.current) setError(String(failure));
      return null;
    } finally {
      if (token === generation.current) setBusy(false);
    }
  }

  useEffect(() => {
    generation.current++;
    setResult(null); setActive(-1); setError(''); setBusy(false);
    if (!query.trim()) return;
    const timer = setTimeout(() => void load(0, true), 200);
    return () => { clearTimeout(timer); generation.current++; };
  }, [query, snapshot]);

  useEffect(() => {
    const needle = query.trim();
    onMarksChange(needle ? { query: needle, oids: result?.matches.map(match => match.oid) ?? [] } : null);
  }, [query, result, onMarksChange]);
  useEffect(() => () => onMarksChange(null), [onMarksChange]);

  async function locate(match: CommitEntry, index: number) {
    setActive(index);
    const token = generation.current;
    try {
      if (!await store.locateCommit(match.oid) && token === generation.current) setError('在当前历史范围中找不到该提交');
    } catch (failure) {
      if (token === generation.current) setError(String(failure));
    }
  }

  async function step(backward: boolean) {
    if (busy || !result) return;
    const length = result.matches.length;
    if (!length) {
      if (backward || result.nextPosition === null) return;
      const data = await load(result.nextPosition);
      if (data?.matches.length) await locate(data.matches[0], 0);
      return;
    }
    if (!backward && active >= 0 && active + 1 >= length && result.nextPosition !== null) {
      const data = await load(result.nextPosition);
      if (data?.matches.length) await locate(data.matches[0], length);
      return;
    }
    const index = active < 0 ? backward ? length - 1 : 0 : (active + (backward ? length - 1 : 1)) % length;
    await locate(result.matches[index], index);
  }

  return <section className="history-search" aria-label="查找提交" onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.target instanceof HTMLInputElement && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      void step(event.key === 'ArrowUp');
    }
  }}>
    <SearchBar label="查找提交" query={query} onQuery={setQuery} onClose={onClose} busy={busy} showClose={false}
      count={result ? result.matches.length ? `${result.matches.length} 条匹配 · 已扫描 ${result.scanned} 条` : `未找到匹配 · 已扫描 ${result.scanned} 条` : ''}
      onNext={backward => void step(backward)} />
    {error && <p role="alert">{error}</p>}
    {result?.nextPosition !== null && result && <div className="history-search-continue">
      <button type="button" className="operation-button" disabled={busy} onClick={() => void load(result.nextPosition!)}>继续查找</button>
    </div>}
  </section>;
}
