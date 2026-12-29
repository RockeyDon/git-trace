import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { MouseEvent, ReactNode } from 'react';
import { ProjectPortal, useProjectActive, useProjectScope } from '../../shared/project-scope';
import { ContextMenu } from '../../shared/context-menu';
import { hasKeyboardOverlay } from '../../shared/shortcut-keys';
import { startFocusedPolling } from '../file-status/focus-poll';
import { createOperationsApi } from './api';
import { OperationDialog, type CancellationState, type DialogState } from './dialog';
import type { FormProps } from './form-controls';
import { menuItems, type MenuAction } from './menu';
import type { Context, OperationKind, OperationResult, Target } from './types';
import './operations.css';

type Reason = 'operation' | 'focus';
type Execution = { token: string; cancellationRequested: boolean };
type Scope = { signature: string | null; reading: number; execution: Execution | null; polling: boolean };
type Toast = { success: boolean; message: string };
type Menu = { id: number; x: number; y: number; target: Target; trigger: HTMLElement | null };
type Operations = {
  context: Context | null;
  open: (kind: OperationKind, target?: Target) => void;
  showMenu: (event: MouseEvent, target: Target) => void;
  showMenuAt: (anchor: HTMLElement, target: Target) => void;
  copyOid: (target: Target) => Promise<void>;
  copyText: (text: string, message: string) => Promise<void>;
  busy: boolean;
  refreshVersion: number;
  result: OperationResult | null;
  error: string | null;
  progress: readonly string[];
  reloadContext: () => Promise<Context | null>;
  commit: (message: string, identityRevision: string, statusSnapshot: string) => Promise<OperationResult | null>;
  cancelExecution: () => Promise<void>;
  cancellation: CancellationState | null;
  committing: boolean;
};
type Props = { repository: string | null; onRefresh?: (reason: Reason) => void; onOpenFile?: (target: Target) => void | Promise<void>; children: ReactNode };
const OperationsContext = createContext<Operations | null>(null);
const errText = (error: unknown) => error instanceof Error ? error.message : String(error);
const cleanProgress = (message: string) => message.split('\r').filter(part => part.trim()).at(-1)?.trim();

export function useRepositoryOperations() {
  const value = useContext(OperationsContext);
  if (!value) throw new Error('Missing RepositoryOperationsProvider');
  return value;
}

export const useOperations = useRepositoryOperations;

