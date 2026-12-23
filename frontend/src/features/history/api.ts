import { invoke } from '@tauri-apps/api/core';
import type { FileDiff } from '../../shared/diff';
import type { CommitDetail, History, HistoryApi, HistoryLocation } from './history';

export const historyApi: HistoryApi = {
  loadHistory: (cursor, filter) => invoke<History>('load_history', { cursor, filter }),
  locateHistory: (oid, cursor) => invoke<HistoryLocation | null>('locate_history', { oid, cursor }),
  loadCommit: (oid) => invoke<CommitDetail>('load_commit', { oid }),
  loadFileDiff: (oid, fileIndex) => invoke<FileDiff>('load_file_diff', { oid, fileIndex }),
};
