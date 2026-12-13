import { initializeAgentResources, montreeAgentResourceDir } from './agent-resources'
import { app } from 'electron'
import { join as joinPath } from 'node:path'
import { TerminalApprovalPolicy } from './terminal-approval'
import { bindAcpContext, currentAcpContext, type AcpContext } from './acp-context'
import { APP_TITLE, isWslPath, windowsToLinuxPath } from '@montree/contracts'
import { findBuiltinAcpRuntime } from '@yitom/contracts'
import type { AppError } from '@montree/contracts'
import { err, ok, type Result } from '@montree/contracts'
import type {
  AcpConnectResult,
  AcpPermissionOutcome,
  AcpPromptCapabilities,
  AcpRuntimeInfo,
} from '@yitom/contracts'
import {
  methods,
  type ClientContext,
  type CreateElicitationRequest,
  type InitializeResponse,
} from '@agentclientprotocol/sdk'
import {
  getAcpRuntime,
  hasSessionCapability,
  mergeSessionMeta,
  narrowAgentCapabilities,
  parseLoadSessionSupported,
  parsePromptCapabilities,
  parseResumeSessionSupported,
  supportsCodeMode,
  type AcpSessionModes,
} from '@yitom/acp-client'
import {
  runConnectAuthGate,
  safeClassifyRuntimeError,
  type AgentRpcEndpoint,
  type AgentTransportHandlers,
  type ManagedAgentProcess,
} from '@yitom/acp-client/plugin'
import {
  buildCursorMissingCliMessage,
  closeAcpSessions,
  getCursorCatalogIds,
} from '@yitom/acp-client/internal'
import { resolveAgentCwd } from './agent-sandbox-cwd'
import { registerAcpClientHandlers } from './client-handlers'
import { buildAcpProxySpawnEnv, readAcpProxySettings } from './acp-proxy-service'
import { startWindowMcpServer } from './mcp/stdio-server'
import { windowMcpEntry } from './mcp/session-config'
import { logAcpDiagnostic } from './mcp/diagnostics'
import { getSessionErrorClassifier, restoreOrCreateAcpSession, isAuthenticationRequired } from './session-open'
import { parseSessionConfigOptions } from './config-options'
import {
  normalizeMontreeGenerativeUiEnabled,
  normalizeMontreeMcpCodeMode,
  normalizeMontreeMcpDocumentProfile,
  type AcpForkMode,
  type AcpSteeringMode,
  type MontreeMcpCodeMode,
  type MontreeMcpDocumentProfile,
} from '../../../contracts/acp'
import { bindSessionMcp, cancelMcpRecovery, getSessionMcpBinding, McpRecoveryCancelledError, type McpProcessRestartInput } from './mcp-session-recovery'
import { connectSdkClient, sdkRequest, type AcpAgentHandle } from './sdk-client'
import {
  buildMissingRuntimeCliMessage,
  getLiveAcpProcess,
  getAcpEarlyExitStderrDetail,
  isCommandNotFoundStderr,
  isSpawnedAcpProcessAlive,
  spawnAcpProcess,
  withAcpEarlyExitDetail,
  type SpawnedAcpProcess,
} from './process-manager'
import { augmentEnvWithUserBinDirs, ensureBunForCommand, isLikelyBunMissingMessage } from '../bun-runtime'
import {
  describeBindingForLog,
  agentResourceTemplateDir,
  isSupportedBridgeVersion,
  materializeBindingManifest,
  prepareNativeBinding,
  resolvePromptMode,
  type PreparedNativeBinding,
} from './native-binding'
import { antigravityMontreeMcpApproval, buildAgyMissingCliMessage } from './runtimes/agy'
import {
  acpState, armSuppressSettle, claimAcpSession, disarmSuppressSettle, getAcpSessionJournal,
  getTerminalSessionSignal, pauseAcpSessionActivity, PROTOCOL_VERSION, releaseAcpSessionTerminals,
  releaseAllAcpTerminals, setActiveAcpSession, setStatus, syncSessionAudioPromptCapability, touchAcpSessionActivity,
} from './acp-state'
import { cancelElicitations, completeElicitation, requestElicitation } from './elicitation'
import {
  emitSessionUpdate,
  handlePermissionRequest,
  handleSnapshotRequest,
  parseAuthMethods,
  requireAgent,
  safeCanSkipInteractiveAuth,
  safeGetAdapter,
  safeOrderAuthMethods,
  safeProbeAuth,
  toProtocolError,
} from './acp-bridges'

/**
 * 解析并裁决 Agent 的提示词能力（图片等多模态输入）：
 * 1. 服务端显式声明优先：若服务端显式指定了 boolean（true 或 false），严格遵从服务端指令；
 * 2. 自动检测证据与默认开启：
 *    - 若服务端未显式禁用（未返回 false），统一默认开启图片多模态能力 (image: true)；
 *    - 自动探查 agentInfo / models / 元数据中的多模态与大模型证据并记录诊断；
 *    - 彻底移除对特定运行时 ID 的硬编码绑定，兼容所有多模态大模型运行时。
 */
export function resolveAcpPromptCapabilities(
  caps: Record<string, unknown>,
  initResult: InitializeResponse,
  runtime: AcpRuntimeInfo,
): AcpPromptCapabilities {
  const baseCaps = parsePromptCapabilities(caps)
  const rawPromptCaps = (
    caps.promptCapabilities && typeof caps.promptCapabilities === 'object'
      ? (caps.promptCapabilities as Record<string, unknown>)
      : null
  )

  // 1. 服务端显式声明优先：若明确声明了 true 或 false，以显式配置为准
  if (typeof rawPromptCaps?.image === 'boolean') {
    return {
      ...baseCaps,
      image: rawPromptCaps.image,
    }
  }

  // 2. 自动检测多模态/大模型证据（来自 agentInfo、models、_meta 等）
  const agentInfo = initResult.agentInfo ?? undefined
  const agentName = typeof agentInfo?.name === 'string' ? agentInfo.name : ''
  const agentDesc =
    typeof (agentInfo as Record<string, unknown> | null | undefined)?.description === 'string'
      ? ((agentInfo as Record<string, unknown>).description as string)
      : ''
  const models = Array.isArray((initResult as Record<string, unknown>).models)
    ? ((initResult as Record<string, unknown>).models as unknown[]).map(String)
    : []
  const evidencePool = [agentName, agentDesc, runtime.name, runtime.id, ...models].join(' ').toLowerCase()
  const multimodalEvidence =
    /vision|multimodal|vl\b|image|claude|gpt|gemini|qwen|deepseek|o1|o3|o4|llava/i.test(evidencePool)

  // 3. 服务端未显式禁用时，默认开启多模态图片能力（用户在桌面端对接的均为主流多模态模型）
  console.info(
    `[acp] 多模态图片能力裁决: runtime=${runtime.id}, image=true (服务端未显式禁用, 证据检测=${multimodalEvidence ? '命中' : '默认启用'})`,
  )

  return {
    ...baseCaps,
    image: true,
  }
}

/**
 * 多运行时模板解析（防御性）：
 * 约定接口 `findBuiltinAcpRuntime(id) -> { command, args }` 为唯一真相源。
 * 优先走 `@yitom/acp-client` 注册表（其内部同样委托该函数），若其滞后则直读 contracts 回落。
 * 下游 contracts 展开 8 模板前，未知 id 在此直接判错，不触达 spawn。
 */
// TODO(下游 contracts 未就绪): 8 运行时模板
// （codex+claude+gemini+copilot+opencode+cursor-cli+deepseek+agy）落地后，本函数零改动直接生效。
function resolveRuntimeTemplate(runtimeId: string): AcpRuntimeInfo | undefined {
  const raw = runtimeId?.trim() ?? ''
  if (!raw) return undefined
  // 旧版桥接 ID `'agy'` 透明迁移为官方原生 `'antigravity-cli'`（`agy acp`）
  const normalized = raw === 'agy' ? 'antigravity-cli' : raw
  // 真实 Electron/stdio 集成测试专用；正常启动不接受自定义命令。
  if (process.env.E2E_ACP_WINDOW_TEST === '1' && normalized === 'mock-window' && process.env.E2E_ACP_COMMAND && process.env.E2E_ACP_FIXTURE) {
    return { id: normalized, name: 'Mock window Agent', description: 'E2E only', requiredEnvKeys: [], command: process.env.E2E_ACP_COMMAND, args: [process.env.E2E_ACP_FIXTURE] }
  }
  try {
    const viaRegistry = getAcpRuntime(normalized)
    if (viaRegistry?.command) return viaRegistry
  } catch {
    // 注册表滞后时忽略，走 contracts 直读
  }
  try {
    const direct = findBuiltinAcpRuntime(normalized)
    if (direct?.command) return direct
  } catch {
    // contracts 未就绪时返回 undefined，由调用方判错
  }
  return undefined
}

/** 仅移除进程管理器合成的管道断开诊断行，保留真实 CLI stderr 输出。 */
function extractMeaningfulStderr(detail: string | null): string | null {
  if (!detail) return null
  const kept = detail
    .split('\n')
    .filter((line) => line.trim() && !line.startsWith('[montree] Agent '))
  return kept.length > 0 ? kept.join('\n') : null
}

