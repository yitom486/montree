# electron/services/acp

`elicitation.ts` (+ `.test.ts`) handles standard `elicitation/create` form and URL requests plus `elicitation/complete` notifications. The host advertises `elicitation.form` and `elicitation.url`, validates schemas, answers, and `https:`/loopback `http:` URLs (no credentials/control chars), assigns opaque request IDs and isolates pending responses by window. `openElicitationUrl` validates main-frame window ownership before invoking `shell.openExternal` strictly for a pending URL request (renderers never pass arbitrary URLs). Each request settles once; `elicitation/complete`, SDK/session cancellation, disconnect, renderer navigation/crash and window destruction settle or close pending prompts. `client-handlers.ts` registers both `elicitation/create` and `elicitation/complete`.

MCP 长会话恢复由 `mcp-session-recovery.ts`（+ `.test.ts`）编排：新建/加载/恢复时记录会话自身的 cwd、完整/目录端点和已接受的元数据；`mcp/connection-health.ts` 跟踪窗口管道的工具发现及断连。检测到曾发现工具的客户端关闭后，下一轮 prompt 前仅尝试原会话 resume→load，保留 MCP 配置，并限时等待新的 tools/list；恢复失败则阻止该轮发送并提示重连，禁止 fallback 到新会话或重放 prompt。恢复期间压制历史回放，取消/切换连接会使旧恢复失效，主副会话恢复互斥。该观测确认 Agent 重新发现工具，不等同于模型目录或实际工具执行验证；从未发现工具的懒启动运行时仍按原路径发送首轮。

ACP Agent 主进程侧 wiring：拉起 `codex-acp`、连接生命周期、权限/回调路由、会话开启、fs/终端、窗口文档服务与 stdio MCP 接入。
ACP 协议与客户端底层纯逻辑已独立至外部包 `@yitom/acp-client`；渲染端零直接引用（`tsconfig.web` include 已剔除 acp）。
`montree_diagram_guide` 返回 `node_modules/@yitom/contracts/dist/agent/diagram-design.js` 的按需图解规范；`montree_present(kind=preset,preset=diagram)` 沿用 present 快照链路生成参数化 SVG，不启动额外 Agent 或执行 skill 脚本。
连接与断连按窗口串行，相同在途连接请求合并；断连立即取消在途 SDK 请求。温进程 initialize 失败时同一次连接仅冷启动回退一次，沿用原会话恢复参数，最终失败才报错。`acp-connection.test.ts` 覆盖自动回退、快速断连重连与重试上限。
OpenCode 主会话的 MCP 在 resume/load 后仍未重新发现时，`mcp-session-recovery.ts` 委托 `acp-connection.ts` 冷启动一次；该路径禁止 session/new，严格核对原会话 ID 与 Code mode，等待新 tools/list 后才在新 SDK 连接发送本轮消息。其他会话忙碌、取消或连接切换时不继续重启；失败关闭新进程并报错。进程生命周期属于宿主，依赖仍使用正式 registry 包。
Agent 工作区文件、Shell 和 Git 使用运行时的原生工具，Montree MCP 负责文档和编辑器状态。Code mode 的局部目录不代表 Agent 顶层工具全集；ACP 的客户端 `fs` / `terminal` 声明保留作兼容，不据此推断原生工具是否可用。

可选实测：`node scripts/probe-opencode-native-tools.mjs <opencode可执行文件路径>`，适用于 OpenCode 2.0.22；启动真实 ACP 进程与本地模拟模型，在临时配置/工作区中验证原生建文件、读取和 Git，客户端文件/终端委托会被拒绝。无需模型密钥，不调用付费模型接口；请求阶段总超时 45 秒，结束后清理临时进程和目录。
通用流桥接、客户端身份、请求超时/取消、会话恢复/新建、原生扩展回退与有界工具输出恢复统一由 `@yitom/acp-client` 实现。`sdk-client.ts` 仅补运行时参数转发与失败诊断，`session-open.ts` 仅补诊断及阅读会话保留 MCP 的重试策略；窗口上下文、进程归属和文档操作留宿主。安装与更新参见根 README 的「聊天与 ACP 包依赖」。

会话级 Code mode（PTC）：连接层保留底层透传兼容，但 UI 与提示词已收敛为单一的 Montree 内置 Code Mode（默认开启 `read-only`），避免双层编排套娃。

