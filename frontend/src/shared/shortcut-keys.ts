export type KeyChord = { key: string; meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean };
export type KeyInput = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'> & { code?: string };

export function matchesChord(event: KeyInput, chord: KeyChord) {
  const code = /^\d$/.test(chord.key) ? `Digit${chord.key}` : ({ '[': 'BracketLeft', ']': 'BracketRight' } as Record<string, string>)[chord.key];
  const keyMatches = event.key.toLowerCase() === chord.key.toLowerCase() || Boolean(code && event.code === code);
  return keyMatches && event.metaKey === Boolean(chord.meta)
    && event.ctrlKey === Boolean(chord.ctrl) && event.altKey === Boolean(chord.alt) && event.shiftKey === Boolean(chord.shift);
}

export function chordLabel(chord: KeyChord) {
  const key = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Backspace: '⌫', Enter: 'Enter' }[chord.key] ?? chord.key.toUpperCase();
  return `${chord.ctrl ? '⌃' : ''}${chord.alt ? '⌥' : ''}${chord.shift ? '⇧' : ''}${chord.meta ? '⌘' : ''}${key}`;
}

export function chordAria(chord: KeyChord) {
  return [chord.ctrl && 'Control', chord.alt && 'Alt', chord.shift && 'Shift', chord.meta && 'Meta', chord.key].filter(Boolean).join('+');
}

export type ShortcutDefinition = {
  label: string; group: string; chord: KeyChord; allowInInput?: boolean; terminal?: boolean;
  windows?: readonly ('library' | 'project')[]; scopes?: readonly string[]; object?: string; detail?: string; documentOnly?: boolean;
};
export const shortcutDefinitions = {
  'app.help': { label: '快捷键帮助', group: '应用与工作台', chord: { key: '/', meta: true }, allowInInput: true, terminal: true },
  'app.projectBrowser': { label: '切到项目库', group: '标签页', chord: { key: 'o', meta: true, shift: true }, allowInInput: true, terminal: true },
  'app.tabsPrevious': { label: '上一个标签', group: '标签页', chord: { key: '[', meta: true, shift: true }, allowInInput: true, terminal: true },
  'app.tabsNext': { label: '下一个标签', group: '标签页', chord: { key: ']', meta: true, shift: true }, allowInInput: true, terminal: true },
  'app.tabsClose': { label: '关闭当前项目标签', group: '标签页', chord: { key: 'w', meta: true }, allowInInput: true, terminal: true },
  'app.tabsReopen': { label: '重新打开刚关闭的项目', group: '标签页', chord: { key: 't', meta: true, shift: true }, allowInInput: true, terminal: true },
  'panel.toggleSidebar': { label: '显示或收起侧栏', group: '应用与工作台', chord: { key: '1', meta: true }, allowInInput: true, terminal: true },
  'panel.toggleStatus': { label: '显示或收起文件状态', group: '应用与工作台', chord: { key: '2', meta: true }, allowInInput: true, terminal: true },
  'panel.toggleHistory': { label: '显示或收起提交历史', group: '应用与工作台', chord: { key: '3', meta: true }, allowInInput: true, terminal: true },
  'panel.toggleCommands': { label: '显示或收起终端', group: '应用与工作台', chord: { key: '4', meta: true }, allowInInput: true, terminal: true },
  'panel.sidebar': { label: '聚焦侧栏', group: '应用与工作台', chord: { key: '1', meta: true, shift: true }, allowInInput: true, terminal: true },
  'panel.status': { label: '聚焦文件状态', group: '应用与工作台', chord: { key: '2', meta: true, shift: true }, allowInInput: true, terminal: true },
  'panel.history': { label: '聚焦提交历史', group: '应用与工作台', chord: { key: '3', meta: true, shift: true }, allowInInput: true, terminal: true },
  'panel.commands': { label: '聚焦终端', group: '应用与工作台', chord: { key: '4', meta: true, shift: true }, allowInInput: true, terminal: true },
  'panel.next': { label: '下一个主要区域', group: '应用与工作台', chord: { key: 'F6' }, allowInInput: true, terminal: true },
  'panel.previous': { label: '上一个主要区域', group: '应用与工作台', chord: { key: 'F6', shift: true }, allowInInput: true, terminal: true },
  'view.refresh': { label: '重新读取当前入口数据', group: '应用与工作台', chord: { key: 'r', meta: true }, allowInInput: true, terminal: true },
  'composer.focus': { label: '编辑提交说明', group: '提交', chord: { key: 'm', meta: true, shift: true }, allowInInput: true, terminal: true },
  'identity.open': { label: '选择提交身份', group: '提交', chord: { key: 'i', meta: true, shift: true }, allowInInput: true, terminal: true },
  'commit.submit': { label: '提交说明编辑器内提交', group: '提交', chord: { key: 'Enter', meta: true } },
  'status.stageAll': { label: '全部暂存', group: '提交', chord: { key: 'a', meta: true, shift: true } },
  'status.unstageAll': { label: '全部取消暂存', group: '提交', chord: { key: 'u', meta: true, shift: true } },
  'repository.fetch': { label: '获取远程更新', group: '仓库操作', chord: { key: 'f', meta: true, shift: true } },
  'repository.pull': { label: '拉取', group: '仓库操作', chord: { key: 'l', meta: true, shift: true } },
  'repository.push': { label: '推送', group: '仓库操作', chord: { key: 'p', meta: true, shift: true } },
  'selection.copy': { label: '复制焦点条目的引用、提交 ID 或路径', group: '仓库操作', chord: { key: 'c', meta: true, shift: true } },
  'content.find': { label: '查找当前内容', group: '当前区域', chord: { key: 'f', meta: true }, allowInInput: true },
  'library.add': { label: '添加或创建项目', group: '项目库', chord: { key: 'o', meta: true } },
  'library.folder': { label: '新建文件夹', group: '项目库', chord: { key: 'n', meta: true, shift: true } },
  'library.cut': { label: '标记待移动条目', group: '项目库', chord: { key: 'x', meta: true } },
  'library.paste': { label: '将待移动条目移入当前文件夹', group: '项目库', chord: { key: 'v', meta: true } },
} satisfies Record<string, ShortcutDefinition>;

