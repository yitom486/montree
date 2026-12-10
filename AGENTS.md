# AGENTS.md — Montree

项目开发准则。细则见 `.cursor/rules/`（Git 身份、Zustand、阅读器导航）。pstack 默认走 Fast Path，启用条件见「pstack 路由」。

## 目标与产品

Electron 桌面应用：**Markdown 编辑** + **PDF/EPUB/MOBI/AZW3 阅读**（书签/批注）。打包：Win / macOS / Linux。

## 技术栈（不可随意替换）

| 类别 | 选型 |
|------|------|
| 包管理 | **Bun**（禁用 npm / yarn / pnpm） |
| 桌面 | **Electron** + **electron-vite** |
| UI | **React** + **TypeScript** + **shadcn/ui** + **Tailwind** + **lucide-react** |
| 编辑 / 预览 | **CodeMirror 6** + **markdown-it**（DOMPurify） |
| 状态 | **TanStack Query v5**（IPC 数据）+ **Zustand**（本地 UI） |
| 布局 | **react-resizable-panels** |
| 测试 / 打包 | **Vitest** + **Playwright** / **electron-builder** |

```bash
bun install
bun add <pkg>          # 依赖
bun add -d <pkg>       # 开发依赖
bun run dev|build|test|typecheck|pack
bun run lint:docs|lint:deps|check:bundle  # 文档一致性 / 依赖边界 / 体积与白名单
bun run test:e2e       # 需先 build
bunx shadcn@latest add <component>
```

根命令已自带 `--config apps/desktop/...`（`dev`/`build`/`preview` → `apps/desktop/electron.vite.config.ts`；`pack*` → `apps/desktop/electron-builder.yml`；`test:e2e*` → `apps/desktop/playwright.config.ts`）：直接跑根命令即可，勿另传 `--config`。

锁文件：`bun.lock`。

## 目录要点

