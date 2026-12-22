# GitTrace

macOS ARM64 上的 Git 历史与文件状态工具，固定打开 `knowledge-admin`，不联网。

- 上方提交图展示本地分支、远端跟踪分支和标签可达的历史。拖动表头边缘调整列宽；图列默认较窄，可拉宽查看更多轨道；点击 `+N` 查看提交的全部引用。
- 历史先读取 30 条，滚动接近底部再向 Rust 请求下一页。Git 按首次打开时的引用快照重新遍历到该页；应用不在后端缓存整段历史，前端只渲染可视区域附近的行。
- 历史垂直滚动停满 10 分钟后，只保留当前可视区域涉及的 30 条分页，释放其余提交摘要和图数据。滚动位置、已浏览长度和当前详情保持不变；向上、向下滚动时重新读取缺失页。
- 回收后保留少量分页游标和图边界状态。需要回读更早的图时，从可用边界重新计算，因此跨很远的历史可能增加读取时间。
- 选中提交可看完整信息和变更文件。可拖动历史与下方区域之间、以及下方各面板之间的分隔条。
- 选中文件查看统一 Diff。合并提交按第一父提交比较；根提交按空树比较。二进制或超过 1 MiB 的 Diff 会明确提示。
- 固定仓库路径定义在 Rust 后端；重新打开应用以读取最新提交。
- 从右下角的文件和时钟图标分别展开「文件状态」和「提交历史」，可以同时打开。文件状态支持查看差异、逐文件暂存和取消暂存；只有点击相应操作才更新暂存区，不覆盖工作区，也不创建提交。

## 前端结构

窗口壳在 `frontend/src/app/`，历史和文件状态在 `frontend/src/features/`，共用控件和 Diff 在 `frontend/src/shared/`。颜色统一放在 `frontend/src/styles/colors.css`，字号与标题层级统一放在 `frontend/src/styles/typography.css`；功能样式通过语义变量引用它们。

## 本地运行与打包

要求：Apple Silicon Mac、Xcode Command Line Tools、Node.js 22、pnpm 10、Rust（`aarch64-apple-darwin`）。

```sh
pnpm install --frozen-lockfile
make dev
make check
make test-unit
make build
open artifacts/GitTrace.app
```

打包只生成本地 `.app`，不安装到 `/Applications`，不提供 DMG 或公证。
