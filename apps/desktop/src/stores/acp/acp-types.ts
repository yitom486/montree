import { isSameWorkspace } from '@montree/contracts'
import { DEFAULT_ACP_RUNTIME_ID } from '@yitom/contracts'
import type { AppErrorCode } from '@montree/contracts'
import type { AcpConfigOption, AcpConnectionStatus, AcpPromptCapabilities, AcpPromptMode } from '@yitom/contracts'
import type { AcpPermissionOptionView } from '@/lib/agent/acp-permission'
import type { AcpChatMessage, AcpChatRole } from '@/stores/acp-chat-types'
import type { AcpMessageAttachment } from '@/lib/agent/acp-composer'
import type { AcpPreferredConfigMap } from '@/lib/agent/acp-config-preferences'
import type { AcpThreadUsage } from '@/lib/agent/acp-update-adapter'
import type { MarkProposalStatus } from '@montree/annotations'
import type {
  AcpAvailableCommandItem,
  AcpForkMode,
  AcpSessionModesState,
  AcpSteeringMode,
  MontreeMcpCodeMode,
} from '../../../contracts/acp'
import type { ChatScrollState } from './chat-slice'

export interface AcpProviderNoticeState {
  kind: 'quota' | 'retry' | 'warning' | 'info' | 'plan'
  message: string
  resetsAt?: string
  receivedAt: number
}

export interface AcpSubagentState {
  agentId: string
  state: 'running' | 'completed' | 'failed' | 'cancelled'
  label?: string
  summary?: string
  error?: string
  updatedAt: number
}

export type AcpHudDisplayMode = 'docked' | 'floating' | 'capsule'

export const MAX_THREADS = 40
export const MAX_MESSAGES_PER_THREAD = 300

export interface AcpPendingPermission {
  requestId: number
  sessionId?: string
  toolCallId?: string
  summary: string
  options: AcpPermissionOptionView[]
  toolCall?: Record<string, unknown>
}

export interface AcpChatThread {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  workspaceRoot?: string
  /** 所属 Agent 运行时，默认为 DEFAULT_ACP_RUNTIME_ID ('codex-acp') */
  runtimeId?: string
  /**
   * 会话级 Code Mode（PTC）：仅对声明 `_meta.toolsMode` 的 Agent 显示。
   * 只影响下一次 session/new|resume；已激活的会话不会中途切换。
   */
  codeMode?: boolean
  /**
   * 每个 ACP 运行时最近一次的 sessionId：断开后仍保留，供同运行时重连 resume/load。
   * 按运行时分桶：切换 Agent 不覆盖其他 Agent 的会话 id。
   */
  agentSessionIds?: Record<string, string | null>
  /** Read-only compatibility projection of the owned chat-session feed. Write through actions. */
  messages: AcpChatMessage[]
  /**
   * ACP `usage_update` 落库（线程级纯记录，不新建消息）：
   * 形状与归一化同源，见 `lib/agent/acp-update-adapter` 的 `AcpThreadUsage`
   * （used=已用 tokens，size=上下文窗口大小，cost=费用（可空），
   * thinkingTokens=思考 tokens，取自 `update._meta.thinkingTokens`，缺省不写）。
   */
  usage?: AcpThreadUsage
}

