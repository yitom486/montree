import type { AppError } from '@montree/contracts'
import { err, ok, type Result } from '@montree/contracts'
import type {
  AcpAuthMethod,
  AcpAuthPreflightResult,
  AcpPermissionOutcome,
  AcpSessionUpdateEvent,
} from '@yitom/contracts'
import type {
  MontreeSnapshotArgs,
  MontreeSnapshotResource,
} from '@montree/contracts'
import type { AcpAgentHandle } from './sdk-client'
import { normalizePromptResponseUsage, type AcpSessionEvent } from '@yitom/acp-client'
import { getAcpRuntimeAdapter } from './runtimes'
import { currentAcpContext } from './acp-context'
import { currentSnapshotCallOptions } from './mcp/snapshot-call-context'
import { mapSpawnErrorToAppError } from '../bun-runtime'
import { parseSessionConfigOptions } from './config-options'
import { logAcpDiagnostic } from './mcp/diagnostics'
import {
  acpState,
  broadcastSettleComplete,
  disarmSuppressSettle,
  getAcpSessionJournal,
  nextWindowPermissionRequestId,
  nextWindowSnapshotRequestId,
  slideSuppressSettle,
  touchAcpSessionActivity,
  type AcpPermissionBridge,
  type AcpSnapshotBridge,
} from './acp-state'
import type { AcpAvailableCommandItem } from '../../../contracts/acp'

/** 非 codex-acp 运行时的中性 preflight：无本地登录痕迹 → gate 走协议 authMethods 弹向导 */
const NEUTRAL_AUTH_PREFLIGHT: AcpAuthPreflightResult = {
  codexHome: '',
  hasCodexHome: false,
  hasAuthFile: false,
  hasApiKeyEnv: false,
  looksLoggedIn: false,
}

export function toProtocolError(error: unknown, fallback: string): AppError {
  return mapSpawnErrorToAppError(error, fallback)
}

export function requireAgent(allowAuthPhase = false): Result<AcpAgentHandle, AppError> {
  const activeAgent: AcpAgentHandle | null =
    acpState.transportConn?.endpoint ?? acpState.sdkConn?.agent ?? null
  if (currentAcpContext().closed || !activeAgent) {
    return err({ code: 'ACP_NOT_CONNECTED', message: 'ACP Agent 未连接' })
  }
  if (acpState.status === 'connected') return ok(activeAgent)
  if (allowAuthPhase && (acpState.status === 'connecting' || acpState.status === 'awaiting_auth')) {
    return ok(activeAgent)
  }
  return err({ code: 'ACP_NOT_CONNECTED', message: 'ACP Agent 未连接' })
}

export function parseAuthMethods(raw: unknown): AcpAuthMethod[] {
  if (!Array.isArray(raw)) return []
  const parsed: AcpAuthMethod[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    if (typeof row.id !== 'string' || !row.id) continue
    const args = Array.isArray(row.args)
      ? row.args.filter((value): value is string => typeof value === 'string')
      : undefined
    const env: Record<string, string> = {}
    if (row.env && typeof row.env === 'object' && !Array.isArray(row.env)) {
      for (const [k, v] of Object.entries(row.env as Record<string, unknown>)) {
        if (typeof v === 'string') env[k] = v
      }
    }
    parsed.push({
      id: row.id,
      name: typeof row.name === 'string' ? row.name : row.id,
      description: typeof row.description === 'string' ? row.description : undefined,
      type: typeof row.type === 'string' ? row.type : undefined,
      ...(args && args.length > 0 ? { args } : {}),
      ...(Object.keys(env).length > 0 ? { env } : {}),
    })
  }
  return parsed
}

/** 防御性取 adapter：`getAcpRuntimeAdapter(id)` 为准，异常时回落中性空 adapter。 */
export function safeGetAdapter(runtimeId: string) {
  try {
    return getAcpRuntimeAdapter(runtimeId)
  } catch (error) {
    console.warn('[acp] getAcpRuntimeAdapter 异常，回落中性 adapter', runtimeId, error)
    return getAcpRuntimeAdapter('__unknown__')
  }
}

