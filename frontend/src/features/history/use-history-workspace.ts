import { useEffect, useState, useSyncExternalStore } from 'react';
import { historyApi } from './api';
import { createHistoryStore, type HistoryStore } from './history';

export function useHistoryWorkspace() {
  const [store] = useState(() => createHistoryStore(historyApi));
  useEffect(() => { void store.loadHistory(); return () => store.dispose(); }, [store]);
  return store;
}

export function useHistorySnapshot(store: HistoryStore) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
