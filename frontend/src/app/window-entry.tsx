import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ProjectWorkspace } from './app';
import { ProjectBrowser } from '../features/project-browser';
import { ProjectScopeProvider } from '../shared/project-scope';
import { ShortcutProvider, useShortcut } from '../shared/shortcuts';
import { ProjectTabs } from './project-tabs';
import { RepositoryEventBridge } from './repository-event-bridge';
import { isProjectEvent } from '../shared/repository-events';
import { WorktreeCloseContext, type WorktreeCloseRequest } from '../shared/worktree-close';
import { loadLibrary } from '../features/project-browser/library';
import { forgetDeletedProjects, mergeRestoredTabs, nextAfterClose, rememberClosed, validateProjectContext,
  type ClosedProject, type ProjectContext, type ProjectRecord, type ProjectTab } from './tab-session';
import '../features/repository-operations/operations.css';
import './window-entry.css';

export type WindowContext = { kind: 'browser' } | (ProjectContext & { kind: 'project' });
export function validateWindowContext(value: unknown): WindowContext {
  if (typeof value === 'object' && value !== null && (value as { kind?: string }).kind === 'browser') return { kind: 'browser' };
  return { ...validateProjectContext(value), kind: 'project' };
}

type ClosePreparation = { token: string | null; blockedRuntimeId?: string; reason?: string; terminalBusy: string[] };
type CloseRequest = { token: string; key?: string; exiting: boolean; names: string[];
  removeWorktree?: (token: string) => Promise<void>; settle?: (success: boolean) => void; fail?: (failure: unknown) => void };
type Reports = { draft: boolean; operation: 'idle' | 'running' | 'failed' };
const failureText = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);
const toTab = (project: ProjectContext): ProjectTab => ({ ...project, key: project.runtimeId, project, error: project.error });

