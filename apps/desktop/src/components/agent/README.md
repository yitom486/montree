# src/components/agent

`chat/AgentElicitationPanel.tsx` 在侧栏/浮动聊天的消息列表与输入框之间显示真实 ACP 提问：覆盖直选单选/多选（免二段锁定确认）、自定义文字、数值、布尔字段与 URL 外部授权确认；校验后提交，也可拒绝或取消。多运行时跨线程持久排队、跨视图幂等提交与回执由宿主持有，切换线程或 Agent 不会误取消待答提问。

ACP Agent 面板（壳自研；消息渲染可复用 Markdown/Mermaid 块）。已按渲染链分子目录（2026-09 重构）。

Beautiful UI 展示语法来源：`slev12397/beautiful-ui`，main tree `44a274e598395ab61e7c96c26fda2758780253b7`（2026-10-14 获取）。完整许可见 `LICENSE.beautiful-ui`（MIT © 2026 Shane Levine）。Loading/Thinking/Approval 与工作记录 chip 行按真实 ACP 数据适配，无演示步骤。

BeUI 来源为 `https://beui.dev/r/` 下 message-bubble、streaming-response、agent-activity、citations、agent-progress 的公开 registry（2026-10-14 获取），MIT © 2026 Saurabh Chauhan，完整许可见 `LICENSE.beui`，随包分发。保留内容槽/状态/动作与展示语法，按 Montree 宽度、主题与实际数据适配；Motion 改 CSS，无新依赖。复制保留原 Markdown，不生成占位重试、反馈或来源；正文继续由 Streamdown 渲染，滚动继续由 assistant-ui 管理。原始 registry 与摘要留本地计划记录。

## 根目录：面板与接线

