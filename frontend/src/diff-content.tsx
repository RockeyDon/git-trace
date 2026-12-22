import { visibleDiffLines } from './diff';
import type { FileDiff } from './history';

export function DiffContent({ diff }: { diff: FileDiff }) {
  if (diff.kind === 'binary') return <div className="panel-message">二进制文件，不展示文本差异</div>;
  if (diff.kind === 'tooLarge') return <div className="panel-message">文件差异过大，未加载内容</div>;
  const lines = diff.kind === 'text' ? visibleDiffLines(diff.text) : [];
  if (!lines.length) return <div className="panel-message">该文件没有文本差异</div>;
  return <pre className="unified-diff mono">{lines.map(({ text: line, tone }, index) =>
    <code className={`diff-line diff-${tone}`} key={index}>{line}{'\n'}</code>)}</pre>;
}
