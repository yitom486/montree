# 更新日志

记录 [Montree](README.md) 各版本**主要功能更新**。版本号与 Git tag 对齐。

**发版时**：日常把要点写在 `[未发布]` → 执行 `bun run release`（默认 **patch** 自动 +1）→ 确认后 `bun run release:push` 推送 tag 触发 GitHub Release。不必手算版本号；大改动用 `bun run release -- minor` / `major`。不必罗列每条 commit 或小修复。

## [未发布]

---

## [0.5.26] - 2027-01-02

- **长对话更流畅**。AI 伴读在流式回复时合并连续的文本更新，大型聊天记录改用增量保存，减少反复写入全部历史造成的卡顿。
- **改善渲染进程异常退出后的恢复**。后台会话仍在运行且事件记录完整时，重新加载窗口可以接续回复，修复部分内容丢失、重复或乱序的问题。新增本机退出日志、内存采样和崩溃转储，转储不会自动上传。
- **修复分析表格空白，改善卡片阅读体验**。兼容更多表格数据格式，减少有数据却整列显示为横线的情况。优化阅读分析卡片在窄侧栏、宽画布和明暗主题下的布局，升级至 Chat 0.7.1 和 GenUI 0.2.0。
- **修复 PDF 继续入库偶尔无响应的问题**。文档页数加载完成后才启用入库和重建操作，避免打开文件后立即点击时请求被忽略。

---

## [0.5.25] - 2027-01-02

- 此标签未生成公开安装包。发布检查发现的卡片提示遗漏和 PDF 入库时序问题已随下一补丁版本修复。

---

## [0.5.24] - 2026-12-31

- **AI 伴读卡片支持错误恢复**。生成内容暂时无法解析或数据超限时，修正后保留仍然有效的输入。切换会话后按新会话初始化。
- **阅读历史时更稳定**。展开卡片或用键盘上翻时保留阅读位置，继续提问后仍能查看稍后到达的回复。统一使用 Chat 0.7.0 与 GenUI 0.1.9，移除本地滚动补丁。

---

## [0.5.23] - 2026-12-31

- **AI 伴读支持动态阅读计划**。告诉伴读还剩多少页、每天想读多少页，就能在交互卡片中调整阅读量和周末安排。预计周数在本地更新，展开到宽画布或复制 Markdown 时保留当前选择。
- **阅读报告会标明数据范围**。记录超出上限时，图表区分原始数量和实际展示数量，导出的 Markdown 也会保留提示。计算遇到除零等问题时，卡片会提示检查输入，修正后自动重算。
- **改善聊天与历史卡片兼容性**。升级至 Chat 0.6.0 和 GenUI 0.1.8，支持自动修正部分图表类型和列名，保留旧卡片中的原文证据和改写预览。上翻阅读时，新回合的工具结果和最终回复也会保留。

---

## [0.5.22] - 2026-12-31

- 此标签未生成公开安装包。双屏测试中保存提示遮挡了工具栏，相关功能随下一补丁版本发布。

---

## [0.5.21] - 2026-12-24

- **聊天回复显示更平稳**。升级 montree-chat 五个包至 `0.5.1`。长回复会按接收节奏逐步显示，气泡随正文展开，减少大段空白和滚动跳动。上翻阅读或展开折叠内容时暂停跟随，回到底部后恢复。连续生成图解时，卡片高度变化不会再让新回复消失。
- **改进 Agent 会话恢复和用量统计**。升级 `@yitom/acp-client` 至 `0.4.11`，可识别断线或 Codex 回退后重新发现的 MCP 工具，并区分单步上下文用量与整轮累计消耗。

---

## [0.5.20] - 2026-12-13

- **全运行时「排队 / 插队 / 排队后再插队」、客户端全自动审批、失败工具收拢与缓存单次口径统一**：
  - **全运行时消息排队与插队闭环**：按线程维护内存态待发送队列（`queuedPromptsByThread`），任意运行时在回复进行中均支持排队（非 `inject` 运行时按 `Enter` 或点击「排队发送」，`inject` 运行时按 `Alt+Enter` 或点击「排队发送」）；回合自然结束后按 FIFO 自动出队发送，手动停止或失败时暂停自动出队不丢消息；
  - **跨运行时插队与排队后再插队**：支持原生 `session/steer` 的运行时继续走实时中途注入，非 `inject` 运行时（如 Antigravity / OpenCode / Gemini）支持一键「插队发送」（`Ctrl+Enter`，自动打断当前回合并立即发送）；输入框上方队列条支持对任意已排队消息点击「插队」立即提升执行（失败自动回填队首）、退回编辑、单条移除与一键清空；
  - **全运行时客户端「全自动审批」模式**：Agent 溢出菜单新增「全自动审批（全部工具免确认）」热开关（跨全部运行时即时生效、无需重启，开启瞬间同时自动放行当前挂起的待审批请求，并仍在宿主层保留工作区目录边界与电子书只读沙箱）；开启期间面板顶栏常驻醒目琥珀色「全自动」徽标，点击即可一键关闭；
  - **收拢已过时失败工具卡**：同回合内已有后续工具调用、助手正文或已进入下一轮对话的失败工具不再作为独立红卡长期挂在主时间线上抢占视觉（工作记录折叠副标题仍保留真实失败计数），仅保留待审批、含未处理批注提议或最新末端阻塞的失败项；
  - **统一缓存命中单次请求口径并升级 `@yitom/acp-client@0.4.8`**：同步升级 `@yitom/acp-client@0.4.8`（修复 Claude Native SDK / stream-json 缓存命中累计数口径，并补齐 OpenCode/Codex/Pi 瞬态重试提示、消息边界与音频/Token 规范化），宿主 `acp-bridges.ts` 同步记录流式 `usage_update` 单次缓存命中并与 `used` 一同守卫，不再让回合结束 `PromptResponse.usage` 的多步累计 `cachedReadTokens` / `cachedWriteTokens` 覆写或透出超过当前上下文窗口的失真缓存数字。

---

## [0.5.19] - 2026-12-13

- **升级 `@yitom/acp-client@0.4.7`、`@agentclientprotocol/sdk@2.15.0` 与 `@anthropic-ai/claude-agent-sdk@0.3.346`**：
  - 接入 Pi 原生扩展会话级 MCP 工具与 Code Mode 映射（`0.4.6`）、Antigravity 原生 `/compact` 方言与会话级 `audioPromptSupport` 能力探测（`0.4.7`）；
  - 宿主在建会话、切换会话及切换模型时同步消费 `transportConn.audioInputFor(sessionId)` 刷新 `promptCapabilities.audio`，确保多模态音频输入能力随当前模型实时对齐。

---

## [0.5.18] - 2026-12-13

