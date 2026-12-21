import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { RepositoryRef } from './history';
import './history-controls.css';

type ResizeHandleProps = {
  axis: 'x' | 'y';
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  className?: string;
};

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

export function ResizeHandle({ axis, label, value, min, max, onChange, className }: ResizeHandleProps) {
  const drag = useRef<{ pointerId: number; position: number; startValue: number; lastValue: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const currentValue = clamp(value, min, max);
  const position = (event: ReactPointerEvent<HTMLDivElement>) => axis === 'x' ? event.clientX : event.clientY;

  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || drag.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, position: position(event), startValue: currentValue, lastValue: currentValue };
    setDragging(true);
  }

  function moveDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const next = clamp(Math.round(active.startValue + position(event) - active.position), min, max);
    if (next === active.lastValue) return;
    active.lastValue = next;
    onChange(next);
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
  }

  function resizeWithKey(event: ReactKeyboardEvent<HTMLDivElement>) {
    const decrease = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
    const increase = axis === 'x' ? 'ArrowRight' : 'ArrowDown';
    const step = event.shiftKey ? 1 : 10;
    let next: number;
    if (event.key === 'Home') next = min;
    else if (event.key === 'End') next = max;
    else if (event.key === decrease) next = currentValue - step;
    else if (event.key === increase) next = currentValue + step;
    else return;
    event.preventDefault();
    event.stopPropagation();
    next = clamp(next, min, max);
    if (!drag.current && next !== currentValue) onChange(next);
  }

  return <div role="separator" tabIndex={0} aria-label={label} aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={currentValue} aria-valuetext={`${currentValue} 像素`}
    className={className ? `history-resize-handle ${className}` : 'history-resize-handle'} data-axis={axis} data-dragging={dragging || undefined}
    onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={(event) => { moveDrag(event); endDrag(event); }}
    onPointerCancel={endDrag} onLostPointerCapture={endDrag} onKeyDown={resizeWithKey} />;
}

const refKindLabels: Record<RepositoryRef['kind'], string> = { branch: '本地分支', remote: '远端分支', tag: '标签' };
const shortRef = (ref: RepositoryRef) => ref.name.replace(/^refs\/(?:heads|remotes|tags)\//, '');
const panelMargin = 8;
const panelGap = 5;
const panelMaxHeight = 280;

export function RefOverflow({ refs, hiddenCount }: { refs: RepositoryRef[]; hiddenCount: number }) {
  const [open, setOpen] = useState(false);
  const showPanel = open && hiddenCount > 0;
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!showPanel || !trigger || !panel) return;

    let anchorVisible = true;
    const positionPanel = () => {
      const anchor = trigger.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = document.documentElement.clientHeight;
      const below = viewportHeight - panelMargin - panelGap - anchor.bottom;
      const above = anchor.top - panelMargin - panelGap;
      const preferredHeight = Math.min(panelMaxHeight, panel.scrollHeight + panel.offsetHeight - panel.clientHeight);
      const showAbove = below < preferredHeight && above > below;
      const height = Math.max(0, Math.min(panelMaxHeight, showAbove ? above : below));
      panel.style.left = `${clamp(anchor.left, panelMargin, viewportWidth - panelMargin - panel.offsetWidth)}px`;
      panel.style.maxHeight = `${height}px`;
      panel.style.top = `${showAbove ? anchor.top - panelGap - panel.offsetHeight : anchor.bottom + panelGap}px`;
      panel.style.visibility = anchorVisible && height > 0 ? 'visible' : 'hidden';
    };

    const onScroll = (event: Event) => {
      if (event.target !== panel) positionPanel();
    };

    positionPanel();
    const resizeObserver = new ResizeObserver(positionPanel);
    for (let node: HTMLElement | null = trigger; node; node = node.parentElement) resizeObserver.observe(node);
    const intersectionObserver = new IntersectionObserver(([entry]) => {
      anchorVisible = entry.isIntersecting;
      positionPanel();
    });
    intersectionObserver.observe(trigger);
    window.addEventListener('resize', positionPanel);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      window.removeEventListener('resize', positionPanel);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [showPanel, refs]);

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!showPanel || !trigger || !panel) return;
    panel.focus({ preventScroll: true });

    let startedOutside: number | null = null;
    let endedOutside: number | null = null;
    const isInside = (target: Node | null) => target !== null && (trigger.contains(target) || panel.contains(target));

    const onPointerDown = (event: PointerEvent) => {
      if (!event.isPrimary) return;
      const path = event.composedPath();
      startedOutside = event.button === 0 && !path.includes(trigger) && !path.includes(panel) ? event.pointerId : null;
      endedOutside = null;
    };

    const onPointerUp = (event: PointerEvent) => {
      if (startedOutside !== event.pointerId) return;
      // Pointer capture can retarget pointerup; hit-test the physical release point instead.
      if (event.button === 0 && !isInside(document.elementFromPoint(event.clientX, event.clientY))) endedOutside = event.pointerId;
      startedOutside = null;
    };

    const onPointerCancel = (event: PointerEvent) => {
      if (startedOutside === event.pointerId) startedOutside = null;
      if (endedOutside === event.pointerId) endedOutside = null;
    };

    const onClick = (event: MouseEvent) => {
      if (!event.isTrusted || event.button !== 0 || event.detail === 0) return;
      const samePointer = !('pointerId' in event) || event.pointerId === endedOutside;
      if (endedOutside !== null && samePointer) setOpen(false);
      endedOutside = null;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (isInside(document.activeElement) || document.activeElement === document.body) {
        event.preventDefault();
        trigger.focus({ preventScroll: true });
      }
      setOpen(false);
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointerup', onPointerUp, true);
    document.addEventListener('pointercancel', onPointerCancel, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('pointerup', onPointerUp, true);
      document.removeEventListener('pointercancel', onPointerCancel, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [showPanel]);

  if (hiddenCount <= 0) return null;

  return <>
    <button ref={triggerRef} className="ref-overflow-trigger" type="button" aria-label={`查看此提交的全部引用（另有 ${hiddenCount} 个）`}
      aria-expanded={showPanel} aria-controls={showPanel ? panelId : undefined} onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => { event.stopPropagation(); if (open) triggerRef.current?.focus({ preventScroll: true }); setOpen(!open); }}>+{hiddenCount}</button>
    {showPanel && createPortal(<section ref={panelRef} id={panelId} className="ref-overflow-panel" aria-labelledby={`${panelId}-title`} tabIndex={-1}
      onClick={(event) => event.stopPropagation()} onKeyDown={(event) => {
        // Let native Tab order resume beside the trigger rather than at the end of the portal's document.
        if (event.key === 'Tab') triggerRef.current?.focus({ preventScroll: true });
        event.stopPropagation();
      }}>
      <h3 id={`${panelId}-title`} className="ref-overflow-title">此提交的引用</h3>
      <ul className="ref-overflow-list" aria-label="全部引用">
        {refs.map((ref) => <li className="ref-overflow-item" key={`${ref.kind}:${ref.name}`} title={ref.name}>
          <span className="ref-overflow-kind" data-kind={ref.kind}>{refKindLabels[ref.kind]}</span>
          <span className="ref-overflow-name">{shortRef(ref)}</span>
        </li>)}
      </ul>
    </section>, document.body)}
  </>;
}