/** 将冷启动 / 握手阶段的底层错误与子进程诊断归纳为可读中文 AppError。 */
function formatAcpConnectFailure(
  error: unknown,
  runtime: AcpRuntimeInfo,
  failedHandle: SpawnedAcpProcess | null,
  earlyDetail: string | null,
): AppError {
  if (failedHandle?.spawnErrorMessage) {
    return {
      code: failedHandle.spawnErrorCode ?? 'ACP_SPAWN_ERROR',
      message: failedHandle.spawnErrorMessage,
    }
  }
  if (isCommandNotFoundStderr(earlyDetail)) {
    return {
      code: isLikelyBunMissingMessage(earlyDetail ?? '') ? 'BUN_NOT_INSTALLED' : 'ACP_SPAWN_ERROR',
      message: buildMissingRuntimeCliMessage(runtime, runtime.command),
    }
  }
  const protoError = toProtocolError(error, `连接 ${runtime.name} 失败`)
  if (/^(?:ACP connection closed|connection closed|Transport closed)$/i.test(protoError.message.trim())) {
    const meaningfulStderr = extractMeaningfulStderr(earlyDetail)
    return {
      ...protoError,
      message: meaningfulStderr
        ? withAcpEarlyExitDetail(`与 ${runtime.name} 的连接已中断（进程提前退出）`, meaningfulStderr)
        : `无法连接到 ${runtime.name}（进程提前退出）。请确认 ${runtime.name} 已正确安装并完成登录，或检查网络与代理设置后重试。`,
    }
  }
  return {
    ...protoError,
    message: withAcpEarlyExitDetail(protoError.message, earlyDetail),
  }
}

function getActiveAgentHandle(): AcpAgentHandle | null {
  return acpState.transportConn?.endpoint ?? acpState.sdkConn?.agent ?? null
}

function closeActiveConnectionNow(): void {
  try {
    acpState.transportConn?.close()
  } catch {
    // 忽略竞态关闭
  }
  try {
    acpState.sdkConn?.close()
  } catch {
    // 忽略竞态关闭
  }
}

function buildPermissionHandler(antigravity: boolean, gen: number) {
  return async (payload: {
    sessionId?: string
    params: Record<string, unknown>
    signal?: AbortSignal
    normalized?: { nonAutoApprovable?: boolean; securityWarning?: { title?: string; message?: string } }
  }): Promise<AcpPermissionOutcome> => {
    if (payload.signal?.aborted) return { outcome: 'cancelled' }
    let effectiveNormalized = payload.normalized
    if (!effectiveNormalized && acpState.dialect?.transformPermissionRequest) {
      try {
        const transformed = acpState.dialect.transformPermissionRequest({
          method: 'session/request_permission',
          sessionId: payload.sessionId,
          params: payload.params,
        })
        if (transformed && typeof transformed === 'object') {
          effectiveNormalized = transformed
        }
      } catch (error) {
        console.warn('[acp] dialect transformPermissionRequest 异常', error)
      }
    }
    const permSessionId = payload.sessionId
    if (
      !acpState.autoApproveAllTools &&
      antigravity &&
      effectiveNormalized?.nonAutoApprovable !== true &&
      !effectiveNormalized?.securityWarning &&
      acpState.connectGeneration === gen &&
      permSessionId &&
      permSessionId === acpState.sessionId
    ) {
      const binding = getSessionMcpBinding(permSessionId)
      const health = binding?.name === 'montree' ? binding.handle.health : undefined
      const allowWrites = acpState.antigravityTrustMontreeWrites
      const approval = binding && health?.hasDiscoveredClient
        ? antigravityMontreeMcpApproval(
          payload.params,
          name => allowWrites ? health.hasListedTool(name) : health.hasListedReadOnlyTool(name),
          new Set([binding.name]),
        )
        : null
      if (approval) {
        logAcpDiagnostic('acp.permission.montree-approved', {
          sessionId: permSessionId,
          tool: approval.tool,
          scope: allowWrites ? 'all' : 'read-only',
        })
        return { outcome: 'selected', optionId: approval.optionId }
      }
    }
    const outcome = await handlePermissionRequest(permSessionId, payload.params, payload.signal)
    return payload.signal?.aborted ? { outcome: 'cancelled' } : outcome
  }
}

/**
 * 给温进程绑定单次退出监听。每次复用都刷新闭包里的代际，
 * 旧监听先摘掉，保证同时只有一个有效监听。
 */
function watchProcessExit(handle: SpawnedAcpProcess, gen: number): void {
  if (acpState.exitWatch) {
    acpState.exitWatch.handle.child.off('exit', acpState.exitWatch.listener)
    acpState.exitWatch = null
  }
  const listener = bindAcpContext(() => {
    if (gen !== acpState.connectGeneration) return
    // 连接握手期间不触发 disconnectAcp，避免递增 connectGeneration 掩盖真实启动失败原因；
    // 仅提前关闭 SDK 连接，使 initialize 立即失败并进入 connectAcpAttempt 的 catch。
    if (acpState.status === 'connecting') {
      closeActiveConnectionNow()
      return
    }
    if (acpState.status === 'connected' || acpState.status === 'awaiting_auth') {
      void disconnectAcp('Agent 进程已退出')
    }
  })
  handle.child.once('exit', listener)
  acpState.exitWatch = { handle, listener }
}

