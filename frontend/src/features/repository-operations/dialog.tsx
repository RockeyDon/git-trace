import { useId, useLayoutEffect, useRef } from 'react';
import type { JSX } from 'react';
import { ProjectPortal, useProjectActive, useProjectScope } from '../../shared/project-scope';
import { shortRef } from './defaults';
import { OperationActionsContext, type FormProps } from './form-controls';
import { MergeForm, RebaseForm, ResetForm, RevertForm } from './history-forms';
import { dangerous, labels } from './menu';
import { FetchForm, PullForm, PushForm } from './network-forms';
import { CheckoutForm, DeleteRefForm, RenameForm, TagForm, TrackForm } from './ref-forms';
import type { Context, OperationKind, Target } from './types';
import { ApplyStashForm, CreateStashForm, DeleteStashForm, DiscardForm, RecoveryForm } from './worktree-forms';

const forms: Record<OperationKind, (props: FormProps) => JSX.Element> = {
  commit: () => <p>请在文件状态区填写提交说明。</p>,
  checkout: CheckoutForm, pull: PullForm, merge: MergeForm, rebase: RebaseForm, push: PushForm, track: TrackForm, rename: RenameForm,
  deleteBranch: props => <DeleteRefForm {...props} kind="deleteBranch" />, deleteRemoteBranch: props => <DeleteRefForm {...props} kind="deleteRemoteBranch" />,
  deleteTag: props => <DeleteRefForm {...props} kind="deleteTag" />, createTag: TagForm, applyStash: ApplyStashForm, deleteStash: DeleteStashForm,
  revert: RevertForm, reset: ResetForm, discard: DiscardForm, createStash: CreateStashForm, fetch: FetchForm,
  continue: props => <RecoveryForm {...props} abort={false} />, abort: props => <RecoveryForm {...props} abort />,
};

export type DialogState = { id: number; kind: OperationKind; target?: Target; context: Context | null; error?: string; requiresReselection?: boolean };
export type CancellationState = { phase: 'requesting' | 'accepted' } | { phase: 'warning'; message: string };

