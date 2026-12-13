import type { AppError, DocumentKind, Result } from '@montree/contracts'
import type { AcpConfigOption, AcpContentBlock, GenUiCatalogComponentMeta } from '@yitom/contracts'

/**
 * 主进程发给渲染端的合成 ACP 更新：一次 prompt 已终止。
 *
 * `session/prompt` 的响应仍然是首选收尾信号；这个事件用于兜底——即使 IPC
 * 响应在路由/会话代际检查中被丢弃，渲染端也能收到明确的回合结束标记并
 * 关闭「工作中」与停止按钮。
 */
export const MONTREE_PROMPT_COMPLETE_KIND = 'montree_prompt_complete'

export type MontreeMcpCodeMode = 'off' | 'read-only' | 'full'

export const DEFAULT_MONTREE_MCP_CODE_MODE: MontreeMcpCodeMode = 'read-only'

export function normalizeMontreeMcpCodeMode(raw: unknown): MontreeMcpCodeMode {
  if (raw === 'off' || raw === 'read-only' || raw === 'full') return raw
  return DEFAULT_MONTREE_MCP_CODE_MODE
}

/** 默认开启通用生成式 UI。 */
export const DEFAULT_MONTREE_GENERATIVE_UI_ENABLED = true

export function normalizeMontreeGenerativeUiEnabled(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw
  return DEFAULT_MONTREE_GENERATIVE_UI_ENABLED
}

/**
 * 当前窗口活动文档对应的 MCP 顶层写入工具裁剪档位：
 * - `all`：全量暴露（未指定或兼容旧调用方）
 * - `reader`：PDF / EPUB / MOBI / 网页阅读模式（隐藏编辑/保存/撤销类写入工具）
 * - `text`：Markdown / Typst / HTML / 纯文本（或尚未打开文档时的默认写作档位）
 * - `table`：XLSX / CSV / TSV 表格
 * - `pptx`：PPTX 演示文稿
 * - `docx`：DOCX Word 文档
 */
export type MontreeMcpDocumentProfile = 'all' | 'reader' | 'text' | 'table' | 'pptx' | 'docx'

export const DEFAULT_MONTREE_MCP_DOCUMENT_PROFILE: MontreeMcpDocumentProfile = 'all'

export function normalizeMontreeMcpDocumentProfile(raw: unknown): MontreeMcpDocumentProfile {
  if (raw === 'all' || raw === 'reader' || raw === 'text' || raw === 'table' || raw === 'pptx' || raw === 'docx') return raw
  return DEFAULT_MONTREE_MCP_DOCUMENT_PROFILE
}

export function resolveMontreeMcpDocumentProfile(kind: DocumentKind | null | undefined): MontreeMcpDocumentProfile {
  if (!kind) return 'text'
  if (kind === 'pptx') return 'pptx'
  if (kind === 'docx') return 'docx'
  if (kind === 'xlsx' || kind === 'csv' || kind === 'tsv') return 'table'
  if (kind === 'pdf' || kind === 'epub' || kind === 'mobi' || kind === 'web') {
    return 'reader'
  }
  return 'text'
}

export const ACP_V1_IPC = {
  discoverRuntimes: 'acp:v1:discover-runtimes',
  getCapabilities: 'acp:v1:capabilities',
  getRuntimeStates: 'acp:v1:runtime-states',
  replaySessionEvents: 'acp:v1:replay-events',
  disconnectRuntime: 'acp:v1:disconnect-runtime',
  setActiveRuntime: 'acp:v1:set-active-runtime',
  logout: 'acp:v1:logout',
  setMode: 'acp:v1:set-mode',
  listSessions: 'acp:v1:list-sessions',
  deleteSession: 'acp:v1:delete-session',
  setSessionTitle: 'acp:v1:set-session-title',
  archiveSession: 'acp:v1:archive-session',
  unarchiveSession: 'acp:v1:unarchive-session',
  steerSession: 'acp:v1:steer-session',
  compactSession: 'acp:v1:compact-session',
  forkSession: 'acp:v1:fork-session',
  rewindSession: 'acp:v1:rewind-session',
  getQuota: 'acp:v1:get-quota',
  setAntigravityMcpWriteTrust: 'acp:v1:set-antigravity-mcp-write-trust',
  setAutoApproveAllTools: 'acp:v1:set-auto-approve-all-tools',
  setMcpCodeMode: 'acp:v1:set-mcp-code-mode',
  setMcpDocumentProfile: 'acp:v1:set-mcp-document-profile',
  setGenerativeUiEnabled: 'acp:v1:set-generative-ui-enabled',
  recoverPresentOutputs: 'acp:v1:recover-present-outputs',
  readTerminalOutput: 'acp:v1:read-terminal-output',
  killTerminal: 'acp:v1:kill-terminal',
  snapshotCancel: 'acp:v1:snapshot-cancel',
  snapshotProgress: 'acp:v1:snapshot-progress',
} as const

export type AcpSteeringMode = 'inject' | 'queue'
export type AcpForkMode = 'checkpoint' | 'tip' | false

