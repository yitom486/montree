# Montree MCP 架构与设计

Montree `v0.5.0` 在标准 MCP 上组织了一套面向阅读和编辑的工具目录。常用操作直接调用，低频能力进入可搜索的编排目录，详细规范和实时文档状态通过资源读取。这个设计保留了 Agent 主动取用工具的能力，同时缩小了日常对话需要承载的定义与中间结果。历史背景见 [Montree MCP 演进史](./evolution.md)。

## 请求如何到达当前文档

ACP 负责启动和控制 Agent 会话，并在 `session/new`、`session/load` 或 `session/resume` 时提供 MCP 端点配置。Agent 同时作为 MCP 客户端启动 Montree 的 stdio 桥。桥连接当前窗口的命名管道或 Unix socket，经令牌验证后进入主进程的 MCP 服务。服务从该窗口取得正文、选区等快照，或经该窗口调用编辑和标记能力。每个窗口独立维护端点、归属和连接状态。目录助手与翻译会话使用各自的工具范围。 [stdio 与窗口生命周期](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/apps/desktop/electron/services/acp/mcp-endpoint-architecture.md)

```mermaid
flowchart LR
    Host[Montree 宿主] -->|ACP 会话与 MCP 配置| Agent[Agent]
    Agent -->|MCP stdio| Bridge[stdio 桥]
    Bridge -->|窗口管道和令牌| Server[MCP 服务]
    Server --> Direct[顶层直调]
    Server --> Code[Code Mode 沙箱]
    Server --> Resources[资源与提示词]
    Direct --> Window[所属窗口的文档与编辑状态]
    Code --> Window
    Resources --> Window
```