Montree 通过 `@earendil-works/pi-codemode` 提供独立、默认开启的 `montree_codemode`（`read-only` / `full` / `off`），兼容所有运行时。超高频单步读取工具（`montree_read`、`montree_get_selection`、`montree_capture_viewport`）与交互卡片/提议工具始终保留在顶层供单步直调，同时继续在沙箱内可编排；默认 `read-only` 将低频只读查询及按需规范（含 `montree_present_guide`）收进 QuickJS 目录，并按当前打开文档类型（`reader` / `text` / `table` / `pptx` / `docx`）经 `ACP_V1_IPC.setMcpDocumentProfile` 动态裁剪顶层写入工具；`full` 将全部可编排的读写工具一并收进编排目录。脚本内支持 `searchTools`、`ALL_TOOLS`、单条/批量 `describeTool` 与 `readResource`；已连接时切换模式或切换文档类型均通过 MCP 2.0 `notifications/tools/list_changed` 热刷新。目录副会话与翻译会话使用各自的工具目录。

Code Mode 默认将文本输出限制为 12,000 字符，通过 `max_output_tokens` 估算调整字符预算。脚本内的阅读检索默认返回至多 8 条命中，可用 `limit` 请求至多 20 条。MCP 连接详情显示当前窗口每个 MCP 服务自启动以来的顶层和脚本子调用计数、失败、耗时、目录大小及返回文本字节数。目录和调用元数据复用 `acp-mcp.log` 的轮转机制，内存统计随服务关闭释放。

选择 Antigravity 后，当前会话经本地 MCP 实际列出且声明 `readOnlyHint: true` 的只读 Montree 工具默认免确认（由客户端静默选择 `allow_once`）；Agent 菜单提供默认关闭的「Full mode」热开关，开启后 Montree 写入类工具（如编辑、保存、书签与 `full` 模式 `montree_codemode`）也免弹窗并即时生效，无需重启 Agent 进程。终端命令、工作区外文件与其他 MCP 工具仍走各自审批流程。

渲染端入口：`apps/desktop/src/api/acp-api.ts` + `AgentPanel`。设计备忘见本地 `.plan/`（若不在仓库中）。

重连可携带当前线程至多 20 个缺失结果的 `recoverToolCallIds`，经可选会话 `_meta.toolOutputRecovery` 扩展由支持的桥接补偿。`session-open.ts` 限制响应条数/字节数并返回 `recoveredToolOutputs`；仅成功恢复同一会话时交回渲染，渲染只更新匹配的已有成功工具消息并重新校验呈现契约，不重放/新增历史、不重新调用模型。该扩展非 ACP 标准要求，不支持的运行时沿用现有恢复路径。