export interface AcpQuotaLimitWindowView {
  label: string
  group?: string
  percentLeft: number
  usedPercent?: number
  used?: number | string
  total?: number | string
  windowDurationMins?: number
  resetsAt?: string | number
}

export interface AcpQuotaCreditsView {
  balance?: number | string
  currency?: string
  unlimited?: boolean
}

export interface AcpAccountInfoView {
  name?: string
  email?: string
  plan?: string
  type?: string
}

export type AcpQuotaStatusView =
  | 'ok'
  | 'warning'
  | 'exhausted'
  | 'banned'
  | 'unauthorized'
  | 'unavailable'
  | 'unknown'

export interface AcpAgentQuotaView {
  runtimeId: string
  provider?: string
  account?: AcpAccountInfoView
  primaryWindow?: AcpQuotaLimitWindowView
  secondaryWindow?: AcpQuotaLimitWindowView
  credits?: AcpQuotaCreditsView
  extraWindows?: AcpQuotaLimitWindowView[]
  status?: AcpQuotaStatusView
  message?: string
  rawText?: string
  updatedAt: number
}

export interface AcpForkSessionResult {
  sessionId: string
  configOptions: AcpConfigOption[]
}

export interface AcpSnapshotCancelEvent {
  requestId: number
}

export interface AcpSnapshotProgressPayload {
  requestId: number
  progress: number
  total?: number
  message?: string
}

export interface AcpV1Capabilities {
  logout: boolean
  listSessions: boolean
  deleteSession: boolean
  setSessionTitle?: boolean
  archiveSession?: boolean
  closeSession: boolean
  setMode: boolean
  steering: AcpSteeringMode
  compaction: boolean
  compactionInstructions: boolean
  fork: AcpForkMode
  rewind: boolean
  quota: boolean
}

export interface AcpSessionListItem {
  sessionId: string
  cwd: string
  title?: string | null
  updatedAt?: string | null
  archived?: boolean
}

export interface AcpSessionPage {
  sessions: AcpSessionListItem[]
  nextCursor?: string | null
}

export interface AcpSessionModeItem {
  id: string
  name: string
  description?: string
}

export interface AcpSessionModesState {
  currentModeId?: string
  availableModes?: AcpSessionModeItem[]
}

export interface AcpAvailableCommandItem {
  name: string
  description: string
  input?: { hint: string } | null
}

export type AcpRuntimeLaunchKind =
  | 'native-cli'
  | 'sdk'
  | 'acp-cli'
  | 'bunx-bridge'
  | 'npx-bridge'

export type AcpRuntimeAvailability =
  | 'ready'
  | 'needs_auth'
  | 'bridge_fallback'
  | 'not_installed'
  | 'blocked'

export interface AcpRuntimeDiscoveryEntry {
  id: string
  name: string
  description: string
  authHint?: string
  supportTier?: 'tier1-verified' | 'tier2-contract' | 'experimental'
  verifiedVersions?: readonly string[]
  launchKind: AcpRuntimeLaunchKind
  availability: AcpRuntimeAvailability
  installed: boolean
  commandPath?: string
  sdkInstalled?: boolean
  looksLoggedIn: boolean
  hasAuthFile: boolean
  hasApiKeyEnv: boolean
  blocker?: string
}

export interface AcpRuntimeDiscoverySnapshot {
  checkedAt: number
  runtimes: AcpRuntimeDiscoveryEntry[]
}

export interface AcpRecoverPresentOutputItem {
  toolCallId: string
  contentText?: string
  title?: string
}

export interface AcpRecoveredPresentOutput {
  toolCallId: string
  text: string
}

export interface AcpTerminalOutputSnapshot {
  output: string
  truncated: boolean
  exitStatus?: {
    exitCode?: number | null
    signal?: string | null
  }
}

export type AcpDurableRunState = 'idle' | 'running' | 'awaiting_permission' | 'error'

export interface AcpDurableSessionEvent {
  seq: number
  ts: number
  runtimeId: string
  sessionId: string
  update: Record<string, unknown>
}

export interface AcpReplaySessionEventsPayload {
  runtimeId: string
  sessionId: string
  sinceSeq?: number
}

export interface AcpReplaySessionEventsResult {
  runtimeId: string
  sessionId: string
  events: AcpDurableSessionEvent[]
  lastSeq: number
  truncated: boolean
  runState: AcpDurableRunState
}

export interface AcpPendingPermissionSnapshot {
  requestId: number
  runtimeId: string
  sessionId?: string
  summary: string
  toolCall?: Record<string, unknown>
  options: unknown
}

export interface AcpLiveRuntimeSnapshot {
  runtimeId: string
  status: import('@yitom/contracts').AcpConnectionStatus
  sessionId: string | null
  workspaceRoot: string | null
  agentName?: string
  agentVersion?: string
  configOptions: AcpConfigOption[]
  sessionModes: AcpSessionModesState | null
  availableCommands: AcpAvailableCommandItem[]
  promptCapabilities: import('@yitom/contracts').AcpPromptCapabilities
  codeModeSupported: boolean
  v1Capabilities: AcpV1Capabilities
  promptMode: import('@yitom/contracts').AcpPromptMode
  promptModeReason?: string
  modelCatalog?: string[]
  activePromptSessionIds: string[]
  pendingPermissions: AcpPendingPermissionSnapshot[]
  lastSeqBySession: Record<string, number>
  lastActiveAt: number
  errorMessage?: string
}

