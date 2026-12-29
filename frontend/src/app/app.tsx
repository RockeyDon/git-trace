import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { HistoryWorkspace, useHistoryWorkspace } from '../features/history';
import { FileStatusPanel } from '../features/file-status/file-status-panel';
import { CommandPanel } from '../features/commands';
import { IconButton } from '../shared/icon-button';
import { useElementSize } from '../shared/element-size';
import { ResizeHandle } from '../shared/resize-handle';
import { RepositorySidebar } from '../features/repository-sidebar';
import { RepositoryOperationsProvider, RepositoryOperationBanner, useRepositoryOperations, type Target } from '../features/repository-operations';
import { useRepositoryEvents } from '../shared/repository-events';
import { useProjectScope, useProjectActive, useProjectInvoke } from '../shared/project-scope';
import { dividerWidth, panelMinimum, panelWidths, type PanelId, type PanelWeights } from './panel-layout';
import './dock.css';
import { ThemeControl } from '../theme/theme-control';
import { IdentityProvider } from '../identity/provider';
import { ShortcutHelpButton, useShortcut } from '../shared/shortcuts';
import { focusIdentity } from '../shared/shortcut-keys';

type Region = 'sidebar' | PanelId;
const regions: Region[] = ['sidebar', 'status', 'history', 'commands'];
const regionIds: Record<Region, string> = { sidebar: 'repository-sidebar', status: 'dock-file-status', history: 'dock-history', commands: 'dock-commands' };
const preferredFocus: Record<Region, string> = {
  sidebar: '[role="treeitem"][tabindex="0"], .repository-sidebar-group-toggle',
  status: 'button[data-status-part="file"][tabindex="0"], textarea',
  history: '[role="grid"]', commands: '.xterm-helper-textarea',
};
const canFocus = (element: HTMLElement | null | undefined): element is HTMLElement => Boolean(element?.isConnected
  && !element.closest('[inert], [hidden], :disabled') && element.getClientRects().length);
type FocusMemory = {
  element: HTMLElement; identity: [string, string][]; selection?: { start: number; end: number; direction: 'forward' | 'backward' | 'none' };
  scrollTop: number; scrollLeft: number;
};

function rememberFocus(element: HTMLElement): FocusMemory {
  const identity = focusIdentity(Object.fromEntries(Array.from(element.attributes, attribute => [attribute.name, attribute.value])));
  const text = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : null;
  const selection = text?.selectionStart !== null && text?.selectionStart !== undefined && text.selectionEnd !== null
    ? { start: text.selectionStart, end: text.selectionEnd, direction: text.selectionDirection ?? 'none' } : undefined;
  return { element, identity, selection, scrollTop: element.scrollTop, scrollLeft: element.scrollLeft };
}

function rememberedElement(root: HTMLElement, memory?: FocusMemory): HTMLElement | null {
  if (!memory) return null;
  if (canFocus(memory.element) && root.contains(memory.element)) return memory.element;
  const [first] = memory.identity;
  if (!first) return null;
  return Array.from(root.querySelectorAll<HTMLElement>(`[${first[0]}]`))
    .find(element => element.tagName === memory.element.tagName && element.getAttribute('role') === memory.element.getAttribute('role')
      && memory.identity.every(([name, value]) => element.getAttribute(name) === value) && canFocus(element)) ?? null;
}

