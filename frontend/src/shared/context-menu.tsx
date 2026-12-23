import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import './context-menu.css';

export type ContextMenuEntry<T extends string> = { action: T; label: string; disabled?: boolean; danger?: boolean };
type Props<T extends string> = { x: number; y: number; label: string; trigger?: HTMLElement | null; items: readonly ContextMenuEntry<T>[];
  onChoose: (action: T) => void; onClose: (restoreFocus?: boolean) => void };

export function ContextMenu<T extends string>({x, y, label, trigger, items, onChoose, onClose}: Props<T>) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const element = panel.current!;
    const place = () => {
      element.style.left = `${Math.max(4, Math.min(x, window.innerWidth - element.offsetWidth - 4))}px`;
      element.style.top = `${Math.max(4, Math.min(y, window.innerHeight - element.offsetHeight - 4))}px`;
    };
    place();
    (element.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? element).focus({ preventScroll: true });
    window.addEventListener('resize', place);
    // Do not use click alone: selection drags may deliver a synthesized click outside the menu.
    let pointer: number | null = null;
    let endedOutside = false;
    const inside = (event: Event) => {
      const path = event.composedPath();
      return path.includes(element) || Boolean(trigger && path.includes(trigger));
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || !event.isPrimary) return;
      pointer = inside(event) ? null : event.pointerId;
      endedOutside = false;
    };
    const up = (event: PointerEvent) => {
      if (event.button !== 0 || event.pointerId !== pointer) return;
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      endedOutside = hit ? !element.contains(hit) && !trigger?.contains(hit) : !inside(event);
    };
    const reset = () => { pointer = null; endedOutside = false; };
    const click = (event: MouseEvent) => {
      const outside = event.button === 0 && event.detail > 0 && endedOutside && !inside(event);
      reset();
      if (outside) close.current();
    };
    const cancel = (event: PointerEvent) => { if (event.pointerId === pointer) reset(); };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', cancel, true);
    document.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', cancel, true);
      document.removeEventListener('click', click, true);
    };
  }, [trigger, x, y]);
  return createPortal(<div ref={panel} role="menu" aria-label={label} tabIndex={-1} className="context-menu" onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(true); return; }
    if (event.key === 'Tab') { onClose(); return; }
    const buttons = Array.from(panel.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = buttons.length - 1;
    if (event.key === 'ArrowDown') next = (current + 1) % buttons.length;
    if (event.key === 'ArrowUp') next = (Math.max(0, current) + buttons.length - 1) % buttons.length;
    if (next >= 0) { event.preventDefault(); buttons[next]?.focus(); }
  }}>
    {items.map(item => <button key={item.action} role="menuitem" tabIndex={-1} type="button" disabled={item.disabled}
      data-danger={item.danger || undefined} onClick={() => onChoose(item.action)}>{item.label}</button>)}
  </div>, document.body);
}
