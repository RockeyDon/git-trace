import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ProjectPortal, useProjectActive } from '../../shared/project-scope';
import { listenOutsideInteraction } from '../../shared/outside-interaction';
import { submitFormWithKeyboard } from '../../shared/form-keyboard';
import type { LibraryEntry } from './library';
import { projectNameError } from './project';
import '../repository-operations/operations.css';

export type LibraryDialogState = { kind: 'create' | 'rename' | 'delete'; entry?: LibraryEntry };

export function LibraryDialog({ state, busy, error, counts, onSubmit, onClose }: {
  state: LibraryDialogState; busy: boolean; error: string | null; onSubmit: (name: string) => void; onClose: () => void;
  counts?: { folders: number; projects: number };
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useProjectActive();
  const activeRef = useRef(active);
  activeRef.current = active;
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const errorId = useId();
  const [name, setName] = useState(state.kind === 'rename' ? state.entry!.name : '');
  const [touched, setTouched] = useState(false);
  const deleting = state.kind === 'delete';
  const folder = state.entry?.kind === 'folder';
  const title = state.kind === 'create' ? '新建文件夹' : deleting ? folder ? '移除文件夹' : '从项目列表移除' : '重命名';
  const nameError = deleting ? null : projectNameError(name);
  useLayoutEffect(() => {
    const element = dialog.current!;
    if (!active) { element.close(); return; }
    restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    if (deleting) cancel.current?.focus();
    else { input.current?.focus(); input.current?.select(); }
    return () => {
      element.close();
      if (activeRef.current && restoreFocus.current?.isConnected && !restoreFocus.current.closest('[hidden], [inert]')) {
        restoreFocus.current.focus({ preventScroll: true });
      }
    };
  }, [active, deleting]);
  useEffect(() => {
    if (!active || busy || deleting) return;
    return listenOutsideInteraction(() => form.current ? [form.current] : [], onClose);
  }, [active, busy, deleting, onClose]);
  return <ProjectPortal><dialog ref={dialog} className="operation-dialog library-dialog" data-keyboard-tab-switch="true" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form ref={form} className="operation-dialog-content" onKeyDown={event => submitFormWithKeyboard(event, deleting)} onSubmit={event => {
      event.preventDefault(); setTouched(true); if (!busy && !nameError) onSubmit(name);
    }}>
      <header><h2 id={titleId} data-danger={deleting || undefined}>{title}</h2>
        {state.entry && <p className="operation-target-name library-dialog-target">{state.entry.name}</p>}</header>
      {deleting ? <p className="operation-note">{folder
        ? `将从项目列表移除此文件夹及其中 ${counts?.folders ?? 0} 个文件夹、${counts?.projects ?? 0} 个项目。磁盘上的项目文件会保留。`
        : '将从项目库移除此项目。磁盘上的项目文件会保留。'}</p>
        : <label className="operation-field">名称
          <input ref={input} className="operation-input" value={name} disabled={busy} required onBlur={() => setTouched(true)}
            aria-invalid={touched && !!nameError || undefined} aria-describedby={touched && nameError ? errorId : undefined}
            onChange={event => setName(event.currentTarget.value)} /></label>}
      {touched && nameError && <p className="project-field-error" id={errorId} role="alert">{nameError}</p>}
      {error && <p className="operation-note" data-danger role="alert">{error}</p>}
      <footer className="operation-actions">
        <button ref={cancel} className="operation-button" type="button" disabled={busy} onClick={onClose}>取消</button>
        <button className="operation-button" data-style={deleting ? 'danger' : 'primary'} type="submit" disabled={busy || !!nameError}>
          {busy ? '处理中…' : title}</button>
      </footer>
    </form>
  </dialog></ProjectPortal>;
}
