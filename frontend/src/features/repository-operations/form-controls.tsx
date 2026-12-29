import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { listenOutsideInteraction, registerFloatingPanel } from '../../shared/outside-interaction';
import { submitFormWithKeyboard } from '../../shared/form-keyboard';
import { useProjectActive } from '../../shared/project-scope';

export type Choice = { value: string; label: string; disabled?: boolean; reason?: string };
export const OperationActionsContext = createContext<{ cancel: ReactNode; progress: ReactNode } | null>(null);
export type FormProps = {
  context: import('./types').Context; target?: import('./types').Target; busy: boolean;
  submit: (fields?: Omit<import('./types').OperationRequest, 'kind' | 'target'>) => void;
};

export function SelectField({ label, choices, value, onChange, disabled, searchable = false, searchPlaceholder = '搜索分支…' }: {
  label: string; choices: readonly Choice[]; value: string; onChange: (value: string) => void; disabled?: boolean;
  searchable?: boolean; searchPlaceholder?: string;
}) {
  const projectActive = useProjectActive();
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [active, setActive] = useState(0);
  const [query, setQuery] = useState('');
  const [position, setPosition] = useState<CSSProperties>({});
  useEffect(() => { if (!projectActive) setExpanded(false); }, [projectActive]);
  const selected = choices.findIndex(choice => choice.value === value);
  const filtered = choices.filter(choice => choice.label.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const setOpen = () => {
    setQuery('');
    setActive(selected >= 0 && !choices[selected].disabled ? selected : choices.findIndex(choice => !choice.disabled));
    setExpanded(true);
  };
  const choose = (index: number) => {
    const choice = filtered[index];
    if (!choice || choice.disabled) return;
    onChange(choice.value);
    setExpanded(false);
    button.current?.focus();
  };
  const opened = expanded && !disabled;
  useLayoutEffect(() => {
    if (!opened) return;
    const place = () => {
      const bounds = button.current!.getBoundingClientRect();
      const below = Math.max(0, window.innerHeight - bounds.bottom - 12);
      const above = Math.max(0, bounds.top - 12);
      const upwards = below < 200 && above > below;
      const width = Math.min(bounds.width, window.innerWidth - 16);
      setPosition({ left: Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8)), width, maxHeight: Math.min(240, upwards ? above : below),
        top: upwards ? undefined : bounds.bottom + 4, bottom: upwards ? window.innerHeight - bounds.top + 4 : undefined });
    };
    place();
    if (searchable) search.current?.focus({ preventScroll: true });
    const element = panel.current!;
    const trigger = button.current!;
    const unregister = registerFloatingPanel(element, trigger);
    const outside = listenOutsideInteraction(() => [trigger, element], () => setExpanded(false));
    const dismiss = () => setExpanded(false);
    const hidden = () => { if (document.visibilityState === 'hidden') dismiss(); };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    window.addEventListener('blur', dismiss);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      unregister(); outside();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('blur', dismiss);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [opened, searchable]);
  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || (event.shiftKey && event.key !== 'Tab')) return;
    if (!opened && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { event.preventDefault(); setOpen(); return; }
    if (!opened) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); setExpanded(false); button.current?.focus({ preventScroll: true }); return;
    }
    if (event.key === 'Tab') { button.current?.focus({ preventScroll: true }); setExpanded(false); return; }
    const searching = event.target === search.current;
    if (event.key === 'Enter' || (event.key === ' ' && !searching)) { event.preventDefault(); choose(active); return; }
    const available = filtered.map((choice, index) => choice.disabled ? -1 : index).filter(index => index >= 0);
    if (!available.length) return;
    const current = available.indexOf(active);
    let next: number;
    if (event.key === 'ArrowDown') next = available[(current + 1) % available.length];
    else if (event.key === 'ArrowUp') next = available[(current < 0 ? available.length : current + available.length - 1) % available.length];
    else if (event.key === 'Home' && !searching) next = available[0];
    else if (event.key === 'End' && !searching) next = available[available.length - 1];
    else return;
    event.preventDefault();
    setActive(next);
    document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: 'nearest' });
  };
  return <div className="operation-field operation-select">
    <span id={`${id}-label`}>{label}</span>
    <button ref={button} type="button" className="operation-input operation-select-trigger" role="combobox" aria-labelledby={`${id}-label ${id}-value`}
      aria-haspopup="listbox" aria-expanded={opened} aria-controls={opened ? id : undefined} aria-activedescendant={opened ? `${id}-${active}` : undefined}
      disabled={disabled || !choices.length} onClick={() => opened ? setExpanded(false) : setOpen()} onKeyDown={keyDown}>
      <span id={`${id}-value`}>{choices[selected]?.label ?? '未选择'}</span><span aria-hidden="true">▾</span>
    </button>
    {opened && <div ref={panel} className="operation-options" data-keyboard-overlay="true" data-keyboard-tab-switch="true" style={position} onKeyDown={keyDown}>
      {searchable && <input ref={search} className="operation-input operation-option-search" aria-label={`搜索${label}`} placeholder={searchPlaceholder}
        value={query} aria-controls={id} aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
        onChange={event => {
          const nextQuery = event.currentTarget.value;
          setQuery(nextQuery);
          setActive(choices.filter(choice => choice.label.toLocaleLowerCase().includes(nextQuery.toLocaleLowerCase())).findIndex(choice => !choice.disabled));
        }} />}
      <div id={id} role="listbox" aria-labelledby={`${id}-label`}>
        {filtered.map((choice, index) => <div className="operation-option" id={`${id}-${index}`} key={choice.value} role="option"
          aria-selected={choice.value === value} aria-disabled={choice.disabled || undefined} data-active={!choice.disabled && active === index || undefined}
          title={choice.reason ? `${choice.label} — ${choice.reason}` : choice.label}
          onPointerMove={() => { if (!choice.disabled) setActive(index); }} onClick={() => choose(index)}>
          <span>{choice.label}</span>{choice.reason && <small>{choice.reason}</small>}
        </div>)}
        {!filtered.length && <p className="operation-option-empty" role="status">无匹配项</p>}
      </div>
    </div>}
  </div>;
}