export interface AcpUiStore {
  panelOpen: boolean
  /** 伴读 HUD 模式：docked=侧栏分栏（HUD 内可选），floating=悬浮伴读小窗（默认），capsule=极简药丸胶囊 */
  hudDisplayMode: AcpHudDisplayMode
  setHudDisplayMode: (mode: AcpHudDisplayMode) => void
  selectedRuntimeId: string
  status: AcpConnectionStatus
  sessionId: string | null
  statusError?: string
  statusErrorCode?: AppErrorCode
  configOptions: AcpConfigOption[]
  /** 协议层 `modes` 回退态（未下发 `category === 'mode'` configOptions 时供 `setSessionMode` 使用；内存态，断线清空） */
  sessionModes: AcpSessionModesState | null
  /** Agent 推送的 `/` 斜杠命令目录（内存态，断线/切运行时清空） */
  availableCommands: AcpAvailableCommandItem[]
  prompting: boolean
  /** 当前连接 Agent 的 prompt 能力（不持久化） */
  promptCapabilities: AcpPromptCapabilities
  /** 当前连接 Agent 是否声明会话级 code mode（PTC）；内存态，断线/切换清空 */
  codeModeSupported: boolean
  logoutSupported: boolean
  listSessionsSupported: boolean
  deleteSessionSupported: boolean
  steeringMode: AcpSteeringMode
  compactionSupported: boolean
  compactionInstructionsSupported: boolean
  forkMode: AcpForkMode
  rewindSupported: boolean
  quotaSupported: boolean
  /** 瞬态运行时状态条信号（不持久化，断线/切运行时/新会话清空）。 */
  providerNotice: AcpProviderNoticeState | null
  activeSubagents: AcpSubagentState[]
  threadGoal: string | null
  /** Montree MCP 工具编排模式（持久化；下次连接/重连生效） */
  mcpCodeMode: MontreeMcpCodeMode
  /** 是否开启通用生成式 UI（持久化，默认开启） */
  generativeUiEnabled: boolean
  antigravityTrustMontreeMcp: boolean
  /** 兼容模式：即使本机已安装 codex CLI，也使用 bunx codex-acp 桥接。 */
  preferCodexAcpBridge: boolean
  /** 用户是否已显式选择过运行时；未显式选过时可在首次探测到本机 codex 后自动切往 codex-native。 */
  runtimeSelectionExplicit: boolean
  /**
   * Cursor 横杠 canonical 模型目录（内存态，不持久化）：
   * connect 成功写入，disconnect/切换清空。见 session-slice。
   */
  modelCatalogByRuntime: Record<string, string[]>
  /**
   * 当前连接确认的 prompt 模式（内存态，不持久化）：
   * native = 静态规则已原生下发，本轮只发动态上下文；
   * compatibility = 默认值。connect 成功写入，disconnect/切换清空。
   */
  sessionPromptMode: AcpPromptMode
  sessionPromptModeReason?: string
  /** 当前绑定的工作区根目录（本地路径或 WSL UNC 路径） */
  currentWorkspaceRoot?: string
  threads: AcpChatThread[]
  activeThreadId: string
  historyOpen: boolean
  /** 各线程聊天滚动记忆（scrollTop + 是否贴底），悬浮/侧栏共用（persist） */
  chatScrollByThread: Record<string, ChatScrollState>
  /**
   * 各运行时下用户选过的 Mode / Model 等（persist）。
   * 连接后写回 Agent，避免每次重开都回到默认。
   */
  preferredConfigByRuntime: AcpPreferredConfigMap
  /** 当前待用户审批的工具权限（不持久化） */
  pendingPermission: AcpPendingPermission | null
  /** MCP 快照先于对应 tool_call 到达时暂存；仅当前回合有效，不持久化。 */
  pendingMarkProposalSnapshotContents: string[]
  /**
   * cursor load 回放清洗中的跨 chunk 悬垂缓冲（不持久化）：
   * 详见 ChatSlice.pendingReplayUserText。
   */
  pendingReplayUserText: { threadId: string; raw: string } | null
  /**
   * 活动线程包 feed 的 turnSettled 兼容投影：
   * finishStreaming 置 true；beginAgentReply/新建/清空线程置 false，切换恢复目标线程值。
   * 冻结后到达的 agent 文本 chunk（prompt 结果先于文本通知的竞态）照常合入
   * 正文，但不再点亮 streaming——否则另起一条永不落定的流式气泡。
   * 定居回放（freezeSettledStreaming）故意不碰：回放本就分批到达，
   * 中间态保持 streaming，由收尾统一冻结。
   */
  turnSettled: boolean
  /** 递增以触发 AgentComposer 聚焦（不持久化） */
  composerFocusNonce: number
  /** 递增以在输入框追加「选区」短标记（不持久化） */
  composerInsertNonce: number
  /** 递增以在输入框写入预设追问草稿（不持久化） */
  composerDraftNonce: number
  /** 待消费的预设追问草稿（不持久化） */
  pendingComposerDraft: string | null
  /**
   * 子会话（制卡/测验）的连接请求信令：nonce，0=无请求（不持久化）。
   * `useAcpSession` 监听并驱动完整 connect（含认证弹窗），子会话只发信号。
   */
  connectRequestedAt: number
  requestConnect: () => void
  /**
   * 子会话（目录/制卡/测验）的运行时切换信令：0=无请求（不持久化）。
   * `useAcpSession` 监听并驱动 switchRuntime。
   */
  runtimeSwitchRequestedAt: number
  requestedRuntimeId: string | null
  requestSwitchRuntime: (runtimeId: string) => void
  setPanelOpen: (open: boolean) => void
  togglePanel: () => void
  /** 面板已打开时聚焦输入框；不会强行打开面板（阅读器划选等场景） */
  requestComposerFocus: () => void
  /** 打开 Agent 面板并聚焦输入框（选区「问 Agent」） */
  openPanelAndFocusComposer: () => void
  /** 打开面板、聚焦，并通知输入框插入选区短标记 */
  insertComposerSelectionMarker: () => void
  /** 打开面板、聚焦，并将给定草稿预填至输入框 */
  openPanelWithComposerDraft: (text: string) => void
  /** 读取并清空待写入输入框的预设草稿 */
  consumePendingComposerDraft: () => string | null
  setHistoryOpen: (open: boolean) => void
  setSelectedRuntimeId: (id: string) => void
  setPreferCodexAcpBridge: (enabled: boolean) => void
  adoptDetectedDefaultRuntime: (id: string) => void
  setStatus: (status: AcpConnectionStatus, errorMessage?: string, errorCode?: AppErrorCode) => void
  setSession: (sessionId: string | null, configOptions?: AcpConfigOption[]) => void
  setPromptMode: (mode: AcpPromptMode, reason?: string) => void
  setConfigOptions: (options: AcpConfigOption[]) => void
  setSessionModes: (modes: AcpSessionModesState | null) => void
  updateCurrentModeId: (modeId: string) => void
  setAvailableCommands: (commands: AcpAvailableCommandItem[]) => void
  setPromptCapabilities: (caps: AcpPromptCapabilities) => void
  setCodeModeSupported: (supported: boolean) => void
  setV1Capabilities: (caps: {
    logout?: boolean
    listSessions?: boolean
    deleteSession?: boolean
    steering?: AcpSteeringMode
    compaction?: boolean
    compactionInstructions?: boolean
    fork?: AcpForkMode
    rewind?: boolean
    quota?: boolean
  }) => void
  setProviderNotice: (notice: AcpProviderNoticeState | null) => void
  dismissProviderNotice: () => void
  upsertSubagent: (entry: AcpSubagentState) => void
  clearCompletedSubagents: () => void
  setThreadGoal: (goal: string | null) => void
  forkActiveThread: (forkedSessionId: string, configOptions?: AcpConfigOption[]) => string
  setMcpCodeMode: (mode: MontreeMcpCodeMode) => void
  setGenerativeUiEnabled: (enabled: boolean) => void
  setAntigravityTrustMontreeMcp: (enabled: boolean) => void
  setPrompting: (prompting: boolean) => void
  setModelCatalog: (runtimeId: string, catalog: string[] | null) => void
  rememberConfigPreference: (
    runtimeId: string,
    configId: string,
    value: string | boolean,
  ) => void
  setPendingPermission: (pending: AcpPendingPermission | null) => void
  /** 把 permission 请求里的 toolCall 写入时间线，保证审批卡能挂上工具气泡 */
  ingestPermissionRequest: (pending: AcpPendingPermission) => void
  clearPendingPermission: (requestId?: number) => void
  appendUserMessage: (text: string, attachments?: AcpMessageAttachment[]) => void
  appendSystemMessage: (text: string) => void
  beginAgentReply: () => void
  clearMessages: () => void
  applySessionUpdate: (update: Record<string, unknown>) => void
  finishStreaming: () => void
  /**
   * 定居收尾冻结：与 finishStreaming 同一冻结语义（残留 streaming → false +
   * updatedAt=now，中间态 agent 气泡规整），但不碰 prompting。
   * load 恢复回放场景 prompting 本就 false，prompt 回合仍走 finishStreaming。
   */
  freezeSettledStreaming: () => void
  /**
   * 用户/服务端确认取消后调用：把仍在进行的工具调用显式标 cancelled。
   * 与收尾冻结配合——取消走 cancelled，未获知结果的残留走展示层“状态未知”。
   */
  cancelActiveTools: () => void
  /**
   * 失败回合回滚：prompt 返回失败后，删掉本回合新增的 agent/thought 文本
   * （如额度/网络失败前流进来的错误正文不再以正常气泡残留），工具记录保留。
   */
  rollbackFailedTurn: (keepIds: string[]) => void
  /** MCP 结果不会回传到 ACP session/update 时，由快照响应直接补到对应工具消息。 */
  attachMarkProposalsFromSnapshot: (content: string) => void
  resolveMarkProposal: (proposalId: string, status: Exclude<MarkProposalStatus, 'pending'>) => void
  selectChapterMarkPlan: (entryId: string) => void
  createThread: (workspaceRoot?: string | null, runtimeId?: string) => string
  setThreadCodeMode: (threadId: string, enabled: boolean) => void
  switchThread: (threadId: string) => void
  /** 切换活动工作区：对齐活跃线程至该工作区历史对话，无历史则自动创建专属空白线程 */
  switchWorkspace: (workspaceRoot?: string) => string
  deleteThread: (threadId: string) => void
  renameThread: (threadId: string, title: string) => void
  setChatScroll: (threadId: string, scroll: ChatScrollState) => void
}

