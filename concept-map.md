# GitTrace 概念地图

### 提交历史工作台
- **入口**: `frontend/src/features/history/index.ts` 的 `HistoryWorkspace`；详见 `frontend/concept-map.md`
- **描述**: 在独立项目窗口呈现分页提交图、可展开引用与可调整的详情和差异面板。
- **更新**: 2026-12-23

### 只读仓库历史
- **入口**: `desktop/src/history.rs`；`desktop/src/main.rs` 注册桌面接口
- **描述**: 按引用快照分页读取历史，提供图布局元数据，提交正文和变更清单有界读取，超限回收进程报错。
- **更新**: 2026-12-24

### 文件状态与暂存
- **入口**: `desktop/src/file_status.rs` 与 `frontend/src/features/file-status/file-status-panel.tsx`
- **描述**: 按视口虚拟展示完整文件状态，支持分组批量暂存与提交后刷新，编辑区提交并显示身份和变更总数。
- **更新**: 2026-12-25

### 仓库操作
- **入口**: `desktop/src/operations/` 与 `frontend/src/features/repository-operations/`
- **描述**: 统一仓库写入、取消与冲突恢复，确认缓存仅存校验元数据，实时进度按条数和字节限制推送。
- **更新**: 2026-12-24

### 交互命令终端
- **入口**: `desktop/src/commands/` 与 `frontend/src/features/commands/`
- **描述**: 在项目仓库启动独立 PTY，输出确认限制在途数据，自然退出关闭后端会话并保留终端画面。
- **更新**: 2026-12-24

### 仓库侧栏数据
- **入口**: `desktop/src/sidebar.rs`，对应前端 `frontend/src/features/repository-sidebar/`
- **描述**: 五秒有界读取项目、本地分支、远程分支、标签和贮藏，供侧栏独立懒加载。
- **更新**: 2026-12-22

### 项目库
- **入口**: `desktop/src/project_library.rs` 与 `frontend/src/features/project-browser/`
- **描述**: 用虚拟文件夹平铺整理各 worktree，导入同仓库条目，保存名称与网格位置并原子持久化。
- **更新**: 2026-12-24

### 项目窗口
- **入口**: `desktop/src/project_windows.rs` 与 `frontend/src/app/window-entry.tsx`
- **描述**: 启动项目浏览器，按工作区复用独立窗口，隔离 Git 操作、文件快照和终端生命周期。
- **更新**: 2026-12-23

### 本地仓库识别
- **入口**: `desktop/src/repository.rs` 的 `Repository`
- **描述**: 识别工作区根目录与 worktree，初始化普通目录，为项目业务提供隔离 Git 命令入口。
- **更新**: 2026-12-23

### Worktree 管理
- **入口**: `desktop/src/worktrees.rs` 与 `desktop/src/worktree_commands.rs`
- **描述**: 发现同仓库 worktree，创建分支和目录，校验删除快照并协调窗口、终端与项目记录。
- **更新**: 2026-12-24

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