async function openSessionAfterAuth(
  cwd: string,
  options?: { keepAliveOnFailure?: boolean; recovery?: McpProcessRestartInput },
): Promise<Result<AcpConnectReadyResultWithCodeMode, AppError>> {
  const a = requireAgent(true)
  if (!a.ok) return err(a.error)
  if (!acpState.runtimeId) {
    return err({ code: 'ACP_NOT_CONNECTED', message: '运行时未知' })
  }

  const resumeId = acpState.pendingResumeSessionId?.trim() || null
  const recovery = options?.recovery
  const generation = acpState.connectGeneration
  const classifyError = getSessionErrorClassifier(acpState.runtimeId)
  let sessionMethod: string | undefined
  let recoveryInvariantFailure: Error | undefined
  const checkRecovery = () => {
    if (recovery && (recovery.signal.aborted || currentAcpContext().closed || acpState.connectGeneration !== generation)) {
      throw new McpRecoveryCancelledError('会话恢复已取消，Agent 连接已变更')
    }
  }

  try {
    checkRecovery()
    if (recovery?.meta?.toolsMode === 'ptc' && !acpState.codeModeSupported) {
      throw new Error('重启后的 Agent 不再支持 Code mode，已停止自动恢复')
    }
    const sessionCwd = isWslPath(cwd) ? windowsToLinuxPath(cwd) : cwd
    const baseSessionMeta = acpState.pendingRecoverToolCallIds.length ? {
      ...acpState.connectionBinding?.sessionMeta,
      toolOutputRecovery: { toolCallIds: acpState.pendingRecoverToolCallIds },
    } : acpState.connectionBinding?.sessionMeta
    const requestedCodeMode = acpState.pendingCodeMode ? 'on' : 'off'
    const sessionMeta = mergeSessionMeta(baseSessionMeta, requestedCodeMode, acpState.cachedAgentCapabilities)
    const alreadyLiveActivePrompt =
      !recovery &&
      Boolean(resumeId) &&
      acpState.activePromptSessions.has(resumeId!)
    const opened = alreadyLiveActivePrompt
      ? {
          sessionId: resumeId!,
          requestedSessionId: resumeId!,
          sessionRestored: true,
          restoreMethod: 'resume' as const,
          restoreAttempts: [],
          configOptions: [],
          modes: acpState.sessionModes ?? undefined,
          nativeSessionAccepted: true,
          recoveredToolOutputs: [],
        }
      : await restoreOrCreateAcpSession({
      request: async (method, params) => {
        checkRecovery()
        if (recoveryInvariantFailure) throw recoveryInvariantFailure
        // 自动恢复绝不能触发 helper 的 session/new 回退或接受另一条会话。
        if (recovery && method === methods.agent.session.new) throw new Error('原会话恢复失败，已禁止新建会话')
        sessionMethod = method
        const result = await sdkRequest<unknown, unknown>(a.value, method, params)
        checkRecovery()
        const id = (result as { sessionId?: unknown } | null)?.sessionId
        if (recovery && typeof id === 'string' && id !== recovery.sessionId) {
          recoveryInvariantFailure = new Error('Agent 恢复返回了其他会话，已停止自动恢复')
          throw recoveryInvariantFailure
        }
        return result
      },
      cwd: sessionCwd,
      classifyError,
      restorePolicy: recovery ? 'restore-only' : undefined,
      sessionMeta: recovery ? recovery.meta : sessionMeta,
      resumeSessionId: resumeId,
      resumeSupported: acpState.resumeSessionSupported,
      loadSupported: acpState.loadSessionSupported,
      mcpServers: acpState.montreeMcp ? windowMcpEntry(acpState.montreeMcp, 'montree', cwd) : [],
      onSuppressUpdates: (suppress) => {
        acpState.suppressSessionUpdates = recovery ? true : suppress
      },
    })
    checkRecovery()
    if (recovery && (!opened.sessionRestored || opened.sessionId !== recovery.sessionId
      || (recovery.meta?.toolsMode === 'ptc' && !opened.nativeSessionAccepted))) {
      throw new Error('Agent 未恢复原会话及工具模式，已停止自动恢复')
    }

    if (acpState.pendingCodeMode && acpState.codeModeSupported && !opened.nativeSessionAccepted) {
      throw new Error('Agent 拒绝了 code mode 元数据，已回退 native；请关闭 Code mode 后重试')
    }
    if (currentAcpContext().closed) throw new Error('Agent 所属窗口已关闭')
    claimAcpSession(opened.sessionId)
    if (!recovery) bindSessionMcp(
      opened.sessionId,
      acpState.montreeMcp,
      cwd,
      opened.nativeSessionAccepted
        ? mergeSessionMeta(acpState.connectionBinding?.sessionMeta, requestedCodeMode, acpState.cachedAgentCapabilities)
        : undefined,
    )
    setActiveAcpSession(opened.sessionId)
    acpState.workspaceRoot = cwd
    acpState.pendingResumeSessionId = null
    // cursor 在 load 响应返回后异步重放历史 updates（落在请求期压制之外）：
    // load 恢复成功即 arm 滑动定居窗口（即使请求期已结束），重放由 emitSessionUpdate 丢弃。
    // 空线程例外：本地无实质消息时仅监视不限流，让回放重建时间线，收尾照常冻结。
    if (opened.restoreMethod === 'load' && !acpState.activePromptSessions.has(opened.sessionId)) {
      armSuppressSettle(Date.now(), {
        monitorOnly: acpState.pendingHasLocalHistory === false,
      })
    }
    acpState.pendingHasLocalHistory = null
    setStatus('connected')

    // Cursor 横杠 canonical 目录：成功建会话后附带拉取（`agent models` 同源，超时 6s 上限）。
    // 失败吞掉记 dev 日志，不阻断连接；耗时计入连接，可接受。经 AcpConnectResult.modelCatalog 带回渲染。
    let modelCatalog: string[] | undefined
    try {
      const rid = acpState.runtimeId ?? ''
      if (rid === 'cursor-cli' || rid === 'cursor') {
        const catalog = getCursorCatalogIds()
        if (catalog && catalog.length > 0) modelCatalog = catalog
      }
    } catch (error) {
      console.debug('[acp] cursor model catalog 拉取失败，继续连接', error)
    }

    // prompt 模式裁决：仅「资格 + 版本 + 绑定就绪 + 新会话」四齐才 native；
    // 恢复/重载旧线程一律 compatibility；摘要变更遇忙沿用旧进程同样兼容。
    const cb = acpState.connectionBinding
    const modeDecision = cb?.deferredBusy
      ? { mode: 'compatibility' as const, reason: 'rules-updated-deferred-busy' as const }
      : resolvePromptMode({
        eligible: cb?.eligible ?? false,
        versionSupported: cb?.versionSupported ?? false,
        bindingReady: Boolean(cb?.profileTag) && (!cb?.sessionMeta || opened.nativeSessionAccepted),
        nativeSessionAccepted:opened.nativeSessionAccepted,
        restoreMethod: opened.restoreMethod,
      })

    const recoveredOutputs: Array<{ toolCallId: string; text: string }> = opened.sessionRestored
      ? (opened.recoveredToolOutputs ?? []).map((item) => ({
          toolCallId: item.toolCallId,
          text: acpState.presentResultCache.hydrateOutputText(item.text, item.toolCallId),
        }))
      : []
    if (opened.sessionRestored && acpState.pendingRecoverToolCallIds.length > 0) {
      const seen = new Set(recoveredOutputs.map((item) => item.toolCallId))
      for (const id of acpState.pendingRecoverToolCallIds) {
        if (seen.has(id)) continue
        const cached = acpState.presentResultCache.getByToolCallId(id)
        if (cached) {
          recoveredOutputs.push({ toolCallId: id, text: cached })
          seen.add(id)
        }
      }
    }

    const parsedConfigOptions = alreadyLiveActivePrompt
      ? acpState.configOptions
      : parseSessionConfigOptions(opened.configOptions, {
          sessionId: opened.sessionId,
          dialect: acpState.dialect,
        })
    acpState.configOptions = parsedConfigOptions
    acpState.sessionModes = opened.modes ?? null
    acpState.lastPromptMode = modeDecision.mode
    acpState.lastPromptModeReason = modeDecision.reason
    acpState.lastModelCatalog = modelCatalog
    syncSessionAudioPromptCapability(opened.sessionId)
    acpState.lastActiveAt = Date.now()
    void getAcpSessionJournal().hydrateSession(acpState.runtimeId, opened.sessionId).catch(() => undefined)

    return ok({
      phase: 'ready',
      runtimeId: acpState.runtimeId,
      sessionId: opened.sessionId,
      protocolVersion: acpState.cachedProtocolVersion,
      agentName: acpState.cachedAgentName,
      agentVersion: acpState.cachedAgentVersion,
      configOptions: parsedConfigOptions,
      loadSessionSupported: acpState.loadSessionSupported,
      resumeSessionSupported: acpState.resumeSessionSupported,
      promptCapabilities: acpState.cachedPromptCapabilities,
      codeModeSupported: acpState.codeModeSupported,
      logoutSupported: acpState.logoutSupported,
      listSessionsSupported: acpState.listSessionsSupported,
      deleteSessionSupported: acpState.deleteSessionSupported,
      setSessionTitleSupported: acpState.setSessionTitleSupported,
      archiveSessionSupported: acpState.archiveSessionSupported,
      steeringMode: acpState.steeringMode,
      compactionSupported: acpState.compactionSupported,
      compactionInstructionsSupported: acpState.compactionInstructionsSupported,
      forkMode: acpState.forkMode,
      rewindSupported: acpState.rewindSupported,
      quotaSupported: acpState.quotaSupported,
      sessionRestored: opened.sessionRestored,
      recoveredToolOutputs: opened.sessionRestored && recoveredOutputs.length > 0 ? recoveredOutputs : undefined,
      restoreMethod: opened.restoreMethod,
      requestedSessionId: opened.requestedSessionId,
      restoreAttempts:
        opened.restoreAttempts.length > 0 ? opened.restoreAttempts : undefined,
      ...(modelCatalog ? { modelCatalog } : {}),
      ...(opened.modes ? { modes: opened.modes } : {}),
      promptMode: modeDecision.mode,
      ...(modeDecision.reason ? { promptModeReason: modeDecision.reason } : {}),
      ...(cb?.profileHash ? { profileHash: cb.profileHash } : {}),
    })
  } catch (error) {
    const failedHandle = acpState.processHandle
    const earlyDetail = getAcpEarlyExitStderrDetail(failedHandle)
    if (!options?.keepAliveOnFailure) {
      await disconnectAcpNow(undefined, { killProcess: false })
    }
    const rawFailure = toProtocolError(error, '创建或恢复会话失败')
    const classified = safeClassifyRuntimeError(classifyError, error, { stage: 'open_session', method: sessionMethod })
    const authRequired = classified
      ? classified.kind === 'auth_required' || classified.code === 'UNAUTHORIZED'
      : isAuthenticationRequired(rawFailure.message)
    const runtime = resolveRuntimeTemplate(acpState.runtimeId ?? '')
    const failure =
      !authRequired && runtime && /^(?:ACP connection closed|connection closed|Transport closed)$/i.test(rawFailure.message.trim())
        ? formatAcpConnectFailure(error, runtime, failedHandle, earlyDetail)
        : rawFailure
    return err(!recovery && authRequired ? { ...failure, code: 'UNAUTHORIZED' } : failure)
  }
}

type ConnectPayload = {
  recoverToolCallIds?: string[]
  runtimeId: string
  cwd?: string
  resumeSessionId?: string
  /** 渲染端激活线程是否有本地实质消息（空线程例外用，缺省按非空处理） */
  hasLocalHistory?: boolean
  /** 会话级 code mode（PTC）；只在 Agent 声明支持时生效。 */
  codeMode?: boolean
  /** Montree MCP 沙箱工具编排模式（off / read-only / full）。 */
  mcpCodeMode?: MontreeMcpCodeMode
  /** 是否开启通用生成式 UI（默认开启）。 */
  generativeUiEnabled?: boolean
  /** Antigravity 下是否同时放行 Montree 写入类 MCP 工具（只读默认免确认）。 */
  antigravityTrustMontreeMcp?: boolean
  /** 客户端全自动审批模式：对任意运行时的全部工具与终端审批请求自动放行（默认关闭）。 */
  autoApproveAllTools?: boolean
}

/** 运行中热更新 Antigravity 写入类 MCP 工具免确认开关（无需重启 Agent 进程）。 */
export function setAntigravityTrustMontreeWrites(enabled: boolean): void {
  acpState.antigravityTrustMontreeWrites = enabled === true
}

/** 运行中热更新全运行时「全自动审批」开关（即时生效，无需重启 Agent 进程）。 */
export function setAcpAutoApproveAllTools(enabled: boolean): void {
  acpState.autoApproveAllTools = enabled === true
}

/** 运行中热更新 Montree MCP Code Mode 并通过 MCP 2.0 通知已连接客户端刷新工具目录。 */
export async function setAcpMcpCodeMode(mode: MontreeMcpCodeMode): Promise<{ notified: number }> {
  acpState.mcpCodeMode = normalizeMontreeMcpCodeMode(mode)
  const notified = (await acpState.montreeMcp?.notifyToolListChanged?.()) ?? 0
  return { notified }
}

/** 运行中按活动文档类型热更新 MCP 顶层工具裁剪档位，仅在档位变化时推送 `tools/list_changed`。 */
export async function setAcpMcpDocumentProfile(profile: MontreeMcpDocumentProfile): Promise<{ notified: number }> {
  const next = normalizeMontreeMcpDocumentProfile(profile)
  if (acpState.mcpDocumentProfile === next) return { notified: 0 }
  acpState.mcpDocumentProfile = next
  const notified = (await acpState.montreeMcp?.notifyToolListChanged?.()) ?? 0
  return { notified }
}

/** 运行中热更新通用生成式 UI 开关并推送 `tools/list_changed`。 */
export async function setAcpGenerativeUiEnabled(enabled: boolean): Promise<{ notified: number }> {
  const next = normalizeMontreeGenerativeUiEnabled(enabled)
  if (acpState.generativeUiEnabled === next) return { notified: 0 }
  acpState.generativeUiEnabled = next
  const notified = (await acpState.montreeMcp?.notifyToolListChanged?.()) ?? 0
  return { notified }
}

type AcpConnectExtraFields = {
  runtimeCommand?: string
  codeModeSupported?: boolean
  logoutSupported?: boolean
  listSessionsSupported?: boolean
  deleteSessionSupported?: boolean
  setSessionTitleSupported?: boolean
  archiveSessionSupported?: boolean
  steeringMode?: AcpSteeringMode
  compactionSupported?: boolean
  compactionInstructionsSupported?: boolean
  forkMode?: AcpForkMode
  rewindSupported?: boolean
  quotaSupported?: boolean
  modes?: AcpSessionModes
}

