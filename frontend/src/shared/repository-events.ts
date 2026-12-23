export function repositoryChanged(reason: 'operation' | 'focus' = 'operation') {
  window.dispatchEvent(new CustomEvent('gittrace:repository-changed', { detail: { reason } }));
}

export function requestHistoryLocate(oid: string) {
  window.dispatchEvent(new CustomEvent('gittrace:locate-history', { detail: { oid } }));
}