| 文件 | 功能 |
|------|------|
| `AgentPanel` | 右侧 Agent 主面板（embedded 模式复用工作区辅助区的边框与关闭入口；壳 + 接线；配置项分类纯逻辑已出库 `lib/agent/acp-config-menu`；未下发 mode configOptions 时回退合成 `sessionModes` 并走 `session/set_mode`；「已连接」状态徽标可直接点击打开 MCP 连接与工具详情；模型尾缀思考档只读徽标见 `lib/agent/acp-model-thinking`，fast 类 boolean 在输入栏给可见开关（`findFastToggle` 单列，不进 secondary），其余 boolean 仍在 secondary；运行时切换器经 `useAcpRuntimeDiscovery` + `AgentRuntimeMenuGroups` 动态分组展示「本机可用」与「更多运行时」（Codex 优先「ChatGPT 原生」并在缺 CLI 时回落 `ChatGPT`，Claude 收敛为 `claude-sdk`），展示各后台运行时保活/运行中/待审批态并在头部显示后台任务快速跳转徽标，合并配额概览与刷新，异常配额在头部展示告警图标；支持中途插话 `steerPrompt` 与溢出菜单会话操作及「断开全部后台 Agent」；非 codex 按运行时探测状态或中性提示完成认证；生成式 UI 提交经 `handleGenerativeSubmit` 做线程归属校验后沿 `sendPrompt` 回到同一会话；消息列表统一通过 `useAcpActiveMessages` 读取包权威 feed） |
| `AgentRuntimeMenuGroups` | 分组运行时切换器菜单片段：顶部渲染「本机可用」（含状态徽标、后台保活/运行中/待审批指示与一键刷新），底部渲染可折叠「更多运行时」（桥接/未安装/缺凭证） |
| `AgentHeaderOverflowMenu` | 聊天头部 ⋯ 溢出菜单（新对话/清空/压缩上下文/分支对话/回退上一轮/模式切换/断开全部后台 Agent/退出登录）；提供统一的「Code Mode」子菜单（`read-only` / `full` / `off`，默认开启 `read-only`；已连接时切换通过 MCP 2.0 `tools/list_changed` 热通知刷新目录）；Antigravity 下另展示可选「Full mode」免确认热开关 |
| `AgentQuotaBadge` | 顶栏紧凑配额徽章（全运行时通用）：常驻展示最早到期（或低余量最紧迫）的单个额度窗口（如 `5h 82%` / `周 8%` / 余额），HoverCard 展开 5 小时与周额度进度条及精确重置倒计时/时刻，点击可直接刷新 |
| `AgentRuntimeStatusBar` / `.test.ts` | 瞬态运行时状态条（目标胶囊 `threadGoal`、并行子代理 chip `activeSubagents`、可关闭供应商通知 `providerNotice`）；不写入持久化对话历史，三项全空时不占位 |
| `AgentResourcesDialog` | ⋯ 菜单的 MCP / Skills 双栏弹窗。显示连接状态、工具用量、目录大小和工具参数，支持搜索技能、查看原文、复制示例和打开文件位置。窄屏上下排列，Escape 关闭后恢复菜单焦点。轮询失败保留上次成功结果。 |
| `AgentResourcesDialog.test.ts` | 后台 MCP 轮询失败时不清空已展示数据；无成功结果时才显示首次加载错误 |
| `FloatingAIHud` | 悬浮 AI 伴读浮窗与微型药丸胶囊（支持 docked / floating / capsule 三态切换、四大 Tab 与自由拖拽） |
| `CompactConfigMenu` | 输入栏旁的紧凑配置下拉（primary 配置项） |
| `AgentComposer` | BeUI Prompt Input 布局适配：支持 `/` 斜杠命令自动补全浮层（捕获方向键/Enter/Tab/Esc 选择而不误触提交）、回复进行中支持中途补充引导（`canSteer` / `onSteer` 快捷键 Enter 与独立引导键）、可换行参数与独立 32px 发送/停止；受控发送/停止、草稿清空、附件可发送判定与焦点由包 `useChatComposerController` 共用；附件获取、ACP payload、右键编辑留宿主；社区 PromptInput 保持唯一 IME/Enter 入口 |
| `AgentMark` | Agent 徽标（布局/TitleBar 共用） |
| `AgentAuthDialog` | 认证方式选择（复用本机 Codex / Google 登录，对齐 VS Code / Zed） |
| `AgentProviderDialog` | 自定义模型供应商配置（base URL + API Key + 模型，Key 只存主进程） |
| `AgentHistoryMenu` | 历史线程切换（按 `selectedRuntimeId` 经 `selectThreadsForRuntime` 过滤 + 运行时名动态标题；支持后台运行期间自由切线程，并展示每条线程的「运行中」/「待审批」徽标；`session-slice.setSelectedRuntimeId` 切 runtime 自动建/复用专属线程） |
| `AgentBunInstallBanner` | 缺 Bun 运行时提示与一键安装横幅 |
| `AgentAgyInstallBanner` | 缺 Antigravity CLI (agy) 运行时提示、复制命令与一键安装横幅 |
| `DiagramModal` | Radix Dialog 大图弹窗（焦点/关闭）；图表缩放、平移、复制、下载由 Streamdown 接管 |

## chat/ 消息列表渲染

