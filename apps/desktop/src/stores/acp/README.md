# src/stores/acp

ACP 智能体交互与次世代伴读 HUD 专职状态管理。由原 1182 行巨石仓库 `acp-ui-store.ts` 拆解分流而成。

| 文件 | 职责说明 |
| :--- | :--- |
| `acp-types.ts` | 会话线程、多运行时会话视图（`AcpRuntimeSessionView`）、权限审批卡与 HUD 模态通用数据类型定义与线程会话辅助；线程带可选的 `codeMode`（PTC 请求，仅对下次 new/resume 生效） |
| `session-slice.ts` | 多运行时持久连接态映射（`runtimeStates` / `promptingByThread` / `lastSeenSeqBySession`）与当前视图同步投影、`hydrateLiveRuntimes` / `recordSessionSeq`、运行时切换（不销毁旧运行时后台状态）、会话 ID、模型与配置项偏好（preferredConfig）、协议 `sessionModes` / `/` 斜杠命令目录 `availableCommands`、Wave 3 收窄能力标记（`steeringMode`/`compactionSupported`/`forkMode`/`rewindSupported`/`quotaSupported`）、瞬态运行时信号（`providerNotice`/`activeSubagents`/`threadGoal`）、持久化的 `mcpCodeMode`（`'off'`/`'read-only'`/`'full'`，默认 `'read-only'`）与 `generativeUiEnabled`（默认开启）；断线/出错仅清理对应运行时的瞬态 |
| `chat-slice.ts` | 宿主线程业务元数据、工作区路由、后台线程并发写入（按 `threadId` 精确落库不打断其他线程）、回放清洗、`config_option_update` / `current_mode_update` / `available_commands_update` / `provider_notice` / `subagent_update` / `thread_goal` / `plan_proposed` 元数据更新、`forkActiveThread` 与快照提议；`setThreadCodeMode` 只改线程请求，不重连当前会话；通用消息/回合意图经 `chat-session-authority` 仅在包内归约，宿主 messages 是包 feed 的兼容投影 |
| `chat-helpers.ts` | 线程草稿修剪（保留运行中与待审批线程）、提议挂载与工具调用卡片解析纯逻辑辅助；线程↔运行时绑定防线（`ensureActiveThreadForRuntime` + `patchActiveThread` 错位纠偏 + `patchThreadById` 后台精确落库） |
| `permission-slice.ts` | 按线程分桶的工具调用权限审批队列（`pendingPermissionQueuesByThread` / `activePermissionIndexByThread`、`pendingPermissionsByThread` + 当前视图投影 `pendingPermission`）与审批记录同步 |
| `elicitation-store.ts` | 独立瞬态表单队列和至多 40 条回执；绑定线程，不持久化待回答请求，不写入包的消息 feed |
| `hud-slice.ts` | 伴读 HUD 面板开闭与输入框调度（打开/聚焦时切回共享辅助区的聊天页，支持 `openPanelWithComposerDraft` 携带划词追问草稿开面板） |
| `reader-hud-store.ts` | 伴读 HUD 独立表现层（三态切换、自由拖拽坐标、四大 Tab、共享辅助区当前页、卡轨开关（新用户默认收起）、全屏图表模态） |
| `acp-store.ts` | Slices 组装、包 feed 只读投影与业务元数据持久化（`montree-acp-metadata/v2`）；旧历史键保留，消息正文仅由包会话持久化 |
| `window-storage.ts` / `window-storage.test.ts` | 按 preload 窗口标识分区聊天历史；主窗口兼容旧历史，新窗口仅继承界面和运行时偏好 |
| `index.ts` | 模块统一导出入口 |

---

### 设计原则与架构边界
1. **Slices 模式物理隔离**：每个切片文件仅百余行，逻辑清晰内聚，彻底解决巨石代码维护痛点。
2. **纯 UI 隔离**：`reader-hud-store.ts` 专职处理界面拖拽、Tab 切换、抽屉模态等纯前端视觉状态，避免与底层 ACP JSON-RPC 消息流混杂。
3. **单权威兼容投影**：父级 `acp-ui-store.ts` 保持业务接口，消息数组来自包订阅；外部修改投影不会成为包 feed 写入源，产品恢复/提议清洗必须走显式受控更新入口。