type AcpConnectReadyResultWithCodeMode = Extract<AcpConnectResult, { phase: 'ready' }> & AcpConnectExtraFields

type AcpConnectResultWithCodeMode = AcpConnectResult & AcpConnectExtraFields

const connectionQueues = new WeakMap<AcpContext, Promise<unknown>>()
const connectRequestSeqs = new WeakMap<AcpContext, number>()
const pendingConnections = new WeakMap<AcpContext, { key: string; promise: Promise<Result<AcpConnectResultWithCodeMode, AppError>> }>()

function enqueueConnection<T>(operation: () => Promise<T>): Promise<T> {
  const context = currentAcpContext()
  const next = (connectionQueues.get(context) ?? Promise.resolve()).catch(() => undefined).then(operation)
  connectionQueues.set(context, next)
  void next.finally(() => { if (connectionQueues.get(context) === next) connectionQueues.delete(context) }).catch(() => undefined)
  return next
}

export function connectAcp(payload: ConnectPayload): Promise<Result<AcpConnectResultWithCodeMode, AppError>> {
  const context = currentAcpContext()
  const key = JSON.stringify([payload.runtimeId, payload.cwd, payload.resumeSessionId, payload.hasLocalHistory, payload.codeMode === true, normalizeMontreeMcpCodeMode(payload.mcpCodeMode), normalizeMontreeGenerativeUiEnabled(payload.generativeUiEnabled), payload.antigravityTrustMontreeMcp === true])
  const pending = pendingConnections.get(context)
  if (pending?.key === key) return pending.promise
  const requestSeq = (connectRequestSeqs.get(context) ?? 0) + 1
  connectRequestSeqs.set(context, requestSeq)
  const normalizedRuntimeId = payload.runtimeId?.trim() === 'agy' ? 'antigravity-cli' : payload.runtimeId?.trim()
  const hasLiveConnection =
    acpState.status === 'connected' &&
    getActiveAgentHandle() !== null &&
    acpState.runtimeId === normalizedRuntimeId
  const busy = acpState.activePromptSessionId !== null || acpState.activePromptSessions.size > 0
  const deferCommit = busy || hasLiveConnection
  const gen = deferCommit ? acpState.connectGeneration : ++acpState.connectGeneration
  if (!deferCommit) {
    cancelMcpRecovery()
  }
  const promise = enqueueConnection(() =>
    connectAcpAttempt(payload, gen, true, undefined, { committed: !deferCommit, requestSeq }),
  )
  pendingConnections.set(context, { key, promise })
  void promise.finally(() => { if (pendingConnections.get(context)?.promise === promise) pendingConnections.delete(context) }).catch(() => undefined)
  return promise
}

/** A single cold reconnect for OpenCode's evicted MCP services, before any prompt is sent. */
export function restartAcpForMcp(input: McpProcessRestartInput): Promise<void> {
  const context = currentAcpContext()
  const valid = (generation: number) => {
    if (input.signal.aborted || context.closed || acpState.connectGeneration !== generation) {
      throw new McpRecoveryCancelledError('MCP 恢复已取消，Agent 连接已变更')
    }
  }
  return enqueueConnection(async () => {
    valid(input.generation)
    if (acpState.runtimeId !== 'opencode' || acpState.sessionId !== input.sessionId
      || acpState.montreeMcp !== input.handle || acpState.activePromptSessionId || pendingConnections.has(context)) {
      throw new Error('Agent 状态已变化，已停止自动重启，请重新连接原会话')
    }
    const generation = input.generation + 1
    input.advanceGeneration(generation)
    acpState.connectGeneration = generation
    const after = input.handle.health!.discoveries
    const abort = () => {
      if (acpState.connectGeneration === generation) {
        void disconnectAcp(undefined, { killProcess: true }).catch(() => undefined)
      }
    }
    input.signal.addEventListener('abort', abort, { once: true })
    try {
      const connected = await connectAcpAttempt({ runtimeId: 'opencode', cwd: input.cwd,
        resumeSessionId: input.sessionId, hasLocalHistory: true, codeMode: input.meta?.toolsMode === 'ptc',
        mcpCodeMode: acpState.mcpCodeMode,
        generativeUiEnabled: acpState.generativeUiEnabled },
      generation, false, input)
      valid(generation)
      if (!connected.ok) throw new Error(connected.error.message)
      if (connected.value.phase !== 'ready' || connected.value.sessionId !== input.sessionId) {
        throw new Error('重启后未能恢复原会话，请重新连接 Agent')
      }
      await input.handle.health!.waitForDiscovery(after, input.signal)
      valid(generation)
      if (!input.handle.health!.hasDiscoveredClient) throw new Error('重启后的 MCP 连接再次断开，请重新连接 Agent')
    } catch (error) {
      if (acpState.connectGeneration === generation && !context.closed) {
        await disconnectAcpNow(undefined, { killProcess: true })
        setStatus('error', error instanceof Error ? error.message : 'MCP 自动重启失败')
      }
      throw error
    } finally {
      input.signal.removeEventListener('abort', abort)
    }
  })
}

