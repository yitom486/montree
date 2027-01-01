<div align="center">

<img src="./apps/desktop/resources/icon.png" alt="Montree Logo" width="96" height="96" />

# Montree（山木）

**本地优先的深度阅读与写作工作台 — 复用你已有的 Codex / Claude 等订阅，让 AI 真正看懂你正在读的每一页。**  
*Read Deeply. Write Side-by-Side. Bring Your Own Agent.*

[![Release](https://img.shields.io/github/v/release/yitom486/montree?color=3b82f6&label=Release)](https://github.com/yitom486/montree/releases)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64%20%7C%20macOS%20Apple%20Silicon%20%7C%20Linux%20x64-blue)](https://github.com/yitom486/montree/releases)
[![License](https://img.shields.io/badge/License-MIT-emerald)](./LICENSE)

[用户指南](./docs/user-guide/README.md) • [安装与目录指引](./docs/user-guide/01-install-and-workspace.md) • [AI 伴读与实战场景](./docs/user-guide/05-ai-workflows-and-scenarios.md) • [下载最新版](https://github.com/yitom486/montree/releases) • [更新日志](./CHANGELOG.md)

</div>

---

## 🌲 为什么做 Montree？

> 庄子行于山中，见大木，枝叶盛茂，伐木者止其旁而不取也。——《庄子·内篇·山木》

今天的数字阅读与写作常被割裂在四五个软件里：浏览器看技术文档、阅读器啃 PDF/EPUB、笔记软件写 Markdown、再不断复制粘贴给 AI 聊天框——还要为每一个工具单独付一份 AI 会员费，把资料上传到别人的云端。

**Montree（山木）** 把这条链路收拢进一个**100% 本地优先**的桌面工作台：
- **所有文件留在本地硬盘**：Markdown、PDF、EPUB、Typst、Office 与批注数据完全归你所有，天然兼容 Git / Syncthing / iCloud；
- **复用你已有的 AI 订阅（BYO-Agent）**：直接驱动本机已登录的 **Codex（ChatGPT）**、**Claude Code**、**OpenCode**、**Antigravity**、**Gemini** 等 CLI，**无需再交一份 AI 阅读器月费，也无需安装 Bun**；
- **从阅读到成稿无缝闭环**：左边精读 PDF / 书籍 / 原网页，右边一键开启双屏写笔记，AI 通过 MCP 2.0 实时感知你的阅读上下文、选区与视口截图，并给出可逐句审阅的修改建议。

---

## ✨ 核心亮点

### 📚 1. 全格式深度阅读 + 阅读馆 + 原网页双模态
- **本地书刊全支持**：流畅阅读 **PDF**（结构化抽取 + 按需离线 OCR 识别扫描件）、**EPUB / MOBI / AZW3**、HTML 与图片，支持精准锚定的高亮、批注、卡片流与全书札记。
- **在线文档「阅读 | 原网页」双模态**：粘贴任意网页即可提取干净正文与目录大纲；遇到需登录或 Cloudflare 人机验证的站点，一键切入**原网页模式**正常浏览、登录并支持**一键提取回流精读**，两种模式均支持 AI 伴读。
- **内置阅读馆**：聚合 AI 前沿（OpenAI / Claude / DeepSeek / DeepMind / GitHub AI / Import AI 等）、技术博客（GitHub 工程 / Lobsters / Hacker News 等）、书架、稍后阅读与**外部资源槽位**；支持让 AI 直接通读当前列表帮你挑出最值得精读的文章。

### ✍️ 2. 主副双屏对照 + Markdown / Typst / Office 全能写作
- **主副双屏对照**：顶栏右侧 VS Code 风格分栏图标（悬停显示「双屏」，快捷键 `Ctrl+\`）或文件树右键 **「在副屏打开」**，轻松实现「左读 PDF / 网页、右写 Markdown 笔记」；支持副屏独立保存、编辑/预览切换、一键新建伴读笔记与主副屏互换。
- **沉浸式 Markdown**：默认所见即所得，支持源码双栏、`KaTeX` 公式、`Mermaid` 架构图、脚注、双向链接与 PDF / HTML 导出。
- **开箱即用 Typst 排版**：随包内置 Tinymist（支持实时分页预览、语言补全与 PDF 导出），写论文、简历与技术报告零额外配置。
- **Office 与数据文档**：内置 Word（`.docx`）、电子表格（`.xlsx` / `.csv`）、演示文稿（`.pptx` 高保真画布与全屏放映）、JSON 树与日志流预览/编辑。

### 🤖 3. 真正看懂现场的上下文 AI 伴读（零强制 Bun 依赖）
- **零配置直连主流本机 Agent**：自动探测本机已安装与登录的 CLI，优先使用 **ChatGPT 原生（`codex app-server`）** 与 **Claude（内置官方 Claude Agent SDK）**，同时支持 Antigravity、OpenCode、Gemini、Cursor、Copilot 等。**普通用户使用离线功能与主流原生 AI 均不需要安装 Bun**（仅选用少数 ACP 桥接兜底运行时才需 `bunx`）。
- **完整控制面与额度可视化**：底栏直接切换模型、思考深度、权限/沙盒模式（`Read Only` / `Auto` / `Full Access`）、`Fast` 速度档与 `Plan` 协作模式；顶栏提供**通用额度胶囊**，默认显示最早重置的窗口，悬停展开 5 小时 / 周 / 月多窗口倒计时与重置时刻。
- **MCP 2.0 + 默认开启生成式交互 UI + 逐句审阅**：AI 可按需读取当前文档结构、选区、目录大纲、阅读馆列表及视口截图，并在回复中默认流式渲染**可交互声明式卡片**（支持本地 `0ms` 联动计算、后续轮次原地增量更新、一键复制/插入笔记/存为知识卡片）以及 **React/HTML 离线微应用、SVG 图解、思维导图与章节对比卡**；所有文档修改均进入**审阅模式**，必须经你确认后才会写入。

### 💻 4. 开发者友好的本地与远端工作区
- **内置交互终端**：按 `` Ctrl+` `` 随时呼出多标签终端（Windows PowerShell / CMD / Git Bash，macOS / Linux Shell，WSL 自动匹配发行版 Bash）。
- **WSL / 远端工作区**：在 Windows 上直接连接 WSL 发行版或远端目录，工作区文件、终端与 Agent 保持同一环境上下文。

---

## 🚀 快速开始

### 1. 下载安装
前往 **[GitHub Releases](https://github.com/yitom486/montree/releases)** 下载对应平台的安装包：

| 平台 | 推荐安装包 | 说明 |
|---|---|---|
| **Windows (x64)** | `Montree-Setup-*.exe` | NSIS 安装程序，支持应用内静默自动更新 |
| **macOS (Apple Silicon)** | `Montree-*-arm64.dmg` | 仅支持 M 系列芯片（暂不提供 Intel x64 构建），支持自动更新 |
| **Linux (x64)** | `Montree-*.AppImage` / `montree_*_amd64.deb` | 两者均支持应用内更新（`.deb` 通过系统提权原地升级） |

### 2. 打开本地工作区 & 开启 AI 伴读（无需 Bun）
1. 首次打开 Montree 后，选择一个本地目录作为你的知识工作区（推荐目录规划见 [安装与工作区目录指引](./docs/user-guide/01-install-and-workspace.md)）。
2. 如需开启 AI 伴读，只要本机已安装并登录任意主流 Agent CLI（例如 `codex login` 或 `claude login`），点右上角 ✨ **AI 伴读** 即可自动识别并直接连接，**无需额外安装 Bun，也无需重复购买 API Key**。

> 完整图文流程、推荐文件夹组织方式与 8 大 AI 实战场景（附 Prompt 模板），请阅读 **[用户指南](./docs/user-guide/README.md)**。

---

## 📖 文档导航

产品文档已按「用户指南」与「工程文档」拆分为独立目录，便于直接阅读或挂载至文档站：

- **[用户指南总览（`docs/user-guide/`）](./docs/user-guide/README.md)**
  - [01 · 安装、平台说明与工作区目录指引](./docs/user-guide/01-install-and-workspace.md)
  - [02 · 深度阅读、在线文档双模态与阅读馆](./docs/user-guide/02-reading-and-library.md)
  - [03 · 主副双屏写作、Typst 与 Office 协同](./docs/user-guide/03-writing-and-dual-pane.md)
  - [04 · AI 伴读接入、控制面与额度监控](./docs/user-guide/04-ai-companion-setup.md)
  - [05 · AI 高价值使用场景与实战 Prompt](./docs/user-guide/05-ai-workflows-and-scenarios.md)
  - [06 · 终端、WSL 远端工作区、快捷键与 FAQ](./docs/user-guide/06-workspace-shortcuts-and-faq.md)
- **[文档总索引（`docs/`）](./docs/README.md)**（含 MCP 协议说明与工程归档）

---

## 🛠️ 本地开发与从源码构建

> 仅开发者从源码构建 Montree 时需要 **[Bun](https://bun.sh)**（包管理与构建，禁用 npm / yarn / pnpm）以及 **Node.js 24**（见 `.node-version`，用于单测与原生模块兼容）。普通下载安装版用户**不需要**安装 Bun 或 Node.js。

```bash
# 1. 克隆仓库（含阅读器子模块）
git clone --recurse-submodules https://github.com/yitom486/montree.git
cd montree

# 2. 安装依赖
bun install

# 3. 首次准备当前平台的 Typst (Tinymist) 运行时并启动开发模式
bun run prepare:typst
bun run dev

# 4. 校验与构建打包
bun run typecheck && bun run lint:docs && bun run lint:deps
bun run test
bun run build
bun run pack:win    # Windows x64
bun run pack:mac    # macOS arm64
bun run pack:linux  # Linux x64
```

### 仓库结构与外部包说明
- 本仓 `packages/` 包含五个本地 workspace 包：`@montree/pdf`、`@montree/ocr-core`、`@montree/web-doc`、`@montree/workspace-core` 与 `@montree/remote-server`。
- 通用契约、阅读器、标注、聊天与 ACP 客户端由外部已发布的 `@yitom/contracts`、`@yitom/reader-core`、`@yitom/annotations`、`@yitom/chat-core`、`@yitom/chat-ui`、`@yitom/chat-session` 与 `@yitom/acp-client` 提供（版本以 `package.json` 与 `bun.lock` 为准）。
- 架构细则见 [AGENTS.md](./AGENTS.md)、[渲染进程说明](./apps/desktop/src/README.md) 与 [主进程说明](./apps/desktop/electron/README.md)。
- 开发模式自动应用 [React DOM 19.2.8 兼容补丁](./patches/react-dom@19.2.8.patch)（规避开发版性能日志访问沙盒 iframe 触发 `SecurityError` 的上游问题 [React #36430](https://github.com/react/react/issues/36430)）。

本仓通过 Bun 的 `patchedDependencies` 将 [GenUI 数据兼容与示例](./patches/yitom-genui-core@0.2.0.patch) 和 [GenUI 响应式布局与主题](./patches/yitom-genui-react@0.2.0.patch) 应用到 `@yitom/genui-core` 和 `@yitom/genui-react` 0.2.0。升级到包含这些修复的正式版时，移除对应补丁并复测 `agent-generative-ui.spec.ts`。

---

## 📜 许可证

本项目基于 [MIT License](./LICENSE) 开源。第三方组件与资源许可见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

*山木自寇也，膏火自煎也。愿 Montree 成为陪伴你静心阅读与创作的那方净土。*