| 组 | 文件 | 功能 |
|----|------|------|
| 资源详情 | `agent-inspection.ts` / `.test.ts` | 当前窗口 MCP 会话绑定、真实工具发现/断连计数与完整工具 schema；按运行时（含 `claude-sdk`）扫描已知本机 Skills 目录，正文按需读取、限制大小/深度/数量、去重符号链接；不读取凭据，不把本地发现视为 Agent 已加载/已使用，不推断外部 MCP 状态 |
| 入口 | `acp-client.ts` 门面（仅 re-export，学 `apps/desktop/src/stores/acp-ui-store.ts` 先例）+ `acp-state.ts` / `acp-bridges.ts` / `acp-connection.ts` / `acp-session-ops.ts` + `process-manager.ts` / `sdk-client.ts` 留守；标准 ACP 走官方 `@agentclientprotocol/sdk`（ACP v1 稳定入口），声明 `plugin.transport` 的原生/SDK 运行时（`codex-native` / `claude-native` / `claude-sdk` / `pi-native`）经 `acpState.transportConn` 桥接至统一的 `AgentRpcEndpoint`（若传输提供 `transport.launch()` 如 `claude-sdk` 则跳过 `spawnAcpProcess` 并托管生命周期） | 连接生命周期、`logoutAcp`、子进程、SDK 长驻 `ClientConnection`（客户端身份由 SDK 设置，stdio 经 toWeb→`ndJsonStream` 桥接，垫层保温进程 fd）与原生传输 `AgentTransportConnection`（关闭温进程复用、经 `bindAcpContext` 保持多窗口隔离、透传 `context_usage` 为标准 `usage_update`、`native-transport.test.ts` 验证）；`narrowAgentCapabilities` 在握手后收窄 `steering`/`compaction`/`fork`/`rewind` 能力并经 `QuotaCache` 结合 `probeQuota`（含活连接 `requestAgent` 复用）提供配额查询；`sdkRequestWithActivity` + `createSdkRequestActivityController` 驱动 prompt 活动超时，审批卡期间自动暂停计时，`session/update`/fs/terminal/MCP 快照触发续期；spawn 模板一律经 `findBuiltinAcpRuntime`（`resolveRuntimeTemplate` 防御性回落），禁写死 codex bunx；adapter 调用全防御（`probeAuth`/`getSpawnEnv`/`orderAuthMethods`/`canSkipInteractiveAuth`/`beforeSpawn`/`onColdStart`/`resolveSpawnCommand`/`resolveSpawnBlocker` 抛错回落中性；`resolveSpawnCommand` 回 `null` 时 spawn 前判停并返回带安装指引的 `ACP_SPAWN_ERROR`；`resolveSpawnBlocker` 回非空文案时同样 spawn 前判停，如 deepseek 缺 key；连接失败时拼 stderr 尾部（去窗口化，慢退同样带尾；stdin 断开同时监听 error/close，兼容 Windows 管道不抛 EPIPE），替代裸 `connection closed`）；温进程按窗口与 `runtime.id` 分键，并核对 `profileTag` 与 native/WSL 发行版环境后复用，禁止跨 Windows/WSL 串用；WSL 加载用户 SHELL 的登录环境（`listLiveAcpRuntimeIds` 可查），冷启动经通用 `onColdStart` 钩子；`acp-state.ts` 最底层（窗口上下文代理 `acpState` + `setStatus`/订阅/getter/活动计时暂停与续期，禁 import 其他 `acp-*` 拆分模块），`acp-bridges.ts` 依赖 state，`acp-connection.ts` / `acp-session-ops.ts`（含 `setAcpSessionMode` / `listAcpSessions` / `deleteAcpSession` / `steerAcpSession` / `compactAcpSession` / `forkAcpSession` / `rewindAcpSession` / `getAcpQuota`）依赖 state+bridges（session-ops 另依赖 connection 的 `disconnectAcp`），无循环依赖 |
| 隔离 | `acp-context.ts` / `acp-context.test.ts` | AsyncLocalStorage 绑定可信窗口身份；独立状态、SDK 回调、温进程及 MCP 端点；无窗口调用仅用于兼容与单测 |
| cwd | `agent-sandbox-cwd.ts` | 仅接受现存绝对目录；无工作区、旧缓存相对路径或不可用目录回落 ACP 沙箱 cwd（`userData/agent-sandbox/<窗口>`），记录回落原因 |
| 注册 | `@yitom/acp-client`（注册表） | 可用运行时（默认 `codex-acp`；本机检测到 `codex` CLI 时渲染层优选 `codex-native`） |
| 运行时 | `runtimes/`（`codex/` `deepseek/` `agy/` 留守；`claude-sdk` 经 `createClaudeSdkPlugin({ requireLocalCli: true })` 复用本机 `claude` CLI 且打包仅保留纯 JS 控制外壳；`discoverMontreeLocalRuntimes()` 合并宿主 PATH/凭证探测输出动态可用状态；claude/gemini/copilot/opencode/cursor 适配器与辅助函数直接用 `@yitom/acp-client`，此处保留门面与兼容桥接） | 接线层仅消费 `GenericRuntimeAdapter`（`probeAuth`/`getSpawnEnv`/`orderAuthMethods`/`canSkipInteractiveAuth`/`resolveSpawnCommand`/`resolveSpawnBlocker` 可选），未知运行时回落中性空 adapter；Codex 自定义供应商/隔离、各家登录探测与 Cursor 安装路径解析、Antigravity 经本地 `agy acp` 直连，保留 `AGY_BIN` 和 Windows 官方安装目录优先级 |
| 认证 | Codex 登录探测（`probeCodexAuth` 等）已迁 `@yitom/acp-client`，经 `runtimes/codex/` 转出；认证守门员已迁 `@yitom/acp-client`；接线层保留非认证会话失败的真实错误，禁止统一误报为需要登录 | 连接前探活、authMethods 顺序、`~/.codex`；建立/加载/恢复会话透传当前运行时插件的错误分类器 |
| 代理与配置 | `acp-proxy-service.ts`（实现在 `@yitom/acp-client`，此处只把默认目录绑定到 userData）/ `provider-config-service.ts` | Agent 子进程代理设置（userData 下 `agent/proxy` JSON 持久化）：spawn 注入 HTTP(S)_PROXY / ALL_PROXY，关闭时清理代理键；供应商配置门面 |
| 会话 | `session-open.ts` 留守；会话能力与选项解析已迁 `@yitom/acp-client` | `session/new`、能力、Mode/Model（resume→load→new + 瞬时错误重试 1 次，`session/new` 失败保留同一 MCP 配置重试 1 次（仍失败抛原错，禁止静默去掉工具），超时 120s 由 `sdk-client.ts` 显式透传；`session/new`（及 load/resume）返回顶层 `models` 方言（数组 string / `{id\|value/name}` 对象 / `{availableModels, currentModelId}` 对象）且无 model 类 configOption 时合成一项 `model` 选项；initialize 的 `clientCapabilities` 另带 `session: { configOptions: { boolean: {} } }` 以解锁按 boolean 门控下发选项的 Agent） |
| Code mode | `code-mode-support.test.ts`、`mcp/codemode-tool.ts`（+ `.test.ts`） | 协议级 PTC 直接复用 `@yitom/acp-client` 的 `supportsCodeMode`/`mergeSessionMeta`（`acp-connection.test.ts` 与 `code-mode-support.test.ts` 覆盖）；MCP 级可选工具编排由 `mcp/codemode-tool.ts` 通过 `@earendil-works/pi-codemode` QuickJS-WASM 沙箱提供 `montree_codemode`（支持 `off` / `read-only` / `full`） |
| 原生规则 | `native-binding.ts`（+ `native-binding.test.ts`） | 用户 `~/.montree/AGENTS.md` 为运行入口；`agent-resources.ts`（+ `.test.ts`）在应用启动与连接时从随包模板补齐缺失规则/Skills，不覆盖用户文件；配置准备、原生 Skills 绑定与精确版本门全部委托 SDK。支持会话扩展的运行时优先按会话下发，新建/恢复/加载与批注副会话均回显自身送达结果；拒绝扩展只移除扩展并保留 MCP，未知版本继续兼容。目录副会话不携带完整宿主规则。温进程按资源与有效配置摘要匹配；自定义供应商 TOML 合并辅助保留，复杂结构不覆盖 |
| 回调 | `client-handlers.ts` + `dialect-wiring.test.ts`（含 `registerAcpClientHandlers`，SDK `onRequest`/`onNotification` 原生签名与通配扩展路由） | Agent → 客户端：权限（先经 `dialect.transformPermissionRequest` 规范化、再按 `encodePermissionReply` 编码；无桥接直接 cancelled，禁静默 allow；`nonAutoApprovable` 与 `securityWarning` 请求禁用 Antigravity 自动放行）、fs、终端、`extensionRequests`（`askQuestion`/`elicit`/`emitUpdate`）与 `extensionNotifications` / `extensionElicitationCompleteMethods`；未知扩展方法回 `-32601`；`acp-connection.ts` 将 `dialect.clientMetadata` 合入 `initialize` `clientCapabilities._meta`；`acp-bridges.ts` 接入 `normalizeToolCallUpdate`、`transformSessionUpdate`（含 `suppressDefault` 与 `provider_notice`）及 `PromptResponse.usage` / `cachedReadTokens` 归一化；`config-options.ts` 经 `modelVariantFamilies` 将 flat `<family>:<level>` 模型变体折叠为家族模型 + 虚拟 `thought_level` 配置项并在 `setAcpConfigOption` 时还原线上传输值 |
| 终端审批 | `terminal-approval.ts` / `terminal-approval.test.ts` | `terminal/create` 先弹审批卡（允许一次/信任此工作区/拒绝）；信任文件每次重读；决定写 JSONL 审计日志 |
| IO | `acp-fs.ts` 留守（拒读提示使用 Montree 品牌）；终端管理 `AcpTerminalManager` 与输出缓冲已迁 `@yitom/acp-client` | 工作区真实读写使用 SDK 的 realpath 边界检查与流式 UTF-8 有界读取，别名指向电子书/PDF 同样拦截；终端最小继承 SDK 的 OS/CLI 基线环境及大小写代理变量，按会话切换、取消和关闭回收终端并使在途批准失效，断连兜底全量回收（虚拟文件定义见 `@montree/contracts`：`packages/contracts/src/agent/montree-virtual-fs.ts`，快照类型同目录 `packages/contracts/src/agent/montree-snapshot.ts`） |
| MCP | `mcp/stdio-server.ts`、`mcp/tool-server.ts`、`mcp/present-guide.ts`、`mcp/snapshot-call-context.ts`、`mcp/session-config.ts` 与 `mcp/diagnostics.ts` | 官方 MCP TypeScript SDK v2 服务端支持 `2026-07-28` 及旧版 `initialize`，开启 `tools.listChanged`、`resources`（静态与模板规范 `montree://guides/*` + 实时文档 `montree://document/*`）、`prompts`、单形态工具 `outputSchema` + JSON `structuredContent`，并经 `mcp/snapshot-call-context.ts` 贯通 `notifications/progress` 与 `AbortSignal` 取消。每窗口独立管道、令牌与快照；关闭窗口时销毁服务 |
| 专篇 | `parameterized-model-picker.md` | cursor 参数化模型选择：两态、握手标记、Invalid params 根因与渲染三层设计 |
| 专篇 | `mcp-endpoint-architecture.md` | MCP stdio 接入、窗口生命周期、命名管道归属与发行版诊断日志 |

