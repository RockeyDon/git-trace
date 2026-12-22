import { invoke } from '@tauri-apps/api/core';
import type { FileDiff } from '../../shared/diff';
import type { CommitDetail, History, HistoryApi } from './history';

export const historyApi: HistoryApi = {
  loadHistory: (cursor) => invoke<History>('load_history', { cursor }),
  loadCommit: (oid) => invoke<CommitDetail>('load_commit', { oid }),
  loadFileDiff: (oid, fileIndex) => invoke<FileDiff>('load_file_diff', { oid, fileIndex }),
};
