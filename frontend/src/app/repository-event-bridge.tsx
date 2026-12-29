import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { repositoryChanged } from '../shared/repository-events';

export function RepositoryEventBridge({ onError }: { onError: (message: string) => void }) {
  useEffect(() => {
    let alive = true;
    let dispose: (() => void) | undefined;
    void listen<{ runtimeId: string }>('repository-shared-changed', ({ payload }) => {
      if (alive) repositoryChanged('operation', payload.runtimeId);
    }).then(unlisten => { if (alive) dispose = unlisten; else unlisten(); }).catch(error => { if (alive) onError(String(error)); });
    return () => { alive = false; dispose?.(); };
  }, [onError]);
  return null;
}
