import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import type { Channel } from '@tauri-apps/api/core';
import type { History, CommitDetail } from '../../frontend/src/features/history/history';
import type { Library } from '../../frontend/src/features/project-browser/library';
import type { Snapshot } from '../../frontend/src/features/file-status/file-status-store';
import type { Context } from '../../frontend/src/features/repository-operations/types';
import type { TerminalEvent } from '../../frontend/src/features/commands/terminal-session';
import type { IdentityState } from '../../frontend/src/identity/store';

declare global {
  interface Window {
    __demoCalls: { command: string; args: Record<string, unknown> }[];
    __demoEmit: (event: string, payload: unknown) => Promise<void>;
    __demoReleaseIdentity: (() => void) | null;
  }
}

// Fixed demo data is scoped to the E2E entry interception and never reaches a local repository.
const query = new URLSearchParams(location.search);
const scenario = query.get('scenario');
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
  version: 3, entries: [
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
if (scenario === 'library-multi') library.entries.push(
  { id: 'multi-first', kind: 'project', name: '重复项目 · 根目录', path: '/Users/demo/Projects/multi-first', parentId: null, position: { column: 7, row: 1 } },
  { id: 'multi-middle', kind: 'project', name: '重复项目 · 团队', path: '/Users/demo/Projects/multi-middle', parentId: 'folder-1', position: { column: 0, row: 0 } },
  { id: 'multi-last', kind: 'project', name: '重复项目 · 开源', path: '/Users/demo/Projects/multi-last', parentId: 'folder-2', position: { column: 0, row: 0 } },
);

const stress = query.has('stress');
const historySearch = scenario === 'history-search';
if (stress || historySearch) {
  diff.text = ['diff --git a/demo.ts b/demo.ts', '--- a/demo.ts', '+++ b/demo.ts', '@@ -1,300 +1,300 @@',
    ...Array.from({ length: 300 }, (_, index) => `+line-${String(index).padStart(3, '0')} 测试内容`), ''].join('\n');
  snapshot.entries.push(...Array.from({ length: 120 }, (_, index) => ({
    id: `stress-${index}`, path: `src/demo/file-${String(index).padStart(3, '0')}.ts`, oldPath: null,
    group: 'unstaged' as const, status: 'M', actionable: true,
  })));
  const extraCount = historySearch ? 650 : 90;
  const extra = Array.from({ length: extraCount }, (_, index) => ({
    oid: oid(index + subjects.length), parents: index === extraCount - 1 ? [] : [oid(index + subjects.length + 1)],
    subject: historySearch && index === 330 ? '深页目标提交' : `历史分页测试 ${index + 1}`,
    author: 'RockeyDon', date: '2026-12-20T10:30:00+08:00',
  }));
  commits[commits.length - 1].parents = [extra[0].oid];
  commits.push(...extra);
}
window.__demoCalls = [];
window.__demoEmit = emit;
window.__demoReleaseIdentity = null;
type DemoProject = { runtimeId: string; id: string; name: string; path: string };
type DemoFixture = { snapshot: Snapshot; identity: IdentityState; context: Context; cancelCommit: (() => void) | null };
const defaultFixture: DemoFixture = { snapshot, identity, context, cancelCommit: null };
const runtimeFixtures = new Map<string, DemoFixture>();
let runtimeSequence = 0;
const projects = new Map<string, DemoProject>();
function openProject(path: string, name: string, id = name): DemoProject {
  const existing = [...projects.values()].find(project => project.path === path);
  if (existing) return existing;
  const project = { runtimeId: `demo-project-${++runtimeSequence}`, id, name, path };
  projects.set(project.runtimeId, project);
  runtimeFixtures.set(project.runtimeId, {
    snapshot: structuredClone(snapshot), identity: structuredClone(identity),
    context: { ...structuredClone(context), token: project.runtimeId === 'demo-project-1' ? 'demo-context' : `${project.runtimeId}-context` },
    cancelCommit: null,
  });
  return project;
}
const initialProject = query.get('view') === 'library' ? null : openProject(repository, 'GitTrace', 'gittrace');
const closeRequests = new Map<string, string[]>();
let closeSequence = 0;
let terminalSequence = 0;
let snapshotRevision = 0;
const pause = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));
function updateStage(snapshot: Snapshot, ids: string[], staged: boolean) {
  snapshot.entries = snapshot.entries.map(entry => ids.includes(entry.id) ? { ...entry, group: staged ? 'staged' : 'unstaged' } : entry);
  snapshot.snapshotId = `demo-status-${++snapshotRevision}`;
  return structuredClone(snapshot);
}

