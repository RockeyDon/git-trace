import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from '../../shared/icon-button';
import { Icon } from '../../shared/icons';
import type { Shell } from './terminal-session';

const margin = 8;
const gap = 5;
const maximumHeight = 300;

export function ShellPicker({ visible, shells, selected, scanning, error, onScan, onSelect }: {
  visible: boolean; shells: Shell[]; selected?: Shell; scanning: boolean; error?: string; onScan(): void; onSelect(shell: Shell): void;
}) {
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const show = open && visible;

  useLayoutEffect(() => { if (!visible) setOpen(false); }, [visible]);

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!show || !trigger || !panel) return;
    const position = () => {
      const anchor = trigger.getBoundingClientRect();
      const root = document.documentElement;
      const below = root.clientHeight - margin - gap - anchor.bottom;
      const above = anchor.top - margin - gap;
      const preferredHeight = Math.min(maximumHeight, panel.scrollHeight + panel.offsetHeight - panel.clientHeight);
      const flip = below < preferredHeight && above > below;
      const height = Math.max(0, Math.min(maximumHeight, flip ? above : below));
      panel.style.maxHeight = `${height}px`;
      panel.style.left = `${Math.max(margin, Math.min(root.clientWidth - margin - panel.offsetWidth, anchor.right - panel.offsetWidth))}px`;
      panel.style.top = `${flip ? anchor.top - gap - panel.offsetHeight : anchor.bottom + gap}px`;
      panel.style.visibility = height > 0 ? 'visible' : 'hidden';
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(panel);
    for (let node: HTMLElement | null = trigger; node; node = node.parentElement) observer.observe(node);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
    };
  }, [show, shells, error, scanning]);

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!show || !trigger || !panel) return;
    panel.focus({ preventScroll: true });
    let startedOutside: number | null = null;
    let endedOutside: number | null = null;
    const isInside = (target: Node | null) => target !== null && (trigger.contains(target) || panel.contains(target));
    const down = (event: PointerEvent) => {
      if (!event.isPrimary) return;
      const path = event.composedPath();
      startedOutside = event.button === 0 && !path.includes(trigger) && !path.includes(panel) ? event.pointerId : null;
      endedOutside = null;
    };
    const up = (event: PointerEvent) => {
      if (startedOutside !== event.pointerId) return;
      // Hit-test the physical release point: pointer capture may retarget the event.
      if (event.button === 0 && !isInside(document.elementFromPoint(event.clientX, event.clientY))) endedOutside = event.pointerId;
      startedOutside = null;
    };
    const cancel = (event: PointerEvent) => {
      if (startedOutside === event.pointerId) startedOutside = null;
      if (endedOutside === event.pointerId) endedOutside = null;
    };
    const click = (event: MouseEvent) => {
      if (!event.isTrusted || event.button !== 0 || event.detail === 0) return;
      if (endedOutside !== null && (!('pointerId' in event) || event.pointerId === endedOutside)) setOpen(false);
      endedOutside = null;
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (isInside(document.activeElement) || document.activeElement === document.body) {
        event.preventDefault();
        trigger.focus({ preventScroll: true });
      }
      setOpen(false);
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', cancel, true);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', keydown, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', cancel, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', keydown, true);
    };
  }, [show]);

  return <>
    <button ref={triggerRef} type="button" className="command-shell-trigger" aria-expanded={show} aria-controls={show ? panelId : undefined}
      title={selected?.path} onClick={() => setOpen(value => !value)}>
      <span className="command-shell-label">Shell</span>{selected && <span className="truncate">{selected.name}</span>}<Icon name="chevronDown" />
    </button>
    {show && createPortal(<section ref={panelRef} id={panelId} className="command-shell-picker" tabIndex={-1} aria-labelledby={`${panelId}-title`}>
      <header className="command-shell-picker-header">
        <h3 id={`${panelId}-title`}>选择 Shell</h3>
        <IconButton icon="refresh" label="重新扫描 Shell" disabled={scanning} onClick={onScan} />
      </header>
      <p className="command-shell-notice">切换会重启终端</p>
      {scanning && <p className="command-shell-notice" role="status">正在扫描 Shell…</p>}
      {error && <p className="command-shell-notice command-shell-error" role="alert">{error}</p>}
      <ul className="command-shell-list">
        {shells.map((shell, index) => <li className="command-shell-item" key={shell.id} data-selected={shell.id === selected?.id}>
          <button type="button" aria-pressed={shell.id === selected?.id} aria-describedby={`${panelId}-path-${index}`} onClick={() => {
            setOpen(false);
            if (shell.id === selected?.id) triggerRef.current?.focus({ preventScroll: true });
            else onSelect(shell);
          }}>
            <span className="truncate">{shell.name}</span>{shell.id === selected?.id && <Icon name="check" />}
          </button>
          <span className="command-shell-path" id={`${panelId}-path-${index}`}>{shell.path}</span>
        </li>)}
      </ul>
    </section>, document.body)}
  </>;
}
