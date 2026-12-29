# GitTrace

给 macOS 开发者用的 Git 桌面工作台，基于 Tauri 2、React、TypeScript 和 Rust。

## 仓库多了，别再从长列表里找项目

项目按文件夹整理，拖到顺手的位置。打开一个项目，就进入它自己的工作窗口；常用仓库和 worktree 都能放在一起，切换时不用重新翻目录。

- 可添加已有仓库或创建项目，按文件夹归类、重命名和调整位置。
- 从项目创建 worktree，使用已有分支或新建分支；不同 worktree 各有自己的窗口和操作上下文。

![按文件夹和网格位置整理仓库与 worktree](docs/screenshots/project-library.png)

## 从提交图看清仓库，再决定怎么动

分支和提交不是一串需要从上往下读的文字。把引用关系放进提交图里，先定位，再看详情和文件差异。

- 按页读取提交历史，支持当前分支或全部分支筛选、远程引用显示和提交定位；提交详情列出变更文件，并提供统一 Diff。
- 本地分支、远程分支、标签和贮藏集中在侧栏，可搜索、检出和执行对应操作；还支持获取远程更新、合并、变基、挑拣、重置、还原及推送等仓库操作。
- 写入操作执行前校验仓库状态并显示确认；遇到冲突时，可继续或中止操作，再暂存解决结果。

![暗色工作台中的分支提交图、提交详情和文件差异](docs/screenshots/history-dark.png)

## 提交前，把文件和身份都核对一遍

暂存区和工作区分开展示，提交说明旁边就是当前提交身份。少一次“提交完才发现漏了文件或选错身份”的返工。

- 查看文件差异，逐个或按分组暂存、取消暂存；也可以按分组丢弃改动，并在执行前确认。
- 编辑多行提交说明后提交已暂存内容；提交区显示姓名、邮箱、分支和暂存数量。
- 身份按共享仓库记忆，提交前可核对并切换；普通提交会校验确认时的身份与文件状态。

![亮色工作台中的暂存分组、文件差异与提交身份](docs/screenshots/commit-identity.png)

## Git 还有命令行这条路

有些操作更适合直接用 Git 命令。终端在同一个项目窗口里打开，使用系统默认交互式 Shell，从仓库目录开始。

- 可切换系统扫描到的 Shell，执行交互式 Git 命令和其他命令。
- 收起命令面板后，终端进程、当前目录和滚屏内容继续保留；退出应用时清理进程。
- 分支、标签、贮藏说明、文件路径或提交可拖入命令面板，作为经过转义的文字插入，不会自动执行。

![在提交历史旁使用项目终端](docs/screenshots/terminal.png)

## 暗色、亮色，按工作环境来

开会投屏或夜间工作时，主题可以跟随系统，也可以固定为亮色或暗色。历史、文件状态和命令面板可独立开关，面板宽度也能按窗口调整。

截图由真实前端界面生成，项目、提交记录、文件改动和终端输出使用演示数据。

## 用键盘连续操作

`⌘1～4` 开关侧栏、文件状态、提交历史和终端，加 `Shift` 打开并聚焦。文件列表方向键同步选择与差异，历史、文件和 Diff 之间可用 `Tab`、`Enter` 和 `Escape` 连续往返。

`⌘F` 查找当前内容，`⌘/` 查看当前区域的快捷键与适用条件。完整行为和验收要求见[键盘交互规范](docs/keyboard-interaction.md)。

## 自己构建

准备 Apple Silicon Mac、Xcode Command Line Tools、Node.js 22、pnpm 10 和 Rust（`aarch64-apple-darwin`）。

```sh
pnpm install --frozen-lockfile
make dev
make check
make test-unit
make build
open artifacts/GitTrace.app
```

构建产物为本地 `artifacts/GitTrace.app`，不会安装到 `/Applications`。目前只生成 `.app`，未提供 DMG 或 Apple 公证。

安装 Google Chrome，并执行一次 `pnpm exec playwright install webkit` 后，运行 `pnpm test:e2e` 可验证界面、鼠标与键盘接续，并重新生成 README 截图。
