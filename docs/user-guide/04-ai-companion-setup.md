# 04 · AI 伴读接入、控制面与额度监控

Montree 的 AI 伴读采用 **BYO-Agent（Bring Your Own Agent）** 理念：不额外向你售卖 AI 订阅，也不把文档传给第三方中转服务器，而是直接驱动你本机已安装、已登录的官方 CLI 或兼容模型。

---

## 1. 支持的 Agent 运行时与接入方式

打开右侧 ✨ **AI 伴读**（快捷键 `Ctrl+Shift+A`）或进入「设置 → AI 与 Agent」，Montree 会自动探测本机已安装与已登录的运行时，并按可用状态分组展示：

| 运行时 | 连接方式 | 是否需要 Bun | 认证 / 订阅复用方式 |
|---|---|---|---|
| **ChatGPT 原生（推荐）** | 直连本机 `codex app-server` | **不需要** | 复用 `codex login`（ChatGPT Plus / Pro / Team）或自定义 API Key |
| **Claude（推荐）** | 内置官方 Claude Agent SDK 驱动本机 `claude` CLI | **不需要** | 复用 `claude login`（Claude Pro / Max）或 `ANTHROPIC_API_KEY` |
| **Antigravity** | 直连本机 `agy acp` | **不需要** | 复用 `agy acp --login` 本机登录态 |
| **OpenCode** | 本机 `opencode` CLI | **不需要** | 复用 OpenCode 本地配置与订阅 |
| **Gemini CLI / Cursor / Copilot** | 本机对应 CLI | **不需要** | 复用各自官方 CLI 本地登录态 |
| **ChatGPT 桥接（`codex-acp`）** | `bunx` 启动 ACP 桥接（兼容兜底） | 需要 `bunx` | 同 Codex 登录态 |
| **DeepSeek（`dsh`）** | `bunx @deepseek-ai/dsh --profile acp` | 需要 `bunx` | 配置 `DEEPSEEK_API_KEY` |

### 30 秒完成接入示例
- **用 ChatGPT 订阅**：本机装好 OpenAI Codex CLI 并在终端执行一次 `codex login`，回到 Montree 选中 **ChatGPT 原生** 即可直连。
- **用 Claude 订阅**：本机装好 Claude Code CLI 并在终端执行一次 `claude login`，回到 Montree 选中 **Claude** 即可直连。
- **使用代理**：如需通过本地代理访问模型，可在「设置 → AI 与 Agent」配置 HTTP / SOCKS 代理，Montree 会自动透传给 Agent 进程与配额探测。

---

## 2. 聊天底栏控制项与会话操作

原生直连运行时已开放完整的控制能力，无需切回终端改配置文件：

- **模型（Model）与思考深度（Reasoning Effort / Thinking）**：按当前模型支持的能力动态展示；切换模型时会自动对账思考档位与速度档，避免无效参数报错。
- **权限 / 沙盒模式（Mode）**：
  - **ChatGPT 原生**：`Read Only`（只读询问）/ `Auto`（工作区可写 + 按需审批）/ `Full Access`（完全信任）
  - **Claude**：`Default`（默认询问）/ `Accept Edits`（自动同意编辑文件）/ `Plan`（只读规划）/ `Full Access`（跳过审批）
- **Fast 极速模式**：当所选模型支持速度档（如 GPT-5.4 的 Fast / Priority tier）时，输入栏直接出现 `Fast` 开关，一键切换响应速度。
- **协作模式（Code / Plan）**：在更多配置中可切入 `Plan` 模式，让 Agent 先输出完整执行计划，确认后再动手。
- **高阶会话控制**（按运行时能力自动开放）：
  - **轮中纠偏（Steer）**：AI 正在生成或执行工具时直接输入补充指令，中途纠偏无需打断重来；
  - **上下文压缩（Compact）**：长对话接近上下文上限时一键压缩；
  - **分支（Fork）与回退（Rewind）**：从某个节点分叉探索不同思路，或回退上一轮修改。

---

## 3. 顶栏统一额度胶囊

当你连接支持实时用量探测的运行时（如 **ChatGPT 原生 / 桥接**、**Claude**、**OpenCode / OpenCode Go**、**Antigravity**）时，Agent 面板顶栏会自动展示一枚紧凑的**额度胶囊**：