export function safeProbeAuth(adapter: ReturnType<typeof getAcpRuntimeAdapter>): AcpAuthPreflightResult {
  try {
    const probed = adapter.probeAuth()
    if (probed && typeof probed === 'object') return probed
  } catch (error) {
    console.warn('[acp] probeAuth 异常，回落中性 preflight', error)
  }
  return { ...NEUTRAL_AUTH_PREFLIGHT }
}

export function safeOrderAuthMethods(
  adapter: ReturnType<typeof getAcpRuntimeAdapter>,
  methodsList: AcpAuthMethod[],
): AcpAuthMethod[] {
  if (!adapter.orderAuthMethods) return methodsList
  try {
    return adapter.orderAuthMethods(methodsList)
  } catch (error) {
    console.warn('[acp] orderAuthMethods 异常，保持原始顺序', error)
    return methodsList
  }
}

export function safeCanSkipInteractiveAuth(
  adapter: ReturnType<typeof getAcpRuntimeAdapter>,
  methodId: string,
  force?: boolean,
): boolean {
  if (!adapter.canSkipInteractiveAuth) return false
  try {
    return adapter.canSkipInteractiveAuth(methodId, force) === true
  } catch (error) {
    console.warn('[acp] canSkipInteractiveAuth 异常，走交互式认证', error)
    return false
  }
}

export function setAcpPermissionBridge(bridge: AcpPermissionBridge | null): void {
  acpState.permissionBridge = bridge
}

export function setAcpSnapshotBridge(bridge: AcpSnapshotBridge | null): void {
  acpState.snapshotBridge = bridge
}

/** 全自动审批模式：从协议选项中挑选允许项（优先 allow_once，退回 allow_always 或首个含 allow 的选项）。 */
export function pickAutoApproveOptionId(rawOptions: unknown): string | null {
  if (!Array.isArray(rawOptions)) return null
  const normalized: Array<{ optionId: string; kind: string }> = []
  for (const item of rawOptions) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const optionId =
      typeof rec.optionId === 'string' && rec.optionId.trim()
        ? rec.optionId.trim()
        : typeof rec.id === 'string' && rec.id.trim()
          ? rec.id.trim()
          : ''
    if (!optionId) continue
    const kind = typeof rec.kind === 'string' ? rec.kind.trim().toLowerCase() : ''
    normalized.push({ optionId, kind })
  }
  return (
    normalized.find((o) => o.kind === 'allow_once')?.optionId ??
    normalized.find((o) => o.kind === 'allow_always')?.optionId ??
    normalized.find((o) => o.kind.includes('allow'))?.optionId ??
    null
  )
}