function ScopedView({ tab, active, onReport, children }: {
  tab: ProjectTab | null; active: boolean; onReport: (key: string, change: Partial<Reports>) => void; children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [portalHost, setPortalHost] = useState<HTMLDivElement | null>(null);
  const key = tab?.key ?? 'library';
  const reportDraft = useCallback((draft: boolean) => onReport(key, { draft }), [key, onReport]);
  const reportOperation = useCallback((operation: Reports['operation']) => onReport(key, { operation }), [key, onReport]);
  return <ProjectScopeProvider value={{ runtimeId: key, active, rootRef, portalHost, reportDraft, reportOperation }}>
    <div ref={tab ? undefined : rootRef} id={`project-view-${key}`} role="tabpanel" aria-labelledby={`project-tab-${key}`} className="project-view"
      hidden={!active} inert={!active} tabIndex={-1}>
      {portalHost && children}<div className="project-portal-host" hidden={!active} inert={!active} ref={setPortalHost} />
    </div>
  </ProjectScopeProvider>;
}

function CloseDialog({ request, busy, onCancel, onConfirm }: {
  request: CloseRequest; busy: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement;
    element.showModal(); cancel.current?.focus();
    return () => { element.close(); if (previous instanceof HTMLElement && !previous.closest('[hidden], [inert]')) previous.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={dialog} className="operation-dialog" aria-labelledby="tab-close-title"
    onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
    <div className="operation-dialog-content">
      <header><h2 id="tab-close-title">{request.exiting ? '退出 GitTrace' : '关闭项目'}</h2></header>
      <p className="operation-note">以下项目含有未提交的提交说明或仍在执行的终端任务。关闭后，提交说明将丢弃，终端任务将停止。</p>
      <ul className="tab-close-projects">{request.names.map((name, index) => <li key={index}>{name}</li>)}</ul>
      <footer className="operation-actions"><button ref={cancel} type="button" className="operation-button" disabled={busy} onClick={onCancel}>取消</button>
        <button type="button" className="operation-button" data-style="danger" disabled={busy} onClick={onConfirm}>
          {busy ? '正在关闭…' : request.exiting ? '退出' : '关闭项目'}</button></footer>
    </div>
  </dialog>;
}

function TabShortcuts({ active, count, closedCount, locked, onCycle, onClose, onReopen, onLibrary }: {
  active: string; count: number; closedCount: number; locked: boolean; onCycle: (direction: number) => void;
  onClose: () => void; onReopen: () => void; onLibrary: () => void;
}) {
  useShortcut('app.tabsPrevious', () => onCycle(-1), { enabled: count > 0 && !locked, disabledReason: locked ? '请先完成关闭确认' : '没有打开的项目' });
  useShortcut('app.tabsNext', () => onCycle(1), { enabled: count > 0 && !locked, disabledReason: locked ? '请先完成关闭确认' : '没有打开的项目' });
  useShortcut('app.tabsClose', onClose, { enabled: active !== 'library' && !locked, disabledReason: locked ? '请先完成关闭确认' : '项目库固定保留' });
  useShortcut('app.tabsReopen', onReopen, { enabled: closedCount > 0 && !locked, disabledReason: locked ? '请先完成关闭确认' : '没有最近关闭的项目' });
  useShortcut('app.projectBrowser', onLibrary, { enabled: !locked, disabledReason: '请先完成关闭确认' });
  return null;
}

export function App() {
  const [tabs, setTabs] = useState<ProjectTab[]>([]);
  const [active, setActive] = useState('library');
  const [closed, setClosed] = useState<ClosedProject[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [reports, setReports] = useState<Record<string, Reports>>({});
  const [closing, setClosing] = useState<CloseRequest | null>(null);
  const [committing, setCommitting] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const transition = useRef(false);
  const pendingOpen = useRef<{ value: unknown; position?: number }[]>([]);
  const preferredActive = useRef<string | null>(null);
  const earlyOpened = useRef<ProjectTab[]>([]);
  const sessionReady = useRef(false);
  const pendingExit = useRef(false);
  const state = useRef({ tabs, active, closed, reports });
  state.current = { tabs, active, closed, reports };
  const activate = useCallback((key: string) => {
    if (transition.current) return;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement) focused.blur();
    preferredActive.current = key;
    setActive(key);
  }, []);
  const report = useCallback((key: string, change: Partial<Reports>) => {
    setReports(previous => {
      const old = previous[key] ?? { draft: false, operation: 'idle' as const };
      if (Object.entries(change).every(([field, value]) => old[field as keyof Reports] === value)) return previous;
      return { ...previous, [key]: { ...old, ...change } };
    });
  }, []);
  const acceptProject = useCallback((value: unknown, position?: number) => {
    if (transition.current) { pendingOpen.current.push({ value, position }); return; }
    const project = validateProjectContext(value);
    preferredActive.current = project.runtimeId;
    earlyOpened.current = mergeRestoredTabs(earlyOpened.current, [toTab(project)], 'library', null).tabs;
    setTabs(previous => {
      const existing = previous.find(tab => tab.key === project.runtimeId || tab.path === project.path);
      if (existing) return previous.map(tab => tab.key === existing.key ? { ...tab, ...toTab(project) } : tab);
      const next = [...previous];
      next.splice(Math.min(position ?? next.length, next.length), 0, toTab(project));
      return next;
    });
    setClosed(previous => previous.filter(entry => entry.path !== project.path));
    setActive(project.runtimeId);
  }, []);
  const releaseTransition = useCallback(() => {
    transition.current = false; setPreparing(false);
    pendingOpen.current.splice(0).forEach(entry => acceptProject(entry.value, entry.position));
  }, [acceptProject]);
  useEffect(() => {
    let alive = true;
    const generation = new Map<string, number>();
    const refresh = async (tab: ProjectTab) => {
      if (tab.error) return;
      const request = (generation.get(tab.key) ?? 0) + 1;
      generation.set(tab.key, request);
      try {
        const result = await invoke<{ currentBranch: string | null; detached: boolean }>('load_local_branches', { runtimeId: tab.key });
        if ((result.currentBranch !== null && typeof result.currentBranch !== 'string') || typeof result.detached !== 'boolean') {
          throw new Error('仓库分支格式不符合约定');
        }
        if (alive && generation.get(tab.key) === request) setTabs(previous => previous.map(entry => entry.key === tab.key
          ? { ...entry, branch: result.detached ? '分离 HEAD' : result.currentBranch ?? '尚无提交' } : entry));
      } catch { if (alive && state.current.tabs.some(entry => entry.key === tab.key)) report(tab.key, { operation: 'failed' }); }
    };
    const changed = (event: Event) => { state.current.tabs.filter(tab => isProjectEvent(event, tab.key)).forEach(tab => void refresh(tab)); };
    state.current.tabs.forEach(tab => void refresh(tab));
    window.addEventListener('gittrace:repository-changed', changed);
    return () => { alive = false; window.removeEventListener('gittrace:repository-changed', changed); };
  }, [tabs.map(tab => `${tab.key}:${!!tab.error}`).join('|')]);
  const removeTab = useCallback((key: string, remember: boolean) => {
    const current = state.current;
    const index = current.tabs.findIndex(tab => tab.key === key);
    const tab = current.tabs[index];
    if (!tab) return;
    if (remember) setClosed(previous => rememberClosed(previous, tab, index));
    if (current.active === key) setActive(nextAfterClose(current.tabs, key));
    setTabs(previous => previous.filter(entry => entry.key !== key));
    setReports(previous => { const next = { ...previous }; delete next[key]; return next; });
  }, []);
  const commitClose = useCallback(async (request: CloseRequest) => {
    setCommitting(true);
    try {
      if (request.removeWorktree) {
        await request.removeWorktree(request.token);
        if (request.key) removeTab(request.key, false);
      }
      else if (request.exiting) {
        await invoke('application_exit_commit', { token: request.token, runtimeIds: state.current.tabs.map(tab => tab.key), active: state.current.active });
      } else {
        await invoke('project_close_commit', { token: request.token });
        if (request.key) removeTab(request.key, true);
      }
      setClosing(null);
      request.settle?.(true);
    } catch (failure) {
      if (request.removeWorktree) request.fail?.(failure);
      else {
        setNotice(failureText(failure));
        await invoke('project_close_cancel', { token: request.token }).catch(() => undefined);
      }
      setClosing(null);
      request.settle?.(false);
    } finally { releaseTransition(); setCommitting(false); }
  }, [removeTab, releaseTransition]);
  const prepareClose = useCallback(async (key?: string, worktree?: {
    remove: (token: string) => Promise<void>; settle: (success: boolean) => void; fail: (failure: unknown) => void;
  }) => {
    if (transition.current) { worktree?.settle(false); return; }
    transition.current = true;
    setPreparing(true);
    try {
      const preparation = await invoke<ClosePreparation>(key ? 'project_close_prepare' : 'application_exit_prepare', key ? { runtimeIds: [key] } : {});
      if (!preparation.token) {
        if (preparation.blockedRuntimeId) setActive(preparation.blockedRuntimeId);
        setNotice(preparation.reason ?? 'Git 操作正在执行，请等待完成，或在操作弹窗中取消后再关闭。');
        releaseTransition(); worktree?.settle(false); return;
      }
      const affected = state.current.tabs.filter(tab => !key || tab.key === key);
      const names = affected.filter(tab => state.current.reports[tab.key]?.draft || preparation.terminalBusy.includes(tab.key)).map(tab => tab.name);
      const request: CloseRequest = { token: preparation.token, key, exiting: !key, names,
        removeWorktree: worktree?.remove, settle: worktree?.settle, fail: worktree?.fail };
      if (names.length) setClosing(request);
      else await commitClose(request);
    } catch (failure) { releaseTransition(); if (worktree) worktree.fail(failure); else setNotice(failureText(failure)); }
  }, [commitClose, releaseTransition]);
  const closeWorktree = useCallback<WorktreeCloseRequest>(async (path, remove) => {
    if (transition.current) return false;
    const tab = state.current.tabs.find(entry => entry.path === path);
    if (!tab) { await remove(); return true; }
    return new Promise<boolean>((settle, fail) => { void prepareClose(tab.key, { remove, settle, fail }); });
  }, [prepareClose]);
  const cancelClose = async () => {
    if (!closing || committing) return;
    try { await invoke('project_close_cancel', { token: closing.token }); closing.settle?.(false); setClosing(null); releaseTransition(); }
    catch (failure) { setNotice(failureText(failure)); }
  };
  const reopen = async () => {
    if (transition.current) return;
    const entry = state.current.closed.at(-1);
    if (!entry) return;
    transition.current = true;
    setPreparing(true);
    setClosed(previous => previous.slice(0, -1));
    try { acceptProject(await invoke('project_reopen', { path: entry.path, name: entry.name }), entry.position); }
    catch (failure) { setClosed(previous => [...previous.filter(item => item.path !== entry.path), entry]); setNotice(failureText(failure)); }
    finally { releaseTransition(); }
  };
  const retry = async (tab: ProjectTab) => {
    if (transition.current) return;
    transition.current = true; setPreparing(true);
    try { acceptProject(await invoke('project_reopen', { path: tab.path, name: tab.name })); }
    catch (failure) { setNotice(failureText(failure)); }
    finally { releaseTransition(); }
  };
  const actions = useRef({ acceptProject, removeTab, prepareClose });
  actions.current = { acceptProject, removeTab, prepareClose };
  useEffect(() => {
    let alive = true;
    const stops: (() => void)[] = [];
    let libraryProjects: ProjectRecord[] | null = null;
    let libraryReads = Promise.resolve();
    const refreshLibrary = () => {
      libraryReads = libraryReads.then(async () => {
        if (!alive) return;
        const library = await loadLibrary();
        if (!alive) return;
        const projects = library.entries.filter(entry => entry.kind === 'project').map(entry => ({ id: entry.id, name: entry.name, path: entry.path! }));
        if (libraryProjects) {
          const previous = libraryProjects;
          setClosed(entries => forgetDeletedProjects(entries, previous, projects));
        }
        libraryProjects = projects;
      }).catch(failure => { if (alive) setNotice(failureText(failure)); });
      return libraryReads;
    };
    const subscribe = async <T,>(event: string, handler: (payload: T) => void) => {
      const stop = await listen<T>(event, message => { if (alive) handler(message.payload); });
      if (alive) stops.push(stop); else stop();
    };
    void (async () => {
      await subscribe('project-opened', payload => actions.current.acceptProject(payload));
      await subscribe('project-context-changed', payload => {
        const project = validateProjectContext(payload);
        setTabs(previous => previous.map(tab => tab.key === project.runtimeId ? { ...tab, ...toTab(project) } : tab));
      });
      await subscribe<{ runtimeId: string }>('project-closed', payload => actions.current.removeTab(payload.runtimeId, false));
      await subscribe('application-show-library', () => activate('library'));
      await subscribe('application-exit-requested', () => {
        if (!sessionReady.current) pendingExit.current = true;
        else void actions.current.prepareClose();
      });
      await subscribe('project-library-changed', () => { void refreshLibrary(); });
      await refreshLibrary();
      const session = await invoke<{ projects: unknown[]; active: string }>('session_load');
      if (!Array.isArray(session.projects) || typeof session.active !== 'string') throw new Error('项目会话格式不符合约定');
      const restored = session.projects.map(value => toTab(validateProjectContext(value)));
      if (alive) {
        const resolved = mergeRestoredTabs(restored, earlyOpened.current, session.active, preferredActive.current);
        state.current = { ...state.current, tabs: resolved.tabs, active: resolved.active };
        setTabs(previous => mergeRestoredTabs(restored, previous, session.active, preferredActive.current).tabs);
        setActive(resolved.active);
        setLoadError(null); setLoaded(true);
        sessionReady.current = true;
        if (pendingExit.current) { pendingExit.current = false; void actions.current.prepareClose(); }
      }
    })().catch(failure => { if (alive) setLoadError(failureText(failure)); });
    return () => { alive = false; stops.forEach(stop => stop()); };
  }, [attempt, activate]);
  const cycle = (direction: number) => {
    const keys = ['library', ...tabs.map(tab => tab.key)];
    activate(keys[(keys.indexOf(active) + direction + keys.length) % keys.length]);
  };
  if (loadError) return <main className="window-message" role="alert"><p>{loadError}</p>
    <button type="button" className="operation-button" onClick={() => setAttempt(value => value + 1)}>重试</button></main>;
  if (!loaded) return <main className="window-message" role="status">正在恢复项目…</main>;
  return <ShortcutProvider activeEntry={{ kind: active === 'library' ? 'library' : 'project', id: active }}>
    <RepositoryEventBridge onError={setNotice} />
    <TabShortcuts active={active} count={tabs.length} closedCount={closed.length} locked={!!closing || committing || preparing} onCycle={cycle}
      onClose={() => void prepareClose(active)} onReopen={() => void reopen()} onLibrary={() => activate('library')} />
    <WorktreeCloseContext.Provider value={closeWorktree}><main className="application-shell" inert={preparing || committing} aria-busy={preparing || committing}>
      <ProjectTabs tabs={tabs} active={active} busy={new Set(Object.keys(reports).filter(key => reports[key].operation === 'running'))}
        failed={new Set(Object.keys(reports).filter(key => reports[key].operation === 'failed'))}
        onActivate={activate} onClose={key => void prepareClose(key)} />
      <div className="project-views">
        <ScopedView tab={null} active={active === 'library'} onReport={report}><ProjectBrowser /></ScopedView>
        {tabs.map(tab => <ScopedView key={tab.key} tab={tab} active={active === tab.key} onReport={report}>
          {tab.error ? <section className="window-message" role="alert"><h2>{tab.name}</h2><p>{tab.error}</p>
            <button type="button" className="operation-button" onClick={() => void retry(tab)}>重试</button></section>
            : <ProjectWorkspace project={tab.project!} />}
        </ScopedView>)}
      </div>
    </main></WorktreeCloseContext.Provider>
    {closing && <CloseDialog request={closing} busy={committing} onCancel={() => void cancelClose()} onConfirm={() => void commitClose(closing)} />}
    {notice && <div className="window-notice" role="alert"><span>{notice}</span><button type="button" onClick={() => setNotice(null)}>知道了</button></div>}
  </ShortcutProvider>;
}
