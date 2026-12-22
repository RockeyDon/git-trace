import { useState } from 'react';
import { HistoryWorkspace, RepositorySidebar, useHistoryWorkspace } from './history-panel';
import { FileStatusPanel } from './file-status';
import './dock.css';

export function App() {
  const [statusOpen, setStatusOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(true);
  const historyStore = useHistoryWorkspace();
  return <div className="dock-shell">
    <RepositorySidebar store={historyStore} />
    <div className="dock-surface" data-paired={statusOpen && historyOpen}>
      {!statusOpen && !historyOpen && <div className="dock-empty">
        <strong>knowledge-admin</strong><span>从右下角打开文件状态或历史</span>
      </div>}
      <section id="dock-file-status" className="dock-pane dock-status" aria-label="文件状态" hidden={!statusOpen}>
        <FileStatusPanel open={statusOpen} />
      </section>
      <section id="dock-history" className="dock-pane dock-history" aria-label="历史" data-closed={!historyOpen} inert={!historyOpen}>
        <HistoryWorkspace open={historyOpen} store={historyStore} />
      </section>
    </div>
    <footer className="dock-bar" aria-label="面板工具栏">
      <span className="dock-repository"><span aria-hidden="true" />knowledge-admin</span>
      <div className="dock-buttons">
        <button type="button" aria-expanded={statusOpen} aria-controls="dock-file-status" onClick={() => setStatusOpen(value => !value)}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5h5l3 3v8H4z M9 2.5v3h3 M6 8h4 M6 10.5h4" /></svg>文件状态
        </button>
        <button type="button" aria-expanded={historyOpen} aria-controls="dock-history" onClick={() => setHistoryOpen(value => !value)}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3l2 1" /></svg>历史
        </button>
      </div>
    </footer>
  </div>;
}
