import type { CSSProperties } from 'react';
import { PanelHeader } from '../../shared/panel-header';
import { ResizeHandle } from '../../shared/resize-handle';
import { CommitFiles, filePath } from './commit-files';
import { shortOid } from './format';
import { PanelError, PanelMessage } from './history-message';
import type { CommitDetail, HistorySnapshot, HistoryStore } from './history';
import { useSplit } from './use-split';
import { VirtualDiff } from '../../shared/virtual-diff';
import { useRepositoryOperations } from '../repository-operations';
import { focusHistoryPart } from './navigation';

function CommitMetadata({ commit }: { commit: CommitDetail }) {
  const newline = commit.message.indexOf('\n');
  const firstLine = newline === -1 ? commit.message : commit.message.slice(0, newline);
  const body = firstLine.trimEnd() === commit.subject ? commit.message.slice(firstLine.length).trim() : commit.message.trim();
  return <div className="metadata">
    <h4>{commit.subject || '（无提交说明）'}</h4>
    {body && <p className="commit-message">{body}</p>}
    <dl className="metadata-fields">
      <dt>提交 ID</dt><dd className="mono">{commit.oid}</dd>
      <dt>作者</dt><dd>{commit.author}{commit.email && <span className="secondary"> &lt;{commit.email}&gt;</span>}</dd>
      <dt>时间</dt><dd><time className="mono" dateTime={commit.date}>{commit.date}</time></dd>
      <dt>父提交</dt><dd className="mono parent-hashes">{commit.parents.length ? commit.parents.map((oid) => <span key={oid} title={oid}>{shortOid(oid)}</span>) : '无'}</dd>
    </dl>
  </div>;
}

export function CommitInspection({ state, store, open }: { state: HistorySnapshot; store: HistoryStore; open: boolean }) {
  const operations = useRepositoryOperations();
  const horizontal = useSplit('x', .34, 170, 230, open);
  const root = horizontal.ref;
  const vertical = useSplit('y', .47, 50, 50, open);
  const { commit, diff, fileIndex, oid } = state;
  const files = commit.kind === 'ready' ? commit.data.files : null;
  const merge = commit.kind === 'ready' && commit.data.parents.length > 1;
  const file = fileIndex !== null ? files?.[fileIndex] : null;
  const path = file ? filePath(file) : null;

  if (!open) return null;

  return <section ref={root} className="lower-panel"
    aria-label="提交详情与文件差异" style={{ '--inspection-width': horizontal.dimension } as CSSProperties}>
    <div ref={vertical.ref} className="inspection-column" style={{ '--detail-height': vertical.dimension } as CSSProperties}>
      <section className="detail-panel" aria-labelledby="detail-heading">
        <PanelHeader id="detail-heading" icon="commit" label="详情" level={3} />
        <div className="panel-scroll" key={oid}>
          {commit.kind === 'ready' ? <CommitMetadata commit={commit.data} />
            : commit.kind === 'error' ? <PanelError title="无法读取提交详情" message={commit.message} retry={store.retryCommit} />
            : commit.kind === 'pending' ? <PanelMessage loading>读取中…</PanelMessage>
            : <PanelMessage>请选择提交</PanelMessage>}
        </div>
      </section>
      <ResizeHandle {...vertical.handle} tabIndex={-1} className="panel-handle" label="调整提交详情与变更文件高度" />
      <section className="file-panel" aria-labelledby="files-heading">
        <PanelHeader id="files-heading" icon="file" label="文件" level={3} count={files?.length}
          countLabel={files ? `${files.length} 个变更文件` : undefined}>
          {merge && <span className="history-merge-note truncate" title="合并提交与第一父提交比较">与第一父提交比较</span>}
        </PanelHeader>
         {files?.length ? <CommitFiles key={oid} files={files} selected={fileIndex} select={store.selectFile}
           copyPath={path => void operations.copyText(path, '已复制文件路径')} />
          : <div className="panel-scroll history-files-empty" key={oid} tabIndex={0} onKeyDown={event => {
            if (event.key === 'Escape') { event.preventDefault(); focusHistoryPart(root.current, 'grid'); }
            if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey) {
              event.preventDefault(); focusHistoryPart(root.current, event.shiftKey ? 'grid' : 'diff');
            }
          }}>
            {files ? <PanelMessage>无文件变更</PanelMessage>
            : commit.kind === 'error' ? <PanelMessage>提交读取失败</PanelMessage>
            : commit.kind === 'pending' ? <PanelMessage loading>读取中…</PanelMessage>
            : <PanelMessage>暂无文件</PanelMessage>}
          </div>}
      </section>
    </div>
    <ResizeHandle {...horizontal.handle} tabIndex={-1} className="panel-handle" label="调整变更文件与文件差异宽度" />
    <section className="diff-panel" aria-labelledby="diff-heading">
      <PanelHeader id="diff-heading" icon="diff" label="差异" level={3}>
        {path && <span className="diff-path mono truncate" title={path}>{path}</span>}
      </PanelHeader>
      {diff.kind === 'ready' ? <VirtualDiff key={`${oid}:${fileIndex}`} diff={diff.data} searchScope="history"
        onReturn={() => focusHistoryPart(root.current, 'files')} />
        : <div className="panel-scroll diff-scroll" key={`${oid}:${fileIndex}`} tabIndex={0} aria-label="统一差异内容" onKeyDown={event => {
          if (event.key === 'Escape' || event.key === 'Tab' && event.shiftKey) {
            event.preventDefault(); focusHistoryPart(root.current, 'files');
          }
        }}>
          {diff.kind === 'pending' ? <PanelMessage loading>读取中…</PanelMessage>
          : diff.kind === 'error' ? <PanelError title="无法读取文件差异" message={diff.message} retry={store.retryDiff} />
          : commit.kind === 'pending' ? <PanelMessage loading>读取中…</PanelMessage>
          : commit.kind === 'error' ? <PanelMessage>提交读取失败</PanelMessage>
          : <PanelMessage>{files?.length === 0 ? '无文件差异' : '请选择文件'}</PanelMessage>}
        </div>}
    </section>
  </section>;
}