export function RepositoryOperationsProvider({ repository, onRefresh, onOpenFile, children }: Props) {
  const project = useProjectScope();
  const operationsApi = useMemo(() => createOperationsApi(project?.runtimeId), [project?.runtimeId]);
  const projectActive = useProjectActive();
  const activeRef = useRef(projectActive);
  activeRef.current = projectActive;
  const [context, setContext] = useState<Context | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [busy, setBusy] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [cancellation, setCancellation] = useState<CancellationState | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [progress, setProgress] = useState<string[]>([]);
  const [result, setResult] = useState<OperationResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const reportOperation = project?.reportOperation;
  useEffect(() => { reportOperation?.(busy ? 'running' : error ? 'failed' : 'idle'); }, [reportOperation, busy, error]);
  useEffect(() => { if (!projectActive) { setMenu(null); stopFocusRestore.current?.(); } }, [projectActive]);
  const callbacks = useRef({onRefresh, onOpenFile});
  callbacks.current = {onRefresh, onOpenFile};
  const counter = useRef(0);
  const dialogTrigger = useRef<HTMLElement | null>(null);
  const dialogOrigin = useRef<HTMLElement | null>(null);
  const dialogFocusKey = useRef<string | null>(null);
  const stopFocusRestore = useRef<(() => void) | null>(null);
  useEffect(() => () => stopFocusRestore.current?.(), []);
  const scope = useMemo<Scope | null>(() => repository === null ? null : ({signature: null, reading: 0, execution: null, polling: false}), [repository]);
  const current = useRef(scope);
  current.current = scope;

  const signal = useCallback((reason: Reason) => {
    setRefreshVersion(version => version + 1);
    callbacks.current.onRefresh?.(reason);
  }, []);

  const reloadContext = useCallback(async () => {
    if (!scope || scope.execution) return null;
    const read = ++scope.reading;
    try {
      const next = await operationsApi.context();
      if (current.current !== scope || read !== scope.reading || scope.execution) return null;
      setContext(next);
      setDialog(value => value && !value.context ? {...value, context: next, error: undefined} : value);
      return next;
    } catch (failure) {
      if (current.current !== scope || read !== scope.reading || scope.execution) return null;
      const message = `无法读取仓库操作状态：${errText(failure)}`;
      setError(message);
      setDialog(value => value && !value.context ? {...value, error: message} : value);
      return null;
    }
  }, [scope, operationsApi]);

  useEffect(() => {
    setContext(null);
    setDialog(null);
    setMenu(null);
    setBusy(false);
    setCommitting(false);
    setCancellation(null);
    setResult(null);
    setError(null);
    setProgress([]);
    setToast(null);
    if (!scope) return;
    let active = true;
    void reloadContext();
    const poll = async () => {
      if (!active || !activeRef.current || scope.execution || scope.polling || current.current !== scope) return;
      scope.polling = true;
      try {
        const {signature} = await operationsApi.repositoryState();
        if (!active || !activeRef.current || scope.execution || current.current !== scope) return;
        const changed = scope.signature !== null && scope.signature !== signature;
        scope.signature = signature;
        if (changed) {
          signal('focus');
          void reloadContext();
        }
      } catch { /* Focus check is opportunistic; operation context errors are shown on demand. */ }
      finally { scope.polling = false; }
    };
    const visible = () => { if (document.visibilityState !== 'hidden') void poll(); };
    void poll();
    const stop = startFocusedPolling(window, visible, 2500);
    window.addEventListener('focus', visible);
    document.addEventListener('visibilitychange', visible);
    return () => {
      active = false;
      scope.reading++;
      stop();
      window.removeEventListener('focus', visible);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [scope, reloadContext, signal, operationsApi]);

  useEffect(() => {
    if (!scope) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen('identity-changed', () => { if (active) void reloadContext(); }).then(stop => {
      if (active) unlisten = stop;
      else stop();
    }).catch(failure => {
      if (active) setError(`无法监听提交身份变化：${errText(failure)}`);
    });
    return () => { active = false; unlisten?.(); };
  }, [scope, reloadContext]);

  const open = useCallback((kind: OperationKind, target?: Target) => {
    if (kind === 'commit') return;
    if (!activeRef.current || !scope || scope.execution) return;
    dialogTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogOrigin.current = dialogTrigger.current?.closest<HTMLElement>('[data-keyboard-scope]') ?? null;
    dialogFocusKey.current = dialogTrigger.current?.dataset.focusKey ?? null;
    setMenu(null);
    setError(null);
    setToast(null);
    setProgress([]);
    setDialog({id: ++counter.current, kind, target, context: null});
    void reloadContext();
  }, [reloadContext, scope]);

  const menuTrigger = (element: HTMLElement) => element.matches('button, input, textarea, [tabindex]') ? element
    : element.closest<HTMLElement>('[role="grid"], [data-keyboard-scope]') ?? element;
  const showMenuAt = useCallback((trigger: HTMLElement, target: Target) => {
    if (!activeRef.current || !scope) return;
    const anchor = trigger.getBoundingClientRect();
    setMenu({id: ++counter.current, x: anchor.left, y: anchor.bottom, target, trigger: menuTrigger(trigger)});
  }, [scope]);

  const showMenu = useCallback((event: MouseEvent, target: Target) => {
    if (!activeRef.current || !scope) return;
    event.preventDefault();
    event.stopPropagation();
    const anchor = event.currentTarget.getBoundingClientRect();
    const keyboard = event.clientX === 0 && event.clientY === 0;
    const trigger = event.currentTarget instanceof HTMLElement ? menuTrigger(event.currentTarget) : null;
    setMenu({id: ++counter.current, x: keyboard ? anchor.left : event.clientX, y: keyboard ? anchor.bottom : event.clientY, target, trigger});
  }, [scope]);

  const dismissMenu = (restore = false) => {
    if (restore && activeRef.current) menu?.trigger?.focus({preventScroll: true});
    setMenu(null);
  };

  const copyText = async (text: string, message: string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('无法访问剪贴板');
      await navigator.clipboard.writeText(text);
      if (current.current === scope) setToast({success: true, message});
    } catch (failure) {
      if (current.current === scope) setToast({success: false, message: errText(failure)});
    }
  };
  const copyOid = (target: Target) => copyText(target.oid ?? target.name, '已复制完整提交 ID');

  const closeDialog = () => {
    setDialog(null);
    const trigger = dialogTrigger.current;
    const origin = dialogOrigin.current;
    const key = dialogFocusKey.current;
    const scopeName = origin?.dataset.keyboardScope;
    requestAnimationFrame(() => {
      stopFocusRestore.current?.();
      if (!activeRef.current) return;
      const root = origin?.isConnected ? origin : Array.from((project?.rootRef.current ?? document).querySelectorAll<HTMLElement>('[data-keyboard-scope]'))
        .find(element => element.dataset.keyboardScope === scopeName);
      if (!root || hasKeyboardOverlay()) return;
      let last: HTMLElement | null = null;
      const restore = () => {
        if (!activeRef.current || hasKeyboardOverlay() || !root.isConnected || root.closest('[inert], [hidden]')) { stop(); return; }
        const active = document.activeElement;
        if (last && active !== document.body && active !== last && !root.contains(active)) { stop(); return; }
        const restored = key ? Array.from(root.querySelectorAll<HTMLElement>('[data-focus-key]')).find(element => element.dataset.focusKey === key) : undefined;
        const target = restored ?? (trigger?.isConnected ? trigger : root.querySelector<HTMLElement>('[tabindex="0"], button:not(:disabled)'));
        if (target && target !== document.activeElement) target.focus({ preventScroll: true });
        last = target ?? last;
      };
      const observer = new MutationObserver(restore);
      const stop = () => {
        observer.disconnect(); window.clearTimeout(timer);
        document.removeEventListener('keydown', stop, true); document.removeEventListener('pointerdown', stop, true);
        if (stopFocusRestore.current === stop) stopFocusRestore.current = null;
      };
      const timer = window.setTimeout(stop, 2500);
      observer.observe(root, { childList: true, subtree: true });
      document.addEventListener('keydown', stop, true); document.addEventListener('pointerdown', stop, true);
      stopFocusRestore.current = stop;
      restore();
    });
  };

  const chooseMenu = async (action: MenuAction) => {
    if (!menu || !scope) return;
    const target = menu.target;
    dismissMenu(true);
    if (action !== 'openFile' && action !== 'copyOid') { open(action, target); return; }
    try {
      if (action === 'openFile') {
        if (!callbacks.current.onOpenFile) throw new Error('当前窗口无法打开工作区文件');
        await callbacks.current.onOpenFile(target);
      }
      else {
        await copyOid(target);
      }
    } catch (failure) {
      if (current.current === scope) setToast({success: false, message: errText(failure)});
    }
  };

  const cancelExecution = async () => {
    const execution = scope?.execution;
    if (!scope || !execution || execution.cancellationRequested) return;
    execution.cancellationRequested = true;
    if (!execution.token) { setCancellation({phase: 'accepted'}); return; }
    setCancellation({phase: 'requesting'});
    try {
      const accepted = await operationsApi.cancel(execution.token);
      if (current.current !== scope || scope.execution !== execution) return;
      if (accepted) setCancellation({phase: 'accepted'});
      else {
        execution.cancellationRequested = false;
        setCancellation({phase: 'warning', message: '操作尚未进入可取消阶段，或已结束。若仍在执行，可以再次尝试取消。'});
      }
    } catch (failure) {
      if (current.current !== scope || scope.execution !== execution) return;
      execution.cancellationRequested = false;
      setCancellation({phase: 'warning', message: `无法请求取消：${errText(failure)}`});
    }
  };

  const submit: FormProps['submit'] = async (fields = {}) => {
    if (!dialog?.context || !scope || scope.execution) return;
    const {id, kind, target} = dialog;
    const execution: Execution = {token: dialog.context.token, cancellationRequested: false};
    scope.execution = execution;
    scope.reading++;
    setBusy(true);
    setCancellation(null);
    setProgress([]);
    setResult(null);
    setError(null);
    setDialog(value => value?.id === id ? {...value, error: undefined} : value);
    try {
      const head = dialog.context.head;
      const implicitTarget: Target | undefined = head && (kind === 'checkout' || kind === 'createTag') ? {kind: 'commit', name: head, oid: head} : undefined;
      const next = await operationsApi.execute(execution.token, {kind, target: target ?? implicitTarget, ...fields}, message => {
        const line = cleanProgress(message);
        if (current.current === scope && scope.execution === execution && line) setProgress(lines => [...lines.slice(-99), line]);
      });
      if (current.current !== scope) return;
      setResult(next);
      setContext(next.context);
      if (!next.success) setError(next.message);
      const stale = next.stale === true;
      const updatedWithConflict = !stale && next.changed && (next.context.state !== null || next.context.conflicts);
      if (next.success || updatedWithConflict) {
        closeDialog();
        setToast({success: next.success, message: next.message});
      } else {
        const message = stale ? '仓库状态发生变化。请核对更新后的信息，再确认执行。' : next.message;
        const requiresReselection = kind === 'discard' && (stale || next.message.includes('文件状态已变化'));
        setDialog(value => value?.id === id ? {...value, context: next.context, error: message, requiresReselection} : value);
      }
    } catch (failure) {
      if (current.current !== scope) return;
      const message = errText(failure);
      setError(message);
      setDialog(value => value?.id === id ? {...value, error: message} : value);
    } finally {
      scope.execution = null;
      if (current.current === scope) {
        setBusy(false);
        setCancellation(null);
        signal('operation');
      }
    }
  };

  const commit = async (message: string, identityRevision: string, statusSnapshot: string) => {
    if (!scope || scope.execution) return null;
    const execution: Execution = { token: '', cancellationRequested: false };
    scope.execution = execution;
    scope.reading++;
    setBusy(true);
    setCommitting(true);
    setError(null);
    setResult(null);
    setProgress([]);
    setCancellation(null);
    try {
      const latest = await operationsApi.context();
      if (current.current !== scope) return null;
      execution.token = latest.token;
      setContext(latest);
      if (execution.cancellationRequested) return { success: false, changed: false, message: '已取消提交。', context: latest } satisfies OperationResult;
      const next = await operationsApi.execute(latest.token, { kind: 'commit', message, identityRevision, statusSnapshot }, text => {
        const line = cleanProgress(text);
        if (current.current === scope && line) setProgress(lines => [...lines.slice(-99), line]);
      });
      if (current.current !== scope) return next;
      setContext(next.context);
      setResult(next);
      if (!next.success) setError(next.message);
      return next;
    } catch (failure) {
      if (current.current === scope) setError(errText(failure));
      throw failure;
    } finally {
      scope.execution = null;
      if (current.current === scope) {
        setBusy(false);
        setCommitting(false);
        setCancellation(null);
        signal('operation');
      }
    }
  };

  const value: Operations = {context, open, showMenu, showMenuAt, copyOid, copyText, busy, refreshVersion, result, error, progress, reloadContext,
    commit, cancelExecution, cancellation, committing};
  return <OperationsContext.Provider value={value}>
    {children}
    {menu && <ContextMenu key={menu.id} {...menu} label={`操作：${menu.target.name}`} items={menuItems(menu.target, context, busy)}
      onClose={dismissMenu} onChoose={action => void chooseMenu(action)} />}
    {dialog && <OperationDialog key={dialog.id} dialog={dialog} busy={busy} progress={progress} cancellation={cancellation} submit={submit}
      onCancelExecution={() => void cancelExecution()} onClose={closeDialog} onReload={reloadContext} />}
    {toast && <ProjectPortal><div className="operation-toast" data-danger={!toast.success || undefined} role={toast.success ? 'status' : 'alert'}>
      <span>{toast.message}</span><button className="operation-button" type="button" aria-label="关闭操作结果" onClick={() => setToast(null)}>关闭</button>
    </div></ProjectPortal>}
  </OperationsContext.Provider>;
}

const stateLabels = {merge: '合并', rebase: '变基', revert: '还原'};

export function RepositoryOperationBanner() {
  const {context, busy, open} = useRepositoryOperations();
  if (!context?.state && !context?.conflicts) return null;
  const state = context.state;
  return <section className="operation-banner" aria-label="仓库操作状态" data-danger={context.conflicts || undefined}>
    <span role="status">{state ? `${stateLabels[state]}进行中` : '工作区有未解决的冲突'}
      {state && context.conflicts ? ' · 解决冲突并暂存后可继续' : ''}</span>
    {state && <div className="operation-banner-actions">
      <button className="operation-button" type="button" disabled={busy || context.conflicts} onClick={() => open('continue')}>继续</button>
      <button className="operation-button" type="button" disabled={busy} onClick={() => open('abort')}>中止</button>
    </div>}
  </section>;
}
