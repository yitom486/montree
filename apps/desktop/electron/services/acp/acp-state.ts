import type {
  ClientApp,
  ClientConnection,
} from '@agentclientprotocol/sdk'
import { type MontreeSnapshotArgs, type MontreeSnapshotResource } from '@montree/contracts'
import {
  MONTREE_SETTLE_COMPLETE_KIND,
  type AcpAuthMethod,
  type AcpConfigOption,
  type AcpConnectionStatus,
  type AcpPermissionOutcome,
  type AcpPromptCapabilities,
  type AcpPromptMode,
  type AcpSessionUpdateEvent,
  type AcpStatusChangedEvent,
} from '@yitom/contracts'
import type { SdkStreamHandle } from './sdk-client'
import type { SpawnedAcpProcess } from './process-manager'
import type { MontreeMcpServerHandle } from './mcp/montree-mcp-server'
import type { MontreeSnapshotProgress } from './mcp/snapshot-call-context'
import { QuotaCache, type AcpModelChoice } from '@yitom/acp-client'
import { AcpTerminalManager } from '@yitom/acp-client/internal'
import type {
  AgentTransportConnection,
  ManagedAgentProcess,
  RuntimeDialectCapability,
  SdkRequestActivityController,
} from '@yitom/acp-client/plugin'
import { bindAcpContext, currentAcpContext, type AcpContext } from './acp-context'
import { PresentResultCache } from './present-result-cache'
import { AcpSessionJournal, FileSessionJournalStorage } from './session-journal'
import {
  DEFAULT_MONTREE_GENERATIVE_UI_ENABLED,
  DEFAULT_MONTREE_MCP_CODE_MODE,
  DEFAULT_MONTREE_MCP_DOCUMENT_PROFILE,
  type AcpAvailableCommandItem,
  type AcpForkMode,
  type AcpLiveRuntimeSnapshot,
  type AcpPendingPermissionSnapshot,
  type AcpSessionModesState,
  type AcpSteeringMode,
  type AcpV1Capabilities,
  type MontreeMcpCodeMode,
  type MontreeMcpDocumentProfile,
} from '../../../contracts/acp'

/** 协议版本（与 Agent initialize 握手协商一致，单点定义供 connection 读写） */
export const PROTOCOL_VERSION = 1

/**
 * load 恢复后历史重放定居窗口时长（单处可调）：
 * cursor 在 `session/load` 响应返回后异步重放历史 `session/update`，
 * 落在请求期压制（try/finally）之外，靠该滑动窗口丢弃。
 */
export const SUPPRESS_SETTLE_WINDOW_MS = 2500

export type AcpSessionUpdateListener = (
  event: AcpSessionUpdateEvent & { runtimeId?: string; seq?: number },
) => void
export type AcpStatusListener = (event: AcpStatusChangedEvent) => void
export type AcpPermissionBridge = (payload: {
  requestId: number
  sessionId?: string
  params: Record<string, unknown>
  signal?: AbortSignal
}) => Promise<AcpPermissionOutcome>
export type AcpSnapshotBridge = (payload: {
  requestId: number
  resource: MontreeSnapshotResource
  args?: MontreeSnapshotArgs
  signal?: AbortSignal
  onProgress?: (update: MontreeSnapshotProgress) => void
}) => Promise<string>

/**
 * 每个窗口独立状态；异步上下文保留窗口身份，沿用已有模块的 acpState 接口。
 */