/**
 * 旧版持久化迁移：
 * 1. `agentSessionId`（单值）→ `agentSessionIds`（按运行时分桶）；
 * 2. 将 `'agy'` / `'claude'` / `'claude-native'` 迁移为当前规范化运行时与 sessionId 桶。
 */
export function migrateLegacyThreadSessions(
  thread: AcpChatThread & { agentSessionId?: unknown },
): AcpChatThread {
  const legacy = thread.agentSessionId
  const rawRuntimeId = thread.runtimeId || DEFAULT_ACP_RUNTIME_ID
  const trimmedRuntime = rawRuntimeId.trim()
  const runtimeId =
    trimmedRuntime === 'agy'
      ? 'antigravity-cli'
      : trimmedRuntime === 'claude' || trimmedRuntime === 'claude-native'
        ? 'claude-sdk'
        : trimmedRuntime || DEFAULT_ACP_RUNTIME_ID
  const nextAgentSessionIds = {
    ...(thread.agentSessionIds ??
      (typeof legacy === 'string' && legacy.trim()
        ? { [DEFAULT_ACP_RUNTIME_ID]: legacy }
        : {})),
  }
  if (!nextAgentSessionIds['claude-sdk']) {
    const legacyClaudeSession =
      nextAgentSessionIds['claude-native']?.trim() || nextAgentSessionIds['claude']?.trim()
    if (legacyClaudeSession) {
      nextAgentSessionIds['claude-sdk'] = legacyClaudeSession
    }
  }
  const migrated: AcpChatThread = {
    ...thread,
    runtimeId,
    agentSessionIds: nextAgentSessionIds,
  }
  delete (migrated as unknown as Record<string, unknown>).agentSessionId
  return migrated
}

