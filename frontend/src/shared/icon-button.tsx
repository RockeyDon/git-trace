import { useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties } from 'react';
import { ProjectPortal, useProjectActive } from './project-scope';
import { Icon, type IconName } from './icons';
import { shortcutAria, shortcutLabel, type ShortcutId } from './shortcut-keys';

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'> & { icon: IconName; label: string; tooltip?: string; shortcut?: ShortcutId };

export function IconButton({ icon, label, tooltip = label, shortcut, className, ...props }: Props) {
  const active = useProjectActive();
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [position, setPosition] = useState<CSSProperties>();
  const visible = active && (hovered || focused);
  useLayoutEffect(() => { if (!active) { setHovered(false); setFocused(false); } }, [active]);

  useLayoutEffect(() => {
    if (!visible) return;
    const place = () => {
      const anchor = button.current!.getBoundingClientRect();
      const bounds = tip.current!.getBoundingClientRect();
      const top = anchor.top >= bounds.height + 10 ? anchor.top - bounds.height - 6 : anchor.bottom + 6;
      setPosition({ left: Math.max(4, Math.min(anchor.right - bounds.width, window.innerWidth - bounds.width - 4)),
        top: Math.max(4, Math.min(top, window.innerHeight - bounds.height - 4)) });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [visible, tooltip]);

  return <><button {...props} ref={button} type={props.type ?? 'button'} className={`icon-button${className ? ` ${className}` : ''}`}
    aria-label={label} aria-keyshortcuts={shortcut ? shortcutAria(shortcut) : props['aria-keyshortcuts']}
    aria-describedby={visible ? [props['aria-describedby'], id].filter(Boolean).join(' ') : props['aria-describedby']}
    onMouseEnter={event => { setHovered(true); props.onMouseEnter?.(event); }}
    onMouseLeave={event => { setHovered(false); props.onMouseLeave?.(event); }}
    onFocus={event => { setFocused(event.currentTarget.matches(':focus-visible')); props.onFocus?.(event); }}
    onBlur={event => { setFocused(false); props.onBlur?.(event); }}>
    <Icon name={icon} />
  </button>{visible && <ProjectPortal><span ref={tip} id={id} role="tooltip" className="icon-button-tip"
    style={{ ...position, visibility: position ? 'visible' : 'hidden' }}>{tooltip}{shortcut && ` · ${shortcutLabel(shortcut)}`}</span></ProjectPortal>}</>;
}