同一窗口可以为新聊天重新下发端点。旧会话首次拉过目录的状态可以帮助诊断连接，但无需把工具名或调用步骤从旧聊天带给新聊天。长会话检测到已发现过工具的连接关闭时，会尝试恢复原会话并等待新一轮工具发现。连接详情区分端点已配置、连接已发现工具、工具实际已调用。 [会话恢复和诊断](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/apps/desktop/electron/services/acp/mcp-endpoint-architecture.md#L9)

## 顶层工具与按需编排

| 任务 | 入口 | 设计理由 |
| --- | --- | --- |
| 读正文、取选区、截取视口 | `montree_read`、`montree_get_selection`、`montree_capture_viewport` | 高频单步直接发 MCP 调用。需要多步协作时也能在沙箱中使用。 |
| 生成卡片、给出提议或添加书签 | `montree_present`、`montree_generate_diagram`、`montree_propose_mark`、`montree_suggest_chapters`、`montree_create_bookmark` | 这些独立入口保留了调用身份，便于 UI 关联结果、审批和用户操作。 |
| 查阅读标记、检查文档或跨章追踪 | `montree_codemode` | Agent 从可调用目录选工具，按需加载参数。多个相关查询可以留在一次外层 MCP 调用内。 |
| 获取详细规范或阅读工作流 | `montree://guides/*`、`montree://document/*`、MCP prompts | 说明、实时数据和可复用流程各有可发现的入口，减少工具定义中常驻的长说明。 |
| 编辑 Markdown、表格或 PPTX | 与活动文档匹配的顶层写入工具，可编排的写入也能进入读写模式 | 随任务变化展示相关入口。写入由实际处理器校验文档类型、目标、版本和参数。 |

默认 `read-only` 把可编排的低频只读工具移到沙箱目录，保留高频直调与必要的独立工具。`full` 还把可编排的写入纳入沙箱。`off` 停用沙箱入口，并恢复完整的顶层工具目录。文档档位过滤启用编排时公开的顶层列表。它是发现策略，底层调用仍以处理器校验和审批为准。 [目录选择与文档档位](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/apps/desktop/electron/services/acp/mcp/codemode-tool.ts#L105) · [调用兼容路径](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/apps/desktop/electron/services/acp/mcp/tool-server.ts#L280)

`montree_codemode` 的工具说明自带可调用名称索引。脚本可用 `searchTools(keyword)` 按名称、标题或描述做字符串匹配，省略关键词可列出全部可调用工具。`ALL_TOOLS` 也能查看目录，`describeTool(name | names[])` 负责展开完整参数签名。Agent 可以在一次脚本执行中筛选、调用并返回摘要。无须先把每个低频工具的完整 schema 放进顶层目录。以下示例展示路径，独立发现步骤也可先返回搜索结果供 Agent 决定下一步。 [搜索与签名实现](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/apps/desktop/electron/services/acp/mcp/codemode-tool.ts#L355)

```js
const candidates = JSON.parse(await searchTools('list_marks'))
if (!candidates.some(tool => tool.name === 'montree_list_marks')) return candidates

const result = await tools.montree_list_marks({ filter: 'all' })
return { count: result.count, marks: result.marks }
```

## 与完整平铺目录相比

平铺目录让每个工具都拥有独立调用入口。小目录或几乎每项都常用的场景下，这种组织方式简单直接。Montree 的阅读和编辑工具有明显的频率差异，图解说明和格式专用编辑参数也容易膨胀。此时让每个定义全量进入顶层，会把许多当前用不到的选择和参数交给 Agent。

| 维度 | 平铺目录 | Montree 分层目录 |
| --- | --- | --- |
| 初次发现 | 一次取得完整工具定义 | 先拿短目录，低频工具需要时再展开签名 |
| 单步阅读 | 一次直接调用 | 高频路径仍是一次直接调用 |
| 多步取数 | 可能把多次调用的中间结果返回 Agent | 脚本可在本地合并、过滤或并发读，再返回任务所需结果 |
| 长规范与实时数据 | 常随工具描述或消息携带 | 按 URI 获取规范与当下文档状态 |
| 稳定性与成本 | 发现过程简单，目录增长时前置负载变高 | 依赖 Agent 愿意选择编排入口，额外搜索也会产生调用与执行开销 |

发布记录的阅读场景从 **19 项缩到 9 项**，工具数约少 **53%**，序列化目录从 **29.9 KB 降至 15.5 KB**，约少 **48%**。这是目录体积的对照。模型侧实际消耗取决于 Agent 的工具注入、缓存、所读资源、编排脚本和结果大小，不能从字节数直接推算 token、耗时或成功率。主要收益来自降低常驻定义成本、保住高频路径，以及避免把多步任务的每个中间结果都交回模型。 [v0.5.0 发布记录](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/CHANGELOG.md#L11) · [目录字节统计实现](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/apps/desktop/electron/services/acp/mcp/stdio-server.ts#L23)

## 实际使用的 MCP 能力

项目中「MCP 2.0」指这次基于官方 TypeScript SDK v2 的集成。官方协议修订用日期标识。Montree 的 `serveStdio` 接入支持 `2026-07-28` 的 `server/discover` 与旧版 `initialize` 握手。JSON-RPC 2.0 是底层消息格式。旧版与新版的通知和协商细节由 SDK 处理，客户端仍需支持对应能力。 [MCP `2026-07-28` 规范](https://modelcontextprotocol.io/specification/2026-07-28) · [TypeScript SDK 协议版本](https://ts.sdk.modelcontextprotocol.io/v2/protocol-versions) · [Montree stdio 兼容测试](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/apps/desktop/electron/services/acp/mcp/stdio-server.test.ts#L101)

| 能力 | Montree 的用法 |
| --- | --- |
| `tools/list`、`tools/call` 与注解 | 发布当前顶层目录，以 JSON Schema 校验入参。`readOnlyHint`、`idempotentHint` 等随工具定义发布，宿主也用实际列出的只读属性辅助审批。 |
| `outputSchema`、`structuredContent` | 选区、阅读标记等单一形态的工具可返回可直接消费的结构化数据。仍提供内容块供兼容端展示，截图等结果继续使用合适的内容类型。 |
| `resources/list`、`resources/templates/list`、`resources/read` | 用 `montree://guides/*` 暴露 Markdown、卡片、图解规范及专题模板。用 `montree://document/*` 按需读取目录、视口、选区和标记。沙箱也可用 `readResource()` 读取可用资源。 |
| `prompts/list`、`prompts/get` | 发布章节对比、跨章追踪、阅读测验、图解等带参数的提示词模板。客户端支持时可单独获取流程说明。 |
| 工具目录变更 | 文档档位和编排模式改变时，通过 SDK 通知工具目录变更。旧版连接走 `notifications/tools/list_changed`，新版的订阅方式按 SDK 协议路径处理。Agent 是否及时重拉仍取决于其客户端。 |
| 进度与取消 | 请求携带 `progressToken` 时，提供进度的任务可发送 `notifications/progress`。`AbortSignal` 传入调用、沙箱和实现了取消的窗口快照路径。 |

这里覆盖了 MCP 服务端的三类核心能力（工具、资源、提示词），加上结构化结果、变更、进度、取消和协议兼容。资源和提示词当前声明 `listChanged: false`。资源内容在读取时返回当前状态。上述范围之外，`montree_codemode` 是 Montree 提供的普通 MCP 工具，QuickJS 编排与 Antigravity 的 ACP 审批都由各自应用层实现。`v0.5.4` 进一步补齐了文档无关的零 `$ref` 声明式 GenUI（`montree_render_ui`）、Word 原子正文编辑（`montree_docx_read` / `montree_docx_edit_text`）、仅限本机回环开发站的只读 DevTools 诊断（`montree_browser_diagnostics`），并在渲染端接入了 SEP-1865 MCP Apps 沙箱宿主卡片（`McpAppCardLazy`）；外部 MCP Server 的 `ui://` 资源懒读取与反向工具代理转发将在后续版本接通。Tasks 等其余扩展尚未列入覆盖范围。 [服务端能力与调用处理](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/apps/desktop/electron/services/acp/mcp/tool-server.ts#L128) · [资源和提示词定义](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/apps/desktop/electron/services/acp/mcp/present-guide.ts#L112)

## 执行、审批和验证边界

QuickJS-WASM 脚本只有宿主注入的工具和辅助函数，直接的 Node、文件系统、网络和定时器接口不在其能力内。宿主在工具边界校验请求并限制执行时长、内存、并发与输出。默认文本输出上限是 12,000 字符，`max_output_tokens` 在这里换算为字符预算。读写编排仍经各工具处理器，脚本里的相关写入有序执行。调用源、工具名、耗时、失败与返回文本字节数可用于诊断和目录调优。 [沙箱执行与限制](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/apps/desktop/electron/services/acp/mcp/codemode-tool.ts#L69) · [Montree ACP 实现说明](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/apps/desktop/electron/services/acp/README.md#L19)

Antigravity 可能通过 ACP 请求确认 `montree_codemode`。Montree 只对当前会话已经实际发现的本地工具做信任匹配，默认只批准目录标注只读且请求提供 `allow_once` 的工具。Antigravity 的 `Full mode` 可以显式扩大 Montree 内置工具的审批范围，Code Mode 的 `full` 则决定脚本能编排哪些工具。这两个设置独立。终端、外部 MCP 与其余操作继续由各自审批机制处理。 [Antigravity 审批接线](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/apps/desktop/electron/services/acp/acp-connection.ts#L799)

### 新会话实测

2026 年 12 月 2 日 22:39（北京时间），在 Antigravity ACP Server `1.5.20` 的新建会话中，输入「列出这本书已有的书签和高亮」，没有提供工具名。界面显示一次 `montree_codemode` 调用，用时约 2 秒，答复为 0 条。本机 `acp-mcp.log` 与截图的会话 ID 匹配，并在同一调用链中记录了 `montree_codemode` 的只读审批、`montree_list_marks` 的 `origin=script` 成功调用，以及编排结果 `mode=read-only`、`callCount=1`、`ok=true`。

这个例子验证了新会话可以从简短的顶层目录进入编排、调用未单列的低频工具并取得结果。日志只记录调用元数据，因此无法区分 Agent 是先调用了 `searchTools()`，还是从入口自带的名称索引里直接识别了工具。也不能据一次完成推断所有模型和提问都会主动选中正确工具。集成测试分别覆盖目录裁剪、沙箱内搜索与参数发现、工具与资源执行，以及目录通知。 [目录和沙箱测试](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/apps/desktop/electron/services/acp/mcp/codemode-tool.test.ts#L99) · [服务端集成测试](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/apps/desktop/electron/services/acp/mcp/tool-server.test.ts#L94)