export function OperationDialog({ dialog, busy, progress, cancellation, submit, onCancelExecution, onClose, onReload }: {
  dialog: DialogState; busy: boolean; progress: string[]; submit: FormProps['submit']; onClose: () => void; onReload: () => Promise<Context | null>;
  cancellation: CancellationState | null; onCancelExecution: () => void;
}) {
  const active = useProjectActive();
  const project = useProjectScope();
  const { kind, target, context, error } = dialog;
  const ref = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const progressRegion = useRef<HTMLElement>(null);
  const userMoved = useRef(false);
  const initialized = useRef(false);
  const previouslyBusy = useRef(false);
  const executionOrigin = useRef<HTMLElement | null>(null);
  const executionSelection = useRef<{ start: number; end: number } | null>(null);
  const destructive = dangerous.has(kind);
  const title = useId();
  useLayoutEffect(() => {
    const modal = ref.current;
    if (!modal) return;
    if (!active) { modal.close(); return; }
    modal.showModal();
    cancel.current?.focus({preventScroll: true});
    return () => modal.close();
  }, [destructive, active, project?.portalHost]);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const moved = (event: Event) => { if (event.isTrusted) userMoved.current = true; };
    element.addEventListener('keydown', moved, true);
    element.addEventListener('pointerdown', moved, true);
    return () => {
      element.removeEventListener('keydown', moved, true);
      element.removeEventListener('pointerdown', moved, true);
    };
  }, []);
  useLayoutEffect(() => {
    if (!active || !context || initialized.current) return;
    initialized.current = true;
    if (destructive) { cancel.current?.focus({ preventScroll: true }); return; }
    if (userMoved.current) return;
    ref.current?.querySelector<HTMLElement>('input:not([readonly]):not(:disabled), textarea:not([readonly]):not(:disabled), [role="combobox"]')
      ?.focus({ preventScroll: true });
  }, [active, context, destructive]);
  useLayoutEffect(() => {
    if (!active) return;
    if (busy) cancel.current?.focus({ preventScroll: true });
    else if (previouslyBusy.current && error) {
      const field = ref.current?.querySelector<HTMLElement>('input:not([readonly]):not(:disabled), textarea:not([readonly]):not(:disabled)');
      const origin = executionOrigin.current;
      const target = destructive ? cancel.current : origin?.isConnected && !origin.matches(':disabled') ? origin : field ?? cancel.current;
      target?.focus({ preventScroll: true });
      if (executionSelection.current && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
        target.setSelectionRange(executionSelection.current.start, executionSelection.current.end);
      }
    }
    previouslyBusy.current = busy;
  }, [active, busy, error, destructive]);
  const Form = forms[kind];
  const conflict = context?.state && kind !== 'continue' && kind !== 'abort';
  const branchMoved = context && target?.oid && (target.kind === 'localBranch' || target.kind === 'remoteBranch')
    && context.branches.find(branch => branch.name === target.name)?.oid !== target.oid;
  const showForm = context && !conflict && !branchMoved && !dialog.requiresReselection;
  const usesIdentity = ['pull', 'merge', 'rebase', 'revert', 'continue', 'createStash', 'createTag'].includes(kind)
    || (kind === 'discard' && target?.group === 'staged');
  const cancelPending = busy && (cancellation?.phase === 'requesting' || cancellation?.phase === 'accepted');
  const cancelAction = <button ref={cancel} className="operation-button" type="button" aria-disabled={cancelPending}
    onClick={busy ? () => { if (!cancelPending) onCancelExecution(); } : onClose}>
    {busy ? cancellation?.phase === 'accepted' ? '等待结束…' : cancellation?.phase === 'requesting' ? '正在请求取消…' : '取消执行' : error ? '关闭' : '取消'}
  </button>;
  const progressContent = busy && <section ref={progressRegion} tabIndex={-1} className="operation-progress" aria-label="操作进度" aria-busy="true">
    <span role="status">{progress.at(-1) || '正在执行…'}</span>
    {cancellation?.phase === 'warning' && <p className="operation-note" data-danger role="alert">{cancellation.message}</p>}
    {cancellation?.phase === 'accepted' && <p role="status">已请求取消，正在等待执行结束。已完成的改动不会自动撤销。</p>}
    {progress.length > 1 && <details><summary>查看输出</summary><pre>{progress.join('\n')}</pre></details>}
  </section>;
  return <ProjectPortal><dialog ref={ref} className="operation-dialog" data-keyboard-overlay="true"
    data-keyboard-tab-switch={busy || !destructive ? 'true' : undefined} aria-labelledby={title} onSubmitCapture={() => {
    const active = document.activeElement;
    executionOrigin.current = active instanceof HTMLElement ? active : null;
    executionSelection.current = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
      ? { start: active.selectionStart ?? 0, end: active.selectionEnd ?? 0 } : null;
  }} onCancel={event => {
    event.preventDefault(); if (!busy) onClose();
  }}>
    <div className="operation-dialog-content">
      <header><h2 id={title} data-danger={destructive || undefined}>{labels[kind]}</h2>
        {target && <div className="operation-target">
          <span className="operation-target-name" title={target.name}>
            {target.kind.endsWith('Branch') || target.kind === 'tag' ? shortRef(target.name)
              : target.name === target.oid ? target.name.slice(0, 12) : target.name}
          </span>
          {target.oid && target.name !== target.oid && <span className="operation-target-oid" title={target.oid}>{target.oid.slice(0, 12)}</span>}
        </div>}
        {target?.label && target.label !== target.name && <p className="operation-target-label" title={target.label}>{target.label}</p>}
      </header>
      {usesIdentity && context?.identity && <p className="operation-note">
        提交身份 · {context.identity.name} &lt;{context.identity.email}&gt;
      </p>}
      {usesIdentity && context?.identityIssue && <div className="operation-note" data-danger>
        <p>{context.identityIssue}</p>
        <button className="operation-button" type="button" disabled={busy} onClick={() => {
          onClose();
          window.dispatchEvent(new CustomEvent('identity-open', { detail: { runtimeId: project?.runtimeId } }));
        }}>选择提交身份</button>
      </div>}
      {error && <p className="operation-note" data-danger role="alert">{error}</p>}
      {context ? conflict ? <p className="operation-note" data-danger>当前有尚未完成的操作，请先继续或中止该操作。</p>
        : branchMoved || dialog.requiresReselection ? <p className="operation-note" data-danger>请关闭此窗口，在刷新后的列表中重新选择目标。</p>
          : <OperationActionsContext.Provider value={{ cancel: cancelAction, progress: progressContent }}>
            <Form context={context} target={target} busy={busy} submit={submit} />
          </OperationActionsContext.Provider>
        : error ? <button className="operation-button" type="button" onClick={() => void onReload()}>重新读取仓库状态</button>
          : <p className="operation-note" role="status">正在读取仓库状态…</p>}
      {!showForm && <>{progressContent}<footer className="operation-actions">{cancelAction}</footer></>}
    </div>
  </dialog></ProjectPortal>;
}
