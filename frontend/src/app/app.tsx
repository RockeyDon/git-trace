import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { CSSProperties, ReactNode } from 'react';
import { HistoryWorkspace, useHistoryWorkspace } from '../features/history';
import { FileStatusPanel } from '../features/file-status/file-status-panel';
import { CommandPanel } from '../features/commands';
import { IconButton } from '../shared/icon-button';
import { useElementSize } from '../shared/element-size';
import { ResizeHandle } from '../shared/resize-handle';
import { RepositorySidebar } from '../features/repository-sidebar';
import { RepositoryOperationsProvider, RepositoryOperationBanner, type Target } from '../features/repository-operations';
import { repositoryChanged } from '../shared/repository-events';
import { dividerWidth, panelMinimum, panelWidths, type PanelId, type PanelWeights } from './panel-layout';
import './dock.css';
import { ThemeControl } from '../theme/theme-control';
import { IdentityProvider } from '../identity/provider';
import { IdentityControl } from '../identity/identity-control';

export function ProjectWorkspace({ project }: { project: { id: string; name: string; path: string } }) {
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen('repository-shared-changed', () => repositoryChanged()).then(stop => {
      if (active) unlisten = stop;
      else stop();
    }).catch(error => console.error('Could not listen for shared repository changes', error));
    return () => { active = false; unlisten?.(); };
  }, []);
  const openFile = (target: Target) => invoke<void>('open_worktree_file', { snapshotId: target.snapshotId, entryId: target.entryId });
  return <IdentityProvider><RepositoryOperationsProvider repository={project.path} onRefresh={repositoryChanged} onOpenFile={openFile}>
    <Workspace projectName={project.name} />
  </RepositoryOperationsProvider></IdentityProvider>;
}

function Workspace({ projectName }: { projectName: string }) {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(208);
  const [shell, shellSize] = useElementSize();
  const [statusOpen, setStatusOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [weights, setWeights] = useState<PanelWeights>({ status: 1, history: 1.2, commands: 1 });
  const [surface, size] = useElementSize();
  const historyStore = useHistoryWorkspace();
  useEffect(() => {
    let frame = 0;
    const revealIdentity = () => {
      setStatusOpen(true);
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => window.dispatchEvent(new Event('identity-reveal')));
    };
    window.addEventListener('identity-open', revealIdentity);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('identity-open', revealIdentity);
    };
  }, []);
  const opened: Record<PanelId, boolean> = { status: statusOpen, history: historyOpen, commands: commandsOpen };
  const panels: { id: PanelId; label: string; elementId: string; content: ReactNode }[] = [
    { id: 'status', label: '文件状态', elementId: 'dock-file-status', content: <FileStatusPanel open={statusOpen} /> },
    { id: 'history', label: '提交历史', elementId: 'dock-history', content: <HistoryWorkspace open={historyOpen} store={historyStore} /> },
    { id: 'commands', label: '命令', elementId: 'dock-commands', content: <CommandPanel open={commandsOpen} /> },
  ];
  const visible = panels.filter(panel => opened[panel.id]).map(panel => panel.id);
  const total = Math.max(0, size.width - 14 - Math.max(0, visible.length - 1) * dividerWidth);
  const widths = panelWidths(visible, total, weights);
  const trackWidth = visible.reduce((sum, id) => sum + widths[id], 0) + Math.max(0, visible.length - 1) * dividerWidth;
  const sidebarMax = Math.max(164, Math.min(480, shellSize.width - panelMinimum - dividerWidth));
  const actualSidebarWidth = Math.min(sidebarWidth, sidebarMax);
  return <div ref={shell} className="dock-shell" data-sidebar-open={sidebarOpen}
    style={{ '--sidebar-width': `${actualSidebarWidth}px` } as CSSProperties}>
    <div id="repository-sidebar" className="sidebar-slot" hidden={!sidebarOpen}>
      <RepositorySidebar open={sidebarOpen} historyOpen={historyOpen} projectName={projectName} />
    </div>
    {sidebarOpen && <ResizeHandle axis="x" label="调整侧栏宽度" className="sidebar-divider" min={164} max={sidebarMax}
      value={actualSidebarWidth} onChange={setSidebarWidth} />}
    <div ref={surface} className="dock-surface">
    <div className="dock-track" style={{ '--dock-track-width': `${trackWidth}px` } as CSSProperties}>
      {visible.length === 0 && <div className="dock-empty">
        <span>从右下角打开面板</span>
      </div>}
      {panels.map(panel => {
        const at = visible.indexOf(panel.id);
        const previous = visible[at - 1];
        const previousLabel = panels.find(item => item.id === previous)?.label;
        return <div className="dock-slot" key={panel.id}>
          {at > 0 && <ResizeHandle axis="x" label={`调整${previousLabel}与${panel.label}宽度`} className="dock-divider"
            min={panelMinimum} max={widths[previous] + widths[panel.id] - panelMinimum} value={widths[previous]}
            onChange={value => setWeights(current => ({ ...current, ...Object.fromEntries(visible.map(id => [id, widths[id]])),
              [previous]: value, [panel.id]: widths[previous] + widths[panel.id] - value }))} />}
          <section id={panel.elementId} className={`dock-pane dock-${panel.id}`} aria-label={panel.label}
            data-closed={!opened[panel.id]} inert={!opened[panel.id]} style={{ width: widths[panel.id] || '100%' }}>
            {panel.content}
          </section>
        </div>;
      })}
    </div>
    </div>
    <footer className="dock-bar" aria-label="面板工具栏">
      <ThemeControl above />
      <RepositoryOperationBanner />
      <div className="dock-buttons">
        <IconButton icon="sidebar" label="侧栏" aria-expanded={sidebarOpen} aria-controls="repository-sidebar" onClick={() => setSidebarOpen(value => !value)} />
        <IconButton icon="file" label="文件状态" aria-expanded={statusOpen} aria-controls="dock-file-status" onClick={() => setStatusOpen(value => !value)} />
        <IconButton icon="history" label="提交历史" aria-expanded={historyOpen} aria-controls="dock-history" onClick={() => setHistoryOpen(value => !value)} />
        <IconButton icon="terminal" label="命令" aria-expanded={commandsOpen} aria-controls="dock-commands" onClick={() => setCommandsOpen(value => !value)} />
      </div>
    </footer>
  </div>;
}
