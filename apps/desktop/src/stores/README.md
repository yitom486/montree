# src/stores

Zustand 本地状态（可 persist）。IPC / 服务端数据用 TanStack Query（`src/api/`），不要塞进这里。

Selector 返回对象时必须 `useShallow`：见 `.cursor/rules/zustand-selectors.mdc`。  
阅读器导航粒度：见 `.cursor/rules/reader-navigation.mdc`。

| 文件 | 功能 |
|------|------|
| `editor-ui-store.ts` / `.test.ts` | 明暗基底、内置主题预设记忆（旧版 `sepia` 自动迁移至 `paper-white`）、窗口背景参数、视图模式、侧栏与各文件滚动位置等编辑器 UI；目录定位请求仅驻内存，不持久化 |
| `app-settings-store.ts` / `.test.ts` | 用户设置（自动保存间隔、verbose 日志、划词翻译目标语言、独立 Agent 选择与按运行时独立的模型/思考档，未配置思考档时采用最低可用策略）；Markdown 默认所见即所得，源码切换不持久化，兼容旧设置迁移 |
| `active-document-store.ts` | 当前打开文档路径/类型（供 Agent turn-context 等） |
| `draft-store.ts` | 未保存草稿（localStorage；键按 workspaceId 隔离，local 沿用裸键） |
| `workspace-store.ts` / `.test.ts` | 当前窗口工作区描述符/连接状态（身份与代际守卫；对象 selector 经 useShallow） |
| `error-log-store.ts` | 渲染端错误日志列表 |
| `reader-translation-store.ts` | 按文档隔离的翻译卡临时会话：流式译文/解读、保存状态、原选区写入器与浮窗位置；组件重挂载/窗口缩放保留，显式关闭才删除，不落盘 |
| `reader-navigation-store.ts` | 阅读器目录 / flatIndex / 当前章（侧栏与底栏共用）/ PDF 当前页 pageNum（仅 Agent 快照用） |
| `reading-progress-store.ts` | 阅读进度百分比等（含在线文档滚动比例） |
| `web-doc-store.ts` | 当前在线文档 URL、最近打开的文档站 |
| `library-store.ts` | 阅读馆视图状态与持久化：主导航 Tab（发现 / 书架 / 稍后阅读 / 最近）、资讯来源与频道（HN / Lobsters / RSS / arXiv / AI 前沿 / Linux.do）、自定义 RSS 订阅、书架分类筛选、滚动位置记忆、阅读器返回上下文、已读条目 key、稍后阅读与书架条目；不含演示数据，首次使用为空 |
| `acp-ui-store.ts` | Agent 连接、权限、业务线程元数据与包消息只读投影；消息 feed/回合由 `@yitom/chat-session` 唯一归约和持久化；元数据同步落盘，线程会话 id 按运行时分桶（`agentSessionIds`） |
| `annotation-agent-store.ts` | 批注 AI 助手：按书线程、独立 agentSessionIds（按运行时分桶）、pendingDraft |
| `tts-store.ts` | 语音朗读状态适配与偏好持久化：保留组件公开动作、配置校验/主进程同步、播放器位置与最近 100 章播放位置快照；音频资源、流订阅、暂停/跳转与释放由 `lib/reader/tts/playback-engine` 实例管理，经状态端口回写；热更新释放实例。原有行为回归见 `tts-store-stream.test.ts`，引擎生命周期回归见 `lib/reader/tts/playback-engine.test`。 |
| `subsession-progress-store.ts` | 独立副会话（目录 AI 整理等）流式进度与实时看板状态（步骤计数、当前工具、思考摘要） |
| `gen-ui-canvas-store.ts` / `.test.ts` | 主工作区 GenUI 并排宽画布状态（仅驻内存，不落盘；支持从侧栏展开/收起卡片并随 `montree_patch_ui` 原地同步） |
| `acp-chat-types.ts` | Agent 聊天消息结构与解析辅助（非独立 store）；兼容 ACP `content` 与 MCP `rawOutput.result.content/structuredContent`，主聊天与批注助手共用；现为 `@yitom/chat-core` 的兼容重导出层（类型/函数源已迁 core） |
| `acp/` | ACP 智能体交互与次世代伴读 HUD 专职子状态（见 `acp/README.md`） |

协议/传输/认证纯逻辑已独立至 `@yitom/acp-client`；本目录仅存 UI 与会话展示状态，不放 IPC 数据。
