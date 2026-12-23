import type { CommitEntry, GraphLayout } from './history';

export type Track = { lane: number; color: number };
export type Link = { target: string; track: Track };
export type GraphRow = {
  node: Track; arrivals: Track[]; pass: { from: Track; middle: Track; to: Track }[]; outgoing: Link[];
};
type ActiveTrack = Track & { id: number; target: string; route: string | null; group: number; distance: number };
export type GraphCheckpoint = { active: ActiveTrack[]; nextId: number; nextColor: number; layout: GraphLayout };

export function createGraphBuilder(checkpoint?: GraphCheckpoint, initialLayout: GraphLayout = { head: null, routes: [] }) {
  const layout = checkpoint?.layout ?? initialLayout;
  const routes = new Map(layout.routes.map(route => [route.id, route]));
  let active = checkpoint?.active.map(track => ({ ...track })) ?? [];
  let nextId = checkpoint?.nextId ?? 0;
  let nextColor = checkpoint?.nextColor ?? 1;

  const compare = (a: ActiveTrack, b: ActiveTrack) => a.group - b.group || a.distance - b.distance || a.id - b.id;

  function ranked(tracks: ActiveTrack[]) {
    let lane = layout.head ? 1 : 0;
    return [...tracks].sort(compare)
      .map(track => ({ ...track, lane: track.group === -1 ? 0 : lane++ }));
  }

  function routeTrack(track: ActiveTrack, route: string | null): ActiveTrack {
    if (route === 'head') return { ...track, route, group: -1, distance: 0, color: 0 };
    const metadata = route ? routes.get(route) : undefined;
    if (!metadata) return { ...track, route };
    return { ...track, route, group: metadata.kind === 'merged' ? 0 : 1, distance: metadata.kind === 'merged' ? 0 : metadata.distance };
  }

  function newTrack(target: string, source?: ActiveTrack): ActiveTrack {
    const track = { id: nextId++, target, route: null, lane: 0, color: nextColor++, group: 0, distance: 0 };
    return source?.group === 1 ? { ...track, route: source.route, group: source.group, distance: source.distance } : track;
  }

  return {
    checkpoint(): GraphCheckpoint { return { active: active.map(track => ({ ...track })), nextId, nextColor, layout }; },
    append(commits: readonly Pick<CommitEntry, 'oid' | 'parents' | 'graphRoute'>[]) {
      return commits.map<GraphRow>(({ oid, parents, graphRoute }) => {
        const arrivals = active.filter(track => track.target === oid);
        const remaining = active.filter(track => track.target !== oid);
        const route = oid === layout.head ? 'head' : graphRoute;
        const inherited = arrivals.find(track => track.route === route) ?? arrivals[0] ?? newTrack(oid);
        const nodeTrack = route === undefined || route === null ? inherited : routeTrack(inherited, route);
        const middleTracks = ranked([...remaining, nodeTrack]);
        const node = middleTracks.find(track => track.id === nodeTrack.id)!;
        const outgoingTracks = [...new Set(parents)].map((parent, index) => index === 0
          ? { ...node, target: parent } : newTrack(parent, node));
        const middleRemaining = middleTracks.filter(track => track.id !== node.id);
        // Edges to the same parent share its pending track instead of detouring through a new outside lane.
        const byTarget = new Map<string, ActiveTrack>();
        for (const track of [...middleRemaining, ...outgoingTracks]) {
          const previous = byTarget.get(track.target);
          if (!previous || compare(track, previous) < 0) byTarget.set(track.target, track);
        }
        const bottomTracks = ranked([...byTarget.values()]);
        const byBottomTarget = new Map(bottomTracks.map(track => [track.target, track]));
        const byMiddleId = new Map(middleRemaining.map(track => [track.id, track]));
        const pass = remaining.map(from => ({ from, middle: byMiddleId.get(from.id)!, to: byBottomTarget.get(from.target)! }));
        const outgoing = outgoingTracks.map(track => ({ target: track.target, track: byBottomTarget.get(track.target)! }));
        active = bottomTracks;
        return { node, arrivals, pass, outgoing };
      });
    },
  };
}
