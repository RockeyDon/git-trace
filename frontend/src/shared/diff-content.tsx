import { visibleDiffLines, type FileDiff } from './diff';
import './diff-content.css';

export function DiffContent({ diff }: { diff: FileDiff }) {
  if (diff.kind === 'binary') return <div className="panel-message">二进制文件</div>;
  if (diff.kind === 'tooLarge') return <div className="panel-message">差异过大</div>;
  const lines = diff.kind === 'text' ? visibleDiffLines(diff.text) : [];
  if (!lines.length) return <div className="panel-message">无文本差异</div>;
  return <pre className="unified-diff mono">{lines.map(({ text: line, tone }, index) =>
    <code className={`diff-line diff-${tone}`} key={index}>{line}{'\n'}</code>)}</pre>;
}
