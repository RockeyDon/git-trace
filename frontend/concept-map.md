# GitTrace 前端概念地图

### 提交历史浏览
- **入口**: `src/features/history/index.ts` 的 `HistoryWorkspace`、`src/features/history/history.ts` 的 `createHistoryStore`
- **描述**: 历史缓存常规至多二十页并保护视口，闲置十分钟裁屏外页，隐藏释放详情差异，按原快照回读。
- **更新**: 2026-12-24

### 提交拓扑图
- **入口**: `src/features/history/graph.ts` 的 `createGraphBuilder`
- **描述**: 主线最左、合入线靠内，断头线按列表距离排序；复用列及同父轨道，检查点恢复连线。
- **更新**: 2026-12-23

### 历史布局控件
- **入口**: `src/shared/resize-handle.tsx` 与 `src/features/history/ref-overflow.tsx`
- **描述**: 调整列宽与面板尺寸，或从行内展开该提交的全部引用。
- **更新**: 2026-12-21

### 文件差异展示
- **入口**: `src/shared/diff.ts`、`virtual-diff.tsx` 与 `diff-virtualization.ts`
- **描述**: 历史和工作区共用差异虚拟视口，逐行索引补丁，逻辑选区支持跨屏拖选、全选与完整复制。
- **更新**: 2026-12-24

### 提交详情虚拟列表
- **入口**: `src/features/history/commit-files.tsx`、`inspection-virtualization.ts` 与 `src/shared/virtual-diff.tsx`
- **描述**: 按视口渲染文件和差异，固定焦点行，支持跨屏键盘定位与逻辑文字选区，保持有界节点数。
- **更新**: 2026-12-24

### 工作台浮层
- **入口**: `src/app/app.tsx` 的 `ProjectWorkspace`
- **描述**: 控制侧栏、文件状态、历史和命令的显示，相邻面板可拖拽并适配窄窗口。
- **更新**: 2026-12-23

### 仓库操作入口
- **入口**: `src/features/repository-operations/provider.tsx`、`menu.ts`、各类操作表单
- **描述**: 行上下文菜单和确认弹窗复用执行通道，操作完成或外部变化后广播仓库刷新。
- **更新**: 2026-12-23

### 终端拖放
- **入口**: `src/shared/terminal-drag.ts` 与 `src/features/commands/command-panel.tsx`
- **描述**: Tauri 关闭原生拖放拦截，终端捕获网页拖放并转义粘贴，不发送回车。
- **更新**: 2026-12-23

### 命令面板
- **入口**: `src/features/commands/command-panel.tsx`、`terminal-session.ts`
- **描述**: 挂载 xterm，管理 Shell 切换、会话代次、输出消费确认和终端尺寸。
- **更新**: 2026-12-22

### 文件状态面板
- **入口**: `src/features/file-status/file-status-panel.tsx` 的 `FileStatusPanel`、`file-status-store.ts` 的 `createFileStatusStore`
- **描述**: 两个文件分组按视口虚拟渲染并支持批量暂存，显示完整统计数，提交成功后刷新状态快照。
- **更新**: 2026-12-25

### 视觉规则
- **入口**: `src/styles/colors.css`、`src/styles/typography.css`、`src/shared/panel-header.tsx`、`src/shared/icon-button.tsx`
- **描述**: 集中管理亮暗语义色与独立深色遮罩，启动根容器和加载错误页明确底色，统一面板控件和提示。
- **更新**: 2026-12-24

### 主题切换
- **入口**: `src/theme/`，终端联动为 `src/features/commands/command-panel.tsx`
- **描述**: 短按切换亮暗、长按选择三模式，监听全局配置与系统变化，实时更新已有终端颜色。
- **更新**: 2026-12-24

### 仓库树形导航
- **入口**: `src/features/repository-sidebar/` 的 `RepositorySidebar`、`createSidebarStore` 与 `virtual-list.ts`
- **描述**: 共享侧栏滚动视口虚拟渲染引用，完整树搜索与键盘定位，折叠隐藏释放数据，重开恢复展开状态。
- **更新**: 2026-12-24

### 项目浏览器
- **入口**: `src/features/project-browser/project-browser.tsx` 与 `library.ts`
- **描述**: 按持久化网格呈现项目，提供面包屑、统一工具栏和定位拖拽，按实际内容确定滚动范围。
- **更新**: 2026-12-24

### 窗口入口
- **入口**: `src/app/window-entry.tsx` 的 `App`
- **描述**: 按后端窗口上下文挂载浏览器或项目工作台，接收项目更名和执行中关闭提示。
- **更新**: 2026-12-23

### Worktree 管理
- **入口**: `src/features/project-browser/worktree-dialog.tsx` 与 `worktree.ts`
- **描述**: 按分支、位置和名称创建 worktree，显示删除检查与重试，平铺管理独立条目。
- **更新**: 2026-12-24

### 项目添加表单
- **入口**: `src/features/project-browser/project-dialog.tsx` 与 `project.ts`
- **描述**: 先选目录并只读识别 Git 状态，再填写名称提交添加或初始化，保留输入并隔离过期请求。
- **更新**: 2026-12-24

### 浮层交互边界
- **入口**: `src/shared/outside-interaction.ts`、`context-menu.tsx` 与 `repository-operations/form-controls.tsx`
- **描述**: 统一点外按下、松开及点击判断，关联 Portal 所属关系，处理菜单和下拉框焦点、关闭与搜索。
- **更新**: 2026-12-24

### 提交身份管理
- **入口**: `src/identity/identity-control.tsx`、`avatar.ts`、`provider.tsx` 与 `store.ts`
- **描述**: 提交区以首个汉字或全部大写字母生成亮暗头像，姓名邮箱单次呈现，图标切换并支持增删同步。
- **更新**: 2026-12-25

### README 界面截图
- **入口**: `../tests/e2e/readme.e2e.ts` 与 `../tests/e2e/demo.ts`
- **描述**: 测试拦截入口注入 Tauri 演示接口，覆盖项目导航、提交身份和终端保留，输出亮暗主题配图。
- **更新**: 2026-12-26