export interface AcpState {
  sdkApp: ClientApp | null
  sdkConn: ClientConnection | null
  sdkStream: SdkStreamHandle | null
  /** 自定义原生传输连接（如 codex-native / claude-native / claude-sdk / pi-native），经 endpoint 对齐 ACP RPC 门面。 */
  transportConn: AgentTransportConnection | null
  /** 由 transport.launch() 托管的进程/SDK 生命周期句柄（无 ChildProcessWithoutNullStreams 时使用）。 */
  managedTransportProcess: ManagedAgentProcess | null
  terminalManager: AcpTerminalManager
  /** 已释放终端的末尾输出快照缓存（有界 LRU，最多 24 条 / 单条 64KB），避免 Agent 调用 terminal/release 后折叠工具卡点开变空白。 */
  releasedTerminalOutputs: Map<
    string,
    { output: string; truncated: boolean; exitStatus?: { exitCode?: number | null; signal?: string | null } }
  >
  terminalSessionControllers: Map<string, AbortController>
  processHandle: SpawnedAcpProcess | null
  sessionId: string | null
  runtimeId: string | null
  workspaceRoot: string | null
  closeSessionSupported: boolean
  loadSessionSupported: boolean
  resumeSessionSupported: boolean
  logoutSupported: boolean
  listSessionsSupported: boolean
  deleteSessionSupported: boolean
  setSessionTitleSupported: boolean
  archiveSessionSupported: boolean
  steeringMode: AcpSteeringMode
  compactionSupported: boolean
  /** 服务端是否显式支持 `session/compact` RPC（标准 ACP 握手声明或自定义原生传输）；为 false 时优先走斜杠命令 `/compact` / `/compress`。 */
  rpcCompactionSupported: boolean
  compactionInstructionsSupported: boolean
  forkMode: AcpForkMode
  rewindSupported: boolean
  quotaSupported: boolean
  quotaCache: QuotaCache
  presentResultCache: PresentResultCache
  cachedPromptCapabilities: AcpPromptCapabilities
  /** 本次连接声明的会话级 code mode（PTC）能力；disconnect 清除。 */
  codeModeSupported: boolean
  /** 本次连接请求的 code mode；只影响 new/load/resume 建会话。 */
  pendingCodeMode: boolean
  /** 本次连接 initialize 返回的原始 agentCapabilities（供 mergeSessionMeta 校验）。 */
  cachedAgentCapabilities: Record<string, unknown> | null
  /** Montree MCP 暴露给 Agent 的工具编排模式（off / read-only / full）。 */
  mcpCodeMode: MontreeMcpCodeMode
  /** 当前窗口活动文档对应的 MCP 顶层写入工具裁剪档位（all / reader / text / table / pptx）。 */
  mcpDocumentProfile: MontreeMcpDocumentProfile
  /** 是否开启通用生成式 UI（默认开启；关闭时禁用 montree_render_ui / montree_patch_ui / 内联 gen-ui 与 react/html artifact，保留阅读预设与图解）。 */
  generativeUiEnabled: boolean
  /** Antigravity 下是否同时免确认 Montree 写入类 MCP 工具（只读工具默认免确认；运行中热切换生效）。 */
  antigravityTrustMontreeWrites: boolean
  /** 客户端全自动审批模式：对任意运行时的全部工具与终端审批请求自动放行（默认关闭；运行中热切换生效）。 */
  autoApproveAllTools: boolean
  /** 本次连接周期内希望恢复的旧 session（来自 UI thread.agentSessionId） */
  pendingResumeSessionId: string | null
  pendingRecoverToolCallIds: string[]
  /**
   * 本次连接周期内激活线程是否有本地实质消息（来自 connect.hasLocalHistory）：
   * false = 空线程（仅系统消息/空白），load 回放仅监视不限流，由回放重建时间线；
   * true/null = 非空或未知，照常压制回放。openSessionAfterAuth 消费后即清空。
   */
  pendingHasLocalHistory: boolean | null
  /** session/load 回放历史时压制转发，避免与本地气泡重复 */
  suppressSessionUpdates: boolean
  /**
   * 定居窗口到期时间戳（ms epoch，0 = 未 arm）：
   * load 恢复成功后由连接编排 arm，窗口内命中的 update 顺延窗口；
   * 非空线程丢弃回放，空线程（monitorOnly）放行回放但同样顺延；
   * 过期或静默超时则广播定居完成收尾；prompt 发起 / disconnect / 新 connect 开始时 disarm。
   */
  suppressSettleUntil: number
  /**
   * 定居窗口监视模式（仅 arm 期间有效）：
   * true = 空线程例外，放行回放并滑动窗口，静默超时后同样广播收尾冻结；
   * false = 照常丢弃窗口内 update。
   */
  suppressSettleMonitorOnly: boolean
  /** 定居窗口静默超时计时器（滑动顺延，fire 即 disarm + 广播收尾；disarm 时清除） */
  settleTimer: ReturnType<typeof setTimeout> | null
  /** 防止连点「连接」时旧 disconnect 拆掉新连接 */
  connectGeneration: number
  cachedAgentName: string | undefined
  cachedAgentVersion: string | undefined
  cachedProtocolVersion: number
  /** 最近一次 initialize/needs_auth 返回的认证方式列表（供 authenticateAcp 遵循 ACP v1 规范区分 terminal 与 agent 认证） */
  cachedAuthMethods: AcpAuthMethod[]
  status: AcpConnectionStatus
  permissionBridge: AcpPermissionBridge | null
  snapshotBridge: AcpSnapshotBridge | null
  snapshotRequestSeq: number
  /** 权限请求自增序号（供 UI 回显，无待决 Map，直返 bridge 结果） */
  permissionSeq: number
  montreeMcp: MontreeMcpServerHandle | null
  /** true 表示 `montreeMcp` 由窗口级共享（多运行时共用），单运行时断开时不关闭。 */
  sharedWindowMcp: boolean
  /** 目录副会话专用端点句柄（懒启动，随 disconnect 关闭） */
  tocMcp: MontreeMcpServerHandle | null
  /** 已绑过退出监听的温进程（复用时刷新代际，避免监听器堆积） */
  exitWatch: { handle: SpawnedAcpProcess; listener: () => void } | null
  sessionUpdateListeners: Set<AcpSessionUpdateListener>
  statusListeners: Set<AcpStatusListener>
  activePromptSessionId: string | null
  /** 支持同运行时多会话并发回合时的在途会话集合。 */
  activePromptSessions: Set<string>
  promptActivityTrackers: Map<string, SdkRequestActivityController>
  ownedSessionIds: Map<string, Set<string>>
  /** 主进程权威会话配置项 / 模式 / 命令快照（支持无断线切换与刷新重水合）。 */
  configOptions: AcpConfigOption[]
  sessionModes: AcpSessionModesState | null
  availableCommands: AcpAvailableCommandItem[]
  pendingPermissions: Map<number, AcpPendingPermissionSnapshot>
  lastPromptMode: AcpPromptMode
  lastPromptModeReason?: string
  lastModelCatalog?: string[]
  lastErrorMessage?: string
  lastActiveAt: number
  /** 当前连接的运行时方言钩子（connect 时写入，disconnect 清除）。 */
  dialect: RuntimeDialectCapability | null
  /** 会话级 flat `<family>:<level>` 模型变体映射表，用于 UI 聚合展示与写回还原。 */
  rawModelVariantsBySession: Map<string, {
    modelConfigId: string
    rawModels: AcpModelChoice[]
    currentRawModel?: string
  }>
  /** 最近一次从 Agent `usage_update` 观测到的上下文窗口上限，供补全 `PromptResponse.usage`。 */
  lastContextWindowSizeBySession: Map<string, number>
  /** 最近一次从 Agent 流式 `usage_update` / `context_usage` 观测到的真实单次上下文水位与缓存命中（不含整轮累计计费覆盖）。 */
  lastStreamContextUsageBySession: Map<
    string,
    {
      used: number
      size: number
      cachedReadTokens?: number
      cachedWriteTokens?: number
      updatedAt: number
    }
  >
  /** 最近一次收到或合成 `compaction_update` 的时间戳（ms），用于防静默压缩启发式重复播报。 */
  lastCompactionNoticeAtBySession: Map<string, number>
  /**
   * 本次连接周期的原生规则绑定裁决（握手后写入，disconnect 清除）：
   * eligible = 运行时资格；versionSupported = 桥版本门；
   * profileTag/Hash = 温进程匹配与审计摘要；deferredBusy = 摘要变更但旧进程
   * 正忙，沿用旧进程并降级兼容（不强杀、不建新、不清历史）。
   */
  connectionBinding: {
    eligible: boolean
    versionSupported: boolean
    profileTag: string | null
    profileHash: string | null
    bridgeVersion?: string
    deferredBusy: boolean
    sessionMeta?: Record<string, unknown>
  } | null
}

