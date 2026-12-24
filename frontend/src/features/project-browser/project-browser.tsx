import { useCallback, useEffect, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent, MouseEvent } from 'react';
import { listen } from '@tauri-apps/api/event';
import { ContextMenu, type ContextMenuEntry } from '../../shared/context-menu';
import { Icon } from '../../shared/icons';
import { IconButton } from '../../shared/icon-button';
import { LibraryDialog, type LibraryDialogState } from './library-dialog';
import { ancestors, canMove, childEntries, descendantCounts, firstEmptyPosition, loadLibrary, mutateLibrary, openProject,
  type Library, type LibraryEntry, type LibraryPosition } from './library';
import { LibraryIcon } from './library-icon';
import { WorktreeDialog, type WorktreeDialogState } from './worktree-dialog';
import { loadWorktreeStatuses, type WorktreeStatus } from './worktree';
import { ProjectDialog } from './project-dialog';
import './project-browser.css';
import { ThemeControl } from '../../theme/theme-control';

type Action = 'create' | 'add' | 'open' | 'rename' | 'delete' | 'worktree-create' | 'worktree-remove';
type Menu = { x: number; y: number; entry?: LibraryEntry; trigger: HTMLElement };
type DropTarget = { parentId: string | null; position?: LibraryPosition; entryId?: string };
const dragType = 'application/x-gittrace-library-entry';
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function ProjectBrowser() {
  const [library, setLibrary] = useState<Library | null>(null);
  const [parentId, setParentId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<LibraryDialogState | null>(null);
  const [worktreeDialog, setWorktreeDialog] = useState<WorktreeDialogState | null>(null);
  const [projectDialog, setProjectDialog] = useState<{ parentId: string | null; sourceId: string | null } | null>(null);
  const [statuses, setStatuses] = useState<Record<string, WorktreeStatus>>({});
  const [menu, setMenu] = useState<Menu | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | undefined>(undefined);
  const grid = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const request = useRef(0);
  const inFlight = useRef(false);
  const dragging = useRef<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const statusRequest = useRef(0);
  const restoreTarget = useRef<HTMLElement | null>(null);

  function focusTile(id?: string) {
    requestAnimationFrame(() => {
      const target = id ? Array.from(grid.current?.querySelectorAll<HTMLButtonElement>('[data-entry-id]') ?? [])
        .find(element => element.dataset.entryId === id) : restoreTarget.current;
      if (target?.isConnected) target.focus({ preventScroll: true });
      else grid.current?.focus({ preventScroll: true });
    });
  }

  function commit(result: Library, entryId?: string) {
    request.current++; setLibrary(result); void refreshStatuses(result); setError(null);
    const entry = result.entries.find(item => item.id === entryId);
    if (entry) { setParentId(entry.parentId); setSelected(entry.id); setFocusId(entry.id); }
    else { setSelected(null); setFocusId(null); }
    focusTile(entry?.id);
  }

  const refreshStatuses = useCallback(async (result: Library) => {
    const generation = ++statusRequest.current;
    const ids = result.entries.filter(entry => entry.kind === 'project').map(entry => entry.id);
    try {
      const values = ids.length ? await loadWorktreeStatuses(ids) : [];
      if (mounted.current && generation === statusRequest.current) setStatuses(Object.fromEntries(values.map(value => [value.id, value])));
    } catch (cause) {
      if (mounted.current && generation === statusRequest.current) setStatuses(Object.fromEntries(ids.map(id => [id,
        { id, branch: null, linked: false, error: message(cause) }])));
    }
  }, []);

  const refresh = useCallback(async () => {
    const generation = ++request.current;
    try {
      const result = await loadLibrary();
      if (!mounted.current || generation !== request.current) return;
      setLibrary(result);
      void refreshStatuses(result);
      setParentId(current => current && !result.entries.some(entry => entry.id === current && entry.kind === 'folder') ? null : current);
      setSelected(current => current && !result.entries.some(entry => entry.id === current) ? null : current);
      setError(null);
    } catch (cause) { if (mounted.current && generation === request.current) setError(message(cause)); }
  }, [refreshStatuses]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    let unlisten: (() => void) | undefined;
    void listen('project-library-changed', () => void refresh()).then(stop => {
      if (mounted.current) unlisten = stop;
      else stop();
    }).catch(cause => { if (mounted.current) setError(message(cause)); });
    const changed = () => void refresh();
    window.addEventListener('project-library-changed', changed);
    window.addEventListener('focus', changed);
    return () => {
      mounted.current = false; request.current++; statusRequest.current++; unlisten?.();
      window.removeEventListener('project-library-changed', changed); window.removeEventListener('focus', changed);
    };
  }, [refresh]);

  const entries = library ? childEntries(library, parentId) : [];
  const breadcrumbs = library ? ancestors(library, parentId) : [];
  const current = library?.entries.find(entry => entry.id === parentId);
  const selectedEntry = entries.find(entry => entry.id === selected);

  function navigate(id: string | null) {
    setParentId(id); setSelected(null); setFocusId(null); setMenu(null); setDropTarget(undefined);
    grid.current?.focus();
  }

  async function run(command: string, args: Record<string, unknown>, closeDialog = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(null); setDialogError(null);
    request.current++;
    try {
      const result = await mutateLibrary(command, args);
      if (!mounted.current) return;
      if (result) {
        setLibrary(result);
        void refreshStatuses(result);
        setSelected(id => result.entries.some(entry => entry.id === id) ? id : null);
        setParentId(id => id && !result.entries.some(entry => entry.id === id && entry.kind === 'folder') ? null : id);
      }
      if (closeDialog) {
        const id = command === 'library_create_folder' ? result?.entries.find(entry => !library?.entries.some(old => old.id === entry.id))?.id
          : command === 'library_rename' ? args.id as string : undefined;
        setDialog(null);
        if (result) commit(result, id);
      }
    } catch (cause) {
      if (!mounted.current) return;
      const duplicate = command === 'library_add_project' && /^PROJECT_ALREADY_ADDED:([^:]+):([\s\S]*)$/.exec(message(cause));
      if (duplicate) {
        try {
          const result = await loadLibrary();
          if (!mounted.current) return;
          const entry = result.entries.find(entry => entry.id === duplicate[1] && entry.kind === 'project');
          if (!entry) throw new Error('项目库未返回已添加的项目。');
          setLibrary(result); setParentId(entry.parentId); setSelected(entry.id); setFocusId(entry.id); setDialog(null); setError(duplicate[2]);
        } catch (loadError) { if (mounted.current) setDialogError(message(loadError)); }
      } else (closeDialog ? setDialogError : setError)(message(cause));
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function open(entry: LibraryEntry) {
    if (inFlight.current) return;
    if (entry.kind === 'folder') { navigate(entry.id); return; }
    inFlight.current = true; setBusy(true); setError(null);
    try { await openProject(entry.id); }
    catch (cause) { if (mounted.current) setError(message(cause)); }
    finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  }

  function choose(action: Action, entry = menu?.entry) {
    restoreTarget.current = menu?.trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const source = entry?.kind === 'project' ? entry : selectedEntry?.kind === 'project' ? selectedEntry : undefined;
    setMenu(null);
    if (busy) return;
    if (action === 'open' && entry) { void open(entry); return; }
    if ((action === 'worktree-create' || action === 'worktree-remove') && entry?.kind === 'project') {
      setWorktreeDialog({ kind: action, entry }); return;
    }
    setDialogError(null);
    if (action === 'add') setProjectDialog({ parentId, sourceId: source?.id ?? null });
    else if (action === 'create') setDialog({ kind: action });
    else if (entry && (action === 'rename' || action === 'delete')) setDialog({ kind: action, entry });
  }

  function showMenu(event: MouseEvent<HTMLElement>, entry?: LibraryEntry) {
    event.preventDefault(); event.stopPropagation();
    if (entry) { setSelected(entry.id); setFocusId(entry.id); }
    else { setSelected(null); setFocusId(null); }
    setMenu({ x: event.clientX, y: event.clientY, entry, trigger: event.currentTarget });
  }

  function focusEntry(index: number) {
    const entry = entries[Math.max(0, Math.min(entries.length - 1, index))];
    if (!entry) return;
    setSelected(entry.id); setFocusId(entry.id);
    grid.current?.querySelector<HTMLButtonElement>(`[data-entry-index="${entries.indexOf(entry)}"]`)?.focus();
  }

  function focusDirection(direction: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight') {
    const source = entries.find(entry => entry.id === (focusId ?? selected));
    if (!source) { focusEntry(0); return; }
    const candidates = entries.filter(entry => {
      const dx = entry.position.column - source.position.column;
      const dy = entry.position.row - source.position.row;
      return direction === 'ArrowRight' ? dx > 0 : direction === 'ArrowLeft' ? dx < 0 : direction === 'ArrowDown' ? dy > 0 : dy < 0;
    }).sort((a, b) => {
      const aPrimary = direction === 'ArrowRight' || direction === 'ArrowLeft'
        ? Math.abs(a.position.column - source.position.column) : Math.abs(a.position.row - source.position.row);
      const bPrimary = direction === 'ArrowRight' || direction === 'ArrowLeft'
        ? Math.abs(b.position.column - source.position.column) : Math.abs(b.position.row - source.position.row);
      const aSecondary = direction === 'ArrowRight' || direction === 'ArrowLeft'
        ? Math.abs(a.position.row - source.position.row) : Math.abs(a.position.column - source.position.column);
      const bSecondary = direction === 'ArrowRight' || direction === 'ArrowLeft'
        ? Math.abs(b.position.row - source.position.row) : Math.abs(b.position.column - source.position.column);
      return aPrimary - bPrimary || aSecondary - bSecondary || a.id.localeCompare(b.id);
    });
    if (candidates[0]) focusEntry(entries.indexOf(candidates[0]));
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (dialog || projectDialog || worktreeDialog || menu || busy) return;
    const index = entries.findIndex(entry => entry.id === (focusId ?? selected));
    if (event.key === 'Enter' && selectedEntry) { event.preventDefault(); void open(selectedEntry); return; }
    if (event.key === 'F2' && selectedEntry) { event.preventDefault(); choose('rename', selectedEntry); return; }
    if (event.key === 'Delete' && selectedEntry) { event.preventDefault(); choose('delete', selectedEntry); return; }
    if (event.key === 'Escape') { setSelected(null); return; }
    if (event.key === 'Backspace' || (event.altKey && event.key === 'ArrowUp')) {
      event.preventDefault(); navigate(current?.parentId ?? null); return;
    }
    if (event.shiftKey && event.key === 'F10') {
      event.preventDefault();
      const target = selectedEntry ? grid.current?.querySelector<HTMLElement>(`[data-entry-index="${index}"]`) : grid.current;
      if (target) { const rect = target.getBoundingClientRect(); setMenu({ x: rect.left + 8, y: rect.top + 8, entry: selectedEntry, trigger: target }); }
      return;
    }
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); focusDirection(event.key);
    }
    else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); focusEntry(event.key === 'Home' ? 0 : entries.length - 1); }
  }

  function acceptDrag(event: DragEvent<HTMLElement>, target: DropTarget) {
    if (!library || busy || !event.dataTransfer.types.includes(dragType) || !dragging.current
      || !canMove(library, dragging.current, target.parentId, target.position)) {
      setDropTarget(undefined);
      return;
    }
    event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; setDropTarget(target);
  }

  function drop(event: DragEvent<HTMLElement>, target: DropTarget) {
    event.preventDefault(); event.stopPropagation(); setDropTarget(undefined);
    if (!library || busy) return;
    const id = event.dataTransfer.getData(dragType);
    if (id && canMove(library, id, target.parentId, target.position)) {
      void run('library_move', { id, parentId: target.parentId, ...(target.position ? { position: target.position } : {}) });
    }
    dragging.current = null;
  }

  function blankPosition(event: DragEvent<HTMLElement>): LibraryPosition {
    const bounds = grid.current!.getBoundingClientRect();
    const x = event.clientX - bounds.left + grid.current!.scrollLeft - 22;
    const y = event.clientY - bounds.top + grid.current!.scrollTop - 22;
    return { column: Math.max(0, Math.floor(x / 132)), row: Math.max(0, Math.floor(y / 132)) };
  }

  const menuItems: ContextMenuEntry<Action>[] = menu?.entry ? [
    { action: 'open', label: '打开', disabled: busy },
    ...(menu.entry.kind === 'project' ? [{ action: 'worktree-create' as const, label: '创建 worktree', disabled: busy }] : []),
    { action: 'rename', label: '重命名', disabled: busy },
    { action: 'delete', label: menu.entry.kind === 'folder' ? '移除文件夹' : '从项目列表移除', danger: true, disabled: busy },
    ...(menu.entry.kind === 'project' && statuses[menu.entry.id]?.linked
      ? [{ action: 'worktree-remove' as const, label: '删除 worktree', danger: true, disabled: busy }] : []),
  ] : [{ action: 'create', label: '新建文件夹', disabled: busy }, { action: 'add', label: '新建项目', disabled: busy }];

  const previewPosition = dropTarget?.parentId === parentId ? dropTarget.position : undefined;
  const gridColumns = Math.max(1, ...entries.map(entry => entry.position.column + 1), (previewPosition?.column ?? 0) + 1);
  const gridRows = Math.max(1, ...entries.map(entry => entry.position.row + 1), (previewPosition?.row ?? 0) + 1);
  return <main className="project-browser" aria-label="项目库">
    <header className="project-browser-toolbar">
      <nav className="project-breadcrumbs" aria-label="当前位置" title={['项目', ...breadcrumbs.map(entry => entry.name)].join(' / ')}>
        <span className="project-path-icon"><Icon name="folder" /></span>
        {[{ id: null, name: '项目' }, ...breadcrumbs].map((entry, index) => <span key={entry.id ?? 'root'}>
          {index > 0 && <Icon name="chevronRight" />}
          <button type="button" aria-current={entry.id === parentId ? 'page' : undefined} onClick={() => navigate(entry.id)}
            onDragOver={event => { if (library) acceptDrag(event, { parentId: entry.id,
              position: firstEmptyPosition(library, entry.id) }); }}
            onDrop={event => { if (library) drop(event, { parentId: entry.id,
              position: firstEmptyPosition(library, entry.id) }); }}
            data-drop={dropTarget?.parentId === entry.id || undefined}>{entry.name}</button>
        </span>)}
      </nav>
      <div className="project-browser-actions">
        <IconButton icon="arrowUp" label="上一级" disabled={parentId === null || busy} onClick={() => navigate(current?.parentId ?? null)}
          data-drop={parentId !== null && dropTarget?.parentId === (current?.parentId ?? null) || undefined}
          onDragOver={event => { if (library && parentId !== null) acceptDrag(event, { parentId: current?.parentId ?? null,
            position: firstEmptyPosition(library, current?.parentId ?? null) }); }}
          onDrop={event => { if (library && parentId !== null) drop(event, { parentId: current?.parentId ?? null,
            position: firstEmptyPosition(library, current?.parentId ?? null) }); }} />
        <IconButton icon="folderPlus" label="新建文件夹" disabled={busy || !library} onClick={() => choose('create')} />
        <IconButton icon="repository" label="新建项目" disabled={busy || !library} onClick={() => choose('add')} />
        <ThemeControl />
      </div>
    </header>
    {error && <div className="project-browser-error" role="alert"><span>{error}</span>
      <button type="button" onClick={() => void refresh()} disabled={busy}>重新读取</button></div>}
    <div ref={grid} className="project-browser-grid" role="grid" aria-label={current?.name ?? '项目'} aria-busy={busy || (!library && !error)}
      style={{ gridTemplateColumns: `repeat(${gridColumns}, 120px)`, gridTemplateRows: `repeat(${gridRows}, 120px)` }}
      tabIndex={0} onKeyDown={keyDown} onContextMenu={event => showMenu(event)}
      data-drop={dropTarget?.parentId === parentId && !dropTarget.entryId || undefined}
      onClick={event => { if (event.target === event.currentTarget) { setSelected(null); setFocusId(null); } }}
      onDoubleClick={event => { if (event.target === event.currentTarget && parentId !== null) navigate(current?.parentId ?? null); }}
      onDragOver={event => { if (library) { const position = blankPosition(event); acceptDrag(event, { parentId, position }); } }}
      onDrop={event => { if (library) { const position = blankPosition(event); drop(event, { parentId, position }); } }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(undefined); }}>
      {!library && !error && <p className="project-browser-empty" role="status">正在读取项目…</p>}
      {library && entries.length === 0 && <p className="project-browser-empty">此文件夹为空</p>}
      {dropTarget?.parentId === parentId && dropTarget.position && <div className="project-grid-drop-preview"
        style={{ gridColumn: dropTarget.position.column + 1, gridRow: dropTarget.position.row + 1 }} aria-hidden="true" />}
      {entries.map((entry, index) => <div key={entry.id} role="row" className="project-tile-row"
        style={{ gridColumn: entry.position.column + 1, gridRow: entry.position.row + 1 }}><div role="gridcell">
        <button type="button" className="project-tile" data-entry-index={index} data-entry-id={entry.id} data-kind={entry.kind} aria-pressed={selected === entry.id}
          data-drop={dropTarget?.entryId === entry.id || undefined} title={entry.kind === 'project'
            ? [entry.name, entry.path, statuses[entry.id]?.branch, statuses[entry.id]?.linked ? '关联 worktree' : '', statuses[entry.id]?.error]
              .filter(Boolean).join('\n') : entry.name}
          tabIndex={focusId === entry.id || (!focusId && index === 0) ? 0 : -1} draggable={!busy}
          onClick={event => { event.stopPropagation(); setSelected(entry.id); setFocusId(entry.id); }}
          onDoubleClick={event => { event.stopPropagation(); void open(entry); }} onContextMenu={event => showMenu(event, entry)}
          onDragStart={event => { dragging.current = entry.id; event.dataTransfer.setData(dragType, entry.id); event.dataTransfer.effectAllowed = 'move'; }}
          onDragEnd={() => { dragging.current = null; setDropTarget(undefined); }}
          onDragOver={event => { event.stopPropagation(); if (entry.kind === 'folder' && library) acceptDrag(event,
            { parentId: entry.id, position: firstEmptyPosition(library, entry.id), entryId: entry.id });
            else setDropTarget(undefined); }}
          onDrop={event => { if (entry.kind === 'folder' && library) drop(event,
            { parentId: entry.id, position: firstEmptyPosition(library, entry.id), entryId: entry.id });
            else { event.stopPropagation(); setDropTarget(undefined); } }}>
          <LibraryIcon kind={entry.kind} /><span className="project-tile-name">{entry.name}</span>
          {entry.kind === 'project' && statuses[entry.id] && <span className="project-tile-status" data-error={!!statuses[entry.id].error || undefined}>
            {statuses[entry.id].error ? '无法读取仓库' : `${statuses[entry.id].linked ? 'worktree · ' : ''}${statuses[entry.id].branch ?? '尚无提交'}`}</span>}
        </button>
      </div></div>)}
    </div>
    {menu && <ContextMenu x={menu.x} y={menu.y} label={menu.entry ? `操作：${menu.entry.name}` : '项目库操作'} trigger={menu.trigger}
      items={menuItems} onChoose={choose} onClose={restore => { setMenu(null); if (restore) menu.trigger.focus(); }} />}
    {dialog && <LibraryDialog key={`${dialog.kind}-${dialog.entry?.id ?? ''}`} state={dialog} busy={busy} error={dialogError}
      counts={library && dialog.entry?.kind === 'folder' ? descendantCounts(library, dialog.entry.id) : undefined}
      onClose={() => { if (!busy) { setDialog(null); setDialogError(null); focusTile(); } }}
      onSubmit={name => { if (dialog.kind === 'create') void run('library_create_folder', { parentId, name }, true);
        else void run(dialog.kind === 'rename' ? 'library_rename' : 'library_delete', { id: dialog.entry!.id, ...(dialog.kind === 'rename' ? { name } : {}) }, true); }} />}
    {projectDialog && <ProjectDialog parentId={projectDialog.parentId} sourceId={projectDialog.sourceId}
      onClose={() => { setProjectDialog(null); focusTile(); }}
      onCommit={(result, entryId) => { setProjectDialog(null); commit(result, entryId); }}
      onDuplicate={(id, detail) => { void (async () => {
        try { const result = await loadLibrary(); if (!mounted.current) return; setProjectDialog(null); commit(result, id); setError(detail); }
        catch (cause) { if (mounted.current) setError(message(cause)); }
      })(); }} />}
    {worktreeDialog && <WorktreeDialog key={`${worktreeDialog.kind}-${worktreeDialog.entry.id}`} state={worktreeDialog}
      onClose={() => { setWorktreeDialog(null); focusTile(); }}
      onCommit={(result, entryId) => {
        setWorktreeDialog(null); commit(result, entryId);
      }} />}
  </main>;
}