async function connectAcpAttempt(
  payload: ConnectPayload,
  initialGen: number,
  allowWarm = true,
  recovery?: McpProcessRestartInput,
  options?: { committed: boolean; requestSeq?: number },
): Promise<Result<AcpConnectResultWithCodeMode, AppError>> {
  let gen = initialGen
  let committed = options?.committed ?? true
  const isSuperseded = () =>
    gen !== acpState.connectGeneration
    || (options?.requestSeq !== undefined && connectRequestSeqs.get(currentAcpContext()) !== options.requestSeq)

  if (currentAcpContext().closed) return err({ code: 'ACP_NOT_CONNECTED', message: 'Agent 所属窗口已关闭' })
  if (isSuperseded()) return err({ code: 'ACP_PROTOCOL_ERROR', message: '连接已被更新的请求取代' })
  // spawn 模板一律取自 findBuiltinAcpRuntime（经 resolveRuntimeTemplate），
  // 禁写死 codex bunx；command/args 缺失即判错，不触达 spawn。
  let runtime = resolveRuntimeTemplate(payload.runtimeId)
  if (!runtime || !runtime.command || !Array.isArray(runtime.args)) {
    return err({ code: 'ACP_SPAWN_ERROR', message: `未知运行时: ${payload.runtimeId}` })
  }
  const antigravity = runtime.id === 'antigravity-cli' || runtime.id === 'agy'

  console.info('[acp] connect start', {
    gen,
    runtimeId: payload.runtimeId,
    resumeSessionId: payload.resumeSessionId,
  })

  const adapter = safeGetAdapter(runtime.id)
  let customProviderEnv: NodeJS.ProcessEnv = {}
  if (adapter.getCustomProvider) {
    try {
      const custom = await adapter.getCustomProvider()
      customProviderEnv = custom?.customEnv ?? {}
    } catch {
      console.warn('[acp] getCustomProvider 异常，忽略自定义供应商')
    }
  }

  // 常驻复用：同 runtime 有存活温进程时跳过冷启动（省掉解压 + 导包）。
  // 规则摘要纳入匹配（见 getLiveAcpProcess 的标签比对）：要求绑定标签时
  // 不一致即视为无温进程。摘要变更但旧进程正忙（prompt 在途）：不强杀、
  // 不建新、不清历史，沿用旧进程并整体降级兼容，新摘要下次冷启动生效。
  const homeDirectory = app.getPath('home')
  const resourceDir = montreeAgentResourceDir(homeDirectory)
  try {
    await initializeAgentResources(agentResourceTemplateDir(app.getAppPath(), app.isPackaged), homeDirectory)
  } catch (error) {
    console.warn('[acp] 无法初始化用户规则目录，保留用户目录并按资源可用情况降级', { code: (error as NodeJS.ErrnoException).code })
  }
  const nativeBinding: PreparedNativeBinding = await prepareNativeBinding({
    runtimeId: runtime.id,
    command:runtime.command,
    resourceDir,
    env: augmentEnvWithUserBinDirs({ ...process.env, ...customProviderEnv }),
    cwd: payload.cwd,
    executionVerified: !(payload.cwd && isWslPath(payload.cwd)) && Object.keys(customProviderEnv).length === 0,
  })
  const canReuseWarm = allowWarm && !adapter.transport
  let warmHandle = canReuseWarm
    ? getLiveAcpProcess(runtime.id, payload.cwd, nativeBinding.profileTag)
    : undefined
  const bindingDeferredBusy = false
  if (!warmHandle && canReuseWarm) {
    // 标签原因 miss 才可能命中：无标签复查确认旧进程存活且执行上下文一致
    const stale = getLiveAcpProcess(runtime.id, payload.cwd)
    if (stale && acpState.processHandle === stale && acpState.activePromptSessionId !== null) {
      logAcpDiagnostic('acp.binding.deferred-busy', describeBindingForLog({
        runtimeId: runtime.id,
        mode: 'compatibility',
        reason: 'rules-updated-deferred-busy',
        profileHash: nativeBinding.profileHash ?? undefined,
      }))
      // 不能为了“延后规则”关闭 SDK：disconnect 仍会取消正在进行的请求。
      return err({ code: 'ACP_PROTOCOL_ERROR', message: 'Agent 正在回答，规则更新将在回答结束后重新连接时应用' })
    }
  }
  if (isSuperseded()) {
    return err({ code: 'ACP_PROTOCOL_ERROR', message: '连接已被更新的请求取代' })
  }

  // 常驻连接快路径：同一运行时已在线且规则标签未冲突时，直接在存活连接上
  // 切会话 / resume / new，不杀进程（对 codex-native / claude-sdk 等原生传输同样生效），
  // 也不中断同一运行时内其他正在后台运行的会话回合。
  const nextMcpCodeMode = normalizeMontreeMcpCodeMode(payload.mcpCodeMode)
  const nextGenerativeUiEnabled = normalizeMontreeGenerativeUiEnabled(payload.generativeUiEnabled)
  const nextCodeMode = payload.codeMode === true
  const liveProfileMatches =
    !acpState.connectionBinding?.profileTag ||
    acpState.connectionBinding.profileTag === nativeBinding.profileTag
  const canReuseLiveTransport =
    allowWarm &&
    !recovery &&
    acpState.status === 'connected' &&
    acpState.runtimeId === runtime.id &&
    getActiveAgentHandle() !== null &&
    liveProfileMatches &&
    acpState.mcpCodeMode === nextMcpCodeMode &&
    acpState.generativeUiEnabled === nextGenerativeUiEnabled &&
    acpState.pendingCodeMode === nextCodeMode
  if (canReuseLiveTransport) {
    acpState.antigravityTrustMontreeWrites = payload.antigravityTrustMontreeMcp === true
    if (typeof payload.autoApproveAllTools === 'boolean') {
      acpState.autoApproveAllTools = payload.autoApproveAllTools
    }
    acpState.pendingResumeSessionId = payload.resumeSessionId?.trim() || null
    acpState.pendingRecoverToolCallIds = (payload.recoverToolCallIds ?? [])
      .filter((id) => typeof id === 'string' && id.length <= 120)
      .slice(-20)
    acpState.pendingHasLocalHistory =
      typeof payload.hasLocalHistory === 'boolean' ? payload.hasLocalHistory : null
    const { cwd: liveCwd } = resolveAgentCwd(payload.cwd)
    const liveOpened = await openSessionAfterAuth(liveCwd, { keepAliveOnFailure: true })
    if (liveOpened.ok) {
      return liveOpened
    }
    if (acpState.activePromptSessionId !== null || acpState.activePromptSessions.size > 0) {
      return liveOpened
    }
    logAcpDiagnostic('acp.connect.live-session-fallback', {
      runtime: runtime.id,
      reason: liveOpened.error.code,
    })
  }

  if (!committed) {
    gen = ++acpState.connectGeneration
    committed = true
    cancelMcpRecovery()
  }
  // 新连接开始即 disarm：旧 load 的定居窗口到此结束，后续 updates 均为新连接的真实增量
  disarmSuppressSettle()
  logAcpDiagnostic('acp.binding.prepared', describeBindingForLog({
    runtimeId: runtime.id,
    mode: 'compatibility',
    reason: nativeBinding.eligible ? undefined : nativeBinding.reason,
    profileHash: nativeBinding.profileHash ?? undefined,
    rulesChars: nativeBinding.rulesChars,
  }))
  let initialized = false
  logAcpDiagnostic('acp.connect.started', { runtime: runtime.id, environment: payload.cwd && isWslPath(payload.cwd) ? 'wsl' : 'native', reused: Boolean(warmHandle) })
  if (warmHandle) {
    // 剥离旧会话状态但保温进程：旧 SDK 连接只关闭，不断 stdio。
    await disconnectAcpNow(undefined, { preserveStatus: true })
    acpState.processHandle = warmHandle
  } else {
    await disconnectAcpNow(undefined, { killProcess: true, preserveStatus: true })
    // 给旧进程/stdio 一点时间收尾，降低连接竞态
    await new Promise((resolve) => setTimeout(resolve, 80))
  }
  if (gen !== acpState.connectGeneration) {
    return err({ code: 'ACP_PROTOCOL_ERROR', message: '连接已被更新的请求取代' })
  }

  acpState.runtimeId = runtime.id
  acpState.dialect = adapter.dialect ?? null
  acpState.pendingCodeMode = payload.codeMode === true
  acpState.codeModeSupported = false
  acpState.mcpCodeMode = normalizeMontreeMcpCodeMode(payload.mcpCodeMode)
  acpState.generativeUiEnabled = normalizeMontreeGenerativeUiEnabled(payload.generativeUiEnabled)
  acpState.antigravityTrustMontreeWrites = payload.antigravityTrustMontreeMcp === true
  if (typeof payload.autoApproveAllTools === 'boolean') {
    acpState.autoApproveAllTools = payload.autoApproveAllTools
  }
  acpState.pendingResumeSessionId = payload.resumeSessionId?.trim() || null
  acpState.pendingRecoverToolCallIds = (payload.recoverToolCallIds ?? []).filter(id => typeof id === 'string' && id.length <= 120).slice(-20)
  // 空线程提示直达 openSessionAfterAuth 的 arm 决策（缺省 null = 未知，按非空照常压制）
  acpState.pendingHasLocalHistory =
    typeof payload.hasLocalHistory === 'boolean' ? payload.hasLocalHistory : null
  setStatus('connecting')

  // 预 spawn 接线：adapter 自报 CLI 未安装（resolveSpawnCommand → null）时
  // 直接回带安装指引的 ACP_SPAWN_ERROR，不触达 spawn。
  // 背景：无 agent.cmd 的用户机上裸 spawn 会让 cmd 报“不是内部或外部命令”，
  // 子进程秒退，UI 只剩一句看不懂的 connection closed。
  // 其余 runtime 抛错仍按缺省处理（防御性回落），不断连接。
  if (adapter.resolveSpawnCommand) {
    let resolved: { command: string; args: string[] } | null | undefined
    try {
      resolved = adapter.resolveSpawnCommand()
    } catch (error) {
      console.warn('[acp] resolveSpawnCommand 异常，沿用模板命令', error)
      resolved = undefined
    }
    if (resolved === null) {
      const message =
        runtime.id === 'cursor-cli' || runtime.id === 'cursor'
          ? buildCursorMissingCliMessage()
          : runtime.id === 'antigravity-cli' || runtime.id === 'agy'
            ? buildAgyMissingCliMessage()
            : buildMissingRuntimeCliMessage(runtime)
      setStatus('error', message)
      return err({ code: 'ACP_SPAWN_ERROR', message })
    }
    if (resolved?.command) {
      runtime = { ...runtime, command: resolved.command, args: resolved.args }
    }
  }

  // 预检判停（缺 key 等，仿 resolveSpawnCommand 的可选 + 缺省兼容做法）：
  // adapter 自报阻断文案（resolveSpawnBlocker → 非空字符串）时直接回带
  // ACP_SPAWN_ERROR，不触达 spawn。抛错按放行处理（防御性回落），不断连接。
  if (adapter.resolveSpawnBlocker) {
    let blocker: string | null | undefined
    try {
      blocker = adapter.resolveSpawnBlocker()
    } catch (error) {
      console.warn('[acp] resolveSpawnBlocker 异常，继续连接', error)
      blocker = undefined
    }
    if (typeof blocker === 'string' && blocker.trim()) {
      setStatus('error', blocker)
      return err({ code: 'ACP_SPAWN_ERROR', message: blocker })
    }
  }

  // 启动前钩子：各 runtime 自理副作用（如凭据桥接同步 refresh_token）。
  // 防御性：下游 adapter 未就绪/抛错时不阻断连接。
  if (adapter.beforeSpawn) {
    try {
      await adapter.beforeSpawn()
    } catch (error) {
      console.warn('[acp] beforeSpawn 异常，继续连接', error)
    }
  }

  const bunCheck = await ensureBunForCommand(runtime.command)
  if (!bunCheck.ok) {
    setStatus('error', bunCheck.error.message)
    return bunCheck
  }
  if (gen !== acpState.connectGeneration) {
    return err({ code: 'ACP_PROTOCOL_ERROR', message: '连接已被更新的请求取代' })
  }

  const { cwd } = resolveAgentCwd(payload.cwd)
  acpState.workspaceRoot = cwd

  // 代理环境变量：优先委托 adapter.getSpawnEnv，未声明/抛错则走通用 acp-proxy
  const proxySettings = await readAcpProxySettings()
  let proxyResult: { env: NodeJS.ProcessEnv; envRemove: string[] }
  try {
    proxyResult = adapter.getSpawnEnv
      ? adapter.getSpawnEnv(proxySettings)
      : buildAcpProxySpawnEnv(proxySettings)
  } catch (error) {
    console.warn('[acp] getSpawnEnv 异常，回落通用代理 env', error)
    proxyResult = buildAcpProxySpawnEnv(proxySettings)
  }

  const permissionHandler = buildPermissionHandler(antigravity, gen)
  const terminalApproval = getTerminalApprovalPolicy((permSessionId, params) => handlePermissionRequest(permSessionId, params))
  const buildTransportHandlers = (): AgentTransportHandlers => ({
    dialect: acpState.dialect ?? undefined,
    getActiveSessionId: bindAcpContext(() => acpState.sessionId ?? undefined),
    getWorkspaceRoot: bindAcpContext(() => acpState.workspaceRoot),
    onPermission: bindAcpContext(permissionHandler),
    onBeforeTerminalCreate: bindAcpContext(async (req) => {
      const decision = await terminalApproval.authorize({
        sessionId: req.sessionId,
        command: req.command,
        args: req.args,
        cwd: req.cwd,
        workspaceRoot: req.workspaceRoot,
      })
      return {
        allowed: decision.allowed,
        ...(decision.allowed ? {} : { reason: '用户拒绝运行终端命令' }),
      }
    }),
    onElicitation: bindAcpContext(async ({ params, signal }) =>
      requestElicitation(params as unknown as CreateElicitationRequest, signal),
    ),
    onElicitationComplete: bindAcpContext((params) => {
      completeElicitation(params.elicitationId)
    }),
    onSessionUpdate: bindAcpContext((params) => emitSessionUpdate(params)),
    onActivity: bindAcpContext((sessionId) => touchAcpSessionActivity(sessionId)),
    onPauseActivity: bindAcpContext((sessionId) => pauseAcpSessionActivity(sessionId)),
    hostCapabilities: {
      readTextFile: true,
      writeTextFile: true,
      terminal: true,
      elicitation: { form: true, url: true },
    },
  })

  try {
    // 冷启动才做 runtime 级副作用；温进程复用路径跳过，追求毫秒级重连。
    if (!warmHandle && adapter.onColdStart) {
      try {
        await adapter.onColdStart()
      } catch (error) {
        console.warn('[acp] onColdStart 异常，继续冷启动', error)
      }
    }
    if (currentAcpContext().closed || gen !== acpState.connectGeneration) throw new Error('Agent 连接已失效')

    if (adapter.transport?.launch) {
      // SDK 托管传输（如 claude-sdk）：由 adapter.transport.launch 内部管理 CLI 生命周期，跳过 spawnAcpProcess。
      acpState.processHandle = null
      const managedProcess = adapter.transport.launch({
        runtime,
        cwd,
        env: {
          ...augmentEnvWithUserBinDirs(process.env),
          ...customProviderEnv,
          ...proxyResult.env,
          ...nativeBinding.resourceEnv,
        },
        envRemove: proxyResult.envRemove,
        executionContext: payload.cwd && isWslPath(payload.cwd) ? 'wsl' : 'native',
        profileTag: nativeBinding.profileTag,
      })
      acpState.managedTransportProcess = managedProcess
      if (gen !== acpState.connectGeneration) {
        managedProcess.kill()
        acpState.managedTransportProcess = null
        return err({ code: 'ACP_PROTOCOL_ERROR', message: '连接已被更新的请求取代' })
      }
      acpState.transportConn = adapter.transport.connect({
        process: managedProcess,
        handlers: buildTransportHandlers(),
        runtimeId: runtime.id,
        clientInfo: { name: 'montree', version: app.getVersion() },
      })
      acpState.sdkApp = null
      acpState.sdkConn = null
      acpState.sdkStream = null
    } else {
      if (warmHandle) {
        // 温进程复用：跳过 spawn，直接用原子进程 stdio 建新 SDK 连接并走握手
        acpState.processHandle = warmHandle
        watchProcessExit(warmHandle, gen)
      } else {
        acpState.processHandle = spawnAcpProcess({
          runtime,
          cwd,
          env: {
            ...customProviderEnv,
            ...proxyResult.env,
            // Runtime-specific configuration is prepared by the SDK.
            ...nativeBinding.resourceEnv,
          },
          envRemove: proxyResult.envRemove,
          profileTag: nativeBinding.profileTag,
          onExit: () => {
            if (gen !== acpState.connectGeneration) return
            // connecting 阶段若直接调 disconnectAcp，会递增 connectGeneration，导致 catch
            // 误判为“连接已被更新的请求取代”，吞掉 ENOENT / 早退诊断；只关闭 SDK 让握手立刻失败。
            if (acpState.status === 'connecting') {
              closeActiveConnectionNow()
              return
            }
            if (acpState.status === 'connected' || acpState.status === 'awaiting_auth') {
              const handle = acpState.processHandle
              const reason = handle?.spawnErrorMessage
                ?? withAcpEarlyExitDetail('Agent 进程已退出', getAcpEarlyExitStderrDetail(handle, Date.now()))
              void disconnectAcp(reason)
            }
          },
        })
      }

      if (gen !== acpState.connectGeneration) {
        acpState.processHandle.kill()
        acpState.processHandle = null
        return err({ code: 'ACP_PROTOCOL_ERROR', message: '连接已被更新的请求取代' })
      }

      const processHandle = acpState.processHandle
      const child = processHandle.child
      if (!child.stdout || !child.stdin) {
        processHandle.kill()
        acpState.processHandle = null
        setStatus('error', '子进程 stdio 不可用')
        return err({ code: 'ACP_SPAWN_ERROR', message: '子进程 stdio 不可用' })
      }

      if (adapter.transport) {
        const managedProcess: ManagedAgentProcess = {
          id: `${currentAcpContext().id}:${runtime.id}:${processHandle.spawnedAt}`,
          runtimeId: runtime.id,
          pid: child.pid,
          executionContext: processHandle.executionContext,
          profileTag: processHandle.profileTag,
          bridgeVersion: processHandle.bridgeVersion,
          isAlive: () => isSpawnedAcpProcessAlive(processHandle),
          kill: () => processHandle.kill(),
          rawHandle: child,
        }
        acpState.transportConn = adapter.transport.connect({
          process: managedProcess,
          handlers: buildTransportHandlers(),
          runtimeId: runtime.id,
          clientInfo: { name: 'montree', version: app.getVersion() },
        })
        acpState.sdkApp = null
        acpState.sdkConn = null
        acpState.sdkStream = null
      } else {
        // SDK 长驻连接：client({ name: 'montree' }).connect()，持有 ClientConnection。
        // 回调经 onRequest/onNotification 注册；stdio 经 toWeb→ndJsonStream 桥接。
        // SDK 调用沿用直迁形态，仅增参 runtimeId 供日志/隔离（sdk-client 签名向后兼容）。
        const created = connectSdkClient(
          child,
          (sdk) => {
            registerAcpClientHandlers(sdk, {
              getWorkspaceRoot: () => acpState.workspaceRoot,
              terminals: acpState.terminalManager,
              getTerminalSessionSignal,
              terminalApproval,
              readSnapshot: handleSnapshotRequest,
              dialect: acpState.dialect,
              getActiveSessionId: () => acpState.sessionId,
              onPermission: permissionHandler,
              onSessionUpdate: (params) => emitSessionUpdate(params),
              onAuthStatusUpdate: (params) => {
                const state = typeof params.state === 'string' ? params.state : 'unknown'
                logAcpDiagnostic('acp.auth.status-update', { runtime: runtime.id, state })
                acpState.quotaCache.clear()
                if (state === 'unauthenticated' && acpState.sessionId) {
                  emitSessionUpdate({
                    sessionId: acpState.sessionId,
                    update: {
                      sessionUpdate: 'provider_notice',
                      kind: 'error',
                      message: 'Agent 认证状态已失效，请重新登录或切换认证方式',
                    },
                  })
                }
              },
              onActivity: touchAcpSessionActivity,
              onPauseActivity: pauseAcpSessionActivity,
            })
          },
          runtime.id,
        )
        acpState.transportConn = null
        acpState.sdkApp = created.app
        acpState.sdkConn = created.connection
        acpState.sdkStream = created.streamHandle
      }
    }

    // _meta.parameterizedModelPicker=true（对齐 Zed 1.8.2-pre，根因见 zed-industries/zed#57571）：
    // cursor-agent 依此标记决定模型下发形状——声明后返回朴素模型值 + 独立 fast/thinking 配置项；
    // 不声明则只给爆炸开的 variant 串（改写即 Invalid params）。
    // session.configOptions.boolean 解锁按 boolean 门控下发选项的 Agent
    // （对齐参考实现；未知字段按标准应被其余 Agent 忽略）。
    // _meta 是 ACP 标准扩展点，未知字段应被其余 Agent 忽略（codex 等仅多收一个字段）。
    const activeAgent = getActiveAgentHandle()!
    const initResult = await sdkRequest(
      activeAgent,
      methods.agent.initialize,
      {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {
          auth: { terminal: true },
          fs: {
            readTextFile: true,
            writeTextFile: true,
          },
          terminal: true,
          elicitation: { form: {}, url: {} },
          plan: {},
          subagents: {},
          session: {
            configOptions: { boolean: {} },
            notices: {},
            compaction: {},
          },
          _meta: {
            parameterizedModelPicker: true,
            ...(acpState.dialect?.clientMetadata ?? {}),
          },
        },
        clientInfo: {
          name: 'montree',
          title: APP_TITLE,
          version: app.getVersion(),
        },
      },
    )

    initialized = true
    const negotiated =
      typeof initResult.protocolVersion === 'number' ? initResult.protocolVersion : PROTOCOL_VERSION
    if (currentAcpContext().closed || gen !== acpState.connectGeneration) {
      throw new Error('Agent 连接已失效')
    }
    if (negotiated !== PROTOCOL_VERSION) {
      // 协议对不上：该进程服务不了我们，杀掉避免温复用毒进程
      await disconnectAcpNow(`协议版本不兼容: Agent=${negotiated}`, { killProcess: true })
      return err({
        code: 'ACP_PROTOCOL_ERROR',
        message: `协议版本不兼容（需要 ${PROTOCOL_VERSION}，得到 ${negotiated}）`,
      })
    }

    acpState.cachedProtocolVersion = negotiated

    const agentInfo = initResult.agentInfo ?? undefined
    acpState.cachedAgentName = typeof agentInfo?.name === 'string' ? agentInfo.name : undefined
    acpState.cachedAgentVersion = typeof agentInfo?.version === 'string' ? agentInfo.version : undefined

    // 原生绑定确认（证据门）：版本未知/不在白名单 → 整体兼容，不冒充 native；
    // 版本记录到进程句柄（同进程内不变），审计 manifest 带最终模式。
    const versionCheck = isSupportedBridgeVersion(runtime.id, acpState.cachedAgentVersion)
    if (acpState.processHandle) {
      acpState.processHandle.bridgeVersion = acpState.cachedAgentVersion
    }
    acpState.connectionBinding = {
      eligible: nativeBinding.eligible,
      versionSupported: versionCheck.eligible,
      profileTag: nativeBinding.profileTag,
      profileHash: nativeBinding.profileHash,
      bridgeVersion: acpState.cachedAgentVersion,
      deferredBusy: bindingDeferredBusy,
      sessionMeta:versionCheck.eligible ? nativeBinding.sessionMeta : undefined,
    }
    logAcpDiagnostic('acp.binding.confirmed', describeBindingForLog({
      runtimeId: runtime.id,
      mode: 'compatibility',
      reason: bindingDeferredBusy
        ? 'rules-updated-deferred-busy'
        : (!nativeBinding.eligible
          ? nativeBinding.reason
          : (!versionCheck.eligible ? versionCheck.reason : undefined)),
      profileHash: nativeBinding.profileHash ?? undefined,
      bridgeVersion: acpState.cachedAgentVersion,
      rulesChars: nativeBinding.rulesChars,
    }))
    if (nativeBinding.profileHash) {
      // 审计 manifest（best-effort；userData 不可用如单测 mock 时跳过，绝不写相对路径）
      let userDataDir = ''
      try {
        userDataDir = app.getPath('userData') || ''
      } catch {
        userDataDir = ''
      }
      if (userDataDir) {
        void materializeBindingManifest(userDataDir, {
          profileHash: nativeBinding.profileHash,
          runtimeId: runtime.id,
          bridgeVersion: acpState.cachedAgentVersion,
          eligible: nativeBinding.eligible,
          versionSupported: versionCheck.eligible,
          rulesChars: nativeBinding.rulesChars,
          createdAt: new Date().toISOString(),
        })
      }
    }

    const caps = (initResult.agentCapabilities ?? {}) as unknown as Record<string, unknown>
    const authCaps = caps.auth && typeof caps.auth === 'object' ? (caps.auth as Record<string, unknown>) : null
    acpState.logoutSupported =
      authCaps?.logout === true ||
      (authCaps?.logout !== null && typeof authCaps?.logout === 'object' && !Array.isArray(authCaps?.logout))
    acpState.closeSessionSupported = hasSessionCapability(caps, 'close')
    acpState.loadSessionSupported = parseLoadSessionSupported(caps)
    acpState.resumeSessionSupported = parseResumeSessionSupported(caps)
    acpState.listSessionsSupported = hasSessionCapability(caps, 'list')
    acpState.deleteSessionSupported = hasSessionCapability(caps, 'delete')
    const narrowed = narrowAgentCapabilities(adapter.capabilities, caps)
    const rawSessionCaps =
      caps.sessionCapabilities && typeof caps.sessionCapabilities === 'object' && !Array.isArray(caps.sessionCapabilities)
        ? (caps.sessionCapabilities as Record<string, unknown>)
        : null
    const hasExtraSessionCap = (key: string): boolean => {
      const value = rawSessionCaps?.[key]
      return value === true || (value !== null && typeof value === 'object' && !Array.isArray(value))
    }
    acpState.setSessionTitleSupported = hasExtraSessionCap('title')
    acpState.archiveSessionSupported = hasExtraSessionCap('archive')
    const rawCompactCap = rawSessionCaps?.compact ?? rawSessionCaps?.compaction
    const compactInstructionsFromAgent = Boolean(
      rawCompactCap &&
        typeof rawCompactCap === 'object' &&
        !Array.isArray(rawCompactCap) &&
        ((rawCompactCap as Record<string, unknown>).instructions === true ||
          (rawCompactCap as Record<string, unknown>).customInstructions === true),
    )
    const rpcCompactionFromAgent = hasExtraSessionCap('compact') || hasExtraSessionCap('compaction')
    const rpcSteerFromAgent = hasExtraSessionCap('steer') || hasExtraSessionCap('steering')
    // 标准 ACP 进程（无自定义原生传输）仅当服务端显式声明 steer 能力时开放 inject，
    // 防止如 agy acp 等未实现 `session/steer` RPC 的 Agent 误露中途插话按钮导致 -32601。
    acpState.steeringMode =
      acpState.transportConn || rpcSteerFromAgent ? narrowed.steering : 'queue'
    acpState.rpcCompactionSupported = Boolean(acpState.transportConn) || rpcCompactionFromAgent
    acpState.compactionSupported =
      narrowed.compaction || rpcCompactionFromAgent
    acpState.compactionInstructionsSupported =
      narrowed.compactionInstructions || compactInstructionsFromAgent
    acpState.forkMode =
      narrowed.fork !== false
        ? narrowed.fork
        : hasExtraSessionCap('fork')
          ? 'checkpoint'
          : false
    acpState.rewindSupported = narrowed.rewind || hasExtraSessionCap('rewind')
    acpState.quotaSupported = Boolean(adapter.probeQuota)
    // 多模态图片能力裁决：服务端显式声明优先；未显式禁用时默认开启并自动检测大模型/多模态证据
    acpState.cachedPromptCapabilities = resolveAcpPromptCapabilities(caps, initResult, runtime)
    // 会话级 code mode（PTC）只认 initialize 的显式声明，不从运行时名推断。
    acpState.cachedAgentCapabilities = caps
    acpState.codeModeSupported = supportsCodeMode(caps)

    // stdio is mandatory in ACP; the window broker survives Agent reconnects.
    if (!acpState.montreeMcp) {
      acpState.montreeMcp = await startWindowMcpServer({ readSnapshot: handleSnapshotRequest })
    }
    logAcpDiagnostic('acp.mcp.configured', { runtime: runtime.id, transport: 'stdio' })

    // preflight/auth gate 一律走 adapter.probeAuth（防御性回落中性结果）；
    // authMethods 排序走 adapter.orderAuthMethods（可选）。
    let authMethods = parseAuthMethods(initResult.authMethods)
    authMethods = safeOrderAuthMethods(adapter, authMethods)

    const wslOpenCode = runtime.id === 'opencode' && isWslPath(cwd)
    // Ubuntu's OpenCode is the authority for its login state, not Windows credential files.
    const preflight = wslOpenCode
      ? { codexHome: '', hasCodexHome: false, hasAuthFile: false, hasApiKeyEnv: false, looksLoggedIn: false }
      : safeProbeAuth(adapter)
    logAcpDiagnostic('acp.auth.probe', { runtime: runtime.id, environment: isWslPath(cwd) ? 'wsl' : 'native', fileProbeEnvironment: wslOpenCode ? 'agent-direct' : 'native', looksLoggedIn: preflight.looksLoggedIn })
    let openedWithoutAuth: AcpConnectReadyResultWithCodeMode | null = null
    let directSessionError: AppError | undefined
    // keychain 化兜底：adapter 未声明 tryDirectSessionFirst 视为 false（防御性读取）。
    let tryDirectSessionFirst = false
    try {
      tryDirectSessionFirst =
        (adapter as { tryDirectSessionFirst?: unknown }).tryDirectSessionFirst === true
    } catch {
      tryDirectSessionFirst = false
    }
    const gate = await runConnectAuthGate(authMethods, preflight, {
      // 本地已有凭据（如 ~/.codex）时，一律优先直接建立会话（session/new）
      preferDirectSession: true,
      tryDirectSessionFirst,
      authenticate: async (methodId) => {
        const authAgent = getActiveAgentHandle()!
        await sdkRequest(authAgent, methods.agent.authenticate, {
          methodId,
        })
      },
      tryOpenSessionWithoutAuth: async () => {
        const direct = await openSessionAfterAuth(cwd, { keepAliveOnFailure: true, recovery })
        if (direct.ok) {
          openedWithoutAuth = direct.value
          return true
        }
        directSessionError = direct.error
        logAcpDiagnostic('acp.direct-session.failed', { code: direct.error.code, authRequired: direct.error.code === 'UNAUTHORIZED' })
        return false
      },
    })

    if (gate.outcome === 'needs_auth') {
      // The auth gate collapses every session error to needs_auth; preserve non-auth failures.
      if (directSessionError && directSessionError.code !== 'UNAUTHORIZED') {
        const failure = directSessionError
        await disconnectAcpNow(undefined, { killProcess: true })
        setStatus('error', failure.message)
        return err(failure)
      }
      acpState.cachedAuthMethods = gate.methods
      setStatus('awaiting_auth')
      return ok({
        phase: 'needs_auth',
        runtimeId: runtime.id,
        runtimeCommand: runtime.command,
        protocolVersion: negotiated,
        agentName: acpState.cachedAgentName,
        agentVersion: acpState.cachedAgentVersion,
        authMethods: gate.methods,
        loadSessionSupported: acpState.loadSessionSupported,
        resumeSessionSupported: acpState.resumeSessionSupported,
        promptCapabilities: acpState.cachedPromptCapabilities,
        codeModeSupported: acpState.codeModeSupported,
        logoutSupported: acpState.logoutSupported,
        listSessionsSupported: acpState.listSessionsSupported,
        deleteSessionSupported: acpState.deleteSessionSupported,
        steeringMode: acpState.steeringMode,
        compactionSupported: acpState.compactionSupported,
        compactionInstructionsSupported: acpState.compactionInstructionsSupported,
        forkMode: acpState.forkMode,
        rewindSupported: acpState.rewindSupported,
        quotaSupported: acpState.quotaSupported,
      })
    }

    if (gate.outcome === 'session_without_auth' && openedWithoutAuth) {
      return ok(openedWithoutAuth)
    }

    return await openSessionAfterAuth(cwd, { recovery })
  } catch (error) {
    if (gen !== acpState.connectGeneration) {
      return err({ code: 'ACP_PROTOCOL_ERROR', message: '连接已被更新的请求取代' })
    }
    if (warmHandle && !initialized && !currentAcpContext().closed) {
      logAcpDiagnostic('acp.connect.cold-retry', { runtime: runtime.id, reason: 'warm-handshake-failed' })
      await disconnectAcpNow(undefined, { killProcess: true, preserveStatus: true })
      setStatus('connecting', '正在重新连接…')
      return connectAcpAttempt(payload, gen, false)
    }
    // 连接失败自诊断（去窗口化）：进程已死且连接失败时，一律把 stderr 尾部
    // 拼进失败错误供 UI 显示，替代裸 `ACP connection closed`。
    // dsh 自解析依赖慢退曾因旧 3s 窗口漏归因，故慢退/长会话失败同样带尾；
    // 先快照再 disconnect（disconnect 会杀毒进程并清空句柄），
    // killProcess 路径不受影响。
    const failedHandle = acpState.processHandle
    const earlyDetail = getAcpEarlyExitStderrDetail(failedHandle)
    // 未知异常：进程状态不可信，杀掉避免下次复用毒进程
    await disconnectAcpNow(undefined, { killProcess: true })
    const finalError = formatAcpConnectFailure(error, runtime, failedHandle, earlyDetail)
    setStatus('error', finalError.message)
    return err(finalError)
  }
}