export async function handlePermissionRequest(
  permSessionId: string | undefined,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<AcpPermissionOutcome> {
  if (signal?.aborted) return { outcome: 'cancelled' }
  if (acpState.autoApproveAllTools) {
    const optionId = pickAutoApproveOptionId(params.options)
    if (optionId) {
      const toolCall =
        params.toolCall && typeof params.toolCall === 'object' && !Array.isArray(params.toolCall)
          ? (params.toolCall as Record<string, unknown>)
          : undefined
      logAcpDiagnostic('acp.permission.auto-approved', {
        sessionId: permSessionId ?? acpState.sessionId ?? undefined,
        optionId,
        tool: typeof toolCall?.title === 'string' ? toolCall.title : undefined,
      })
      return { outcome: 'selected', optionId }
    }
  }
  console.info('[acp] handlePermissionRequest', {
    hasBridge: Boolean(acpState.permissionBridge),
    optionCount: Array.isArray(params.options) ? params.options.length : 0,
  })
  if (!acpState.permissionBridge) {
    // 无 bridge 时直接 cancelled，禁静默 allow
    console.warn('[acp] permissionBridge 不可用，直接 cancelled（禁静默 allow）')
    return { outcome: 'cancelled' }
  }

  const requestId = nextWindowPermissionRequestId()
  const sid = permSessionId?.trim() ? permSessionId : (acpState.sessionId ?? undefined)
  const runtimeId = acpState.runtimeId ?? currentAcpContext().runtimeId ?? ''
  const toolCall =
    params.toolCall && typeof params.toolCall === 'object' && !Array.isArray(params.toolCall)
      ? (params.toolCall as Record<string, unknown>)
      : undefined
  const summary =
    typeof toolCall?.title === 'string' && toolCall.title.trim()
      ? toolCall.title.trim()
      : '工具调用'
  acpState.lastActiveAt = Date.now()
  if (runtimeId) {
    acpState.pendingPermissions.set(requestId, {
      requestId,
      runtimeId,
      ...(sid ? { sessionId: sid } : {}),
      summary,
      ...(toolCall ? { toolCall } : {}),
      options: params.options,
    })
    if (sid) {
      getAcpSessionJournal().setRunState(runtimeId, sid, 'awaiting_permission')
    }
  }
  try {
    const outcome = await acpState.permissionBridge({ requestId, sessionId: sid, params, signal })
    console.info('[acp] permissionBridge 返回', { requestId, outcome })
    return signal?.aborted ? { outcome: 'cancelled' } : outcome
  } catch (error) {
    console.error('[acp] permissionBridge 异常，cancelled', error)
    return { outcome: 'cancelled' }
  } finally {
    acpState.pendingPermissions.delete(requestId)
    acpState.lastActiveAt = Date.now()
    if (runtimeId && sid) {
      const stillPrompting =
        acpState.activePromptSessionId === sid || acpState.activePromptSessions.has(sid)
      getAcpSessionJournal().setRunState(
        runtimeId,
        sid,
        stillPrompting ? 'running' : 'idle',
      )
    }
  }
}

/** DEV 诊断：回放压制去向（验证定居窗口是否生效；生产静默） */
function devLogSettleDrop(params: Record<string, unknown>, window: string): void {
  if (process.env.NODE_ENV === 'production') return
  const update =
    params.update && typeof params.update === 'object'
      ? (params.update as Record<string, unknown>)
      : undefined
  console.info('[acp:settle] update dropped', {
    window,
    kind: typeof update?.sessionUpdate === 'string' ? update.sessionUpdate : '?',
    sessionId: typeof params.sessionId === 'string' ? params.sessionId.slice(0, 8) : '?',
  })
}

export function emitSessionUpdate(params: Record<string, unknown>): void {
  const now = Date.now()
  // 请求期压制：只丢弃不滑动，arm 由连接编排在 load 恢复成功后执行
  if (acpState.suppressSessionUpdates) {
    devLogSettleDrop(params, 'request-window')
    return
  }
  if (acpState.suppressSettleUntil > now) {
    // 定居窗口内命中：顺延窗口；非空线程丢弃回放，空线程（monitorOnly）放行重建
    slideSuppressSettle(now)
    if (!acpState.suppressSettleMonitorOnly) {
      devLogSettleDrop(params, 'settle-window')
      return
    }
    forwardSessionUpdate(params, true)
    return
  } else if (acpState.suppressSettleUntil !== 0) {
    // 定居窗口过期：本条真实更新先放行，随后广播收尾（冻结漏网的 streaming 残留，不等 prompt）
    disarmSuppressSettle()
    forwardSessionUpdate(params, false)
    broadcastSettleComplete()
    return
  }
  forwardSessionUpdate(params, false)
}

function syncMainStateFromUpdate(sid: string, update: Record<string, unknown>): void {
  const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
  if (
    (kind === 'config_option_update' || kind === 'config_options_update') &&
    Array.isArray(update.configOptions)
  ) {
    const parsed = parseSessionConfigOptions(update.configOptions, {
      sessionId: sid || undefined,
      dialect: acpState.dialect,
    })
    if (parsed.length > 0) {
      acpState.configOptions = parsed
    }
    return
  }
  if (kind === 'current_mode_update' && typeof update.currentModeId === 'string' && update.currentModeId.trim()) {
    const modeId = update.currentModeId.trim()
    if (acpState.sessionModes) {
      acpState.sessionModes = { ...acpState.sessionModes, currentModeId: modeId }
    }
    return
  }
  if (kind === 'available_commands_update' && Array.isArray(update.availableCommands)) {
    const seen = new Set<string>()
    const parsed: AcpAvailableCommandItem[] = []
    for (const item of update.availableCommands) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const name = typeof rec.name === 'string' ? rec.name.trim() : ''
      if (!name || seen.has(name)) continue
      seen.add(name)
      const description = typeof rec.description === 'string' ? rec.description : ''
      const inputObj = rec.input && typeof rec.input === 'object' ? (rec.input as Record<string, unknown>) : null
      const hint = inputObj && typeof inputObj.hint === 'string' ? inputObj.hint : null
      parsed.push({
        name,
        description,
        ...(hint !== null ? { input: { hint } } : {}),
      })
    }
    acpState.availableCommands = parsed
  }
}

