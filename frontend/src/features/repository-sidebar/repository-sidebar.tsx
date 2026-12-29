import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { Icon, type IconName } from '../../shared/icons';
import { IconButton } from '../../shared/icon-button';
import { useRepositoryOperations, type Target } from '../repository-operations';
import { isProjectEvent, useRepositoryEvents } from '../../shared/repository-events';
import { setTerminalDrag } from '../../shared/terminal-drag';
import { useShortcut, shortcutAria } from '../../shared/shortcuts';
import { useProjectInvoke, useProjectScope } from '../../shared/project-scope';
import { createSidebarApi, createSidebarStore, type Section, type SidebarState } from './store';
import { buildRefTree, currentAncestors, visibleTree, type RefEntry } from './tree';
import { useVirtualList, virtualIndexes } from './virtual-list';
import { SearchBar } from '../../shared/search-bar';
import { nextReferenceMatch, referenceMatches } from './search';
import './sidebar.css';

const groups: { kind: Section; label: string; icon: IconName }[] = [
  { kind: 'local', label: '本地分支', icon: 'branch' },
  { kind: 'remote', label: '远程分支', icon: 'remote' },
  { kind: 'tags', label: '标签', icon: 'tag' },
  { kind: 'stashes', label: '贮藏', icon: 'stash' },
];
function useRevealHistory() {
  const runtimeId = useProjectScope()?.runtimeId;
  const { requestHistoryLocate } = useRepositoryEvents();
  return (oid: string) => {
    window.dispatchEvent(new CustomEvent('history-reveal', { detail: { runtimeId } }));
    requestHistoryLocate(oid);
  };
}
function opensMenu(event: KeyboardEvent) {
  if (event.altKey || event.metaKey) return false;
  return event.key === 'ContextMenu' && !event.ctrlKey && !event.shiftKey
    || event.key === 'F10' && event.shiftKey && !event.ctrlKey
    || event.key === 'Enter' && event.ctrlKey && !event.shiftKey;
}
type NavigationRequest = { name: string; serial: number };
type SearchRequest = { kind: Section; origin: HTMLElement | null; serial: number };
function RefTree({ refs, current, query, label, kind, navigation }: {
  refs: RefEntry[]; current: string | null; query: string; label: string; kind: 'localBranch' | 'remoteBranch'; navigation: NavigationRequest | null;
}) {
  const revealHistory = useRevealHistory();
  const operations = useRepositoryOperations();
  const tree = useMemo(() => buildRefTree(refs), [refs]);
  const [expanded, setExpanded] = useState<Set<string>>(() => currentAncestors(current));
  const [focused, setFocused] = useState<string | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const lastFocused = useRef<HTMLElement | null>(null);
  const previousIndex = useRef(0);
  const pendingFocus = useRef<string | null>(null);
  const consumedNavigation = useRef(0);
  useEffect(() => {
    setExpanded(previous => new Set([...previous, ...currentAncestors(current)]));
  }, [current]);
  const rows = useMemo(() => visibleTree(tree, expanded, query), [tree, expanded, query]);
  const activeIndex = useMemo(() => {
    const index = rows.findIndex(row => row.node.id === focused);
    return index >= 0 ? index : Math.max(0, rows.findIndex(row => row.node.kind === 'ref' && row.node.path === current));
  }, [rows, focused, current]);
  const active = rows[activeIndex]?.node.id;
  const refsByName = useMemo(() => {
    const result = new Map<string, string>();
    for (const ref of refs) if (!result.has(ref.name)) result.set(ref.name, ref.oid);
    return result;
  }, [refs]);
  const virtual = useVirtualList(rows.length, query);
  const indexes = virtualIndexes(rows.length, virtual.top, virtual.height, virtual.rowHeight, [activeIndex]);
  const located = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!current) { located.current = null; return; }
    if (query || located.current === current) return;
    const index = rows.findIndex(row => row.node.kind === 'ref' && row.node.path === current);
    if (index < 0 || !virtual.height) return;
    if (virtual.reveal(index)) located.current = current;
  }, [current, rows, query, virtual]);
  useLayoutEffect(() => {
    const button = pendingFocus.current ? buttons.current.get(pendingFocus.current) : null;
    if (button) { pendingFocus.current = null; button.focus({ preventScroll: true }); }
  }, [focused, rows]);
  useLayoutEffect(() => {
    if (!navigation || consumedNavigation.current === navigation.serial) return;
    consumedNavigation.current = navigation.serial;
    const path = navigation.name.replace(/^refs\/(heads|remotes)\//, '');
    const id = `ref:${path}`;
    if (!refs.some(ref => ref.name === path)) {
      const fallback = rows[Math.min(previousIndex.current, rows.length - 1)];
      if (fallback) focus(fallback.node.id);
      else virtual.list.current?.closest('section')?.querySelector<HTMLButtonElement>('button')?.focus();
      return;
    }
    setExpanded(previous => new Set([...previous, ...currentAncestors(path)]));
    pendingFocus.current = id;
    setFocused(id);
  }, [navigation, refs, rows]);
  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    const index = rows.findIndex(row => row.node.id === pendingFocus.current);
    if (index >= 0) virtual.reveal(index);
  }, [rows, focused]);
  useLayoutEffect(() => {
    if (!lastFocused.current || lastFocused.current.isConnected || document.activeElement !== document.body) return;
    lastFocused.current = null;
    const row = rows[Math.min(previousIndex.current, rows.length - 1)];
    if (row) focus(row.node.id);
    else virtual.list.current?.closest('section')?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [rows]);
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
    pendingFocus.current = id;
    setFocused(id);
    const index = rows.findIndex(row => row.node.id === id);
    if (index >= 0) virtual.reveal(index);
    buttons.current.get(id)?.focus({ preventScroll: true });
  }
  function keyDown(event: KeyboardEvent, index: number) {
    if (event.nativeEvent.isComposing) return;
    const row = rows[index];
    if (opensMenu(event) && row.node.kind === 'ref') {
      event.preventDefault();
      operations.showMenuAt(event.currentTarget as HTMLElement, {
        kind, name: `${kind === 'localBranch' ? 'refs/heads/' : 'refs/remotes/'}${row.node.path}`, oid: refsByName.get(row.node.path),
      });
      return;
    }
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const page = Math.max(1, Math.floor(virtual.height / virtual.rowHeight) - 1);
    switch (event.key) {
      case 'ArrowDown': focus(rows[Math.min(index + 1, rows.length - 1)]?.node.id); break;
      case 'ArrowUp': focus(rows[Math.max(index - 1, 0)]?.node.id); break;
      case 'Home': focus(rows[0]?.node.id); break;
      case 'End': focus(rows.at(-1)?.node.id); break;
      case 'PageDown': focus(rows[Math.min(index + page, rows.length - 1)]?.node.id); break;
      case 'PageUp': focus(rows[Math.max(index - page, 0)]?.node.id); break;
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
  return <div role="tree" aria-label={label} className="repository-ref-tree" ref={virtual.list}>
    {!rows.length && <p className="repository-sidebar-message">{query ? '无匹配项' : '暂无分支'}</p>}
    {indexes.map((index, visibleIndex) => {
      const row = rows[index];
      const checkedOut = row.node.kind === 'ref' && row.node.path === current;
      const selected = row.node.id === active;
      const oid = refsByName.get(row.node.path);
      const target: Target = { kind, name: `${kind === 'localBranch' ? 'refs/heads/' : 'refs/remotes/'}${row.node.path}`, oid };
      return <Fragment key={row.node.id}>
        <div aria-hidden="true" className="repository-virtual-spacer" style={{ height: (index - (indexes[visibleIndex - 1] ?? -1) - 1) * virtual.rowHeight }} />
      <button type="button" role="treeitem" aria-level={row.depth + 1}
        aria-expanded={row.node.kind === 'folder' ? row.expanded : undefined} aria-selected={selected}
        aria-label={row.node.path} aria-current={checkedOut ? 'true' : undefined} aria-description={checkedOut ? '当前检出分支' : undefined} title={row.node.path}
        tabIndex={row.node.id === active ? 0 : -1} style={{ paddingInlineStart: 27 + row.depth * 14 }}
        className={`repository-ref-row${checkedOut ? ' is-current' : ''}${selected ? ' is-selected' : ''}`}
        data-reference-name={row.node.kind === 'ref' ? target.name : undefined}
        aria-keyshortcuts={row.node.kind === 'ref' ? shortcutAria('selection.copy') : undefined}
        ref={element => {
          if (element) buttons.current.set(row.node.id, element);
          else buttons.current.delete(row.node.id);
        }}
        onFocus={event => { lastFocused.current = event.currentTarget; previousIndex.current = index; setFocused(row.node.id); }}
        onKeyDown={event => keyDown(event, index)}
        draggable={row.node.kind === 'ref'} onDragStart={event => {
          if (row.node.kind === 'ref') setTerminalDrag(event.dataTransfer, { kind: 'text', text: row.node.path });
        }}
        onContextMenu={event => { if (row.node.kind === 'ref') operations.showMenu(event, target); }}
        onDoubleClick={() => { if (row.node.kind === 'ref') operations.open('checkout', target); }}
        onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          if (row.node.kind === 'folder' && !query) toggle(row.node.id);
          else if (row.node.kind === 'ref' && oid) revealHistory(oid);
        }}>
        <span className="repository-ref-marker">
          {row.node.kind === 'folder' ? <Icon name={row.expanded ? 'chevronDown' : 'chevronRight'} /> : checkedOut ? <Icon name="check" /> : null}
        </span>
        <span className="repository-ref-name">{row.node.name}</span>
      </button>
      </Fragment>;
    })}
    <div aria-hidden="true" className="repository-virtual-spacer" style={{ height: (rows.length - (indexes.at(-1) ?? -1) - 1) * virtual.rowHeight }} />
  </div>;
}