`mcp/tool-server.ts` 将已有 JSON Schema、工具处理函数、MCP 2.0 资源处理器（`resources/list` / `resources/read`）与调用元数据接入官方 SDK，`mcp/tool-server.test.ts` 使用官方客户端验证。`mcp/stdio-server.test.ts` 覆盖真实 Electron Node 子进程、新旧协议、重连、窗口隔离与日志隐私。`mcp/montree-mcp-server.ts` / `.test.ts` 包含 SDK 驱动的 HTTP 诊断端点与工具目录。阅读器、目录、截图与按需展示规范（及 `montree://guides/*` 资源）分别见 `mcp/inkdown-mcp-tools.ts`、`mcp/inkdown-mcp-toc-tools.ts`、`mcp/reader-visual-tools.ts` 与 `mcp/present-guide.ts`。

标记提议模型 `mark-proposal`（单条·批量）与章级建议 `chapter-mark-plan` 归本地 `@montree/annotations`（与渲染 `ChapterMarkPlanCard` / `ProposeMarkCard` 对接），不在本包。

`mcp/document-tools.ts` 为宿主文档编辑扩展：`montree_markdown_guide`、`montree_diagram_guide`、`montree_present_guide`、`montree_render_ui`、`montree_table_read/edit`、`montree_ppt_read/edit/edit_text/delete/chart_edit/design_edit/animation_edit`、`montree_docx_read/edit_text`、`montree_document_undo/save`，通过快照桥接操作当前内存模型（`montree_render_ui` 为文档无关的声明式扁平树 Generative UI 顶层只读工具，在主进程直接校验并返回 `PresentGenUi`，不走渲染快照回路）；工具使用文档路径、revision、选区 ID 和匹配数量校验，不自行解析用户文件。`edit_text` 支持段落、片段与 UTF-16 字符范围及组合内部，替换前核对原文，保留范围外样式。高级查询先返回能力/影响范围/样式/效果 ID；图表与内嵌 XLSX 同步，设计工具核对共享影响页，动画工具核对旧列表，复杂内容保留并拒绝覆盖。`montree_present` 声明展示卡与离线小应用，完整规范通过 `montree_present_guide` 或 `montree://guides/present` 按需读取。