function restoreMemory(element: HTMLElement, memory: FocusMemory) {
  element.focus({ preventScroll: true });
  if (memory.selection && (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
    element.setSelectionRange(memory.selection.start, memory.selection.end, memory.selection.direction);
  }
  element.scrollTop = memory.scrollTop;
  element.scrollLeft = memory.scrollLeft;
}

export function ProjectWorkspace({ project }: { project: { runtimeId: string; id?: string; name: string; path: string; error?: string } }) {
  const invoke = useProjectInvoke();
  const { repositoryChanged } = useRepositoryEvents();
  const openFile = (target: Target) => invoke<void>('open_worktree_file', { snapshotId: target.snapshotId, entryId: target.entryId });
  return <IdentityProvider><RepositoryOperationsProvider repository={project.path} onRefresh={repositoryChanged} onOpenFile={openFile}>
    <Workspace projectName={project.name} />
  </RepositoryOperationsProvider></IdentityProvider>;
}

function Workspace({ projectName }: { projectName: string }) {
  const scope = useProjectScope();
  const active = useProjectActive();
  const activeRef = useRef(active);
  activeRef.current = active;
  const { repositoryChanged } = useRepositoryEvents();
  const ids = Object.fromEntries(regions.map(region => [region, `${scope?.runtimeId ?? 'workspace'}-${regionIds[region]}`])) as Record<Region, string>;
  const ops = useRepositoryOperations();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(208);
  const [shell, shellSize] = useElementSize(active);
  const [statusOpen, setStatusOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [weights, setWeights] = useState<PanelWeights>({ status: 1, history: 1.2, commands: 1 });
  const [surface, size] = useElementSize(active);
  const historyStore = useHistoryWorkspace();
  const lastFocus = useRef(new Map<Region, FocusMemory>());
  const stopPendingFocus = useRef<(() => void) | null>(null);
  const interactions = useRef(0);
  const initiatingEvent = useRef<Event | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ region: Region; event?: string; generation: number } | null>(null);
  const beginFocusRequest = (event?: Event) => {
    initiatingEvent.current = event ?? null;
    queueMicrotask(() => { if (initiatingEvent.current === event) initiatingEvent.current = null; });
    return interactions.current;
  };
  const visibility: Record<Region, boolean> = { sidebar: sidebarOpen, status: statusOpen, history: historyOpen, commands: commandsOpen };
  const setVisible = (region: Region, open: boolean) => {
    ({ sidebar: setSidebarOpen, status: setStatusOpen, history: setHistoryOpen, commands: setCommandsOpen })[region](open);
  };
  const rememberActiveRegion = () => {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement)) return;
    const region = regions.find(id => document.getElementById(ids[id])?.contains(element));
    if (region && element.id !== ids[region]) lastFocus.current.set(region, rememberFocus(element));
  };
  const focusRegion = (region: Region, waitForPrimary = true) => {
    if (!activeRef.current) return;
    stopPendingFocus.current?.();
    const root = document.getElementById(ids[region]);
    const memory = root?.contains(document.activeElement) ? undefined : lastFocus.current.get(region);
    const previous = root ? rememberedElement(root, memory) : null;
    const target = previous ?? root?.querySelector<HTMLElement>(preferredFocus[region]);
    if (canFocus(target)) {
      if (target === previous && memory) restoreMemory(target, memory);
      else target.focus({ preventScroll: true });
    }
    else root?.focus({ preventScroll: true });
    if (!root || canFocus(previous) || !waitForPrimary) return;
    const initial = document.activeElement;
    const primary = preferredFocus[region].split(',')[0];
    if (root.querySelector(primary)) return;
    const stop = () => {
      observer.disconnect();
      document.removeEventListener('keydown', stop, true);
      document.removeEventListener('pointerdown', stop, true);
      if (stopPendingFocus.current === stop) stopPendingFocus.current = null;
    };
    const observer = new MutationObserver(() => {
      if (document.activeElement !== initial || !canFocus(root)) { stop(); return; }
      const loaded = root.querySelector<HTMLElement>(primary);
      if (activeRef.current && canFocus(loaded)) { stop(); loaded.focus({ preventScroll: true }); }
    });
    observer.observe(root, { childList: true, subtree: true });
    document.addEventListener('keydown', stop, true);
    document.addEventListener('pointerdown', stop, true);
    stopPendingFocus.current = stop;
  };
  useEffect(() => {
    const interact = (event: Event) => {
      if (event === initiatingEvent.current) return;
      interactions.current++;
      stopPendingFocus.current?.();
    };
    document.addEventListener('keydown', interact, true);
    document.addEventListener('pointerdown', interact, true);
    return () => {
      stopPendingFocus.current?.();
      document.removeEventListener('keydown', interact, true); document.removeEventListener('pointerdown', interact, true);
    };
  }, []);
  const reveal = (region: Region, event?: string, trigger?: Event) => {
    rememberActiveRegion();
    setVisible(region, true); setFocusRequest({ region, event, generation: beginFocusRequest(trigger) });
  };
  const toggle = (region: Region, trigger?: Event) => {
    rememberActiveRegion();
    const root = document.getElementById(ids[region]);
    const shouldRestore = root?.contains(document.activeElement);
    setVisible(region, !visibility[region]);
    const generation = beginFocusRequest(trigger);
    if (!visibility[region]) setFocusRequest({ region, generation });
    else if (shouldRestore) {
      const index = regions.indexOf(region);
      const next = [...regions.slice(index + 1), ...regions.slice(0, index)].find(id => visibility[id]);
      if (next) setFocusRequest({ region: next, generation });
      else requestAnimationFrame(() => {
        if (activeRef.current && generation === interactions.current) scope?.rootRef.current?.querySelector<HTMLElement>('.dock-buttons button')?.focus();
      });
    }
  };
  const cycle = (backward: boolean, trigger?: Event) => {
    const visibleRegions = regions.filter(id => visibility[id]);
    const at = visibleRegions.findIndex(id => document.getElementById(ids[id])?.contains(document.activeElement));
    const next = backward ? (at < 0 ? visibleRegions.length - 1 : (at + visibleRegions.length - 1) % visibleRegions.length) : (at + 1) % visibleRegions.length;
    if (visibleRegions[next]) reveal(visibleRegions[next], undefined, trigger);
    else scope?.rootRef.current?.querySelector<HTMLElement>('.dock-buttons button')?.focus();
  };
  useShortcut('panel.sidebar', event => reveal('sidebar', undefined, event));
  useShortcut('panel.status', event => reveal('status', undefined, event));
  useShortcut('panel.history', event => reveal('history', undefined, event));
  useShortcut('panel.commands', event => reveal('commands', undefined, event));
  useShortcut('panel.toggleSidebar', event => toggle('sidebar', event));
  useShortcut('panel.toggleStatus', event => toggle('status', event));
  useShortcut('panel.toggleHistory', event => toggle('history', event));
  useShortcut('panel.toggleCommands', event => toggle('commands', event));
  useShortcut('panel.next', event => cycle(false, event));
  useShortcut('panel.previous', event => cycle(true, event));
  useShortcut('composer.focus', event => reveal('status', 'composer-focus', event));
  useShortcut('identity.open', event => reveal('status', 'identity-reveal', event));
  const operationReason = ops.busy ? '仓库操作正在执行。' : !ops.context ? '仓库状态正在读取。' : '当前仓库没有远程。';
  const remoteOptions = { enabled: !ops.busy && Boolean(ops.context?.remotes.length), disabledReason: operationReason };
  useShortcut('repository.fetch', () => ops.open('fetch'), remoteOptions);
  useShortcut('repository.pull', () => ops.open('pull'), remoteOptions);
  useShortcut('repository.push', () => ops.open('push'), remoteOptions);
  useShortcut('view.refresh', event => {
    stopPendingFocus.current?.();
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const region = regions.find(id => document.getElementById(ids[id])?.contains(origin));
    const root = region ? document.getElementById(ids[region]) : null;
    const memory = origin ? rememberFocus(origin) : null;
    const generation = beginFocusRequest(event);
    if (root && memory) {
      const restore = () => {
        if (!activeRef.current || generation !== interactions.current) return;
        const active = document.activeElement;
        if (active && active !== document.body && active !== memory.element && !root.contains(active)) return;
        const target = rememberedElement(root, memory);
        if (target) restoreMemory(target, memory);
      };
      const observer = new MutationObserver(restore);
      observer.observe(root, { subtree: true, childList: true });
      stopPendingFocus.current = () => { observer.disconnect(); stopPendingFocus.current = null; };
      repositoryChanged(); void ops.reloadContext();
      queueMicrotask(restore);
    } else { repositoryChanged(); void ops.reloadContext(); }
  }, { allowInInput: true });
  useLayoutEffect(() => {
    if (!active || !focusRequest) return;
    if (focusRequest.generation !== interactions.current) { setFocusRequest(null); return; }
    focusRegion(focusRequest.region, !focusRequest.event);
    const event = focusRequest.event;
    if (!event) { setFocusRequest(null); return; }
    const frame = requestAnimationFrame(() => {
      if (activeRef.current && focusRequest.generation === interactions.current) window.dispatchEvent(new CustomEvent(event, { detail: { runtimeId: scope?.runtimeId } }));
      setFocusRequest(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [active, focusRequest]);
  useEffect(() => {
    const revealIdentity = (event: Event) => {
      if ((event as CustomEvent<{ runtimeId?: string }>).detail?.runtimeId !== scope?.runtimeId) return;
      if (!activeRef.current) return;
      setStatusOpen(true);
      setFocusRequest({ region: 'status', event: 'identity-reveal', generation: beginFocusRequest() });
    };
    const revealHistory = (event: Event) => {
      if ((event as CustomEvent<{ runtimeId?: string }>).detail?.runtimeId === scope?.runtimeId && activeRef.current) setHistoryOpen(true);
    };
    window.addEventListener('identity-open', revealIdentity);
    window.addEventListener('history-reveal', revealHistory);
    return () => {
      window.removeEventListener('identity-open', revealIdentity);
      window.removeEventListener('history-reveal', revealHistory);
    };
  }, [scope?.runtimeId]);
  useLayoutEffect(() => {
    if (!active) { interactions.current++; stopPendingFocus.current?.(); setFocusRequest(null); }
  }, [active]);
  const opened: Record<PanelId, boolean> = { status: statusOpen, history: historyOpen, commands: commandsOpen };
  const panels: { id: PanelId; label: string; elementId: string; content: ReactNode }[] = [
    { id: 'status', label: '文件状态', elementId: ids.status, content: <FileStatusPanel open={statusOpen} /> },
    { id: 'history', label: '提交历史', elementId: ids.history, content: <HistoryWorkspace open={historyOpen} store={historyStore} /> },
    { id: 'commands', label: '命令', elementId: ids.commands, content: <CommandPanel open={commandsOpen} /> },
  ];
  const visible = panels.filter(panel => opened[panel.id]).map(panel => panel.id);
  const total = Math.max(0, size.width - 14 - Math.max(0, visible.length - 1) * dividerWidth);
  const widths = panelWidths(visible, total, weights);
  const trackWidth = visible.reduce((sum, id) => sum + widths[id], 0) + Math.max(0, visible.length - 1) * dividerWidth;
  const sidebarMax = Math.max(164, Math.min(480, shellSize.width - panelMinimum - dividerWidth));
  const actualSidebarWidth = Math.min(sidebarWidth, sidebarMax);
  return <div ref={element => { shell.current = element; if (scope) scope.rootRef.current = element; }}
    className="dock-shell" data-sidebar-open={sidebarOpen} onFocusCapture={event => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const region = regions.find(id => document.getElementById(ids[id])?.contains(target));
    if (region && target.id !== ids[region]) lastFocus.current.set(region, rememberFocus(target));
  }} onBlurCapture={event => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const region = regions.find(id => document.getElementById(ids[id])?.contains(target));
    if (region && target.id !== ids[region]) lastFocus.current.set(region, rememberFocus(target));
  }}
    style={{ '--sidebar-width': `${actualSidebarWidth}px` } as CSSProperties}>
    <div id={ids.sidebar} className="sidebar-slot" hidden={!sidebarOpen} tabIndex={-1} data-keyboard-scope="sidebar">
      <RepositorySidebar open={sidebarOpen} projectName={projectName} />
    </div>
    {sidebarOpen && <ResizeHandle axis="x" label="调整侧栏宽度" className="sidebar-divider" min={164} max={sidebarMax}
      value={actualSidebarWidth} onChange={setSidebarWidth} />}
    <div ref={surface} className="dock-surface">
    <div className="dock-track" style={{ '--dock-track-width': `${trackWidth}px` } as CSSProperties}>
      {visible.length === 0 && <div className="dock-empty">
        <span>从右下角打开面板</span>
      </div>}
      {panels.map(panel => {
        const at = visible.indexOf(panel.id);
        const previous = visible[at - 1];
        const previousLabel = panels.find(item => item.id === previous)?.label;
        return <div className="dock-slot" key={panel.id}>
          {at > 0 && <ResizeHandle axis="x" label={`调整${previousLabel}与${panel.label}宽度`} className="dock-divider"
            min={panelMinimum} max={widths[previous] + widths[panel.id] - panelMinimum} value={widths[previous]}
            onChange={value => setWeights(current => ({ ...current, ...Object.fromEntries(visible.map(id => [id, widths[id]])),
              [previous]: value, [panel.id]: widths[previous] + widths[panel.id] - value }))} />}
          <section id={panel.elementId} className={`dock-pane dock-${panel.id}`} aria-label={panel.label}
            data-closed={!opened[panel.id]} inert={!opened[panel.id]} tabIndex={-1} data-keyboard-scope={panel.id}
            style={{ width: widths[panel.id] || '100%' }}>
            {panel.content}
          </section>
        </div>;
      })}
    </div>
    </div>
    <footer className="dock-bar" aria-label="面板工具栏">
      <ThemeControl above />
      <ShortcutHelpButton />
      <RepositoryOperationBanner />
      <div className="dock-buttons">
        <IconButton icon="sidebar" label="侧栏" shortcut="panel.toggleSidebar" aria-expanded={sidebarOpen}
          aria-controls={ids.sidebar} onClick={() => toggle('sidebar')} />
        <IconButton icon="file" label="文件状态" shortcut="panel.toggleStatus" aria-expanded={statusOpen}
          aria-controls={ids.status} onClick={() => toggle('status')} />
        <IconButton icon="history" label="提交历史" shortcut="panel.toggleHistory" aria-expanded={historyOpen}
          aria-controls={ids.history} onClick={() => toggle('history')} />
        <IconButton icon="terminal" label="命令" shortcut="panel.toggleCommands" aria-expanded={commandsOpen}
          aria-controls={ids.commands} onClick={() => toggle('commands')} />
      </div>
    </footer>
  </div>;
}