| 文件 | 功能 |
|------|------|
| `AgentMessageList` | 消息列表宿主薄适配（C6）：只保留包 feed/宿主元数据订阅、滚动快照落盘、空态/usage 文案、业务槽位（`ToolBusinessResult`/`AgentPlanCard`/`renderInlineGenUi` 经 `MontreeInlineGenUiCard` 注入持久化、宽画布与一键修复）、统一 `cardHostBridge`（经 `createMontreeCardHostBridge` 接入受控只读 `onCallTool` 与原生宿主动作）、权限执行、章节/批注/恢复/生成式/编辑/引用回调、右键外壳与外部 ref；通用编排由 `@yitom/chat-ui` 的 `ChatMessageList` 实现，切线程改 `key` 重挂载 |
| `AgentContextMenu` | 聊天/输入框右键：选区快照、复制原文、引用草稿、剪切/粘贴文本/全选与回底；异步编辑校验线程与当前草稿 |
| `chat/AgentMessageList.test.ts` | 宿主接线回归（包 feed 渲染、空态、图表业务槽单次渲染、孤立审批单次、章节点选回调、ref/右键接线、滚动快照按线程落盘；`formatUsageText` 纯函数） |
| `chat/AgentWorkLog.test.ts` | 结果入口组件回归（单次渲染、失败摘要、审批外置；工作记录行为已随宿主适配器退出，由包侧工作记录测试覆盖） |
| `AgentResultEntry` | 富业务结果独立入口（紧凑过程行 + 独立业务卡，单次调用只渲染一处，`probe="result"`；component-ui 经 `threadId`/`prompting`/`onGenerativeSubmit` 透传选择提交链）（已迁 `@yitom/chat-ui`，见包内 `agent-result-entry`；`ToolBusinessResult` 改可选 `businessResultSlot` 回宿主，内卡 store props 透传） |
| `tools/result-card`（已迁 chat-ui，见包内 `result-card`） | 六张业务卡统一外壳（单层中性描边/浅底头/primary 图标/11px 摘要；去装饰标签与 teal 独走；跨章水墨热力与朱砂印属卡内数据可视化保留；比较卡 `@container` 留各自文件）（已迁 `@yitom/chat-ui`，见包内 `result-card`；宿主 present 卡改包内相对引用） |
| `AgentChatItem` | AI Elements Message 的产品布局/探针桥接（卡片与系统提示共用约束；`bare` 供自带气泡的子组件使用，避免双层外观；已迁 @yitom/chat-ui） |
| `BuiThinking` | Thinking 展开视觉（Beautiful UI ThinkingState 语法重写：sparkle+shimmer/fade 标题、chevron、grid-rows 展开、时间线 rail；状态与展开全受控，无定时无演示数据；`body` 槽承载思考 markdown，原渲染管线与安全语义不变；已迁 @yitom/chat-ui） |
| `BuiMessage` | BeUI Message Bubble 适配（用户右气泡 / 助手轻表面 / 系统居中；CSS 一次入场、动作槽 hover/focus；流式光环沿用 beam，稳定挂载；已迁 @yitom/chat-ui） |
| `BeuiStreamingResponse` | BeUI 输出外壳适配（真实 streaming/complete、aria-busy、落定复制动作；内容槽仍走 AgentMarkdown，不实现额外流式解析器；已迁 @yitom/chat-ui） |
| `AgentLoadingState` / `.test.ts` | 当前回合真实等待/审批/思考/工具状态及计时，视觉转交 BeuiAgentProgress；无 reasoning 不声称思考，计时结束/卸载清理；已迁 @yitom/chat-ui |
| `BeuiAgentProgress` | BeUI 受控耗时、像素加载、ThinkingShimmer；复用宿主计时与 CSS，减少动画停动效，无虚构轮播阶段；已迁 @yitom/chat-ui |
| `BeuiAgentActivity` | BeUI Activity 时间线表面与工具行；复用现有聚合、折叠、审批槽与详情，保留失败/取消/未知状态；已迁 @yitom/chat-ui |
| `BeuiCitations` / `.test.ts` | 折叠结构化来源；章节比较仅列已验证摘录，内容审计列明确检索证据；文档定位走宿主原守卫，网页限 http/https，无远程 favicon；未扩普通回复协议；已迁 @yitom/chat-ui |
| `AgentMessageBubble`（已迁，见包内 `agent-message-bubble`） | 用户/助手气泡已迁 @yitom/chat-ui（导出 `ChatMessageBubble`；`resolveMarkProposal` 必填去 store fallback、`pendingPermission` 改 prop、`onDismissProposedMark` 回宿主；M3c 收敛全部 R4（4 件改包内相对，`GenerativeSubmitPayload` 改包 barrel 待 M3d，stays 改 `renderBusinessResult/renderPlanCard` 槽；M4 主题 prop 化（`theme` 缺省 `light`，宿主传 `theme`，R4 清零）；宿主 `AgentMessageList` 传齐槽与恢复回调，其余渲染逻辑不变） |