/** 可选的进程级 `PresentResultCache` 磁盘落盘目录解析器，由主进程启动注册写入。 */
let defaultPresentCacheDirResolver: (() => string | null) | undefined

export function setDefaultPresentCacheDirResolver(
  resolver: (() => string | null) | undefined,
): void {
  defaultPresentCacheDirResolver = resolver
}

/** 可选的进程级 `AcpSessionJournal` 磁盘落盘目录解析器，由主进程启动注册写入。 */
let defaultSessionJournalDirResolver: (() => string | null) | undefined

export function setDefaultSessionJournalDirResolver(
  resolver: (() => string | null) | undefined,
): void {
  defaultSessionJournalDirResolver = resolver
}

let defaultSessionJournal: AcpSessionJournal | null = null

export function getAcpSessionJournal(): AcpSessionJournal {
  if (!defaultSessionJournal) {
    defaultSessionJournal = new AcpSessionJournal({
      storage: new FileSessionJournalStorage(() => defaultSessionJournalDirResolver?.() ?? null),
    })
  }
  return defaultSessionJournal
}

/** 窗口级单调序号（跨同窗口多运行时不冲突，跨窗口独立从 1 起步以保隔离语义）。 */
const windowPermissionSeq = new Map<string, number>()
const windowSnapshotSeq = new Map<string, number>()