/** 当前线程在指定运行时下的可恢复 ACP sessionId（未连过该运行时为 null） */
export function threadAgentSessionForRuntime(
  thread: AcpChatThread,
  runtimeId: string,
): string | null {
  return thread.agentSessionIds?.[runtimeId]?.trim() || null
}

/** 当前激活线程在当前运行时下的可恢复 ACP sessionId */
export function selectActiveThreadAgentSessionId(
  state: Pick<AcpUiStore, 'threads' | 'activeThreadId' | 'selectedRuntimeId'>,
): string | undefined {
  const thread = state.threads.find((t) => t.id === state.activeThreadId)
  if (!thread) return undefined
  return threadAgentSessionForRuntime(thread, state.selectedRuntimeId) || undefined
}

/**
 * 当前激活线程是否有本地实质消息（空线程例外用）：
 * 仅系统消息或空白 → false，主进程 load 回放仅监视不限流，由回放重建时间线。
 */
export function selectActiveThreadHasSubstantiveMessages(
  state: Pick<AcpUiStore, 'threads' | 'activeThreadId'>,
): boolean {
  const thread = state.threads.find((t) => t.id === state.activeThreadId)
  if (!thread) return false
  return thread.messages.some((m) => m.role !== 'system')
}

function canonicalRuntimeKey(runtimeId: string | undefined): string {
  const trimmed = (runtimeId || DEFAULT_ACP_RUNTIME_ID).trim()
  if (trimmed === 'agy') return 'antigravity-cli'
  if (trimmed === 'claude' || trimmed === 'claude-native') return 'claude-sdk'
  return trimmed || DEFAULT_ACP_RUNTIME_ID
}

/** 仅获取指定 Agent 运行时名下的会话线程列表（按更新时间降序） */
export function selectThreadsForRuntime(
  threads: AcpChatThread[],
  runtimeId: string,
): AcpChatThread[] {
  const target = canonicalRuntimeKey(runtimeId)
  return threads
    .filter((t) => canonicalRuntimeKey(t.runtimeId) === target)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/**
 * 仅获取指定工作区与指定 Agent 运行时名下的会话线程列表（按更新时间降序）。
 * 保证当前工作区对话隔离，避免跨项目对话污染。
 */
export function selectThreadsForWorkspaceAndRuntime(
  threads: AcpChatThread[],
  workspaceRoot: string | undefined,
  runtimeId: string,
): AcpChatThread[] {
  const target = canonicalRuntimeKey(runtimeId)
  return threads
    .filter(
      (t) =>
        canonicalRuntimeKey(t.runtimeId) === target &&
        isSameWorkspace(t.workspaceRoot, workspaceRoot),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
}


export type {
  AcpChatMessage,
  AcpChatRole,
  AcpConfigOption,
  AcpConnectionStatus,
  AcpPromptCapabilities,
  AppErrorCode,
}
