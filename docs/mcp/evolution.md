# Montree MCP 演进史

Montree 的 MCP 从一个让 Agent 按需读取目录的本地服务，演进为同时支持阅读、批注与文档编辑的工具系统。随着工具增多，设计问题也变了。早期要让 Agent 读到当前页面，中期要保证它读的是正确窗口和文档，近期要让高频操作保持直达，同时减少每次交给模型的工具定义和说明。

本文以 `v0.5.0` 的发布记录和实现为终点。当前调用链、协议覆盖与具体取舍见 [Montree MCP 架构与设计](./architecture.md)。

## 2026 年 8 月 · 从目录查询到五个参数化工具

最早的进程内 MCP 服务只提供 `inkdown_get_toc`。Agent 可以在需要时自行查目录。随后接入当前章节正文、选区、书签、批注与高亮等阅读状态，阅读对话开始能围绕用户正在看的内容行动。 [最早的 MCP 服务](https://github.com/yitom486/montree/commit/baf9fc07) · [章节读取](https://github.com/yitom486/montree/commit/f5260f7a) · [选区与标记](https://github.com/yitom486/montree/commit/34594802)

8 月 31 日的第一次工具瘦身把相近工作合并成五项。`inkdown_read` 聚合正文读取，`inkdown_list_marks` 聚合标记查询，`inkdown_propose_mark` 承载提议流程，另保留独立的 `inkdown_get_selection` 和 `inkdown_create_bookmark`。这次优化发生在工具接口内部，通过参数表达同类操作，减少多个近义工具之间的选择成本。 [五工具重构](https://github.com/yitom486/montree/commit/be0adb4e)

## 2026 年 9 月 · 工具从读书扩展到分析与呈现

只读查询开始标记只读和幂等属性，独立查询可并发，写入仍按提交语义处理。随后增加图解和跨章节实体追踪，Agent 能把多个章节中的证据组织成可阅读的结果。这个阶段同时出现了两类需求。稳定、频繁的动作需要容易调用，图解等低频操作则有更丰富的参数和渲染约束。 [只读并发与上下文精简](https://github.com/yitom486/montree/commit/84003258) · [图解和跨章追踪](https://github.com/yitom486/montree/commit/ad0a4183)

通用 ACP 会话、认证与运行时接入随后拆到 `@yitom/acp-client`，客户端库与桌面应用可以独立演进。后来宿主专用的阅读快照和 MCP 工具定义迁回 Montree，以便文档格式、渲染状态和业务操作由桌面端直接维护。 [ACP 客户端解耦](https://github.com/yitom486/montree/commit/1062ae9c) · [宿主工具迁回](https://github.com/yitom486/montree/commit/7e07e03e)

## 2026 年 10 月 · 解决多窗口与长会话中的工具可用性

10 月初的 MCP 接入使用本地 HTTP 端口与鉴权令牌，公开工具逐步统一为 `montree_*`，并保留旧名称兼容。随后多窗口工作区和 WSL 的到来要求工具始终指向建立会话的窗口。现在的生产路径采用 ACP 下发的 stdio 配置，Agent 启动桥接子进程，再连到窗口专属管道或 socket。目录助手使用自己的工具目录。HTTP 端点继续用于诊断和集成测试。 [HTTP 接入与鉴权](https://github.com/yitom486/montree/commit/bd7c73a4) · [工具命名转译](https://github.com/yitom486/montree/commit/a9abf41e) · [窗口隔离与 WSL](https://github.com/yitom486/montree/commit/c8b80b35)

工具开始处理更长的章节和更有状态的编辑任务。`montree_read` 引入字符偏移与分段续读。批注与修改建议通过工具调用 ID 关联卡片，去重重放结果。工具连接也从「已配置」进一步细分到「Agent 确实请求过目录且连接仍存活」。发生断连时，恢复流程会重新绑定原会话，等待工具被重新发现，再继续下一轮。 [长文分段读取](https://github.com/yitom486/montree/commit/f8d73398) · [卡片关联与去重](https://github.com/yitom486/montree/commit/437c9c26) · [长会话恢复](https://github.com/yitom486/montree/commit/4e8bf52e)

## 2026 年 11 月底至 12 月初 · 引入官方 SDK 与 Code Mode

11 月底，stdio 和 HTTP 服务迁入官方 MCP TypeScript SDK，统一协议处理并保留旧客户端握手兼容。12 月初新增 `montree_codemode`，以 QuickJS-WASM 承载脚本内的多步读取、过滤、并发查询和结果整理。默认只读编排，交互卡片和提议继续作为独立工具。第一次引入 Code Mode 时，重点是把多条工具调用连起来。后续才把高频直调与低频发现的分工明确下来。 [迁移官方 SDK](https://github.com/yitom486/montree/commit/c9757112) · [引入 Code Mode](https://github.com/yitom486/montree/commit/73e1817d) · [发布记录 v0.4.35–v0.4.36](https://github.com/yitom486/montree/blob/28b16a9b/CHANGELOG.md)

`v0.4.37` 接入 `@yitom/acp-client@0.3.3` 的 MCP 信任匹配。Antigravity 使用已发现的 Montree 只读工具时，可以由宿主完成单次批准。用户也可以在会话中显式开启 Montree 的 `Full mode` 来调整内置写入工具审批。`v0.4.38` 随安装包交付了这一能力。Code Mode 的工具范围和 Antigravity 的审批范围各自独立。 [v0.4.37–v0.4.38 发布记录](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/CHANGELOG.md#L43)

## v0.5.0 · 工具、资源和提示词各司其职

这一版在同一条 MCP 链路上做了三件事。

1. **保留高频直达。** 正文、选区和视口截图继续提供独立入口。需要关联界面的卡片与提议也保留自身工具身份。
2. **让长尾能力按需发现。** 低频只读工具经 `montree_codemode` 的 `searchTools()`、`ALL_TOOLS` 和 `describeTool()` 查找与调用。展示、Markdown、图解规范和实时文档快照有独立的资源 URI，阅读工作流可用 MCP 提示词呈现。
3. **让目录随工作区变化。** 阅读、文本、表格和 PPTX 的顶层写入目录各有范围。活动文档或编排模式变化时，服务端发送工具列表变更通知。常用工具逐步提供结构化结果，较长的读取操作接入进度与取消。

发布记录给出的阅读场景对照是 **19 项 / 29.9 KB → 9 项 / 15.5 KB**。前一数字组和后一数字组描述顶层目录，说明定义传输的减少。实际上下文与响应速度还取决于 Agent 怎样把目录交给模型、怎样缓存，以及任务是否需要额外发现。 [MCP 能力扩展提交](https://github.com/yitom486/montree/commit/2396b32aa49c91efe84a9408dd35604fa17034ec) · [目录分层提交](https://github.com/yitom486/montree/commit/738c8fb0cc47980d3ff806f06a6ab565a97c3997) · [v0.5.0 发布记录](https://github.com/yitom486/montree/blob/cc4b3a88b3225c16352efe7fa5381d988feddf68/CHANGELOG.md#L11)

从最早的五工具瘦身到现在的九项顶层目录，优化所在的层级已经改变。早期通过合并相近接口减少工具数量。现在通过直接调用、沙箱发现和独立资源，让模型先看到最有用的操作，再按需取得更具体的能力及其参数，同时保留多窗口归属、审批与编辑校验。
