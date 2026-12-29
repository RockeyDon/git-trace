import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ProjectPortal, useProjectActive } from '../../shared/project-scope';
import { useWorktreeClose } from '../../shared/worktree-close';
import { invoke } from '@tauri-apps/api/core';
import { listenOutsideInteraction } from '../../shared/outside-interaction';
import { submitFormWithKeyboard } from '../../shared/form-keyboard';
import { SelectField } from '../repository-operations/form-controls';
import type { Library, LibraryEntry } from './library';
import { projectNameError } from './project';
import { createWorktree, loadWorktreeContext, loadRemovalContext, removeWorktree, type WorktreeContext, type RemovalContext } from './worktree';
import '../repository-operations/operations.css';

export type WorktreeDialogState = { kind: 'worktree-create' | 'worktree-remove'; entry: LibraryEntry };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const directoryParts = (path: string) => {
  const normalized = path.replace(/\/+$/, '');
  const separator = normalized.lastIndexOf('/');
  return { parent: normalized.slice(0, separator) || '/', folder: normalized.slice(separator + 1) };
};

export function WorktreeDialog({ state, onClose, onCommit }: {
  state: WorktreeDialogState; onClose: () => void; onCommit: (library: Library, entryId?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const projectActive = useProjectActive();
  const closeWorktree = useWorktreeClose();
  const form = useRef<HTMLFormElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const branchInput = useRef<HTMLInputElement>(null);
  const browse = useRef<HTMLButtonElement>(null);
  const restoreBrowseFocus = useRef(false);
  const focusBranchMode = useRef(false);
  const userNavigated = useRef(false);
  const nameEdited = useRef(false);
  const folderEdited = useRef(false);
  const branchDrafts = useRef({ new: '', existing: '' });
  const mounted = useRef(true);
  const initialized = useRef(false);
  const submitting = useRef(false);
  const titleId = useId();
  const parentId = useId();
  const [context, setContext] = useState<WorktreeContext | null>(null);
  const [removal, setRemoval] = useState<RemovalContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [name, setName] = useState('');
  const [parentPath, setParentPath] = useState('');
  const [folder, setFolder] = useState('');
  const [branchMode, setBranchMode] = useState<'new' | 'existing'>('new');
  const [branch, setBranch] = useState('');
  const [startPoint, setStartPoint] = useState('');
  const removing = state.kind === 'worktree-remove';
  const title = removing ? '删除 worktree' : '创建 worktree';
  const path = `${parentPath.replace(/\/+$/, '')}/${folder}`;
  const folderError = folder ? projectNameError(folder) : null;
  const nameError = name ? projectNameError(name) : null;

  useLayoutEffect(() => {
    const element = dialog.current!;
    if (!projectActive) { element.close(); return; }
    element.showModal();
    if (removing) cancel.current?.focus();
    return () => element.close();
  }, [projectActive, removing]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!projectActive || removing || busy) return;
    return listenOutsideInteraction(() => form.current ? [form.current] : [], onClose);
  }, [projectActive, busy, onClose, removing]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    const load = async () => {
      try {
        if (removing) {
          const result = await loadRemovalContext(state.entry.id);
          if (active) setRemoval(result);
        } else {
          const result = await loadWorktreeContext(state.entry.id);
          if (active) {
            setContext(result);
            if (!initialized.current) {
              const parts = directoryParts(result.defaultPath);
              setName(result.defaultName); setParentPath(parts.parent); setFolder(parts.folder); setStartPoint(result.defaultStartPoint);
              initialized.current = true;
            }
          }
        }
      } catch (cause) { if (active) setError(message(cause)); }
      finally { if (active) setLoading(false); }
    };
    void load();
    return () => { active = false; };
  }, [removing, reload, state.entry.id]);
  useLayoutEffect(() => {
    if (!projectActive || loading || removing || !context) return;
    if (!userNavigated.current && (document.activeElement === cancel.current || document.activeElement === dialog.current || document.activeElement === document.body)) {
      branchInput.current?.focus({ preventScroll: true });
    }
  }, [projectActive, context, loading, removing]);
  useLayoutEffect(() => {
    if (projectActive && !busy && restoreBrowseFocus.current) {
      restoreBrowseFocus.current = false;
      browse.current?.focus({ preventScroll: true });
    }
  }, [projectActive, busy]);
  useLayoutEffect(() => {
    if (!projectActive || !focusBranchMode.current) return;
    focusBranchMode.current = false;
    const target = branchMode === 'new' ? branchInput.current : form.current?.querySelector<HTMLElement>('[role="combobox"]');
    target?.focus({ preventScroll: true });
  }, [branchMode]);

  function retry() { setError(null); setReload(value => value + 1); }

  async function pickDirectory() {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setPicking(true); setError(null);
    try {
      const result = await invoke<unknown>('worktree_pick_directory', { id: state.entry.id, initialPath: parentPath });
      if (result !== null && typeof result !== 'string') throw new Error('目录选择返回了无效数据。');
      if (mounted.current && typeof result === 'string') setParentPath(result);
    } catch (cause) { if (mounted.current) setError(message(cause)); }
    finally {
      submitting.current = false;
      if (mounted.current) { restoreBrowseFocus.current = true; setBusy(false); setPicking(false); }
    }
  }

  function changeBranch(value: string, mode = branchMode) {
    branchDrafts.current[mode] = value;
    setBranch(value); setError(null);
    if (!context) return;
    const suffix = value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/^[. ]+|[. ]+$/g, '');
    if (!nameEdited.current) setName(suffix ? `${state.entry.name} · ${suffix}` : context.defaultName);
    if (!folderEdited.current) {
      const source = directoryParts(context.sourcePath).folder;
      setFolder(suffix ? `${source}-${suffix}` : directoryParts(context.defaultPath).folder);
    }
  }

  function changeMode(mode: 'new' | 'existing') {
    focusBranchMode.current = mode !== branchMode;
    setBranchMode(mode);
    const value = branchDrafts.current[mode] || (mode === 'existing' ? context?.localBranches.find(item => !item.worktreePath)?.name ?? '' : '');
    changeBranch(value, mode);
  }

  async function submit() {
    if (loading || submitting.current) return;
    submitting.current = true; setBusy(true); setError(null);
    try {
      if (removing && removal) {
        const closed = await closeWorktree(removal.path, async closeToken => {
          const result = await removeWorktree(state.entry.id, removal.token, closeToken);
          if (mounted.current) onCommit(result);
        });
        if (!closed) return;
      } else if (!removing && context) {
        const result = await createWorktree({ id: state.entry.id, name, path, branchMode, branch, startPoint });
        if (mounted.current) onCommit(result.library, result.entryId);
      }
    } catch (cause) {
      if (!mounted.current) return;
      setError(message(cause));
      if (removing) { setRemoval(null); setReload(value => value + 1); }
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const localChoices = context?.localBranches.map(item => ({ value: item.name, label: item.name,
    disabled: !!item.worktreePath, reason: item.worktreePath ? `已在 ${item.worktreePath} 使用` : undefined })) ?? [];
  const source = context?.worktrees.find(worktree => worktree.path === context.sourcePath);
  const sourceLabel = source?.branch ?? source?.head?.slice(0, 8);
  const startChoices = context ? [{ value: 'HEAD', label: sourceLabel ? `当前提交（${sourceLabel}）` : '当前提交（HEAD）' },
    ...context.localBranches.map(item => ({ value: `refs/heads/${item.name}`, label: item.name })),
    ...context.remoteBranches.map(item => ({ value: `refs/remotes/${item}`, label: item }))] : [];
  const occupied = branchMode === 'existing' && !!context?.localBranches.find(item => item.name === branch)?.worktreePath;
  const blocked = loading || busy || (removing ? !removal?.canRemove : !context || !name.trim() || !parentPath.trim() || !folder.trim()
    || !!folderError || !!nameError || !branch.trim() || occupied || (branchMode === 'new' && !startPoint));
  const counts = removal ? [
    { label: '已暂存', value: removal.status.stagedChanges }, { label: '未暂存', value: removal.status.unstagedChanges },
    { label: '未跟踪', value: removal.status.untrackedFiles }, { label: '已忽略', value: removal.status.ignoredFiles },
  ].filter(item => item.value > 0) : [];
  return <ProjectPortal><dialog ref={dialog} className="operation-dialog library-dialog worktree-dialog" data-keyboard-tab-switch="true" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form ref={form} className="operation-dialog-content" aria-busy={busy || loading}
      onFocusCapture={event => {
        const target = event.target as EventTarget;
        if (target instanceof HTMLElement && target !== cancel.current) userNavigated.current = true;
      }}
      onKeyDown={event => submitFormWithKeyboard(event, removing)}
      onSubmit={event => { event.preventDefault(); if (!blocked) void submit(); }}>
      <header><h2 id={titleId} data-danger={removing || undefined}>{title}</h2>
        <p className="operation-target-name library-dialog-target">{state.entry.name}</p></header>
      {loading && <p className="operation-note" role="status">正在读取 worktree…</p>}
      {!removing && context && <fieldset className="worktree-fields" disabled={busy || loading}>
        <div className="worktree-branch-mode" role="group" aria-label="分支方式">
          <button type="button" aria-pressed={branchMode === 'new'} onClick={() => changeMode('new')}>创建新分支</button>
          <button type="button" aria-pressed={branchMode === 'existing'} onClick={() => changeMode('existing')}>使用已有分支</button>
        </div>
        {branchMode === 'new' ? <>
          <label className="operation-field">新分支名称<input ref={branchInput} className="operation-input" value={branch} required
            autoComplete="off" onChange={event => changeBranch(event.currentTarget.value)} /></label>
          <SelectField label="基于分支或提交" searchable choices={startChoices} value={startPoint}
            onChange={value => { setStartPoint(value); setError(null); }} disabled={busy || loading} />
        </> : <SelectField label="本地分支" searchable choices={localChoices} value={branch} onChange={value => changeBranch(value)} disabled={busy || loading} />}
        {branchMode === 'existing' && !localChoices.some(choice => !choice.disabled) && <p className="operation-note">当前没有可用的本地分支。</p>}
        <div className="operation-field"><label htmlFor={parentId}>存放位置</label><span className="worktree-path-field">
          <input id={parentId} className="operation-input" value={parentPath} required
            onChange={event => { setParentPath(event.currentTarget.value); setError(null); }} />
          <button ref={browse} className="operation-button" type="button" disabled={busy || loading} onClick={() => void pickDirectory()}>
            {picking ? '正在选择…' : '浏览…'}</button>
        </span></div>
        <label className="operation-field">文件夹名称<input className="operation-input" value={folder} required aria-invalid={!!folderError || undefined}
          onChange={event => { folderEdited.current = true; setFolder(event.currentTarget.value); setError(null); }} /></label>
        {folderError && <p className="operation-note" data-danger role="alert">{folderError}</p>}
        <label className="operation-field worktree-path-preview">完整路径<input className="operation-input" value={path} readOnly /></label>
        <label className="operation-field">显示名称<input className="operation-input" value={name} required aria-invalid={!!nameError || undefined}
          onChange={event => { nameEdited.current = true; setName(event.currentTarget.value); setError(null); }} /></label>
        {nameError && <p className="operation-note" data-danger role="alert">{nameError}</p>}
      </fieldset>}
      {removing && removal && <>
        <p className="operation-note">将关闭此 worktree 的窗口、结束其中的终端会话，并删除磁盘目录。分支会保留。</p>
        <label className="operation-field">分支<input className="operation-input" value={removal.branch ?? '游离 HEAD'} readOnly /></label>
        <label className="operation-field worktree-path-preview">完整路径<input className="operation-input" value={removal.path} readOnly /></label>
        {counts.length > 0 && <dl className="worktree-removal-summary">{counts.map(item => <div key={item.label}>
          <dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>}
        {removal.reason && <p className="operation-note" data-danger role="alert">{removal.reason}</p>}
        {!removal.canRemove && <button className="operation-button" type="button" disabled={busy || loading} onClick={retry}>重新检查</button>}
      </>}
      {error && <p className="operation-note" data-danger role="alert">{error}</p>}
      {!loading && !(removing ? removal : context) && <button className="operation-button" type="button" onClick={retry}>重新读取</button>}
      <footer className="operation-actions">
        <button ref={cancel} className="operation-button" type="button" disabled={busy} onClick={onClose}>取消</button>
        <button className="operation-button" data-style={removing ? 'danger' : 'primary'} type="submit" disabled={blocked}>
          {picking ? title : busy ? removing ? '正在删除…' : '正在创建…' : title}</button>
      </footer>
    </form>
  </dialog></ProjectPortal>;
}
