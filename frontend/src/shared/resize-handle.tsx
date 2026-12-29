import { useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import './resize-handle.css';

type ResizeHandleProps = {
  axis: 'x' | 'y';
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  className?: string;
  tabIndex?: number;
};

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

export function ResizeHandle({ axis, label, value, min, max, onChange, className, tabIndex = 0 }: ResizeHandleProps) {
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
    if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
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

  return <div role="separator" tabIndex={tabIndex} aria-label={label} aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={currentValue} aria-valuetext={`${currentValue} 像素`}
    className={className ? `resize-handle ${className}` : 'resize-handle'} data-axis={axis} data-dragging={dragging || undefined}
    onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={(event) => { moveDrag(event); endDrag(event); }}
    onPointerCancel={endDrag} onLostPointerCapture={endDrag} onKeyDown={resizeWithKey} />;
}