export function TextField({label, value, onChange, readOnly, required, multiline}: {
  label: string; value: string; onChange?: (value: string) => void; readOnly?: boolean; required?: boolean; multiline?: boolean;
}) {
  return <label className="operation-field"><span>{label}</span>{multiline
    ? <textarea className="operation-input" rows={3} value={value} readOnly={readOnly} required={required} onChange={event => onChange?.(event.currentTarget.value)} />
    : <input className="operation-input" value={value} readOnly={readOnly} required={required} onChange={event => onChange?.(event.currentTarget.value)} />}
  </label>;
}

export function CheckField({ label, value, onChange }: { label: string; value: boolean; onChange: (value: boolean) => void }) {
  return <label className="operation-check"><input type="checkbox" checked={value} onChange={event => onChange(event.currentTarget.checked)} />{label}</label>;
}

export function Note({ children, danger = false }: { children: ReactNode; danger?: boolean }) {
  return <p className="operation-note" data-danger={danger || undefined}>{children}</p>;
}

export function Fields({ children, onSubmit, busy, blocked, danger = false, confirm = '确认执行' }: {
  children?: ReactNode; onSubmit: () => void; busy: boolean; blocked?: boolean; danger?: boolean; confirm?: string;
}) {
  const actions = useContext(OperationActionsContext);
  return <form className="operation-form" onKeyDown={event => submitFormWithKeyboard(event, danger)}
    onSubmit={event => { event.preventDefault(); if (!busy && !blocked) onSubmit(); }}>
    <fieldset disabled={busy}>{children}</fieldset>
    {actions?.progress}
    <footer className="operation-actions">
      {actions?.cancel}
      <button className="operation-button" data-style={danger ? 'danger' : 'primary'} type="submit" disabled={busy || blocked}>{busy ? '执行中…' : confirm}</button>
    </footer>
  </form>;
}
