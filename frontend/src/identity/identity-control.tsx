import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Icon } from '../shared/icons';
import { listenOutsideInteraction } from '../shared/outside-interaction';
import { useIdentity } from './provider';
import type { Identity } from './store';
import './identity-control.css';

const statusLabels = { confirmed: '已确认', unconfirmed: '待确认', conflict: '配置冲突', missing: '未配置' };

export function IdentityControl() {
  const identity = useIdentity();
  const { state, loading, busy, error } = identity;
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'menu' | 'add' | 'manage'>('menu');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [validation, setValidation] = useState<string | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState<{ id: string; revision: string } | null>(null);
  const deleting = state?.identities.find(account => account.id === deleteConfirmation?.id) ?? null;
  const root = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const unavailable = busy || loading;
  const close = (restore = false) => { setOpen(false); if (restore) trigger.current?.focus(); };
  const actual = state?.effective;
  const label = actual ? `${actual.name || '未配置名称'} <${actual.email || '未配置邮箱'}>` : '未配置名称 <未配置邮箱>';
  const status = error ? '读取失败' : state ? statusLabels[state.status] : '读取中…';
  useEffect(() => {
    const reveal = () => { setOpen(true); setView('menu'); void identity.load(); };
    window.addEventListener('identity-open', reveal);
    return () => window.removeEventListener('identity-open', reveal);
  }, [identity.load]);
  useEffect(() => {
    if (!open) return;
    return listenOutsideInteraction(() => root.current ? [root.current] : [], () => close());
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const panel = popup.current;
    const target = view === 'add' ? panel?.querySelector<HTMLElement>('input')
      : panel?.querySelector<HTMLElement>('[aria-checked="true"]:not([aria-disabled="true"])')
        ?? panel?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])')
        ?? panel?.querySelector<HTMLElement>('button:not(:disabled)');
    target?.focus();
  }, [open, view, deleteConfirmation?.id]);
  useEffect(() => {
    if (!deleteConfirmation || busy || !state || deleteConfirmation.revision === state.revision) return;
    setDeleteConfirmation(null);
    setValidation('身份关联已变化，请重新确认删除。');
  }, [deleteConfirmation, busy, state]);
  useEffect(() => {
    if (!open || loading || view !== 'menu') return;
    const active = document.activeElement;
    if (popup.current?.contains(active) && active?.getAttribute('role')?.startsWith('menuitem')
      && active.getAttribute('aria-disabled') !== 'true') return;
    const selected = popup.current?.querySelector<HTMLElement>('[aria-checked="true"]:not([aria-disabled="true"])');
    (selected ?? popup.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])'))?.focus();
  }, [open, loading, state?.revision, view]);
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (view !== 'menu' || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(popup.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])') ?? []);
    const current = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (current + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
    event.preventDefault(); items[next]?.focus();
  };
  const show = (next: typeof view) => { setValidation(null); setDeleteConfirmation(null); setView(next); };
  const select = async (account: Identity) => { if (await identity.select(account.id)) close(true); };
  const confirm = async () => { if (await identity.confirm()) close(true); };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !email.trim()) { setValidation('请填写名称和邮箱。'); return; }
    setValidation(null);
    const created = await identity.create(name.trim(), email.trim());
    if (!created) return;
    const account = created.identities.find(value => value.name === name.trim() && value.email === email.trim());
    if (!account) { setValidation('保存后未找到对应身份，请重新读取。'); return; }
    if (await identity.select(account.id)) { setName(''); setEmail(''); close(true); }
  };
  const remove = async () => {
    if (deleting && deleteConfirmation && await identity.remove(deleting.id, deleteConfirmation.revision)) setDeleteConfirmation(null);
  };
  const activate = (event: KeyboardEvent<HTMLElement>, run: () => void) => {
    if (!event.repeat && ['Enter', ' '].includes(event.key)) { event.preventDefault(); if (!unavailable) run(); }
  };
  const item = (text: string, run: () => void, disabled = unavailable) => <div role="menuitem" tabIndex={disabled ? -1 : 0}
    aria-disabled={disabled} className="identity-menu-action" onClick={() => { if (!disabled) run(); }}
    onKeyDown={event => { if (!disabled) activate(event, run); }}>{text}</div>;
  return <div ref={root} className="identity-control">
    <button ref={trigger} type="button" className="identity-trigger" aria-label="提交身份" title={[label, status, error || state?.issue].filter(Boolean).join('\n')}
      aria-haspopup={view === 'menu' ? 'menu' : 'dialog'} aria-expanded={open} aria-controls={open ? id : undefined} data-status={state?.status ?? 'missing'}
      onClick={() => { setOpen(value => !value); if (!open) { setView('menu'); void identity.load(); } }}>
      <span className="identity-current">{label}</span><span className="identity-status">{busy ? '处理中…' : loading ? '读取中…' : status}</span>
      <Icon name="chevronDown" />
    </button>
    {open && <div ref={popup} id={id} className="identity-popup" role={view === 'menu' ? 'menu' : 'dialog'} aria-label="提交身份" onKeyDown={keyDown}>
      <header><strong>{view === 'add' ? '添加身份' : view === 'manage' ? '管理身份' : '提交身份'}</strong>
        <button type="button" className="identity-text-button" onClick={() => close(true)}>关闭</button></header>
      <p className="identity-actual">{label}</p>
      {state?.issue && <p className="identity-issue">{state.issue}</p>}
      {(validation || error) && <p className="identity-error" role="alert">{validation || error}</p>}
      {view === 'menu' && <>
        <div className="identity-accounts">
          {state?.identities.map(account => <div key={account.id} role="menuitemradio" aria-checked={state.selectedId === account.id}
            aria-disabled={unavailable} tabIndex={unavailable ? -1 : 0} className="identity-account" onClick={() => { if (!unavailable) void select(account); }}
            onKeyDown={event => activate(event, () => void select(account))}>
            <span>{account.name} &lt;{account.email}&gt;</span>{state.selectedId === account.id && <Icon name="check" />}
          </div>)}
          {state && !state.identities.length && <p className="identity-empty">尚未添加身份</p>}
        </div>
        {state?.status !== 'confirmed' && item('确认当前身份', () => void confirm(), unavailable || !actual?.name || !actual.email || state?.status === 'conflict')}
        {item('添加身份', () => show('add'))}
        {item('管理身份', () => show('manage'))}
        {item('重新读取', () => void identity.load(), busy)}
      </>}
      {view === 'add' && <form className="identity-form" onSubmit={event => void save(event)}>
        <label>名称<input autoComplete="name" value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
        <label>邮箱<input autoComplete="email" value={email} disabled={busy} onChange={event => setEmail(event.target.value)} /></label>
        <div className="identity-actions"><button type="button" className="identity-text-button" onClick={() => show('menu')}>取消</button>
          <button type="submit" className="identity-save" disabled={unavailable}>保存并使用</button></div>
      </form>}
      {view === 'manage' && <>
        {deleting ? <div className="identity-delete-confirm">
          <p>删除 {deleting.name} &lt;{deleting.email}&gt;？</p>
          <p>将解除 {deleting.repositoryCount} 个仓库的身份关联，仓库中的 Git 名称和邮箱会保留。</p>
          {deleting.repositories.length > 0 && <ul className="identity-repositories">{deleting.repositories.map(path => <li key={path}>{path}</li>)}</ul>}
          <div className="identity-actions"><button type="button" className="identity-text-button" disabled={busy} onClick={() => setDeleteConfirmation(null)}>取消</button>
            <button type="button" className="identity-danger" disabled={unavailable} onClick={() => void remove()}>确认删除</button></div>
        </div> : <div className="identity-managed-list">{state?.identities.map(account => <div key={account.id} className="identity-managed-account">
          <div><p>{account.name} &lt;{account.email}&gt;</p><span>已关联 {account.repositoryCount} 个仓库</span></div>
          <button type="button" className="identity-text-button" disabled={unavailable}
            onClick={() => setDeleteConfirmation({ id: account.id, revision: state.revision })}>删除</button>
        </div>)}{state && !state.identities.length && <p className="identity-empty">尚未添加身份</p>}</div>}
        <div className="identity-actions"><button type="button" className="identity-text-button" onClick={() => show('menu')}>返回</button></div>
      </>}
    </div>}
  </div>;
}