```
apps/desktop/electron/   # 主进程：main、preload、ipc、window、services（见 apps/desktop/electron/README.md）
apps/desktop/src/api/    # 渲染端 IPC 封装（见该目录 README）
apps/desktop/src/hooks/  # 渲染端 Hook：editor | preview | reader | workspace | agent（见 README）
apps/desktop/src/lib/    # 渲染端纯逻辑：同上五域；根上仅 utils.ts（见 README）
apps/desktop/src/stores/ # Zustand（见 README）
apps/desktop/src/components/  # ui | editor | preview | reader | layout | shared | agent | markdown（见 README）
apps/desktop/src/providers/   # Query / Theme（见 README）
apps/desktop/src/styles/      # 全局与阅读器 CSS（见 README）
apps/desktop/e2e/        # Playwright E2E（见该目录 README）
apps/desktop/resources/  # 图标等构建资源（`icon.png`/`icon.ico`）
apps/desktop/electron.vite.config.ts | electron-builder.yml | playwright.config.ts  # 三配置已搬入 apps/desktop/，根命令经 --config 引用
packages/        # 八个本地 `@montree/*` workspace 包：contracts / reader-core / annotations / pdf / ocr-core / web-doc / workspace-core / remote-server
scripts/ | third-party/  # 留守根（含手搓 JSON-RPC 教学归档，三无隔离，禁被正式 import）
out/             # 留守根：构建输出（main / preload / renderer）；release/ 亦落根
.plan/           # 可选的本地计划目录（已 gitignore，不提交；当前检出可不存在）
.cursor/rules/   # Agent 强制细则
```

渲染进程总览：[`apps/desktop/src/README.md`](./apps/desktop/src/README.md)。主进程：[`apps/desktop/electron/README.md`](./apps/desktop/electron/README.md)。

ACP（阶段 A/B/C）：协议与客户端底层纯逻辑已独立至 `@yitom/acp-client`（传输/认证/会话/多运行时适配/MCP）；主进程 `apps/desktop/electron/services/acp/` 留守接入桥接 + `apps/desktop/src/api/acp-api.ts` + `AgentPanel`；协议 v1，默认 `codex-acp`。  
UI：**壳自研、皮复用**（shadcn + 可选开源消息渲染）；认证：**复用 `~/.codex` / ACP authMethods**（对齐 VS Code / Zed）。细则见本地 `.plan/`（若有）。

Montree 桌面与阅读器专属契约、阅读器核心与标注纯逻辑位于本仓本地包 `@montree/contracts`、`@montree/reader-core`、`@montree/annotations`；通用聊天与 ACP 基础契约由外部 montree-chat 仓库维护，使用 `@yitom/contracts`、`@yitom/chat-core`、`@yitom/chat-ui`、`@yitom/chat-session`；ACP 客户端使用 `@yitom/acp-client`。版本以根 `package.json` 与 `bun.lock` 为准。

路径别名：`@/` → `apps/desktop/src/`，本地八个 `@montree/*` 包按构建与 TypeScript 配置解析至各自 `src/index.ts`（渲染端仅开放所需包），`@foliate` → `third-party/foliate-js`。`@yitom/*` 经正常包解析加载；旧 `@shared/` 禁用。

**子目录 README**：`apps/desktop/src/`、`apps/desktop/electron/` 及其子目录等凡有 `README.md` 的目录，增删文件或改文件名后必须同步更新其中的列表与路径引用（叶目录若写「见上级 README」，则改上级清单）。`acp/mcp/` 等更底层实现以代码与上级 README 为准，不必层层铺文档。避免文档与目录脱节。

## Electron / IPC

- **main**：窗口、菜单、dialog、fs  
- **preload**：`contextBridge`  
- **renderer**：禁止 Node / `@electron/remote`

```typescript
webPreferences: {
  preload: path.join(__dirname, '../preload/preload.cjs'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true, // 沙盒开启；preload 须为 CJS（见 apps/desktop/electron.vite.config.ts）
}
```

新增能力顺序：外部包 `@yitom/contracts`（共享类型/错误；桌面专用契约放 `apps/desktop/contracts/`） → `apps/desktop/electron/services` → `ipc/register-handlers` → `electron-api.types`（已迁 contracts） → `preload` → `apps/desktop/src/api` → hooks。

有返回值的 IPC 一律 `Result<T, AppError>`；用户取消用 `CANCELLED`（不弹错误）。

## 状态管理

| 类型 | 工具 |
|------|------|
| IPC / 服务端数据 | TanStack Query（`apps/desktop/src/api/query-keys.ts`） |
| 本地 UI 偏好 | Zustand + persist |
| 阅读器导航 | `reader-navigation-store`（详见 rule） |
| 编辑器正文 / dirty | `useState` |

Zustand selector 返回对象时必须 `useShallow`：见 `.cursor/rules/zustand-selectors.mdc`。  
阅读器侧栏 vs 底栏粒度：见 `.cursor/rules/reader-navigation.mdc`。

## UI / 代码风格

- 函数组件；组件 `PascalCase.tsx`，Hook `use*.ts`
- shadcn 组件落在 `apps/desktop/src/components/ui/`；用 `cn()`；勿改 ui 核心逻辑
- 严格 TypeScript；`async/await`；注释只写非显而易见逻辑

## Git 与 Agent

- **作者身份 / Attribution**：`.cursor/rules/git-identity.mdc`（`yitom486@gmail.com`）
- Message：`type: 中文描述`（feat / fix / docs / chore…）
- **发版**：`bun run release`（默认 patch 自动 +1）→ `bun run release:push` 推送 tag；细节见 README「发布版本」
- 最小改动；不擅自引入冲突技术栈；不擅自 commit；不提交密钥
- 任务进度可写本地 `.plan/`（不提交）；状态标记见该目录 README
- 改动带 README 的目录时，同步更新该 README 的文件引用（见上方「子目录 README」）

## pstack 路由

[pstack](https://github.com/backnotprop/pstack) 是给 Cursor / Claude / Pi 等 Agent 用的工程纪律包（入口多为 `/poteto-mode`），不是应用依赖。额度优先：默认走 **Fast Path**，严禁对不够格的任务加载 pstack 重型工作流。

### 安装边界

- **本机全局**：`reframe`、`sharpen` 等不绑定本仓库的思维技能，以及完整 pstack 插件（Cursor 中 `/add-plugin pstack`，或 `npx skills add backnotprop/pstack`）。
- **本仓库只放项目级内容**：本路由，以及同一份验证技能的两个副本：[`.cursor/skills/verify-montree/`](./.cursor/skills/verify-montree/SKILL.md) 与 [`.agents/skills/verify-montree/`](./.agents/skills/verify-montree/SKILL.md)（贴合本仓库测试命令；已设 `disable-model-invocation: true`，须显式加载，供不同 agent 哨查找）。
- **不要把 pstack 技能树全量提交进仓库。** 全量安装会在每轮对话预加载技能 name / description，形成固定额度开销，且部分技能描述较强势，可能盖过本文件的路由。若在仓库中放置少量项目级技能，须在 frontmatter 设置 `disable-model-invocation: true`，禁止模型自动调用，只由本路由或用户显式指令触发。

### Fast Path（直接执行，不触发 pstack）

- 单文件或单组件局部修改
- 文案、样式微调
- 已有测试兜着的单点修复
- 范围清楚、无歧义的小功能增量
- 文档与注释、依赖小版本升级

改完跑对应单测即可。类型检查和 lint 不能代替行为证明，但 Fast Path 不必拉起 pstack。

### Deep Path（按需启用 pstack）

仅在满足以下**任一**条件时启用：

1. 需求边界不清，或要做架构选型——先用本机的 `reframe` / `sharpen` 对齐，确认后再写代码
2. 跨模块重构，或触及核心协议、状态机、并发、缓存、数据形状等改错了很难一眼看出来的逻辑
3. 根因不明的排查——须先复现并给出运行证据，再改
4. 需要「结构变、行为不变」：先用特征测试、快照或等价检查钉住当前行为，再用真实产物证明（类型检查和 lint 不算证明）。证明时显式加载 `.cursor/skills/verify-montree/` 或 `.agents/skills/verify-montree/`（同一份技能的两个副本，供不同 agent 哨查找），按其命令收集证据
5. 用户显式要求启用 pstack 或某个 pstack 指令

启用后遵循其纪律：先钉行为再动结构；先做减法再搬迁；同一波迁移所有调用方并删除旧 API；diff 若没有降低阅读负担则回退。

### 升级规则（先询问，再花额度）

Fast Path 进行中，若出现以下迹象，**立即停止继续试错**，向用户说明原因并询问是否切入 Deep Path，**未经同意不得自行启用 pstack**：

- 已按原判断修过，问题仍在，且原因不再是实现细节，而是诊断或范围估错
- 为完成原目标，改动已经跨出原模块，进入核心协议、状态机或多模块调用关系
- 无法复现，或缺少运行证据却还在猜测

不要仅因「改动文件数超过某一数目」或「第一次没改对」就自动升级。日常改动仍以本文件和 `.cursor/rules/` 为准。

## 计划

- 准则与架构 → 本文件 + `.cursor/rules/`
- **Generative UI v2 宿主侧优化方案（已随 `@yitom/*@0.4.1` 完成落地）** → [`docs/internal/gen-ui-v2-host-plan.md`](./docs/internal/gen-ui-v2-host-plan.md)（已完成 `@yitom/*@0.4.1` 升级、`SvgVisual`/`Card` Markdown 降级导出、`document-tools.ts` 接入 `buildGenUiInlinePrompt` 黄金范例与 `chrome`/`initialHeight` 透传、开启 GenUI 时隐藏顶层冗余 `montree_generate_diagram`、去百分比配额单一正交路由、明暗主题 `--chart-1..5` 与无壳 iframe CSS 及 E2E 回归；SDK 侧 Phases 1–3 单一真相源见 `montree-chat/docs/gen-ui-v2-plan.md`）
- 可执行清单 → 本地 `.plan/*.md`（gitignore，勿提交）
- 不擅自新建计划文件；优先追加现有路线图
- 执行总序 → `.plan/00-roadmap.md`：UI 联动先行，落库紧随，库能力收尾；
  全部完成并合并回 `master` 后，按该文件末尾「完成后删除」清理计划文档

