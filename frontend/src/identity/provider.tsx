import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useProjectActive, useProjectInvoke } from '../shared/project-scope';
import { createIdentityStore } from './store';
import { startFocusedPolling } from '../features/file-status/focus-poll';

const IdentityContext = createContext<ReturnType<typeof createIdentityStore> | null>(null);

export function IdentityProvider({ children }: { children: ReactNode }) {
  const invoke = useProjectInvoke();
  const active = useProjectActive();
  const [store] = useState(() => createIdentityStore({
    load: () => invoke('identity_load'),
    create: (name, email) => invoke('identity_create', { name, email }),
    remove: (id, expectedRevision) => invoke('identity_delete', { id, expectedRevision }),
    confirm: expectedRevision => invoke('identity_confirm', { expectedRevision }),
    select: (id, expectedRevision) => invoke('identity_select', { id, expectedRevision }),
    listen: changed => listen('identity-changed', changed),
  }));
  useEffect(() => store.start(), [store]);
  useEffect(() => {
    if (!active) return;
    const refresh = () => { void store.refresh(); };
    refresh();
    const stopPolling = startFocusedPolling(window, refresh);
    window.addEventListener('focus', refresh);
    return () => { stopPolling(); window.removeEventListener('focus', refresh); };
  }, [store, active]);
  return <IdentityContext.Provider value={store}>{children}</IdentityContext.Provider>;
}

export function useIdentity() {
  const store = useContext(IdentityContext);
  if (!store) throw new Error('身份状态未初始化');
  return { ...useSyncExternalStore(store.subscribe, store.getSnapshot), load: store.load, create: store.create,
    remove: store.remove, confirm: store.confirm, select: store.select };
}
