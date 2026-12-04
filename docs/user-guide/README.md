# Montree 用户指南

欢迎使用 **Montree（山木）**——一款本地优先的桌面深度阅读与写作工作台，支持全格式电子书/文档阅读、主副双屏对照写作，并可零配置复用你本机已有的 **Codex（ChatGPT）**、**Claude Code**、**OpenCode**、**Antigravity** 等 AI 订阅进行上下文伴读。

> **说明**：本目录（`docs/user-guide/`）全部采用标准 Markdown 与相对链接组织，既可在 GitHub / Montree 内直接阅读，也可直接同步到个人网站作为产品官方文档。

## 目录导航

| 章节 | 主题 | 适合解决什么问题 |
|---|---|---|
| [01 · 安装与工作区目录指引](./01-install-and-workspace.md) | 下载、安装、零 Bun 说明、推荐本地目录规划 | 第一次安装、怎么整理文件夹、数据存在哪、如何跨设备同步 |
| [02 · 深度阅读、在线文档与阅读馆](./02-reading-and-library.md) | PDF/OCR、EPUB/MOBI、原网页双模态、阅读馆、批注卡片 | 读电子书与扫描 PDF、绕过网页验证伴读、每天刷资讯挑文章 |
| [03 · 主副双屏写作、Typst 与 Office](./03-writing-and-dual-pane.md) | Markdown、主副双屏、Typst 随包排版、Word/Excel/PPT | 左读右写对照记笔记、公式/图表、论文排版与 Office 编辑 |
| [04 · AI 伴读接入与控制面](./04-ai-companion-setup.md) | 零额外费用复用本机 CLI、模式/Fast/Plan、额度胶囊、MCP 2.0 | 怎么连上 Codex / Claude、底栏选项含义、额度怎么看、安全边界 |
| [05 · AI 高价值使用场景与实战 Prompt](./05-ai-workflows-and-scenarios.md) | 8 大典型伴读与创作工作流（附可直接复制的 Prompt） | 真正发挥「看懂页面 + 改文档 + 画图解」的实战玩法 |
| [06 · 终端、WSL 远端、快捷键与 FAQ](./06-workspace-shortcuts-and-faq.md) | 内置终端、WSL 工作区、快捷键速查与常见排障 | 效率提速、代理配置、macOS 首次打开提示与排障 |

## 3 分钟最短上手路径

1. **安装应用**：从 [GitHub Releases](https://github.com/yitom486/montree/releases) 下载对应平台安装包（无需安装 Bun）。
2. **建一个知识目录**：在硬盘创建一个 `Montree/` 文件夹，按 [推荐目录结构](./01-install-and-workspace.md#3-推荐的本地工作区目录结构) 放进几份 PDF 和 Markdown 笔记，并在 Montree 中打开。
3. **开启双屏与 AI 伴读**：
   - 点开一本书或一篇在线文档，在文件树右键任意 `.md` 笔记选择 **「在副屏打开」**（或按 `Ctrl+\`）；
   - 点击顶栏右上角 ✨ **AI 伴读**，选择本机已登录的 **ChatGPT 原生** 或 **Claude**，直接让 AI 帮你梳理当前页要点或画一张结构图。
