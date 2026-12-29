import { describe, expect, it, vi } from 'vitest';
import { createFileStatusStore, type StatusApi } from './file-status-store';
import type { FileDiff } from '../../shared/diff';

type Api = StatusApi;
type Snapshot = Awaited<ReturnType<Api['loadStatus']>>;
const entry = (id: string, path: string, group: 'staged' | 'unstaged', actionable = true): Snapshot['entries'][number] =>
  ({ id, path, group, status: 'M', oldPath: null, actionable });
const diff = (text: string): FileDiff => ({ kind: 'text', text });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function setup() {
  const api = {
    loadStatus: vi.fn<Api['loadStatus']>(),
    loadDiff: vi.fn<Api['loadDiff']>().mockResolvedValue(diff('patch')),
    setStaged: vi.fn<Api['setStaged']>(),
    setGroupStaged: vi.fn<Api['setGroupStaged']>(),
  };
  return { api, store: createFileStatusStore(api) };
}

describe('file status panel store', () => {
  it.each([2, 3])('selects the clamped old index and loads its diff when entry %i disappears during polling', async selectedIndex => {
    const { api, store } = setup();
    const before = ['a', 'b', 'c', 'd'].map(id => entry(id, `${id}.txt`, 'unstaged'));
    const remaining = before.filter((_, index) => index !== selectedIndex);
    const expected = remaining[Math.min(selectedIndex, remaining.length - 1)];
    api.loadStatus.mockResolvedValueOnce({ snapshotId: 'before', entries: before })
      .mockResolvedValueOnce({ snapshotId: 'after', entries: remaining });
    api.loadDiff.mockImplementation(async (_, id) => diff(`patch-${id}`));
    await store.open();
    await store.select(before[selectedIndex]);
    await store.poll();
    expect(store.getSnapshot().selected).toBe(expected);
    expect(api.loadDiff).toHaveBeenLastCalledWith('after', expected.id);
    expect(store.getSnapshot().diff).toEqual({ kind: 'ready', data: diff(`patch-${expected.id}`) });
  });

  it('clamps using the displayed group order when the backend snapshot interleaves groups', async () => {
    const { api, store } = setup();
    const a = entry('a', 'a.txt', 'unstaged');
    const b = entry('b', 'b.txt', 'staged');
    const c = entry('c', 'c.txt', 'unstaged');
    const d = entry('d', 'd.txt', 'staged');
    api.loadStatus.mockResolvedValueOnce({ snapshotId: 'before', entries: [a, b, c, d] })
      .mockResolvedValueOnce({ snapshotId: 'after', entries: [a, b, d] });
    await store.open();
    await store.select(c);
    await store.poll();
    expect(store.getSnapshot().selected).toBe(a);
    expect(api.loadDiff).toHaveBeenLastCalledWith('after', 'a');
  });

  it.each([
    ['cross-group', entry('moved', 'selected.txt', 'staged')],
    ['rename', { ...entry('renamed', 'next.txt', 'unstaged'), oldPath: 'selected.txt' }],
    ['rename split', entry('source', 'original.txt', 'unstaged')],
  ] as const)('prefers the %s logical match over the clamped index', async (_, related) => {
    const { api, store } = setup();
    const first = entry('first', 'first.txt', 'unstaged');
    const selected = { ...entry('selected', 'selected.txt', 'unstaged'), oldPath: 'original.txt' };
    api.loadStatus.mockResolvedValueOnce({ snapshotId: 'before', entries: [first, selected] })
      .mockResolvedValueOnce({ snapshotId: 'after', entries: [related, first] });
    await store.open();
    await store.select(selected);
    await store.poll();
    expect(store.getSnapshot().selected).toBe(related);
    expect(api.loadDiff).toHaveBeenLastCalledWith('after', related.id);
  });

  it('polls without clearing the displayed diff or racing a write', async () => {
    const { api, store } = setup();
    const file = entry('a', 'sample.txt', 'unstaged');
    const next = { snapshotId: '2', entries: [file] };
    const refresh = deferred<Snapshot>();
    const changed = deferred<FileDiff>();
    const write = deferred<Snapshot>();
    api.loadStatus.mockResolvedValueOnce({ snapshotId: '1', entries: [file] }).mockReturnValueOnce(refresh.promise);
    api.loadDiff.mockResolvedValueOnce(diff('original')).mockReturnValueOnce(changed.promise);
    api.setStaged.mockReturnValueOnce(write.promise);
    await store.open();
    const poll = store.poll();
    await store.poll();
    expect(store.getSnapshot().loading).toBe(false);
    expect(store.getSnapshot().diff).toEqual({ kind: 'ready', data: diff('original') });
    refresh.resolve(next);
    await poll;
    await store.poll();
    expect(store.getSnapshot().diff).toEqual({ kind: 'ready', data: diff('original') });
    changed.resolve(diff('external edit'));
    await changed.promise;
    expect(store.getSnapshot().diff).toEqual({ kind: 'ready', data: diff('external edit') });
    const staging = store.changeStage(file);
    await store.poll();
    expect(api.loadStatus).toHaveBeenCalledTimes(2);
    write.resolve({ snapshotId: '3', entries: [] });
    await staging;
  });
  it('keeps actions visually available and uses the newest snapshot for a click during polling', async () => {
    const { api, store } = setup();
    const file = entry('before', 'sample.txt', 'unstaged');
    const refreshed = entry('after', 'sample.txt', 'unstaged');
    const status = deferred<Snapshot>();
    api.loadStatus.mockResolvedValueOnce({ snapshotId: '1', entries: [file] }).mockReturnValueOnce(status.promise);
    api.setStaged.mockResolvedValueOnce({ snapshotId: '3', entries: [] });
    await store.open();
    const poll = store.poll();
    expect(store.getSnapshot().loading).toBe(false);
    const action = store.changeStage(file);
    expect(api.setStaged).not.toHaveBeenCalled();
    status.resolve({ snapshotId: '2', entries: [refreshed] });
    await Promise.all([poll, action]);
    expect(api.setStaged).toHaveBeenCalledExactlyOnceWith('2', 'after', true);
  });
  it('ignores a previous opening and an earlier manual refresh', async () => {
    const { api, store } = setup();
    const previous = deferred<Snapshot>();
    const superseded = deferred<Snapshot>();
    const current = { snapshotId: 'current', entries: [entry('a', 'a.txt', 'staged')] };
    api.loadStatus.mockReturnValueOnce(previous.promise).mockReturnValueOnce(superseded.promise).mockResolvedValueOnce(current);
    const first = store.open();
    store.close();
    const second = store.open();
    await store.refresh();
    previous.resolve({ snapshotId: 'old', entries: [] });
    superseded.resolve({ snapshotId: 'superseded', entries: [] });
    await Promise.all([first, second]);

    expect(store.getSnapshot().snapshot).toBe(current);
    expect(api.loadDiff).toHaveBeenCalledExactlyOnceWith('current', 'a');
  });

  it('ignores a late diff for an earlier selection', async () => {
    const { api, store } = setup();
    const staged = entry('s', 'both.txt', 'staged');
    const unstaged = entry('u', 'both.txt', 'unstaged');
    const late = deferred<FileDiff>();
    api.loadStatus.mockResolvedValueOnce({ snapshotId: 'status', entries: [staged, unstaged] });
    api.loadDiff.mockReturnValueOnce(late.promise).mockResolvedValueOnce(diff('unstaged patch'));
    await store.open();
    await store.select(unstaged);
    late.resolve(diff('late staged patch'));
    await late.promise;

    expect(store.getSnapshot().selected).toBe(unstaged);
    expect(store.getSnapshot().diff).toEqual({ kind: 'ready', data: diff('unstaged patch') });
  });

  it('releases the snapshot and diff on close and restores the selected path on reopen', async () => {
    const { api, store } = setup();
    const selected = entry('selected', 'keep.txt', 'unstaged');
    const restored = entry('restored', 'keep.txt', 'unstaged');
    api.loadStatus.mockResolvedValueOnce({ snapshotId: 'old', entries: [entry('first', 'first.txt', 'staged'), selected] })
      .mockResolvedValueOnce({ snapshotId: 'new', entries: [entry('other', 'other.txt', 'staged'), restored] });
    await store.open();
    await store.select(selected);
    store.close();
    expect(store.getSnapshot()).toMatchObject({ snapshot: null, selected, diff: { kind: 'idle' }, loading: false });
    await store.open();
    expect(store.getSnapshot().selected).toBe(restored);
    expect(api.loadDiff).toHaveBeenLastCalledWith('new', 'restored');
  });

  it('does not restore closed state when a pending status or diff completes', async () => {
    const { api, store } = setup();
    const file = entry('a', 'a.txt', 'unstaged');
    const status = deferred<Snapshot>();
    const patch = deferred<FileDiff>();
    api.loadStatus.mockReturnValueOnce(status.promise).mockResolvedValueOnce({ snapshotId: 'current', entries: [file] });
    const opening = store.open();
    store.close();
    status.resolve({ snapshotId: 'late', entries: [file] });
    await opening;
    expect(store.getSnapshot()).toMatchObject({ snapshot: null, diff: { kind: 'idle' }, loading: false });
    expect(api.loadDiff).not.toHaveBeenCalled();
    api.loadDiff.mockReturnValueOnce(patch.promise);
    await store.open();
    store.close();
    patch.resolve(diff('late patch'));
    await patch.promise;
    expect(store.getSnapshot()).toMatchObject({ snapshot: null, diff: { kind: 'idle' }, loading: false });
  });

  it('matches path and group across refreshed IDs, then follows the selected file when staged', async () => {
    const { api, store } = setup();
    const staged = entry('s1', 'both.txt', 'staged');
    const unstaged = entry('u1', 'both.txt', 'unstaged');
    const newUnstaged = entry('u2', 'both.txt', 'unstaged');
    const other = entry('o3', 'other.txt', 'staged');
    const moved = entry('s3', 'both.txt', 'staged');
    api.loadStatus.mockResolvedValueOnce({ snapshotId: 'first', entries: [staged, unstaged] })
      .mockResolvedValueOnce({ snapshotId: 'second', entries: [entry('s2', 'both.txt', 'staged'), newUnstaged] });
    api.setStaged.mockResolvedValueOnce({ snapshotId: 'after-stage', entries: [other, moved] });
    await store.open();
    await store.select(unstaged);
    await store.refresh();
    expect(store.getSnapshot().selected).toBe(newUnstaged);
    await store.changeStage(newUnstaged);

    expect(api.setStaged).toHaveBeenCalledExactlyOnceWith('second', 'u2', true);
    expect(api.loadDiff).toHaveBeenLastCalledWith('after-stage', 's3');
    expect(store.getSnapshot().selected).toBe(moved);
  });

  it('reloads after a failed stage action without hiding the error', async () => {
    const { api, store } = setup();
    const staged = entry('s1', 'keep.txt', 'staged');
    const conflict = entry('c1', 'conflict.txt', 'unstaged', false);
    const fresh = entry('s2', 'keep.txt', 'staged');
    api.loadStatus.mockResolvedValueOnce({ snapshotId: 'old', entries: [staged, conflict] }).mockResolvedValueOnce({ snapshotId: 'new', entries: [fresh] });
    api.setStaged.mockRejectedValueOnce('文件状态已变更');
    await store.open();
    await store.changeStage(conflict);
    expect(api.setStaged).not.toHaveBeenCalled();
    await store.changeStage(staged);

    expect(api.setStaged).toHaveBeenCalledExactlyOnceWith('old', 's1', false);
    expect(api.loadStatus).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().selected).toBe(fresh);
    expect(store.getSnapshot().actionError).toBe('取消暂存失败：文件状态已变更');
  });

  it('changes every actionable entry in one group against one snapshot', async () => {
    const { api, store } = setup();
    const first = entry('1', 'first.txt', 'unstaged');
    const second = entry('2', 'second.txt', 'unstaged');
    const conflict = entry('3', 'conflict.txt', 'unstaged', false);
    const next = { snapshotId: 'after-bulk', entries: [entry('4', 'first.txt', 'staged'), entry('5', 'second.txt', 'staged'), conflict] };
    api.loadStatus.mockResolvedValueOnce({ snapshotId: 'before-bulk', entries: [first, second, conflict] });
    api.setGroupStaged.mockResolvedValueOnce(next);
    await store.open();

    await store.changeGroupStage('unstaged', true);

    expect(api.setGroupStaged).toHaveBeenCalledExactlyOnceWith('before-bulk', 'unstaged', true);
    expect(store.getSnapshot().snapshot).toBe(next);
  });

  it('serializes a reopen behind a pending operation and refreshes the reopened panel', async () => {
    const { api, store } = setup();
    const unstaged = entry('u', 'a.txt', 'unstaged');
    const staged = entry('s', 'a.txt', 'staged');
    const action = deferred<Snapshot>();
    api.loadStatus.mockResolvedValueOnce({ snapshotId: 'old', entries: [unstaged] }).mockResolvedValueOnce({ snapshotId: 'reopened', entries: [staged] });
    api.setStaged.mockReturnValueOnce(action.promise);
    await store.open();
    const pending = store.changeStage(unstaged);
    store.close();
    expect(store.getSnapshot()).toMatchObject({ snapshot: null, diff: { kind: 'idle' }, operation: 'u', loading: false });
    await store.open();
    expect(api.loadStatus).toHaveBeenCalledTimes(1);
    action.resolve({ snapshotId: 'action', entries: [] });
    await pending;

    expect(api.loadStatus).toHaveBeenCalledTimes(2);
    expect(api.loadDiff).toHaveBeenLastCalledWith('reopened', 's');
    expect(store.getSnapshot().selected).toBe(staged);
  });

  it('keeps navigation selection pending during a write and restores the newest selected path afterward', async () => {
    const { api, store } = setup();
    const first = entry('a', 'a.txt', 'unstaged');
    const second = entry('b', 'b.txt', 'unstaged');
    const refreshed = entry('new-b', 'b.txt', 'unstaged');
    const write = deferred<Snapshot>();
    api.loadStatus.mockResolvedValueOnce({ snapshotId: 'before', entries: [first, second] });
    api.setStaged.mockReturnValueOnce(write.promise);
    await store.open();
    const staging = store.changeStage(first);
    await store.select(second);
    expect(store.getSnapshot()).toMatchObject({ selected: second, diff: { kind: 'pending' }, operation: 'a' });
    expect(api.loadDiff).toHaveBeenCalledTimes(1);
    await store.changeStage(second);
    await store.changeGroupStage('unstaged', true);
    expect(api.setStaged).toHaveBeenCalledTimes(1);
    expect(api.setGroupStaged).not.toHaveBeenCalled();
    write.resolve({ snapshotId: 'after', entries: [entry('new-a', 'a.txt', 'staged'), refreshed] });
    await staging;
    expect(store.getSnapshot().selected).toBe(refreshed);
    expect(api.loadDiff).toHaveBeenLastCalledWith('after', 'new-b');
  });

  it('updates the logical selection immediately while a status refresh is pending', async () => {
    const { api, store } = setup();
    const first = entry('a', 'a.txt', 'unstaged');
    const second = entry('b', 'b.txt', 'unstaged');
    const status = deferred<Snapshot>();
    api.loadStatus.mockResolvedValueOnce({ snapshotId: 'before', entries: [first, second] }).mockReturnValueOnce(status.promise);
    await store.open();
    const refresh = store.refresh();
    await store.select(second);
    expect(store.getSnapshot()).toMatchObject({ selected: second, diff: { kind: 'pending' } });
    status.resolve({ snapshotId: 'after', entries: [entry('a2', 'a.txt', 'unstaged'), entry('b2', 'b.txt', 'unstaged')] });
    await refresh;
    expect(store.getSnapshot().selected?.id).toBe('b2');
    expect(api.loadDiff).toHaveBeenLastCalledWith('after', 'b2');
  });

  it('permits read navigation and rejects writes while a repository operation owns the snapshot', async () => {
    const { api, store } = setup();
    const first = entry('a', 'a.txt', 'unstaged');
    const second = entry('b', 'b.txt', 'unstaged');
    api.loadStatus.mockResolvedValue({ snapshotId: 'status', entries: [first, second] });
    await store.open();
    store.setRepositoryBusy(true);
    await store.select(second);
    await store.changeStage(second);
    expect(store.getSnapshot()).toMatchObject({ selected: second, diff: { kind: 'pending' } });
    expect(api.setStaged).not.toHaveBeenCalled();
    expect(api.loadDiff).toHaveBeenCalledTimes(1);
    store.setRepositoryBusy(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(api.loadDiff).toHaveBeenLastCalledWith('status', 'b');
  });
});
