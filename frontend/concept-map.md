# GitTrace 前端概念地图

### 提交历史浏览
- **入口**: `src/features/history/index.ts` 的 `HistoryWorkspace`、`src/features/history/history.ts` 的 `createHistoryStore`
- **描述**: 历史缓存常规至多二十页并保护视口，闲置十分钟裁屏外页，隐藏释放详情差异，按原快照回读。
- **更新**: 2026-12-24

### 历史工具栏
- **入口**: `src/features/history/history-workspace.tsx`、`history-filter.tsx`
- **描述**: 当前分支推拉获取排在左侧，分支范围与远程显示收进筛选菜单，查找与筛选按钮再次点击即收起。
- **更新**: 2026-12-29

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
- **描述**: 历史和工作区共用虚拟差异视口，逻辑光标与选区支持键盘定位、跨屏拖选和完整复制。
- **更新**: 2026-12-28

### 提交详情虚拟列表
- **入口**: `src/features/history/commit-files.tsx`、`inspection-virtualization.ts` 与 `src/shared/virtual-diff.tsx`
- **描述**: 按视口渲染文件和差异，固定焦点行，支持跨屏键盘定位与逻辑文字选区，保持有界节点数。
- **更新**: 2026-12-24

### 工作台浮层
- **入口**: `src/app/app.tsx` 的 `ProjectWorkspace`
- **描述**: 各工作台独立保留侧栏、文件状态、历史和命令的展开与拖拽布局，面板展开状态和标签激活分别管理。
- **更新**: 2026-12-29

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
- **描述**: 每个运行时保留 xterm、Shell 和输出确认，后台继续接收输出，尺寸调整与焦点跟随活动标签。
- **更新**: 2026-12-29

### 文件状态面板
- **入口**: `src/features/file-status/file-status-panel.tsx` 的 `FileStatusPanel`、`file-status-store.ts` 的 `createFileStatusStore`
- **描述**: 两组文件虚拟渲染，点击及方向翻页同步选择与差异，消失项按显示邻项恢复，暂存按钮将焦点交回文件并跨组跟随。
- **更新**: 2026-12-29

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
- **描述**: 按持久化网格整理项目，支持键盘导航、内部剪切移动与相邻空格调整，操作后跟随焦点。
- **更新**: 2026-12-28

### 窗口入口
- **入口**: `src/app/window-entry.tsx` 的 `App`
- **描述**: 单窗口常驻项目库和各项目工作台，协调标签激活、关闭确认、最近关闭及退出会话。
- **更新**: 2026-12-29

### 项目标签隔离
- **入口**: `src/app/project-tabs.tsx` 与 `src/shared/project-scope.tsx`
- **描述**: 项目运行时隔离IPC、Portal和状态汇报，活动标签独占焦点与快捷键，隐藏标签保留表单及工作台状态。
- **更新**: 2026-12-29

### Worktree 管理
- **入口**: `src/features/project-browser/worktree-dialog.tsx` 与 `worktree.ts`
- **描述**: 按分支、位置和名称创建 worktree，删除复用项目关闭确认与预留令牌，失败保留确认入口并可重试。
- **更新**: 2026-12-29

### 项目添加表单
- **入口**: `src/features/project-browser/project-dialog.tsx` 与 `project.ts`
- **描述**: 先选目录并只读识别 Git 状态，再填写名称提交添加或初始化，保留输入并隔离过期请求。
- **更新**: 2026-12-24

### 浮层交互边界
- **入口**: `src/shared/outside-interaction.ts`、`context-menu.tsx` 与 `repository-operations/form-controls.tsx`
- **描述**: 统一点外边界及Portal归属，管理菜单、下拉框焦点和搜索，菜单普通Enter/Space单次激活，Tab关闭后相邻遍历。
- **更新**: 2026-12-29

### 提交身份管理
- **入口**: `src/identity/identity-control.tsx`、`avatar.ts`、`provider.tsx` 与 `store.ts`
- **描述**: 提交区以首个汉字或全部大写字母生成亮暗头像，姓名邮箱单次呈现，图标切换并支持增删同步。
- **更新**: 2026-12-25

### README 界面截图
- **入口**: `../tests/e2e/readme.e2e.ts` 与 `../tests/e2e/demo.ts`
- **描述**: 测试拦截入口注入 Tauri 演示接口，覆盖项目导航、提交身份和终端保留，输出亮暗主题配图。
- **更新**: 2026-12-26

### 快捷键作用域
- **入口**: `src/shared/shortcuts.tsx`、`shortcut-keys.ts` 与 `form-keyboard.ts`
- **描述**: 按活动标签、浮层及区域分发动作，输入框与终端支持标签快捷键，确认框优先，帮助显示上下文与禁用原因。
- **更新**: 2026-12-29

### 面板焦点恢复
- **入口**: `src/app/app.tsx`，键盘回归为 `../tests/e2e/keyboard.e2e.ts`
- **描述**: Cmd 数字开关面板，加 Shift 聚焦，刷新按稳定对象恢复编辑选区，用户主动导航中止异步恢复。
- **更新**: 2026-12-29

### 鼠标与键盘接续
- **入口**: `../tests/e2e/mouse-keyboard.e2e.ts`，文件、项目及引用列表的点击入口
- **描述**: 列表点击显式接管焦点，保留拖放和文字选择，Chrome 与 WebKit 验证点击后的方向导航及差异请求。
- **更新**: 2026-12-28

### 内容查找与阅读路径
- **入口**: `src/shared/search-bar.tsx`、`src/features/history/navigation.ts` 与各列表查找入口
- **描述**: 当前内容查找完整逻辑数据，历史、文件与差异按固定主路径往返；历史搜索直接高亮并定位提交列表。
- **更新**: 2026-12-29

### 提交执行焦点生命周期
- **入口**: `src/features/file-status/file-status-panel.tsx` 与 `src/features/repository-operations/provider.tsx`
- **描述**: 准备即显示取消并接管焦点，成功回空编辑器，失败保留草稿选区，结果不确定继续要求核查。
- **更新**: 2026-12-29

### 有界历史查找
- **入口**: `src/features/history/history-search.tsx` 与 `../desktop/src/history/search.rs`
- **描述**: 固定快照，校验含前瞻摘要，每次扫描300条、返回30条并续查，输出有界且十秒超时，丢弃过期结果并为列表提供命中标记。
- **更新**: 2026-12-29

### 菜单激活流程回归
- **入口**: `../tests/e2e/menu-activation.e2e.ts`
- **描述**: 覆盖鼠标、普通及修饰Enter/Space、重复和输入法事件，核对单次项目打开及Tab前后焦点。
- **更新**: 2026-12-29

### 展开态触发按钮
- **入口**: `src/shared/context-menu.tsx`、`src/theme/theme-control.tsx` 与 `src/features/file-status/file-status-panel.tsx`
- **描述**: 历史筛选、文件状态查找、主题菜单展开后再次点击自身收起，触发按钮仍属浮层边界。
- **更新**: 2026-12-29

### 快捷键帮助
- **入口**: `src/shared/shortcuts.tsx` 的 `ShortcutHelp` 与 `shortcuts.css`
- **描述**: 按当前上下文列出可用快捷键；无单独关闭按钮，Escape 或普通点外关闭，拖选文字不误关。
- **更新**: 2026-12-29
