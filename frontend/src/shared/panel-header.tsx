import type { ReactNode } from 'react';
import { Icon, type IconName } from './icons';

type Props = {
  id?: string; label: string; icon?: IconName; count?: number; countLabel?: string; children?: ReactNode;
  level?: 2 | 3; primary?: boolean; title?: string; ariaLabel?: string;
};

export function PanelHeader({ id, label, icon, count, countLabel, children, level = 2, primary = false, title, ariaLabel }: Props) {
  const Heading = level === 2 ? 'h2' : 'h3';
  return <header className={`panel-heading${primary ? ' panel-heading-primary' : ''}`}>
    {icon && <Icon name={icon} />}
    <Heading id={id} title={title} aria-label={ariaLabel}>{label}</Heading>
    {count !== undefined && <span className="panel-count" title={countLabel} aria-label={countLabel}>{count.toLocaleString('zh-CN')}</span>}
    {children}
  </header>;
}