function windowSeqScopeKey(context: AcpContext): string {
  return context.windowId !== undefined ? `window-${context.windowId}` : context.id
}

export function nextWindowPermissionRequestId(context = currentAcpContext()): number {
  const key = windowSeqScopeKey(context)
  const next = (windowPermissionSeq.get(key) ?? 0) + 1
  windowPermissionSeq.set(key, next)
  getAcpState(context).permissionSeq = next
  return next
}

export function nextWindowSnapshotRequestId(context = currentAcpContext()): number {
  const key = windowSeqScopeKey(context)
  const next = (windowSnapshotSeq.get(key) ?? 0) + 1
  windowSnapshotSeq.set(key, next)
  getAcpState(context).snapshotRequestSeq = next
  return next
}

export function resetWindowSeqCounters(windowId: number): void {
  const key = `window-${windowId}`
  windowPermissionSeq.delete(key)
  windowSnapshotSeq.delete(key)
}

function createAcpState(context: AcpContext): AcpState {
  return {
    sdkApp: null,
    sdkConn: null,
    sdkStream: null,
    transportConn: null,
    managedTransportProcess: null,
    terminalManager: new AcpTerminalManager({
      env: {
        policy: 'minimal',
        allowedEnvKeys: [
          'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
          'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
        ],
      },
      onActivity: (sessionId) => touchAcpSessionActivity(sessionId, context),
    }),
    releasedTerminalOutputs: new Map(),
    terminalSessionControllers: new Map(),
    processHandle: null,
    sessionId: null,
    runtimeId: null,
    workspaceRoot: null,
    closeSessionSupported: false,
    loadSessionSupported: false,
    resumeSessionSupported: false,
    logoutSupported: false,
    listSessionsSupported: false,
    deleteSessionSupported: false,
    setSessionTitleSupported: false,
    archiveSessionSupported: false,
    steeringMode: 'queue',
    compactionSupported: false,
    rpcCompactionSupported: false,
    compactionInstructionsSupported: false,
    forkMode: false,
    rewindSupported: false,
    quotaSupported: false,
    quotaCache: new QuotaCache(),
    presentResultCache: new PresentResultCache({
      persistDir: () => defaultPresentCacheDirResolver?.() ?? null,
    }),
    cachedPromptCapabilities: {},
    codeModeSupported: false,
    pendingCodeMode: false,
    cachedAgentCapabilities: null,
    mcpCodeMode: DEFAULT_MONTREE_MCP_CODE_MODE,
    mcpDocumentProfile: DEFAULT_MONTREE_MCP_DOCUMENT_PROFILE,
    generativeUiEnabled: DEFAULT_MONTREE_GENERATIVE_UI_ENABLED,
    antigravityTrustMontreeWrites: false,
    autoApproveAllTools: false,
    pendingResumeSessionId: null,
    pendingRecoverToolCallIds: [],
    pendingHasLocalHistory: null,
    suppressSessionUpdates: false,
    suppressSettleUntil: 0,
    suppressSettleMonitorOnly: false,
    settleTimer: null,
    connectGeneration: 0,
    cachedAgentName: undefined,
    cachedAgentVersion: undefined,
    cachedProtocolVersion: PROTOCOL_VERSION,
    cachedAuthMethods: [],
    status: 'disconnected',
    permissionBridge: null,
    snapshotBridge: null,
    snapshotRequestSeq: 0,
    permissionSeq: 0,
    montreeMcp: null,
    sharedWindowMcp: false,
    tocMcp: null,
    exitWatch: null,
    sessionUpdateListeners: new Set<AcpSessionUpdateListener>(),
    statusListeners: new Set<AcpStatusListener>(),
    activePromptSessionId: null,
    activePromptSessions: new Set<string>(),
    promptActivityTrackers: new Map(),
    ownedSessionIds: new Map<string, Set<string>>(),
    configOptions: [],
    sessionModes: null,
    availableCommands: [],
    pendingPermissions: new Map(),
    lastPromptMode: 'compatibility',
    lastPromptModeReason: undefined,
    lastModelCatalog: undefined,
    lastErrorMessage: undefined,
    lastActiveAt: Date.now(),
    dialect: null,
    rawModelVariantsBySession: new Map(),
    lastContextWindowSizeBySession: new Map(),
    lastStreamContextUsageBySession: new Map(),
    lastCompactionNoticeAtBySession: new Map(),
    connectionBinding: null,
  }
}

