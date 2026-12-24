import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { listenOutsideInteraction, registerFloatingPanel, withinFloatingBoundary } from './outside-interaction';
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
    const releasePanel = registerFloatingPanel(element, trigger ?? null);
    const releaseOutside = listenOutsideInteraction(() => [element], () => close.current());
    const dismiss = () => close.current();
    const hidden = () => { if (document.visibilityState === "hidden") dismiss(); };
    const scroll = (event: Event) => {
      if (event.target instanceof Node && withinFloatingBoundary(event.target, [element])) return;
      dismiss();
    };
    window.addEventListener("blur", dismiss);
    document.addEventListener("visibilitychange", hidden);
    document.addEventListener("scroll", scroll, true);
    return () => {
      releaseOutside();
      releasePanel();
      window.removeEventListener("resize", place);
      window.removeEventListener("blur", dismiss);
      document.removeEventListener("visibilitychange", hidden);
      document.removeEventListener("scroll", scroll, true);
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