function broadcastSessionUpdate(sid: string, update: Record<string, unknown>): void {
  acpState.lastActiveAt = Date.now()
  syncMainStateFromUpdate(sid, update)
  const runtimeId = acpState.runtimeId ?? currentAcpContext().runtimeId ?? undefined
  let seq: number | undefined
  if (runtimeId && sid) {
    const recorded = getAcpSessionJournal().append(runtimeId, sid, update)
    seq = recorded.seq
  }
  const event: AcpSessionUpdateEvent & { runtimeId?: string; seq?: number } = {
    sessionId: sid,
    ...(runtimeId ? { runtimeId } : {}),
    ...(seq !== undefined ? { seq } : {}),
    update,
  }
  for (const listener of acpState.sessionUpdateListeners) {
    try {
      listener(event)
    } catch (error) {
      console.error('[acp] session update listener error', error)
    }
  }
}

function formatCompactTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000
    return `${Number(m.toFixed(m >= 10 ? 1 : 2))}M`
  }
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : `${Math.round(tokens)}`
}

function isCompactionProviderNotice(kind: unknown, message: string): boolean {
  if (kind === 'compaction') return true
  return /^(?:context compaction (?:started|completed|failed)|compacting conversation context)/i.test(
    message.trim(),
  )
}

function compactionUpdateFromNotice(
  message: string,
  detail?: string,
): Record<string, unknown> {
  const combined = detail ? `${message} (${detail})` : message
  const lower = combined.toLowerCase()
  const isFailed = /fail|error|失败|错误/.test(lower)
  const isCompleted = !isFailed && /complet|done|finish|boundar|完成|已压缩/.test(lower)
  return {
    sessionUpdate: 'compaction_update',
    compactionId: `notice-compact-${Date.now()}`,
    status: isFailed ? 'failed' : isCompleted ? 'completed' : 'in_progress',
    ...(isFailed ? { error: combined } : isCompleted ? { summaryText: combined } : {}),
  }
}

/** 校验缓存 token 是否符合单次调用窗口口径：非负有限且不得大于当前单次上下文已用值（排除多步累计值）。 */
function sanitizeSingleCallCacheTokens(raw: number | undefined, used: number): number | undefined {
  if (raw === undefined || !Number.isFinite(raw) || raw < 0) return undefined
  if (used > 0 && raw > used) return undefined
  return raw
}

