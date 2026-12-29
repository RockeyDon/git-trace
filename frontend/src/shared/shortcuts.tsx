import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from './icon-button';
import { chordLabel, isEditing, isShortcutOwnerActive, matchesChord, orderShortcutCandidates,
  shortcutAllowedInOverlay, shortcutDefinitions, shortcutScope, shortcutWindow } from './shortcut-keys';
import type { ShortcutCandidate, ShortcutDefinition, ShortcutId } from './shortcut-keys';
import { listenOutsideInteraction } from './outside-interaction';
import { useProjectScope } from './project-scope';
import './shortcuts.css';

export { shortcutAria, shortcutLabel } from './shortcut-keys';
export type { ShortcutId } from './shortcut-keys';
type Handler = (event: KeyboardEvent) => boolean | void;
export type ShortcutOptions = {
  enabled?: boolean; scope?: string; allowInInput?: boolean; priority?: number; disabledReason?: string; target?: () => HTMLElement | null;
};
type Registration = { id: ShortcutId; handler: Handler; options: ShortcutOptions; projectOwner: ReturnType<typeof useProjectScope> };
export type ShortcutActiveEntry = { kind: 'library' | 'project'; id: string };
type HelpContext = {
  window: 'library' | 'project'; scope?: string; object: string; overlay?: string; overlayKind: 'operation' | 'modal' | null;
  entries: Registration[]; origin: HTMLElement | null;
};
type Shortcuts = { registrations: Map<symbol, Registration>; showHelp: () => void };
const ShortcutContext = createContext<Shortcuts | null>(null);

export function useShortcut(id: ShortcutId, handler: Handler, options: ShortcutOptions = {}) {
  const context = useContext(ShortcutContext);
  const projectOwner = useProjectScope();
  const latest = useRef({ id, handler, options, projectOwner });
  latest.current = { id, handler, options, projectOwner };
  useEffect(() => {
    if (!context) throw new Error('Missing ShortcutProvider');
    const token = Symbol(id);
    const registration = { get id() { return latest.current.id; }, get handler() { return latest.current.handler; },
      get options() { return latest.current.options; }, get projectOwner() { return latest.current.projectOwner; } };
    context.registrations.set(token, registration);
    return () => { context.registrations.delete(token); };
  }, [context, id]);
}

const overlaySelector = 'dialog[open], [data-keyboard-overlay="true"]';
const visible = (element: Element) => element.getClientRects().length > 0 && !element.closest('[inert], [hidden]');
const overlayOf = (element: Element | null) => element?.closest<HTMLElement>(overlaySelector) ?? null;
const isWindowRoot = (target: Element | null) => !target || target === document.body || target === document.documentElement
  || target === document.getElementById('root');
const libraryRoot = () => Array.from(document.querySelectorAll<HTMLElement>('.project-browser[data-keyboard-scope="library"]')).find(visible);
const overlayKind = (overlay: HTMLElement | null) => overlay ? overlay.dataset.keyboardTabSwitch === 'true' ? 'operation' : 'modal' : null;

function topOverlay(target: Element | null) {
  const overlays = Array.from(document.querySelectorAll<HTMLElement>(overlaySelector)).filter(visible);
  const active = overlayOf(target);
  return active && overlays.includes(active) ? active : overlays.at(-1) ?? null;
}

function regionScope(target: Element | null): string | undefined {
  const direct = target?.closest<HTMLElement>('[data-keyboard-scope]')?.dataset.keyboardScope;
  if (direct) return direct;
  const overlay = overlayOf(target);
  if (!overlay?.id) return !topOverlay(target) && isWindowRoot(target) && libraryRoot() ? 'library' : undefined;
  const trigger = Array.from(document.querySelectorAll<HTMLElement>('[aria-controls]'))
    .find(element => element.getAttribute('aria-controls')?.split(/\s+/).includes(overlay.id));
  return trigger?.closest<HTMLElement>('[data-keyboard-scope]')?.dataset.keyboardScope;
}

function ownerDistance(target: Element | null, owner: HTMLElement | null) {
  let distance = 0;
  for (let node: Element | null = target; node; node = node.parentElement) {
    if (node === owner) return distance;
    distance++;
  }
  return Number.MAX_SAFE_INTEGER;
}

