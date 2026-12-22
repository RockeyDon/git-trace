import { shortRef, useHistorySnapshot, type HistoryStore } from '../features/history';
import { Icon } from '../shared/icons';
import './repository-sidebar.css';

const sections = [{ kind: 'branch', title: '本地分支' }, { kind: 'remote', title: '远端分支' }, { kind: 'tag', title: '标签' }] as const;

export function RepositorySidebar({ store }: { store: HistoryStore }) {
  const { history } = useHistorySnapshot(store);
  const repo = history.kind === 'ready' ? history.data : null;
  return <aside className="sidebar" aria-label="仓库与引用">
    <div className="workspace-brand"><div className="brand-symbol"><Icon name="branch" /></div><strong>GitTrace</strong></div>
    <div className="sidebar-scroll">
      <div className="side-item repo-name" title={repo?.repository ?? 'knowledge-admin'}><Icon name="repository" /><span className="truncate">knowledge-admin</span></div>
      {sections.map(({ kind, title }) => {
        const refs = repo?.refs.filter(ref => ref.kind === kind) ?? [];
        return <section className="side-group" key={kind}>
          <h2>{title}{repo && <span className="side-count">{refs.length}</span>}</h2>
          {refs.length ? <ul>{refs.map(ref => <li className="side-item" key={ref.name} title={`${ref.name} → ${ref.oid}`}>
            <Icon name={kind} /><span className="truncate">{shortRef(ref)}</span>
            {kind === 'branch' && ref.oid === repo?.head && <span className="head-dot" title="指向 HEAD" aria-label="指向 HEAD" />}
          </li>)}</ul> : <p className="side-empty">{repo ? '无' : history.kind === 'error' ? '读取失败' : '读取中…'}</p>}
        </section>;
      })}
    </div>
  </aside>;
}
