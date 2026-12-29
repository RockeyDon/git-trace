import { useState } from 'react';
import { ContextMenu, type ContextMenuEntry } from '../../shared/context-menu';
import { IconButton } from '../../shared/icon-button';
import type { HistoryFilter } from './history';

type Action = 'all' | 'current' | 'remotes';
type Menu = { x: number; y: number; trigger: HTMLButtonElement };

export function HistoryFilterControl({ filter, onChange }: {
  filter: HistoryFilter; onChange: (filter: HistoryFilter) => void;
}) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const scopeLabel = filter.scope === 'all' ? '全部分支' : '当前分支';
  const remoteLabel = filter.showRemotes ? '显示远程分支' : '隐藏远程分支';
  const items: readonly ContextMenuEntry<Action>[] = [
    { action: 'all', label: `${filter.scope === 'all' ? '✓ ' : ''}全部分支` },
    { action: 'current', label: `${filter.scope === 'current' ? '✓ ' : ''}当前分支` },
    { action: 'remotes', label: `${filter.showRemotes ? '✓ ' : ''}显示远程分支` },
  ];
  return <>
    <IconButton className="history-filter-button" icon="filter" label="历史筛选"
      tooltip={`筛选：${scopeLabel}，${remoteLabel}`}
      aria-description={`当前筛选：${scopeLabel}，${remoteLabel}`} aria-haspopup="menu" aria-expanded={Boolean(menu)}
      data-filtered={filter.scope === 'current' || !filter.showRemotes || undefined} onClick={event => {
        if (menu) { setMenu(null); event.currentTarget.focus({ preventScroll: true }); return; }
        const bounds = event.currentTarget.getBoundingClientRect();
        setMenu({ x: bounds.left, y: bounds.bottom, trigger: event.currentTarget });
      }} />
    {menu && <ContextMenu {...menu} label="历史筛选" includeTriggerBoundary items={items} onClose={restore => {
      setMenu(null);
      if (restore) menu.trigger.focus({ preventScroll: true });
    }} onChoose={action => {
      const trigger = menu.trigger;
      setMenu(null);
      trigger.focus({ preventScroll: true });
      onChange(action === 'remotes' ? { ...filter, showRemotes: !filter.showRemotes } : { ...filter, scope: action });
    }} />}
  </>;
}
