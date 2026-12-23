import type { Context, Target } from './types';

export const operationDefaults = {
  pullStrategy: 'ff-only', resetMode: 'mixed', includeUntracked: true, dropAfter: true, reinstateIndex: false,
} as const;

export const shortRef = (name: string) => name.replace(/^refs\/(?:heads|remotes|tags)\//, '');
export const headLabel = (context: Context) => context.currentBranch ? shortRef(context.currentBranch) : '分离 HEAD';

export function splitRemote(ref: string | null | undefined, context: Context) {
  if (!ref) return null;
  const name = shortRef(ref);
  const remote = context.remotes.map(item => item.name).sort((a, b) => b.length - a.length).find(item => name.startsWith(`${item}/`));
  return remote ? { remote, branch: name.slice(remote.length + 1) } : null;
}

export function networkDefaults(context: Context, target?: Target) {
  const branch = target?.kind === 'localBranch' ? target.name : context.currentBranch ?? '';
  const upstream = context.branches.find(item => item.name === branch)?.upstream;
  const source = splitRemote(target?.kind === 'remoteBranch' ? target.name : upstream, context);
  const remote = source?.remote ?? context.remotes.find(item => item.name === 'origin')?.name ?? context.remotes[0]?.name ?? '';
  return { branch, remote, remoteBranch: source?.branch ?? shortRef(branch), hasUpstream: Boolean(upstream) };
}

export function checkoutDefaults(context: Context, target?: Target) {
  const remoteBranch = target?.kind === 'remoteBranch' ? splitRemote(target.name, context)?.branch ?? '' : '';
  const matchingLocal = remoteBranch && context.branches.find(item => item.name === `refs/heads/${remoteBranch}`)?.name;
  const defaultLocal = context.currentBranch ?? context.branches.find(item => item.name.startsWith('refs/heads/'))?.name ?? '';
  return {
    strategy: target?.kind === 'remoteBranch' ? 'new' : target?.kind === 'commit' || target?.kind === 'tag' ? 'detach' : 'existing',
    branch: target?.kind === 'localBranch' ? target.name : matchingLocal || defaultLocal,
    newBranch: remoteBranch,
    setUpstream: target?.kind === 'remoteBranch',
  };
}
