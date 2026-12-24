import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LibraryEntry } from './library';
import '../repository-operations/operations.css';

export type LibraryDialogState = { kind: 'create' | 'add' | 'rename' | 'delete'; entry?: LibraryEntry };

export function LibraryDialog({ state, busy, error, counts, onSubmit, onClose }: {
  state: LibraryDialogState; busy: boolean; error: string | null; onSubmit: (name: string) => void; onClose: () => void;
  counts?: { folders: number; projects: number };
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [name, setName] = useState(state.kind === 'rename' ? state.entry!.name : '');
  const deleting = state.kind === 'delete';
  const adding = state.kind === 'add';
  const title = state.kind === 'create' ? '新建文件夹' : adding ? '新建项目' : deleting ? '删除' : '重命名';
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    if (deleting) cancel.current?.focus();
    else { input.current?.focus(); input.current?.select(); }
    return () => element.close();
  }, [deleting]);
  return createPortal(<dialog ref={dialog} className="operation-dialog library-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form className="operation-dialog-content" onSubmit={event => { event.preventDefault(); if (!busy && (deleting || adding || name.trim())) onSubmit(name); }}>
      <header><h2 id={titleId} data-danger={deleting || undefined}>{title}</h2>
        {state.entry && <p className="operation-target-name library-dialog-target">{state.entry.name}</p>}</header>
      {deleting ? <p className="operation-note">{state.entry?.kind === 'folder'
        ? `将从项目库移除此文件夹及其中 ${counts?.folders ?? 0} 个文件夹、${counts?.projects ?? 0} 个项目。磁盘上的项目文件会保留。`
        : '将从项目库移除此项目。磁盘上的项目文件会保留。'}</p>
        : <label className="operation-field">{adding ? '显示名称（可选）' : '名称'}
          <input ref={input} className="operation-input" value={name} disabled={busy} required={!adding}
            placeholder={adding ? '使用文件夹名称' : undefined} onChange={event => setName(event.currentTarget.value)} /></label>}
      {error && <p className="operation-note" data-danger role="alert">{error}</p>}
      <footer className="operation-actions">
        <button ref={cancel} className="operation-button" type="button" disabled={busy} onClick={onClose}>取消</button>
        <button className="operation-button" data-style={deleting ? 'danger' : 'primary'} type="submit" disabled={busy || (!deleting && !adding && !name.trim())}>
          {busy ? '处理中…' : adding ? '选择项目目录' : title}</button>
      </footer>
    </form>
  </dialog>, document.body);
}
