# 01 · 安装、依赖说明与工作区目录指引

## 1. 下载与安装

前往 **[GitHub Releases](https://github.com/yitom486/montree/releases)** 下载对应平台的最新安装包：

| 平台 | 架构支持 | 推荐安装包 | 自动更新 |
|---|---|---|---|
| **Windows** | x64 | `Montree-Setup-<版本>.exe` | 支持应用内静默下载与原地重启更新 |
| **macOS** | Apple Silicon（M1/M2/M3/M4+） | `Montree-<版本>-arm64.dmg` | 支持应用内下载与重启更新 |
| **Linux** | x64 | `Montree-<版本>.AppImage` 或 `montree_<版本>_amd64.deb` | 两者均支持应用内更新（`.deb` 经系统授权原地升级） |

> **macOS 提示**：目前仅提供 Apple Silicon（`arm64`）原生构建，暂不提供 Intel（`x64`）安装包。若首次打开遇到系统未签名拦截提示，可在「系统设置 → 隐私与安全性」中允许打开，或在终端执行：
> ```bash
> xattr -dr com.apple.quarantine /Applications/Montree.app
> ```

---

## 2. 是否还需要安装 Bun？

**不需要！** 现版本已取消对普通用户的 Bun 强制依赖：

| 使用场景 | 是否需要 Bun | 实际依赖 |
|---|---|---|
| 离线阅读（PDF / EPUB / MOBI / AZW3 / HTML / 图片） | **不需要** | 零外部依赖，开箱即用 |
| 写作与排版（Markdown / Typst / Word / Excel / PPT） | **不需要** | Typst 引擎（Tinymist）已随包内置 |
| 主流原生 AI 伴读（**ChatGPT 原生**、**Claude**、**Antigravity**、**OpenCode**、**Gemini** 等） | **不需要** | 只需本机装好对应厂商 CLI（如 `codex` / `claude`）并登录即可 |
| 可选 ACP 桥接兜底运行时（如 `ChatGPT 桥接 (codex-acp)`、`DeepSeek (dsh)`） | 需要 `bunx` | 仅在主动切换这些桥接项时按需使用 |
| 开发者从源码编译 Montree | 需要 Bun + Node 24 | 仅贡献代码/自行打包时需要 |

---

## 3. 推荐的本地工作区目录结构

Montree 遵循**100% 本地优先**原则：你的工作区就是一个普通的本地文件夹，Montree 不会把你的文章锁进私有数据库，也不要求特定目录名。

为了在日常使用 **快速打开（`Ctrl+P`）**、**主副双屏对照**、**双向链接** 和 **外部资源自动下载** 时体验最顺手，推荐在本地创建一个根工作区（例如 `~/Montree` 或 `D:\Montree`），按如下方式组织：

```text
Montree/
├── 00-inbox/          # 临时灵感、剪藏与未整理笔记
├── 01-books/          # 长期精读的电子书（EPUB / MOBI / AZW3 / PDF）
├── 02-papers/         # 论文与技术白皮书（PDF，可按主题建子目录）
├── 03-notes/          # 读书笔记、伴读提纲（推荐配合「右键 → 在副屏打开」）
├── 04-writing/        # 正式输出的博客、技术文章（Markdown）与论文/报告（Typst .typ）
├── assets/            # 粘贴截图、导出的图解图片与共享素材
└── Downloads/         # 在阅读馆「外部资源」中下载的 PDF/电子书会自动优先落在此目录
```

### 为什么推荐这套目录？
1. **双屏工作流极顺手**：左边在 `01-books/` 或 `02-papers/` 翻书看论文，右边在 `03-notes/` 右键打开对应的 `.md` 笔记，左右互不打扰。
2. **外部下载自动入库**：当你配置好工作区后，在阅读馆的「外部资源」浏览窗下载 PDF 或电子书，Montree 会优先保存到当前工作区的 `Downloads/` 目录，并支持下载完成后直接打开阅读。
3. **跨设备同步极简单**：整个 `Montree/` 文件夹可直接接入 **Git**、**Syncthing**、**OneDrive**、**iCloud Drive** 或 **坚果云**——纯文本与标准文件，随时可备份可迁移。
4. **多工作区与多窗口**：你完全可以按场景建多个工作区（例如「个人阅读库」和「某个代码仓库」），通过新建窗口同时打开，窗口间的文档状态、AI 会话与 MCP 上下文完全隔离。

---

## 4. Montree 的数据都存在哪里？

Montree 严格区分**「你的文档」**与**「应用运行数据」**：

- **你的文档内容**：全部原样保存在你打开的工作区目录中，不会生成侵入式私有容器文件。
- **应用状态与索引**（位于系统标准 `userData` 目录，可在「设置 → 诊断与调试」或导出备份时查看）：
  - 阅读进度、高亮批注、知识卡片流与全书札记
  - 未保存草稿恢复缓存
  - 在线文档原网页与外部资源槽位的独立登录会话（`persist:web-doc-browser` / `persist:resource-*`）
  - 扫描版 PDF 所需的离线 OCR 运行时（PDFium / ONNX Runtime / 识别模型，**仅在首次触发 OCR 时按需下载**，不占安装包体积）

---

下一步：[02 · 深度阅读、在线文档双模态与阅读馆 →](./02-reading-and-library.md)