const states = new WeakMap<AcpContext, AcpState>()

export function getAcpState(context = currentAcpContext()): AcpState {
  let state = states.get(context)
  if (!state) {
    state = createAcpState(context)
    states.set(context, state)
  }
  return state
}

export const acpState = new Proxy({} as AcpState, {
  get: (_target, property) => Reflect.get(getAcpState(), property),
  set: (_target, property, value) => Reflect.set(getAcpState(), property, value),
})

/** ACP IDs are opaque and may repeat across independent runtimes/connections. */
export function ownsAcpSession(sessionId: string, runtimeId = acpState.runtimeId, context = currentAcpContext()): boolean {
  return getAcpState(context).ownedSessionIds.get(runtimeId?.trim() ?? '')?.has(sessionId.trim()) ?? false
}

export function claimAcpSession(sessionId: string, runtimeId = acpState.runtimeId): void {
  const key = runtimeId?.trim() ?? ''
  let ids = acpState.ownedSessionIds.get(key)
  if (!ids) { ids = new Set(); acpState.ownedSessionIds.set(key, ids) }
  ids.add(sessionId.trim())
}

export function getTerminalSessionSignal(sessionId: string): AbortSignal {
  const sessions = acpState.terminalSessionControllers
  let controller = sessions.get(sessionId)
  if (!controller) {
    controller = new AbortController()
    sessions.set(sessionId, controller)
  }
  return controller.signal
}

