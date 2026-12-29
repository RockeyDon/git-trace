import { invoke } from '@tauri-apps/api/core';
import type { FileDiff } from '../../shared/diff';
import type { CommitDetail, History, HistoryApi, HistoryLocation } from './history';

export const createHistoryApi = (runtimeId?: string): HistoryApi => ({
  loadHistory: (cursor, filter) => invoke<History>('load_history', { runtimeId, cursor, filter }),
  locateHistory: (oid, cursor) => invoke<HistoryLocation | null>('locate_history', { runtimeId, oid, cursor }),
  loadCommit: (oid) => invoke<CommitDetail>('load_commit', { runtimeId, oid }),
  loadFileDiff: (oid, fileIndex) => invoke<FileDiff>('load_file_diff', { runtimeId, oid, fileIndex }),
});
