import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ProjectPortal, useProjectActive } from '../../shared/project-scope';
import { listenOutsideInteraction } from '../../shared/outside-interaction';
import { submitFormWithKeyboard } from '../../shared/form-keyboard';
import type { Library } from './library';
import { addProject, inspectProject, pickProjectDirectory, projectNameError, type ProjectInspection } from './project';
import '../repository-operations/operations.css';

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function ProjectDialog({ parentId, sourceId, onClose, onCommit, onDuplicate }: {
  parentId: string | null; sourceId: string | null; onClose: () => void;
  onCommit: (library: Library, entryId?: string) => void; onDuplicate: (id: string, message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useProjectActive();
  const activeRef = useRef(active);
  activeRef.current = active;
  const form = useRef<HTMLFormElement>(null);
  const pathInput = useRef<HTMLInputElement>(null);
  const browseButton = useRef<HTMLButtonElement>(null);
  const restoreBrowseFocus = useRef(false);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const generation = useRef(0);
  const nameEdited = useRef(false);
  const alive = useRef(true);
  const running = useRef(false);
  const titleId = useId();
  const pathId = useId();
  const nameId = useId();
  const [path, setPath] = useState('');
  const [name, setName] = useState('');
  const [inspection, setInspection] = useState<ProjectInspection | null>(null);
  const [checking, setChecking] = useState(false);
  const [picking, setPicking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nameTouched, setNameTouched] = useState(false);
  const [retry, setRetry] = useState(0);
  const busy = picking || submitting;
  const nameError = projectNameError(name);

  useLayoutEffect(() => {
    const modal = dialog.current!;
    if (!active) { modal.close(); return; }
    restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modal.showModal(); pathInput.current?.focus();
    return () => {
      modal.close();
      if (activeRef.current && restoreFocus.current?.isConnected && !restoreFocus.current.closest('[hidden], [inert]')) {
        restoreFocus.current.focus({ preventScroll: true });
      }
    };
  }, [active]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; generation.current++; }; }, []);

  useEffect(() => {
    if (!active || busy) return;
    return listenOutsideInteraction(() => form.current ? [form.current] : [], onClose);
  }, [active, busy, onClose]);

  useLayoutEffect(() => {
    if (active && !busy && restoreBrowseFocus.current) {
      restoreBrowseFocus.current = false;
      browseButton.current?.focus({ preventScroll: true });
    }
  }, [active, busy]);

  useEffect(() => {
    const request = ++generation.current;
    setInspection(null); setInspectError(null);
    if (!path.trim()) { setChecking(false); return; }
    setChecking(true);
    const timer = window.setTimeout(() => {
      void inspectProject(path).then(result => {
        if (!alive.current || generation.current !== request) return;
        setInspection(result);
        if (!nameEdited.current) setName(result.name);
      }).catch(cause => {
        if (alive.current && generation.current === request) setInspectError(message(cause));
      }).finally(() => { if (alive.current && generation.current === request) setChecking(false); });
    }, 250);
    return () => { window.clearTimeout(timer); generation.current++; };
  }, [path, retry]);

  function changePath(value: string) {
    if (value === path) return;
    generation.current++; setPath(value); setInspection(null); setInspectError(null); setError(null);
    setChecking(Boolean(value.trim()));
  }

  async function browse() {
    if (running.current) return;
    running.current = true; setPicking(true); setError(null);
    try {
      const selected = await pickProjectDirectory(path || null, sourceId);
      if (alive.current && selected !== null) changePath(selected);
    } catch (cause) { if (alive.current) setError(message(cause)); }
    finally {
      running.current = false;
      if (alive.current) { restoreBrowseFocus.current = true; setPicking(false); }
    }
  }

  async function submit() {
    setNameTouched(true);
    if (running.current || checking || !inspection || nameError) return;
    running.current = true; setSubmitting(true); setError(null);
    try {
      const library = await addProject(parentId, name, inspection.path);
      if (!alive.current) return;
      onCommit(library, library.entries.find(entry => entry.kind === 'project' && entry.path === inspection.path)?.id);
    } catch (cause) {
      if (!alive.current) return;
      const duplicate = /^PROJECT_ALREADY_ADDED:([^:]+):([\s\S]*)$/.exec(message(cause));
      if (duplicate) onDuplicate(duplicate[1], duplicate[2]);
      else setError(message(cause));
    } finally { running.current = false; if (alive.current) setSubmitting(false); }
  }

  const action = inspection?.existingId ? '定位并更新' : inspection?.isRepository === false ? '初始化并添加' : '添加项目';
  return <ProjectPortal><dialog ref={dialog} className="operation-dialog library-dialog project-dialog" data-keyboard-tab-switch="true" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form ref={form} className="operation-dialog-content" onKeyDown={submitFormWithKeyboard}
      onSubmit={event => { event.preventDefault(); void submit(); }}>
      <header><h2 id={titleId}>新建项目</h2></header>
      <div className="operation-field"><label htmlFor={pathId}>项目目录</label><div className="project-path-field">
        <input ref={pathInput} id={pathId} className="operation-input" value={path} disabled={busy} required
          aria-invalid={!!inspectError || undefined} aria-describedby={inspectError ? `${pathId}-error` : undefined}
          placeholder="选择或输入本地项目目录" onChange={event => changePath(event.currentTarget.value)} />
        <button ref={browseButton} className="operation-button" type="button" disabled={busy} onClick={() => void browse()}>{picking ? '正在选择…' : '浏览…'}</button>
      </div></div>
      {checking && <p className="project-inspection" role="status">正在检查目录…</p>}
      {inspectError && <div className="project-field-error"><p id={`${pathId}-error`} role="alert">{inspectError}</p>
        <button className="operation-button" type="button" disabled={busy} onClick={() => setRetry(value => value + 1)}>重新检查</button></div>}
      {inspection && <>
        <p className="project-inspection">{inspection.existingId ? '该项目已添加。继续将定位该项目并补齐关联 worktree。'
          : inspection.isRepository ? '已识别为 Git 仓库。' : '此目录尚未初始化 Git，将在添加时初始化。'}</p>
        {inspection.path !== path && <p className="project-inspection" title={inspection.path}>仓库目录　{inspection.path}</p>}
        <label className="operation-field" htmlFor={nameId}>显示名称
          <input id={nameId} className="operation-input" value={name} disabled={busy} required aria-invalid={nameTouched && !!nameError || undefined}
            aria-describedby={nameTouched && nameError ? `${nameId}-error` : undefined} onBlur={() => setNameTouched(true)}
            onChange={event => { nameEdited.current = true; setName(event.currentTarget.value); setError(null); }} />
        </label>
        {nameTouched && nameError && <p className="project-field-error" id={`${nameId}-error`} role="alert">{nameError}</p>}
      </>}
      {error && <p className="operation-note" data-danger role="alert">{error}</p>}
      <footer className="operation-actions">
        <button className="operation-button" type="button" disabled={busy} onClick={onClose}>取消</button>
        <button className="operation-button" data-style="primary" type="submit" disabled={busy || checking || !inspection || !!nameError}>
          {submitting ? '正在添加…' : action}</button>
      </footer>
    </form>
  </dialog></ProjectPortal>;
}
