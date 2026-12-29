import type { Section, SidebarState } from './store';

export type ReferenceMatch = { name: string; label: string; oid: string };

export function referenceMatches(state: SidebarState, kind: Section, query: string): ReferenceMatch[] {
  const needle = query.trim().toLocaleLowerCase();
  const matches: ReferenceMatch[] = kind === 'local'
    ? (state.sections.local.data?.branches ?? []).map(ref => ({ ...ref, label: ref.name, name: `refs/heads/${ref.name}` }))
    : kind === 'remote' ? (state.sections.remote.data ?? []).map(ref => ({ ...ref, label: ref.name, name: `refs/remotes/${ref.name}` }))
      : kind === 'tags' ? (state.sections.tags.data ?? []).map(ref => ({ ...ref, label: ref.name, name: `refs/tags/${ref.name}` }))
        : (state.sections.stashes.data ?? []).map(ref => ({ name: ref.id, oid: ref.oid, label: [ref.id, ref.branch, ref.name].filter(Boolean).join(' ') }));
  return matches.filter(ref => ref.label.toLocaleLowerCase().includes(needle));
}

export function nextReferenceMatch(matches: ReferenceMatch[], current: string | null, backward: boolean) {
  if (!matches.length) return null;
  const index = matches.findIndex(ref => ref.name === current);
  return matches[index < 0 ? backward ? matches.length - 1 : 0 : (index + (backward ? matches.length - 1 : 1)) % matches.length];
}
