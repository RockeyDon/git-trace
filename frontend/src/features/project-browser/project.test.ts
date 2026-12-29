import { describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { addProject, inspectProject, pickProjectDirectory, projectNameError, validateProjectInspection } from './project';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

describe('project form contracts', () => {
  it('requires a complete readonly inspection result', () => {
    const result = { path: '/repos/app', name: 'app', isRepository: true, existingId: null };
    expect(validateProjectInspection(result)).toEqual(result);
    expect(validateProjectInspection({ ...result, existingId: 'entry' }).existingId).toBe('entry');
    for (const invalid of [null, {}, { ...result, isRepository: 'true' }, { ...result, existingId: '' }, { ...result, path: '' }]) {
      expect(() => validateProjectInspection(invalid)).toThrow('无效数据');
    }
  });

  it('validates project and folder names before submit', () => {
    for (const name of ['', ' ', '.', '..', 'a/b', 'a\\b', 'CON', 'nul.txt', 'a ', 'a.', 'a:b', '\u007f', 'a'.repeat(256)]) {
      expect(projectNameError(name), name).not.toBeNull();
    }
    for (const name of ['项目', 'my-app', 'COM10', 'feature · login', '.config']) expect(projectNameError(name), name).toBeNull();
  });

  it('passes current directory and source context to the native picker', async () => {
    vi.mocked(invoke).mockResolvedValueOnce('/repos/chosen');
    expect(await pickProjectDirectory('/repos/app', 'project')).toBe('/repos/chosen');
    expect(invoke).toHaveBeenLastCalledWith('library_pick_directory', { initialPath: '/repos/app', sourceId: 'project' });
    vi.mocked(invoke).mockResolvedValueOnce(null);
    expect(await pickProjectDirectory(null, null)).toBeNull();
    vi.mocked(invoke).mockResolvedValueOnce({ path: '/repos/app' });
    await expect(pickProjectDirectory(null, null)).rejects.toThrow('无效数据');
  });

  it('inspects explicitly and requires a library from the final add operation', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ path: '/repos/app', name: 'app', isRepository: false, existingId: null });
    expect((await inspectProject('/repos/app')).isRepository).toBe(false);
    expect(invoke).toHaveBeenLastCalledWith('library_inspect_project', { path: '/repos/app' });
    vi.mocked(invoke).mockResolvedValueOnce({ version: 3, entries: [] });
    expect(await addProject('folder', '项目', '/repos/app')).toEqual({ version: 3, entries: [] });
    expect(invoke).toHaveBeenLastCalledWith('library_add_project', { parentId: 'folder', name: '项目', path: '/repos/app' });
    vi.mocked(invoke).mockResolvedValueOnce(null);
    await expect(addProject(null, '项目', '/repos/app')).rejects.toThrow();
  });
});