type Candidate = ShortcutCandidate & { entry: Registration };
function candidatesFor(registrations: Iterable<Registration>, target: Element | null, overlay: HTMLElement | null, activeRuntimeId?: string | null) {
  const scope = regionScope(target);
  const candidates: Candidate[] = [];
  for (const entry of registrations) {
    if (!isShortcutOwnerActive(entry.projectOwner, activeRuntimeId)) continue;
    const owner = entry.options.target?.() ?? null;
    const ownsLibraryWindow = !overlay && scope === 'library' && isWindowRoot(target) && owner !== null && owner === libraryRoot();
    if (entry.options.target && (!owner || !owner.contains(target) && !ownsLibraryWindow)) continue;
    if (entry.options.scope && entry.options.scope !== scope) continue;
    const ownedByOverlay = Boolean(overlay && owner && (overlay === owner || overlay.contains(owner)));
    if (overlay && !ownedByOverlay && !shortcutAllowedInOverlay(entry.id, overlayKind(overlay))) continue;
    candidates.push({ id: entry.id, chord: shortcutDefinitions[entry.id].chord, scope: entry.options.scope, owner,
      layer: ownedByOverlay ? 'overlay' : owner ? 'control' : entry.options.scope ? 'region' : 'application',
      enabled: entry.options.enabled, priority: entry.options.priority, distance: ownerDistance(target, owner), projectOwner: entry.projectOwner, entry });
  }
  return orderShortcutCandidates(candidates);
}

const scopeNames: Record<string, string> = { tabs: '标签栏', library: '项目库', sidebar: '仓库导航', history: '提交历史', status: '文件状态', commands: '终端' };
const actionObjects: Partial<Record<ShortcutId, string>> = {
  'content.find': '查找当前列表或 Diff 的内容，关闭后返回来源。',
  'selection.copy': '引用复制完整名称，提交复制完整 ID。历史文件复制相对路径，工作区文件复制绝对路径。',
  'repository.fetch': '打开当前仓库的获取表单，确认后执行。',
  'repository.pull': '打开当前分支的拉取表单，确认后执行。',
  'repository.push': '打开当前分支的推送表单，确认后执行。',
  'commit.submit': '仅在提交说明编辑器内执行，使用已核对的身份提交已暂存内容。',
  'status.stageAll': '作用于当前仓库全部可暂存文件，不依赖单个文件焦点。',
  'status.unstageAll': '作用于当前仓库全部已暂存改动。',
  'library.cut': '标记当前项目或文件夹，随后进入目标文件夹并粘贴。',
  'library.paste': '把待移动条目放入当前文件夹。',
};

