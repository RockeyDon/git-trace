import { createContext, useContext } from 'react';

export type WorktreeCloseRequest = (path: string, remove: (closeToken?: string) => Promise<void>) => Promise<boolean>;
export const WorktreeCloseContext = createContext<WorktreeCloseRequest>(async (_path, remove) => { await remove(); return true; });
export const useWorktreeClose = () => useContext(WorktreeCloseContext);
