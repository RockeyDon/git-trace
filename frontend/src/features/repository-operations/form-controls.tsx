import { createContext, useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';

export type Choice = { value: string; label: string };
export const OperationActionsContext = createContext<{ cancel: ReactNode; progress: ReactNode } | null>(null);
export type FormProps = {
  context: import('./types').Context; target?: import('./types').Target; busy: boolean;
  submit: (fields?: Omit<import('./types').OperationRequest, 'kind' | 'target'>) => void;
};

export function SelectField({ label, choices, value, onChange, disabled }: {
  label: string; choices: readonly Choice[]; value: string; onChange: (value: string) => void; disabled?: boolean;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState<CSSProperties>({});
  const selected = choices.findIndex(choice => choice.value === value);
  const setOpen = () => { setActive(Math.max(0, selected)); setExpanded(true); };
  const choose = (index: number) => {
    const choice = choices[index];
    if (!choice) return;
    onChange(choice.value);
    setExpanded(false);
    button.current?.focus();
  };
  const opened = expanded && !disabled;
  useLayoutEffect(() => {
    if (!opened) return;
    const place = () => {
      const bounds = button.current!.getBoundingClientRect();
      const below = window.innerHeight - bounds.bottom - 12;
      const above = bounds.top - 12;
      const upwards = below < 160 && above > below;
      setPosition({ left: bounds.left, width: bounds.width, maxHeight: Math.min(160, Math.max(30, upwards ? above : below)),
        top: upwards ? undefined : bounds.bottom + 4, bottom: upwards ? window.innerHeight - bounds.top + 4 : undefined });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [opened]);
  return <div className="operation-field operation-select">
    <span id={`${id}-label`}>{label}</span>
    <button ref={button} type="button" className="operation-input operation-select-trigger" role="combobox" aria-labelledby={`${id}-label ${id}-value`}
      aria-haspopup="listbox" aria-expanded={opened} aria-controls={opened ? id : undefined} aria-activedescendant={opened ? `${id}-${active}` : undefined}
      disabled={disabled || !choices.length} onClick={() => opened ? setExpanded(false) : setOpen()} onKeyDown={event => {
        if (!opened && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { event.preventDefault(); setOpen(); return; }
        if (!opened) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setExpanded(false); return; }
        if (event.key === 'Tab') { setExpanded(false); return; }
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(active); return; }
        let next = active;
        if (event.key === 'ArrowDown') next = (active + 1) % choices.length;
        else if (event.key === 'ArrowUp') next = (active + choices.length - 1) % choices.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = choices.length - 1;
        else return;
        event.preventDefault();
        setActive(next);
        document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: 'nearest' });
      }}>
      <span id={`${id}-value`}>{choices[selected]?.label ?? '未选择'}</span><span aria-hidden="true">▾</span>
    </button>
    {opened && <div className="operation-options" style={position} id={id} role="listbox" aria-labelledby={`${id}-label`}>
      {choices.map((choice, index) => <div id={`${id}-${index}`} key={choice.value} role="option" aria-selected={choice.value === value}
        data-active={active === index || undefined} title={choice.label} onPointerMove={() => setActive(index)} onClick={() => choose(index)}>{choice.label}</div>)}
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
  return <form className="operation-form" onKeyDown={event => {
    if (danger && event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
  }} onSubmit={event => { event.preventDefault(); if (!busy && !blocked) onSubmit(); }}>
    <fieldset disabled={busy}>{children}</fieldset>
    {actions?.progress}
    <footer className="operation-actions">
      {actions?.cancel}
      <button className="operation-button" data-style={danger ? 'danger' : 'primary'} type="submit" disabled={busy || blocked}>{busy ? '执行中…' : confirm}</button>
    </footer>
  </form>;
}