export async function authenticateAcp(payload: {
  methodId: string
  force?: boolean
}): Promise<Result<AcpConnectReadyResultWithCodeMode, AppError>> {
  const a = requireAgent(true)
  if (!a.ok) return err(a.error)
  const cwd = resolveAgentCwd(acpState.workspaceRoot).cwd

  const matchedMethod = acpState.cachedAuthMethods.find((m) => m.id === payload.methodId)
  // ACP v1 AuthMethodTerminal 规范：客户端在内置终端运行 agent 登录程序，
  // 登录成功后直接建会话，不得把 terminal 类型 methodId 传入 `authenticate` RPC。
  if (matchedMethod?.type === 'terminal') {
    console.info('[acp] 终端交互认证已完成，按 ACP v1 规范跳过 authenticate RPC 直接建立会话')
    return await openSessionAfterAuth(cwd)
  }

  const adapter = safeGetAdapter(acpState.runtimeId ?? '')
  // 认证守门员逻辑：官方 ACP 收到 authenticate 请求时无脑拉起系统浏览器；
  // 若本地已持有有效 Token，直接复用已有凭据建立会话，杜绝弹出系统浏览器
  if (safeCanSkipInteractiveAuth(adapter, payload.methodId, payload.force)) {
    console.info('[acp] 认证守门员生效：本地凭据已就绪，跳过交互式 authenticate，直接建立会话')
    return await openSessionAfterAuth(cwd)
  }

  try {
    await sdkRequest(a.value, methods.agent.authenticate, {
      methodId: payload.methodId,
    })
    return await openSessionAfterAuth(cwd)
  } catch (error) {
    return err(toProtocolError(error, '认证失败'))
  }
}