type FlatListProps = ({ kind: 'tags'; entries: RefEntry[] }
  | { kind: 'stashes'; entries: NonNullable<SidebarState['sections']['stashes']['data']> }) & { query: string; navigation: NavigationRequest | null };
type FlatEntry = { id: string; text: string; drag: string; target: Target };

function FlatVirtualList(props: FlatListProps) {
  const revealHistory = useRevealHistory();
  const { kind, query, navigation } = props;
  const operations = useRepositoryOperations();
  const normalized = useMemo<FlatEntry[]>(() => props.kind === 'tags'
    ? props.entries.map(entry => ({ id: entry.name, text: entry.name, drag: entry.name,
      target: { kind: 'tag', name: `refs/tags/${entry.name}`, oid: entry.oid } }))
    : props.entries.map(entry => {
      const text = entry.branch ? `${entry.branch}: ${entry.name}` : entry.name;
      return { id: entry.id, text, drag: entry.name, target: { kind: 'stash', name: entry.id, oid: entry.oid, label: text } };
    }), [props.kind, props.entries]);
  const filtered = useMemo(() => {
    const needle = query.toLocaleLowerCase();
    return normalized.filter(entry => `${entry.id} ${entry.text}`.toLocaleLowerCase().includes(needle));
  }, [normalized, query]);
  const [focused, setFocused] = useState<string | null>(null);
  const activeIndex = useMemo(() => Math.max(0, filtered.findIndex(entry => entry.id === focused)), [filtered, focused]);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const lastFocused = useRef<HTMLElement | null>(null);
  const previousIndex = useRef(0);
  const pendingFocus = useRef<string | null>(null);
  const consumedNavigation = useRef(0);
  const virtual = useVirtualList(filtered.length, query);
  const indexes = virtualIndexes(filtered.length, virtual.top, virtual.height, virtual.rowHeight, [0, filtered.length - 1, activeIndex]);
  useLayoutEffect(() => {
    const button = pendingFocus.current ? buttons.current.get(pendingFocus.current) : null;
    if (button) { pendingFocus.current = null; button.focus({ preventScroll: true }); }
  }, [focused, filtered]);
  useLayoutEffect(() => {
    if (!navigation || consumedNavigation.current === navigation.serial) return;
    consumedNavigation.current = navigation.serial;
    const index = filtered.findIndex(entry => entry.target.name === navigation.name);
    if (index >= 0) focus(index);
    else if (filtered.length) focus(Math.min(previousIndex.current, filtered.length - 1));
    else virtual.list.current?.closest('section')?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [navigation, filtered]);
  useLayoutEffect(() => {
    if (!lastFocused.current || lastFocused.current.isConnected || document.activeElement !== document.body) return;
    lastFocused.current = null;
    const entry = filtered[Math.min(previousIndex.current, filtered.length - 1)];
    if (entry) focus(filtered.indexOf(entry));
    else virtual.list.current?.closest('section')?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [filtered]);
  function focus(index: number) {
    const entry = filtered[index];
    if (!entry) return;
    pendingFocus.current = entry.id;
    setFocused(entry.id);
    virtual.reveal(index);
    buttons.current.get(entry.id)?.focus({ preventScroll: true });
  }
  function keyDown(event: KeyboardEvent, index: number) {
    if (event.nativeEvent.isComposing) return;
    if (opensMenu(event)) {
      event.preventDefault();
      operations.showMenuAt(event.currentTarget as HTMLElement, filtered[index].target);
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const page = Math.max(1, Math.floor(virtual.height / virtual.rowHeight) - 1);
    let next: number;
    switch (event.key) {
      case 'ArrowDown': next = index + 1; break;
      case 'ArrowUp': next = index - 1; break;
      case 'PageDown': next = index + page; break;
      case 'PageUp': next = index - page; break;
      case 'Home': next = 0; break;
      case 'End': next = filtered.length - 1; break;
      default: return;
    }
    event.preventDefault();
    focus(Math.max(0, Math.min(filtered.length - 1, next)));
  }
  return <div ref={virtual.list}>
    {!filtered.length && <p className="repository-sidebar-message">{query ? '无匹配项' : kind === 'tags' ? '暂无标签' : '暂无贮藏'}</p>}
    <ul className="repository-flat-list" role="listbox" aria-label={kind === 'tags' ? '标签列表' : '贮藏列表'}>
      {indexes.map((index, visibleIndex) => {
        const entry = filtered[index];
        return <Fragment key={entry.id}>
          <li role="presentation" aria-hidden="true" className="repository-virtual-spacer"
            style={{ height: (index - (indexes[visibleIndex - 1] ?? -1) - 1) * virtual.rowHeight }} />
          <li role="presentation">
            <button type="button" role="option" aria-selected={index === activeIndex}
              aria-setsize={filtered.length} aria-posinset={index + 1}
              className={`repository-ref-row${index === activeIndex ? ' is-selected' : ''}`} title={entry.text} draggable tabIndex={index === activeIndex ? 0 : -1}
              data-reference-name={entry.target.name} aria-keyshortcuts={shortcutAria('selection.copy')}
              ref={element => {
                if (element) buttons.current.set(entry.id, element);
                else buttons.current.delete(entry.id);
              }}
              onFocus={event => { lastFocused.current = event.currentTarget; previousIndex.current = index; setFocused(entry.id); }}
              onKeyDown={event => keyDown(event, index)}
              onDragStart={event => setTerminalDrag(event.dataTransfer, { kind: 'text', text: entry.drag })}
              onContextMenu={event => operations.showMenu(event, entry.target)}
              onDoubleClick={() => operations.open(kind === 'tags' ? 'checkout' : 'applyStash', entry.target)}
              onClick={event => {
                event.currentTarget.focus({ preventScroll: true });
                if (kind === 'tags' && entry.target.oid) revealHistory(entry.target.oid);
              }}>
              <span className="repository-ref-name">{entry.text}</span>
            </button>
          </li>
        </Fragment>;
      })}
      <li aria-hidden="true" className="repository-virtual-spacer" style={{ height: (filtered.length - (indexes.at(-1) ?? -1) - 1) * virtual.rowHeight }} />
    </ul>
  </div>;
}

function SectionContent({ kind, state, query, navigation }: { kind: Section; state: SidebarState; query: string; navigation: NavigationRequest | null }) {
  if (kind === 'local') {
    const local = state.sections.local.data;
    if (!local) return null;
    return <>
      {local.detached && <p className="repository-sidebar-message">HEAD 已分离</p>}
      <RefTree refs={local.branches} current={local.detached ? null : local.currentBranch} query={query} label="本地分支" kind="localBranch" navigation={navigation} />
    </>;
  }
  if (kind === 'remote') {
    const remote = state.sections.remote.data;
    return remote ? <RefTree refs={remote} current={null} query={query} label="远程分支" kind="remoteBranch" navigation={navigation} /> : null;
  }
  if (kind === 'tags') {
    const entries = state.sections.tags.data;
    return entries ? <FlatVirtualList kind="tags" entries={entries} query={query} navigation={navigation} /> : null;
  }
  const entries = state.sections.stashes.data;
  return entries ? <FlatVirtualList kind="stashes" entries={entries} query={query} navigation={navigation} /> : null;
}

function RepositoryGroup({ kind, label, icon, state, store, searchRequest, onActivate }: {
  kind: Section; label: string; icon: IconName; state: SidebarState; store: ReturnType<typeof createSidebarStore>;
  searchRequest: SearchRequest | null; onActivate: (kind: Section) => void;
}) {
  const revealHistory = useRevealHistory();
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const root = useRef<HTMLElement>(null);
  const source = useRef<HTMLElement | null>(null);
  const sourceName = useRef<string | null>(null);
  const [navigation, setNavigation] = useState<NavigationRequest | null>(null);
  const serial = useRef(0);
  const lastMatch = useRef<string | null>(null);
  const id = useId();
  const group = state.sections[kind];
  const matches = useMemo(() => searching ? referenceMatches(state, kind, query) : [], [state, kind, query, searching]);
  const moveTo = (name: string) => setNavigation({ name, serial: ++serial.current });
  function closeSearch() {
    setQuery('');
    setSearching(false);
    const name = sourceName.current;
    if (name) { moveTo(name); return; }
    requestAnimationFrame(() => {
      const trigger = source.current;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
      else root.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
    });
  }
  function openSearch(trigger: HTMLElement | null) {
    if (!trigger?.closest('.repository-sidebar-search')) {
      source.current = trigger;
      sourceName.current = trigger?.closest<HTMLElement>('[data-reference-name]')?.dataset.referenceName ?? null;
      lastMatch.current = sourceName.current;
    }
    onActivate(kind);
    setSearching(true);
    if (!group.expanded) store.toggle(kind);
    requestAnimationFrame(() => {
      const input = root.current?.querySelector<HTMLInputElement>('.repository-sidebar-search input');
      input?.focus(); input?.select();
    });
  }
  useLayoutEffect(() => {
    if (searchRequest?.kind === kind) openSearch(searchRequest.origin);
  }, [searchRequest]);
  function activateMatch(backward: boolean) {
    const match = nextReferenceMatch(matches, lastMatch.current, backward);
    if (!match) return;
    lastMatch.current = match.name;
    moveTo(match.name);
    revealHistory(match.oid);
  }
  return <section ref={root} className="repository-sidebar-group" aria-label={label} data-sidebar-section={kind}
    onFocusCapture={() => onActivate(kind)}>
    <div className="repository-sidebar-group-header">
      <button type="button" className="repository-sidebar-group-toggle" aria-expanded={group.expanded} aria-controls={id}
        onClick={() => { onActivate(kind); if (searching && group.expanded) closeSearch(); store.toggle(kind); }}>
        <Icon name={group.expanded ? 'chevronDown' : 'chevronRight'} /><Icon name={icon} /><span>{label}</span>
      </button>
      <IconButton icon="search" label={`搜索${label}`} aria-expanded={searching}
        aria-keyshortcuts={shortcutAria('content.find')} onClick={event => searching ? closeSearch() : openSearch(event.currentTarget)} />
    </div>
    <div id={id} hidden={!group.expanded}>
      {searching && <div className="repository-sidebar-search"><SearchBar label={`搜索${label}`} query={query}
        onQuery={value => { setQuery(value); lastMatch.current = null; }} onClose={closeSearch}
        count={`${matches.length} 项`} onNext={activateMatch} busy={group.loading} /></div>}
      {group.loading && group.data === null && <p role="status" className="repository-sidebar-message">正在加载…</p>}
      {group.error && <div role="alert" className="repository-sidebar-error"><span>{group.data !== null ? '刷新失败：' : ''}{group.error}</span>
        <button type="button" onClick={() => void store.retry(kind)}>重试</button></div>}
      <SectionContent kind={kind} state={state} query={query.trim()} navigation={navigation} />
    </div>
  </section>;
}

export function RepositorySidebar({ open, projectName }: { open: boolean; projectName?: string }) {
  const runtimeId = useProjectScope()?.runtimeId;
  const invoke = useProjectInvoke();
  const operations = useRepositoryOperations();
  const aside = useRef<HTMLElement>(null);
  const activeGroup = useRef<Section>('local');
  const [searchRequest, setSearchRequest] = useState<SearchRequest | null>(null);
  const requestSerial = useRef(0);
  useShortcut('content.find', event => {
    const origin = event.target instanceof HTMLElement ? event.target : null;
    const selectedGroup = origin?.closest<HTMLElement>('[data-sidebar-section]')?.dataset.sidebarSection as Section | undefined;
    const kind = selectedGroup ?? activeGroup.current;
    setSearchRequest({ kind, origin, serial: ++requestSerial.current });
  }, { scope: 'sidebar', enabled: open, target: () => aside.current });
  useShortcut('selection.copy', event => {
    if (!(event.target instanceof HTMLElement)) return false;
    const row = event.target.closest<HTMLElement>('[data-reference-name]');
    const name = row?.dataset.referenceName;
    if (!name) return false;
    void operations.copyText(name, '已复制引用');
    return true;
  }, { scope: 'sidebar', enabled: open, target: () => aside.current });
  const [store] = useState(() => createSidebarStore(createSidebarApi(runtimeId)));
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  useEffect(() => { store.setOpen(open); }, [open, store]);
  useEffect(() => () => store.dispose(), [store]);
  useEffect(() => {
    const refresh = (event: Event) => { if (isProjectEvent(event, runtimeId)) store.refreshExpanded(); };
    window.addEventListener('gittrace:repository-changed', refresh);
    return () => window.removeEventListener('gittrace:repository-changed', refresh);
  }, [store, runtimeId]);
  return <aside ref={aside} className="repository-sidebar" data-keyboard-scope="sidebar" aria-label="仓库导航">
    <header className="repository-sidebar-header">
      {state.info.data && <h1 title={state.info.data.path}>{projectName ?? state.info.data.name}</h1>}
      <IconButton icon="repository" label="打开目录" onClick={() => { void invoke('open_repository_directory'); }} />
      {state.info.loading && !state.info.data && <span role="status">正在加载…</span>}
      {state.info.error && <div role="alert" className="repository-sidebar-error"><span>{state.info.error}</span>
        <button type="button" onClick={() => void store.retry('info')}>重试</button></div>}
    </header>
    <div className="repository-sidebar-groups">
      {groups.map(group => <RepositoryGroup key={group.kind} {...group} state={state} store={store}
        searchRequest={searchRequest} onActivate={kind => { activeGroup.current = kind; }} />)}
    </div>
  </aside>;
}
