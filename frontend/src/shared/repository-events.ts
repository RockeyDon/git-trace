import { useMemo } from 'react';
import { useProjectScope } from './project-scope';

export function isProjectEvent(event: Event, runtimeId?: string) {
  return (event as CustomEvent<{ runtimeId?: string }>).detail?.runtimeId === runtimeId;
}

export function repositoryChanged(reason: 'operation' | 'focus' = 'operation', runtimeId?: string) {
  window.dispatchEvent(new CustomEvent('gittrace:repository-changed', { detail: { runtimeId, reason } }));
}

export function requestHistoryLocate(oid: string, runtimeId?: string) {
  window.dispatchEvent(new CustomEvent('gittrace:locate-history', { detail: { runtimeId, oid } }));
}

export function useRepositoryEvents() {
  const runtimeId = useProjectScope()?.runtimeId;
  return useMemo(() => ({
    repositoryChanged: (reason: 'operation' | 'focus' = 'operation') => repositoryChanged(reason, runtimeId),
    requestHistoryLocate: (oid: string) => requestHistoryLocate(oid, runtimeId),
  }), [runtimeId]);
}
