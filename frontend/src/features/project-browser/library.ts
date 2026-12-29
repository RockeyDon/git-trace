import { invoke } from '@tauri-apps/api/core';

export type LibraryPosition = { column: number; row: number };
export type LibraryEntry = { id: string; kind: 'folder' | 'project'; name: string; parentId: string | null; path?: string; position: LibraryPosition };
export type LastSession = { projects: { name: string; path: string; libraryId?: string }[]; active: string };
export type Library = { version: 3; entries: LibraryEntry[]; lastSession?: LastSession };

function validPosition(value: unknown): value is LibraryPosition {
  if (!value || typeof value !== 'object') return false;
  const position = value as Record<string, unknown>;
  return Number.isInteger(position.column) && Number.isInteger(position.row)
    && (position.column as number) >= 0 && (position.row as number) >= 0;
}

export function validateLibrary(value: unknown): Library {
  if (!value || typeof value !== 'object') throw new Error('项目库返回了无效数据。');
  const library = value as Record<string, unknown>;
  if (library.version !== 3 || !Array.isArray(library.entries)) throw new Error('项目库格式不受支持。');
  const ids = new Set<string>();
  const entries: LibraryEntry[] = library.entries.map(value => {
    if (!value || typeof value !== 'object') throw new Error('项目库包含无效条目。');
    const entry = value as Record<string, unknown>;
    if (typeof entry.id !== 'string' || !entry.id || ids.has(entry.id) || (entry.kind !== 'folder' && entry.kind !== 'project')
      || typeof entry.name !== 'string' || !entry.name.trim() || (entry.parentId !== null && typeof entry.parentId !== 'string')
      || !validPosition(entry.position)
      || (entry.kind === 'project' && (typeof entry.path !== 'string' || !entry.path))) throw new Error('项目库包含无效条目。');
    ids.add(entry.id);
    return { id: entry.id, kind: entry.kind, name: entry.name, parentId: entry.parentId,
      position: { column: (entry.position as LibraryPosition).column, row: (entry.position as LibraryPosition).row },
      ...(entry.kind === 'project' ? { path: entry.path as string } : {}) };
  });
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const positions = new Set<string>();
  for (const entry of entries) {
    const position = JSON.stringify([entry.parentId, entry.position.column, entry.position.row]);
    if (positions.has(position)) throw new Error('项目库包含重复的网格位置。');
    positions.add(position);
    const visited = new Set([entry.id]);
    let parent = entry.parentId;
    while (parent !== null) {
      const ancestor = byId.get(parent);
      if (!ancestor || ancestor.kind !== 'folder' || visited.has(parent)) throw new Error('项目库文件夹层级无效。');
      visited.add(parent);
      parent = ancestor.parentId;
    }
  }
  const lastSession = library.lastSession == null ? undefined : validateLastSession(library.lastSession);
  return { version: 3, entries, ...(lastSession ? { lastSession } : {}) };
}

function validateLastSession(value: unknown): LastSession {
  if (!value || typeof value !== 'object') throw new Error('项目恢复会话格式无效。');
  const session = value as Record<string, unknown>;
  if (!Array.isArray(session.projects) || typeof session.active !== 'string') throw new Error('项目恢复会话格式无效。');
  const paths = new Set<string>();
  const projects = session.projects.map(value => {
    if (!value || typeof value !== 'object') throw new Error('项目恢复会话包含无效项目。');
    const project = value as Record<string, unknown>;
    if (typeof project.name !== 'string' || !project.name.trim() || typeof project.path !== 'string' || !project.path
      || paths.has(project.path) || (project.libraryId != null && (typeof project.libraryId !== 'string' || !project.libraryId))) {
      throw new Error('项目恢复会话包含无效项目。');
    }
    paths.add(project.path);
    return { name: project.name, path: project.path, ...(typeof project.libraryId === 'string' ? { libraryId: project.libraryId } : {}) };
  });
  if (session.active !== 'library' && !paths.has(session.active)) throw new Error('项目恢复会话的活动项目不存在。');
  return { projects, active: session.active };
}

export async function loadLibrary(): Promise<Library> { return validateLibrary(await invoke('library_load')); }
export async function mutateLibrary(command: string, args: Record<string, unknown>): Promise<Library> {
  const value: unknown = await invoke(command, args);
  return validateLibrary(value);
}
export async function openProject(id: string): Promise<void> { await invoke('project_open', { id }); }

export function ancestors(library: Library, parentId: string | null): LibraryEntry[] {
  const byId = new Map(library.entries.map(entry => [entry.id, entry]));
  const result: LibraryEntry[] = [];
  let id = parentId;
  while (id !== null) {
    const entry = byId.get(id);
    if (!entry) break;
    result.unshift(entry);
    id = entry.parentId;
  }
  return result;
}

export function canMove(library: Library, id: string, parentId: string | null, position?: LibraryPosition): boolean {
  const entry = library.entries.find(entry => entry.id === id);
  if (!entry || id === parentId || (position && !validPosition(position))) return false;
  if (parentId === null) {
    if (entry.parentId === null && !position) return false;
    return !position || !library.entries.some(other => other.id !== id && other.parentId === null
      && other.position.column === position.column && other.position.row === position.row);
  }
  const parent = library.entries.find(entry => entry.id === parentId);
  if (parent?.kind !== 'folder' || ancestors(library, parentId).some(ancestor => ancestor.id === id)) return false;
  if (entry.parentId === parentId && !position) return false;
  if (!position) return true;
  return !library.entries.some(other => other.id !== id && other.parentId === parentId
    && other.position.column === position.column && other.position.row === position.row);
}

export function firstEmptyPosition(library: Library, parentId: string | null): LibraryPosition {
  const occupied = new Set(library.entries.filter(entry => entry.parentId === parentId)
    .map(entry => `${entry.position.column}:${entry.position.row}`));
  for (let row = 0; ; row++) {
    for (let column = 0; column < 8; column++) {
      if (!occupied.has(`${column}:${row}`)) return { column, row };
    }
  }
}

export function adjacentEmptyPosition(library: Library, entry: LibraryEntry, direction: string): LibraryPosition | null {
  const offsets: Record<string, number[]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const offset = offsets[direction];
  if (!offset) return null;
  const position = { column: entry.position.column + offset[0], row: entry.position.row + offset[1] };
  return canMove(library, entry.id, entry.parentId, position) ? position : null;
}

export function childEntries(library: Library, parentId: string | null): LibraryEntry[] {
  return library.entries.filter(entry => entry.parentId === parentId).sort((a, b) =>
    a.position.row - b.position.row || a.position.column - b.position.column || a.id.localeCompare(b.id));
}

export function descendantCounts(library: Library, folderId: string): { folders: number; projects: number } {
  const children = new Map<string, LibraryEntry[]>();
  for (const entry of library.entries) {
    if (entry.parentId === null) continue;
    children.set(entry.parentId, [...(children.get(entry.parentId) ?? []), entry]);
  }
  let folders = 0;
  let projects = 0;
  const pending = [...(children.get(folderId) ?? [])];
  while (pending.length) {
    const entry = pending.pop()!;
    if (entry.kind === 'folder') { folders++; pending.push(...(children.get(entry.id) ?? [])); }
    else projects++;
  }
  return { folders, projects };
}