export type ShortcutId = keyof typeof shortcutDefinitions;
export const shortcutLabel = (id: ShortcutId | 'sidebar.search') => chordLabel(shortcutDefinitions[id === 'sidebar.search' ? 'content.find' : id].chord);
export const shortcutAria = (id: ShortcutId | 'sidebar.search') => chordAria(shortcutDefinitions[id === 'sidebar.search' ? 'content.find' : id].chord);

export type ShortcutLayer = 'application' | 'region' | 'control' | 'overlay';
export type ShortcutProjectOwner = { runtimeId: string; active: boolean };
export type ShortcutCandidate = {
  id: string; chord: KeyChord; scope?: string; layer: ShortcutLayer; owner?: unknown; enabled?: boolean; priority?: number; distance?: number;
  projectOwner?: ShortcutProjectOwner | null;
};
const layerOrder: Record<ShortcutLayer, number> = { application: 0, region: 1, control: 2, overlay: 3 };

export function isShortcutOwnerActive(owner: ShortcutProjectOwner | null | undefined, activeRuntimeId?: string | null) {
  return !owner || owner.active && (activeRuntimeId === undefined || owner.runtimeId === activeRuntimeId);
}

export function shortcutAllowedInOverlay(id: ShortcutId, overlay: 'operation' | 'modal' | null) {
  return !overlay || id === 'app.help' || overlay === 'operation' && (id.startsWith('app.tabs') || id === 'app.projectBrowser');
}

export function orderShortcutCandidates<T extends ShortcutCandidate>(candidates: readonly T[]): T[] {
  const active = candidates.filter(candidate => isShortcutOwnerActive(candidate.projectOwner));
  const enabled = active.filter(candidate => candidate.enabled !== false);
  for (let index = 0; index < enabled.length; index++) {
    const entry = enabled[index];
    const duplicate = enabled.slice(index + 1).find(other => other.layer === entry.layer && other.scope === entry.scope
      && other.owner === entry.owner && chordAria(other.chord).toLowerCase() === chordAria(entry.chord).toLowerCase());
    if (duplicate) throw new Error(`快捷键注册冲突：${entry.id} 与 ${duplicate.id}，作用域 ${entry.scope ?? 'application'}，${chordLabel(entry.chord)}`);
  }
  return active.sort((a, b) => layerOrder[b.layer] - layerOrder[a.layer] || (a.distance ?? 0) - (b.distance ?? 0)
    || Number(a.enabled === false) - Number(b.enabled === false)
    || (b.priority ?? 0) - (a.priority ?? 0));
}

export function shortcutWindow(id: ShortcutId): 'library' | 'project' | 'both' {
  if (id.startsWith('app.') || id === 'content.find' || id === 'view.refresh') return 'both';
  return id.startsWith('library.') ? 'library' : 'project';
}

export function shortcutScope(id: ShortcutId): readonly string[] | null {
  if (id.startsWith('library.')) return ['library'];
  if (id.startsWith('status.') || id.startsWith('commit.')) return ['status'];
  if (id === 'selection.copy') return ['status', 'history', 'sidebar'];
  if (id === 'content.find') return ['library', 'status', 'history', 'sidebar'];
  return null;
}

export function focusIdentity(attributes: Record<string, string | null>): [string, string][] {
  for (const name of ['data-focus-key', 'data-entry-id', 'data-reference-name', 'data-file-path', 'data-file-index', 'id', 'aria-label', 'aria-labelledby']) {
    const value = attributes[name];
    if (value) return [[name, value]];
  }
  return [];
}

export function isEditing(target: Element | null) {
  return Boolean(target?.closest('input, textarea, [contenteditable="true"], [role="textbox"]'));
}

export function hasKeyboardOverlay() {
  return Array.from(document.querySelectorAll('dialog[open], [data-keyboard-overlay="true"]'))
    .some(element => element.getClientRects().length > 0);
}
