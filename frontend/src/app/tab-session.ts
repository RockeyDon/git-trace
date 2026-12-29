export type ProjectContext = { id?: string; name: string; path: string; runtimeId: string; error?: string };
export type ProjectRecord = { id?: string; name: string; path: string };
export type ProjectTab = ProjectRecord & { key: string; project?: ProjectContext; error?: string; branch?: string };
export type ClosedProject = ProjectRecord & { position: number };

export function validateProjectContext(value: unknown): ProjectContext {
  if (typeof value !== 'object' || value === null) throw new Error('项目上下文格式不符合约定');
  const context = value as Record<string, unknown>;
  if ((context.id !== undefined && (typeof context.id !== 'string' || !context.id)) || typeof context.name !== 'string' || !context.name
    || typeof context.path !== 'string' || !context.path || typeof context.runtimeId !== 'string' || !context.runtimeId) {
    throw new Error('项目上下文格式不符合约定');
  }
  if (context.error !== undefined && typeof context.error !== 'string') throw new Error('项目上下文格式不符合约定');
  return { id: context.id as string | undefined, name: context.name, path: context.path, runtimeId: context.runtimeId, error: context.error as string | undefined };
}

export function nextAfterClose(tabs: ProjectTab[], key: string): string {
  const index = tabs.findIndex(tab => tab.key === key);
  return tabs[index + 1]?.key ?? tabs[index - 1]?.key ?? 'library';
}

export function rememberClosed(closed: ClosedProject[], tab: ProjectTab, position: number): ClosedProject[] {
  return [...closed.filter(entry => entry.path !== tab.path), { id: tab.id, name: tab.name, path: tab.path, position }];
}

export function mergeRestoredTabs(restored: ProjectTab[], opened: ProjectTab[], savedActive: string, preferredActive: string | null) {
  const tabs = restored.map(tab => opened.find(entry => entry.key === tab.key || entry.path === tab.path) ?? tab);
  for (const tab of opened) {
    if (!tabs.some(entry => entry.key === tab.key || entry.path === tab.path)) tabs.push(tab);
  }
  const candidate = preferredActive ?? savedActive;
  return { tabs, active: candidate === 'library' || tabs.some(tab => tab.key === candidate) ? candidate : 'library' };
}

export function forgetDeletedProjects(closed: ClosedProject[], before: ProjectRecord[], after: ProjectRecord[]): ClosedProject[] {
  const ids = new Set(after.map(entry => entry.id));
  const paths = new Set(after.map(entry => entry.path));
  const deleted = before.filter(entry => !ids.has(entry.id));
  return closed.filter(entry => !deleted.some(project => project.id === entry.id && entry.id !== undefined
    || project.path === entry.path && !paths.has(entry.path)));
}
