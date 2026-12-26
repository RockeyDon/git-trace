import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import type { Channel } from '@tauri-apps/api/core';
import type { History, CommitDetail } from '../../frontend/src/features/history/history';
import type { Library } from '../../frontend/src/features/project-browser/library';
import type { Snapshot } from '../../frontend/src/features/file-status/file-status-store';
import type { Context } from '../../frontend/src/features/repository-operations/types';
import type { TerminalEvent } from '../../frontend/src/features/commands/terminal-session';
import type { IdentityState } from '../../frontend/src/identity/store';

// Fixed demo data is scoped to the E2E entry interception and never reaches a local repository.
const query = new URLSearchParams(location.search);
let mode = query.get('theme') === 'light' ? 'light' : 'dark';
const repository = '/Users/demo/Projects/gittrace';
const oid = (index: number) => (0xa72f9d0 + index * 0x1a3f).toString(16).padEnd(40, '0');
const subjects = [
  '合并提交身份展示', '提交前显示当前身份', '补充仓库身份绑定', '优化文件状态分组',
  '合并项目库交互优化', '支持拖动整理项目', '记住项目网格位置', '终端收起后保留会话',
  '提交图支持分支筛选', '增加亮色与暗色主题', '优化文件差异展示', '增加 worktree 管理',
  '调整工作台面板布局', '创建 GitTrace 工作台',
];
const commits = subjects.map((subject, index) => ({
  oid: oid(index), subject, author: 'RockeyDon', date: `2026-12-${String(26 - Math.floor(index / 3)).padStart(2, '0')}T10:30:00+08:00`,
  parents: index === subjects.length - 1 ? [] : index === 0 ? [oid(3), oid(1)] : index === 2 ? [oid(3)]
    : index === 4 ? [oid(7), oid(5)] : index === 6 ? [oid(7)] : [oid(index + 1)],
}));
const refs: History['refs'] = [
  { name: 'refs/heads/main', oid: oid(0), kind: 'branch' },
  { name: 'refs/heads/feature/identity', oid: oid(1), kind: 'branch' },
  { name: 'refs/heads/feature/project-library', oid: oid(5), kind: 'branch' },
  { name: 'refs/remotes/origin/main', oid: oid(0), kind: 'remote' },
  { name: 'refs/tags/v0.1.0', oid: oid(9), kind: 'tag' },
];
const history: History = {
  repository, head: oid(0), refs, commits, nextCursor: null,
  cursor: { offset: 0, tips: [oid(0)], filter: { scope: 'all', showRemotes: true }, graphLayout: { head: oid(0), routes: [] } },
};
const files = ['src/identity/identity-badge.tsx', 'src/identity/provider.tsx', 'src/styles/identity.css', 'README.md'];
const diff = { kind: 'text', text: [
  'diff --git a/src/identity/identity-badge.tsx b/src/identity/identity-badge.tsx',
  '--- a/src/identity/identity-badge.tsx', '+++ b/src/identity/identity-badge.tsx', '@@ -1,8 +1,16 @@',
  ' import { Avatar } from "./avatar";', ' import { useIdentity } from "./provider";', ' ',
  ' export function IdentityBadge() {', '   const { identity } = useIdentity();',
  '-  return <Avatar name={identity.name} />;', '+  return (', '+    <div className="commit-identity">',
  '+      <Avatar name={identity.name} />', '+      <div className="commit-identity-details">',
  '+        <strong>{identity.name}</strong>', '+        <span>{identity.email}</span>', '+      </div>', '+    </div>', '+  );', ' }', '',
].join('\n') };
const identity: IdentityState = {
  identities: [{ id: 'personal', name: 'RockeyDon', email: 'rockeydon@example.com', repositoryCount: 1, repositories: [repository] }],
  selectedId: 'personal', effective: { name: 'RockeyDon', email: 'rockeydon@example.com' }, status: 'confirmed', revision: 'demo-1', issue: null,
};
const context: Context = {
  token: 'demo-context', head: oid(0), currentBranch: 'main', state: null, conflicts: false,
  remotes: [{ name: 'origin', url: 'https://example.com/demo/gittrace.git' }],
  branches: refs.filter(ref => ref.kind === 'branch').map(ref => ({ name: ref.name, oid: ref.oid, upstream: null, worktree: null })),
  identity: { id: 'personal', name: 'RockeyDon', email: 'rockeydon@example.com', revision: 'demo-1' },
};
const snapshot: Snapshot = {
  snapshotId: 'demo-status', entries: [
    ...files.slice(0, 3).map((path, index) => ({ id: `staged-${index}`, path, oldPath: null, group: 'staged' as const, status: 'M', actionable: true })),
    ...['README.md', 'tests/identity.test.ts'].map((path, index) => ({
      id: `unstaged-${index}`, path, oldPath: null, group: 'unstaged' as const, status: index ? '?' : 'M', actionable: true,
    })),
  ],
};
const library: Library = {
  version: 2, entries: [
    ...['日常工具', '团队项目', '开源项目', '学习与实验'].map((name, column) => ({
      id: `folder-${column}`, kind: 'folder' as const, name, parentId: null, position: { column, row: 0 },
    })),
    ...['GitTrace', 'GitTrace · 身份优化', '工具箱', '项目看板', 'API Playground', '文档站点'].map((name, column) => ({
      id: `project-${column}`, kind: 'project' as const, name, parentId: null,
      path: `/Users/demo/Projects/project-${column}`, position: { column, row: 1 },
    })),
    { id: 'nested-tool', kind: 'project', name: '命令备忘录', parentId: 'folder-0', path: '/Users/demo/Projects/commands', position: { column: 0, row: 0 } },
  ],
};

