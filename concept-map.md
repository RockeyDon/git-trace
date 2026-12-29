# GitTrace 概念地图

### 提交历史工作台
- **入口**: `frontend/src/features/history/index.ts` 的 `HistoryWorkspace`；详见 `frontend/concept-map.md`
- **描述**: 每个项目标签保留分页提交图、筛选、滚动与详情布局，后台操作独立执行，焦点和快捷键跟随活动标签。
- **更新**: 2026-12-29

### 只读仓库历史
- **入口**: `desktop/src/history.rs`；`desktop/src/main.rs` 注册桌面接口
- **描述**: 按引用快照分页读取历史，提供图布局元数据，提交正文和变更清单有界读取，超限回收进程报错。
- **更新**: 2026-12-24

### 文件状态与暂存
- **入口**: `desktop/src/file_status.rs` 与 `frontend/src/features/file-status/file-status-panel.tsx`
- **描述**: 虚拟展示文件分组，鼠标与方向键同步焦点、选择和差异，消失项按显示邻项恢复，暂存跨组跟随，支持批量暂存、身份核对及提交后刷新。
- **更新**: 2026-12-29

### 仓库操作
- **入口**: `desktop/src/operations/` 与 `frontend/src/features/repository-operations/`
- **描述**: 统一仓库写入、取消与冲突恢复，确认缓存仅存校验元数据，实时进度按条数和字节限制推送。
- **更新**: 2026-12-24

### 交互命令终端
- **入口**: `desktop/src/commands/` 与 `frontend/src/features/commands/`
- **描述**: 各项目独立 PTY 按输出确认限流，关闭前检查前台进程组、Shell 替换与后台子进程，自然退出保留画面。
- **更新**: 2026-12-29

### 仓库侧栏数据
- **入口**: `desktop/src/sidebar.rs`，对应前端 `frontend/src/features/repository-sidebar/`
- **描述**: 五秒有界读取项目、本地分支、远程分支、标签和贮藏，供侧栏独立懒加载。
- **更新**: 2026-12-22

### 项目库
- **入口**: `desktop/src/project_library.rs` 与 `frontend/src/features/project-browser/`
- **描述**: 用虚拟文件夹平铺整理 worktree，原子持久化名称与网格位置，逐版迁移至支持可选退出会话的 v3。
- **更新**: 2026-12-29

### 项目窗口
- **入口**: `desktop/src/project_windows.rs` 与 `frontend/src/app/window-entry.tsx`
- **描述**: 单窗口常驻项目库，按规范工作区路径复用项目标签，以运行时标识隔离 Git、快照和终端。
- **更新**: 2026-12-29

### 项目关闭与会话恢复
- **入口**: `desktop/src/project_windows.rs`、`project_library.rs` 与 `frontend/src/app/tab-session.ts`
- **描述**: 关闭事务校验操作、草稿和终端任务，确认退出后先保存有序标签与活动项再退出。启动先消费恢复记录，最近关闭仅存内存。
- **更新**: 2026-12-29

### 本地仓库识别
- **入口**: `desktop/src/repository.rs` 的 `Repository`
- **描述**: 识别工作区根目录与 worktree，初始化普通目录，为项目业务提供隔离 Git 命令入口。
- **更新**: 2026-12-23

### Worktree 管理
- **入口**: `desktop/src/worktrees.rs` 与 `desktop/src/worktree_commands.rs`
- **描述**: 发现和创建 worktree，删除前预留对应项目运行时并确认草稿与终端任务，成功后统一清理标签和项目记录。
- **更新**: 2026-12-29

### 共享仓库写入协调
- **入口**: `desktop/src/repository_locks.rs` 与 `desktop/src/operations/mod.rs`
- **描述**: 按 Git common directory 共享写锁，各 worktree 保留独立快照、取消和关闭状态。
- **更新**: 2026-12-24

### 上下文目录选择
- **入口**: `desktop/src/directory_picker.rs`，由项目库与 worktree 命令调用
- **描述**: 原生面板绑定来源窗口，优先使用当前输入附近目录，结合项目与最近位置恢复浏览上下文。
- **更新**: 2026-12-24