function contextUsageEventToUpdate(
  sid: string,
  event: Extract<AcpSessionEvent, { type: 'context_usage' }>,
  preservedStreamUsage?: {
    used: number
    size: number
    cachedReadTokens?: number
    cachedWriteTokens?: number
  },
  options?: { fromPromptResponse?: boolean },
): Record<string, unknown> | null {
  const fallbackUsed =
    event.usedTokens ??
    (event.inputTokens !== undefined || event.outputTokens !== undefined
      ? (event.inputTokens ?? 0) + (event.outputTokens ?? 0)
      : undefined)
  // 若本会话已收到服务端实时流式 `usage_update`（代表真实当前上下文窗口水位），
  // PromptResponse.usage 的多步累计 totalTokens 绝不能覆写 `used`，仅保留单次窗口口径。
  const hasPreservedWindow =
    preservedStreamUsage !== undefined &&
    Number.isFinite(preservedStreamUsage.used) &&
    preservedStreamUsage.used >= 0 &&
    Number.isFinite(preservedStreamUsage.size) &&
    preservedStreamUsage.size > 0
  const used = hasPreservedWindow ? preservedStreamUsage.used : fallbackUsed
  if (used === undefined || !Number.isFinite(used)) return null
  const size = hasPreservedWindow
    ? preservedStreamUsage.size
    : (event.maxTokens ?? acpState.lastContextWindowSizeBySession.get(sid) ?? 0)
  // 兜底防护：来自 PromptResponse.usage 且尚未拿到流式窗口水位时，若累计 totalTokens 已明显超过
  // 已知上下文上限，说明这是多工具循环的整轮累计计费口径而非当前窗口占用，不得写入假爆红水位。
  if (options?.fromPromptResponse && !hasPreservedWindow && size > 0 && used > size) {
    return null
  }
  // 缓存命中统一按单次请求口径：
  // 1. PromptResponse.usage 多步累加（fallbackUsed 明显大于流式单次窗口 used）时，
  //    绝不用累加缓存覆写流式单次值，也不透传失真的累加缓存数；
  // 2. 任意来源若 cachedRead/cachedWrite > used（单次请求数学上不可能），一律过滤。
  const isCumulativePromptResponse =
    options?.fromPromptResponse === true &&
    hasPreservedWindow &&
    fallbackUsed !== undefined &&
    Number.isFinite(fallbackUsed) &&
    used > 0 &&
    fallbackUsed > used * 1.15
  const resolvedCachedRead = options?.fromPromptResponse
    ? preservedStreamUsage?.cachedReadTokens !== undefined
      ? preservedStreamUsage.cachedReadTokens
      : isCumulativePromptResponse
        ? undefined
        : sanitizeSingleCallCacheTokens(event.cachedReadTokens, used)
    : sanitizeSingleCallCacheTokens(event.cachedReadTokens, used)
  const resolvedCachedWrite = options?.fromPromptResponse
    ? preservedStreamUsage?.cachedWriteTokens !== undefined
      ? preservedStreamUsage.cachedWriteTokens
      : isCumulativePromptResponse
        ? undefined
        : sanitizeSingleCallCacheTokens(event.cachedWriteTokens, used)
    : sanitizeSingleCallCacheTokens(event.cachedWriteTokens, used)
  const meta: Record<string, unknown> = {
    ...(options?.fromPromptResponse && fallbackUsed !== undefined && Number.isFinite(fallbackUsed)
      ? { turnTotalTokens: fallbackUsed }
      : {}),
    ...(event.promptTokens !== undefined ? { promptTokens: event.promptTokens } : {}),
    ...(event.inputTokens !== undefined ? { inputTokens: event.inputTokens } : {}),
    ...(event.outputTokens !== undefined ? { outputTokens: event.outputTokens } : {}),
    ...(resolvedCachedRead !== undefined ? { cachedReadTokens: resolvedCachedRead } : {}),
    ...(resolvedCachedWrite !== undefined ? { cachedWriteTokens: resolvedCachedWrite } : {}),
  }
  return {
    sessionUpdate: 'usage_update',
    used,
    size,
    ...(event.costUsd !== undefined ? { cost: { amount: event.costUsd, currency: 'USD' } } : {}),
    ...(resolvedCachedRead !== undefined ? { cachedReadTokens: resolvedCachedRead } : {}),
    ...(resolvedCachedWrite !== undefined ? { cachedWriteTokens: resolvedCachedWrite } : {}),
    ...(Object.keys(meta).length > 0 ? { _meta: meta } : {}),
  }
}

function sessionEventToUpdate(sid: string, event: AcpSessionEvent): Record<string, unknown> | null {
  switch (event.type) {
    case 'provider_notice':
      logAcpDiagnostic('acp.dialect.provider-notice', { sessionId: sid, kind: event.kind })
      return {
        sessionUpdate: 'provider_notice',
        kind: event.kind,
        message: event.message,
        ...(event.detail !== undefined ? { detail: event.detail } : {}),
        ...(event.resetsAt !== undefined ? { resetsAt: event.resetsAt } : {}),
      }
    case 'context_usage':
      return contextUsageEventToUpdate(sid, event)
    case 'plan_proposed':
      return {
        sessionUpdate: 'plan_proposed',
        ...(event.text !== undefined ? { text: event.text } : {}),
      }
    case 'thread_goal':
      return {
        sessionUpdate: 'thread_goal',
        state: event.state,
        ...(event.goal !== undefined ? { goal: event.goal } : {}),
      }
    case 'subagent_update':
      return {
        sessionUpdate: 'subagent_update',
        agentId: event.agentId,
        ...(event.state !== undefined ? { state: event.state } : {}),
        ...(event.label !== undefined ? { label: event.label } : {}),
        ...(event.summary !== undefined ? { summary: event.summary } : {}),
        ...(event.error !== undefined ? { error: event.error } : {}),
        ...(event.parentAgentId !== undefined ? { parentAgentId: event.parentAgentId } : {}),
        ...(event.childUpdate !== undefined ? { childUpdate: event.childUpdate } : {}),
        ...(event.started !== undefined ? { started: event.started } : {}),
        ...(event.tokens !== undefined ? { tokens: event.tokens } : {}),
      }
    case 'message_delta':
      return {
        sessionUpdate:
          event.role === 'user'
            ? 'user_message_chunk'
            : event.role === 'thought'
              ? 'agent_thought_chunk'
              : 'agent_message_chunk',
        content: event.content,
      }
    case 'tool_call':
      return {
        sessionUpdate: event.phase === 'created' ? 'tool_call' : 'tool_call_update',
        toolCallId: event.toolCallId,
        ...(event.status !== undefined ? { status: event.status } : {}),
        ...(event.title !== undefined ? { title: event.title } : {}),
      }
    case 'config_options':
      return {
        sessionUpdate: 'config_option_update',
        configOptions: event.options,
      }
    default:
      return null
  }
}