export async function logoutAcp(): Promise<Result<void, AppError>> {
  const a = requireAgent(true)
  if (!a.ok) return err(a.error)
  if (!acpState.logoutSupported) {
    return err({ code: 'NOT_SUPPORTED', message: '当前 Agent 未声明 logout 能力，请在对应 CLI 退出登录' })
  }
  try {
    await sdkRequest(a.value, methods.agent.logout, {})
  } catch (error) {
    const rpcCode = typeof (error as { code?: unknown })?.code === 'number' ? (error as { code: number }).code : undefined
    if (rpcCode === -32601) {
      return err({ code: 'NOT_SUPPORTED', message: '当前 Agent 未实现 logout 方法' })
    }
    return err(toProtocolError(error, '退出登录失败'))
  }
  await disconnectAcp('已退出登录', { killProcess: true })
  return ok(undefined)
}

/**
 * 同步摘桥接（幂等、永不抛）：unpipe + destroy 垫层 PassThrough。
 * App 退出时必须在进程 kill（先 `child.stdin.end()`）之前同步调用——
 * 否则排队的 SDK 收尾写入经 pipe 直达已 end 的 stdin，
 * 抛 ERR_STREAM_WRITE_AFTER_END（主进程 Uncaught Exception 弹窗，关应用必现）。
 */