### 主题模式
- **入口**: `desktop/src/theme.rs`、`theme-bootstrap.js` 与 `frontend/src/theme/`
- **描述**: 保存并同步三模式，统一隐藏创建窗口，文档首帧注入主题，页面加载完成后按主题底色显示。
- **更新**: 2026-12-24

### 提交身份与仓库绑定
- **入口**: `desktop/src/identity/` 与 `frontend/src/identity/`
- **描述**: 管理姓名邮箱，按共享仓库记忆身份，原子写入 Git 配置，以亮暗文字头像呈现并同步窗口。
- **更新**: 2026-12-25

### 仓库操作身份校验
- **入口**: `desktop/src/operations/mod.rs` 与 `frontend/src/features/repository-operations/dialog.tsx`
- **描述**: 普通提交与其他身份相关操作在共享写锁内校验已确认的姓名邮箱及操作快照。
- **更新**: 2026-12-25

### README 界面截图
- **入口**: `tests/e2e/readme.e2e.ts`、`demo.ts` 与 `playwright.config.ts`
- **描述**: Playwright 加载真实前端与隔离演示数据，验证项目库和工作台并生成文档配图。
- **更新**: 2026-12-26

### 键盘快捷键与焦点
- **入口**: `frontend/src/shared/shortcuts.tsx`、`shortcut-keys.ts` 与 `frontend/src/app/app.tsx`
- **描述**: 按活动标签和浮层分发动作，支持标签切换、关闭及重开，Cmd 数字开关面板，F6包含标签栏，帮助跟随上下文。
- **更新**: 2026-12-29

### 鼠标与键盘接续
- **入口**: `tests/e2e/mouse-keyboard.e2e.ts` 与 `playwright.config.ts`
- **描述**: Chrome 与 WebKit 真实鼠标点击后验证方向导航、差异请求及跨组暂存焦点，覆盖终端和编辑器边界。
- **更新**: 2026-12-28

### 有界历史查找
- **入口**: `desktop/src/history/search.rs` 与 `frontend/src/features/history/history-search.tsx`
- **描述**: 固定快照，先校验含前瞻摘要，单次扫描300条、返回30条并续查，输出有界、十秒超时回收进程，命中高亮提交列表。
- **更新**: 2026-12-29

### 历史工具栏
- **入口**: `frontend/src/features/history/history-workspace.tsx` 与 `history-filter.tsx`
- **描述**: 当前分支推送、拉取、获取依次排列；分支范围与远程分支收进筛选菜单；查找与筛选按钮再次点击即收起。
- **更新**: 2026-12-29

### 键盘交互规范
- **入口**: `docs/keyboard-interaction.md` 与 `tests/e2e/unified-workflows.e2e.ts`
- **描述**: 按完整任务定义选择、预览、执行目标及返回位置，验证阅读、查找、提交和浮层生命周期。
- **更新**: 2026-12-29

### 菜单统一激活
- **入口**: `frontend/src/shared/context-menu.tsx`，回归为 `tests/e2e/menu-activation.e2e.ts`
- **描述**: 鼠标和普通Enter/Space单次执行，拦截修饰、重复与输入法激活，Tab关闭并沿触发器相邻遍历。
- **更新**: 2026-12-29

### 展开态触发按钮
- **入口**: `frontend/src/shared/context-menu.tsx` 与 `tests/e2e/trigger-toggles.e2e.ts`
- **描述**: 历史筛选、文件状态查找、主题菜单展开后再次点击自身收起，触发按钮仍属浮层边界。
- **更新**: 2026-12-29

### 快捷键帮助
- **入口**: `frontend/src/shared/shortcuts.tsx` 的 `ShortcutHelp` 与 `tests/e2e/unified-workflows.e2e.ts`
- **描述**: 按当前上下文列出可用快捷键；无单独关闭按钮，Escape 或普通点外关闭，拖选文字不误关。
- **更新**: 2026-12-29
