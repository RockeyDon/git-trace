import { invoke } from '@tauri-apps/api/core';
import type { RefEntry } from './tree';

export type RepositoryInfo = { name: string; path: string };
export type LocalBranches = { currentBranch: string | null; detached: boolean; branches: RefEntry[] };
export type StashEntry = { id: string; oid: string; branch: string | null; name: string };
export type SectionData = { local: LocalBranches; remote: RefEntry[]; tags: RefEntry[]; stashes: StashEntry[] };
export type Section = keyof SectionData;
export type Resource<T> = { data: T | null; loading: boolean; error: string | null };
type SectionState<K extends Section> = Resource<SectionData[K]> & { expanded: boolean };
export type SidebarState = { info: Resource<RepositoryInfo>; sections: { [K in Section]: SectionState<K> } };
export type SidebarApi = { info(): Promise<RepositoryInfo> } & { [K in Section]: () => Promise<SectionData[K]> };
export const createSidebarApi = (runtimeId?: string): SidebarApi => ({
  info: () => invoke('load_repository_info', { runtimeId }),
  local: () => invoke('load_local_branches', { runtimeId }),
  remote: () => invoke('load_remote_branches', { runtimeId }),
  tags: () => invoke('load_tags', { runtimeId }),
  stashes: () => invoke('load_stashes', { runtimeId }),
});
const empty = () => ({ data: null, loading: false, error: null });
const section = () => ({ ...empty(), expanded: false });
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function validate(kind: Section | 'info', data: unknown) {
  const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
  const refs = (value: unknown): boolean => Array.isArray(value)
    && value.every(entry => object(entry) && typeof entry.name === 'string' && typeof entry.oid === 'string');
  let valid = false;
  if (kind === 'info') valid = object(data) && typeof data.name === 'string' && typeof data.path === 'string';
  else if (kind === 'local') valid = object(data) && (data.currentBranch === null || typeof data.currentBranch === 'string')
    && typeof data.detached === 'boolean' && refs(data.branches);
  else if (kind === 'stashes') valid = refs(data) && (data as StashEntry[]).every(entry => typeof entry.id === 'string'
    && (entry.branch === null || typeof entry.branch === 'string'));
  else valid = refs(data);
  if (!valid) throw new Error('仓库数据格式不符合约定');
}

export function createSidebarStore(api: SidebarApi = createSidebarApi(), timeoutMs = 5000) {
  let state: SidebarState = { info: empty(), sections: { local: section(), remote: section(), tags: section(), stashes: section() } };
  const listeners = new Set<() => void>();
  const generations = { info: 0, local: 0, remote: 0, tags: 0, stashes: 0 };
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let open = false;
  function emit() { for (const listener of listeners) listener(); }
  function update<K extends Section>(kind: K, patch: Partial<SectionState<K>>) {
    state = { ...state, sections: { ...state.sections, [kind]: { ...state.sections[kind], ...patch } } };
    emit();
  }
  async function load(kind: Section | 'info') {
    const generation = ++generations[kind];
    const patch = (value: { loading: boolean; error: string | null; data?: unknown }) => {
      if (generation !== generations[kind]) return;
      if (kind === 'info') {
        state = { ...state, info: { ...state.info, ...value } as Resource<RepositoryInfo> };
        emit();
      } else update(kind, value as Partial<SectionState<typeof kind>>);
    };
    patch({ loading: true, error: null });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const data = await Promise.race([
        api[kind](),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('加载超时，请重试')), timeoutMs);
          timers.add(timer);
        }),
      ]);
      validate(kind, data);
      patch({ data, loading: false, error: null });
    } catch (error) {
      patch({ loading: false, error: message(error) });
    } finally {
      clearTimeout(timer);
      if (timer !== undefined) timers.delete(timer);
    }
  }
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    setOpen(next: boolean) {
      if (next === open) return;
      open = next;
      if (next) {
        if (!state.info.data) void load('info');
        for (const kind of Object.keys(state.sections) as Section[]) if (state.sections[kind].expanded) void load(kind);
      } else {
        for (const kind of Object.keys(state.sections) as Section[]) {
          ++generations[kind];
          update(kind, empty());
        }
      }
    },
    toggle(kind: Section) {
      const expanded = !state.sections[kind].expanded;
      ++generations[kind];
      update(kind, { ...empty(), expanded });
      if (expanded) void load(kind);
    },
    retry: load,
    refreshExpanded() {
      if (!open) return;
      for (const kind of Object.keys(state.sections) as Section[]) if (state.sections[kind].expanded) void load(kind);
    },
    dispose() {
      open = false;
      for (const kind of Object.keys(generations) as (keyof typeof generations)[]) ++generations[kind];
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}