mockWindows('main');
mockIPC((command, payload = {}) => {
  const args = payload as Record<string, unknown>;
  switch (command) {
    case 'window_context': return query.get('view') === 'library' ? { kind: 'browser' }
      : { kind: 'project', id: 'gittrace', name: 'GitTrace', path: repository };
    case 'theme_load': return { version: 1, mode };
    case 'theme_save': mode = (args.config as { mode: string }).mode; return args.config;
    case 'library_load': return library;
    case 'worktree_statuses': return (args.ids as string[]).map(id => ({
      id, branch: id === 'project-1' ? 'feature/identity' : 'main', linked: id === 'project-1', error: null,
    }));
    case 'identity_load': return identity;
    case 'operation_context': return context;
    case 'repository_state': return { signature: 'demo-stable' };
    case 'load_repository_info': return { name: 'GitTrace', path: repository };
    case 'load_local_branches': return { currentBranch: 'main', detached: false,
      branches: refs.filter(ref => ref.kind === 'branch').map(ref => ({ ...ref, name: ref.name.replace('refs/heads/', '') })) };
    case 'load_remote_branches': return refs.filter(ref => ref.kind === 'remote').map(ref => ({ ...ref, name: ref.name.replace('refs/remotes/', '') }));
    case 'load_tags': return refs.filter(ref => ref.kind === 'tag').map(ref => ({ ...ref, name: ref.name.replace('refs/tags/', '') }));
    case 'load_stashes': return [];
    case 'load_history': return history;
    case 'load_commit': {
      const commit = commits.find(commit => commit.oid === args.oid);
      if (!commit) throw new Error('Unknown demo commit');
      return { ...commit, email: 'rockeydon@example.com', message: commit.subject,
        files: files.map(path => ({ path, status: 'M', oldPath: null })) } satisfies CommitDetail;
    }
    case 'load_file_diff':
    case 'load_worktree_diff': return diff;
    case 'load_file_status': return snapshot;
    case 'list_shells': return { defaultId: 'zsh', shells: [{ id: 'zsh', name: 'zsh', path: '/bin/zsh' }] };
    case 'open_terminal': {
      const channel = args.onEvent as Channel<TerminalEvent>;
      const output = [
        '\u001b[32m~/Projects/gittrace\u001b[0m  \u001b[36mmain\u001b[0m', '$ git status --short',
        'M  src/identity/identity-badge.tsx', 'M  src/identity/provider.tsx', 'M  src/styles/identity.css', ' M README.md', '?? tests/identity.test.ts', '',
        '$ git diff --stat', ' README.md | 12 +++++++++---', ' 1 file changed, 9 insertions(+), 3 deletions(-)', '',
        '\u001b[32m~/Projects/gittrace\u001b[0m  \u001b[36mmain\u001b[0m', '$ ',
      ].join('\r\n');
      channel.onmessage({ type: 'output', sessionId: 'demo-terminal', data: [...new TextEncoder().encode(output)], sequence: 0 });
      return { sessionId: 'demo-terminal' };
    }
    case 'resize_terminal':
    case 'acknowledge_terminal':
    case 'close_terminal': return;
    default: throw new Error(`Unexpected demo command: ${command}`);
  }
}, { shouldMockEvents: true });
