import { useState } from 'react';
import type { CSSProperties } from 'react';
import { HistoryWorkspace, useHistoryWorkspace } from '../features/history';
import { FileStatusPanel } from '../features/file-status/file-status-panel';
import { IconButton } from '../shared/icon-button';
import { useElementSize } from '../shared/element-size';
import { ResizeHandle } from '../shared/resize-handle';
import { RepositorySidebar } from './repository-sidebar';
import './dock.css';

export function App() {
  const [statusOpen, setStatusOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [statusRatio, setStatusRatio] = useState(1 / 2.2);
  const [surface, size] = useElementSize();
  const historyStore = useHistoryWorkspace();
  const paired = statusOpen && historyOpen;
  const width = Math.max(0, size.width - 21); // Two 7px insets and the 7px splitter.
  const half = Math.floor(width / 2);
  const min = Math.min(290, half);
  const max = width - Math.min(300, half);
  const statusWidth = Math.max(min, Math.min(max, Math.round(width * statusRatio)));
  return <div className="dock-shell">
    <RepositorySidebar store={historyStore} />
    <div ref={surface} className="dock-surface" data-paired={paired} style={{ '--dock-status-width': width ? `${statusWidth}px` : '45%' } as CSSProperties}>
      {!statusOpen && !historyOpen && <div className="dock-empty">
        <span>从右下角打开面板</span>
      </div>}
      <section id="dock-file-status" className="dock-pane dock-status" aria-label="文件状态" hidden={!statusOpen}>
        <FileStatusPanel open={statusOpen} />
      </section>
      {paired && <ResizeHandle axis="x" label="调整文件状态与提交历史宽度" className="dock-divider" min={min} max={max} value={statusWidth}
        onChange={value => { if (width) setStatusRatio(value / width); }} />}
      <section id="dock-history" className="dock-pane dock-history" aria-label="历史" data-closed={!historyOpen} inert={!historyOpen}>
        <HistoryWorkspace open={historyOpen} store={historyStore} />
      </section>
    </div>
    <footer className="dock-bar" aria-label="面板工具栏">
      <div className="dock-buttons">
        <IconButton icon="file" label="文件状态" aria-expanded={statusOpen} aria-controls="dock-file-status" onClick={() => setStatusOpen(value => !value)} />
        <IconButton icon="history" label="提交历史" aria-expanded={historyOpen} aria-controls="dock-history" onClick={() => setHistoryOpen(value => !value)} />
      </div>
    </footer>
  </div>;
}
