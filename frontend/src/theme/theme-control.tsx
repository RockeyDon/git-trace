import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useProjectActive } from '../shared/project-scope';
import { IconButton } from '../shared/icon-button';
import { Icon } from '../shared/icons';
import { listenOutsideInteraction } from '../shared/outside-interaction';
import { themeStore, useTheme } from './runtime';
import type { ThemeMode } from './store';
import { focusAdjacentAfter, isPlainActivation } from '../shared/keyboard-focus';

const options = [
  { mode: 'light', icon: 'sun', label: '亮色' },
  { mode: 'dark', icon: 'moon', label: '暗色' },
  { mode: 'system', icon: 'monitor', label: '跟随系统' },
] as const;

export function ThemeControl({ above = false }: { above?: boolean }) {
  const active = useProjectActive();
  const activeRef = useRef(active);
  activeRef.current = active;
  const state = useTheme();
  const id = useId();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const held = useRef(false);
  const cancelled = useRef(false);
  const keyboard = useRef(false);
  const clear = () => { clearTimeout(timer.current); timer.current = undefined; };
  useEffect(() => { if (!active) { clear(); cancelled.current = true; setOpen(false); } }, [active]);
  const close = (restore = true) => {
    setOpen(false);
    if (restore && active) root.current?.querySelector<HTMLElement>(':scope > button')?.focus();
  };
  const begin = () => {
    clear(); held.current = false; cancelled.current = false;
    timer.current = setTimeout(() => { timer.current = undefined; if (activeRef.current) { held.current = true; setOpen(true); } }, 500);
  };
  const cancel = () => { if (timer.current) { cancelled.current = true; clear(); } };
  const choose = (mode: ThemeMode) => { close(); void themeStore.save(mode); };
  useEffect(() => {
    const blur = () => { cancelled.current = true; clear(); setOpen(false); };
    window.addEventListener('blur', blur);
    return () => { clear(); window.removeEventListener('blur', blur); };
  }, []);
  useEffect(() => {
    if (!active || !open) return;
    menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    return listenOutsideInteraction(() => root.current ? [root.current] : [], () => setOpen(false));
  }, [active, open]);
  const keydown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key === 'Tab' && open) {
      event.preventDefault(); close(false); focusAdjacentAfter(root.current?.querySelector<HTMLElement>(':scope > button') ?? null, event.shiftKey); return;
    }
    if (!open) return;
    if (keyboard.current && event.repeat && ['Enter', ' '].includes(event.key)) { event.preventDefault(); return; }
    const buttons = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
    const index = buttons.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowLeft: (index + 2) % 3, ArrowUp: (index + 2) % 3, ArrowRight: (index + 1) % 3,
      ArrowDown: (index + 1) % 3, Home: 0, End: 2 }[event.key];
    if (next !== undefined) { event.preventDefault(); buttons[next]?.focus(); }
  };
  const target = state.resolved === 'light' ? '暗色' : '亮色';
  const label = options.find(option => option.mode === state.mode)!.label;
  return <div ref={root} className="theme-control" data-above={above || undefined} onKeyDown={keydown}
    onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) cancel();
    }}
    onKeyUpCapture={event => {
      if (!keyboard.current || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation(); clear(); keyboard.current = false;
      if (!held.current && !cancelled.current && !open) void themeStore.toggle();
    }}>
    <IconButton icon={state.resolved === 'light' ? 'moon' : 'sun'} label={`切换到${target}主题`} disabled={state.busy}
      tooltip={`当前${label}，短按切换到${target}，长按选择主题`} aria-haspopup="menu" aria-expanded={open}
      aria-controls={open ? id : undefined}
      onPointerDown={event => {
        if (event.button !== 0) return;
        if (!open) { keyboard.current = false; begin(); }
        else held.current = false;
      }}
       onPointerUp={clear} onPointerLeave={cancel} onPointerCancel={() => { cancelled.current = true; clear(); }}
       onKeyDown={event => {
         if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
           event.preventDefault(); event.stopPropagation(); clear(); setOpen(true); return;
         }
         if (!['Enter', ' '].includes(event.key)) return;
        event.preventDefault();
        if (!event.repeat && !open) { keyboard.current = true; begin(); }
      }}
      onClick={() => {
        clear();
        if (held.current) { held.current = false; return; }
        if (open) { setOpen(false); return; }
        if (!cancelled.current) void themeStore.toggle();
      }} />
     {open && <div ref={menu} id={id} className="theme-menu" role="menu" aria-label="主题模式" data-keyboard-overlay="true">
      {options.map(option => <div key={option.mode} tabIndex={0} role="menuitemradio" aria-checked={state.mode === option.mode}
        aria-disabled={state.busy} onClick={() => { if (!state.busy) choose(option.mode); }} onKeyDown={event => {
           if (!state.busy && isPlainActivation(event) && !keyboard.current) {
            event.preventDefault(); choose(option.mode);
          }
        }}><Icon name={option.icon} /><span>{option.label}</span></div>)}
    </div>}
  </div>;
}
