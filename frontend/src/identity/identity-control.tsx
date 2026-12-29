import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ProjectPortal, useProjectActive, useProjectScope } from '../shared/project-scope';
import { Icon } from '../shared/icons';
import { listenOutsideInteraction } from '../shared/outside-interaction';
import { submitFormWithKeyboard } from '../shared/form-keyboard';
import { shortcutAria, shortcutLabel } from '../shared/shortcuts';
import { useIdentity } from './provider';
import { useTheme } from '../theme/runtime';
import { avatarText, darkAvatarColor, lightAvatarColor } from './avatar';
import type { Identity } from './store';
import './identity-control.css';
import { focusAdjacentAfter } from '../shared/keyboard-focus';

const statusLabels = { confirmed: '已确认', unconfirmed: '待确认', conflict: '配置冲突', missing: '未配置' };

export function IdentityControl({ composer = false }: { composer?: boolean }) {
  const active = useProjectActive();
  const activeRef = useRef(active);
  activeRef.current = active;
  const project = useProjectScope();
  useLayoutEffect(() => { if (!active) setOpen(false); }, [active]);
  const identity = useIdentity();
  const theme = useTheme();
  const { state, loading, busy, error } = identity;
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'menu' | 'add' | 'manage'>('menu');
  const [menuFocus, setMenuFocus] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [validation, setValidation] = useState<string | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState<{ id: string; revision: string } | null>(null);
  const deleting = state?.identities.find(account => account.id === deleteConfirmation?.id) ?? null;
  const root = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const managementFocus = useRef<string | null>(null);
  const id = useId();
  const [position, setPosition] = useState({ left: 0, bottom: 0, width: 420 });
  const unavailable = busy || loading;
  const close = (restore = false) => { if (busy) return; setOpen(false); if (restore && activeRef.current) trigger.current?.focus(); };
  const actual = state?.effective;
  const label = actual ? `${actual.name || '未配置名称'} <${actual.email || '未配置邮箱'}>` : '未配置名称 <未配置邮箱>';
  const status = error ? '读取失败' : state ? statusLabels[state.status] : '读取中…';
  const actualIsListed = state?.identities.some(account => account.name === actual?.name && account.email === actual?.email);
  const avatarColor = (theme.resolved === 'dark' ? darkAvatarColor : lightAvatarColor)(actual?.name ?? '');
  const reminder = error ? '读取失败' : busy ? '处理中…' : loading ? '读取中…' : state?.status === 'confirmed' ? null : status;
  useEffect(() => {
    const reveal = (event: Event) => {
      if (!active || (event as CustomEvent<{ runtimeId?: string }>).detail?.runtimeId !== project?.runtimeId) return; setOpen(true); setView('menu'); void identity.load(); };
    window.addEventListener('identity-reveal', reveal);
    return () => window.removeEventListener('identity-reveal', reveal);
  }, [active, identity.load, project?.runtimeId]);
  useEffect(() => {
    if (!active || !open) return;
    return listenOutsideInteraction(() => [root.current, popup.current].filter((element): element is HTMLDivElement => !!element), () => close());
  }, [active, open, busy]);
  useLayoutEffect(() => {
    if (!active || !open || !composer) return;
    const place = () => {
      const bounds = root.current?.getBoundingClientRect();
      if (!bounds) return;
      const width = Math.min(420, window.innerWidth - 24);
      setPosition({ left: Math.max(12, Math.min(bounds.left, window.innerWidth - width - 12)),
        bottom: Math.max(12, window.innerHeight - bounds.top + 7), width });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [active, composer, open]);
  useEffect(() => {
    if (!active || !open) return;
    const panel = popup.current;
    const management = Array.from(panel?.querySelectorAll<HTMLElement>('[data-identity-delete]') ?? []);
    const target = view === 'menu' && loading ? panel : deleting ? panel?.querySelector<HTMLElement>('[data-delete-cancel]')
      : view === 'manage' ? management.find(button => button.dataset.identityDelete === managementFocus.current)
        ?? management[0] ?? panel?.querySelector<HTMLElement>('[data-management-return]')
      : view === 'add' ? panel?.querySelector<HTMLElement>('input')
      : panel?.querySelector<HTMLElement>('[aria-checked="true"]:not([aria-disabled="true"])')
        ?? panel?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])')
        ?? panel?.querySelector<HTMLElement>('button:not(:disabled)');
    target?.focus();
  }, [active, open, view, deleteConfirmation?.id]);
  useEffect(() => {
    if (!deleteConfirmation || busy || !state || deleteConfirmation.revision === state.revision) return;
    setDeleteConfirmation(null);
    setValidation('身份关联已变化，请重新确认删除。');
  }, [deleteConfirmation, busy, state]);
  useEffect(() => {
    if (!active || !open || loading || view !== 'menu') return;
    const focused = document.activeElement;
    if (popup.current?.contains(focused) && focused?.getAttribute('role')?.startsWith('menuitem')
      && focused.getAttribute('aria-disabled') !== 'true') return;
    const selected = popup.current?.querySelector<HTMLElement>('[aria-checked="true"]:not([aria-disabled="true"])');
    (selected ?? popup.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])'))?.focus();
  }, [active, open, loading, state?.revision, view]);
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey && event.key !== 'Tab') return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      if (busy) return;
      if (deleteConfirmation) { if (!busy) setDeleteConfirmation(null); }
      else if (view !== 'menu') show('menu');
      else close(true);
      return;
    }
    if (event.key === 'Tab') {
      if (view === 'menu') {
        event.preventDefault(); close(false); focusAdjacentAfter(trigger.current, event.shiftKey); return;
      }
      const controls = Array.from(popup.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]') ?? [])
        .filter(element => element.getAttribute('aria-disabled') !== 'true');
      const current = controls.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey ? (current <= 0 ? controls.length - 1 : current - 1) : (current + 1) % controls.length;
      event.preventDefault(); event.stopPropagation(); controls[next]?.focus();
      return;
    }
    if (view !== 'menu' || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(popup.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])') ?? []);
    const current = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (current + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
    event.preventDefault(); items[next]?.focus();
  };
  const show = (next: typeof view) => { if (busy) return; setValidation(null); setDeleteConfirmation(null); setView(next); };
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
    if (!deleting || !deleteConfirmation) return;
    const accounts = state?.identities ?? [];
    const index = accounts.findIndex(account => account.id === deleting.id);
    if (await identity.remove(deleting.id, deleteConfirmation.revision)) {
      managementFocus.current = (accounts[index + 1] ?? accounts[index - 1])?.id ?? null;
      setDeleteConfirmation(null);
    }
  };
  const activate = (event: KeyboardEvent<HTMLElement>, run: () => void) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (!event.repeat && ['Enter', ' '].includes(event.key)) { event.preventDefault(); if (!unavailable) run(); }
  };
  const item = (text: string, run: () => void, disabled = unavailable) => <div role="menuitem" tabIndex={!disabled && menuFocus === text ? 0 : -1}
    onFocus={() => setMenuFocus(text)}
    aria-disabled={disabled} className="identity-menu-action" onClick={() => { if (!disabled) run(); }}
    onKeyDown={event => { if (!disabled) activate(event, run); }}>{text}</div>;
  const content = <div ref={popup} id={id} className="identity-popup" role={view === 'menu' ? 'menu' : 'dialog'} aria-label="提交身份"
    data-keyboard-overlay="true" tabIndex={-1} onKeyDown={keyDown}
    style={composer ? { position: 'fixed', left: position.left, bottom: position.bottom, width: position.width } : undefined}>
      <header><strong>{view === 'add' ? '添加身份' : view === 'manage' ? '管理身份' : '提交身份'}</strong>
        <button type="button" className="identity-text-button" onClick={() => close(true)}>关闭</button></header>
      {view === 'menu' && !actualIsListed && state?.status !== 'confirmed' && <p className="identity-actual">{label}</p>}
      {state?.issue && <p className="identity-issue">{state.issue}</p>}
      {(validation || error) && <p className="identity-error" role="alert">{validation || error}</p>}
      {view === 'menu' && <>
        <div className="identity-accounts">
          {state?.identities.map(account => <div key={account.id} role="menuitemradio" aria-checked={state.selectedId === account.id}
            aria-disabled={unavailable} tabIndex={!unavailable && menuFocus === account.id ? 0 : -1}
            onFocus={() => setMenuFocus(account.id)} className="identity-account" onClick={() => { if (!unavailable) void select(account); }}
            onKeyDown={event => activate(event, () => void select(account))}>
            <span>{account.name} &lt;{account.email}&gt;
              {state.status === 'unconfirmed' && account.name === actual?.name && account.email === actual?.email
                && <span className="identity-account-pending">待确认</span>}
            </span>{state.selectedId === account.id && <Icon name="check" />}
          </div>)}
          {state && !state.identities.length && <p className="identity-empty">尚未添加身份</p>}
        </div>
        {state?.status !== 'confirmed' && item('确认当前身份', () => void confirm(), unavailable || !actual?.name || !actual.email || state?.status === 'conflict')}
        {item('添加身份', () => show('add'))}
        {item('管理身份', () => show('manage'))}
        {item('重新读取', () => void identity.load(), busy)}
      </>}
      {view === 'add' && <form className="identity-form" onKeyDown={submitFormWithKeyboard} onSubmit={event => void save(event)}>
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
          <div className="identity-actions"><button type="button" className="identity-text-button" disabled={busy}
            data-delete-cancel onClick={() => setDeleteConfirmation(null)}>取消</button>
            <button type="button" className="identity-danger" disabled={unavailable} onClick={() => void remove()}>确认删除</button></div>
        </div> : <div className="identity-managed-list">{state?.identities.map(account => <div key={account.id} className="identity-managed-account">
          <div><p>{account.name} &lt;{account.email}&gt;</p><span>已关联 {account.repositoryCount} 个仓库</span></div>
          <button type="button" className="identity-text-button" disabled={unavailable} data-identity-delete={account.id}
            onClick={() => { managementFocus.current = account.id; setDeleteConfirmation({ id: account.id, revision: state.revision }); }}>删除</button>
        </div>)}{state && !state.identities.length && <p className="identity-empty">尚未添加身份</p>}</div>}
        <div className="identity-actions"><button type="button" className="identity-text-button" data-management-return onClick={() => show('menu')}>返回</button></div>
      </>}
    </div>;
  return <div ref={root} className={`identity-control${composer ? ' identity-composer' : ''}`}>
    {composer && <div className="identity-card" aria-label="提交身份">
      <span className="identity-avatar" aria-hidden="true" style={{ backgroundColor: avatarColor.background, color: avatarColor.foreground }}>
        {avatarText(actual?.name ?? '')}
      </span>
      <div className="identity-card-details">
        <strong>{actual?.name || '选择提交身份'}</strong>
        <span className="identity-card-email">{actual?.email || '尚未配置邮箱'}</span>
        {reminder && <span className="identity-card-reminder" role="status" title={error || state?.issue || undefined}>{reminder}</span>}
      </div>
    </div>}
    <button ref={trigger} type="button" className="identity-trigger" aria-label={composer ? '切换身份' : '提交身份'}
      title={composer ? `切换身份 · ${shortcutLabel('identity.open')}` : [label, status, error || state?.issue].filter(Boolean).join('\n')}
      aria-keyshortcuts={shortcutAria('identity.open')}
      aria-haspopup={view === 'menu' ? 'menu' : 'dialog'} aria-expanded={open} aria-controls={open ? id : undefined} data-status={state?.status ?? 'missing'}
      onClick={() => { setOpen(value => !value); if (!open) { setView('menu'); void identity.load(); } }}>
      {composer ? <Icon name="userSwitch" /> : <><span className="identity-current">{label}</span>
        <span className="identity-status">{busy ? '处理中…' : loading ? '读取中…' : status}</span></>}
      {!composer && <Icon name="chevronDown" />}
    </button>
    {open && (composer ? <ProjectPortal>{content}</ProjectPortal> : content)}
  </div>;
}
