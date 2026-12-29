import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useElementSize } from '../../shared/element-size';
import { setTerminalDrag } from '../../shared/terminal-drag';
import type { ChangedFile } from './history';
import { fileRowHeight, inspectionRange, nextFileIndex } from './inspection-virtualization';
import { shortcutAria, useShortcut } from '../../shared/shortcuts';
import { SearchBar } from '../../shared/search-bar';
import { focusHistoryPart } from './navigation';

const fileStatus: Record<string, { label: string; tone: string }> = {
  A: { label: '新增', tone: 'added' }, M: { label: '修改', tone: 'modified' }, D: { label: '删除', tone: 'deleted' },
  R: { label: '重命名', tone: 'renamed' }, C: { label: '复制', tone: 'renamed' }, T: { label: '类型变更', tone: 'modified' },
  U: { label: '未合并', tone: 'deleted' },
};

export function filePath(file: ChangedFile) {
  return file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
}

export function CommitFiles({ files, selected, select, copyPath }: {
  files: ChangedFile[]; selected: number | null; select: (index: number) => void; copyPath?: (path: string) => void;
}) {
  const [viewport, size] = useElementSize();
  const [scrollTop, setScrollTop] = useState(0);
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const matchCursor = useRef(-1);
  useEffect(() => { matchCursor.current = -1; }, [query]);
  const matches = files.flatMap((file, index) => query && filePath(file).toLocaleLowerCase().includes(query.toLocaleLowerCase()) ? [index] : []);
  const searchRoot = useRef<HTMLDivElement>(null);
  const focusSelection = useRef(false);
  const currentSelection = useRef(selected);
  useShortcut('selection.copy', event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-file-index]') : null;
    if (!button || !viewport.current?.contains(button) || !copyPath) return false;
    const file = files[Number(button.dataset.fileIndex)];
    if (!file) return false;
    copyPath(file.path);
    return true;
  }, { scope: 'history', target: () => viewport.current });
  useShortcut('content.find', () => setSearchOpen(true), { scope: 'history', priority: 20, target: () => searchRoot.current });
  const closeSearch = () => { setSearchOpen(false); viewport.current?.querySelector<HTMLElement>('button[tabindex="0"]')?.focus(); };
  const findNext = (backward: boolean) => {
    if (!matches.length) return;
    matchCursor.current = (matchCursor.current + (backward ? matches.length - 1 : 1) + matches.length) % matches.length;
    const index = matches[matchCursor.current];
    currentSelection.current = index; select(index);
  };
  const { first, last } = inspectionRange(files.length, Math.max(0, scrollTop - 3), size.height, fileRowHeight);
  const indices = Array.from({ length: last - first }, (_, index) => first + index);
  if (focusedIndex !== null && focusedIndex < files.length && (focusedIndex < first || focusedIndex >= last)) indices.push(focusedIndex);
  indices.sort((a, b) => a - b);

  useLayoutEffect(() => {
    currentSelection.current = selected;
    const panel = viewport.current;
    if (!panel || selected === null || !panel.clientHeight) return;
    const top = 3 + selected * fileRowHeight;
    if (top < panel.scrollTop) panel.scrollTop = top;
    else if (top + fileRowHeight > panel.scrollTop + panel.clientHeight) panel.scrollTop = top + fileRowHeight - panel.clientHeight;
    setScrollTop(panel.scrollTop);
  }, [selected, viewport, size.height]);

  useLayoutEffect(() => {
    if (!focusSelection.current) return;
    const button = viewport.current?.querySelector<HTMLButtonElement>(`button[data-file-index="${selected}"]`);
    if (button) {
      button.focus({ preventScroll: true });
      focusSelection.current = false;
    }
  }, [selected, first, last, viewport]);

  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Tab') {
      event.preventDefault(); focusHistoryPart(viewport.current, event.shiftKey ? 'grid' : 'diff'); return;
    }
    if (event.shiftKey) return;
    if (event.key === 'Enter' || event.key === 'Escape') {
      event.preventDefault(); focusHistoryPart(viewport.current, event.key === 'Enter' ? 'diff' : 'grid'); return;
    }
    const index = nextFileIndex(event.key, currentSelection.current, files.length, size.height);
    if (index === null) return;
    event.preventDefault();
    focusSelection.current = true;
    if (index === currentSelection.current) {
      const panel = viewport.current;
      if (panel) {
        const top = 3 + index * fileRowHeight;
        if (top < panel.scrollTop || top + fileRowHeight > panel.scrollTop + panel.clientHeight) {
          panel.scrollTop = top;
          setScrollTop(panel.scrollTop);
        }
        const button = panel.querySelector<HTMLButtonElement>(`button[data-file-index="${index}"]`);
        if (button) {
          button.focus({ preventScroll: true });
          focusSelection.current = false;
        }
      }
      return;
    }
    currentSelection.current = index;
    select(index);
  }

  return <div ref={searchRoot} className="history-file-browser">{searchOpen && <SearchBar label="查找提交文件" query={query} onQuery={setQuery}
    onClose={closeSearch} onNext={findNext} count={`${matches.length} 个文件`} />}
  <div ref={viewport} className="panel-scroll commit-files-scroll" onScroll={event => setScrollTop(event.currentTarget.scrollTop)} onKeyDown={move}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusedIndex(null); }}
    tabIndex={selected !== null && selected >= first && selected < last ? -1 : 0} aria-label="提交变更文件">
    <ul className="file-list virtual-file-list" style={{ position: 'relative', height: files.length * fileRowHeight + 6 }}>
      {indices.map(index => {
        const entry = files[index];
        const code = entry.status.slice(0, 1);
        const status = fileStatus[code];
        const split = entry.path.lastIndexOf('/') + 1;
        return <li key={index} aria-setsize={files.length} aria-posinset={index + 1}
          style={{ position: 'absolute', top: 3 + index * fileRowHeight, left: 0, right: 0 }}>
          <button type="button" className="file-row" data-file-index={index} aria-pressed={index === selected} title={filePath(entry)}
            aria-keyshortcuts={shortcutAria('selection.copy')}
            onFocus={() => setFocusedIndex(index)}
            tabIndex={index === (selected ?? 0) ? 0 : -1} onClick={event => {
              event.currentTarget.focus({ preventScroll: true });
              currentSelection.current = index;
              select(index);
            }} draggable
            onDragStart={event => setTerminalDrag(event.dataTransfer, { kind: 'text', text: entry.path })}>
            <span className={`file-status status-${status?.tone ?? 'neutral'}`} aria-label={status?.label ?? entry.status}>{code}</span>
            <span className="file-name truncate"><span className="file-directory">{entry.path.slice(0, split)}</span>{entry.path.slice(split)}</span>
          </button>
        </li>;
      })}
    </ul>
  </div></div>;
}