- **默认极简显示**：正常状态下自动挑选**最早到期重置**的窗口显示（例如 `5h 82%`），不占用顶栏宽度；
- **低额度自动预警**：当任意窗口剩余 `≤ 15%`（包含 5 小时、周额度或月额度）时，自动切换为高亮告警样式提醒你最紧张的窗口；
- **悬停查看全貌**：鼠标悬停在胶囊上会展开详情卡片，完整列出所有配额池与时间窗口（5 小时 / 7 天周额度 / 月额度 / Credits）、进度条、**可读倒计时与精确重置时刻**（如 `2小时15分后重置 (01:25)`、`3天3小时后重置 (12/07 03:15)`），点击胶囊可立即手动刷新。
- **静默降噪**：按量 API Key 或未提供官方配额接口的运行时会自动隐藏胶囊，不打扰视线。

---

## 4. MCP 2.0、Code Mode 与数据安全边界

为什么 Montree 里的 AI 不像普通侧边栏聊天框那样“瞎猜”，而是能真正看懂你的页面？因为 Montree 内置了符合 **MCP 2.0** 规范的文档工具服务器，并在连接 Agent 时自动挂载：

- **高频读取零延迟直调**：
  - `montree_read`：直接读取当前文档正文、章节结构、PDF 页码或阅读馆文章列表；
  - `montree_get_selection`：精确获取你在电子书、Markdown、PDF 甚至原网页里划中的原文；
  - `montree_capture_viewport`：截取当前主阅读区/阅读馆视口画面（不含侧栏隐私），让多模态模型直接看懂页面排版、图表与论文公式；
- **Code Mode（PTC 分层发现）**：低频只读工具、实时文档资源（`montree://document/*`）与排版指南封装在 `montree_codemode` 沙箱中按需检索，大幅减少工具定义占用的上下文 Token；
- **写入严格受控，主权永远在你手里**：
  - 所有针对 Markdown / Typst / Word / PPT 的文档修改提议，都会先进入**可视化逐句审阅界面（Diff 审阅条）**，逐条点击「采纳 / 拒绝」后才会真正改动内容；
  - 涉及终端命令执行、工作区外文件访问或权限提升时，均会弹出明确审批卡片。

---

## 5. 生成式交互 UI 与独立划词翻译

- **生成式 UI（默认开启）**：可在聊天面板右上角 `⋯` 菜单或「设置 → AI 与 Agent」中随时热切换，无需重启会话。关闭后恢复纯文本回答并节省工具 Schema Token（仍保留章节对比、引文导览、阅读测验与 SVG 图解预设）。启用后支持多种呈现方式：
  1. **正文内联流式交互卡片（```` ```gen-ui ```` JSONL）**：Agent 在回复正文中逐行流式输出声明式 UI，零工具往返即可边生成边渲染，内置 25 种交互组件、本地 `0ms` 联动计算（`computed`/`visibleWhen`）以及 **复制 Markdown / 插入当前文档 / 存为知识卡片** 按钮；
  2. **工具渲染与原地更新（`montree_render_ui` / `montree_patch_ui`）**：先校验 Schema 再渲染可复用的声明式卡片，且可通过 `montree_patch_ui` 在后续轮次原地局部更新任意已有卡片（同样支持操作状态自动回传给模型上下文）；
  3. **离线交互微应用（`react-artifact` / `html-artifact`）**：适合自定义动画推演、可视化沙箱或独立迷你工具的单文件离线 iframe 沙箱，支持与 Agent 双向回传状态；
  4. **阅读预设与参数化图解**：原句章节对比卡、引文导览卡、互动阅读测验以及 9 类 SVG 图解（流程图 / 时序图 / 架构图 / 思维导图 / 泳道图 / 时间线 / 鱼骨图 / 循环图 / ER 图）。
- **独立划词翻译（单轮流式输出）**：可在「设置 → AI 与 Agent」单独指定翻译专用 Agent、轻量模型与思考档，与主聊天互不干扰；划选正文触发翻译后，在同一轮回复中流式出译文并渐进补充源语言、关键短语与专有名词解读，支持一键存为阅读批注。

---

下一步：[05 · AI 高价值使用场景与实战 Prompt →](./05-ai-workflows-and-scenarios.md)