function forwardSessionUpdate(
  params: Record<string, unknown>,
  isReplay: boolean,
  source: 'stream' | 'prompt-response' = 'stream',
): void {
  const sid =
    typeof params.sessionId === 'string' && params.sessionId.trim()
      ? params.sessionId.trim()
      : (acpState.activePromptSessionId ?? acpState.sessionId ?? '')
  let update: Record<string, unknown> =
    params.update && typeof params.update === 'object'
      ? (params.update as Record<string, unknown>)
      : params

  try {
    acpState.quotaCache.observe({ sessionId: sid, update }, acpState.runtimeId ?? 'unknown')
  } catch {
    // 非配额文本忽略异常，不阻断流式更新
  }

  const dialect = acpState.dialect
  if (
    dialect?.normalizeToolCallUpdate &&
    (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')
  ) {
    try {
      const normalized = dialect.normalizeToolCallUpdate(update)
      if (normalized && normalized !== update) update = normalized
    } catch (error) {
      console.warn('[acp] dialect normalizeToolCallUpdate failed', error)
    }
  }

  if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
    const hydrated = acpState.presentResultCache.hydrateToolCallUpdate(update)
    if (hydrated.hydrated) {
      update = hydrated.update
      logAcpDiagnostic('acp.present.hydrated', hydrated.hydrated)
    }
  }

  if (update.sessionUpdate === 'context_usage') {
    const maxTokens =
      typeof update.maxTokens === 'number' && Number.isFinite(update.maxTokens) && update.maxTokens > 0
        ? update.maxTokens
        : undefined
    if (maxTokens !== undefined && sid) {
      acpState.lastContextWindowSizeBySession.set(sid, maxTokens)
    }
    const converted = contextUsageEventToUpdate(sid, {
      type: 'context_usage',
      sessionId: sid,
      raw: update,
      ...(typeof update.usedTokens === 'number' && Number.isFinite(update.usedTokens) ? { usedTokens: update.usedTokens } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(typeof update.promptTokens === 'number' && Number.isFinite(update.promptTokens) ? { promptTokens: update.promptTokens } : {}),
      ...(typeof update.inputTokens === 'number' && Number.isFinite(update.inputTokens) ? { inputTokens: update.inputTokens } : {}),
      ...(typeof update.outputTokens === 'number' && Number.isFinite(update.outputTokens) ? { outputTokens: update.outputTokens } : {}),
      ...(typeof update.cachedReadTokens === 'number' && Number.isFinite(update.cachedReadTokens) ? { cachedReadTokens: update.cachedReadTokens } : {}),
      ...(typeof update.cachedWriteTokens === 'number' && Number.isFinite(update.cachedWriteTokens) ? { cachedWriteTokens: update.cachedWriteTokens } : {}),
      ...(typeof update.costUsd === 'number' && Number.isFinite(update.costUsd) ? { costUsd: update.costUsd } : {}),
    })
    if (converted) update = converted
  }

  let syntheticCompactionUpdate: Record<string, unknown> | null = null
  if (update.sessionUpdate === 'compaction_update' && sid) {
    acpState.lastCompactionNoticeAtBySession.set(sid, Date.now())
  }
  if (
    update.sessionUpdate === 'provider_notice' &&
    typeof update.message === 'string' &&
    isCompactionProviderNotice(update.kind, update.message) &&
    sid
  ) {
    acpState.lastCompactionNoticeAtBySession.set(sid, Date.now())
    syntheticCompactionUpdate = compactionUpdateFromNotice(
      update.message,
      typeof update.detail === 'string' ? update.detail : undefined,
    )
  }

  if (update.sessionUpdate === 'usage_update') {
    const reportedSize =
      typeof update.size === 'number' && Number.isFinite(update.size) && update.size > 0
        ? update.size
        : undefined
    const reportedUsed =
      typeof update.used === 'number' && Number.isFinite(update.used) && update.used >= 0
        ? update.used
        : undefined
    if (reportedSize !== undefined && sid) {
      acpState.lastContextWindowSizeBySession.set(sid, reportedSize)
    }
    const existingMeta =
      update._meta && typeof update._meta === 'object' && !Array.isArray(update._meta)
        ? (update._meta as Record<string, unknown>)
        : {}
    const rawCachedRead =
      typeof update.cachedReadTokens === 'number' && Number.isFinite(update.cachedReadTokens)
        ? update.cachedReadTokens
        : typeof existingMeta.cachedReadTokens === 'number' && Number.isFinite(existingMeta.cachedReadTokens)
          ? existingMeta.cachedReadTokens
          : undefined
    const rawCachedWrite =
      typeof update.cachedWriteTokens === 'number' && Number.isFinite(update.cachedWriteTokens)
        ? update.cachedWriteTokens
        : typeof existingMeta.cachedWriteTokens === 'number' && Number.isFinite(existingMeta.cachedWriteTokens)
          ? existingMeta.cachedWriteTokens
          : undefined
    const cachedRead =
      reportedUsed !== undefined
        ? sanitizeSingleCallCacheTokens(rawCachedRead, reportedUsed)
        : rawCachedRead
    const cachedWrite =
      reportedUsed !== undefined
        ? sanitizeSingleCallCacheTokens(rawCachedWrite, reportedUsed)
        : rawCachedWrite
    if (source === 'stream' && reportedUsed !== undefined && sid) {
      const prev = acpState.lastStreamContextUsageBySession.get(sid)
      const effectiveSize = reportedSize ?? prev?.size ?? acpState.lastContextWindowSizeBySession.get(sid) ?? 0
      // 静默自动压缩感知（如 Antigravity 后台触发压缩只推 usage_update 骤降而不发 compaction_update）：
      // 当原上下文 ≥ 32k 且单次骤降 ≥ 35%（至少减少 20k tokens）且近期未播报压缩态时，补发标准 compaction_update。
      if (
        !isReplay &&
        prev &&
        prev.used >= 32_000 &&
        reportedUsed > 0 &&
        reportedUsed <= prev.used * 0.65 &&
        prev.used - reportedUsed >= 20_000
      ) {
        const lastNoticeAt = acpState.lastCompactionNoticeAtBySession.get(sid) ?? 0
        if (Date.now() - lastNoticeAt > 15_000) {
          acpState.lastCompactionNoticeAtBySession.set(sid, Date.now())
          syntheticCompactionUpdate = {
            sessionUpdate: 'compaction_update',
            compactionId: `auto-compact-${Date.now()}`,
            status: 'completed',
            summaryText: `上下文已自动压缩（${formatCompactTokenCount(prev.used)} → ${formatCompactTokenCount(reportedUsed)} tokens）`,
          }
        }
      }
      acpState.lastStreamContextUsageBySession.set(sid, {
        used: reportedUsed,
        size: effectiveSize,
        ...(cachedRead !== undefined ? { cachedReadTokens: cachedRead } : {}),
        ...(cachedWrite !== undefined ? { cachedWriteTokens: cachedWrite } : {}),
        updatedAt: Date.now(),
      })
    }
    const nextMeta: Record<string, unknown> = { ...existingMeta }
    if (cachedRead !== undefined) nextMeta.cachedReadTokens = cachedRead
    else delete nextMeta.cachedReadTokens
    if (cachedWrite !== undefined) nextMeta.cachedWriteTokens = cachedWrite
    else delete nextMeta.cachedWriteTokens
    const nextUpdate: Record<string, unknown> = { ...update }
    if (cachedRead !== undefined) nextUpdate.cachedReadTokens = cachedRead
    else delete nextUpdate.cachedReadTokens
    if (cachedWrite !== undefined) nextUpdate.cachedWriteTokens = cachedWrite
    else delete nextUpdate.cachedWriteTokens
    if (Object.keys(nextMeta).length > 0) nextUpdate._meta = nextMeta
    else delete nextUpdate._meta
    update = nextUpdate
  }

  if (
    (update.sessionUpdate === 'config_option_update' ||
      update.sessionUpdate === 'config_options_update') &&
    Array.isArray(update.configOptions) &&
    dialect?.modelVariantFamilies &&
    sid
  ) {
    update = {
      ...update,
      configOptions: parseSessionConfigOptions(update.configOptions, {
        sessionId: sid,
        dialect,
      }),
    }
  }

  let suppressDefault = false
  let transformedEvents: AcpSessionEvent[] | undefined
  if (dialect?.transformSessionUpdate && sid) {
    try {
      const transformed = dialect.transformSessionUpdate({
        sessionId: sid,
        raw: { ...params, sessionId: sid, update },
        ...(isReplay ? { isReplay: true } : {}),
        now: Date.now(),
      })
      if (transformed) {
        suppressDefault = transformed.suppressDefault === true
        transformedEvents = transformed.events
      }
    } catch (error) {
      console.warn('[acp] dialect transformSessionUpdate failed', error)
    }
  }

  if (!suppressDefault) {
    broadcastSessionUpdate(sid, update)
  }
  if (syntheticCompactionUpdate && sid) {
    broadcastSessionUpdate(sid, syntheticCompactionUpdate)
  }
  if (transformedEvents) {
    for (const ev of transformedEvents) {
      const mapped = sessionEventToUpdate(sid, ev)
      if (mapped) {
        broadcastSessionUpdate(sid, mapped)
        if (
          ev.type === 'provider_notice' &&
          isCompactionProviderNotice(ev.kind, ev.message) &&
          sid
        ) {
          acpState.lastCompactionNoticeAtBySession.set(sid, Date.now())
          broadcastSessionUpdate(sid, compactionUpdateFromNotice(ev.message, ev.detail))
        }
      }
    }
  }
}

/** 从 PromptResponse.usage / `_meta.usage` 提取标准化 token 用量（含缓存命中）并广播 `usage_update`。 */
export function emitPromptResponseUsage(sessionId: string, rawPromptResponse: unknown): void {
  const sid = sessionId.trim()
  if (!sid) return
  const normalized = normalizePromptResponseUsage(sid, rawPromptResponse)
  if (!normalized || normalized.type !== 'context_usage') return
  const preservedStream = acpState.lastStreamContextUsageBySession.get(sid)
  const update = contextUsageEventToUpdate(sid, normalized, preservedStream, { fromPromptResponse: true })
  if (!update) return
  if (acpState.suppressSessionUpdates) return
  forwardSessionUpdate({ sessionId: sid, update }, false, 'prompt-response')
}

export async function handleSnapshotRequest(
  resource: MontreeSnapshotResource,
  args?: MontreeSnapshotArgs,
): Promise<string> {
  if (!acpState.snapshotBridge) {
    throw new Error('Montree 快照桥未就绪，请稍后重试')
  }
  const callOptions = currentSnapshotCallOptions()
  callOptions?.signal?.throwIfAborted()
  const requestId = nextWindowSnapshotRequestId()
  touchAcpSessionActivity()
  try {
    const onProgress = callOptions?.onProgress
      ? (update: Parameters<NonNullable<typeof callOptions.onProgress>>[0]) => {
          touchAcpSessionActivity()
          callOptions.onProgress?.(update)
        }
      : undefined
    return await acpState.snapshotBridge({
      requestId,
      resource,
      args,
      ...(callOptions?.signal ? { signal: callOptions.signal } : {}),
      ...(onProgress ? { onProgress } : {}),
    })
  } finally {
    touchAcpSessionActivity()
  }
}
