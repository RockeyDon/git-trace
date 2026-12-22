import type { ButtonHTMLAttributes } from 'react';
import { Icon, type IconName } from './icons';

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'> & { icon: IconName; label: string; tooltip?: string };

export function IconButton({ icon, label, tooltip = label, className, ...props }: Props) {
  return <button {...props} type={props.type ?? 'button'} className={`icon-button${className ? ` ${className}` : ''}`} aria-label={label} title={tooltip}>
    <Icon name={icon} />
    <span className="icon-button-tip" aria-hidden="true">{tooltip}</span>
  </button>;
}
