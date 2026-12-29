import { useLayoutEffect, useRef } from 'react';
import { ProjectPortal, useProjectActive } from './project-scope';
import { listenOutsideInteraction, registerFloatingPanel, withinFloatingBoundary } from './outside-interaction';
import './context-menu.css';
import { focusAdjacentAfter, isPlainActivation } from './keyboard-focus';

export type ContextMenuEntry<T extends string> = { action: T; label: string; disabled?: boolean; danger?: boolean; shortcut?: string; shortcutAria?: string };
type Props<T extends string> = { x: number; y: number; label: string; trigger?: HTMLElement | null; includeTriggerBoundary?: boolean; items: readonly ContextMenuEntry<T>[];
  onChoose: (action: T) => void; onClose: (restoreFocus?: boolean) => void };

export function ContextMenu<T extends string>({x, y, label, trigger, includeTriggerBoundary = false, items, onChoose, onClose}: Props<T>) {
  const active = useProjectActive();
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    if (!active) { close.current(false); return; }
    const element = panel.current;
    if (!element) return;
    const place = () => {
      element.style.left = `${Math.max(4, Math.min(x, window.innerWidth - element.offsetWidth - 4))}px`;
      element.style.top = `${Math.max(4, Math.min(y, window.innerHeight - element.offsetHeight - 4))}px`;
    };
    place();
    (element.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? element).focus({ preventScroll: true });
    window.addEventListener('resize', place);
    const releasePanel = registerFloatingPanel(element, trigger ?? null);
    const releaseOutside = listenOutsideInteraction(() => includeTriggerBoundary && trigger ? [element, trigger] : [element], () => close.current());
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
  }, [active, trigger, x, y, includeTriggerBoundary]);
  return <ProjectPortal><div ref={panel} role="menu" aria-label={label} tabIndex={-1} data-keyboard-overlay="true" className="context-menu" onKeyDown={event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); event.stopPropagation(); onClose(true); return; }
    if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault(); event.stopPropagation();
      onClose();
      focusAdjacentAfter(trigger ?? null, event.shiftKey);
      return;
    }
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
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
      data-danger={item.danger || undefined} aria-keyshortcuts={item.shortcutAria} onClick={() => onChoose(item.action)}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        if (isPlainActivation(event)) onChoose(item.action);
      }}>
      <span>{item.label}</span>{item.shortcut && <span style={{ marginInlineStart: 'auto', paddingInlineStart: 24 }}>{item.shortcut}</span>}
    </button>)}
  </div></ProjectPortal>;
}
