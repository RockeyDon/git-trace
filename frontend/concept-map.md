# GitTrace 前端概念地图

### 提交历史浏览
- **入口**: `src/app.tsx` 的 `App`、`src/history.ts` 的 `createHistoryStore`
- **描述**: 按页缓存和虚拟渲染历史，闲置十分钟后释放屏外页，双向滚动按原快照回读。
- **更新**: 2026-12-21

### 提交拓扑图
- **入口**: `src/graph.ts` 的 `createGraphBuilder`
- **描述**: 增量绘制分叉和合并，用边界检查点恢复回读历史的轨道。
- **更新**: 2026-12-21

### 历史布局控件
- **入口**: `src/history-controls.tsx` 的 `ResizeHandle` 与 `RefOverflow`
- **描述**: 调整列宽与面板尺寸，或从行内展开该提交的全部引用。
- **更新**: 2026-12-21

### 文件差异展示
- **入口**: `src/diff.ts` 的 `visibleDiffLines` 与 `src/app.tsx` 的 `UnifiedDiff`
- **描述**: 隐藏文件头元信息，按差异块显示新增、删除和上下文代码。
- **更新**: 2026-12-21
