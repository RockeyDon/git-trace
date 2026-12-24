import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { Icon, type IconName } from '../../shared/icons';
import { IconButton } from '../../shared/icon-button';
import { useRepositoryOperations, type Target } from '../repository-operations';
import { requestHistoryLocate } from '../../shared/repository-events';
import { setTerminalDrag } from '../../shared/terminal-drag';
import { invoke } from '@tauri-apps/api/core';
import { createSidebarStore, type Section, type SidebarState } from './store';
import { buildRefTree, currentAncestors, visibleTree, type RefEntry } from './tree';
import './sidebar.css';

const groups: { kind: Section; label: string; icon: IconName }[] = [
  { kind: 'local', label: '本地分支', icon: 'branch' },
  { kind: 'remote', label: '远程分支', icon: 'remote' },
  { kind: 'tags', label: '标签', icon: 'tag' },
  { kind: 'stashes', label: '贮藏', icon: 'stash' },
];

function RefTree({ refs, current, query, label, kind, historyOpen }: {
  refs: RefEntry[]; current: string | null; query: string; label: string; kind: 'localBranch' | 'remoteBranch'; historyOpen: boolean;
}) {
  const operations = useRepositoryOperations();
  const tree = useMemo(() => buildRefTree(refs), [refs]);
  const [expanded, setExpanded] = useState<Set<string>>(() => currentAncestors(current));
  const [focused, setFocused] = useState<string | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    setExpanded(previous => new Set([...previous, ...currentAncestors(current)]));
  }, [current]);
  const rows = visibleTree(tree, expanded, query);
  const active = rows.some(row => row.node.id === focused) ? focused : rows[0]?.node.id;
  function toggle(id: string) {
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function focus(id: string | undefined) {
    if (!id) return;
    setFocused(id);
    buttons.current.get(id)?.focus();
  }
  function keyDown(event: KeyboardEvent, index: number) {
    const row = rows[index];
    switch (event.key) {
      case 'ArrowDown': focus(rows[Math.min(index + 1, rows.length - 1)]?.node.id); break;
      case 'ArrowUp': focus(rows[Math.max(index - 1, 0)]?.node.id); break;
      case 'Home': focus(rows[0]?.node.id); break;
      case 'End': focus(rows.at(-1)?.node.id); break;
      case 'ArrowRight':
        if (row.node.kind === 'folder') {
          if (!row.expanded) toggle(row.node.id);
          else focus(rows[index + 1]?.node.id);
        }
        break;
      case 'ArrowLeft':
        if (row.expanded && !query) toggle(row.node.id);
        else focus(row.parent ?? undefined);
        break;
      default: return;
    }
    event.preventDefault();
  }
  if (!rows.length) return <p className="repository-sidebar-message">{query ? '无匹配项' : '暂无分支'}</p>;
  return <div role="tree" aria-label={label} className="repository-ref-tree">
    {rows.map((row, index) => {
      const selected = row.node.kind === 'ref' && row.node.path === current;
      const oid = refs.find(ref => ref.name === row.node.path)?.oid;
      const target: Target = { kind, name: `${kind === 'localBranch' ? 'refs/heads/' : 'refs/remotes/'}${row.node.path}`, oid };
      return <button key={row.node.id} type="button" role="treeitem" aria-level={row.depth + 1}
        aria-expanded={row.node.kind === 'folder' ? row.expanded : undefined} aria-selected={selected}
        aria-label={row.node.path} aria-current={selected ? 'true' : undefined} title={row.node.path}
        tabIndex={row.node.id === active ? 0 : -1} style={{ paddingInlineStart: 27 + row.depth * 14 }}
        className={`repository-ref-row${selected ? ' is-current' : ''}`}
        ref={element => { if (element) buttons.current.set(row.node.id, element); else buttons.current.delete(row.node.id); }}
        onFocus={() => setFocused(row.node.id)} onKeyDown={event => keyDown(event, index)}
        draggable={row.node.kind === 'ref'} onDragStart={event => {
          if (row.node.kind === 'ref') setTerminalDrag(event.dataTransfer, { kind: 'text', text: row.node.path });
        }}
        onContextMenu={event => { if (row.node.kind === 'ref') operations.showMenu(event, target); }}
        onDoubleClick={() => { if (row.node.kind === 'ref') operations.open('checkout', target); }}
        onClick={() => {
          if (row.node.kind === 'folder' && !query) toggle(row.node.id);
          else if (row.node.kind === 'ref' && historyOpen && oid) requestHistoryLocate(oid);
        }}>
        <span className="repository-ref-marker">
          {row.node.kind === 'folder' ? <Icon name={row.expanded ? 'chevronDown' : 'chevronRight'} /> : selected ? <Icon name="check" /> : null}
        </span>
        <span className="repository-ref-name">{row.node.name}</span>
      </button>;
    })}
  </div>;
}