export interface AcpDisconnectRuntimePayload {
  runtimeId?: string
  all?: boolean
}

export interface AcpV1API {
  discoverRuntimes: () => Promise<Result<AcpRuntimeDiscoverySnapshot, AppError>>
  getCapabilities: (payload?: { runtimeId?: string }) => Promise<Result<AcpV1Capabilities, AppError>>
  getRuntimeStates: () => Promise<Result<AcpLiveRuntimeSnapshot[], AppError>>
  replaySessionEvents: (payload: AcpReplaySessionEventsPayload) => Promise<Result<AcpReplaySessionEventsResult, AppError>>
  disconnectRuntime: (payload?: AcpDisconnectRuntimePayload) => Promise<Result<void, AppError>>
  setActiveRuntime: (runtimeId: string) => Promise<Result<void, AppError>>
  logout: (payload?: { runtimeId?: string }) => Promise<Result<void, AppError>>
  setSessionMode: (payload: { runtimeId?: string; sessionId: string; modeId: string }) => Promise<Result<void, AppError>>
  listSessions: (payload?: { runtimeId?: string; cwd?: string; cursor?: string; archived?: boolean }) => Promise<Result<AcpSessionPage, AppError>>
  deleteSession: (payload: { runtimeId?: string; sessionId: string }) => Promise<Result<void, AppError>>
  setSessionTitle: (payload: { runtimeId?: string; sessionId: string; title: string }) => Promise<Result<{ title: string }, AppError>>
  archiveSession: (payload: { runtimeId?: string; sessionId: string }) => Promise<Result<void, AppError>>
  unarchiveSession: (payload: { runtimeId?: string; sessionId: string }) => Promise<Result<void, AppError>>
  steerSession: (payload: { runtimeId?: string; sessionId: string; prompt: AcpContentBlock[] }) => Promise<Result<void, AppError>>
  compactSession: (payload: { runtimeId?: string; sessionId: string; instructions?: string }) => Promise<Result<void, AppError>>
  forkSession: (payload: {
    runtimeId?: string
    sessionId: string
    cwd?: string
    upToMessageId?: string
    lastTurnId?: string
    beforeTurnId?: string
  }) => Promise<Result<AcpForkSessionResult, AppError>>
  rewindSession: (payload: {
    runtimeId?: string
    sessionId: string
    numTurns?: number
    userMessageId?: string
    checkpointId?: string
    beforeTurnId?: string
    dryRun?: boolean
  }) => Promise<Result<void, AppError>>
  getQuota: (payload?: { sessionId?: string; runtimeId?: string; force?: boolean }) => Promise<Result<AcpAgentQuotaView | null, AppError>>
  setAntigravityMcpWriteTrust: (enabled: boolean) => Promise<Result<void, AppError>>
  setAutoApproveAllTools: (enabled: boolean) => Promise<Result<void, AppError>>
  setMcpCodeMode: (mode: MontreeMcpCodeMode) => Promise<Result<{ notified: number }, AppError>>
  setMcpDocumentProfile: (profile: MontreeMcpDocumentProfile) => Promise<Result<{ notified: number }, AppError>>
  setGenerativeUiEnabled: (enabled: boolean) => Promise<Result<{ notified: number }, AppError>>
  recoverPresentOutputs: (items: AcpRecoverPresentOutputItem[]) => Promise<Result<AcpRecoveredPresentOutput[], AppError>>
  readTerminalOutput: (payload: { terminalId: string; runtimeId?: string }) => Promise<Result<AcpTerminalOutputSnapshot, AppError>>
  killTerminal: (payload: { terminalId: string; runtimeId?: string }) => Promise<Result<void, AppError>>
  onSnapshotCancel: (callback: (event: AcpSnapshotCancelEvent) => void) => () => void
  reportSnapshotProgress: (payload: AcpSnapshotProgressPayload) => void
}

/** Montree 宿主专属声明式 GenUI 扩展组件目录（主进程工具描述与渲染端 catalog 单一真相源）。 */
export const MONTREE_GEN_UI_EXTRA_COMPONENTS: readonly GenUiCatalogComponentMeta[] = [
  {
    type: 'Evidence',
    category: 'custom',
    signature: 'Evidence({ excerpt, chapterLabel?, chapterKey?, flatIndex?, note? })',
    summary: '原文证据摘录卡，点击可校验并高亮定位当前文档原文',
  },
  {
    type: 'DocPatchPreview',
    category: 'custom',
    signature: 'DocPatchPreview({ title?, before?, after, note? })',
    summary: '文档片段/改写预览卡，支持一键插入当前打开的 Markdown/文本编辑器（兼容审阅模式）',
  },
]