mockWindows('main');
mockIPC((command, payload = {}) => {
  const args = payload as Record<string, unknown>;
  window.__demoCalls.push({ command, args: JSON.parse(JSON.stringify(args)) as Record<string, unknown> });
  const fixture = typeof args.runtimeId === 'string' ? runtimeFixtures.get(args.runtimeId) : defaultFixture;
  if (!fixture) throw new Error('Unknown demo project runtime');
  const { snapshot, identity, context } = fixture;
  switch (command) {
    case 'session_load': return { projects: initialProject ? [initialProject] : [], active: initialProject?.runtimeId ?? 'library' };
    case 'project_activate': return;
    case 'theme_load': return { version: 1, mode };
    case 'theme_save': mode = (args.config as { mode: string }).mode; return args.config;
    case 'library_load': return structuredClone(library);
    case 'project_open': {
      const entry = library.entries.find(entry => entry.kind === 'project' && entry.id === args.id);
      if (!entry || entry.kind !== 'project' || !entry.path) throw new Error('Unknown demo project');
      const project = openProject(entry.path, entry.name, entry.id);
      return emit('project-opened', project).then(() => structuredClone(project));
    }
    case 'project_reopen': return structuredClone(openProject(String(args.path), String(args.name)));
    case 'project_close_prepare':
    case 'application_exit_prepare': {
      const runtimeIds = command === 'application_exit_prepare' ? [...projects.keys()] : args.runtimeIds as string[];
      if (runtimeIds.some(runtimeId => !projects.has(runtimeId))) throw new Error('Unknown demo project runtime');
      const token = `demo-close-${++closeSequence}`;
      closeRequests.set(token, runtimeIds);
      return { token, terminalBusy: [] };
    }
    case 'project_close_commit':
    case 'application_exit_commit': {
      const runtimeIds = closeRequests.get(String(args.token));
      if (!runtimeIds) throw new Error('Unknown demo close request');
      runtimeIds.forEach(runtimeId => { projects.delete(runtimeId); runtimeFixtures.delete(runtimeId); });
      closeRequests.delete(String(args.token));
      return;
    }
    case 'project_close_cancel': closeRequests.delete(String(args.token)); return;
    case 'library_move': {
      const entry = library.entries.find(entry => entry.id === args.id);
      if (!entry) throw new Error('Unknown demo library entry');
      entry.parentId = args.parentId as string | null;
      entry.position = args.position as { column: number; row: number };
      return structuredClone(library);
    }
    case 'library_create_folder': {
      const parentId = args.parentId as string | null;
      let column = 0;
      while (library.entries.some(entry => entry.parentId === parentId && entry.position.row === 0 && entry.position.column === column)) column++;
      library.entries.push({ id: `created-${library.entries.length}`, kind: 'folder', name: String(args.name), parentId, position: { column, row: 0 } });
      return structuredClone(library);
    }
    case 'library_rename': {
      const entry = library.entries.find(entry => entry.id === args.id);
      if (!entry) throw new Error('Unknown demo library entry');
      entry.name = String(args.name);
      return structuredClone(library);
    }
    case 'library_delete': {
      const entry = library.entries.find(entry => entry.id === args.id);
      if (!entry) throw new Error('Unknown demo library entry');
      library.entries = library.entries.filter(item => item.id !== entry.id && item.parentId !== entry.id);
      return structuredClone(library);
    }
    case 'worktree_statuses': return (args.ids as string[]).map(id => ({
      id, branch: id === 'project-1' ? 'feature/identity' : 'main', linked: id === 'project-1', error: null,
    }));
    case 'identity_load': return identity;
    case 'identity_select': {
      const account = identity.identities.find(item => item.id === args.id);
      if (!account || args.expectedRevision !== identity.revision) throw new Error('Invalid demo identity selection');
      identity.selectedId = account.id;
      identity.effective = { name: account.name, email: account.email };
      return structuredClone(identity);
    }
    case 'identity_create': {
      if (typeof args.name !== 'string' || typeof args.email !== 'string') throw new Error('Invalid demo identity creation');
      const create = () => {
        identity.identities.push({ id: 'created', name: args.name as string, email: args.email as string, repositoryCount: 0, repositories: [] });
        identity.revision = 'demo-2';
        return structuredClone(identity);
      };
      return scenario === 'identity-slow' ? new Promise(resolve => {
        window.__demoReleaseIdentity = () => { window.__demoReleaseIdentity = null; resolve(create()); };
      }) : create();
    }
    case 'operation_context': return context;
    case 'repository_state': return { signature: 'demo-stable' };
    case 'load_repository_info': {
      const project = projects.get(String(args.runtimeId));
      if (!project) throw new Error('Unknown demo project runtime');
      return { name: project.name, path: project.path };
    }
    case 'load_local_branches': return { currentBranch: 'main', detached: false,
      branches: refs.filter(ref => ref.kind === 'branch').map(ref => ({ ...ref, name: ref.name.replace('refs/heads/', '') })) };
    case 'load_remote_branches': return refs.filter(ref => ref.kind === 'remote').map(ref => ({ ...ref, name: ref.name.replace('refs/remotes/', '') }));
    case 'load_tags': return stress ? Array.from({ length: 90 }, (_, index) => ({ name: `v0.1.${index}`, oid: oid(index) }))
      : refs.filter(ref => ref.kind === 'tag').map(ref => ({ ...ref, name: ref.name.replace('refs/tags/', '') }));
    case 'load_stashes': return scenario === 'sidebar-search' ? Array.from({ length: 85 }, (_, index) => ({
      id: `stash@{${index}}`, name: `保留说明 ${index}`, branch: 'main', oid: oid(index + 20),
    })) : [];
    case 'load_history': {
      const repository = projects.get(String(args.runtimeId))?.path ?? history.repository;
      if (!stress && !historySearch) return { ...history, repository };
      const cursor = args.cursor as History['cursor'] | null;
      const offset = cursor?.offset ?? 0;
      const next = offset + 30;
      return { ...history, repository, commits: commits.slice(offset, next), cursor: { ...history.cursor, offset },
        nextCursor: next < commits.length ? { ...history.cursor, offset: next } : null };
    }
    case 'search_history': {
      const needle = String(args.query ?? '').toLocaleLowerCase();
      const position = Number(args.position ?? 0);
      if (!args.snapshot || !Number.isInteger(position) || position < 0 || !needle.trim()) throw new Error('Invalid demo history search');
      const matches = [];
      let scanned = 0;
      while (position + scanned < commits.length && scanned < 300 && matches.length < 30) {
        const commit = commits[position + scanned++];
        if (`${commit.oid} ${commit.subject} ${commit.author}`.toLocaleLowerCase().includes(needle)) matches.push(commit);
      }
      const result = { matches, scanned, nextPosition: position + scanned < commits.length ? position + scanned : null };
      return needle === '旧查询' ? pause(700).then(() => result) : structuredClone(result);
    }
    case 'locate_history': {
      const index = commits.findIndex(commit => commit.oid === args.oid);
      if (!args.cursor) throw new Error('Missing demo locate snapshot');
      return index < 0 ? null : { index, cursor: { ...history.cursor, offset: Math.floor(index / 30) * 30 } };
    }
    case 'load_commit': {
      const commit = commits.find(commit => commit.oid === args.oid);
      if (!commit) throw new Error('Unknown demo commit');
      return { ...commit, email: 'rockeydon@example.com', message: commit.subject,
        files: files.map(path => ({ path, status: 'M', oldPath: null })) } satisfies CommitDetail;
    }
    case 'load_file_diff':
    case 'load_worktree_diff': return diff;
    case 'load_file_status': return query.has('slowStatus')
      ? new Promise(resolve => setTimeout(() => resolve(structuredClone(snapshot)), 300)) : structuredClone(snapshot);
    case 'set_file_staged': return scenario === 'status-busy'
      ? pause(600).then(() => updateStage(snapshot, [String(args.entryId)], args.staged === true))
      : updateStage(snapshot, [String(args.entryId)], args.staged === true);
    case 'set_file_group_staged':
      return updateStage(snapshot, snapshot.entries.filter(entry => entry.group === args.group).map(entry => entry.id), args.staged === true);
    case 'execute_operation': {
      const request = args.request as { kind: string };
      if (request.kind !== 'commit') throw new Error(`Unexpected demo operation: ${request.kind}`);
      if (scenario === 'commit-slow') return new Promise(resolve => {
        fixture.cancelCommit = () => { fixture.cancelCommit = null; resolve({ success: false, message: '演示提交已取消', context, changed: false }); };
      });
      if (scenario === 'commit-failure') return { success: false, message: '演示提交失败', context, changed: false };
      if (scenario === 'commit-uncertain') return { success: false, message: '演示提交结果未确认', context, changed: false, commitOutcomeUncertain: true };
      snapshot.entries = snapshot.entries.filter(entry => entry.group !== 'staged');
      return { success: true, message: '演示提交成功', context, changed: true, commitOid: oid(200) };
    }
    case 'cancel_operation': {
      if (args.token !== context.token) throw new Error('Unknown demo cancellation token');
      if (!fixture.cancelCommit) return false;
      fixture.cancelCommit();
      return true;
    }
    case 'list_shells': return { defaultId: 'zsh', shells: [{ id: 'zsh', name: 'zsh', path: '/bin/zsh' }] };
    case 'open_terminal': {
      const channel = args.onEvent as Channel<TerminalEvent>;
      const sessionId = `demo-terminal-${++terminalSequence}`;
      const output = [
        '\u001b[32m~/Projects/gittrace\u001b[0m  \u001b[36mmain\u001b[0m', '$ git status --short',
        'M  src/identity/identity-badge.tsx', 'M  src/identity/provider.tsx', 'M  src/styles/identity.css', ' M README.md', '?? tests/identity.test.ts', '',
        '$ git diff --stat', ' README.md | 12 +++++++++---', ' 1 file changed, 9 insertions(+), 3 deletions(-)', '',
        '\u001b[32m~/Projects/gittrace\u001b[0m  \u001b[36mmain\u001b[0m', '$ ',
      ].join('\r\n');
      channel.onmessage({ type: 'output', sessionId, data: [...new TextEncoder().encode(output)], sequence: 0 });
      return { sessionId };
    }
    case 'resize_terminal':
    case 'acknowledge_terminal':
    case 'close_terminal': return;
    case 'write_terminal': return;
    default: throw new Error(`Unexpected demo command: ${command}`);
  }
}, { shouldMockEvents: true });
