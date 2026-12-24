import { invoke } from '@tauri-apps/api/core';
import { validateLibrary, type Library } from './library';

export type ProjectInspection = { path: string; name: string; isRepository: boolean; existingId: string | null };

export function projectNameError(name: string): string | null {
  if (!name.trim()) return '请输入名称。';
  if (name === '.' || name === '..' || /[<>:"/\\|?*\p{Cc}]/u.test(name) || /[ .]$/.test(name)) return '名称包含不支持的字符或以空格、句点结尾。';
  if (name.length > 255) return '名称最多为 255 个字符。';
  const stem = name.split('.')[0].trimEnd().toUpperCase();
  if (/^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$/.test(stem)) return '此名称被系统保留，请换一个名称。';
  return null;
}

export function validateProjectInspection(value: unknown): ProjectInspection {
  if (!value || typeof value !== 'object') throw new Error('项目目录检查返回了无效数据。');
  const result = value as Record<string, unknown>;
  if (typeof result.path !== 'string' || !result.path || typeof result.name !== 'string' || !result.name
    || typeof result.isRepository !== 'boolean' || (result.existingId !== null && (typeof result.existingId !== 'string' || !result.existingId))) {
    throw new Error('项目目录检查返回了无效数据。');
  }
  return { path: result.path, name: result.name, isRepository: result.isRepository, existingId: result.existingId };
}

export async function inspectProject(path: string): Promise<ProjectInspection> {
  return validateProjectInspection(await invoke('library_inspect_project', { path }));
}

export async function pickProjectDirectory(initialPath: string | null, sourceId: string | null): Promise<string | null> {
  const result: unknown = await invoke('library_pick_directory', { initialPath, sourceId });
  if (result !== null && (typeof result !== 'string' || !result)) throw new Error('目录选择返回了无效数据。');
  return result as string | null;
}

export async function addProject(parentId: string | null, name: string, path: string): Promise<Library> {
  return validateLibrary(await invoke('library_add_project', { parentId, name, path }));
}
