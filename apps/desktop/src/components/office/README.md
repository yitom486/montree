# src/components/office

Office 文档渲染与编辑组件（DOCX / XLSX / PPTX）。

| 文件 | 用途 |
|------|------|
| [`DocxViewer.tsx`](./DocxViewer.tsx) | 基于 `docx-preview` 的 DOCX 预览（分页、主题、缩放、查找）；正文支持 Agent 局部替换、撤销和保存，深度编辑仍打开系统 Word / WPS |
| [`SpreadsheetViewer.tsx`](./SpreadsheetViewer.tsx) | CSV/TSV/XLSX 原地址模型、多选、区域 MCP 编辑、撤销和保存；网格按可视区域窗口化，搜索扫整表；大表默认只读画布预览，可切回网格编辑 |
| [`UniverSheetViewer.tsx`](./UniverSheetViewer.tsx) | 基于社区顶流 **Univer 1.0**（`@univerjs/presets`）实现的工业级 Canvas Excel 画布，带公式栏、选区、样式与原生暗黑模式；只读预览会标明，引擎失败时重试只重新初始化画布，不刷新整窗 |
| [`PptxViewer.tsx`](./PptxViewer.tsx) | 浏览预览默认用 `@silurus/ooxml` 画布（表格/形状/图表）；失败时回退自研预览。连续/单页浏览、全屏放映（自研 DOM 以保留基础动画）、组合内部 ID 多选及 MCP 查询/精细编辑、撤销和保存 |
| [`PresentationSlideshow.tsx`](./PresentationSlideshow.tsx) | 按屏幕宽高适配、键盘/鼠标翻页、明确退出；出现/淡入入场动画、三种触发关系、淡入/推入转场与定时翻页；退出清理时间线，复杂效果保留并提示 |
| [`SilurusPptxPreview.tsx`](./SilurusPptxPreview.tsx) | 懒加载 `@silurus/ooxml` PPT 画布预览，`cjkFallback: 'sc'`，按 shapeId 映射回 `PresentationDocument` 选区；不用于写回 |
| [`SilurusPptxPreview.test.ts`](./SilurusPptxPreview.test.ts) | 验证引擎初始化成功后，单页绘制失败仍会通知外层回退 |
| [`PresentationSlide.tsx`](./PresentationSlide.tsx) | 原稿配色/尺寸、段落样式、形状外观、母版/版式继承和递归组合坐标渲染；用于放映与高保真预览回退 |
| [`PresentationChart.tsx`](./PresentationChart.tsx) | 二维柱状/条形、折线、单系列饼图 SVG 预览，编辑数据与预览同步；复杂图表显示限制说明 |
| [`PptxElementInspector.tsx`](./PptxElementInspector.tsx) | 按需展开的元素检查器，段落文字/字号/颜色/粗体以明确应用操作提交，复用精细编辑模型 |

