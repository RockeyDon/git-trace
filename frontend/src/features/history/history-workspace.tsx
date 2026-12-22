import type { CSSProperties } from 'react';
import { PanelHeader } from '../../shared/panel-header';
import { ResizeHandle } from '../../shared/resize-handle';
import { CommitInspection } from './commit-inspection';
import { CommitTable } from './commit-table';
import { PanelError, PanelMessage } from './history-message';
import type { HistoryStore } from './history';
import { useHistorySnapshot } from './use-history-workspace';
import { useSplit } from './use-split';
import './history.css';

export function HistoryWorkspace({ open, store }: { open: boolean; store: HistoryStore }) {
  const state = useHistorySnapshot(store);
  const split = useSplit('y', .49, 145, 175);
  const { history, rowCount } = state;
  const repo = history.kind === 'ready' ? history.data : null;
  const countLabel = repo ? `${repo.nextCursor ? '已加载 ' : '共 '}${rowCount.toLocaleString('zh-CN')} 条提交` : undefined;

  return <main ref={split.ref} className="workspace-main" style={{ '--history-height': split.dimension } as CSSProperties}>
    <section className="history-panel" aria-labelledby="history-heading">
      <PanelHeader id="history-heading" label="提交历史" icon="history" level={2} count={repo ? rowCount : undefined} countLabel={countLabel} primary />
      {history.kind === 'error' ? <PanelError title="无法读取提交历史" message={history.message} retry={store.loadHistory} />
        : !repo ? <PanelMessage loading>读取中…</PanelMessage>
        : rowCount === 0 ? <PanelMessage>暂无提交</PanelMessage>
        : <CommitTable repo={repo} store={store} state={state} open={open} />}
    </section>
    <ResizeHandle {...split.handle} className="panel-handle" label="调整历史与下方面板高度" />
    <CommitInspection state={state} store={store} />
  </main>;
}
