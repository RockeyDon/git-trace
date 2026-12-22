# GitTrace 前端概念地图

### 提交历史浏览
- **入口**: `src/features/history/index.ts` 的 `HistoryWorkspace`、`src/features/history/history.ts` 的 `createHistoryStore`
- **描述**: 按页缓存和虚拟渲染历史，闲置十分钟后释放屏外页，双向滚动按原快照回读。
- **更新**: 2026-12-21

### 提交拓扑图
- **入口**: `src/features/history/graph.ts` 的 `createGraphBuilder`
- **描述**: 增量绘制分叉和合并，用边界检查点恢复回读历史的轨道。
- **更新**: 2026-12-21

### 历史布局控件
- **入口**: `src/shared/resize-handle.tsx` 与 `src/features/history/ref-overflow.tsx`
- **描述**: 调整列宽与面板尺寸，或从行内展开该提交的全部引用。
- **更新**: 2026-12-21

### 文件差异展示
- **入口**: `src/shared/diff.ts` 与 `src/shared/diff-content.tsx`
- **描述**: 隐藏文件头元信息，按差异块显示新增、删除和上下文代码。
- **更新**: 2026-12-21

### 工作台浮层
- **入口**: `src/app/app.tsx` 的 `App`
- **描述**: 控制侧栏、文件状态、历史和命令的显示，相邻面板可拖拽并适配窄窗口。
- **更新**: 2026-12-22

### 命令面板
- **入口**: `src/features/commands/command-panel.tsx`、`terminal-session.ts`
- **描述**: 挂载 xterm，管理 Shell 切换、会话代次、输出消费确认和终端尺寸。
- **更新**: 2026-12-22

### 文件状态面板
- **入口**: `src/features/file-status/file-status-panel.tsx` 的 `FileStatusPanel`、`file-status-store.ts` 的 `createFileStatusStore`
- **描述**: 展示工作区和暂存差异，支持逐文件操作、拖拽分隔及窗口聚焦时每两秒自动刷新。
- **更新**: 2026-12-22

### 视觉规则
- **入口**: `src/styles/colors.css`、`src/styles/typography.css`、`src/shared/panel-header.tsx`
- **描述**: 集中管理语义颜色和文字层级，统一面板标题和控件。
- **更新**: 2026-12-22

### 仓库树形导航
- **入口**: `src/features/repository-sidebar/` 的 `RepositorySidebar`、`createSidebarStore`
- **描述**: 按组懒加载分支、标签和贮藏，支持树形搜索、当前分支标识与展开时缓存刷新。
- **更新**: 2026-12-22
