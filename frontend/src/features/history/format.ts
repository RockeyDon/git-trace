import type { RepositoryRef } from './history';

export const shortOid = (oid: string) => oid.slice(0, 8);
export const shortRef = (ref: RepositoryRef) => ref.name.replace(/^refs\/(?:heads|remotes|tags)\//, '');
