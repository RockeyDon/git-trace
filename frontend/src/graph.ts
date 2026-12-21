import type { CommitEntry } from './history';

export type Track = { lane: number; color: number };
export type Link = { target: string; track: Track };
export type GraphRow = { node: Track; incoming: boolean; pass: Track[]; outgoing: Link[] };
export type GraphCheckpoint = { active: [string, Track][]; nextColor: number };

// The widest graph column can show 28 lanes; farther-right lanes still track topology but need no per-row pass line.
const visibleLaneLimit = 28;

export function createGraphBuilder(checkpoint?: GraphCheckpoint) {
  const active = new Map<string, Track>(checkpoint?.active);
  const lanes: (Track | undefined)[] = [];
  for (const track of active.values()) lanes[track.lane] = track;
  let nextColor = checkpoint?.nextColor ?? 0;

  function openLane(start: number): Track {
    let lane = start;
    while (lanes[lane]) ++lane;
    return { lane, color: nextColor++ };
  }

  return {
    checkpoint(): GraphCheckpoint { return { active: [...active], nextColor }; },
    append(commits: readonly Pick<CommitEntry, 'oid' | 'parents'>[]) {
      return commits.map<GraphRow>(({ oid, parents }) => {
        const track = active.get(oid);
        const node = track ?? openLane(0);
        active.delete(oid);
        lanes[node.lane] = undefined;
        const pass = lanes.slice(0, visibleLaneLimit).filter((track): track is Track => track !== undefined);
        const outgoing: Link[] = [];
        // Git gives children before parents. Keep pending parent lanes alive across page boundaries.
        [...new Set(parents)].forEach((parent, parentIndex) => {
          const targetTrack = active.get(parent) ?? (parentIndex === 0 ? node : openLane(node.lane + 1));
          active.set(parent, targetTrack);
          lanes[targetTrack.lane] = targetTrack;
          if (node.lane < visibleLaneLimit || targetTrack.lane < visibleLaneLimit) outgoing.push({ target: parent, track: targetTrack });
        });
        return { node, incoming: track !== undefined, pass, outgoing };
      });
    },
  };
}
