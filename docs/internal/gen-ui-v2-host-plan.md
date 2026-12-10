# Montree 宿主侧 Generative UI v2 接线方案（Phase 4）

> **状态**：✅ 已完成（基于 `@yitom/*@0.4.1` 落地 Phase 4 全部宿主接线、单源内联黄金范例与工具面/路由去重治本改造）。  
> **跨仓协作入口**：SDK 侧（`@yitom/contracts` / `@yitom/chat-core` / `@yitom/chat-ui`）的核心设计、Phases 1–3 文件与契约定义位于兄弟仓库 `montree-chat/docs/gen-ui-v2-plan.md`（单一真相源）。

---

## 1. 核心思路与演进目标（为何这样改）

Montree 当前的 GenUI 基础设施已经覆盖了流式内联 ```` ```gen-ui ````、34 种组件（32 内置 + `Evidence` / `DocPatchPreview`）、宽画布并排协作（`GenUiCanvasPane`）、`ui-context` 反向注入和一键修复。

本轮 v2 优化的核心目标不是“把组件目录和状态通路越堆越重”，而是把交互体验从**“后台表单风”**推进到**“文章级编辑排版 + 零摩擦内联交互（Editorial Inline GenUI）”**：

1. **坚守 2+1 正交体系，克制组件膨胀（34 → 35 组件）**：
   - 不新造第 3 套互斥围栏，也不急于引入与 `Stepper`/`Card`/`Chart` 重叠的顶层组件；SDK 侧打磨既有 `Card` / `Stepper` 排版，仅新增 **1 个正交顶层原语 `SvgVisual`**（白名单清洗 + `{{expr}}` 0ms 驱动，33 内置 + 2 宿主扩展 = **35 组件**）；
   - 自由代码画布继续统一走 `montree_present(kind="react-artifact")`，通过 `chrome: "bare" | "minimal"` 与 `initialHeight`（`64..640`）卸掉厚重外框，且 `data-chrome` 由 SDK `ArtifactFrame` 在 `<html>` 首帧注入，**不改动 Electron IPC 编译签名**。
2. **压低“模型编写税”同时严守 Prompt 字数红线**：
   - SDK 修复匿名顶层容器吞元素 Bug、消除 `Stepper`/`Accordion` 双层边框套娃、让 `Checklist` 内建进度头；
   - 宿主静态 Prompt、内置 `AGENTS.md` 与 `montree-render/SKILL.md` 同步放出 1 行 `state` 类型速查、内联 `children` 对象拍平、`SvgVisual` 单引号属性规范与轻壳 `react-artifact` 引导，并**严格遵守 `turn-context.test.ts` 的硬字数预算（先精简旧冗余再新增，绝不放宽断言）**。
3. **宿主职责边界清晰**：
   - 形态、渲染、流式解析、SVG 白名单清洗与 `data-chrome` 首帧注入全归 `@yitom/*` SDK；
   - Montree 宿主只负责：**依赖升级、Markdown 降级导出、MCP Schema/指南/构建器透传、三主题 `--chart-1..5` 与无壳 iframe CSS、静态 Prompt/Skill 同步及 Playwright E2E 回归**。

---

## 2. 前置条件

在启动本仓 Phase 4 前，须先确认 `montree-chat` 已完成 `gen-ui-v2-plan.md` 中的 Phases 1–3 并锁步发布新版本（建议 `0.4.0`，或本地 workspace link 验证完毕）：
- `@yitom/contracts`：修复 `parseGenUiStream` 匿名容器吞元素 Bug、新增 `SvgVisual` 契约与单源 `state` 类型速查、`PresentReactArtifact` / `PresentHtmlArtifact` 新增可选 `chrome` 与 `initialHeight`；
- `@yitom/chat-ui`：消除 `Stepper`/`Accordion` 双边框、`Checklist` 内建进度头、打磨 `Card`/`Stepper`、落地 `sanitizeInlineSvg` 与 `SvgVisualComp`、`ArtifactFrame` 降最低高度至 `64` 并注入 `html[data-chrome]`、`ReactArtifactCard` 删掉 `"交互界面已就绪"` 行并实现 `minimal`/`bare` 轻壳。

---

## 3. Montree 主仓改造文件清单（Phase 4）

| 序号 | 目标文件 | 改造内容 |
|---|---|---|
| **1** | `package.json`<br>`bun.lock` | 锁步升级 `@yitom/contracts`、`@yitom/chat-core`、`@yitom/chat-ui`、`@yitom/chat-session` 至 v2 发布版本（用 `bun install` 更新 `bun.lock`）。 |
| **2** | `apps/desktop/src/lib/agent/gen-ui-markdown.ts`<br>`apps/desktop/src/lib/agent/gen-ui-markdown.test.ts` | 在 `renderElement` 的 `switch (el.type)` 中补齐新能力纯 Markdown 降级序列化（供复制、插入当前文档、存为本书知识卡片）：<br>- `SvgVisual`：输出标题 + 说明文字占位（如 `[矢量图解：标题]` / 引用说明），**不导出原始 `<svg>` 标签污染用户笔记**；<br>- `Card`：兼容渲染新增的 `eyebrow` / `tags` 轻量元信息。 |
| **3** | `apps/desktop/electron/services/acp/mcp/document-tools.ts`<br>`apps/desktop/electron/services/acp/mcp/present-guide.ts`<br>`apps/desktop/src/lib/agent/context/present-result-builder.ts`<br>`apps/desktop/src/lib/agent/context/present-result-builder.test.ts` | 1. 在 `document-tools.ts` 的 `montree_present` `inputSchema`（**注意：不在 `inkdown-mcp-tools.ts`**）为 `react-artifact`（及按需 `html-artifact`）新增可选字段 `chrome: 'card' \| 'minimal' \| 'bare'` 与 `initialHeight: number`（`64..640`），并将工具描述中的 `34 种` 同步为 `35 种`；<br>2. 在 `present-guide.ts` 同步更新 `34 种 → 35 种` 及 `chrome` / `initialHeight` 说明；<br>3. 在 `present-result-builder.ts` 校验并透传 `chrome` / `initialHeight` 至 `parsePresentResult`（`react-artifact` 与 `html-artifact` 分支均核对），并将 `chrome` 纳入 `presentResultId` 哈希输入（避免同源码换壳复用旧 ID）；<br>4. 核对 `montree_render_ui` 描述是否自动经 `buildGenUiToolDescription` 同步 35 个组件。 |
| **4** | `apps/desktop/electron/services/react-artifact-service.ts`<br>`apps/desktop/src/styles/globals.css` | 1. 在 `REACT_ARTIFACT_BASE_CSS` 中补充轻量编辑风样式类（`.eyebrow`、`.subtle-card`、`.stat-bar`）及无壳透明适配：`html[data-chrome="bare"] body{padding:4px 2px;background:transparent}`（`data-chrome` 由 SDK `ArtifactFrame` 在 `<html>` 首帧注入，**无需改动 `compileReactArtifact` / preload / `electron-api.types.ts` 签名**）；<br>2. 在 `apps/desktop/src/styles/globals.css` 的 light / sepia / dark 三套主题块中补齐 `--chart-1`..`--chart-5` 语义色变量（与 `react-artifact-service.ts` 色板协调），保证 `SvgVisual` 在宿主 DOM 三主题下原生融合不失色。 |
| **5** | `apps/desktop/src/lib/agent/context/montree-static-skill.ts`<br>`apps/desktop/resources/agent/AGENTS.md`<br>`apps/desktop/resources/agent/skills/montree-render/SKILL.md`<br>`apps/desktop/src/lib/agent/context/turn-context.test.ts`<br>`apps/desktop/src/lib/agent/context/build-prompt-prefix.test.ts` | **保持完全静态（不破坏 Prompt Prefix Cache），且严守 `turn-context.test.ts` 三条硬预算红线**：<br>- 当前余量极紧：`MONTREE_STATIC_SKILL` `7466 / 7500`（余 34 字）、`MONTREE_TOOL_OVERVIEW + MONTREE_INTERACTIVE_GUIDANCE` `919 / 950`（余 31 字）、`MONTREE_RENDER_HINT_REFRESH` `485 / 500`（余 15 字），且 `MONTREE_STATIC_SKILL` **禁止出现裸 `{{` / `${` / `%s`**；<br>- 必须**先精简旧措辞腾出预算，再写入更新**（严禁放宽测试上限）：更新组件数 `34 → 35`、纳入 `SvgVisual`（注明单引号属性防 JSONL 转义）、补充 1 行 `state` 值类型速查与容器内联 `children` 拍平提示，并引导轻量 `react-artifact` 使用 `chrome: "bare"` / `"minimal"`；<br>- 同步更新 `apps/desktop/resources/agent/AGENTS.md` 与 `apps/desktop/resources/agent/skills/montree-render/SKILL.md`，保持三处渲染规则一致（详细示例放在 `SKILL.md`，主静态块保持精悍）。 |
| **6** | `apps/desktop/src/components/agent/tools/MontreeInlineGenUiCard.tsx` | 核对 `KNOWN_MONTREE_GEN_UI_TYPES` 自动随 `DEFAULT_GEN_UI_CATALOG` 覆盖 `SvgVisual`（健康检查与一键修复不误报未知组件）；确认宽画布 `GenUiCanvasPane` 正常渲染 `SvgVisual` 与打磨后的 `Card`/`Stepper`。 |
| **7** | `apps/desktop/e2e/agent-generative-ui.spec.ts` | 增补 Playwright E2E 回归用例：<br>1. 顺序 JSONL 首个匿名嵌套容器后紧跟第 2 个匿名元素时，两元素均正常渲染不被静默丢弃；<br>2. `SvgVisual` 拦截 `<script>` / `onload` 等注入，同时响应 `Slider` 变化经 `{{expr}}` 0ms 刷新矢量属性，且在浅/深/护眼主题下正常显色；<br>3. `ReactArtifactCard` 在 `chrome="bare"` 下不显示厚重标题栏与 `"交互界面已就绪"` 行，高度自适应矮内容（可低于原 `120px` 下限）。 |

---

## 4. 验收门禁与注意事项

改动完成后按本仓 `AGENTS.md` 执行完整验收：

```bash
bun run typecheck
bun run lint:docs          # 若增删子目录源码文件，须同步对应目录 README.md
bun run lint:deps
bun run check:bundle
bun run test
bun run build
bun run test:e2e -- apps/desktop/e2e/agent-generative-ui.spec.ts
```

- 严格遵守测试与发版纪律：**严禁跳过测试、严禁放宽 `turn-context.test.ts` 字数断言、严禁因门禁错误顺延升级版本号**（先推 `master` 等 CI 全绿再考虑发版）；
- 改动任何带 `README.md` 的目录（`apps/desktop/src/`、`apps/desktop/electron/` 下）时，务必同步更新对应目录的 `README.md` 引用并通过 `bun run lint:docs`。