- **Markdown 衍生文档全面支持（MDX / MDsveX / Markdoc / Quarto / R Markdown）与可扩展组件渲染**：
  - **扩展名与工作区全链路打通**：新增 `.mdx`、`.svx`（MDsveX）、`.mdoc`（Markdoc）、`.qmd`（Quarto）、`.rmd`（R Markdown）以及 `.mkd` / `.mdown` / `.mkdn` 衍生格式识别，统一纳入侧栏文件树、文件打开/保存对话框、本机与远端工作区检索、双向链接解析与底部状态栏方言显示（`MDX` / `Markdoc` / `Quarto` / `R Markdown` / `MDsveX`）；
  - **高频文档组件内置渲染 + 未知组件安全原文兜底**：内置跨生态常用文档组件（`Callout`/`Admonition`/`Aside`/`Note`/`Tip`/`Info`/`Warning`/`Caution`/`Danger`、`Accordion`/`Details`、`Card`/`CardGroup`、`Steps`/`Step`、`Badge`、`Kbd`），并原生兼容 Docusaurus/VitePress/Quarto `:::` 围栏容器、Markdoc `{% tag %}` 标签与 Quarto/R Markdown ```` ```{lang, opts} ```` 代码块头；未内置的 JSX / Markdoc 组件（含未闭合标签与行内组件）自动按原文安全展示，不再被消毒器静默吞掉；MDX 顶层 `import`/`export` 模块声明默认折叠为可展开源码块，`{/* ... */}` 注释自动剥离；
  - **声明式可扩展组件注册表**：提供 `registerMdxComponent` 零 `eval` 注册接口，预览与 HTML/PDF 导出同源渲染，便于后续随时扩充更多自定义渲染组件。

---

## [0.5.17] - 2026-12-11

- **HTML 审阅与保存闭环、上下文水位 M 单位与防溢出、ACP v1 会话管理补全**：
  - **HTML 审阅与保存完整打通**：`EditorWorkspaceMain` 用 `<ProposalReviewLayout>` 包裹 `HtmlViewer`（补齐 AI 修改建议顶栏接受/拒绝与右侧审阅面板，收到新建议且在纯预览模式时自动切分屏对照）；`HtmlViewer` 工具栏新增显式「保存」按钮并在预览 iframe 桥接转发 `Ctrl/Cmd+S`；`useFileOperations` 将 `html` 纳入 `isSourceDocument`，补齐自动保存、草稿恢复与 `.html` 另存为；
  - **上下文水位彻底治理**：统一 `>= 1,000,000` tokens 的 `M` 单位格式化（不再显示 `1048.6k`）；未收到流式 `usage_update` 且 `PromptResponse.usage` 累计 `totalTokens` 超过窗口上限时不再写入假 `100%` 爆红水位；顶栏上下文提示只展示当前单次喂给模型的窗口占用（及费用），彻底避免多步累计值造成干扰；
  - **ACP v1 剩余高价值能力补齐**：接入 `session/set_title`（对话历史内联重命名同步远端并采用服务端规范化标题）、`session/archive` / `session/unarchive`（历史菜单支持归档/取消归档与查看已归档会话）、`auth/status_update`（监听服务端认证失效通知并清理过期配额缓存），以及权限审批桥接透传 `AbortSignal` 响应协议级 `$/cancel_request` 立即取消待审卡片。

- **全智能体上下文压缩、真实窗口水位与能力收窄修复**：
  - 修复标准 ACP 运行时（Antigravity `agy acp` / Codex ACP / Gemini / Claude ACP 等）未实现 `session/compact` RPC 时点击压缩报错的问题：自动从方言配置或服务端 `available_commands_update` 识别 `/compact` / `/compress` 斜杠命令触发压缩并驱动状态条与压缩前后 token 差值提示，且 `-32601` 时自动兜底回落；
  - 修复多工具循环回合结束后 `PromptResponse.usage` 的整轮累计计费 token 覆写流式 `usage_update` 真实上下文水位导致压缩后顶栏仍假爆红 `100%` 的问题（保留最后一次流式水位，仅合并计费明细至 `_meta`）；
  - 新增静默自动压缩感知（同会话流式上下文水位断崖式下降时自动合成 `compaction_update` 提示）及 Claude Native / OpenCode 压缩 `provider_notice` 归一化为标准 `compaction_update` 状态条；
  - 收窄未声明 `session/steer` RPC 的标准 ACP 运行时（如 `agy acp`）的 `steeringMode` 为 `'queue'`，避免中途插话触发 `-32601`。

---

## [0.5.16] - 2026-12-11

- **ACP v1 协议与聊天交互卡片全面补齐（`@yitom/*@0.5.0` + 宿主端闭环接线）**：
  - **可交互计划卡与 Markdown 计划**：`AgentMessageList` 移除只读 `AgentPlanCard` 覆盖，全面启用 `@yitom/chat-ui` 可交互 `ChatPlanCard`（支持单步运行/重试/跳过触发、关联工具与产物跳转、多计划 `planId` 及 ACP v1 `PlanMarkdown` 与可点击计划文件路径）。
  - **多运行时持久提问队列与直选表单体验**：`useAcpElicitationIngest` 改为按 `(runtimeId, sessionId)` 精确路由至归属线程，切换线程或 Agent 运行时不再误取消待回答提问，断连清理严格限定在对应 `runtimeId`，并在顶栏后台徽标与历史会话列表提示「待回答」；`AgentElicitationPanel` 表单单选/多选升级为一步直选控件（保留 WCAG AA 对比度与键盘回车选择，去除二次「确认选择/重新选择」摩擦）。
  - **并发多审批排队**：`permission-slice` 新增按线程分桶的待审批队列（`pendingPermissionQueuesByThread` / `activePermissionIndexByThread`），同线程并发多个权限请求互不覆盖，`AgentPermissionCard` 支持 `< 1/N >` 分页切换与切请求防重解锁。
  - **内嵌活终端、可点击文件定位与终端登录认证（`AuthMethodTerminal`）**：新增窗口级 `acp:v1:read-terminal-output` / `acp:v1:kill-terminal` IPC 与 `AgentEmbeddedTerminal` 实时终端输出视图；`toolLocations`（`path:line`）与 `PlanMarkdown.filePath` 点击直接打开工作区文件并滚动定位到目标行；`initialize` 完整声明 `auth.terminal` / `plan` / `subagents` / `session.notices` / `session.compaction` 能力，`AgentAuthDialog` 支持 `type="terminal"` 认证方式一键拉起内置交互终端执行登录命令。
  - **ACP 标准状态更新、上下文占用告警、消息级分叉/回退、多模态输入与历史分页**：完整消费 `session_info_update`（同步标题与时间）、`notice`、`compaction_update` / `compaction_summary_chunk`（实时压缩状态条）、ACP v1 `subagent_update`（支持 `requires_action` 态与一键跳转子代理会话）及 `ChatRichBlocks`（图片/音频/资源链接/内嵌资源）；顶栏常驻上下文占用百分比与费用提示（≥80% 高亮并支持一键压缩，支持按自定义指令压缩）；`StopReason`（`max_tokens`/`max_turn_requests`/`refusal`）展示友好中文提示与一键「继续生成」；用户气泡支持消息级「从此分支」与「回退至此轮」；历史菜单支持远端会话 `nextCursor`「加载更多」；输入框支持 `audio/*`（`promptCapabilities.audio`）与小文本内嵌资源（`promptCapabilities.embeddedContext`）；同消息多张内联 `gen-ui` 支持 `sharedScope` 0ms 跨卡状态联动。
  - **前台活跃运行时保活防误回收、配额徽章修复与 Linux 显窗兜底**：升级 `@yitom/*` 至 `0.5.0`，多运行时保活池保护当前窗口前台选中运行时不被 30 分钟空闲/LRU 自动回收；修复 `status === 'ok'` 纯用量统计配额徽章误报黄色异常告警的问题；主窗口在 `did-finish-load` 后增加 300ms 兜底显窗，避免 Electron 44 在部分 Linux Wayland/XWayland 环境下因未触发 `ready-to-show` 导致窗口隐身与渲染帧停摆。
  - **ACP v1 真实 Electron E2E 全链路补全与交互巩固**：新增 `agent-acp-v1-interactions.spec.ts`（6 组端到端交互用例，覆盖计划卡与文件跳行、并发多审批排队、跨对话保活提问、内嵌实时终端、控制面状态条/按指令压缩/继续生成/历史分页/消息级回退与分叉、`AuthMethodTerminal` 真实 PTY 执行与同消息 `sharedScope` 联动）；顺手巩固 9 处实测暴露的交互与协议缺陷：自动识别标准 ACP v1 `sessionCapabilities.fork/compact/rewind`、活跃回合线程切回直连复挂不触发 `suppressSettle` 吞回复、终端登录启动后切为非阻塞浮动条不遮挡内置终端、`needs_auth` 回传真实 `runtimeCommand` 且 `AuthMethodTerminal` 按 ACP v1 规范跳过 `authenticate` RPC 直建会话、`terminal/release` 前缓存末尾输出快照、内嵌终端工具卡独立提升与计划卡关联工具自动展开工作记录、`plan_update` `_meta` 字段保真、压缩完成态保留摘要与跨回合保留 `requires_action` 子代理胶囊，以及提问表单校验错误改为 `useLayoutEffect` 同步聚焦避免下一帧 `rAF` 抢走用户键盘焦点。

---

## [0.5.15] - 2026-12-10

- **Generative UI 顶层 MCP 工具面进一步瘦身（隐藏 `montree_render_ui`、按文档类型动态裁剪 `montree_present` Schema）**：
  - 开启通用生成式 UI 且走分层工具目录时，从顶层 `tools/list` 隐藏 `montree_render_ui`（后端 `tools/call` 保持 100% 兼容），并将 35 组件内联 ` ```gen-ui ` 目录、`state` 速查与黄金范例迁至顶层 `montree_patch_ui` 描述中，既保留跨运行时首轮协议注入又消除模型新建卡片时误调重型工具的干扰；
  - `montree_present` 在非阅读器场景（纯对话、Markdown/文本与 Office 编辑）下自动将 Schema 裁剪为纯沙箱 8 字段（`react-artifact` / `html-artifact`），切回电子书/PDF/在线文档时动态恢复阅读预设字段。
- **原网页模式优化：主文档重校验与忽略缓存刷新、手动 DevTools 入口、按页面类型智能默认模式及根首页 HN 过滤**：
  - 打开原网页主文档时自动附带标准 `Cache-Control: no-cache` 重校验头（仅作用于顶层 HTML，保留静态 JS/CSS 磁盘缓存），并将工具栏刷新按钮与 `Ctrl+Shift+R` 升级为 `reloadIgnoringCache()`（保留登录态 Cookie），避免跨重启或切换代理后 SPA 缓存外壳与站点/CDN 会话失步；
  - 在原网页右上角 `...` 菜单新增「打开/关闭网页开发者工具（DevTools）」手动入口（同时保持 MCP/Agent 只读诊断与日志缓存仅对本机回环页开放的安全边界）；
  - 新增「在线网页默认模式」智能路由与设置项（默认「自动判断」，可在「设置 → 阅读与 OCR」切为「优先阅读 / 优先原网页」）：交互式 Web 应用（如 ChatGPT/Claude/Gemini/Notion/Figma/YouTube 等）与站点根首页默认直接进入原网页模式，文章与文档子路径保持纯净阅读模式；
  - 排除无路径根域名首页（如 `https://chatgpt.com/`）的 HN 讨论自动反查，避免 Web App 首页底部误挂历史讨论帖。

---

## [0.5.14] - 2026-12-10

- **Generative UI v2 全栈升级与正交路由瘦身（`@yitom/*@0.4.2` + 宿主 Phase 4）**：
  - 升级 `@yitom/*` 至 `0.4.2`：修复流式 JSONL 首行匿名嵌套容器静默吞后续元素的 Bug，以及高卡片落地被动撑高 `scrollHeight` 在回合尾包窗口误冻结分页窗导致助手回复被裁出的竞态；流式解析升级为字符串感知的大括号平衡多行 JSON 对象提取器并自动转义字符串内原始换行（长 `SvgVisual` 与嵌套 `Grid` 可自然换行书写）；新增安全白名单内联矢量图 `SvgVisual`（支持 `{{expr}}` XML 安全转义 0ms 驱动、内部 `#id` 隔离与主题变量自动兜底）；`Stepper`/`Accordion`/`SvgVisual` 与全自带边框子节点的 `Grid` 宫格去除 `minimal` 轻壳双层边框；`Checklist`（≥3 项）内建进度条；`Card` 新增编辑风 `eyebrow`/`tags`/`tone` 与零样板点击展开 `detail`；`ReactArtifactCard` 移除占高 32px 的「交互界面已就绪」行并支持 `card`/`minimal`/`bare` 三档外壳与 `64px` 矮高度首帧 `html[data-chrome]` 注入；
  - 宿主接线与工具面治本：在 `document-tools.ts` / `present-guide.ts` / `present-result-builder.ts` 透传并校验 `chrome`/`initialHeight`（`64..640`），`montree_render_ui` 改为直接挂载 `@yitom/contracts` 单源 `buildGenUiInlinePrompt`（含 1 行 `state` 类型速查、内联 `children` 拍平与两条 3–4 行黄金范例）；启用通用 GenUI 且开启分层目录时从顶层工具列表隐藏冗余的 `montree_generate_diagram`（保留直调兼容与关闭 GenUI 时的阅读模式入口）；彻底移除静态 Skill / `AGENTS.md` / `SKILL.md` / MCP 工具描述中的百分比配额噪音，改为按意图单一正交路由并聚焦核心交互原语；补齐 `SvgVisual`/`Card` 的纯净 Markdown 导出、明暗三套 `--chart-1..5` 主题色与 `html[data-chrome="bare"]` 透明无边距样式。
- **修复后台空闲回收断连通知与会话错误区分，并优化 GenUI 交互组件选型引导**：
  - 修复多运行时保活池在 30 分钟空闲/LRU 自动回收时因提前设置 `context.closed` 吞掉 `disconnected` 状态通知、导致前端停留在假「已连接」态并在下次发消息时误报「该 Agent 会话不属于当前窗口」的问题；离线/回收后统一返回 `ACP_NOT_CONNECTED` 并显式透传 `runtimeId`，不再为空槽新建上下文；
  - 优化 `MONTREE_STATIC_SKILL`、`AGENTS.md` 与 `montree-render/SKILL.md` 的 GenUI 选型指引，明确反对单一静态 `Table`/`Compare` 套壳，补充扁平顺序 JSONL 的 `Segmented + visibleWhen` 多视角交互示范与按意图选组件映射。

---

## [0.5.13] - 2026-12-09

- **修复单测环境声明并正式发布 `0.5.11`–`0.5.12` 全部更新**：为 `acp-stream-host.test.ts` 补齐 `happy-dom` 测试环境声明，修复 CI Node 24 下缺失 `sessionStorage` 导致 `v0.5.12` 单元测试闸门阻塞的问题（`v0.5.12` 全量 Linux/Windows E2E 与打包冒烟已全部通过，未产出安装包）。本版随完整 CI 闸门与全平台安装包一并发布 `0.5.11`–`0.5.12` 全部更新：多 Agent 运行时后台保活与持久化事件日志、Generative UI 受控只读工具桥/一键自愈/主工作区宽画布与 Mermaid 时序图修复、原网页正文提取与工具输出瘦身，以及 `@yitom/*@0.3.5` 流式高卡片滚动窗口竞态修复。

---

## [0.5.12] - 2026-12-09

- **修复多运行时检查路由、重载事件去重游标、连续发送与流式高卡片滚动窗口竞态，并补发 `0.5.11` 全部更新**：
  - 修复 `agent-inspection-handlers` 在多运行时保活池启用后仍读取旧单窗口上下文导致「MCP 连接详情」误报会话已切换的问题（改为只读路由 `withExistingAcpChatContext`，不创建空闲槽位）；
  - 将每窗口会话事件序号游标（`lastSeenSeqBySession`）持久化至 `sessionStorage` 并在重载前冲刷流缓冲，避免页面重载后 `replaySessionEvents` 从 `seq=0` 重复拼接历史回复；同步修复实时 `end_turn` 收尾早于 `acp:prompt` IPC 返回导致的连续发送被误拦及首轮 bootstrap 重复灌入问题，防止陈旧水合快照覆盖本地在途状态；
  - 升级 `@yitom/*` 至 `0.3.5`：修复 `ChatMessageList` 在回合平滑滚底或高图表/工具卡撑高 `scrollHeight` 时误冻结分页窗导致本轮后续回复被裁出屏外的竞态。`v0.5.11` 因上述问题导致 Linux E2E 闸门未通过而未发布安装包，本版随完整 CI 闸门与全平台安装包一并发布 `0.5.11` 全部更新。

---

## [0.5.11] - 2026-12-09

- **多 Agent 运行时后台保活、持久化事件日志与并发流路由**：
  - 主进程引入 `AcpRuntimeHub` 与 JSONL 持久化事件日志（`AcpSessionJournal`，按窗口与运行时独立落盘并带单调序号去重），将 ACP 连接生命周期与前端 UI 运行时/线程切换彻底解绑：切去其他 Agent 或其他对话线程时原连接继续在后台运行、零重连切回，支持多个 Agent 并发后台流式输出互不串流；
  - 页面刷新/重载后自动通过 `listLiveRuntimes` 与 `replaySessionEvents` 水合恢复在途会话与漏收增量；运行时下拉菜单、历史线程列表与顶栏徽标实时展示各后台运行时的保活/运行中/待审批状态，并在溢出菜单提供「断开全部后台 Agent」入口。
- **Generative UI 受控工具桥、一键自愈、主工作区宽画布与视觉瘦身**：
  - 接入统一卡片宿主桥（`createMontreeCardHostBridge`）：`GenUiCard`（`action: "callTool"`）、`ReactArtifactCard`（`window.montreeArtifact.callTool`）与 `McpAppCard`（SEP-1865 `tools/call`）均支持受控只读白名单工具调用（48 KiB 安全截断、活跃文档路径校验，严格拒绝写/保存/终端工具），并补齐 `locate`（跳章高亮）、`insert-markdown`（兼容审阅建议）与 `save-card`（沉淀知识卡片）原生宿主动作；
  - 新增主工作区并排宽画布（`GenUiCanvasPane`）：正文内联 ```` ```gen-ui ```` 与 `montree_render_ui` 卡片均可在顶栏一键展开到主文档区宽画布，保留底层文档挂载与右侧对话并排实时协作，支持 `montree_patch_ui` 原地同步与 `Esc`/切线程/原文定位自动收起；
  - 新增坏卡片一键自愈闭环（`MontreeInlineGenUiCard` / `gen-ui-repair` / `ToolBusinessResult`）：对解析失败或局部降级（跳过行/未注册组件）的内联 `gen-ui` 与不合法 `montree_present` 卡片提供诊断摘要、原始片段查看与一键「让 Agent 修复」；
  - 消除 GenUI 卡片多层套娃并修复 Mermaid 时序图渲染：内嵌 `Diagram` 改用无工具栏无边框 `MermaidBlock` 并移除与顶栏「画布」重复的「放大查看」占位行；修复 `repairMermaidSource` 将 `sequenceDiagram` 中右括号后的 `-->>` 箭头误拆成 `--> >` 导致解析失败以及误拆时序图消息内分号的 Bug。
- **原网页正文提取、工具输出瘦身与窗口交互修复**：
  - 优化原网页模式（`WebContentsView`）正文提取与多轮对话分段切片（`web-doc-browser-snapshot`），消除 SPA 主对话区未读取或重复抓取导航噪点的问题，并压缩原网页工具输出体积；
  - 统一清理其余 MCP 工具输出细节：`montree_read`（`viewport` / `current` / `chapter`）截断续读提示补齐必填 `scope` 与 `flatIndex`，章节读取过滤内部 EPUB `href`；`montree_list_marks` 增加默认 40 条分页（`limit`/`offset`）、单条长批注截断与 24 KB 总预算保护；`montree_list_images` 去除桌面像素坐标噪声，`montree_*` 报错文案统一剥离历史 `inkdown_*` 前缀；
  - 修复标题栏侧栏收起按钮点击失效的问题，在原网页遇到 Google 内置浏览器登录限制时展示清晰引导条（支持返回原站改用邮箱登录或在系统浏览器打开）。

---

## [0.5.10] - 2026-12-09

- **Generative UI 轻壳化、路由重构与 `ActionChips` 胶囊组件（`@yitom/*@0.3.4`，共 34 种组件）**：
  - 升级 `@yitom/*` 至 `0.3.4`：正文内联 ```` ```gen-ui ```` 卡片默认采用 `minimal` 轻壳（单行轻标题 + 桌面端 hover 浮现无框操作栏、移除工程味组件计数副标题，单自成边框根组件自动去双层边框），流式指示改为标题旁轻呼吸微点（闭合零高度跳变）；支持免写 `root`/`id`/`children` 的顺序元素流式写法与显式根缺失兜底恢复；新增 `ActionChips`（横向 0ms 本地视角切换 / 自然语句一键追问胶囊）及对应 Markdown 导出；
  - 重构宿主规则（`AGENTS.md` / `MONTREE_STATIC_SKILL` / `montree-render/SKILL.md`）与 MCP 工具描述：建立按轻重分层的 4 档 UI 路由（默认 ~75%–85% 走流式内联 ```` ```gen-ui ````、`montree_render_ui` 仅作复杂校验与 `targetId` 整卡替换、`react-artifact`/`html-artifact` 留给 34 组件之外的动画/模拟/自由画布、阅读预设专管书内原文核对与穿透），收紧 `Text` 仅用于卡片内动态读数与条件短文案；彻底清理面向模型的历史兼容项 `component-ui`（内部阅读预设与渲染器继续兼容保留）。
- **Generative UI 扩展至 33 种组件与 14 种零依赖 SVG 图表（`@yitom/*@0.3.3`）**：
  - 升级 `@yitom/*` 至 `0.3.3`：声明式 `Chart` 补齐 9 种主流零依赖 SVG 图表（`stackedBar`、`horizontalBar`、`radar`、`scatter`、`heatmap`、`funnel`、`gauge`、`waterfall`、`treemap`，共 **14 种图表**），均支持 `{{expr}}` 动态数值与悬停读数；
  - 新增 6 种高复用通用原语：`Math`（KaTeX 动态公式，`trust: false` 安全渲染并支持滑块联动）、`Compare`（左右/多列方案对照）、`Matrix`（2×2 四象限与二维决策矩阵）、`Tree`（可折叠层级概念/目录树，点击节点写态）、`Segmented`（横向分段切换）与 `Quiz`（端侧 0ms 即时判分与解析练习卡，支持单选/多选/填空）；
  - 新增 2 种 Montree 宿主专属扩展组件（通过 `MONTREE_GEN_UI_HOST_CATALOG` 同时挂载至 `montree_render_ui` 工具卡与正文内联 ```` ```gen-ui ```` 流式卡）：`Evidence`（原文摘录 + 一键校验并高亮跳转定位）与 `DocPatchPreview`（文档改写/新增预览 + 一键插入当前打开的 Markdown/文本编辑器并兼容审阅模式）；同步补齐全部新组件的 Markdown 导出序列化与内置 `montree-render` 技能文档。

---

## [0.5.9] - 2026-12-07

- **上下文注入层去重与会话状态持久化**：
  - 将已下发完整规则的会话版本（`MONTREE_BOOTSTRAP_VERSION`）与线程最近文档/阅读位置/开关追踪（`session-bootstrap` / `should-attach-turn-context`）持久化至本地存储，避免应用重启或断线重连恢复同一会话时重复注入 `<montree-client>` 与误报 `documentChanged: true`；
  - 取消兼容模式首轮双叠与常规每轮重复附加的短 `<montree-bootstrap>` 工具概览块，仅在生成式 UI 开关真实切换时单次下发变更提示（保留长会话第 10 轮速览刷新）；
  - 精简 `MONTREE_STATIC_SKILL` 与 `AGENTS.md` 中的多处重复规则说明，并在 `generativeUiEnabled: false` 时改用精简版静态规则省略无关的组件/Artifact 细则。
- **Code Mode 工具参数索引与报错可动作性增强**：
  - `montree_codemode` 工具清单与 `searchTools()` 自动附带精简必填/可选参数签名（如 `montree_inspect_content({query, limit?})`、`montree_cross_reference({entityName, maxPerChapter?})`），消除折叠工具在首轮调用时的参数盲猜；
  - MCP Schema 参数校验失败提示统一带上工具名与参数签名（`工具参数无效（<tool>）… 参数签名：<sig>`），方便沙箱或直调场景一次修正。
- **Agent 工具路由收紧与长目录渐进式折叠**：
  - 在静态规则（`MONTREE_STATIC_SKILL` / `AGENTS.md`）与 MCP 工具描述中明确区分工程工作区与文档阅读边界：禁止用本地 `bash`/`python`/`jq` 或读取客户端截断临时文件来解析 Montree 文档与 `montree_*` 工具输出，大结果筛选统一在 `montree_codemode` QuickJS 沙箱内完成并仅返回精简切片；
  - `montree_read(scope="toc")` 对超过 80 条的长目录默认自动按层级折叠并附 `childCount` 提示，支持按 `flatIndex` 展开单章子树、`query` 标题过滤、`maxLevel` 限制深度与 `full=true` 取全量（`montree_codemode` 沙箱内无参调用自动取全量便于脚本筛选），并剔除无意义的内部 EPUB 路径 `href`。
- **全链路工具输出瘦身、呈现结果回执化与水合持久化**：
  - 将 MCP 快照序列化全面收敛为紧凑单行 JSON，剔除标记中的 `null`/`kindLabel`/重复 `text`/`passages`，并大幅压缩正文末尾附带图片预览（上限 4 项 / 1200 字符、剥离 `blob:`/`data:` 与噪声字段）；
  - 消除文档读取与写入工具冗余回传：`montree_get_selection` 长选区未扩展时不再重复输出 `excerpt`；`montree_text_read` 无图及局部行/范围读取不再重复附带图片数组、`edit()` 与 `montree_document_save`/`undo` 返回紧凑回执；`montree_docx_read` 修复 `target="paragraph"` 误吐全文并新增 `metadata` 80 字预览分页、`document` 35,000 字自动截断续读与轻量 `edit()` 回执；`montree_table_read` 省略空单元格、空行与未格式化单元格的冗余 `display`；`montree_ppt_read` 移除空装饰占位符、重复页脚提示及冗余元数据；原网页 `WebDocBrowserView` / `extractViewportText` 剥离导航 chrome、嵌套重复块、`data:image/` 与 `<24px` 图标，PDF 移除重复图片 `alt` 模板，JSON 章节改为紧凑序列化，`montree_read(scope="current")` 透传 `offset`/`maxChars`；
  - 修复与精简分析类返回：`montree_cross_reference` 优先读取 `hit.label` 修复章节名回落「未知章节」的 Bug 并移除重复 `excerpt`；`montree_propose_mark` 批量子项去除重复 `proposed`/`message` 与空 `note`；
  - 收窄 MCP `structuredContent` 仅对声明了 `outputSchema` 的工具附带（消除大结果 2× 重复传输）；为 `montree_present` / `montree_render_ui` 重型产出引入 `~120B` 精简确认回执（`chapter-comparison` 保留完整 JSON），完整载荷在主进程内存与 `userData/present-cache`（LRU 128 条）持久化，并通过实时 `tool_call_update`（优先匹配唯一 `present-...` ID 防止 `toolCallId` 复用串卡）与重连恢复路径透明水合还原；
  - 修复 React Artifact 在隐藏/折叠面板中因 Chromium 暂停 `requestAnimationFrame` 导致触发 30 秒加载超时的问题（保留双 rAF 并行挂设 120ms `setTimeout` 兜底与幂等去重）。
- **升级 `@yitom/*` 至 `0.3.2` 并兼容 GenUI 富文本、换行与工具失败降噪**：
  - 升级 `@yitom/contracts`、`@yitom/chat-core`、`@yitom/chat-ui`、`@yitom/chat-session`、`@yitom/chat` 至 `0.3.2`；
  - 在 GenUI 表达式引擎与展示组件（`Callout`、`Text`、`Accordion`、`Stepper`、`FlipCard`、`KeyValue`、`Table`、`Timeline`）中原生兼容模型输出的字面 `\\n`/转义换行、空行分段、有序/无序列表、小标题及行内 Markdown（粗体、斜体、粗斜体、删除线、行内代码与安全链接），同时保留 Windows 路径与 LaTeX 命令（如 `C:\notes`、`\nabla`）不被误伤；
  - 优化聊天工作日志对工具失败的分层降噪与自愈收敛（`partial` 琥珀态与按工具类型折叠技术细节）及联网搜索卡片标题规范化。

---

## [0.5.8] - 2026-12-07

- **Agent 阅读学习导师人设、积极可视化引导与内置规则自动同步**：
  - 在宿主静态规则（`MONTREE_STATIC_SKILL` / `AGENTS.md`）中新增「阅读与学习导师（`Role & style`）」双场景定位：阅读与概念学习场景优先以通俗语言、生活类比和原文案例讲清直觉与原理，编辑/工程场景保持干练精准；同时强化积极运用 Generative UI 形象化表达（不限定固定形态），并让 `native` 模式在长会话每 10 轮保留轻量渲染刷新；
  - 升级 `initializeAgentResources`：应用启动与连接时按字节比对并原子刷新 `~/.montree/AGENTS.md` 与内置 `skills/montree-render/SKILL.md`（同步补齐内联 `gen-ui` 与 `montree_patch_ui` 说明），同时保留用户额外新增的自定义技能目录与符号链接安全边界。
- **修复划词翻译并发丢流与卡片悬停跳动**：
  - 修复 `acp-subsession` 中并发调用 `ensureSubsessionSession`（如设置页读取配置与划词翻译同时触发）创建双会话互相覆盖导致流式分片丢失、误报「翻译服务返回了无效结果」的竞态 Bug（新增 `pendingEnsures` 并发去重与 `activePrompts` 在途会话保活）；
  - 优化 `TranslationCard` 交互流畅度：固定顶部原文摘要为 `line-clamp-4`、取消命中短语字重切换并抽离 `React.memo` 化的 `TranslationBody`，彻底消除悬停词条时的纵向/横向重排跳动与主译文运行时重建。

---

## [0.5.7] - 2026-12-06

- **Generative UI 默认开启、声明式多轨渲染与 `@yitom/*@0.3.0` 升级**：
  - 升级 `@yitom/contracts`、`@yitom/chat-core`、`@yitom/chat-ui`、`@yitom/chat-session`、`@yitom/chat` 至 `0.3.0`，默认开启 Agent 通用生成式 UI（`DEFAULT_MONTREE_GENERATIVE_UI_ENABLED = true`），并支持正文中内联 `gen-ui` 声明式卡片与工具返回卡片共享标题栏「复制 Markdown / 插入编辑器 / 沉淀知识卡片」动作（`GenUiPersistActions`）；
  - 按客观能力特征与位置顺序梳理生成式 UI 宿主提示词（原生交互卡 → MCP Apps / React Artifact → 静态图表），收敛文档工具与 `react-artifact` 引导，并加固 ACP 忙态重连与会话切换防串线保护。
- **划词翻译单轮流式 JSON 与卡片交互增强**：
  - 将划词翻译升级为单轮流式 JSON 增量解析（首字流式译文 + 渐进产出关键短语与专有名词），减少一次往返延迟并保留完整断句容错；
  - 优化 `TranslationCard`：支持原文摘录与关键短语 / 专有名词**双向悬停与点击锁定高亮**、专有名词紧凑胶囊排版、单条词项快捷拷贝，以及卡片底部与词条级「追问 / 深问」一键写入右侧 AI 对话草稿箱。
- **在线文档主题零重载热切换与深色 SVG 图示护眼底板**：
  - 重构 `useWebDocSession` 与 `applyWebDocThemeToDocument`，切换明暗主题、色板、字号或行距时原地热替换阅读器 iframe 样式与 Mermaid/Pele 主题，彻底消除整页 `srcdoc` 重载、重排与滚动跳动；
  - 为未配对亮暗版本的深色 inline SVG 图示增加柔和浅纸底板（`.web-doc-svg-paper`），解决深色主题下教材/文档中黑色线条与文字图示看不清的问题，同时补齐受控外部浏览器重定向与窗口关闭清理防护。

---

## [0.5.6] - 2026-12-05

- **修复聊天 E2E 播种重载竞态并补发 `0.5.5` 全部更新**：修复 `seedMockChatThread` 在 `location.reload()` 后调用 `waitForLoadState('domcontentloaded')` 命中旧文档完成态提前放行、导致后续 `setContentSize` 在旧页回写 `panelOpen: false` 覆盖种子的竞态，并在 `workspace-companion-panel` 用例补齐辅助面板展开前置断言。`v0.5.5` 因该 Linux E2E 竞态阻塞未发布安装包，本版随完整 CI 闸门与全平台安装包一并发布 `0.5.5` 全部更新（`@yitom/*@0.2.5` 25 类原生 GenUI 组件与流式即嵌、GenUI 卡片复制/插入编辑器/沉淀知识卡片闭环、Agent 生成式 UI 开关、原网页浮层避让优化与实验性 Weavon PDF 后端）。

---

## [0.5.5] - 2026-12-05

- **Generative UI 生态升级与知识沉淀闭环（`@yitom/*@0.2.5`）**：
  - 升级 `@yitom/chat*` / `@yitom/contracts` 至 `0.2.5`：原生 GenUI 扩充至 **25 类组件**（新增 `Stepper`、`Accordion`、`FlipCard`、`Diagram`、`Switch`、`KeyValue` 及安全行内格式）；支持已闭合 `montree-present` 围栏**流式即嵌**、主回答自动归位展示卡（避免回答外残留重复卡片）与审批 `requestId` 宽容匹配；
  - 新增 GenUI 卡片标题栏实时动作（`gen-ui-markdown` / `gen-ui-persist`），支持一键将交互卡片当前计算态**复制为结构化 Markdown**、**插入当前打开的文本/Markdown 编辑器**（兼容审阅建议模式），或在阅读模式下**沉淀为图书知识卡片**；
  - 新增 **Agent 生成式 UI 开关**（默认关闭以保持日常问答轻量，仍保留阅读预设卡片，按需开启）；升级 `react-artifact` 编译语法/缺少默认导出自愈提示与响应式样式基础类。
- **原网页浮层避让与截帧过渡优化**：优化原网页 `WebContentsView` 在菜单/浮层弹出时的避让与截帧过渡衔接。
- **实验性 Weavon PDF 导出后端**：新增实验性 Weavon PDF 导出后端集成与导出任务生命周期管理。

---

## [0.5.4] - 2026-12-05

- **双轨 Generative UI 与端侧 0ms 实时联动（`@yitom/chat*@0.2.1`）**：
  - **轨道 A — 声明式交互 UI（`montree_render_ui`）端侧实时响应**：新增文档无关的顶层只读 MCP 工具 `montree_render_ui`，支持 19 类主题原生组件与零依赖 SVG 图表（`bar`/`line`/`area`/`pie`/`donut`）；引入零 `eval` 的安全表达式引擎（`state` + `computed` + `{{expr}}` 插值 + `visibleWhen` 条件显隐 + `Chart.thresholdKey` 阈值参考线），拖动滑块、勾选优化项或切换选项时指标、图表与告警在端侧 0ms 即时重算，无需再次回调大模型；同步修复窄栏柱状图坐标轴挤压、Checklist 勾选项误加删除线与「回到底部」悬浮钮遮挡底部控件问题；
  - **轨道 B — MCP Apps Host（SEP-1865）与升级版 React Artifact**：新增标准 `ui://` 沙箱宿主卡片（`McpAppCardLazy`，严格 `sandbox="allow-scripts"` + CSP 隔离 + JSON-RPC 2.0 握手与主题同步，安全外链直通 Montree 原网页模式）；`react-artifact` 内置高频 `lucide-react` 图标与浅/深主题 CSS 变量令牌；
  - **大体积呈现卡片防截断直传与历史自动恢复**：主进程新增按窗口隔离的 `PresentResultCache`，在 `montree_present` / `montree_render_ui` 执行成功时缓存完整结果并在 `tool_call_update` 转发前就地补全，彻底解决 Antigravity CLI / Claude / Codex 截断超长工具输出导致「引用的组件不可用」的问题；支持经 `recoverPresentOutputs` 自动恢复历史会话中被截断的卡片。
- **提示词静默瘦身与交互体感优化**：
  - 精简静态宿主指令与每轮注入体积（`MONTREE_STATIC_SKILL` 控制在 ~7.4 KB、每轮固定开销控制在 ~880 字符，并配备字符上限与多元渲染锚点单测门禁），同时强化主动渲染交互卡片引导；
  - 统一按钮即时按压反馈与加载态（`AgentComposer` 停止取消态、`AgentPanel` 快捷操作加载态、GenUI 本地 `reset` 瞬时响应及自定义动作兜底提交），在 `@yitom/chat-ui` / `@yitom/chat-session` 下沉通用 `ChatQuotaBadge` 与斜杠命令 / 轮中纠偏能力。
- **聊天流式渲染提速与 SDK 解耦（`@yitom/*@0.2.1`）**：
  - 将 Montree 专属阅读器核心、标注与业务卡片迁回本仓本地工作区包（`@montree/contracts`、`@montree/reader-core`、`@montree/annotations`），`@yitom/chat*` 收敛为通用聊天 SDK 与扩展槽；
  - `ChatMarkdown` 新增顶层段落前缀增量归一化缓存、按内容按需启用 Streamdown 插件子集（长文 120 帧流式渲染提速 ~2.4 倍）、未闭合围栏公式保护以及 Mermaid 生成中状态卡与语法失败源码兜底。
- **原网页伴读、本地开发站诊断与文档体系升级**：
  - 统一聊天回复、Markdown 预览与文档阅读区内的网页链接路由（普通点击留在 Montree 原网页模式，按住 `Ctrl`/`Cmd` 点击交系统浏览器，并拦截危险协议）；
  - 新增原网页本地开发站只读 DevTools 诊断 MCP 与开发者工具开关；
  - 补充独立用户指南（`docs/user-guide/`）与 AI 伴读实战文档，同步更新 README 与关于弹窗。

---

## [0.5.3] - 2026-12-04

- **Agent 动态运行时探测、轻量 Claude SDK 与统一配额升级（`@yitom/acp-client@0.4.4`）**：
  - 升级 `@yitom/acp-client` 至 `0.4.4` 并接入轻量级 `@anthropic-ai/claude-agent-sdk`（复用宿主探测的本机 `claude` CLI）；新增零子进程本地运行时探测（`discoverLocalRuntimes`），运行时切换菜单与设置页按可用状态分组展示，优先使用 **ChatGPT 原生** 与 **Claude SDK**；
  - 统一配额探测透传代理设置与 `runtimeId`，补齐 **OpenCode 2.x SQLite / OpenCode Go**（5 小时 / 周 / 月三窗口）、**Antigravity CLI**（`Gemini Models` + `Claude and GPT models` 双池分组）与 **Claude OAuth** 用量读取及自定义代理 `BASE_URL` 跳过保护；未登录或按量计费运行时以 `unavailable` 静默隐藏，消除「配额异常」误报，顶栏胶囊与下拉菜单同步中文化并支持多池/月额度展示。
- **嵌入式网页浏览器安全加固**：为原网页模式、外部资源槽位与资讯源登录窗统一挂载默认拒绝权限策略与 OAuth 弹窗递归守卫（`browser-session-security`），并过滤在线文档浏览历史中的登录/验证临时中转页与敏感凭据 query 参数。
- **外部资源槽位浏览窗体验修复**：切换入口或保存刷新时先中止挂起中的旧导航并即时同步 `pendingUrl` 与重定向地址、增加顶部细进度条；自动清理外部会话 UA 中的 `Electron/` 与 `Montree/` 标识；将操作提示改为顶栏下方内联通知条并动态下移 `WebContentsView` `topInset`，消除原生合成层对浮层 Toast 的裁切遮挡。

---

## [0.5.2] - 2026-12-04

- **主副双屏对照（顶栏图标开关 + 右键在副屏打开）**：
  - 在应用顶栏右侧新增 VS Code 风格的双屏图标按钮（默认仅展示图标、悬停显示「双屏 (Ctrl+\\)」，按需开启零侵入）；
  - 在左侧文件树右键菜单新增 **「在副屏打开」**（已在副屏打开的文件显示轻量 `副` 标记）；副屏（`SecondaryDocumentPane`）支持 Markdown/文本/代码独立编辑、`Ctrl+S` 与自动保存、编辑/预览切换、图片预览、快速切换工作区文档、一键新建伴读笔记与主副屏互换，PDF/电子书/Office 富文档可一键移至主屏精读。
- **Agent 顶栏统一额度胶囊与原生运行时控制面补齐（`@yitom/acp-client@0.4.2`）**：
  - 在右侧 Agent 顶栏新增通用配额胶囊（`AgentQuotaBadge`），正常状态优先展示最早重置的额度窗口（如 `5h 82%` / `周 38%`），任一窗口剩 `≤15%` 时自动切换告警高亮；Hover 弹出全部窗口（5 小时、周额度、附加额度）进度条、可读重置倒计时与具体重置时刻，支持点击刷新；
  - 升级 `@yitom/acp-client` 至 `0.4.2`：补齐 **Codex 原生** 的权限/沙盒模式（`Read Only` / `Auto` / `Full Access`）、`Fast` / Service Tier 开关、Plan 协作模式与切模型自动对账，修复 Codex 配额 `resetsAt` 截断日期导致周倒计时不准的问题；同步补齐 **Claude 原生 / SDK** 的权限与 Plan 模式切换（`set_permission_mode`）、握手即下发斜杠命令及 `rate_limit_event` 限流提示。
- **在线文档「原网页模式」双模态与一键提取回流**：在线阅读器顶栏新增紧凑 `阅读 | 原网页` 切换（403 / 人机验证 / 加载失败页可直接一键切入），底层使用按窗口隔离、零 `preload` 的持久化 `WebContentsView` 分区（`persist:web-doc-browser`，支持通过 Cloudflare 人机验证、登录站点会话复用、弹窗/菜单自动避让与受保护图片会话重试），并支持一键 **「提取到阅读器」** 回流精读，以及原网页模式下的只读 MCP（`montree_read`、`montree_get_selection`、`montree_list_images`、`montree_capture_viewport`）伴读桥接。
- **阅读馆全页面接入 AI 直读与视口截图**：升级文档内容注册为栈式管理并感知阅读馆前台状态，阅读馆 5 个页签（发现、书架、稍后阅读、最近、外部资源）均直接支持现有顶层 `montree_read`（结构化列表直读）与 `montree_capture_viewport`（左侧阅读馆区域截图），无需新增工具即可让 AI 筛选推荐值得阅读的文章，返回文档后自动无损恢复底层上下文。
- **Lobsters 嵌套讨论树与全局小头像防护**：新增 `lobste.rs` 讨论页专用抽取（重建嵌套回复树、剔除头像小方块与 `caches`/表单噪声、顶层评论进目录大纲），并在通用阅读器中跳过 `≤48×48px` 及 `avatar`/`emoji`/`icon` 小图，避免论坛头像被误放大为居中独立插图。
- **阅读馆新增 DeepSeek / GitHub 官方资讯源与排版优化**：`AI 前沿` 新增 **DeepSeek**（官方中文更新日志直解析）与 **GitHub AI**，`技术博客` 新增 **GitHub 工程**；优化发现页频道栏自适应换行布局。

---

## [0.5.1] - 2026-12-03

- **ACP `0.4.1` 原生传输与会话控制面升级**：升级 `@yitom/acp-client` 至 `0.4.1`（对齐 `@agentclientprotocol/sdk@2.9.1`），接入原生 Codex / Claude 传输与方言钩子、缓存用量归一化、会话列表/删除/模式控制、配额探测、顶栏配额告警与轮中纠偏体验。
- **外部资源槽位浏览与下载直通阅读器**：在阅读馆新增「外部资源」模块，基于独立受控 `BrowserWindow` + 零 `preload` 的持久化 `WebContentsView` 分区（`persist:resource-<id>`）解耦固定槽位与可变入口域名，支持单槽位代理、自动记忆落点、优先下载至当前工作区 `Downloads`（无工作区回退默认目录）以及下载后直通 Montree 阅读器。
- **文档 / Office 读写与阅读体验增强**：支持已打开 Word / HTML 的 Agent 写入路径（`#10`）、改进 Word 预览与 PPT 高保真画布（`#9`）、大表窗口化与二进制打开体积上限/进度提示；补齐 PDF 密码输入与加载失败重试、修复 EPUB/MOBI 等视图在自定义窗口背景下的叠层遮挡。
- **统一受限缩放、拖拽降载与 View Transitions 动画**：全应用与外部资源浏览页统一支持 `Ctrl+=` / `Ctrl+-` / `Ctrl+0`（无需按 `Shift`）有界缩放；PDF 阅读器支持 GPU 瞬时预览缩放 + 160ms 防抖高清重绘；优化左右侧栏拖拽流畅度并为面板开关、终端、禅模式、阅读馆与一级 Tab 切换接入 GPU View Transitions。
- **Linux `.deb` 更新链路与 CI 优化**：Linux `.deb` 自动更新改用 `systemd-run` 异步唤起 `pkexec`；并行化 GitHub Actions 工作流并接入 LPT E2E 均衡分片与多级缓存。

---

## [0.5.0] - 2026-12-02

- **MCP 2.0 完整协议与 Code Mode 分层裁剪**：
  - 全面支持 `outputSchema` / `structuredContent` 结构化返回、`resources` / `resourceTemplates` / `prompts`（将 `montree_present` / Markdown / 图表规范抽离为 `montree://guides/*` 与实时文档资源 `montree://document/*`）、`notifications/tools/list_changed` 热推送，以及基于 `AbortSignal` 与 `progressToken` 的取消/进度上报；
  - **高频读取顶层直调 + 低频/按格式工具动态裁剪**：`montree_read`、`montree_get_selection`、`montree_capture_viewport` 保留在顶层支持零沙箱单步直调（同时兼容沙箱内多步编排），低频只读工具与指南通过 `montree_codemode` 的 `searchTools` / 批量 `describeTool` / `readResource` 按需发现；写入工具随当前活动文档类型（`reader` / `text` / `table` / `pptx`）经 `setMcpDocumentProfile` 与 `tools/list_changed` 动态挂载（阅读模式顶层目录从 19 工具 / 29.9 KB 瘦身至 9 工具 / 15.5 KB），并修复多窗口 `tools/list` / `resources/read` 异步上下文绑定。

- **统一主题背景、闭域滚动条与阅读器体验优化**：打通全界面与 Foliate 电子书/在线文档主题背景及自定义底图透出，统一闭域滚动条样式；补齐 Foliate 分页器防护与在线文档无样式 SVG 主题适配。

- **窗口文件拖放与 ACP / 翻译会话加固**：新增窗口级文件拖放打开链路（`file-drop` 契约与 `useWindowFileDrop`），优化 ACP 进程管理、热切换与划词翻译会话链路，收敛 Code Mode 设置入口。

---

## [0.4.40] - 2026-12-02

- **修复行内补全设置 E2E 严格模式选择器并补发 `0.4.39` 全部更新**：将 `inline-completion-settings` 用例中的 `未配置` 状态断言收紧为精确匹配，解决与「AI 与 Agent」同页签内 Codex 自定义接口说明文案在 Playwright 严格模式下的双匹配冲突。`v0.4.39` 因该测试断言阻塞未发布安装包，本版随完整 CI 闸门与全平台安装包一并发布 `0.4.39` 全部更新（10 套内置主题、实时窗口背景、在线文档无样式 SVG 兜底、分类设置中心、全格式语音朗读与 ACP Modes/斜杠命令补全）。

---

## [0.4.39] - 2026-12-02

- **内置 10 套浅 / 深色主题并移除羊皮纸**：设置页「通用与外观」提供分组下拉切换，内置 4 套浅色（纸质白、GitHub Light、Catppuccin Latte、Solarized Light）与 6 套深色（石墨深色、Dracula、GitHub Dark、Tokyo Night、Catppuccin Mocha、Nord）色板，同步覆盖应用界面、CodeMirror 编辑器、电子书与在线文档阅读器，并自动迁移历史 `sepia` 配置；标题栏保留一键明暗切换。

- **实时自定义窗口背景**：新增内置 4 套氛围预设（极光柔雾、宣纸肌理、微光网格、星云光晕）与本地图片上传（IndexedDB 持久化），支持透明度、模糊度、铺排模式实时调节、按住透视预览及独立控制是否透出至阅读区，无需重启即时生效。

- **在线文档无样式内联 SVG 主题兜底**：为缺乏显式 `fill`/`stroke` 的裸 SVG 图表与内联图例提供主题色适配（折线不再退化为实心黑块、坐标轴与文字随深浅色同步刷新、去重重复 `aria-hidden` 响应式标签），不干扰自带配色 SVG、Mermaid 与 KaTeX。

- **重构分类设置中心与恢复全格式语音朗读**：将设置弹窗重构为 7 个左侧分组（通用与外观、编辑器、阅读与 OCR、语音朗读、AI 与 Agent、云同步、诊断与调试）；在 Markdown、PDF、EPUB/MOBI/AZW3 与在线文档顶部工具栏恢复独立「语音朗读」入口，并将在线文档朗读降噪升级为正文感知过滤。

- **补齐 ACP 会话 Modes 展示与斜杠命令补全**：聊天底部支持当前会话 Mode 状态提示与切换，输入框新增 `/` 斜杠命令候选补全菜单。

---

## [0.4.38] - 2026-12-02

- **修复多窗口 MCP E2E 断言并解耦 macOS 发版阻塞**：同步更新 `agent-window-isolation` E2E 用例以匹配默认 `montree_codemode` 只读编排目录；调整 Release 流水线为 Windows 与 Linux 优先完成打包并发布 GitHub Release，macOS 拆为独立不阻塞追加任务。`v0.4.37` 因该 E2E 断言回归未发布安装包，本版随完整 CI 与安装包一并发布 `0.4.37` 全部更新（`@yitom/acp-client@0.3.3`、Antigravity `Full mode` 热开关与罗盘断点续传）。

---

## [0.4.37] - 2026-12-02

- **升级 `@yitom/acp-client@0.3.3` 与 Antigravity `Full mode` 热开关**：从 npm 升级至 `@yitom/acp-client@0.3.3`，对接会话级 MCP 工具白名单匹配协议（`matchTrustedMcpToolPermission`）与会话 `modes` 透出；Antigravity 下经本地 MCP 实际发现且声明只读的 Montree 内置工具默认免弹窗（静默单次 `allow_once`，失连自动 fail-closed），Agent 菜单新增默认关闭的 **`Full mode`** 热开关，开启后写入类内置工具即时免确认且无需重启 Agent 进程，不影响终端与外部 MCP 审批。

- **罗盘 PDF 入库断点续传（Durable Rosetta）**：书库 Schema 升级至 v8 并持久化 `import_plan` 检查点，中途取消或重新打开文档后保留已解析页并支持一键继续入库；同步拦截未完结书库的内容审计、容错处理损坏的续传计划，并补齐检查点续传端到端测试。

- **MCP 资源检查与 Code mode 沙箱加固**：Agent 资源弹窗展示实时 MCP 连接与工具发现明细，修复 `montree_codemode` QuickJS-WASM 并发槽位回收竞态并完善构建产物验证。

---

## [0.4.36] - 2026-12-01

- **升级至 `@yitom/acp-client@0.3.1` 与活动超时机制**：prompt 回合切换为基于活动的空闲超时（`sdkRequestWithActivity`），在权限审批、提问表单与终端确认期间自动暂停计时，由 `session/update`、fs/terminal I/O、终端子进程输出与 MCP 快照自动续期；MCP 连接健康监视器直接复用 SDK 实现。

- **安全 URL Elicitation 与 `elicitation/complete` 闭环**：完整支持 `elicitation.url` 模式，严格校验 `https:` 或本机环回 `http:` 链接（禁止嵌入凭据与危险协议）；渲染端展示域名确认卡，仅凭窗口不透明请求 ID 由主进程触发系统浏览器打开，并支持 Agent 推送 `elicitation/complete` 自动收敛状态。

- **补齐 ACP v1 控制面与运行时分级展示**：新增 `logout`（退出登录并清理温进程）、`session/set_mode`、`session/list`（对话历史菜单支持按需拉取并挂载 Agent 远端会话）与 `session/delete`（同步清理远端会话与关联终端）；运行时选择器合并 SDK 实时清单，展示「已验证 / 实验」徽标与已验证版本提示。

- **修复单测回归**：补齐 `mcpCodeMode` 默认值断言与 Store 用例隔离。`v0.4.35` 因该单测回归未发布安装包，本版随完整 CI 与三平台打包一并发布上述更新及 `0.4.35` 全部能力。

---

## [0.4.35] - 2026-12-01

- **新增 MCP 工具编排（`montree_codemode`）**：基于 `@earendil-works/pi-codemode` QuickJS-WASM 隔离沙箱提供多步工具编排能力，默认开启「只读编排（`read-only`）」并在 Agent 头部菜单支持切换只读 / 读写 / 关闭；交互卡片与提议类工具继续保持直调，协议层 Code mode 能力解析与元数据合并统一收口至 `@yitom/acp-client`。

- **修复阅读模式只读工具权限弹窗**：为 `montree_present`、`montree_diagram_guide`、`montree_capture_viewport`、`montree_table_read`、`montree_ppt_read` 等只读 MCP 工具补齐 `readOnlyHint` 注解，并记录脱敏权限审批诊断日志，减少自动审批模式下多余确认。

- **升级并深度对接 `@yitom/acp-client@0.3.0`**：适配三层包导出与 `[model_providers.acp-custom]` 配置段迁移，收口内置运行时插件至公共注册表；同步接入 SDK 的 `realpath` 防符号链接逃逸与流式有界文件读取、终端最小环境变量隔离与按会话清理、运行时错误分类器透传及 Windows `%LOCALAPPDATA%\agy\bin\agy.exe` 优先探测。

---

## [0.4.34] - 2026-12-01

- **通过官方 SDK 支持新版 MCP 协议**：Montree 内置 MCP HTTP 与 stdio 服务端迁移至官方 `@modelcontextprotocol/sdk`，统一工具注册与传输实现，替代旧版手写 JSON-RPC 转发层。

- **Antigravity 切换为原生 `agy acp`**：用官方原生 Antigravity（`antigravity-cli`，直接启动 `agy acp`）替换旧版 `agy`（`@yitom/agy-acp-map`）桥接；保留全路径探测自愈与一键安装指引，并自动将历史持久化的 `'agy'` 运行时 ID 平滑迁移至 `'antigravity-cli'`。

- **优化聊天本地文件引用渲染**：聊天展示层自动将代码围栏外的 `file://` 链接格式化为带行号范围的行内代码引用，避免 Streamdown `rehype-harden` 拦截非 HTTP 协议后出现 `[blocked]` 后缀，且不改写 store 原文与右键复制内容。

---

## [0.4.33] - 2026-11-28

- **修复本地 PDF OCR 推理库下载**：ONNX Runtime 1.27.0 切换至官方 PyPI 分平台 wheel 源并保持 SHA-256 验签，主进程改用 `fflate` 跨平台按名提取动态库，解决上游 GitHub 仓库 404 导致的首次下载失败。

- **ACP 运行时升级至 `@yitom/acp-client@0.2.0`**：适配新版六边形插件化运行时架构，并将应用专属的 Inkdown MCP 工具与 RPC 定义迁回本地服务目录管理。

- **桌面启动工具链与网页阅读修复**：启动时自动补齐常见用户目录与 Node 工具链 `PATH`（避免找不到外部 CLI/运行时），清理重复协议注册与旧文案；同时修复网页阅读 Readability 注入 `<base>` 触发的 CSP 报错。

---

## [0.4.32] - 2026-11-09

- **所见即所得写作备注**：独立 HTML 注释显示为可折叠的备注摘要，展开后可切换安全 Markdown 预览与源码；保留原始 Markdown 和撤销历史，适配亮暗主题、窄窗口、键盘操作及减少动态效果偏好。

- **第三主题暮茶**：第三主题改为更暖的暮茶/陶土色系，降低纸面黄光与白底眩光；同步提升侧栏、工具栏等次要文字对比度，文字、卡片、边框、高亮与编辑器/预览底色一起适配。

- **ACP 交互提问**：支持标准 ACP form elicitation，Agent 可在会话中发起文本、数字、布尔、单选/多选表单；渲染端提供可键盘操作的问答面板，回答只回传所属窗口，断线或窗口销毁时自动取消。

- **开源协议切换 MIT**：项目许可证由 GPL-3.0 切换为 MIT，并补充第三方许可证清单与说明。

---

## [0.4.31] - 2026-11-05

- **阅读馆资讯源重构**：发现页改为通用 `FeedSource` / `FeedItem`，接入 Hacker News、Lobsters、arXiv、AI 前沿、技术博客与自定义 RSS；来源/频道切换、已读、稍后读与书架按 `source:id` 隔离。

- **通用分页与缓存**：Hacker News 按 id 列表分页、Lobsters 使用 `/page/N.json`、arXiv 使用 `start` 参数；RSS/Atom 支持 `rel="next"`，Substack 订阅走归档接口；列表底部统一「加载更多」，各来源独立缓存时长与本地快照。

- **AI 前沿**：新增 Claude、Hugging Face、OpenAI、Google DeepMind、Google AI、BAIR、Import AI 七个频道。

- **自定义 RSS**：技术博客来源支持添加/删除 RSS/Atom 订阅并自动读取 feed 标题；抓取逐跳校验重定向并拦截本机/内网地址。

- **Linux.do 与登录窗口**：新增 Linux.do 最新/热门频道；需要登录的来源通过独立持久化分区打开真实登录窗口，不接触账号密码，登录状态可探测/退出，抓取使用同一会话。

- **正文与讨论连接**：HN 讨论页重建评论树、清理缩进占位图并生成顶层评论目录；正文页与讨论页双向切换；手动打开文章可按 URL 反查 HN 讨论。

- **arXiv 阅读修复**：修复 LaTeXML 缩放表格压住正文；PDF / TeX 源码等非 HTML 资源改为系统浏览器打开；arXiv 讨论页目录只保留标题。

- **打包**：补充 `@xmldom/xmldom` 主进程运行时白名单，修复 CI `check:bundle`。

---

## [0.4.30] - 2026-11-03

- **阅读器 AI 翻译与网页阅读改进**：正式提供独立翻译 Agent、模型与思考档配置，译文和词句解读流式输出，可拖动且保留状态的翻译浮窗、译文批注、Markdown 卡片流和 Claude 开发者博客图片恢复；同时修复 MCP 批注提议重复挂载。

- **修复回归环境初始化竞争**：在应用脚本启动前注入测试翻译运行时，避免设置测试意外启动真实 Agent。v0.4.28、v0.4.29 未发布安装包，本版继续通过完整 CI 与三平台打包后发布。

---

## [0.4.29] - 2026-11-03

- **正式发布阅读器 AI 翻译与网页图片修复**：包含 v0.4.28 中的独立翻译 Agent、模型与思考档配置、译文和词句解读流式输出、可拖动且保留状态的翻译浮窗、批注与 Markdown 卡片流，以及 Claude 开发者博客图片恢复。

- **完善发布验证**：设置冒烟使用独立测试 Agent，终端审批按每轮唯一回执验证，避免未安装运行时或高 DPI 消息虚拟化造成回归误报。v0.4.28 未发布安装包，本版通过完整检查后提供正式下载。

- **修复批注提议重复**：同一 MCP 调用不再同时生成工具结果卡和草稿兜底卡，单条批注可稳定展开、改稿和采用。

---

## [0.4.28] - 2026-11-03

- **阅读器划词翻译**：支持 PDF、EPUB/MOBI/AZW3 与在线文档，译文实时流式显示，逐条补充短语和专有名词解读；翻译 Agent、模型与思考档独立配置，损坏 PDF 字体自动尝试 OCR 恢复选区。

- **翻译浮窗与批注**：支持顺滑拖动、限高滚动和按文档临时保存；窗口最大化、最小化和阅读器重挂载后保留结果与位置，仅显式关闭或点击正文空白时收起；译文与解读可保存为原选区批注。

- **Markdown 阅读与卡片流**：预览接入统一卡片流与 MCP 标记工作流，发送时冻结选区快照；精简划词操作并统一工作区辅助面板，改善批注引用与阅读导航联动。

- **修复网页图片加载**：Claude 开发者博客等设置同源资源策略的图片可在阅读器中恢复显示，保留原始来源和图片说明；继续优先读取站点原生 Markdown，并为资源读取增加类型、大小、重定向和缓存边界。

---

## [0.4.27] - 2026-11-02

- **修复：目录按钮重名与主题切换回归抖动**：右侧目录收起按钮不再与在线文档「目录」按钮重名；主题相关 E2E 等待过渡结束后再断言，提升 CI 稳定性。

---

## [0.4.26] - 2026-11-02

- **修复：右侧目录挤动 Agent 面板**：文档目录改为文档区内的右侧浮层，切换 Markdown / PDF / 在线文档时不再改变外壳面板尺寸与聊天面板宽度，外层布局保持零位移。

---

## [0.4.25] - 2026-11-02

- **Markdown 排版与 Frontmatter**：阅读预览省略文档首部 YAML frontmatter，所见即所得改为可展开的文档属性卡片并提供源码编辑；阅读正文限制行宽，统一标题分隔线、表格、引用、列表与图片的垂直节奏。

- **右侧文档目录**：Markdown 与在线文档目录从左侧栏移到右侧独立面板，仅在有标题时出现；目录独立滚动，当前标题加粗高亮并自动跟随正文，点击目录可双向跳转，支持折叠与从标题栏重新展开。

- **图片阅读**：文件树与打开对话框支持 PNG / JPG / WebP / AVIF / GIF / SVG / BMP / ICO / TIFF 等格式；新增图片阅读器，支持缩放、适应窗口、1:1 与旋转，SVG 通过隔离的 data URL 渲染。

- **HTML 预览链接与导航隔离**：预览页的相对链接、跨文件锚点与外部链接统一经宿主解析；预览 frame 固定为独立源，阻止页面自行导航或后开 frame 脱离限制，外部链接经用户确认后交给系统浏览器；本地图片、CSS、JS 统一经协议授权读取。

- **修复：ACP stdin 断开诊断**：Windows 下子进程关闭 stdin 后写入不一定触发 EPIPE，补充 `close` 事件诊断，连接失败时仍能给出「stdin 已断开」原因，并保持主动 kill 的正常收尾不误报。

---

## [0.4.24] - 2026-10-24

- **安全：HTML 预览改为独立源隔离**：本地 HTML 通过 `montree-html://` 独立源加载，阻断预览页经 `window.parent` 访问应用 preload、终端与文件接口；相对资源只读工作区/HTML 所在目录，缩放、锚点、链接与阅读快照改走受限桥接。`localStorage` 与相对 CSS/JS 保持可用，并补充隔离 E2E。

- **修复：多次会话切换后 Agent 一直显示「工作中」**：主进程在 `session/prompt` 终止时补发回合完成标记，即使渲染端因路由/会话代际检查丢弃 IPC 返回值也能收尾；新回合开始会清理上一回合遗留的流式状态，避免停止按钮与工作记录长期悬挂。

---

## [0.4.23] - 2026-10-23

- **HTML / Markdown 本地内链**：本地 HTML 侧栏链接和 Markdown 相对链接现在按当前文档目录解析并在应用内切换；支持跨文件锚点与同页锚点，外部链接仍交给系统浏览器。修复 `srcdoc` 相对链接把 Montree 自身加载进 iframe、出现 preload 缺失提示的问题。

- **HTML 阅读 MCP**：本地 HTML 通过 `montree_read` 返回 iframe 渲染后的可见纯文本和标题目录，排除导航、页脚、脚本与隐藏内容；支持视图、章节、目录和搜索读取，并要求 Agent 不再用原生文件读取或 `montree_text_read` 解析 HTML 源码。补充懒加载期间的纯文本后备，避免刚打开文档时读不到正文。

- **修复：HTML 预览工具栏窄面板重叠**：视图切换按钮不再使用固定图标宽度，文件名、主题、缩放与文字标签按容器宽度逐级收纳，避免「预览 / 分屏 / 源码」相互挤压；新增窄窗口 E2E 溢出与重叠回归。

---

## [0.4.22] - 2026-10-23

- **修复：MCP / Skills 资源详情状态偶发不稳**：会话连接/断开空窗时，显式空会话不再被误判为旧会话；未连接时仍可查看本地 Skills。MCP 每 3 秒轮询的瞬时失败不再清空上次成功结果，Skills/MCP 查询自动重试一次，手动刷新不再被后台轮询禁用；补充窗口/会话归属单测、组件回归与建会话前 E2E。

---

## [0.4.21] - 2026-10-22

- **行内补全独立配置**：补全与聊天模型分开配置，设置页可单独选择 OpenAI 兼容 API Key 或 ChatGPT 登录；保留旧 Agent 自定义供应商作为回退，本地 localhost 允许空 Key。

- **ChatGPT 登录补全**：新增 Codex OAuth PKCE 登录、token 自动刷新与退出登录，凭据只存主进程 userData；支持 `gpt-6-luna` / `gpt-6.1-sol` / `gpt-6-astra`，补全默认使用最低思考等级。ChatGPT 补全直接走 Codex Responses SSE，不经过 ACP 会话，也不读取 Codex/OpenCode 本地登录文件。

- **DeepSeek 等动态模型**：设置页可按 Base URL/Key 请求 OpenAI 兼容 `GET /models` 并下拉选择模型，不再依赖预设模型 id；同一地址可复用已保存 Key。DeepSeek 官方接口自动关闭 thinking，避免补全默认进入 high reasoning。

- **补全稳定性**：修复中文输入法提交后不触发、配置保存后同步状态缓存仍为未配置、旧 preload 缺少 ChatGPT 方法导致未捕获异常等问题；补全失败会给出可见提示。输入模式补全增加文档标题、标题路径与 Markdown 块类型上下文，并完善 CJK/单行清洗。

- **测试**：新增 ChatGPT OAuth/刷新/SSE、provider 状态、动态模型列表、补全服务与输入法触发单测，以及补全设置 E2E。

---

## [0.4.20] - 2026-10-22

- 修复：Agent 输入框底部控件在窄聊天栏下溢出并盖住「发送」按钮（Windows 1x 发现）。

- 修复：Windows 扫描版 PDF OCR（打开即自动识别与「识别本页」）下载识别引擎时改用系统 `System32\tar.exe` 解压 zip；自动识别失败写入诊断日志；E2E 改为覆盖不点按钮的自动 OCR，并恢复打包冒烟。

- 修复：Windows 上按需下载 Typst 运行时改用系统 `System32\tar.exe` 解压 zip，避免 PATH 中 GNU tar 解压失败。

- **修复：在线文档目录与大纲在 TanStack 这类多产品文档站上解析不到位**（以 tanstack.com/ai 为例）：
  - **侧栏目录选错了导航**：页面里顶栏 nav 的链接比文档侧栏多，按链接数打分时顶栏胜出，目录变成 Blog、Shop 之类的全站链接。现在额外看链接是否与当前页同分区（共享前两级路径），没有同分区链接的导航降权；`aria-label` 为 mobile/social/legal 的导航也降权。
  - **全站目录拿不到**：这类站点首屏只渲染当前分组的侧栏，完整索引在分区路径下的 `llms.txt`（如 `/ai/latest/llms.txt`），根 `/llms.txt` 只是产品路由表。现在按「页面声明 → 路径前缀 → 根」依次尝试，优先采用包含当前页的索引，跳过 SPA 返回的 HTML 回退页；页面提供自身 `.md` 版本也视为可尝试 llms.txt。
  - **llms.txt 分组**：带 `##`/`###` 标题的索引按标题建树，不再按 URL 路径生成「Ai / Latest / Docs」这种空层级；首个标题前的自引用、仓库链接和跨站链接不进目录。
  - **页内大纲缺 h2**：没有 `<article>`/`<main>` 的页面走 Readability 抽正文时，标题上的 `scroll-my-20` 工具类命中它的 /scroll/ 负权重，所有 h2 被当成噪音删掉，大纲只剩 h3。交给 Readability 前先去掉标题的 class。
  - 用保存的 TanStack 页面与 llms.txt 加了单元测试。

- **修复：选区靠近窗口顶部时，智能制卡菜单被标题栏挡住**：菜单原先固定向上展开，在小窗口或 Windows 高 DPI 下会被标题栏盖住点不到。现在上方空间不够时向下展开。这个问题由 Windows E2E 作业发现。

- **安装包瘦身**：
  - **Tinymist 改为首次使用时下载**：打开 Typst 文件时，从固定版本的上游发布下载约 31 MB 的归档，流式校验 SHA-256，解压后原子安装到 userData；状态栏显示下载进度，完成或失败时弹提示。已配置自定义路径、或开发环境已准备随包资源时不下载。安装包只带许可证。
  - **asar 只带主进程运行时闭包**：`files` 先排除全部 `node_modules`，再按白名单加回。此前渲染端依赖（Univer、lucide、mermaid 等，已由 Vite 打进 `out/renderer`）也重复进了 asar。`check:bundle` 新增 6.4：自动核对白名单覆盖每个包的传递依赖，缺一项即失败。
  - **原生包按平台裁剪**：node-pty 只保留本平台预编译产物，去掉调试符号（.pdb）、源码与构建中间文件；pdf-inspector 只保留本平台二进制，去掉 musl 版；pdfjs 只留主进程用的 legacy 构建；pdfjs 的可选画布 `@napi-rs/canvas`（62 MB）不再打包。
  - **压缩**：AppImage 与 deb 改用 xz。
  - **体积**：Linux 本机同一提交对比，AppImage 274 → 116 MiB，deb 205 → 115 MiB。Windows 安装包体积由 CI Windows 作业打包后写入运行摘要。

- **Windows E2E**：CI 新增 `windows-latest` 作业，分 1x 与 1.5x（150% 缩放）两档，跑启动冒烟、渲染隔离、在线文档批注、Typst（真实 Tinymist）、终端、修改建议审阅/行内补全、聊天链接、终端审批与窗口宽度稳定用例，失败时上传产物。E2E 可用 `E2E_DEVICE_SCALE_FACTOR` 模拟高 DPI。新增窗口宽度稳定 E2E：在奇数窗口宽度、滚动条临界内容和拖动分隔条之后，外框宽度静置时不得来回跳。各 Job 用 `.node-version` 固定 Node。

- **输入法与 EPIPE 回归测试**：新增 CDP 真实输入法组合 E2E，覆盖编辑器实时预览标题行、粗体行与聊天输入框，组合中按 Enter 不发送，提交后文本恰好一次、无拼音残留，保存内容正确。新增“回合中杀掉 Agent 进程后再写 stdin”E2E：主进程无未捕获异常、不弹错误框，可重连并继续对话。

- **修改建议/批注提议按 toolCallId 精确关联**：Agent 在 MCP `tools/call` 的 `_meta` 里带 toolCallId（`toolCallId`、`acp/toolCallId`、`claudecode/toolUseId` 等）时，宿主把它交给 `montree_text_propose` / `montree_text_edit` / `montree_propose_mark`。修改建议按它去重：同一调用重放或迟到时不再新建卡片。批注提议在结果中回显 toolCallId，由 chat-core 0.1.26 精确挂到对应工具消息，不再靠“最近一条同名工具”的猜测。没有 `_meta` 时仍走原来的启发式。新增 E2E 覆盖去重、审阅模式拦截直接编辑、清空对话撤回全部建议。

- **本地测试环境**：本地约 29 个单测文件的“原生模块”失败，根因是 Node 20（缺 `node:sqlite`、`Object.groupBy`、`Iterator`、`WebSocket`、`stripTypeScriptTypes`）；终端 E2E 失败是缺 `make`/C++ 编译器，node-pty 在 Linux 没有编译出来。新增 `.node-version`（24），CI 用 `setup-node` 固定版本；Node 低于 22.13 时 vitest 直接给出可执行提示；新增 `bun run doctor` 检查 Node、编译工具、node-pty、Electron、Typst 运行时与 xvfb 并给出修复命令。

- **E2E 稳定性**：截图不再删除 toast DOM（会让 React 在 insertBefore/removeChild 上崩溃），统一用 `screenshotWithoutToasts` 以样式隐藏。在线文档三击选段的偶发失败查明是 iframe 交互监听尚未绑定，阅读器绑定后在 iframe 上标记 `data-web-doc-interactive`，用例先等标记再三击，去掉重试循环。新增用例一律 `retries: 0`。ppt-slideshow / agent-rich-result / annotations 各重复 5 轮共 50 次，本地 0 次失败。

- **聊天链接安全打开**：升级 `@yitom/*` 到 0.1.26（修复 `ChatMarkdown` 覆盖外层 `onLinkClick`）。Agent 聊天里的 http(s)/mailto 链接交系统浏览器打开，`file:`、自定义协议等一律拦截；主窗口 `will-navigate` 与 `window.open` 统一走白名单策略（仅应用入口页、开发服务器与 devtools），被拦截的目标记日志。新增 E2E。

- **Agent 终端命令需审批**：Agent 请求 `terminal/create` 时先弹审批卡（允许一次 / 信任此工作区 / 拒绝），拒绝或未确认则不启动进程；信任的工作区记在 `agent-terminal-trust.json`，每次决定写入 `logs/agent-terminal-audit.jsonl`。新增单测与 E2E。

- **Agent 批注提议：采用时保存卡片里的改稿**：升级 `@yitom/*` 到 0.1.25，聊天气泡内提议卡经 `onAdoptMarkProposal` 把用户编辑后的批注交给宿主写库；写库成功才标记已采用，失败保持待确认并提示原因。移除此前只能保存 AI 原稿的宿主侧兜底。E2E 增加“改稿后采用、重载后为改后文本”断言。

- **E2E 稳定性**：React 在线文档标注用例三击选段改为重试至选区工具栏出现（iframe 刚载入时首次三击可能丢失）。

---

## [0.4.19] - 2026-10-22

- **AI 修改建议（审阅层）**：Markdown / Typst 新增 MCP 工具 `montree_text_propose`（参数同 `montree_text_edit`，同样校验 revision / expectedText / Unicode 边界），Agent 的修改先以“删除线原文 + 绿色替换文本”显示在 CodeMirror 编辑器内，附行内接受/拒绝按钮；多行修改用整行标记 + 块级预览。编辑器上方审阅栏可上一处/下一处导航、查看列表、全部接受/全部拒绝。建议绑定文档模型（切换预览、卸载编辑器不丢失），随用户输入映射位置；用户改动目标范围则失效、不自动合并；接受恰好一次且为单个可撤销事务；迟到的、指向其他文档的调用一律拒绝。设置新增「AI 编辑 · 审阅模式」：开启后 Agent 直接 `montree_text_edit` 也改为待确认建议。

- **切换文档不再闪动聊天面板**：此前阅读器（PDF / EPUB / 在线文档）把 Agent 面板挂在各自内框里，编辑器则挂在外壳右侧。在 Markdown、PDF、在线文档之间切换时，面板整树卸载再重挂（消息列表重建、滚动位置丢失），宽度也在外壳百分比和阅读器固定像素之间来回跳，整页都会重新排版。现在聊天面板始终挂在外壳，与文档类型无关。聊天面板隐藏时主区仍铺满（修正 Typst 预览缩放回归）。文档区与聊天区外框使用 `contain: strict` 隔离，工作区内容（工具栏、滚动条、异步渲染）的尺寸变化不再外溢。新增 E2E：用渲染计数探针断言切换时聊天面板零重渲染，外框零位移。

- **实时预览 Mermaid 稳定**：预览块 widget 的相等判断包含块位置，在图上方每输入一个字符，整块就被销毁重建、重新异步渲染（实测输入一句话时 SVG 被移除 51 次，高度先塌到加载态再撑开）。现在判等与位置无关，点击编辑时按当前 DOM 位置定位。Mermaid SVG 按源码加主题做 LRU 缓存，同键并发请求合并，`mermaid.render` 串行执行；源码变化时保留旧图直到新图就绪。块高度按源码缓存，重建时预留高度，不再跳动。新增 E2E 和单测。

- **扫描版 PDF / 在线文档：标注、智能制卡与 AI 笔记修复**：
  - **智能制卡 / AI 笔记偶发空回复**：子会话的 prompt 应答与 `session/update` 文本增量走不同通道，应答可能先于最后几段文本到达渲染端；卡片 JSON 这类短回复会整段落空，表现为“AI 无响应 / 制卡失败”。现在等增量静默（120 ms，最长 1.5 s）再读回复。
  - **扫描版 PDF（OCR）文字层**：OCR 逐词 span 之间没有空白，选区、摘录、引用和给 Agent 的页面文本粘成一串（如 `ReactisaJavaScriptlibrary`），Agent 按摘录定位批注也因此失败。现在拉丁词之间补空格（中日韩文不加），行尾换行，span 宽度延伸到下一个词，划选连续；页面文本按行输出。已有标记按坐标渲染，不受影响。
  - **扫描版 PDF 划选落不到词尾**：OCR 透明文字层的 span 用固定宽度，字形自然宽度与 OCR 框不一致，词尾字符（如行末单词的最后一个字母）选不中。现在与 pdf.js 一样按自然字宽 `scaleX` 缩放到框宽。
  - **右侧 Agent 提议的批注「采用并保存」不写库**：聊天包迁移后，气泡内的提议卡不再带写库回调，点“采用”只把卡片标为已采用，标记并未保存。现在由宿主按提议摘录定位后写库，失败时提示原因。批注对话框里采用 Agent 草稿时，如果草稿摘录与残留选区不一致，改为按摘录定位，不再覆盖上一条标记的批注。
  - 新增 E2E，使用 React 官方文档（在线文档快照和扫描版 PDF）和 mock Agent：划重点 → 批注 → 智能制卡 → Agent 经 MCP 提议 AI 笔记并采用 → 重载后持久化并重新锚定。

- **依赖**：`@yitom/*` 升级到 0.1.24（contracts 并入 `text-propose` 资源），移除桌面端类型断言。

- **AI 修改建议 · 第二阶段**：撤销已接受的建议会让它回到待审，重做则再次接受（与 CodeMirror 历史联动）。线程取消、清空、删除或 Agent 断开时，待审建议自动撤回，并在审阅栏显示原因；文件关闭时清理建议。新增「逐句」审阅：按中英文句界拆分，逐句采纳或拒绝后一次提交。选区浮动工具栏提供改写、润色、缩短、扩写、翻译和自定义指令（Ctrl/Cmd+J），请求发给当前 Agent，结果以建议形式返回。审阅栏改为紧凑单行，并新增可折叠的右侧审阅面板。新增多窗口隔离 E2E；修复单测在仓库内生成 `D:` 目录的问题。

- **行内补全（Ghost text）**：Markdown / Typst 输入停顿后，用已配置的自定义模型（Vercel AI SDK，不经 ACP Agent）补全灰色后续文本。Tab 接受，Ctrl/Cmd+→ 按词接受，Esc 或继续输入取消，Alt+] / Alt+[ 切换候选。输入时取消在途请求，尊重 IME 输入法组合；未声明语言的代码块内不触发；未配置模型时静默不触发。设置中可开关（默认开），状态栏可按文件禁用。

- **聊天包升级 @yitom/* 0.1.23**：流式结束保留已显示正文块（脚注不再触发整篇重挂载）；上滑看历史时发送不抢滚动。恢复对应两条 E2E。

- **Agent 退出不再卡死应用**：Agent 进程退出途中仍有写入时，stdin 的 `EPIPE` 曾成为主进程未捕获异常，弹出阻塞错误框并冻结整个应用；现统一监听 Agent stdio 错误，断开原因并入连接错误提示，面板回到可重连状态。

- **CI 恢复与发版闸门**：修复 Agent 聊天 E2E 一直红的根因——测试仍往旧键 `montree-acp-ui` 播种，而聊天单权威迁移后应用读 `montree-acp-metadata/v2` + `montree-chat-session/v1`，种子被忽略、面板退回默认运行时；新增共享播种 helper。Release 工作流改为先完整复用 CI（含 E2E），CI 红则不打包、不发布。
- **Release 产物清理**：上传清单只收 `latest*.yml`，`builder-debug.yml` 不再进入 GitHub Release。

---

## [0.4.18] - 2026-10-20

- **工作区终端**：新增供用户操作的多标签 Shell 终端，支持输入、粘贴、Git、尺寸调整与 WSL 工作区，隐藏保留进程、关闭释放资源。
- **Agent 原生工具指引**：工作区文件创建、Shell 和 Git 优先使用 Agent 原生工具；区分 Code mode 局部目录和顶层工具列表，避免误报缺少文件/终端能力。保留当前编辑器未保存内容的文档工具路径。
- **OpenCode 闲置后的工具恢复**：原连接恢复仍无法重新发现工具时，自动冷启动一次并恢复同一会话；确认 MCP 工具重新连接后才发送消息，保留取消控制，禁止回退新会话或重复发送。
- **在线文档解析增强**：增强 MDN / GitHub / Sphinx 代码块语言识别与文件名工具栏；归一化 Baseline 状态卡、BCD 浏览器兼容性表格与文章底部元信息卡；被安全策略移除的交互式嵌入降级为原文占位卡。
- **在线文档目录层级**：支持 `<ol>` / `<summary>` 分组并恢复可折叠目录树；修复 MDN 状态图标 `title` 被误当目录标题的问题。

---

## [0.4.17] - 2026-10-19

- **长会话 MCP 恢复**：升级正式版 `@yitom/acp-client` 至 `0.1.14`，检测工具连接关闭并在发送前尝试恢复原会话，保留工具配置与取消控制，避免静默丢失工具。
- **Agent 会话能力**：完善代码模式切换、模型选项解析与 DeepSeek 接入，按运行时能力展示和传递会话配置。
- **思维导图与文档工具**：完善导图交互、历史结果恢复及正文工具接入，改进工具结果展示与文本编辑范围校验。

---

## [0.4.16] - 2026-10-18

- **聊天状态与历史迁移**：消息、工具和计划统一由聊天会话包处理，移除重复镜像；旧历史按窗口迁入，保留原数据备份和最近成功快照，侧栏与浮窗共用同一消息源。
- **聊天输入与会话稳定性**：复用受控输入和发送/取消控制器，保留附件与中文输入体验；切换线程、运行时或会话后，旧缓存和迟到结果不会写入新对话。
- **聊天列表渲染收尾**：通用列表编排（跟滚/分页/恢复/运行状态）迁入聊天 UI 包，宿主只保留状态订阅、滚动落盘与业务接线；视觉、文案与交互不变。
- **聊天历史滚动**：恢复时直接显示原历史窗口，生成中的新内容不再抢占上翻位置；主动发送新提问恢复跟随，离开列表时取消待执行的分页动画帧。
- **思维导图动态折叠与历史快照升级**：为内置思维导图注入可交互的折叠/展开圆钮，支持点击和键盘（Enter/Space）无级折叠子树；基于贝塞尔曲线端点拓扑算法自动逆向几何层级，使历史会话生成的旧导图进入面板时就地热升级，直接支持展开与折叠。
- **Markmap 全功能思维导图集成**：引入 Markmap 大纲式思维导图组件，支持 D3 平滑手势拖拽、滚轮缩放、节点点击折叠/展开、暗黑主题、Markdown 源码与图谱切换、复制源码、导出 SVG 矢量图与全屏全景模态浏览；Markdown 渲染器原生支持 ````markmap` 代码块，并经 React.lazy 原位 Portal 挂载，首屏 JS 仍维持 0.36MB（预算 1.80MB）。
- **书籍全景导图大纲联动**：阅读器目录工具栏新增「全景思维导图」入口，点击可将任意书籍（PDF/EPUB/MOBI/在线文档）的多层级目录一键转化为交互式导图。
- **ACP 客户端解耦与迁移包快照**：解耦 ACP 客户端纯逻辑为独立包 `@yitom/acp-client`，在 `vendor/chat-packages/` 沉淀离线安装快照并建立 `sync:chat-packages` 同步流程，保障 CI 与纯净环境开箱即装。

---

## [0.4.15] - 2026-10-17

- **Typst 编辑与语言提示**：新增 `.typ` 文档的新建、打开、保存、另存为与草稿恢复；提供语法高亮、代码补全、参数提示、悬浮文档、定义跳转、格式化和错误诊断，保留撤销历史与外部修改冲突保护。
- **实时排版与 PDF 导出**：编辑未保存内容即可更新分栏预览，支持源码/分屏/预览切换、缩放、中文与公式、相对图片和多文件项目；可配置字体目录与固定入口，导出 PDF 使用当前编辑内容，跨目录另存为后正确切换相对依赖。
- **Typst 本地运行时**：按平台准备并校验固定版本 Tinymist，随应用分发，支持会话隔离、关闭清理和一次自动恢复；Windows 开发构建与打包应用、WSL Ubuntu 的 Linux 编译与界面流程已通过真实验证，兼容许可证换行和官方 Linux 构建缺失版本元数据的差异。社区包首次使用可能需要联网，远程工作区暂不提供 Typst 编译与代码提示。
- **Agent 原生流式动画**：正文和思考内容改用 Streamdown 原生逐字淡入，移除旧打字机队列、重复块动画与配套冗余代码；保留代码、表格、公式、图表及滚动交互，完成后移除字符动画包装。
- **工具执行反馈**：保留真实工具名和有界参数摘要，绘图时显示图形类型与主题，工具完成后保留任务信息；进入工具或正文阶段时结束上一段思考状态。

---

## [0.4.14] - 2026-10-16

- **本地与在线 mdBook 阅读**：正确识别独立章节目录，支持子章节和前后章导航；允许显式打开 localhost、127.0.0.1、[::1] 文档，保留公网转本机与跨端口拦截。
- **在线代码高亮**：复用本地语法高亮与亮暗主题，保留代码原文和逐字复制；在线批注保存与重载恢复通过界面回归。
- **正文交互组件**：流程图与生成式组件可嵌入回答段落之间，加载阶段复用动态占位，完成后自动呈现；保留交互、放大与历史恢复，避免重复卡片。
- **Agent 接入与阅读交互**：完善应用规则与技能资源接入、跨章节工具、agy 图表结果恢复及聊天输入和菜单体验。

---

## [0.4.12] - 2026-10-14

- **跨平台发布校验修复**：WSL 探针允许注入的模拟运行器在 Linux CI 中执行，真实 `wsl.exe` 调用仍限制在 Windows。
- **远端工作区资源完整性**：发布打包与 Electron CI 构建先生成远端服务 bundle 和校验清单，确保安装包包含 WSL/远程工作区所需运行资源。

- **生成式交互界面**：Agent 可通过 `montree_present` 展示结构化组件或 React 交互页面；React 页面在隔离 iframe 中直接呈现，支持构建状态、错误展示、重跑与历史恢复。
- **交互回到原会话**：页面提出分析请求或请求修复时，先由宿主展示内容，经用户确认后发送到原 ACP 会话，保留页面输入与组件状态。
- **聊天展示与流式稳定性**：更新思考、活动、引用与加载展示，回答结束自动收起思考；保持正文渲染实例稳定，减少流式输出时的抖动。
- **构建体积优化**：压缩生产代码、裁剪多余高亮主题与调试映射，编译器按需加载；本轮构建输出约 37.65MiB。

---

## [0.4.11] - 2026-10-14

- ### 修复 ACP 离线切换运行时闭包串线与配置回写反向覆盖
  - **动态绑定与即时状态对齐**：彻底修复在未连接或断开状态下切换 Agent 运行时（如从 ChatGPT/Codex 切换至 OpenCode）时，由于 React Hook 闭包缓存导致向后端发起旧运行时连接请求、并因旧配置回写导致标题与底部模型参数栏（Fast mode/Auto review 等）严重错位的缺陷。
  - **全链路显式透传**：`useAcpSession` 中的 `connect` 与 `switchRuntime` 统一解耦 React 局部状态，支持显式透传目标 `nextRuntimeId` 并直接读取 Zustand Store 实时状态，杜绝任何状态机分支下的运行时串线。
- ### 远程环境工作区断开/关闭支持与开机自动恢复配置
  - **工作区生命周期闭环**：实现 `closeWorkspace()`，支持在无原生对话框阻断下安全重置当前工作区与清理 `lastWorkspaceRoot` 记忆，提供随时退出 WSL / 远程工作区的能力。
  - **多处退出与管理入口**：在文件资源管理器空状态、资源管理器 `⋯` 操作菜单（「断开远程连接 / 关闭工作区」）、底部状态栏 WSL 胶囊以及远程连接模态框（RemoteConnectModal）顶部均提供直观的断开连接操作。
  - **开机恢复精细化控制**：在设置（SettingsDialog）中增加「启动时恢复上次工作区与远程环境」独立开关与「清除自动连接记忆」按钮，用户可自由选择是否在重启时自动连入远程 Linux 路径。
- ### 资源管理器内置远程文件浏览入口直达
  - **规避 Windows 对话框限制**：在资源管理器空状态提供「打开远程文件夹 (WSL / SSH)」快捷按钮，并在右上角 `⋯` 菜单中新增「打开远程文件夹 (WSL / SSH)…」菜单项，随时一键唤起内置深色目录树直达 Linux `$HOME` 目录。
- ### 远程工作区 A+B：WSL 文件操作真正发生在 Ubuntu
  - **本机只留界面，远端执行文件操作**：对标 VS Code Remote，窗口/CodeMirror/预览/未保存 buffer 留本机；目录浏览、读写、监听、搜索、Git 一律经 Node 远端服务在工作区所属的 Ubuntu 内执行，不再走 `\\wsl.localhost` 共享目录。WSL 与后续 SSH 共用同一套服务与版本化协议。
  - **Node-only 远端服务**：纯 JavaScript 自包含产物随桌面应用分发，远端仅要求 Node 22+（不要求 Bun/Electron，不带 PDF/OCR 原生插件）；安装走管道传输并校验 buildId，缺 Node 时给安装指引而不擅自 sudo。
  - **按窗口隔离**：一个窗口绑定一个工作区（本机 / 某 WSL 发行版），连接、监听、草稿、查询缓存按窗口与连接代际隔离；关闭 A 不影响 B；断线报明确连接错误，不静默回落、不伪装空目录或保存成功。
  - **实测数据**（Ubuntu 22.14.0，含空格中文路径）：200 文件目录浏览中位数 1ms、1MB 文本读 13ms / 写 20ms、WSL 内 Git status 12ms。
- ### 外部修改冲突保护与远端保存语义对齐
  - **重复保存不再覆盖外部修改**：读写携带版本基线，磁盘被外部改写后普通保存持续拒绝并保留 buffer；只有在冲突横幅中明确「重载磁盘版 / 覆盖磁盘版」才会继续，覆盖携带刚重读的磁盘版本。静默自动保存遇冲突只亮横幅，不弹错打扰。
  - **Markdown 同样受保护**：远端保存遵循 `expectedContent` 先读比对（与本机语义一致）， provider 路径的冲突同样进横幅，覆盖后同步编辑器模型基线。
  - **缺失文件错误码收敛**：远端 `stat` 等缺失文件统一报 `FILE_NOT_FOUND`，不再漏出裸 `ENOENT`。

---

## [0.4.10] - 2026-10-13

- ### View Transitions 浏览器原生硬件加速主题平滑切换
  - **GPU 贴图合成与零卡顿过渡**：彻底抛弃给每个 DOM 元素挂载 `transition: ...` 引发主线程逐帧重算与掉帧的传统做法，接入浏览器原生 View Transitions API。切换主题时由 GPU 将新旧快照做 180ms 交叉淡化（Cross-fade），不论代码编辑器、PDF 渲染、终端或高亮块多么复杂，开销恒定且 100% 步调一致。
  - **过渡屏蔽层与双重帧保护**：在切换期间自动注入 `.theme-transitioning` 屏蔽所有局部元素的次生 transition，并在过渡完成后的双重 `requestAnimationFrame` 延迟卸载，杜绝动画叠加撕裂与二次抖动；对开启 `prefers-reduced-motion` 的系统平滑降级为即时切换。
  - **首屏防闪烁（FOUC）**：在 `index.html` 头部注入极轻量同步初始化脚本，在 DOM 首帧绘制前从持久化配置中还原主题，彻底消除冷启动闪烁。
- ### PDF 阅读器顶栏一体化「微晶缩放胶囊」（PdfZoomControls）
  - **优雅集成分段缩放控制**：在 PDF 顶部工具栏中区打造现代化毛玻璃缩放药丸，与翻页器呼应，彻底终结缩放功能折叠深藏的问题。
  - **丰富档位与一键适配**：包含 `[-]` 步进缩小（-15%）、`[120% ▾]` 实时比例显示与预设档位下拉面板（50% ~ 300% 快速选档 + 高亮指示）、`[+]` 步进放大（+15%），以及外置的「自适应宽度 (Fit Width)」快捷按钮，学术论文与宽屏阅读 1 次点击即可无缝贴合视口。
  - **桌面原生手势与键盘增强**：支持 `Ctrl + 鼠标滚轮` 视口内平滑连续无级缩放，以及 `Ctrl` + `+` / `-` / `0` 全局快捷键控制；按钮集成触感微缩动效（`active:scale-95`）与防遮挡 Tooltip。
- ### 工作区目录树受限目录容错与防崩机制（WSL / Docker 权限自愈）
  - **消除 Linux / Docker 目录权限报错**：解决 WSL 远程工作区或本地项目中包含 Docker 容器挂载卷（如 `mysql-data/#innodb_redo`）时，因 Linux `0700` 严格权限导致的 `EPERM: operation not permitted, scandir` 报错弹窗。
  - **主进程防御性扫描**：在 `scanWorkspace` 递归扫描中增加精细异常捕获，自动静默跳过无读权限的守护进程目录，确保其余代码与文档资源正常加载呈现，对齐 VS Code 健壮性标准。
- ### WSL 与 Linux 远程工作区直通支持（Zero-Hardcoding）
  - **应用内远程环境连接器（RemoteConnectModal）**：VS Code 风格设计，动态执行 `wsl.exe -l -v` UTF-16LE 准确探测本地已安装的所有 Linux 发行版与当前默认分发版，自动过滤 Docker 等内部运行镜像，完全杜绝系统配置硬编码。
  - **Linux 路径双向转换与文件无感直读**：支持 `\\wsl.localhost\<distro>` 与 `\\wsl$\<distro>` 双标准 UNC 路径智能映射；规避 Windows 原生文件选择对话框限制，在应用内树形层级浏览 Linux 文件系统并直达用户 `$HOME`。
  - **SSH 配置解析建议**：自动检测解析本地 `~/.ssh/config`，提取配置的主机别名并在连接弹窗中提供即时建议。
- ### 底层 Git 服务接入与状态栏 WSL 一键推送
  - **底部状态栏（StatusBar）环境标识与分支联动**：底栏常驻当前环境胶囊（`[>< 远程环境]` / `[>< WSL: Ubuntu]`），并展示当前工作区 Git 分支名、未暂存/暂存修改文件计数以及与远端的领先/落后提交数。
  - **WSL 原生 Git 调度与免密推送**：针对 WSL 工作区自动调度 `wsl.exe -d <distro> --cd <linuxPath> --exec git ...`，支持在 Windows 桌面上一键免密 `Push` 博客文档修改至远端仓库，无缝复用 Linux 宿主内的 SSH Key 与凭据。
- ### ACP Codex Agent 深度渗透 WSL Linux 环境
  - **跨平台运行时无感调度**：Agent 子进程自动感知工作区类型，遇到 WSL 路径时自动通过 `wsl.exe -d <distro> --cd <linuxCwd> bash -lic "exec ..."` 进行跨环境穿透调度，使用 Linux 原生 Bash 环境与工具链。
  - **环境与会话转译**：原生复用 WSL Linux 用户目录下的 `$HOME/.codex` 凭据配置；ACP 会话建立与工作区 Cwd 自动转译为 Linux 内部原生路径。
- ### ACP 会话与工作区（Cwd）深度绑定、自动 Resume 与多项目隔离
  - **会话与目录生命周期绑定**：解决 Agent 对话跨项目串线与残留痛点；Store 引入 `currentWorkspaceRoot` 与 `switchWorkspace` 状态机，切换目录或打开新文件夹时自动激活属于该目录的历史会话；全新目录自动创建专属空白线程。
  - **无缝重连与精准 Resume**：在线切换工作区时自动断开旧会话并重连新目录，连接时携带目标工作区最近活跃会话的 `sessionId` 发起精确 **resume**（新目录走 `session/new`，杜绝把旧目录会话错配给新目录）；离线切换工作区零网络开销，本地活跃线程平滑对齐。
  - **历史对话双维隔离**：对话历史抽屉（`AgentHistoryMenu`）接入 `selectThreadsForWorkspaceAndRuntime`，顶部展示当前项目名并仅列出属于当前工作区的会话；新建对话自动打上当前工作区戳记。
  - **WSL 路径等价性与全链路集成测试**：实现 `isSameWorkspace` 自动抹平 WSL UNC 别名（`//wsl$` 与 `//wsl.localhost`）与 Windows 盘符大小写差异，避免冗余空会话；构建全链路集成测试（`acp-workspace-integration.test.ts`），5 组高覆盖率端到端用例 100% 绿灯保障质量。
- ### 全自动无感静默原地更新与多态微晶进度条（Auto-Update UX）
  - **安装向导彻底静默与原地无感覆写**：针对 Windows NSIS 安装包体系，在 `installer.nsh` 中引入 `${if} ${isUpdated} SetSilent silent ${endif}` 升级自适应逻辑。首次全新安装时保留安装向导供用户自由选择安装盘符与路径；后续版本自动升级时，在后台以完全静默模式就地覆写更新，杜绝弹出任何繁琐的安装向导页面，达成「除重启生效外 0 手动操作」的现代化桌面更新标准。
  - **全状态平滑微晶进度条（Progress Card）**：替换原有的生硬纯文本数字跳变，接入硬件加速的平滑 Radix/Shadcn 进度条组件（`Progress`）；在主进程广播层透传已下载字节数（`transferred`）、安装包总大小（`total`）与实时下载速率（`bytesPerSecond`），呈现 `38.2 MB / 85.0 MB (4.5 MB/s)` 详实传输指标。
  - **下载中/安装中/就绪启动三态流转**：分步清晰指示「正在下载更新」→「正在准备静默安装」→「新版本安装包已就绪（点击立即重启并启动新版）」，搭配全局轻量 Toast 提示与优雅的火箭启动动作按钮，全面对齐现代桌面标杆体验。
- ### 布局与左侧活动栏语义净化
  - **左侧活动栏按键重构**：移除左侧活动栏底部别扭且多余的 Agent 面板开关按钮，替换为符合主流编辑器直觉的「设置（Settings）」齿轮入口；左侧活动栏纯粹服务于左侧内容（资源管理器、书库、札记）与全局设置。
  - **就近控制原则**：右侧 Agent 面板专职由顶栏右上角带状态指示灯的 AI 伴读按钮、快捷键 `Ctrl+Shift+A` 以及面板自身收起按钮控制，消除横跨屏幕的视觉与交互割裂。

---

## [0.4.9] - 2026-10-12

- ### TTS 伴读多提供商状态隔离与毫秒级时间轴防塌缩
  - **提供商音色状态解耦与主进程防腐自愈**：严格按提供商（Azure / Local OpenAI / Gemini）路由音色与模型字段，彻底修复后台预取（`prefetchNextChapter`）、设置试听与密钥测试中音色混用导致的 `无法从音色名解析语言 locale：Aoede` 异常；主进程引入规范校验卫视（`resolveAzureVoice` / `resolveGeminiVoice`），自动过滤与自愈跨厂商脏数据。
  - **官方时间轴对齐重构与防塌缩安全网**：重构 `alignSentencesWithBoundaries`，解决纯词级边界（`WordBoundary`）按数组下标错配给句子导致全篇在 3 秒内极速穿透下冲的缺陷；基于字符区间（`textOffset`）实现词级时间戳聚合对齐，并增加 50% 音频时长防塌缩保护，杜绝正文高亮狂跳。
- ### 在线文档跨页读取平滑降级与 Agent 联网检索协同
  - **外部章节友好引导与红叉熔断消除**：当 Agent 通过 `montree_read` 读取未在当前桌面阅读器视口加载的在线网页章节时，若轻量抓取受到反爬或单页应用（SPA）动态渲染限制，不再硬报错中断 Agent 思考，而是平滑降级返回带有章节标题、完整目标 URL 及明确使用 Web Fetch / Web Search 工具建议的结构化引导，实现桌面阅读与 Agent 联网能力的无缝接力。
  - **检索迭代容错与 UI 人话转译**：全书迭代搜索（`scope: search`）跳过抓取失败的外部单页，杜绝整站搜索因某一外部页面网络异常而崩溃；针对在线外部章节工具调用增加前端聊天气泡转译规则，明确展示为「在线章节建议联网读取」，避免冗长技术堆栈干扰用户。
- ### 在线文档双轨目录体系（局部板块优先 + 全站大纲一键切换）
  - **当前板块局部优先与全站大纲无缝共存**：重构 `discoverWebDocToc` 目录发现管线，解决传统文档站（如 Astro、Starlight、Docusaurus 等）因页面携带 `llms.txt` 全量地图而无条件覆盖当前子模块侧边栏的问题；默认 100% 优先展示对齐真实浏览器 DOM 的高精度局部板块侧栏（如精准聚焦当前开发子板块），同时完整保留站点级 `llms.txt` 全局大纲。
  - **精致目录胶囊切换器与单轨自适应**：在目录大纲面板顶部引入双轨切换胶囊按钮（`[当前板块 (N)] ⇄ [全站大纲 (M)]`），支持一键秒级切换整树视图与高亮位置，底栏翻页与快捷寻路随轨自适应；仅有单轨时自动隐退切换器并保持原生条目角标，兼顾聚焦深度与整站全景通读。
  - **修复当前板块误截断至首页概览与同源别名高亮匹配**：彻底修复多板块复合文档站（如 ChatGPT/Codex Docs）因目录发现入口过早截断至根路径 `/docs/` 导致将首页 Overview 概览侧栏误当作当前板块的缺陷；以当前页作为发现基准，在独立无侧栏内页时自动回退根路径，并增强 `findWebDocFlatIndex` 别名容错匹配（如 `/docs/codex-sdk` 映射 `/codex/codex-sdk`），确保当前章节 100% 精准高亮与上下翻页联动。
- ### Agent 聊天视口与正文渲染全面现代化（assistant-ui 视口 + Streamdown 渲染 + 历史切片底锚修复）
  - **聊天视口与批注助手统一至 assistant-ui**：主聊天视口（`AgentMessageList`）与阅读器批注辅助对话框（`AnnotationNoteDialog`）全面接入 `@assistant-ui/react` 的 `ThreadPrimitive.Viewport`，获得原生 AI 流式平滑跟滚、悬浮回到底部与滚动状态恢复能力。
  - **底锚与分页切片截断根因修复**：恢复底部锚定机制（`effectiveStart`），保证在贴底或流式生成时消息不被分页窗口截断；精确判定用户上滑意图，在发送新提问或点击「回到底部」时无条件复位底锚，彻底修复消息卡住、回复看不见或新消息被吞的问题。
  - **全面清除废弃旧逻辑与冗余依赖**：移除已废弃的旧 `conversation.tsx`、`useStickToBottomScroll` 及 `AssistantMarkdownText`，从工程依赖中安全剔除 `use-stick-to-bottom` 与 `@assistant-ui/react-markdown`，精简包体积与运行时开销；正文由 `Streamdown` 统一承载高质感 Markdown 与数学公式/Mermaid 图表渲染。
- ### NSIS 安装向导精简与 VS Code 级静默自动更新
  - **更新静默安装与自动重启一条龙**：`installAppUpdate` 调用 `quitAndInstall(true, true)` 开启完全静默升级模式（`/S` 参数），退出前安全放行所有窗口；更新直接基于注册表记忆的当前安装目录原地覆盖并自动拉起新版本，绝不强制改写至 C 盘，杜绝弹出冗余安装向导。
  - **全自动后台静默下载与就绪提示**：开启 `autoDownload`，检测到新版本时在后台静默完成下载；下载就绪后仅显示轻量一键重启提示，彻底消除干扰性加载弹窗，并在应用退出时自动安装（`autoInstallOnAppQuit`）。
  - **首次安装直达目录选择**：引入 `installer.nsh` 自定义宏，强制跳过“为哪位用户安装该应用”的繁琐选择页，双击安装包直接进入目标文件夹选择界面，方便用户自由指定 D 盘等自定义安装位置。

---

## [0.4.8] - 2026-10-11

- ### 多窗口 Agent 隔离与快捷键修复
  - 每个窗口独立管理 Agent 连接、运行时子进程、消息、权限和 MCP 端点；文档工具固定读取请求所属窗口，关闭后不会改读其他窗口。
  - 新窗口默认独立对话，聊天、批注 AI 与制卡会话指针分别存储；主窗口保留旧历史。拒绝跨窗口使用会话 ID，并防止同时恢复同一个历史会话。
  - 新建窗口、设置、打开/保存、搜索快捷键接入 Electron 原生输入通路，网页 iframe 获得焦点时仍可使用。增加模拟 Agent 的真实多窗口集成测试和 IPC 请求编号碰撞、窗口关闭、恢复竞态回归。

- ### Markdown 渲染与在线文档解析强化
  - 引入社区成熟插件：接入 `markdown-it-footnote`（脚注与双向跳转）、`markdown-it-sub`、`markdown-it-sup` 及 `markdown-it-mark`；修复内联 SVG Data-URI 导致的 CommonMark 截断大黑块。
  - 在线文档接入 Mozilla Readability 工业级自适应正文提取算法，精准剥离导航栏、页脚与无用侧边栏；针对 arXiv / LaTeXML 学术代码清单自动规范化为带语言标识和一键复制的标准代码块卡片，并补全语法着色。
  - 在线文档支持一键导出为 Markdown：将当前阅读的在线网页正文转换为纯净的 Markdown 文档并保存到工作区，保留标题层级、公式块、规范代码块与图片引用。
  - 在线交互代码沙箱（React Sandpack / Playground）：将内联示例转换为本地安全隔离的代码运行器；切换为全异步加载的极速 UMD 运行时（React / ReactDOM / Babel Standalone），解决境外 CDN 解析阻塞与模块导入冲突，内置旋转加载反馈与网络离线重试提示；支持根据主题自适应切换显示深浅色图片（`.light-image` / `.dark-image`）。
  - 侧栏在线文档快捷交互优化：侧栏支持无工作区时在线文档状态导航，并在工作区文件树底部常驻「在线文档」轻量面板，支持即时输入/粘贴文档 URL 及最近历史快速一键回跳，同阅读模式顶栏地址栏协同互补。
  - 在线文档双导航（全站侧栏 vs 本页大纲）通用智能裁决：强化链接跨页语义分析与语义特征匹配，精准排除 `On this page` / `docs-toc` 纯锚点页内大纲对整站目录的误抢占，完美捕获 OpenCode、Astro、Docusaurus 等现代三栏式文档站的全站多级目录树。
  - 在线文档根路径智能探测与阅读器沙箱净化：支持识别版本号（`/v2/`）、多语言前缀与常用文档根，避免误将重定向/过渡页视作目录发现入口；移除阅读器中冗余且违反 CSP `base-uri 'self'` 约束的 `<base href>`，修复交互代码沙箱动态拼接中的换行转义异常，保障全站 26 篇多级树形目录与单页大纲精准协同呈现。
  - 修复 Mermaid 箭头断裂自愈正则误伤时序图虚线双箭头 `-->>`（误拆为 `--> >`）导致的解析语法报错。
  - 在线文档代码块装饰性行号剥离：针对现代文档站（Shiki、Prism、Pygments、Highlight.js 等）内嵌在 `<pre>` / `<code>` 内部的 `aria-hidden` 行号元素与双栏表格行号进行自动化智能剥离与降维解构，解决原站外部 CSS 剥离后行号混入代码正文的问题，确保代码块显示、一键复制及 Markdown 导出 100% 纯净无污染。
  - 侧栏手风琴（Accordion）多视区折叠与弹性自适应：将「资源管理器」、「在线文档」与「目录」三面板统一重构为对齐 shadcn 视觉规范的 VS Code 级手风琴面板，全部支持一键折叠展开、标题徽标与状态持久化；在线文档支持自由收缩为单行快捷入口，双长列表同时展开时无缝复用可拖拽纵向分割条（ResizableHandle），实现全场景高度自适应与轻盈收纳。
  - Agent MCP 工具 `montree_read` 扩容与 offset 分段续读：将视口单次默认文本返回上限从 8,000 字提升至 20,000 字（章节模式提升至 35,000 字），覆盖绝大多数长篇技术文档与专著章节；新增 `offset` 字符偏移量与 `maxChars` 参数支持，在内容超长发生截断时智能输出清晰友好的续读引导提示，赋予 Agent 多轮分段无缝接力读取全文的完整能力。

- ### Markdown 实时预览
  - 复用 markdown-it、KaTeX、highlight.js 和 Mermaid，补齐实时预览中的表格、代码块、公式及 HTML/Markdown 图片；共用阅读预览的组件与消毒链路，支持本地 SVG、带空格的资源路径和引用式图片。
  - 表格双击定位到对应源单元格，块内容支持进入源码编辑；模式切换保留原始文本、选区和撤销历史。改善正文排版、标题与嵌套样式，修正代码注释误入目录。
  - 明确“编辑源码 / 可视编辑”入口，打开文档默认所见即所得，独立预览也可切回编辑；TXT 保留纯文本。补齐自动链接与引用定义收起/编辑，修正标题源码下划线和暗色链接、正文及复选框配色。
  - 引用与嵌套引用整体渲染，GitHub 提示块复用社区 `@mdit/plugin-alert`；通过 Lezer HTML 语法树保留跨空行折叠区的完整范围，正文、代码、表格与 Mermaid 图表一起展开/收起，并保留原始源码编辑。
  - 实时预览接入社区脚注插件：全篇一致的编号、重复引用回链、短/多段长脚注、行内及表格脚注；支持跨视口跳转、原位源码编辑和撤销，沿用 HTML 消毒与本地图片加载链路。
  - 增加块级组件和共享渲染回归，以及真实 Electron 的图片加载、表格编辑、公式/图表、代码复制、HTML 安全清理与撤销测试。

- ### Markdown / TXT 的 AI 查询与编辑
  - 新增 `montree_text_read` / `montree_text_edit`：读取未保存的原始缓冲区，支持行范围、UTF-16 字符范围、Markdown 章节及精确多选区；TXT 按行分段，图片返回可按需读取的引用。
  - 批量修改校验版本、原文、匹配数量和范围，整批一次 CodeMirror 事务，与手动输入共享撤销；源码、实时预览、分屏及独立预览模式保持同一文档历史。保存检查磁盘原文，拒绝覆盖外部修改。
  - 新增 mock 模型输出经真实 HTTP MCP、IPC、编辑器、保存与重开的集成测试，并覆盖批量拒绝、选区定位和其他文档工具回归。

- ### 数据与 Office 格式视图（CSV/TSV/JSON/LOG/DOCX/XLSX/PPTX）及性能优化
  - 支持 CSV/TSV/JSON/LOG 及 DOCX/XLSX/PPTX 多种数据与 Office 格式本地视图与多主题适配，支持 Univer 1.0 工业级 Excel 画布预览。
  - 数据与 Office 视图组件全链路按需懒加载（`React.lazy` + `Suspense`），将 Univer 核心预设和庞大依赖与主流程彻底解耦隔离，首屏 `index-*.js` 体积由 16MB 暴降至 0.57MB，大幅加速应用冷启动。

- ### PPT 阅读、放映与 AI 编辑
  - **元素与组合内部精细编辑**：AI 可按原始元素 ID 查询、修改和删除嵌套组合内的元素；支持段落、文字片段和字符范围的文字与样式修改，保留范围外样式，并区分可见页、导航页和选区页。
  - **基础图表与数据同步**：新增 `montree_ppt_chart_edit`，支持二维柱状/条形图、折线图和单系列饼图的标题、图例、分类、系列名称、数值与颜色修改；同步更新图表缓存和内嵌 Excel 数据，并在应用中预览。
  - **现有母版与版式编辑**：新增 `montree_ppt_design_edit`，支持查询和修改现有母版/版式的背景、默认字体及指定段落，或为幻灯片应用现有版式；保留本页内容，显式文字样式优先于默认样式。
  - **基础动画与幻灯片放映**：新增 `montree_ppt_animation_edit`，支持出现、淡入、点击/同时/之后触发及延迟，支持淡入/推入转场和自动翻页；放映提供明确退出入口，按屏幕尺寸适配，退出后恢复阅读状态并清理播放任务。
  - **编辑校验与回归验证**：工具核对版本、匹配数量、共享部件影响页和动画效果列表，整批失败时不修改文档，支持撤销、保存与重开；复杂动画、复杂图表和母版结构重建保留原内容并拒绝覆盖。新增模拟模型工具输出经真实 MCP、应用预览与磁盘保存的集成测试。

---

## [0.4.7] - 2026-10-09

- ### 智能目录提取与 AI 整理 (TOC AI)
  - **目录 AI 独立会话与三级级联选择**：目录 AI 整理脱离主聊天上下文，建立独立副会话通道，避免会话污染；支持运行时（Runtime）、模型（Model）与思考档（Thinking Level）三级深度联动级联切换，支持参数化动态探测。
  - **实时流式任务动态面板**：新增 `TocAiLiveDashboard` 实时动态面板，集成 4 阶段进度条、脉冲状态指示灯、流式思考过程折叠预览、实时耗时秒表与优雅取消操作。
  - **OCR 印刷目录层级与结构深度提取**：重构 OCR 目录提取算法，强化水印过滤、标题层级智能推断与篇章前缀识别，精准捕获多级目录树形结构。

- ### Agent 架构与多模态能力
  - **多模态能力动态裁决与证据链检测**：彻底移除针对 Agent 运行时 ID 的硬编码正则匹配，默认全面开放多模态视觉图片能力（服务端显式禁用时除外）；自动检测 `agentInfo` 与模型元数据中的大模型多模态证据并输出诊断日志，全面兼容 OpenCode、Codex、AGY 及自定义运行时。

---

## [0.4.6] - 2026-10-08

- ### 语音朗读 (TTS)
  - **整章从头完整合成与自由拉动进度条**：消除视口中间切片导致只能读半章且无法前退的断层问题，始终从第 0 秒开头完整合成章节音频，时长真实对齐整章；支持在整章时间轴内任意点击/拖拽拉动进度，配备快退 15 秒（`-15s`）、快进 15 秒（`+15s`）与一键回到 0:00 重播。
  - **轻量紧凑型 Mini 播放器**：卡片高度大幅压缩至 ~110px，移除不准确且遮挡视线的正文分句预览文字与列表抽屉，专注沉浸收听。
  - **悬浮球本体稳固锚定与平滑拖拽**：小球本体作为基准锚点，展开/收起时位置纹丝不动，控制组件智能向屏幕空余侧翼展开；修复 React 状态更新警告，小球与控制面板统一坐标容器，支持拖拽小球或拖拽面板手柄 60fps 平滑跟手移动，拖拽越过屏幕中线绝不横跳。
  - **纯净阅读体验**：移除正文 DOM 闪烁跳跃的黄色高亮，阅读器正文保持 100% 纯净，底层高亮管道与声学 VAD 算法保留为技术储备。

- ### 阅读器与底层依赖
  - **Foliate 阅读引擎自愈与多格式适配**：修复阅读器在 Electron 沙盒中的 `defaultView` 空指针异常、防范 `customElements` 重复注册崩溃，完善 MOBI/AZW3 目录异步跳转支持；将 `foliate-js` 子模块托管迁移至项目专属维护分支确保 CI 构建稳定可靠。
  - **ACP 协议客户端核心升级 (0.1.2)**：同步升级 `@yitom/acp-client` 至最新版，内置跨平台 `acp-engine` sidecar 伴生进程与 headless 服务，持续保持与 8 大主流 Agent 运行时（Codex、Claude、Cursor、DeepSeek、Gemini、Copilot、OpenCode、agy）的会话、认证守门员及 MCP 协议栈无缝兼容。

---

## [0.4.5] - 2026-10-07

- ### 阅读器与知识卡片箱
  - **Mermaid 架构图谱渲染与连线自愈**：修复笔记 Markdown 规范化正则拆断代码块连线语法（`-->`）导致解析失败的问题，建立代码围栏隔离保护机制并增加连线跨行断裂自愈容错；全面注入现代化卡片配色系统、平滑贝塞尔曲线与圆润交互微动效。
  - **全书札记箱防溢出与操作栏自适应**：修复长书名与操作按钮组挤压导致关闭按钮 `X` 溢出视口的问题，抽屉顶栏实现自适应弹性截断，保证关闭与快捷操作区 100% 可见。
  - **全屏图表检视层叠置顶**：修复大图模态弹窗（`DiagramModal`）层级被侧边抽屉遮罩压制导致沉入背景的问题，将其层叠提升为 `z-[100]` 并校正 DOM 渲染次序，确保全屏检视高亮居中突出。

- ### Agent (Antigravity CLI)
  - **全路径探测自愈**：连接 `agy` 时自动扫描系统 PATH 与平台默认安装目录（`%LOCALAPPDATA%\agy\bin\agy.exe`、`~/.gemini/bin/` 等），命中后自动注入 `AGY_BIN` 与补全进程 PATH，即使用户未手动配置环境变量也能无感直连。
  - **一键安装与环境变量自动配置**：未检测到 `agy` 时提供 `AgentAgyInstallBanner`，支持根据操作系统一键执行官方安装脚本，安装完成后自动将可执行文件目录持久化写入系统用户级环境变量并自动连接。

---

## [0.4.4] - 2026-10-06

- ### 全局品牌升级与重命名
  - **产品正式更名为 Montree（山木）**：源自庄子《山木》哲思“Mont 山 + Tree 木”，应用名称、窗口标题、桌面图标、深链接协议（`montree://`）全面更新。
  - **Monorepo 包架构迁移**：内部 6 个私有 workspace 包由 `@inkdown/*` 全量迁移为 `@montree/*`（`contracts`、`reader-core`、`pdf`、`ocr-core`、`annotations`、`web-doc`）。
  - **MCP 工具转译与兼容**：MCP 服务端自动将底层工具映射为 `montree_*`（`montree_read`、`montree_get_selection` 等），与 Agent 提示词 1:1 对齐，并兼容历史调用。
  - **用户数据库平滑迁移**：启动时自动将本地已有的 `inkdown.db` 无缝升级为 `montree.db`，划线与读书笔记平滑过渡。
  - **阅读器 CSP 优化**：内容安全策略放行 `blob:` 协议的样式与字体，修复部分电子书内嵌字体与排版告警。

---

## [0.4.3] - 2026-09-23

- ### Agent
  - **agy 改走 bunx 直调**：删掉自建 managed 安装器（顺带解除仅 Windows 限制），与 codex 同构；装不上的 EINVAL 根因已修
  - **bunx 三家锁定最新**：agy / codex / deepseek / claude 模板统一加 `@latest`，每次冷启动直取 registry 最新（24 小时缓存坑已避开）
  - **agy 首次安装有提示**：连接徽标旁明示约 100MB 下载等待，不再干转圈

- ### 工程
  - **发版脚本修坑**：`release:push` 改为只推不断版，发版后再推不会被空节拦住、也不会误连发一版

---

## [0.4.2] - 2026-09-22

- ### Agent（多运行时）
  - **一口气支持 8 个 Agent**：ChatGPT、Claude、Gemini、Copilot、OpenCode、Cursor、DeepSeek、agy，面板内一键切换，各自历史与会话隔离，名字不再带技术后缀
  - **复用本机登录**：直接沿用各家 CLI 自己的登录态（ChatGPT 的 `~/.codex`、Cursor/OpenCode 等同理），登过就直连；没登录弹对应指引
  - **agy 自动安装与更新**：首次连接自动下载桥组件（约 100MB，会提示等待），之后每次连接自动检查 npm 最新版
  - **模型/思考档/Context/快速开关**：输入栏直接切换（能力以各 Agent 下发的为准）；快速模式首次默认关闭并记住偏好
  - **会话恢复不叠字**：重连回放自动压制，漏网气泡自动收尾冻结；恢复的隐形上下文不再灌进聊天记录
  - **连不上说人话**：缺 key、缺 CLI、子进程秒退等失败直接给出原因与动作，不再只有裸错误码

- ### 协议底层
  - **直迁官方 ACP SDK**：删掉手搓 JSON-RPC 传输（旧代码归档为教学快照），与 Zed 同源；握手声明参数化模型选择，对齐新版 Zed 行为

---

## [0.4.1] - 2026-09-21

- ### 阅读器

  - **知识卡片统一文档纵序**：右侧卡片轨、悬浮窗卡片流、导出全部按"先章节后文中位置"排列，同章内不再按创建时间错位
  - **卡片↔正文双向跳转打通**：点卡定位正文（PDF/在线文档支持页内定位，不再只跳页首），点正文标记反向定位卡片，悬浮窗卡片同样可跳
  - **EPUB 标记渲染修复**：下划线与页边圆点同源定位，圆点随滚动跟随，跨章漏画收敛
  - **底栏翻页收进正文列**：不再横跨卡片轨；上一单元/当前单元/下一单元逻辑不变
  - **顶栏删除**：文件/编辑/视图/帮助整行移除，入口收进资源管理器 ⋯ 菜单；新建窗口改 Ctrl+Shift+N
  - **停靠面板可左右拉伸**，悬浮窗可拖拽改大小；聊天历史分页（初看末 5 条，上滑懒加载），打开即沉底无滚动动画

- ### 数据

  - **卡片锚点绑定落库**：book.db v7 新增 `anchor_key` 抽取列与索引，一卡一段、一段多卡，升级自动回填

---

## [0.4.0] - 2026-09-17

- ### Agent

  - **自定义模型供应商**：可配置 OpenAI 兼容 API 的 Base URL、API Key、模型与协议，支持 DeepSeek 等服务；配置使用隔离的 Codex 运行目录，不影响本机 `~/.codex` 订阅登录
  - **上下文更精简**：环境说明只在会话首次发送，后续仅发送短工具索引与动态阅读快照；目录整理使用独立的专用 Agent 会话与 `toc_*` 工具
  - **MCP 工具并发提示**：只读阅读工具增加标准只读/幂等注解，服务端支持并发处理独立的只读工具调用；批注与目录写入仍采用安全的顺序/批量提交

- ### 阅读器与在线文档

  - **结构整理**：阅读器、Agent、布局与 ACP 内部模块按产品域重新归类，降低查找和维护成本，不改变用户功能
  - **TanStack Query 缓存**：测验历史、同步状态、罗盘书籍信息与 OCR 组件状态接入缓存与失效机制，减少重复 IPC 读取

---

## [0.3.1] - 2026-09-11

- **首次 OCR 安装**：补全检测模型被截断的 SHA256，哈希失败不再空转重试，报错会标明文件名与字节数

---

## [0.3.0] - 2026-09-10

### 扫描 PDF：打开就能划，全书建议先入库

- **当前页静默识别**：无文字层的页面打开后自动认这一页，不必先等全书入库即可划词、划重点、写批注；失败不弹框，工具栏「识别本页」仍可手动重试
- **扫描书请优先建立罗盘**：全书搜索、按章阅读、内容取证都走索引；未入库时这些能力会明确提示，而不会悄悄整书 OCR。纯文字 PDF 建索引会跳过 OCR 运行时
- **导入中不叠跑**：全书识别进行中，单页与目录识别会等待完成或取消，避免内存打满；已完成的页翻到即可划，页词缓存按页合并
- **可重新建立罗盘**：删旧库后全书再识别（划重点 / 批注保留）；目录与库不一致时只做本地目录更新，不重新 OCR

### 目录：书签只是参考，自建课级目录为准

- **识别印刷目录**：即使 PDF 自带书签（页标签、版权页那种），扫描 / 混合文档也可探测目录页并用 OCR 构建章节目录；保存后侧栏、切章、入库都以自建目录为准
- **清除才退回书签**：丢掉目录缓存后才回到内置书签；未保存的校正草稿不会拿去入库
- **探测与校正**：可自动查找目录页范围、选择候选、AI 整理与页码偏移推算；导入中不可再开目录识别

### OCR 引擎与划词质量

- **识别引擎换代**：单页与目录改走 pdf-inspector 选择性识别（PP-OCRv6），中文与表格更好；Tesseract 及语言包已删除，中英文字库在模型内
- **运行时按需分发**：PDFium / ONNX Runtime / 模型首次识别时下载验签（约 110MB，一次性），之后离线可用
- **划词更干净**：斜向水印戳印从划词层滤掉；可预览并应用正文水印清洗。划词后聚焦输入框，点击聊天不会清掉选区；Ctrl+C 复制当前选区（空输入框不会抢走），工具栏「复制」后黄条仍保留

### Agent

- **已入库只读罗盘**：viewport / 当前页 / 章 / 搜索 / 取证都只读库，缺页报错，不再静默 OCR；「识别本页」只给人看词层，不写回索引
- **未入库扫描书**：可问选区和当前页；全书搜索与取证会请你先建立罗盘
- **快照更准**：阅读位置变化会重贴快照，PDF 带上当前页码

---

## [0.2.9] - 2026-09-06

### 工程优化（体积 · 性能 · 安全 · 可维护）

- **首屏体积 -77%**：PDF / EPUB / MOBI / 在线文档阅读器改为按需加载，主包 `index-*.js` 由 5.6MB 降至 1.31MB；Mermaid / KaTeX 确认早已独立分包
- **阅读后端统一**：EPUB / MOBI / AZW3 改走 foliate 同一套解析渲染（删 epubjs 与 mobi-parser 双栈），划重点 / 批注 / 进度 / 导出链路不变
- **同步与供应链更稳**：WebDAV 单次 15s 超时 + 指数退避重试；OCR 运行时下载验 SHA256（缺 manifest 的老 Release 放行告警）；划线墓碑 90 天 TTL 自动回收
- **安全收口**：在线文档抓取拦截内网 / 保留地址（含各类 IP 变体）与重定向跳板；`inkdown://` 深度链接仅接受 `/open`；渲染器内非应用 origin 跳转一律转系统浏览器；新增 CSP 强制策略（脚本同源 + Tab 运行时 hash 放行，hash 有单测锁定）
- **工程门禁**：新增 `bun run lint:docs`（子目录 README 与文件清单一致性）与 `bun run check:bundle`（体积预算 + 主进程打包白名单），均接入 CI；图标生成改纯 Bun/Node 跨平台实现；postinstall 兼容无 Node 纯 Bun 环境
- **测试**：单测 676 通过（144 文件）；e2e 新增 QuickOpen、WebDAV 本地同步、XSS 真浏览器回归、阅读器冒烟（自研最小 PDF / EPUB / Mermaid / 公式 fixture），12 条全绿
- **纵深安全**：渲染进程开启沙盒（`sandbox: true`，preload 改 CJS 打包并显式 external），全量 e2e 验证通过
- **Agent 读 PDF 更准**：新增 pdf-inspector WASM 结构化解析（专用 Worker，阅读顺序 + 紧凑 Markdown），Agent 当前页/整书正文优先使用，任何失败静默回退 pdf.js；渲染/选区/批注/OCR 链路不动；CSP 增 `wasm-unsafe-eval`（仅自带 WASM）；`out/` 总量门禁同步放宽至 30MB
- **混合 PDF 识别**：扫描判断抽样由前 3 页扩展为前 3 + 中间 + 末尾，混合文档自动放行单页 OCR（扫描横幅与后台预识别仍只跟纯扫描）
- **打包**：macOS 仅发 Apple Silicon 版（上游 Rust 解析器无 x64 预编译）

### WebDAV 轻量多端云同步系统 (Serverless Sync)

- **零服务器私有化架构 (Local-First)**：
  - 基于 Node 原生 `fetch` 实现了标准 RFC 4918 WebDAV 客户端，零外部库依赖负担
  - 支持 **坚果云（Jianguoyun）**、**Nextcloud** 与各类 **自建 NAS（群晖 Synology、极空间、绿联、Alist 等）**
  - 内置坚果云专属预设与应用密码生成引导；支持自建 NAS 自签名 HTTPS 证书信任开关
- **轻量核心元数据双向无损归并 (Smart Merge)**：
  - **划线与书签**：UUID 并集归并 + 毫秒级时间戳仲裁 + 墓碑软删除索引（Tombstones），彻底防止对端已删除划线复活
  - **阅读进度**：EPUB、MOBI、PDF 与在线文档各格式基于最新更新时间戳自动仲裁，跨电脑无缝续读
  - **AI 测验档案**：基于测验 ID 幂等去重追加，保持时间线连续
- **设置中心交互控制台**：
  - 提供连接实时测速（ms）与远程目录权限一键验证
  - 提供手动「立即同步」按钮（带加载动画与增量统计通知）
  - 支持应用启动时自动拉取同步（带 3 秒缓冲），本地阅读进度变动时节流持久化

### 闪卡

- **纯文本契约**：复习用的 `front`/`back` 不再内嵌 Anki HTML；导出 Anki 时再包一层，避免复习界面露出原始标签
- **本章闪卡计数**：修复按 TOC `key` 误匹配导致「本章」恒为空；改为按阅读位置的 `matchKey` 定位，并显示本章/全书可复习张数

### Agent 与阅读器

- **流式输出更顺滑**：正文增量 32ms 合并提交、聊天记录低频持久化；展示层按输入速度自适应匀速揭示（rAF 追赶、保留约 150ms 余量），稳定段落冻结复用、未闭合代码块跳过高亮，完成时平滑排空再切精确渲染。

- **Agent 批量标记提议卡**：修复 `inkdown_propose_mark` 的 MCP 结果未进入 ACP 会话更新时，批量高亮 / 批注建议卡不显示的问题；兼容快照结果早于工具事件到达的时序，并避免已采用的旧回合状态串入新卡片。
- **EPUB 稳定性**：切换书籍、快速卸载或开发热更新时，取消尚未执行的 epub.js 渲染启动队列，避免 `Rendition.start()` 访问已销毁 book 导致阅读器报错。

### 系统与运行

- **数据目录与并发沙箱**：主进程优先遵循命令行传入的 `--user-data-dir` 独立目录，彻底解决多端并发、E2E 测试与开发/生产版本同时运行时的 Chromium 缓存与单实例互斥锁冲突。

### 阅读器拆分（无行为变化）

- **划选工具条共享**：三阅读器复制 / 批注 / 高亮 / 加入对话 / 问 Agent 收敛为 `useReaderSelectionActions`
- **导出菜单共享**：笔记与 Anki 导出收敛为 `useReaderExportMenu`（toc / 当前章由各家传入）
- **PDF 单页 OCR 独立**：页缓存 / 识别去重 / 统一正文读取抽为 `usePdfPageOcr`；顺手修文档切换时去重表不清、旧文档在途任务串入新文档的问题

---

### 发布流水线修复

- **Release 检出补 submodule**：`release.yml` 质量与打包两处 checkout 加 `submodules: recursive`，否则 foliate 子模块为空导致单测挂、打包与 Release 跳过

---

---

## [0.2.8] - 2026-09-03

### AI 伴读考官与知识测验系统

- **多题组卷与批量判卷**：
  - 支持单重点与章节多重点深度组卷，默认出 3 道启发题，支持 `1题速测 / 3题标准(默认) / 5题深度` 一键切换
  - 试卷式题卡导航栏，实时显示作答状态标记、字数统计与 `Ctrl+Enter` 一键提交整卷
  - 真实大模型单次高效批量判卷，输出各题得分、采分点比对清单（✅ 准确涵盖 / ⚠️ 遗漏深化要点）、导师精炼点评与整卷平均分
- **两级轻量分类与知识档案**：
  - 一级物理分类：自动关联归档书籍与章节（`bookTitle` + `chapterTitle`）
  - 二级认知标签：大模型自动标注认知维度标签（`概念认知` / `逻辑因果` / `批判反思` / `细节辨析` 等）
  - 本地追加型存储：基于 `.inkdown/quiz-records.jsonl`，完全本地私有化保存
- **成绩回放中心 (Quiz History & Replay)**：
  - 随时回放历史测验，支持多题试卷逐题复盘、重温读者手写原始答案与 AI 判卷分析，支持一键定位原书划线
- **考官会话生命周期与分流隔离**：
  - 考官专属独立副会话，空闲超时放宽至 2 小时，避免频繁换会话；支持手动一键「重启会话」
  - 主进程与渲染进程双层物理分流拦截，出题与判卷过程 100% 隔离，绝不污染右侧主对话面板

### 阅读器与批注

- **本章重点综合卷**：高亮批注工具栏支持针对单条重点或整章所有划线快速发起综合测验
- **视觉优化**：隐藏题卡导航条 Windows 原生横向滚动条，保留滚轮与触控平滑滑动

---

## [0.2.7] - 2026-09-02

### PDF OCR（扫描版）

- **按需组件**：打包版不内置 Tesseract；首次使用从 GitHub Release 下载 OCR 运行时；开发环境沿用 devDependency
- **语言包**：`chi_sim` / `eng` 按需下载；设置页管理组件与缓存
- **阅读链路**：单页识别与缓存、合成 textLayer、划词划重点、Agent 读页与后台预识别
- **目录**：视觉目录 OCR、页码偏移、侧栏校正与保存；嵌入书签 `dest` 解析增强
- **设置**：识别精度档位、按书/全局清理 OCR 缓存

### Agent

- **Bun 检测与安装**：连接前检测 `bunx` 依赖；未安装时明确提示与一键安装（按系统脚本）

---

## [0.2.6] - 2026-09-01

### 在线文档

- **人民日报电子版**：阅读模式解析版面与文章页；本版新闻目录；正文链接应用内跳转
- 修复跳转后显示原始网页、阅读区黑屏、正文内链接无法点击

### Agent

- **数学公式**：聊天气泡 KaTeX 渲染；支持 `\[...\]`、`\(...\)`、裸括号行内写法；流式时补全未闭合定界符
- **流式贴底滚动**：仅在底部附近自动跟随；上滑暂停并显示「回到底部」；批注 AI 区行为一致
- **工具失败说明**：聊天气泡内折叠展示；展开为业务语句（不直接甩原始报错）
- **关闭面板保留会话**：点 × 仅收起面板；再打开回到原对话（新建请用 +）

### 工作区

- **侧栏在线文档**：打开本地文件夹后，侧栏底部仍可输入 URL 打开网页文档

---

## [0.2.5] - 2026-09-01

### 网页模式 Agent

- **无本地工作区也可聊**：打开在线文档即可连接 Agent（ACP 使用应用沙箱 cwd）；附加本地文件仍需先打开文件夹
- **左侧栏对齐**：无文件夹时展示当前页与最近 URL，不再只催「打开文件夹」
- **本页大纲**：侧栏底部「目录」解析当前网页正文 h1–h6（与顶栏整站 TOC 分离）

### Agent 标记助手（P1–P3）

- **会话内提议卡**：Agent 批注 / 高亮提议在聊天气泡内确认，不再弹全局 Dialog
- **无划词定位**：按摘录模糊匹配定位；统一 MCP 工具 `inkdown_propose_mark`（单条 / 批量）
- **章级划重点**：`inkdown_suggest_chapters` 建议章节 → 用户点选 → 批量提议；支持勾选采用
- **MCP 瘦身**：读正文 / 列表 / 提议参数化；`inkdown_get_selection` 独立保留
- **P4 加固**：PDF 相邻页摘录定位与缩放后 live 重算高亮；在线文档折叠空白 / 跳过行号匹配；提议失败提供「打开该章 / 去划词」快捷动作

---

## [0.2.3] - 2026-08-31

### 产品

- 应用正式定名为 **Inkdown**（窗口标题、欢迎页、安装包与关于对话框）
- **应用内更新**：打包版启动后检查 [GitHub Releases](https://github.com/yitom486/montree/releases)，可下载并重启安装；关于 / 设置中也可手动检查
- 关于对话框补充产品说明与仓库链接

> **从 v0.2.x 升级**：安装包 appId 已变更，旧版「轻量阅读器」无法原地自动升级，请下载新安装包覆盖或并行安装；此后同 Inkdown 安装包之间可走应用内更新。

### 在线文档

- 欢迎页输入 URL 或打开 React 官方文档；主进程抓取 HTML、阅读模式渲染
- 与电子书同一套阅读壳：目录、底栏步进、划词高亮 / 批注、标记侧栏、笔记导出
- 顶栏**地址栏**切换页面；**代码块一键复制**（含 react.dev 等站点语言识别）
- Agent 可通过 MCP 读取当前页、视口、目录章节与阅读标记

### 批注与阅读

- **批注 AI 助手**：选区对话、一键「写成批注」、手写优先与 AI 润色；独立会话，与主 Agent 面板互不干扰
- 修复 PDF 远距离跳转（目录 / 书签）后黑屏不渲染
- 在线文档划词高亮：文本锚定与空白归一化，减轻布局变化后错位

### 开发

- 在线文档 E2E：本地 fixture 冒烟（不依赖外网）
- Release 产物包含 `latest.yml`，供 electron-updater 使用

---

## [0.2.2] - 2026-08-30

- **划重点**：选区标记重点，多色高亮可编辑
- **阅读笔记导出**：书签与批注导出 Markdown，可按全书或当前章节筛选
- 标记侧栏按类型筛选、按章节分组；PDF 划选与批注体验改进
- Windows 安装包支持自选安装目录

---

## [0.2.1] - 2026-08-30

- **Agent 面板**：流式对话、多会话历史、权限审批与工具调用预览
- **Agent 阅读集成**：可读当前章节 / 视口 / 选区，书签与批注 MCP 工具
- 资源管理器右键菜单（新建、重命名、删除、复制等）
- Agent 输入区支持拖入文件与粘贴图片；选区可「问 Agent」
- PDF 中文显示与清晰度修复

---

## [0.2.0] - 2026-08-29

### Agent 助手

- 接入 ACP 流式对话、Codex 登录认证、权限审批与终端工具调用
- 支持本地多会话历史、恢复会话、活动时间线、工具调用与 Mermaid 渲染
- Agent 面板支持调整宽度；文件可拖入或粘贴为上下文附件

### 工作区与阅读体验

- 资源管理器新增 VS Code 风格右键菜单及新建、重命名、删除、复制等文件操作
- 优化 Markdown 导出 PDF；修复 PDF 中文缺字、画布清晰度与未保存状态误判

---

## [0.1.1] - 2026-08-29

- 提供 **Windows / macOS / Linux** 三平台安装包
- 统一阅读器章节导航（底栏步进、侧栏完整目录）
- 修复 MOBI / AZW3 目录跳转与章内导航问题

---

## [0.1.0] - 2026-08-29

首个公开发布版本。

- **Markdown 编辑**：分屏预览、目录同步、GFM / 公式 / Mermaid、查找替换、导出 HTML·PDF、主题与设置
- **多格式阅读**：PDF、EPUB、MOBI、AZW3 / AZW；连续滚动、章节导航、阅读进度记忆
- **书签与批注**：高亮、笔记、侧栏统一管理

---

[未发布]: https://github.com/yitom486/montree/compare/v0.5.26...HEAD
[0.5.26]: https://github.com/yitom486/montree/compare/v0.5.25...v0.5.26
[0.5.25]: https://github.com/yitom486/montree/compare/v0.5.24...v0.5.25
[0.5.24]: https://github.com/yitom486/montree/compare/v0.5.23...v0.5.24
[0.5.23]: https://github.com/yitom486/montree/compare/v0.5.22...v0.5.23
[0.5.22]: https://github.com/yitom486/montree/compare/v0.5.21...v0.5.22
[0.5.21]: https://github.com/yitom486/montree/compare/v0.5.20...v0.5.21
[0.5.20]: https://github.com/yitom486/montree/compare/v0.5.19...v0.5.20
[0.5.19]: https://github.com/yitom486/montree/compare/v0.5.18...v0.5.19
[0.5.18]: https://github.com/yitom486/montree/compare/v0.5.17...v0.5.18
[0.5.17]: https://github.com/yitom486/montree/compare/v0.5.16...v0.5.17
[0.5.16]: https://github.com/yitom486/montree/compare/v0.5.15...v0.5.16
[0.5.15]: https://github.com/yitom486/montree/compare/v0.5.14...v0.5.15
[0.5.14]: https://github.com/yitom486/montree/compare/v0.5.13...v0.5.14
[0.5.13]: https://github.com/yitom486/montree/compare/v0.5.12...v0.5.13
[0.5.12]: https://github.com/yitom486/montree/compare/v0.5.11...v0.5.12
[0.5.11]: https://github.com/yitom486/montree/compare/v0.5.10...v0.5.11
[0.5.10]: https://github.com/yitom486/montree/compare/v0.5.9...v0.5.10
[0.5.9]: https://github.com/yitom486/montree/compare/v0.5.8...v0.5.9
[0.5.8]: https://github.com/yitom486/montree/compare/v0.5.7...v0.5.8
[0.5.7]: https://github.com/yitom486/montree/compare/v0.5.6...v0.5.7
[0.5.6]: https://github.com/yitom486/montree/compare/v0.5.5...v0.5.6
[0.5.5]: https://github.com/yitom486/montree/compare/v0.5.4...v0.5.5
[0.5.4]: https://github.com/yitom486/montree/compare/v0.5.3...v0.5.4
[0.5.3]: https://github.com/yitom486/montree/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/yitom486/montree/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/yitom486/montree/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/yitom486/montree/compare/v0.4.40...v0.5.0
[0.4.40]: https://github.com/yitom486/montree/compare/v0.4.39...v0.4.40
[0.4.39]: https://github.com/yitom486/montree/compare/v0.4.38...v0.4.39
[0.4.38]: https://github.com/yitom486/montree/compare/v0.4.37...v0.4.38
[0.4.37]: https://github.com/yitom486/montree/compare/v0.4.36...v0.4.37
[0.4.36]: https://github.com/yitom486/montree/compare/v0.4.35...v0.4.36
[0.4.35]: https://github.com/yitom486/montree/compare/v0.4.34...v0.4.35
[0.4.34]: https://github.com/yitom486/montree/compare/v0.4.33...v0.4.34
[0.4.33]: https://github.com/yitom486/montree/compare/v0.4.32...v0.4.33
[0.4.32]: https://github.com/yitom486/montree/compare/v0.4.31...v0.4.32
[0.4.31]: https://github.com/yitom486/montree/compare/v0.4.30...v0.4.31
[0.4.30]: https://github.com/yitom486/montree/compare/v0.4.29...v0.4.30
[0.4.29]: https://github.com/yitom486/montree/compare/v0.4.28...v0.4.29
[0.4.28]: https://github.com/yitom486/montree/compare/v0.4.27...v0.4.28
[0.4.27]: https://github.com/yitom486/montree/compare/v0.4.26...v0.4.27
[0.4.26]: https://github.com/yitom486/montree/compare/v0.4.25...v0.4.26
[0.4.25]: https://github.com/yitom486/montree/compare/v0.4.24...v0.4.25
[0.4.24]: https://github.com/yitom486/montree/compare/v0.4.23...v0.4.24
[0.4.23]: https://github.com/yitom486/montree/compare/v0.4.22...v0.4.23
[0.4.22]: https://github.com/yitom486/montree/compare/v0.4.21...v0.4.22
[0.4.21]: https://github.com/yitom486/montree/compare/v0.4.20...v0.4.21
[0.4.20]: https://github.com/yitom486/montree/compare/v0.4.19...v0.4.20
[0.4.19]: https://github.com/yitom486/montree/compare/v0.4.18...v0.4.19
[0.4.18]: https://github.com/yitom486/montree/compare/v0.4.17...v0.4.18
[0.4.17]: https://github.com/yitom486/montree/compare/v0.4.16...v0.4.17
[0.4.16]: https://github.com/yitom486/montree/compare/v0.4.15...v0.4.16
[0.4.15]: https://github.com/yitom486/montree/compare/v0.4.14...v0.4.15
[0.4.14]: https://github.com/yitom486/montree/compare/v0.4.12...v0.4.14
[0.4.12]: https://github.com/yitom486/montree/compare/v0.4.11...v0.4.12
[0.4.11]: https://github.com/yitom486/montree/compare/v0.4.10...v0.4.11
[0.4.10]: https://github.com/yitom486/montree/compare/v0.4.9...v0.4.10
[0.4.9]: https://github.com/yitom486/montree/compare/v0.4.8...v0.4.9
[0.4.8]: https://github.com/yitom486/montree/compare/v0.4.7...v0.4.8
[0.4.7]: https://github.com/yitom486/montree/compare/v0.4.6...v0.4.7
[0.4.6]: https://github.com/yitom486/montree/compare/v0.4.5...v0.4.6
[0.4.5]: https://github.com/yitom486/montree/compare/v0.4.4...v0.4.5
[0.4.4]: https://github.com/yitom486/montree/compare/v0.4.3...v0.4.4
[0.4.3]: https://github.com/yitom486/montree/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/yitom486/montree/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/yitom486/montree/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/yitom486/montree/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/yitom486/montree/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/yitom486/montree/compare/v0.2.9...v0.3.0
[0.2.9]: https://github.com/yitom486/montree/compare/v0.2.8...v0.2.9
[0.2.8]: https://github.com/yitom486/montree/compare/v0.2.7...v0.2.8
[0.2.7]: https://github.com/yitom486/montree/compare/v0.2.6...v0.2.7
[0.2.6]: https://github.com/yitom486/montree/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/yitom486/montree/compare/v0.2.3...v0.2.5
[0.2.3]: https://github.com/yitom486/montree/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/yitom486/montree/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/yitom486/montree/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/yitom486/montree/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/yitom486/montree/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/yitom486/montree/releases/tag/v0.1.0