function SectionContent({ kind, state, query, historyOpen }: { kind: Section; state: SidebarState; query: string; historyOpen: boolean }) {
  const operations = useRepositoryOperations();
  const data = state.sections[kind].data;
  if (data === null) return null;
  if (kind === 'local') {
    const local = state.sections.local.data!;
    return <>
      {local.detached && <p className="repository-sidebar-message">HEAD 已分离</p>}
      <RefTree refs={local.branches} current={local.detached ? null : local.currentBranch} query={query} label="本地分支" kind="localBranch" historyOpen={historyOpen} />
    </>;
  }
  if (kind === 'remote') return <RefTree refs={state.sections.remote.data!} current={null} query={query} label="远程分支" kind="remoteBranch" historyOpen={historyOpen} />;
  const entries = kind === 'tags' ? state.sections.tags.data!.map(entry => ({ id: entry.name, text: entry.name, drag: entry.name,
    target: { kind: 'tag', name: `refs/tags/${entry.name}`, oid: entry.oid } as Target }))
    : state.sections.stashes.data!.map(entry => ({ id: entry.id, text: entry.branch ? `${entry.branch}: ${entry.name}` : entry.name, drag: entry.name,
      target: { kind: 'stash', name: entry.id, oid: entry.oid, label: entry.branch ? `${entry.branch}: ${entry.name}` : entry.name } as Target }));
  const filtered = entries.filter(entry => entry.text.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  return filtered.length ? <ul className="repository-flat-list">
    {filtered.map(entry => <li key={entry.id}><button type="button" className="repository-ref-row" title={entry.text} draggable
      onDragStart={event => setTerminalDrag(event.dataTransfer, { kind: 'text', text: entry.drag })}
      onContextMenu={event => operations.showMenu(event, entry.target)}
      onDoubleClick={() => operations.open(kind === 'tags' ? 'checkout' : 'applyStash', entry.target)}
      onClick={() => { if (kind === 'tags' && historyOpen && entry.target.oid) requestHistoryLocate(entry.target.oid); }}>
      <span className="repository-ref-name">{entry.text}</span>
    </button></li>)}
  </ul> : <p className="repository-sidebar-message">{query ? '无匹配项' : kind === 'tags' ? '暂无标签' : '暂无贮藏'}</p>;
}

function RepositoryGroup({ kind, label, icon, state, store, historyOpen }: {
  kind: Section; label: string; icon: IconName; state: SidebarState; store: ReturnType<typeof createSidebarStore>;
  historyOpen: boolean;
}) {
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const id = useId();
  const group = state.sections[kind];
  return <section className="repository-sidebar-group" aria-label={label}>
    <div className="repository-sidebar-group-header">
      <button type="button" className="repository-sidebar-group-toggle" aria-expanded={group.expanded} aria-controls={id}
        onClick={() => store.toggle(kind)}>
        <Icon name={group.expanded ? 'chevronDown' : 'chevronRight'} /><Icon name={icon} /><span>{label}</span>
      </button>
      {(kind === 'local' || kind === 'remote') && <IconButton icon="search" label={`搜索${label}`} aria-expanded={searching} onClick={() => {
        setSearching(value => !value);
        if (searching) setQuery('');
        else if (!group.expanded) store.toggle(kind);
      }} />}
    </div>
    <div id={id} hidden={!group.expanded}>
      {searching && <div className="repository-sidebar-search"><input autoFocus aria-label={`搜索${label}`} placeholder="搜索"
        value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => {
          if (event.key === 'Escape') { setQuery(''); setSearching(false); }
        }} /></div>}
      {group.loading && group.data === null && <p role="status" className="repository-sidebar-message">正在加载…</p>}
      {group.error && <div role="alert" className="repository-sidebar-error"><span>{group.data !== null ? '刷新失败：' : ''}{group.error}</span>
        <button type="button" onClick={() => void store.retry(kind)}>重试</button></div>}
      <SectionContent kind={kind} state={state} query={query} historyOpen={historyOpen} />
    </div>
  </section>;
}

export function RepositorySidebar({ open, historyOpen = false, projectName }: { open: boolean; historyOpen?: boolean; projectName?: string }) {
  const [store] = useState(() => createSidebarStore());
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  useEffect(() => { store.setOpen(open); }, [open, store]);
  useEffect(() => () => store.dispose(), [store]);
  useEffect(() => {
    const refresh = () => store.refreshExpanded();
    window.addEventListener('gittrace:repository-changed', refresh);
    return () => window.removeEventListener('gittrace:repository-changed', refresh);
  }, [store]);
  return <aside className="repository-sidebar" aria-label="仓库导航">
    <header className="repository-sidebar-header">
      {state.info.data && <h1 title={state.info.data.path}>{projectName ?? state.info.data.name}</h1>}
      <IconButton icon="repository" label="打开目录" onClick={() => { void invoke('open_repository_directory'); }} />
      {state.info.loading && !state.info.data && <span role="status">正在加载…</span>}
      {state.info.error && <div role="alert" className="repository-sidebar-error"><span>{state.info.error}</span>
        <button type="button" onClick={() => void store.retry('info')}>重试</button></div>}
    </header>
    <div className="repository-sidebar-groups">
      {groups.map(group => <RepositoryGroup key={group.kind} {...group} state={state} store={store} historyOpen={historyOpen} />)}
    </div>
  </aside>;
}
