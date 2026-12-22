# GitTrace 概念地图

### 提交历史工作台
- **入口**: `frontend/src/features/history/index.ts` 的 `HistoryWorkspace`；详见 `frontend/concept-map.md`
- **描述**: 单窗口呈现滚动分页的提交图、可展开引用、可调整的详情与差异面板。
- **更新**: 2026-12-21（首次阅读确认）

### 只读仓库历史
- **入口**: `desktop/src/history.rs`；`desktop/src/main.rs` 注册桌面接口
- **描述**: 从固定仓库按引用快照分批读取历史；合并按第一父提交比较，根提交按空树比较。
- **更新**: 2026-12-21（首次阅读确认）

### 文件状态与暂存
- **入口**: `desktop/src/file_status.rs` 与 `frontend/src/features/file-status/file-status-panel.tsx`
- **描述**: 读取工作区和暂存区变更，查看其差异并按文件更新暂存区。
- **更新**: 2026-12-22

### 交互命令终端
- **入口**: `desktop/src/commands/` 与 `frontend/src/features/commands/`
- **描述**: 扫描系统 Shell，在固定仓库启动 PTY，处理输入、输出确认、尺寸和进程清理。
- **更新**: 2026-12-22

### 仓库侧栏数据
- **入口**: `desktop/src/sidebar.rs`，对应前端 `frontend/src/features/repository-sidebar/`
- **描述**: 五秒有界读取项目、本地分支、远程分支、标签和贮藏，供侧栏独立懒加载。
- **更新**: 2026-12-22