## tools/ 工具调用展示

| 文件 | 功能 |
|------|------|
| `AgentToolCallCard` | 通用工具 UI（社区 `ai-elements/Tool` 折叠外壳 + Montree 状态/中文标题映射；运行/成功/失败默认收起，保留用户展开选择；失败摘要行内可见、提议恢复操作在折叠外；审批经 `ToolApprovalSlot` 外挂且唯一；`detailsOnly` 让工作记录一次点击直接查看详情；`suppressBusinessResult`/`bare` 供结果入口复用过程行，业务卡不双挂；工作记录行目标 chip pill 借 Beautiful UI ToolChips 语法）（已迁 `@yitom/chat-ui`，见包内 `agent-tool-call-card`；`pending` 改 prop + `onRespond` 回宿主，恢复操作改 `onRecoverChapter/onPromptSelectText` + `navFlatIndex`，业务卡改 `businessResultSlot`；宿主 `AgentMessageList` 传原 store 值与 `ToolBusinessResult` 槽） |
| `ToolBusinessResult` | 阅读业务结果渲染（图表/跨章互引/内容审计/章节建议/章节比较/HTML Artifact/思维导图/声明式 GenUI 卡/MCP Apps 宿主卡/生成式 UI 卡 + 知识卡片沉淀/原文定位；`compactResults` 下图表默认紧凑预览；思维导图快照交给 `MindmapPresentCard`，其余 HTML Artifact 走隔离 iframe；`gen-ui` 经 `@yitom/chat-ui` 的 `GenUiCardLazy` 渲染 32 类内置 + 2 类宿主扩展组件与 14 种零依赖 SVG 图表，复用 `GenUiPersistActions` 并同步主工作区宽画布；`mcp-app` 经 `McpAppCardLazy` 承载 SEP-1865 `ui://` 沙箱交互应用与实时主题同步；`component-ui` 经 `ComponentUiCardLazy` 渲染；不可解析的 `montree_present` 卡片支持一键「让 Agent 修复」） |
| `MontreeInlineGenUiCard` / `.test.ts` | 正文内联 ` ```gen-ui ` 流式卡片宿主包装：注入宿主扩展目录与 `GenUiPersistActions`（含宽画布切换）、同步 `montree_patch_ui` 至宽画布，并对闭合失败或局部降级（跳过行/未注册组件）提供诊断展示、原片段查看与一键「让 Agent 修复」 |
| `GenUiCanvasPane` / `.test.ts` | 主工作区并排 GenUI 宽画布（覆盖主文档区同时保留底层文档挂载与右侧对话并排协作；复用 `createMontreeCardHostBridge`、`GenUiPersistActions` 与实时 `montree_patch_ui` 同步；切线程/按 Esc/触发原文定位时自动收起） |
| `montree-gen-ui-catalog` / `.test.ts` | Montree 宿主专属声明式 GenUI 扩展目录（`Evidence` 原文摘录跳转高亮、`DocPatchPreview` 文档片段预览与一键插入/审阅提交），同时挂载至 `ToolBusinessResult`、`MontreeInlineGenUiCard` 与 `GenUiCanvasPane` |
| `GenUiPersistActions` | 声明式 GenUI 卡片头部的持久化与画布操作组（主工作区宽画布切换 / 复制结构化 Markdown / 插入当前打开文本 / 存为本书知识卡片），同时服务于 `ToolBusinessResult`、`MontreeInlineGenUiCard` 与 `GenUiCanvasPane` |
| `MindmapPresentCard` / `.test.ts` | 对话内思维导图卡：把 `mindmap-artifact` 还原的大纲交给懒加载 `MarkmapBlock`（树布局、自动 fit、缩放拖拽、节点折叠、全屏、导出 SVG），解析失败时由 `ToolBusinessResult` 回退 `HtmlArtifactCard` |
| `generative/ComponentUiCard` + `.lazy` + `.test.ts` | 生成式 UI 卡（官方 `GenerativeUIRender` + 白名单 Card/Row/Column/Text/Select/Button/Evidence，shadcn/主题复用；本地选择态按结果 ID 隔离；提交/定位只经宿主回调；未知组件 Fallback + 卡内错误边界；懒加载约 7KB，首屏不进包。详见 `generative/README.md`）（M3d 已迁 `@yitom/chat-ui`，见包内 `component-ui-card`；宿主 `ToolBusinessResult`/`MarkdownArtifact` 改引 barrel，props 零增） |
| `ChapterComparisonCard` / `.test.ts` | 章节比较卡（章节筛选、证据展开、原文定位；按结果 ID 隔离局部状态；已从通用 `@yitom/chat-ui` 迁回 Montree 宿主） |
| `MessageStepsBlock` | 阅读器「交互经纬流转」分步卡片（带正文章句锚点高亮定位；经 `ChatMessageList.renderMessageExtras` 通用槽位接入） |
| `tools/ArtifactZoomSurface` | 居中放大预览；同一 portal 容器以原子移动保留 iframe/组件状态，关闭返回原位置，Esc 与焦点恢复；不创建第二个 iframe（M3d 已迁 `@yitom/chat-ui`，见包内 `artifact-zoom-surface`） |
| `tools/ArtifactFrame` / `.test.ts` | 隔离 iframe 共享宿主（内联 React 与 HTML 对话框共用 srcDoc 组装、来源+挂载 ID+2KiB 白名单消息、高度钳制/限频/微差忽略；sandbox 仅 allow-scripts）（M3d 已迁 `@yitom/chat-ui`，见包内 `artifact-frame`） |
| `HtmlArtifactCard` / `.test.ts` | HTML Artifact 卡与隔离预览；内置 SVG 图解直接内联、同步主题且不重建帧；普通 HTML 仍以对话框经 `ArtifactFrame` 挂载，行为不变：allow-scripts 沙箱、宿主 CSP/postMessage 校验、查看源码、宿主导出）（M3d 已迁 `@yitom/chat-ui`，见包内 `html-artifact-card`；`theme→colorScheme`、`fileApi→onExport` props 化，宿主传主题+导出实现） |
| `generative/ReactArtifactCard` / `.test.ts` | React 内联卡（同卡构建→编译→加载→就绪/失败真实状态，加载阶段复用 BeUI 像素动画；成功直接挂内联 iframe，ready 仅认 React commit 确认；失败重试/重跑；源码视图为模型源码，导出离线 HTML；支持居中放大，仍为同一 iframe 单实例。详见 `generative/README.md`）（M3d 已迁 `@yitom/chat-ui`，见包内 `react-artifact-card`；编译→`onCompile`、导出→`onExport` props 化，编译器留主进程） |
| `DiagramViewerCard` | 交互式图表卡（结果入口默认紧凑：标题+短摘要+至多 3 步+完整入口；展开后为时序步骤流 / 实体概览 / Mermaid 原生出图 / 正文穿透 / 钉入；紧凑态隐藏 Tab，内部展开态随 key 稳定）（已迁 `@yitom/chat-ui`，见包内 `diagram-viewer-card`；间接 `MermaidBlock` 主题依赖改为可选 `renderMermaid` 槽 + `mermaidTheme` 透传 prop，不复制 `MermaidBlock`；宿主 `DiagramModal/ToolBusinessResult` 传 `(source) => <MermaidBlock source={source}/>`） |
| `CrossReferenceCard` | 跨章节实体概念流转轨迹卡（章节分布热力权重条 / 证据折叠 / 跨章定位） |
| `ContentAuditCard` | 深度内容审计探针卡（命中条目来源标识 / 原文取证高亮 / 一键正文穿透定位） |
| `ChapterSuggestionCard` | 智能导读与续读推荐卡（章节关联度分数 / 推荐理由 / 一键切章研读） |
| `AgentDiffPreview` | diff 预览 |
| `AgentPlanCard` | 计划条目卡（旧兼容保留；聊天列表默认改走 `@yitom/chat-ui` 可交互 `ChatPlanCard`） |
| `AgentEmbeddedTerminal` | ACP `ToolCallContent(type="terminal")` 内嵌实时终端输出视图（按窗口轮询 `acp:v1:read-terminal-output`、退出码徽标、复制与运行中终止） |

## propose/ 批注提议

| 文件 | 功能 |
|------|------|
| `ProposeMarkChatBlock` | 聊天气泡内可折叠提议块（含批量勾选采用；已从通用 `@yitom/chat-ui` 迁回宿主，经 `renderToolOverride`/`renderMessageExtras` 通用槽接入） |
| `ProposeMarkCard` | 单条划重点提议卡 |
| `ChapterMarkPlanCard` | 章级划重点建议（用户点选章后继续 Agent；已从通用 `@yitom/chat-ui` 迁回宿主，经 `renderMessageExtras` 通用槽接入） |
| `MarkProposalFailureGuideBar` | 划重点/章计划工具失败恢复引导栏（复用 `mark-proposal-failure`；经 `renderToolFailureGuide` 通用槽接入） |

## permission/ 权限审批

| 文件 | 功能 |
|------|------|
| `AgentPermissionCard` | 工具权限请求卡（渲染 Beautiful UI ApprovalCard 视觉：圆角卡+选项行+取消；选项/标题来自真实 pending，同步领取实现跨卡幂等，旧请求/重复点击不再发送；busy 选中行转圈并全禁用）（M3b 已迁 `@yitom/chat-ui`，见包内 `agent-permission-card`；领取与发送改为必填 `onRespond` 回宿主，见宿主 `permission-respond`） |
| `BuiApprovalCard` | 权限卡纯视觉（单 pending 请求：标题+选项按钮+取消；无问答状态机、无输入框、无 Skip/Continue；跨卡幂等由调用方保证；已迁 @yitom/chat-ui） |
| `ToolApprovalSlot` | 工具审批槽（命中当前 pending 才渲染；通用工具卡与批注提议分支统一经此挂载，调用方置于折叠容器外）（M3b 已迁 `@yitom/chat-ui`，见包内 `tool-approval-slot`；`pending` 改 prop 输入并透传 `onRespond`） |

> 订阅接线已在 `hooks/agent/useAcpPermissionIngest` / `useMontreeSnapshotHost`（原 `AgentPermissionHost` / `AgentSnapshotHost` 假组件已删，App 根直接调 Hook）。

---

会话状态机：`src/hooks/agent/useAcpSession`；UI 状态：`acp-ui-store`。

协议/传输/认证/MCP 纯逻辑已独立至 `@yitom/acp-client`；标记提议模型见 `@yitom/annotations`（`mark-proposal` 单条·批量、`chapter-mark-plan` 章级建议）。

React artifact 经 `montree_present(kind=react-artifact)` 的真实工具结果独立懒加载：单文件 JSX/TSX 主进程离线编译，复用 HTML artifact 的 allow-scripts/CSP iframe，历史只保存源码。原文正文仍只走单 Streamdown。

R3 文本请求协议见 `node_modules/@yitom/contracts/dist/agent/react-artifact-actions.js`：仅文本提议、1536字节上限；业务发送仍需 iframe 外用户确认，沿原 ACP 归属/忙碌/防重复链路。React 内联卡提供继续分析和请求修复，HTML artifact 未开放请求桥。

助手正文支持 `montree-present` 围栏（正文只写成功工具返回的 id）：包 `ChatMessageList` 派生当前回合引用归属，`ChatMessageBubble` 在段落之间复用 ToolBusinessResult；完成后隐藏原工具位置的业务卡，保留过程记录。流式期间保留原卡片并显示 BeUI 像素加载占位（复用同一加载组件，无额外计时器），缺失或重复引用给出说明。普通正文与旧消息布局不变。