export function ShortcutProvider({ children, activeEntry }: { children: ReactNode; activeEntry?: ShortcutActiveEntry }) {
  const [help, setHelp] = useState<HelpContext | null>(null);
  const helpRef = useRef(help);
  helpRef.current = help;
  const lastScope = useRef<string | undefined>(undefined);
  const lastObject = useRef<HTMLElement | null>(null);
  const activeEntryRef = useRef(activeEntry);
  if (activeEntryRef.current?.id !== activeEntry?.id || activeEntryRef.current?.kind !== activeEntry?.kind) {
    lastScope.current = undefined;
    lastObject.current = null;
  }
  activeEntryRef.current = activeEntry;
  const activeRuntimeId = () => activeEntryRef.current?.id;
  useEffect(() => { setHelp(null); }, [activeEntry?.id, activeEntry?.kind]);
  const [context] = useState<Shortcuts>(() => ({ registrations: new Map(), showHelp: () => {
    if (helpRef.current) return;
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overlay = topOverlay(origin);
    const scope = regionScope(origin) ?? lastScope.current;
    const subject = regionScope(origin) || overlay ? origin : lastObject.current ?? origin;
    const object = subject?.getAttribute('data-reference-name') ?? subject?.getAttribute('aria-label') ?? subject?.getAttribute('title')
      ?? subject?.textContent?.trim().slice(0, 100) ?? '当前窗口';
    setHelp({ window: activeEntryRef.current?.kind ?? (libraryRoot() ? 'library' : 'project'), scope, object, overlayKind: overlayKind(overlay),
      overlay: overlay?.getAttribute('aria-label') ?? overlay?.querySelector('h2, h3, strong')?.textContent ?? (overlay ? '当前浮层' : undefined),
      entries: [...context.registrations.values()].filter(entry => isShortcutOwnerActive(entry.projectOwner, activeRuntimeId())
        && (!entry.options.target || Boolean(entry.options.target()?.contains(subject))))
        .map(entry => ({ ...entry, options: { ...entry.options } })), origin });
  } }));
  useEffect(() => {
    const rememberScope = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('.shortcut-help')) return;
      const scope = regionScope(target);
      if (scope) {
        lastScope.current = scope;
        if (target instanceof HTMLElement) lastObject.current = target;
      }
    };
    const helpKeydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const target = event.target instanceof Element ? event.target : null;
      if (matchesChord(event, shortcutDefinitions['app.help'].chord)) {
        event.preventDefault(); event.stopPropagation();
        if (helpRef.current) {
          const origin = helpRef.current.origin;
          setHelp(null);
          requestAnimationFrame(() => { if (origin?.isConnected && !origin.closest('[inert], [hidden]')) origin.focus({ preventScroll: true }); });
        } else if (!event.repeat) context.showHelp();
        return;
      }
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const target = event.target instanceof Element ? event.target : null;
      const overlay = topOverlay(target);
      const terminal = Boolean(target?.closest('.command-terminal'));
      const registrations = [...context.registrations.values()].filter(entry => isShortcutOwnerActive(entry.projectOwner, activeRuntimeId()));
      const candidates = candidatesFor(registrations, target, overlay, activeRuntimeId()).filter(({ entry }) => {
        const definition: ShortcutDefinition = shortcutDefinitions[entry.id];
        return matchesChord(event, definition.chord) && (!terminal || definition.terminal)
          && (!isEditing(target) || (entry.options.allowInInput ?? definition.allowInInput));
      });
      for (const { entry } of candidates) {
        if (entry.options.enabled === false || event.repeat) { event.preventDefault(); event.stopPropagation(); return; }
        if (entry.handler(event) === false) continue;
        event.preventDefault(); event.stopPropagation(); return;
      }
      if (overlay && registrations.some(entry => matchesChord(event, shortcutDefinitions[entry.id].chord))) {
        event.preventDefault(); event.stopPropagation();
      }
    };
    // Bubble dispatch gives the active input, list or menu first ownership of its native/local keys.
    document.addEventListener('keydown', keydown);
    document.addEventListener('keydown', helpKeydown, true);
    document.addEventListener('focusin', rememberScope);
    return () => {
      document.removeEventListener('keydown', keydown); document.removeEventListener('keydown', helpKeydown, true);
      document.removeEventListener('focusin', rememberScope);
    };
  }, [context]);
  const close = () => {
    const origin = help?.origin;
    setHelp(null);
    requestAnimationFrame(() => { if (origin?.isConnected && !origin.closest('[inert], [hidden]')) origin.focus({ preventScroll: true }); });
  };
  return <ShortcutContext.Provider value={context}>{children}{help && <ShortcutHelp context={help} onClose={close} />}</ShortcutContext.Provider>;
}

export function ShortcutHelpButton() {
  const context = useContext(ShortcutContext);
  return <IconButton icon="keyboard" label="快捷键帮助" shortcut="app.help" onClick={() => context?.showHelp()} />;
}