export function releaseAcpSessionTerminals(sessionId: string): void {
  const sessions = acpState.terminalSessionControllers
  sessions.get(sessionId)?.abort()
  sessions.delete(sessionId)
  acpState.terminalManager.releaseSession(sessionId)
}

const MAX_RELEASED_TERMINAL_CACHE = 24
const MAX_RELEASED_TERMINAL_OUTPUT_CHARS = 65_536

export function rememberReleasedTerminalOutput(
  terminalId: string,
  snapshot: {
    output: string
    truncated: boolean
    exitStatus?: { exitCode?: number | null; signal?: string | null }
  },
): void {
  const cache = acpState.releasedTerminalOutputs
  cache.delete(terminalId)
  const trimmedOutput =
    snapshot.output.length > MAX_RELEASED_TERMINAL_OUTPUT_CHARS
      ? snapshot.output.slice(-MAX_RELEASED_TERMINAL_OUTPUT_CHARS)
      : snapshot.output
  cache.set(terminalId, {
    output: trimmedOutput,
    truncated: snapshot.truncated || snapshot.output.length > MAX_RELEASED_TERMINAL_OUTPUT_CHARS,
    ...(snapshot.exitStatus !== undefined ? { exitStatus: snapshot.exitStatus } : {}),
  })
  while (cache.size > MAX_RELEASED_TERMINAL_CACHE) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

export function releaseAllAcpTerminals(): void {
  const sessions = acpState.terminalSessionControllers
  for (const controller of sessions.values()) controller.abort()
  sessions.clear()
  acpState.terminalManager.releaseAll()
  acpState.releasedTerminalOutputs.clear()
}

export function setActiveAcpSession(sessionId: string): void {
  const previous = acpState.sessionId
  if (previous && previous !== sessionId && !acpState.activePromptSessions.has(previous)) {
    releaseAcpSessionTerminals(previous)
  }
  acpState.sessionId = sessionId
}

export function releaseAcpSession(sessionId: string, runtimeId = acpState.runtimeId): void {
  const cleanId = sessionId.trim()
  acpState.ownedSessionIds.get(runtimeId?.trim() ?? '')?.delete(cleanId)
  acpState.rawModelVariantsBySession.delete(cleanId)
  acpState.lastContextWindowSizeBySession.delete(cleanId)
  acpState.lastStreamContextUsageBySession.delete(cleanId)
  acpState.lastCompactionNoticeAtBySession.delete(cleanId)
  acpState.quotaCache.delete(cleanId)
  acpState.transportConn?.releaseSession?.(cleanId)
}

export function touchAcpSessionActivity(sessionId?: string, context = currentAcpContext()): void {
  const trackers = getAcpState(context).promptActivityTrackers
  if (sessionId) {
    const direct = trackers.get(sessionId)
    if (direct) {
      direct.touch()
      return
    }
  }
  for (const tracker of trackers.values()) {
    tracker.touch()
  }
}

export function pauseAcpSessionActivity(sessionId?: string, context = currentAcpContext()): () => void {
  const trackers = getAcpState(context).promptActivityTrackers
  if (sessionId) {
    const direct = trackers.get(sessionId)
    if (direct) return direct.pause()
  }
  const resumes = [...trackers.values()].map((tracker) => tracker.pause())
  let released = false
  return () => {
    if (released) return
    released = true
    for (const resume of resumes) resume()
  }
}

export function getAcpV1Capabilities(context = currentAcpContext()): AcpV1Capabilities {
  const state = getAcpState(context)
  return {
    logout: state.logoutSupported,
    listSessions: state.listSessionsSupported,
    deleteSession: state.deleteSessionSupported,
    setSessionTitle: state.setSessionTitleSupported,
    archiveSession: state.archiveSessionSupported,
    closeSession: state.closeSessionSupported,
    setMode: state.status === 'connected',
    steering: state.steeringMode,
    compaction: state.compactionSupported,
    compactionInstructions: state.compactionInstructionsSupported,
    fork: state.forkMode,
    rewind: state.rewindSupported,
    quota: state.quotaSupported,
  }
}

export function isAcpContextBusy(context = currentAcpContext()): boolean {
  const state = getAcpState(context)
  return (
    state.activePromptSessionId !== null ||
    state.activePromptSessions.size > 0 ||
    state.pendingPermissions.size > 0 ||
    state.status === 'connecting' ||
    state.status === 'awaiting_auth'
  )
}

export function buildLiveRuntimeSnapshot(
  context: AcpContext,
  lastActiveAtOverride?: number,
): AcpLiveRuntimeSnapshot | null {
  const state = getAcpState(context)
  const runtimeId = state.runtimeId ?? context.runtimeId
  if (!runtimeId) return null
  const activePromptSessionIds = new Set<string>(state.activePromptSessions)
  if (state.activePromptSessionId) activePromptSessionIds.add(state.activePromptSessionId)
  return {
    runtimeId,
    status: state.status,
    sessionId: state.sessionId,
    workspaceRoot: state.workspaceRoot,
    ...(state.cachedAgentName ? { agentName: state.cachedAgentName } : {}),
    ...(state.cachedAgentVersion ? { agentVersion: state.cachedAgentVersion } : {}),
    configOptions: state.configOptions,
    sessionModes: state.sessionModes,
    availableCommands: state.availableCommands,
    promptCapabilities: state.cachedPromptCapabilities,
    codeModeSupported: state.codeModeSupported,
    v1Capabilities: getAcpV1Capabilities(context),
    promptMode: state.lastPromptMode,
    ...(state.lastPromptModeReason ? { promptModeReason: state.lastPromptModeReason } : {}),
    ...(state.lastModelCatalog ? { modelCatalog: state.lastModelCatalog } : {}),
    activePromptSessionIds: [...activePromptSessionIds],
    pendingPermissions: [...state.pendingPermissions.values()],
    lastSeqBySession: getAcpSessionJournal().getLastSeqMapForRuntime(runtimeId),
    lastActiveAt: lastActiveAtOverride ?? state.lastActiveAt,
    ...(state.lastErrorMessage ? { errorMessage: state.lastErrorMessage } : {}),
  }
}

export function setStatus(next: AcpConnectionStatus, errorMessage?: string): void {
  acpState.status = next
  acpState.lastErrorMessage = next === 'connected' ? undefined : errorMessage
  acpState.lastActiveAt = Date.now()
  const event: AcpStatusChangedEvent = {
    status: next,
    runtimeId: acpState.runtimeId ?? currentAcpContext().runtimeId ?? undefined,
    sessionId: acpState.sessionId,
    errorMessage,
  }
  for (const listener of acpState.statusListeners) {
    try {
      listener(event)
    } catch (error) {
      console.error('[acp] status listener error', error)
    }
  }
}

export function onAcpSessionUpdate(listener: AcpSessionUpdateListener): () => void {
  const listeners = acpState.sessionUpdateListeners
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function onAcpStatusChanged(listener: AcpStatusListener): () => void {
  const listeners = acpState.statusListeners
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getAcpStatus(): AcpConnectionStatus {
  return acpState.status
}

export function getAcpSessionId(): string | null {
  return acpState.sessionId
}

export function getAcpCompactCommand(): string | undefined {
  const fromDialect = acpState.dialect?.compactCommand?.trim()
  if (fromDialect) return fromDialect
  const matched = acpState.availableCommands.find((cmd) => {
    const name = cmd.name.trim().toLowerCase()
    return name === 'compact' || name === 'compress'
  })
  if (matched) return `/${matched.name.trim()}`
  return undefined
}

/**
 * 同步原生传输层当前会话的音频输入能力（`@yitom/acp-client@0.4.7` `transportConn.audioInputFor(sessionId)`），
 * 使建会话、切会话与切模型后 `promptCapabilities.audio` 始终与当前模型能力对齐。
 */
export function syncSessionAudioPromptCapability(sessionId?: string): void {
  const audioInputFor = acpState.transportConn?.audioInputFor
  if (typeof audioInputFor !== 'function') return
  const support = audioInputFor(sessionId)
  acpState.cachedPromptCapabilities = {
    ...acpState.cachedPromptCapabilities,
    audio: support === 'supported',
  }
}

function clearSettleTimer(): void {
  if (acpState.settleTimer) {
    clearTimeout(acpState.settleTimer)
    acpState.settleTimer = null
  }
}

function restartSettleTimer(): void {
  clearSettleTimer()
  acpState.settleTimer = setTimeout(bindAcpContext(onSettleTimerFired), SUPPRESS_SETTLE_WINDOW_MS)
  // 主进程常驻：超时器不撑住事件循环；单测用、心跳无影响
  const timer = acpState.settleTimer as unknown as { unref?: () => void }
  if (typeof timer.unref === 'function') timer.unref()
}

/** 静默超时：窗口内再无回放活动即收尾（disarm + 广播，冻结漏网的 streaming 残留） */
function onSettleTimerFired(): void {
  acpState.settleTimer = null
  if (acpState.suppressSettleUntil === 0) return
  acpState.suppressSettleUntil = 0
  acpState.suppressSettleMonitorOnly = false
  if (process.env.NODE_ENV !== 'production') {
    console.info('[acp:settle] window expired, broadcast settle-complete')
  }
  broadcastSettleComplete()
}

/**
 * load 恢复成功后 arm 定居窗口（即使请求期压制已结束）。
 * monitorOnly = 空线程例外：放行回放（仍滑动窗口 + 静默超时收尾），由回放重建时间线。
 */
export function armSuppressSettle(
  now: number = Date.now(),
  opts?: { monitorOnly?: boolean },
): void {
  acpState.suppressSettleUntil = now + SUPPRESS_SETTLE_WINDOW_MS
  acpState.suppressSettleMonitorOnly = opts?.monitorOnly === true
  restartSettleTimer()
}

/** 窗口内命中回放即顺延（滑动静默，覆盖 load 响应后的异步历史重放） */
export function slideSuppressSettle(now: number = Date.now()): void {
  if (acpState.suppressSettleUntil === 0) return
  acpState.suppressSettleUntil = now + SUPPRESS_SETTLE_WINDOW_MS
  restartSettleTimer()
}

/**
 * 真实更新前放行：prompt 发起 / disconnect / 新 connect 开始时调用。
 * 仅清定居窗口与计时器（静默，不广播：prompt/disconnect 自有 finishStreaming 收尾，
 * 此处广播会把刚 begin 的空 agent 气泡提前冻结）；请求期 suppress 仍归
 * session-open try/finally 与副会话 load 的主人管理。
 */
export function disarmSuppressSettle(): void {
  acpState.suppressSettleUntil = 0
  acpState.suppressSettleMonitorOnly = false
  clearSettleTimer()
}

/**
 * 定居完成收尾广播（经既有 session/update 通道，渲染端冻结残留 streaming，不碰 prompting）：
 * 定居窗口过期（下一条真实更新触发）或静默超时（计时器触发）时调用一次。
 */
export function broadcastSettleComplete(): void {
  const sid =
    acpState.activePromptSessionId ?? acpState.sessionId ?? ''
  const runtimeId = acpState.runtimeId ?? currentAcpContext().runtimeId ?? undefined
  const event: AcpSessionUpdateEvent & { runtimeId?: string } = {
    sessionId: sid,
    ...(runtimeId ? { runtimeId } : {}),
    update: { sessionUpdate: MONTREE_SETTLE_COMPLETE_KIND },
  }
  for (const listener of acpState.sessionUpdateListeners) {
    try {
      listener(event)
    } catch (error) {
      console.error('[acp] session update listener error', error)
    }
  }
}
