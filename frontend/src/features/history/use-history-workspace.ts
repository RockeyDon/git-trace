import { useEffect, useState, useSyncExternalStore } from 'react';
import { createHistoryApi } from './api';
import { createHistoryStore, type HistoryStore } from './history';
import { useProjectScope } from '../../shared/project-scope';
import { isProjectEvent } from '../../shared/repository-events';

export function useHistoryWorkspace() {
  const runtimeId = useProjectScope()?.runtimeId;
  const [store] = useState(() => createHistoryStore(createHistoryApi(runtimeId)));
  useEffect(() => {
    const refresh = (event: Event) => { if (isProjectEvent(event, runtimeId)) void store.loadHistory(undefined, true); };
    window.addEventListener('gittrace:repository-changed', refresh);
    void store.loadHistory();
    return () => {
      window.removeEventListener('gittrace:repository-changed', refresh);
      store.dispose();
    };
  }, [store, runtimeId]);
  return store;
}

export function useHistorySnapshot(store: HistoryStore) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