export function detachSdkStreamNow(): void {
  try {
    acpState.transportConn?.close()
  } catch {
    // 退出/竞态路径：忽略一切
  }
  acpState.transportConn = null
  try {
    acpState.managedTransportProcess?.kill()
  } catch {
    // 退出/竞态路径：忽略一切
  }
  acpState.managedTransportProcess = null
  try {
    acpState.sdkStream?.dispose()
  } catch {
    // 退出/竞态路径：忽略一切
  }
  acpState.sdkStream = null
}

export function disconnectAcp(
  reason?: string,
  opts?: { killProcess?: boolean },
): Promise<Result<void, AppError>> {
  cancelElicitations()
  // 立即取消在途连接；实际清理排在它之后，避免拆掉下一条新连接。
  ++acpState.connectGeneration
  cancelMcpRecovery()
  pendingConnections.delete(currentAcpContext())
  if (!acpState.closeSessionSupported || acpState.status === 'connecting') {
    closeActiveConnectionNow()
  }
  return enqueueConnection(() => disconnectAcpNow(reason, opts))
}

async function disconnectAcpNow(
  reason?: string,
  opts?: { killProcess?: boolean; preserveStatus?: boolean },
): Promise<Result<void, AppError>> {
  cancelElicitations()
  const activeAgent = getActiveAgentHandle()
  const hadCustomTransport = Boolean(acpState.transportConn)
  if (acpState.closeSessionSupported && activeAgent) {
    const ids = acpState.ownedSessionIds.get(acpState.runtimeId ?? '') ?? new Set<string>()
    for (const id of ids) releaseAcpSessionTerminals(id)
    if (typeof (activeAgent as AgentRpcEndpoint).closeSessions === 'function') {
      await (activeAgent as AgentRpcEndpoint).closeSessions(ids)
    } else {
      await closeAcpSessions(activeAgent as ClientContext, ids)
    }
  }
  releaseAllAcpTerminals()

  // SDK / 原生传输长驻连接关闭：在途请求一并取消（无待决 Map，直返 bridge 结果）
  closeActiveConnectionNow()
  acpState.transportConn = null
  acpState.sdkConn = null
  acpState.sdkApp = null

  // 摘桥接：只吃掉垫层，保住温进程 stdio 给下次复用
  detachSdkStreamNow()

  if (acpState.managedTransportProcess) {
    try {
      acpState.managedTransportProcess.kill()
    } catch {
      // 忽略清理异常
    }
    acpState.managedTransportProcess = null
  }

  if (acpState.processHandle) {
    // 已死句柄与自定义原生传输一律回收；存活温进程默认保温（killProcess=false），下次同 runtime
    // 连接直接复用，省掉冷启动。只有明确可疑或 App 退出时才整树杀掉。
    if (opts?.killProcess || hadCustomTransport || !isSpawnedAcpProcessAlive(acpState.processHandle)) {
      if (acpState.exitWatch?.handle === acpState.processHandle) {
        acpState.processHandle.child.off('exit', acpState.exitWatch.listener)
        acpState.exitWatch = null
      }
      acpState.processHandle.kill()
      acpState.processHandle = null
    }
  }

  logAcpDiagnostic('acp.disconnected', { killProcess: opts?.killProcess === true })

  acpState.sessionId = null
  acpState.runtimeId = null
  acpState.workspaceRoot = null
  acpState.dialect = null
  acpState.configOptions = []
  acpState.sessionModes = null
  acpState.availableCommands = []
  acpState.activePromptSessionId = null
  acpState.activePromptSessions.clear()
  acpState.pendingPermissions.clear()
  acpState.lastPromptMode = 'compatibility'
  acpState.lastPromptModeReason = undefined
  acpState.lastModelCatalog = undefined
  acpState.rawModelVariantsBySession.clear()
  acpState.lastContextWindowSizeBySession.clear()
  acpState.lastStreamContextUsageBySession.clear()
  acpState.lastCompactionNoticeAtBySession.clear()
  acpState.closeSessionSupported = false
  acpState.loadSessionSupported = false
  acpState.resumeSessionSupported = false
  acpState.logoutSupported = false
  acpState.listSessionsSupported = false
  acpState.deleteSessionSupported = false
  acpState.setSessionTitleSupported = false
  acpState.archiveSessionSupported = false
  acpState.steeringMode = 'queue'
  acpState.compactionSupported = false
  acpState.rpcCompactionSupported = false
  acpState.compactionInstructionsSupported = false
  acpState.forkMode = false
  acpState.rewindSupported = false
  acpState.quotaSupported = false
  acpState.quotaCache.clear()
  acpState.promptActivityTrackers.clear()
  acpState.cachedPromptCapabilities = {}
  acpState.codeModeSupported = false
  acpState.pendingCodeMode = false
  acpState.cachedAgentCapabilities = null
  acpState.pendingResumeSessionId = null
  acpState.pendingHasLocalHistory = null
  acpState.suppressSessionUpdates = false
  disarmSuppressSettle()
  acpState.cachedAgentName = undefined
  acpState.cachedAgentVersion = undefined
  acpState.cachedAuthMethods = []
  acpState.connectionBinding = null
  if (!opts?.preserveStatus) setStatus('disconnected', reason)
  return ok(undefined)
}

/** 每个连接一份（审批卡回到发起命令的窗口）；信任清单落盘共享 */
function getTerminalApprovalPolicy(
  requester: (sessionId: string | undefined, params: import('@agentclientprotocol/sdk').RequestPermissionRequest) => Promise<import('@yitom/contracts').AcpPermissionOutcome>,
): TerminalApprovalPolicy {
  const dir = app.getPath('userData')
  return new TerminalApprovalPolicy({
    trustFile: joinPath(dir, 'agent-terminal-trust.json'),
    auditFile: joinPath(dir, 'logs', 'agent-terminal-audit.jsonl'),
    requestPermission: requester,
  })
}
