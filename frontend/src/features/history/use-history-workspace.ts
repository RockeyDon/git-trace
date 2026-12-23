import { useEffect, useState, useSyncExternalStore } from 'react';
import { historyApi } from './api';
import { createHistoryStore, type HistoryStore } from './history';

export function useHistoryWorkspace() {
  const [store] = useState(() => createHistoryStore(historyApi));
  useEffect(() => {
    const refresh = () => void store.loadHistory(undefined, true);
    window.addEventListener('gittrace:repository-changed', refresh);
    void store.loadHistory();
    return () => {
      window.removeEventListener('gittrace:repository-changed', refresh);
      store.dispose();
    };
  }, [store]);
  return store;
}

export function useHistorySnapshot(store: HistoryStore) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