montree_markdown_guide 按需返回 Markdown 文档图解/本地交互组件格式及静态降级规则；模型须走当前正文 revision 与 text-edit 插入，不以聊天 present 代替写入。

`mcp/translation-tools.ts`（+ `.test.ts`）为独立翻译上下文唯一结果工具 `montree_translation_emit`：严格参数校验、请求归属、连续序号/重试去重与逐项 IPC 推送；翻译端点不暴露工作区/阅读器工具。

### ACP SDK 0.3.1 接入边界

- 运行时从公共 Plugin 注册表解析，回调依赖公共 `HostTerminalPort`。Codex 自定义供应商优先读 Electron `userData`，并通过宿主的 TOML 合并兼容旧表名；没有宿主配置时回落 SDK 默认目录。
- `mcp/connection-health.ts` 继承 `@yitom/acp-client` 的 `McpConnectionHealth` 并复用 `McpDiscoveryTimeoutError`。宿主提供本地化超时文案，并在各窗口 MCP 服务内汇总工具调用。
- prompt 回合已切换为 SDK 的 `sdkRequestWithActivity` + `createSdkRequestActivityController` 活动超时，并在权限审批、elicitation、终端审批期间自动暂停计时，由 `session/update`、fs/terminal I/O、MCP 快照及子进程输出自动续期；控制面已补齐 `logout`、`session/set_mode`、`session/list`、`session/delete`、URL elicitation 与 `elicitation/complete`。
- `/internal` 留守文件和终端的 Node 实现、代理存取及环境生成、stdio 桥接与 session/close 批处理、活动请求封装、Codex 供应商配置和 Cursor 目录探测辅助函数，以及底层探针测试。运行时清单由 SDK `listAcpRuntimes()` 返回，包含已声明的 `supportTier` / `verifiedVersions` 并与渲染层策展列表合并展示。
- 多窗口 `AsyncLocalStorage` 隔离、WSL 登录 shell / 发行版匹配的温进程复用、Codex TOML 合并、电子书/二进制别名拦截的虚拟文件系统、以及含窗口 `AsyncLocalStorage` 与 OpenCode 同会话冷启动的 MCP 恢复继续由宿主精确编排以保留桌面端既有契约。