function ShortcutHelp({ context, onClose }: { context: HelpContext; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const title = useId();
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const releaseOutside = listenOutsideInteraction(
      () => Array.from(element.children).filter((child): child is HTMLElement => child instanceof HTMLElement),
      () => close.current(),
    );
    return () => { releaseOutside(); element.close(); };
  }, []);
  const entries = (Object.entries(shortcutDefinitions) as [ShortcutId, ShortcutDefinition][]).filter(([id]) => {
    if (shortcutWindow(id) !== 'both' && shortcutWindow(id) !== context.window) return false;
    const scopes = shortcutScope(id);
    return !scopes || Boolean(context.scope && scopes.includes(context.scope));
  });
  const groups = [...new Set(entries.map(([, entry]) => entry.group))];
  const reason = (id: ShortcutId) => {
    if (!shortcutAllowedInOverlay(id, context.overlayKind)) return '浮层打开时停用后台操作，请先完成或退出当前浮层。';
    if (context.scope === 'commands' && id.startsWith('repository.')) return '终端输入区保留当前组合键，请先切到仓库内容区域。';
    const registrations = context.entries.filter(entry => entry.id === id && (!entry.options.scope || entry.options.scope === context.scope));
    if (registrations.length && registrations.every(entry => entry.options.enabled === false)) {
      return registrations.find(entry => entry.options.disabledReason)?.options.disabledReason ?? '当前状态下不可用。';
    }
    return null;
  };
  return createPortal(<dialog ref={dialog} className="shortcut-help" aria-labelledby={title} onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><h2 id={title}>键盘快捷键</h2></header>
    <div className="shortcut-help-content"><p className="shortcut-help-context">{context.window === 'library' ? '项目库' : '项目工作台'}
      {context.scope && ` · ${scopeNames[context.scope] ?? context.scope}`}{context.overlay && ` · ${context.overlay}`}</p>
      <p className="shortcut-help-object">当前对象 · {context.object}</p>
      {groups.map(group => <section key={group}><h3>{group}</h3><dl>
        {entries.filter(([, entry]) => entry.group === group).map(([id, entry]) => <div key={id} data-unavailable={Boolean(reason(id)) || undefined}>
          <dt>{entry.label}{actionObjects[id] && <small>{actionObjects[id]}</small>}{reason(id) && <small role="note">{reason(id)}</small>}</dt>
          <dd><kbd>{chordLabel(entry.chord)}</kbd></dd></div>)}
      </dl></section>)}
      <section><h3>当前内容的操作规则</h3><dl>
        <div><dt>列表内移动、翻页与首末定位</dt><dd><kbd>方向键 · PageUp/Down · Home/End</kbd></dd></div>
        <div><dt>进入控件和离开菜单，退出最上层浮层</dt><dd><kbd>Tab · ⇧Tab · Esc</kbd></dd></div>
        {context.scope === 'tabs' && <div><dt>切换标签与首末定位</dt><dd><kbd>← · → · Home · End</kbd></dd></div>}
        {context.scope !== 'commands' && <div><dt>打开当前条目的操作菜单</dt><dd><kbd>⇧F10 · ContextMenu</kbd></dd></div>}
        {context.scope === 'status' && <><div><dt>暂存或取消暂存焦点文件</dt><dd><kbd>Space</kbd></dd></div>
          <div><dt>列表方向键同步选择与 Diff，输入框方向键编辑文字</dt><dd /></div></>}
        {context.scope === 'library' && <><div><dt>打开、上一级、重命名、移除当前条目</dt><dd><kbd>Enter · ⌘↑ · F2 · ⌘⌫</kbd></dd></div>
          <div><dt>移动到相邻空网格</dt><dd><kbd>⌘⌥方向键</kbd></dd></div></>}
        {(context.scope === 'history' || context.scope === 'status') && <>
          <div><dt>Diff 选区扩展、全选与复制</dt><dd><kbd>⇧方向键 · ⌘A · ⌘C</kbd></dd></div>
          <div><dt>文本有选区时复制文字，条目复制使用专用快捷键</dt><dd /></div></>}
      </dl></section>
      {context.scope === 'commands' && <section><h3>终端</h3><p>Tab、Ctrl 和 Option 组合键交给 Shell。
        ⌘C 有选区时复制，没有选区时发送中断。⌃C 同样中断当前任务。⌘⇧数字或 F6 可离开终端。</p>
        <p>Shell 菜单的方向键只移动候选，确认切换会重启终端。</p></section>}
      <p>普通表单使用 ⌘Enter 确认。危险操作须聚焦确认按钮后按 Enter 或 Space。功能键可能需要配合 Fn。</p>
    </div>
  </dialog>, document.body);
}
