import { createContext, useContext, useMemo, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { invoke, type InvokeArgs } from '@tauri-apps/api/core';

export type ProjectScope = {
  runtimeId: string;
  active: boolean;
  rootRef: RefObject<HTMLDivElement | null>;
  portalHost: HTMLElement | null;
  reportDraft: (present: boolean) => void;
  reportOperation: (state: 'idle' | 'running' | 'failed') => void;
};

const Context = createContext<ProjectScope | null>(null);
export const ProjectScopeProvider = Context.Provider;
export const useProjectScope = () => useContext(Context);
export const useProjectActive = () => useProjectScope()?.active ?? true;

export function useProjectInvoke() {
  const runtimeId = useProjectScope()?.runtimeId;
  return useMemo(() => <T,>(command: string, args?: InvokeArgs) => invoke<T>(command, { ...args as Record<string, unknown>, runtimeId }), [runtimeId]);
}

export function ProjectPortal({ children }: { children: ReactNode }) {
  const scope = useProjectScope();
  if (scope && !scope.portalHost) return null;
  return createPortal(children, scope?.portalHost ?? document.body);
}
