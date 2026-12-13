import { getSessionErrorClassifier, requestSessionWithResources } from './session-open'
import { readAcpProxySettings } from './acp-proxy-service'
import { resolvePromptMode } from './native-binding'
import type { AppError } from '@montree/contracts'
import { err, ok, type Result, isWslPath, windowsToLinuxPath } from '@montree/contracts'
import type {
  AcpContentBlock,
  AcpPromptResult,
  AcpSetConfigOptionResult,
} from '@yitom/contracts'
import { methods, type McpServer, type PromptRequest } from '@agentclientprotocol/sdk'
import { parseAcpConfigOptions } from "@yitom/acp-client"
import {
  parseSessionConfigOptions,
  resolveDialectConfigOptionWrite,
  updateTrackedModelVariantSelection,
} from './config-options'
import { resolveAgentCwd } from './agent-sandbox-cwd'
import {
  type MontreeMcpServerHandle,
} from './mcp/montree-mcp-server'
import { startWindowMcpServer, stopWindowMcpServers } from './mcp/stdio-server'
import { windowMcpEntry } from './mcp/session-config'
import { bindSessionMcp, cancelMcpRecovery, ensureSessionMcp, getSessionMcpBinding, McpRecoveryCancelledError } from './mcp-session-recovery'
import { logAcpDiagnostic } from './mcp/diagnostics'
import {
  ACP_PROMPT_IDLE_TIMEOUT_MS,
  ACP_PROMPT_MAX_DURATION_MS,
  createSdkRequestActivityController,
  sdkRequest,
  sdkRequestWithActivity,
} from './sdk-client'
import { disposeAllAcpProcesses } from './process-manager'
import {
  acpState,
  claimAcpSession,
  disarmSuppressSettle,
  getAcpCompactCommand,
  getAcpSessionJournal,
  releaseAcpSession,
  releaseAcpSessionTerminals,
  setActiveAcpSession,
  setStatus,
  syncSessionAudioPromptCapability,
} from './acp-state'
import {
  emitPromptResponseUsage,
  emitSessionUpdate,
  handleSnapshotRequest,
  requireAgent,
  safeGetAdapter,
  toProtocolError,
} from './acp-bridges'
import {
  MONTREE_PROMPT_COMPLETE_KIND,
  type AcpAgentQuotaView,
  type AcpForkSessionResult,
  type AcpSessionPage,
} from '../../../contracts/acp'
import { detachSdkStreamNow, disconnectAcp, restartAcpForMcp } from './acp-connection'
import { cancelElicitations } from './elicitation'
import { currentAcpContext, listAcpContexts, runInAcpContext } from './acp-context'

function sessionPromptMode(nativeSessionAccepted:boolean, restored:boolean) {
  const binding=acpState.connectionBinding
  return resolvePromptMode({eligible:binding?.eligible ?? false,versionSupported:binding?.versionSupported ?? false,
    bindingReady:Boolean(binding?.profileTag) && (!binding?.sessionMeta || nativeSessionAccepted),
    restoreMethod:restored ? 'load' : 'new',nativeSessionAccepted}).mode
}

function mcpServerEntry(handle: MontreeMcpServerHandle, name: string, cwd?: string): McpServer[] {
  return windowMcpEntry(handle, name, cwd)
}

async function ensureTocMcpServer(): Promise<MontreeMcpServerHandle> {
  if (!acpState.tocMcp) {
    acpState.tocMcp = await startWindowMcpServer({ readSnapshot: handleSnapshotRequest }, 'toc')
  }
  return acpState.tocMcp
}

export async function loadAcpSession(payload: {
  sessionId: string
  cwd?: string
  secondary?: boolean
}): Promise<
  Result<{ sessionId: string; configOptions: ReturnType<typeof parseAcpConfigOptions>; promptMode?: import('@yitom/contracts').AcpPromptMode }, AppError>
> {
  const a = requireAgent()
  if (!a.ok) return err(a.error)
  if (!acpState.loadSessionSupported) {
    return err({
      code: 'ACP_PROTOCOL_ERROR',
      message: '当前 Agent 未声明 loadSession 能力',
    })
  }

  const generation = acpState.connectGeneration
  const cwd = resolveAgentCwd(payload.cwd || acpState.workspaceRoot).cwd

  const secondary = payload.secondary === true
  if (secondary) acpState.suppressSessionUpdates = true

  try {
    const opened = await requestSessionWithResources(
      (method,params)=>sdkRequest(a.value,method,params),
      methods.agent.session.load,
      {
        sessionId: payload.sessionId,
        cwd,
        mcpServers: acpState.montreeMcp ? mcpServerEntry(acpState.montreeMcp, 'montree', cwd) : [],
      },
      acpState.connectionBinding?.sessionMeta,
      getSessionErrorClassifier(acpState.runtimeId),
    )
    const result=opened.result
    const id =
      typeof result.sessionId === 'string' ? result.sessionId : payload.sessionId
    if (currentAcpContext().closed || acpState.connectGeneration !== generation) {
      return err({ code: 'CANCELLED', message: 'Agent 连接已变更，会话操作已取消' })
    }
    claimAcpSession(id)
    bindSessionMcp(id, acpState.montreeMcp, cwd, opened.nativeSessionAccepted ? acpState.connectionBinding?.sessionMeta : undefined)
    if (!secondary) {
      setActiveAcpSession(id)
      acpState.workspaceRoot = cwd
      setStatus('connected')
    } else if (!acpState.workspaceRoot) {
      acpState.workspaceRoot = cwd
    }
    const parsedConfigOptions = parseSessionConfigOptions(result.configOptions, {
      sessionId: id,
      response: result as unknown as Record<string, unknown>,
      dialect: acpState.dialect,
    })
    if (!secondary) {
      if (parsedConfigOptions.length > 0) acpState.configOptions = parsedConfigOptions
      syncSessionAudioPromptCapability(id)
      acpState.lastActiveAt = Date.now()
    }
    return ok({
      sessionId: id,
      configOptions: parsedConfigOptions,
      promptMode:sessionPromptMode(opened.nativeSessionAccepted, true),
    })
  } catch (error) {
    return err(toProtocolError(error, '加载会话失败'))
  } finally {
    if (secondary && acpState.connectGeneration === generation) acpState.suppressSessionUpdates = false
  }
}

/**
 * 在已连接的 Agent 进程上再建一条 session（如批注助手）。
 * **不**覆盖主面板的 sessionId，避免副会话抢走主会话身份。
 * cwd 可省略：沿用 connect 时记下的 workspaceRoot。
 * toolScope='toc' 时只挂目录工具表（目录副会话专用，主会话看不到）。
 */
export async function createAcpSession(
  cwd?: string,
  toolScope: 'full' | 'toc' = 'full',
): Promise<Result<{ sessionId: string; configOptions: ReturnType<typeof parseAcpConfigOptions>; promptMode?: import('@yitom/contracts').AcpPromptMode }, AppError>> {
  const a = requireAgent()
  if (!a.ok) return err(a.error)

  const generation = acpState.connectGeneration
  const resolvedCwd = resolveAgentCwd(cwd || acpState.workspaceRoot).cwd

  try {
    const mcpServers =
      toolScope === 'toc'
        ? mcpServerEntry(await ensureTocMcpServer(), 'montree-toc', resolvedCwd)
        : acpState.montreeMcp
          ? mcpServerEntry(acpState.montreeMcp, 'montree', resolvedCwd)
          : []
    const sessionCwd = isWslPath(resolvedCwd) ? windowsToLinuxPath(resolvedCwd) : resolvedCwd
    const opened = await requestSessionWithResources(
      (method,params)=>sdkRequest(a.value,method,params),
      methods.agent.session.new,
      {
        cwd: sessionCwd,
        mcpServers,
      },
      toolScope === 'full' ? acpState.connectionBinding?.sessionMeta : undefined,
      getSessionErrorClassifier(acpState.runtimeId),
    )
    const result=opened.result
    const id = typeof result.sessionId === 'string' ? result.sessionId : null
    if (!id) {
      return err({ code: 'ACP_PROTOCOL_ERROR', message: 'session/new 未返回 sessionId' })
    }
    if (currentAcpContext().closed || acpState.connectGeneration !== generation) {
      return err({ code: 'CANCELLED', message: 'Agent 连接已变更，会话操作已取消' })
    }
    claimAcpSession(id)
    bindSessionMcp(id, toolScope === 'toc' ? acpState.tocMcp : acpState.montreeMcp, resolvedCwd,
      toolScope === 'full' && opened.nativeSessionAccepted ? acpState.connectionBinding?.sessionMeta : undefined,
      toolScope === 'toc' ? 'montree-toc' : 'montree')
    if (!acpState.workspaceRoot) acpState.workspaceRoot = resolvedCwd
    return ok({
      sessionId: id,
      configOptions: parseSessionConfigOptions(result.configOptions, {
        sessionId: id,
        response: result as unknown as Record<string, unknown>,
        dialect: acpState.dialect,
      }),
      promptMode:toolScope === 'full' ? sessionPromptMode(opened.nativeSessionAccepted,false) : 'compatibility',
    })
  } catch (error) {
    return err(toProtocolError(error, '创建会话失败'))
  }
}

export async function setAcpConfigOption(payload: {
  sessionId: string
  configId: string
  value: string | boolean | number
}): Promise<Result<AcpSetConfigOptionResult, AppError>> {
  const a = requireAgent()
  if (!a.ok) return err(a.error)

  try {
    const wire = resolveDialectConfigOptionWrite(payload, acpState.dialect)
    const result = await sdkRequest<Record<string, unknown>, Record<string, unknown>>(
      a.value,
      methods.agent.session.setConfigOption,
      {
        sessionId: payload.sessionId,
        configId: wire.configId,
        value: wire.value,
      },
    )
    const configOptions = parseSessionConfigOptions(result.configOptions ?? result, {
      sessionId: payload.sessionId,
      dialect: acpState.dialect,
    })
    // 部分 Agent 直接返回数组
    const parsed =
      configOptions.length > 0
        ? configOptions
        : parseSessionConfigOptions(Array.isArray(result) ? result : [], {
            sessionId: payload.sessionId,
            dialect: acpState.dialect,
          })
    if (parsed.length === 0) {
      updateTrackedModelVariantSelection(payload.sessionId, wire.configId, String(wire.value))
    } else if (payload.sessionId === acpState.sessionId) {
      acpState.configOptions = parsed
    }
    if (payload.sessionId === acpState.sessionId) {
      syncSessionAudioPromptCapability(payload.sessionId)
    }
    acpState.lastActiveAt = Date.now()
    return ok({ configOptions: parsed })
  } catch (error) {
    return err(toProtocolError(error, '设置配置项失败'))
  }
}

export async function promptAcp(payload: {
  sessionId: string
  prompt: AcpContentBlock[]
}): Promise<Result<AcpPromptResult, AppError>> {
  const a = requireAgent()
  if (!a.ok) return err(a.error)

  const prompt = Array.isArray(payload.prompt) ? payload.prompt : []
  if (prompt.length === 0) {
    return err({ code: 'ACP_PROTOCOL_ERROR', message: 'prompt 不能为空' })
  }

  const prevActiveSessionId = acpState.activePromptSessionId
  let generation = acpState.connectGeneration
  let agent = a.value
  let sent = false
  const activity = createSdkRequestActivityController()
  acpState.promptActivityTrackers.set(payload.sessionId, activity)
  try {
    await ensureSessionMcp(payload.sessionId, (method, params) => sdkRequest<unknown, unknown>(agent, method, params),
      async (input) => {
        await restartAcpForMcp(input)
        // 重启有意切换代际；后续 prompt 必须使用新连接，不能继续引用旧 agent。
        generation = acpState.connectGeneration
        const current = requireAgent()
        if (!current.ok) throw new Error(current.error.message)
        agent = current.value
      })
    if (currentAcpContext().closed || acpState.connectGeneration !== generation) {
      throw new McpRecoveryCancelledError('Agent 连接已变更，已取消发送消息')
    }
    logAcpDiagnostic('acp.prompt.started', { sessionId: payload.sessionId })
    acpState.activePromptSessionId = payload.sessionId
    acpState.activePromptSessions.add(payload.sessionId)
    acpState.lastActiveAt = Date.now()
    const promptRuntimeId = acpState.runtimeId ?? currentAcpContext().runtimeId ?? ''
    if (promptRuntimeId) {
      getAcpSessionJournal().setRunState(promptRuntimeId, payload.sessionId, 'running')
    }
    // 恢复及 load 历史回放结束后才放行本轮真实增量。
    disarmSuppressSettle()
    sent = true
    const result = await sdkRequestWithActivity<typeof methods.agent.session.prompt>(
      agent,
      methods.agent.session.prompt,
      {
        sessionId: payload.sessionId,
        prompt,
      } satisfies PromptRequest,
      {
        idleTimeoutMs: ACP_PROMPT_IDLE_TIMEOUT_MS,
        maxDurationMs: ACP_PROMPT_MAX_DURATION_MS,
        activity,
      },
    )
    const stopReason = typeof result.stopReason === 'string' ? result.stopReason : 'end_turn'
    logAcpDiagnostic('acp.prompt.completed', { sessionId: payload.sessionId })
    emitPromptResponseUsage(payload.sessionId, result)
    if (promptRuntimeId) {
      getAcpSessionJournal().setRunState(promptRuntimeId, payload.sessionId, 'idle', stopReason)
    }
    // 兜底收尾：渲染端可能因路由/会话代际检查丢弃 prompt IPC 响应；
    // 这个合成更新保证当前回合仍能解除「工作中」和停止按钮。
    emitSessionUpdate({
      sessionId: payload.sessionId,
      update: { sessionUpdate: MONTREE_PROMPT_COMPLETE_KIND, stopReason },
    })
    return ok({ stopReason })
  } catch (error) {
    logAcpDiagnostic('acp.prompt.failed', { sessionId: payload.sessionId })
    const failedRuntimeId = acpState.runtimeId ?? currentAcpContext().runtimeId ?? ''
    if (failedRuntimeId) {
      getAcpSessionJournal().setRunState(
        failedRuntimeId,
        payload.sessionId,
        error instanceof McpRecoveryCancelledError ? 'idle' : 'error',
        error instanceof McpRecoveryCancelledError ? 'cancelled' : 'error',
      )
    }
    if (sent) {
      emitSessionUpdate({
        sessionId: payload.sessionId,
        update: {
          sessionUpdate: MONTREE_PROMPT_COMPLETE_KIND,
          stopReason: error instanceof McpRecoveryCancelledError ? 'cancelled' : 'error',
        },
      })
    }
    try {
      if (sent) void agent.notify(methods.agent.session.cancel, { sessionId: payload.sessionId })
    } catch {
      // 忽略竞态
    }
    return err(error instanceof McpRecoveryCancelledError
      ? { code: 'CANCELLED', message: error.message }
      : toProtocolError(error, '发送 prompt 失败'))
  } finally {
    if (acpState.promptActivityTrackers.get(payload.sessionId) === activity) {
      acpState.promptActivityTrackers.delete(payload.sessionId)
    }
    acpState.activePromptSessions.delete(payload.sessionId)
    acpState.lastActiveAt = Date.now()
    if (sent && acpState.connectGeneration === generation) {
      acpState.activePromptSessionId =
        prevActiveSessionId && acpState.activePromptSessions.has(prevActiveSessionId)
          ? prevActiveSessionId
          : (acpState.activePromptSessions.values().next().value ?? null)
    }
  }
}

export async function setAcpSessionMode(payload: {
  sessionId: string
  modeId: string
}): Promise<Result<void, AppError>> {
  const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
  const modeId = typeof payload?.modeId === 'string' ? payload.modeId.trim() : ''
  if (!sessionId || !modeId) {
    return err({ code: 'INVALID_ARGUMENT', message: 'set_mode 需要 sessionId 与 modeId' })
  }
  const a = requireAgent()
  if (!a.ok) return err(a.error)
  try {
    await sdkRequest(a.value, methods.agent.session.setMode, { sessionId, modeId })
    if (acpState.sessionModes) {
      acpState.sessionModes = { ...acpState.sessionModes, currentModeId: modeId }
    }
    acpState.lastActiveAt = Date.now()
    return ok(undefined)
  } catch (error) {
    if ((error as { code?: unknown })?.code === -32601) {
      return err({ code: 'NOT_SUPPORTED', message: '当前 Agent 未实现 session/set_mode 方法' })
    }
    return err(toProtocolError(error, '切换会话模式失败'))
  }
}

export async function listAcpSessions(payload?: {
  cwd?: string
  cursor?: string
  archived?: boolean
}): Promise<Result<AcpSessionPage, AppError>> {
  const a = requireAgent()
  if (!a.ok) return err(a.error)
  if (!acpState.listSessionsSupported) {
    return err({ code: 'NOT_SUPPORTED', message: '当前 Agent 未声明 session/list 能力' })
  }
  const rawCwd = typeof payload?.cwd === 'string' && payload.cwd.trim() ? payload.cwd.trim() : undefined
  const cwd = rawCwd ? (isWslPath(rawCwd) ? windowsToLinuxPath(rawCwd) : rawCwd) : undefined
  const cursor = typeof payload?.cursor === 'string' ? payload.cursor : undefined
  const archived = typeof payload?.archived === 'boolean' ? payload.archived : undefined
  try {
    const result = await sdkRequest<Record<string, unknown>, Record<string, unknown>>(
      a.value,
      methods.agent.session.list,
      {
        ...(cwd ? { cwd } : {}),
        ...(cursor ? { cursor } : {}),
        ...(archived !== undefined ? { archived } : {}),
      },
    )
    const rawSessions = Array.isArray(result?.sessions) ? result.sessions : null
    if (!rawSessions) {
      return err({ code: 'ACP_PROTOCOL_ERROR', message: 'Agent 返回的会话列表格式无效' })
    }
    const sessions = rawSessions
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .filter((item) => typeof item.sessionId === 'string' && typeof item.cwd === 'string')
      .map((item) => ({
        sessionId: item.sessionId as string,
        cwd: item.cwd as string,
        ...(typeof item.title === 'string' ? { title: item.title } : {}),
        ...(typeof item.updatedAt === 'string' ? { updatedAt: item.updatedAt } : {}),
        ...(typeof item.archived === 'boolean' ? { archived: item.archived } : {}),
      }))
    const nextCursor = typeof result.nextCursor === 'string'
      ? result.nextCursor
      : typeof result.cursor === 'string'
        ? result.cursor
        : null
    return ok({ sessions, nextCursor })
  } catch (error) {
    if ((error as { code?: unknown })?.code === -32601) {
      return err({ code: 'NOT_SUPPORTED', message: '当前 Agent 未实现 session/list 方法' })
    }
    return err(toProtocolError(error, '列出会话失败'))
  }
}

export async function deleteAcpSession(payload: {
  sessionId: string
}): Promise<Result<void, AppError>> {
  const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
  if (!sessionId) {
    return err({ code: 'INVALID_ARGUMENT', message: 'delete_session 需要 sessionId' })
  }
  const a = requireAgent()
  if (!a.ok) return err(a.error)
  if (!acpState.deleteSessionSupported) {
    return err({ code: 'NOT_SUPPORTED', message: '当前 Agent 未声明 session/delete 能力' })
  }
  if (acpState.activePromptSessionId === sessionId || acpState.activePromptSessions.has(sessionId)) {
    return err({ code: 'INVALID_STATE', message: '该会话正在处理消息，请先停止或等待完成' })
  }
  const generation = acpState.connectGeneration
  const deletingRuntimeId = acpState.runtimeId ?? currentAcpContext().runtimeId ?? ''
  try {
    await sdkRequest(a.value, methods.agent.session.delete, { sessionId })
    if (currentAcpContext().closed || acpState.connectGeneration !== generation) {
      return err({ code: 'CANCELLED', message: 'Agent 连接已变更，会话删除已取消' })
    }
    releaseAcpSessionTerminals(sessionId)
    cancelElicitations(sessionId)
    cancelMcpRecovery(sessionId)
    releaseAcpSession(sessionId)
    if (deletingRuntimeId) {
      void getAcpSessionJournal().clearSession(deletingRuntimeId, sessionId).catch(() => undefined)
    }
    if (acpState.sessionId === sessionId) {
      acpState.sessionId = null
    }
    return ok(undefined)
  } catch (error) {
    if ((error as { code?: unknown })?.code === -32601) {
      return err({ code: 'NOT_SUPPORTED', message: '当前 Agent 未实现 session/delete 方法' })
    }
    return err(toProtocolError(error, '删除会话失败'))
  }
}

export async function setAcpSessionTitle(payload: {
  sessionId: string
  title: string
}): Promise<Result<{ title: string }, AppError>> {
  const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
  const title = typeof payload?.title === 'string' ? payload.title.trim() : ''
  if (!sessionId || !title) {
    return err({ code: 'INVALID_ARGUMENT', message: 'set_title 需要非空 sessionId 与 title' })
  }
  const a = requireAgent()
  if (!a.ok) return err(a.error)
  if (!acpState.setSessionTitleSupported) {
    return err({ code: 'NOT_SUPPORTED', message: '当前 Agent 未声明 session/set_title 能力' })
  }
  try {
    const raw = await sdkRequest<Record<string, unknown>, { sessionId: string; title: string }>(
      a.value,
      'session/set_title',
      { sessionId, title },
    )
    const storedTitle = typeof raw?.title === 'string' && raw.title.trim() ? raw.title.trim() : title
    emitSessionUpdate({
      sessionId,
      update: {
        sessionUpdate: 'session_info_update',
        title: storedTitle,
      },
    })
    logAcpDiagnostic('acp.session.titled', { sessionId })
    return ok({ title: storedTitle })
  } catch (error) {
    return err(mapSessionOpError(error, '当前 Agent 未实现 session/set_title 方法', '重命名会话失败'))
  }
}

export async function archiveAcpSession(payload: {
  sessionId: string
}): Promise<Result<void, AppError>> {
  const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
  if (!sessionId) {
    return err({ code: 'INVALID_ARGUMENT', message: 'archive_session 需要 sessionId' })
  }
  const a = requireAgent()
  if (!a.ok) return err(a.error)
  if (!acpState.archiveSessionSupported) {
    return err({ code: 'NOT_SUPPORTED', message: '当前 Agent 未声明 session/archive 能力' })
  }
  if (acpState.activePromptSessionId === sessionId || acpState.activePromptSessions.has(sessionId)) {
    return err({ code: 'INVALID_STATE', message: '该会话正在处理消息，请先停止或等待完成' })
  }
  try {
    await sdkRequest(a.value, 'session/archive', { sessionId })
    logAcpDiagnostic('acp.session.archived', { sessionId })
    return ok(undefined)
  } catch (error) {
    return err(mapSessionOpError(error, '当前 Agent 未实现 session/archive 方法', '归档会话失败'))
  }
}

export async function unarchiveAcpSession(payload: {
  sessionId: string
}): Promise<Result<void, AppError>> {
  const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
  if (!sessionId) {
    return err({ code: 'INVALID_ARGUMENT', message: 'unarchive_session 需要 sessionId' })
  }
  const a = requireAgent()
  if (!a.ok) return err(a.error)
  if (!acpState.archiveSessionSupported) {
    return err({ code: 'NOT_SUPPORTED', message: '当前 Agent 未声明 session/unarchive 能力' })
  }
  try {
    await sdkRequest(a.value, 'session/unarchive', { sessionId })
    logAcpDiagnostic('acp.session.unarchived', { sessionId })
    return ok(undefined)
  } catch (error) {
    return err(mapSessionOpError(error, '当前 Agent 未实现 session/unarchive 方法', '取消归档会话失败'))
  }
}

const QUOTA_CACHE_TTL_MS = 30_000

function mapSessionOpError(error: unknown, notSupportedMessage: string, fallbackMessage: string): AppError {
  if ((error as { code?: unknown })?.code === -32601) {
    return { code: 'NOT_SUPPORTED', message: notSupportedMessage }
  }
  return toProtocolError(error, fallbackMessage)
}

export async function steerAcpSession(payload: {
  sessionId: string
  prompt: AcpContentBlock[]
}): Promise<Result<void, AppError>> {
  const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
  const prompt = Array.isArray(payload?.prompt) ? payload.prompt : []
  if (!sessionId || prompt.length === 0) {
    return err({ code: 'INVALID_ARGUMENT', message: 'session/steer 需要 sessionId 与非空 prompt' })
  }
  const a = requireAgent()
  if (!a.ok) return err(a.error)
  if (acpState.steeringMode !== 'inject') {
    return err({ code: 'NOT_SUPPORTED', message: '当前 Agent 不支持中途插话引导' })
  }
  if (acpState.activePromptSessionId !== sessionId && !acpState.activePromptSessions.has(sessionId)) {
    return err({ code: 'INVALID_STATE', message: '当前没有进行中的回答，无需中途引导' })
  }
  try {
    await sdkRequest(a.value, 'session/steer', { sessionId, prompt })
    logAcpDiagnostic('acp.session.steered', { sessionId })
    return ok(undefined)
  } catch (error) {
    return err(mapSessionOpError(error, '当前 Agent 未实现 session/steer 方法', '发送中途引导失败'))
  }
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000
    return `${Number(m.toFixed(m >= 10 ? 1 : 2))}M`
  }
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : `${Math.round(tokens)}`
}

async function runSlashCompaction(
  sessionId: string,
  slashCommand: string,
  instructions?: string,
): Promise<Result<void, AppError>> {
  const compactionId = `slash-compact-${Date.now()}`
  const beforeUsed = acpState.lastStreamContextUsageBySession.get(sessionId)?.used
  const commandText = instructions ? `${slashCommand} ${instructions}` : slashCommand
  emitSessionUpdate({
    sessionId,
    update: {
      sessionUpdate: 'compaction_update',
      compactionId,
      status: 'in_progress',
    },
  })
  const promptRes = await promptAcp({
    sessionId,
    prompt: [{ type: 'text', text: commandText }],
  })
  if (!promptRes.ok) {
    emitSessionUpdate({
      sessionId,
      update: {
        sessionUpdate: 'compaction_update',
        compactionId,
        status: 'failed',
        error: promptRes.error.message,
      },
    })
    return err(promptRes.error)
  }
  const afterUsed = acpState.lastStreamContextUsageBySession.get(sessionId)?.used
  const summaryText =
    beforeUsed !== undefined && afterUsed !== undefined && afterUsed < beforeUsed
      ? `已完成上下文压缩（${formatCompactTokens(beforeUsed)} → ${formatCompactTokens(afterUsed)} tokens）`
      : undefined
  emitSessionUpdate({
    sessionId,
    update: {
      sessionUpdate: 'compaction_update',
      compactionId,
      status: 'completed',
      ...(summaryText ? { summaryText } : {}),
    },
  })
  logAcpDiagnostic('acp.session.compacted', { sessionId, via: slashCommand })
  return ok(undefined)
}

export async function compactAcpSession(payload: {
  sessionId: string
  instructions?: string
}): Promise<Result<void, AppError>> {
  const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
  if (!sessionId) {
    return err({ code: 'INVALID_ARGUMENT', message: 'session/compact 需要 sessionId' })
  }
  const a = requireAgent()
  if (!a.ok) return err(a.error)
  const slashCommand = getAcpCompactCommand()
  if (!acpState.compactionSupported && !slashCommand) {
    return err({ code: 'NOT_SUPPORTED', message: '当前 Agent 不支持压缩会话上下文' })
  }
  if (acpState.activePromptSessionId === sessionId || acpState.activePromptSessions.has(sessionId)) {
    return err({ code: 'INVALID_STATE', message: '该会话正在回答中，请等待结束后再压缩上下文' })
  }
  const instructions =
    typeof payload?.instructions === 'string' && payload.instructions.trim()
      ? payload.instructions.trim()
      : undefined
  // 标准 ACP 运行时（如 Antigravity / OpenCode / Gemini / Codex ACP）未声明 session/compact RPC 时，
  // 优先走方言或服务端 available_commands_update 下发的 `/compact` / `/compress` 斜杠命令触发压缩；
  // 自定义原生传输或显式声明 sessionCapabilities.compact 的服务端走 session/compact RPC。
  if (!acpState.transportConn && !acpState.rpcCompactionSupported && slashCommand) {
    return await runSlashCompaction(sessionId, slashCommand, instructions)
  }
  try {
    await sdkRequest(a.value, 'session/compact', {
      sessionId,
      ...(instructions ? { instructions } : {}),
    })
    logAcpDiagnostic('acp.session.compacted', { sessionId })
    return ok(undefined)
  } catch (error) {
    const rpcCode =
      typeof (error as { code?: unknown })?.code === 'number'
        ? (error as { code: number }).code
        : undefined
    if (rpcCode === -32601 && !acpState.transportConn && slashCommand) {
      return await runSlashCompaction(sessionId, slashCommand, instructions)
    }
    return err(mapSessionOpError(error, '当前 Agent 未实现 session/compact 方法', '压缩会话上下文失败'))
  }
}

export async function forkAcpSession(payload: {
  sessionId: string
  cwd?: string
  upToMessageId?: string
  lastTurnId?: string
  beforeTurnId?: string
}): Promise<Result<AcpForkSessionResult, AppError>> {
  const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
  if (!sessionId) {
    return err({ code: 'INVALID_ARGUMENT', message: 'session/fork 需要 sessionId' })
  }
  const a = requireAgent()
  if (!a.ok) return err(a.error)
  if (acpState.forkMode === false) {
    return err({ code: 'NOT_SUPPORTED', message: '当前 Agent 不支持分支会话' })
  }
  if (acpState.activePromptSessionId === sessionId || acpState.activePromptSessions.has(sessionId)) {
    return err({ code: 'INVALID_STATE', message: '该会话正在回答中，请等待结束后再创建分支' })
  }
  const generation = acpState.connectGeneration
  try {
    const result = await sdkRequest<Record<string, unknown>, Record<string, unknown>>(
      a.value,
      'session/fork',
      {
        sessionId,
        ...(payload.cwd ? { cwd: payload.cwd } : {}),
        ...(payload.upToMessageId ? { upToMessageId: payload.upToMessageId } : {}),
        ...(payload.lastTurnId ? { lastTurnId: payload.lastTurnId } : {}),
        ...(payload.beforeTurnId ? { beforeTurnId: payload.beforeTurnId } : {}),
      },
    )
    if (currentAcpContext().closed || acpState.connectGeneration !== generation) {
      return err({ code: 'CANCELLED', message: 'Agent 连接已变更，创建分支已取消' })
    }
    const forkedId = typeof result?.sessionId === 'string' ? result.sessionId.trim() : ''
    if (!forkedId) {
      return err({ code: 'ACP_PROTOCOL_ERROR', message: 'session/fork 未返回有效的 sessionId' })
    }
    claimAcpSession(forkedId)
    const prevBinding = getSessionMcpBinding(sessionId)
    if (prevBinding) {
      bindSessionMcp(forkedId, prevBinding.handle, prevBinding.cwd, prevBinding.meta, prevBinding.name)
    } else {
      bindSessionMcp(forkedId, acpState.montreeMcp, resolveAgentCwd(payload.cwd || acpState.workspaceRoot).cwd)
    }
    setActiveAcpSession(forkedId)
    const forkedConfigOptions = parseSessionConfigOptions(result.configOptions, {
      sessionId: forkedId,
      response: result,
      dialect: acpState.dialect,
    })
    if (forkedConfigOptions.length > 0) acpState.configOptions = forkedConfigOptions
    acpState.lastActiveAt = Date.now()
    logAcpDiagnostic('acp.session.forked', { fromSessionId: sessionId, forkedSessionId: forkedId })
    return ok({
      sessionId: forkedId,
      configOptions: forkedConfigOptions,
    })
  } catch (error) {
    return err(mapSessionOpError(error, '当前 Agent 未实现 session/fork 方法', '分支会话失败'))
  }
}

export async function rewindAcpSession(payload: {
  sessionId: string
  numTurns?: number
  userMessageId?: string
  checkpointId?: string
  beforeTurnId?: string
  dryRun?: boolean
}): Promise<Result<void, AppError>> {
  const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
  if (!sessionId) {
    return err({ code: 'INVALID_ARGUMENT', message: 'session/rewind 需要 sessionId' })
  }
  const a = requireAgent()
  if (!a.ok) return err(a.error)
  if (!acpState.rewindSupported) {
    return err({ code: 'NOT_SUPPORTED', message: '当前 Agent 不支持会话回退' })
  }
  if (acpState.activePromptSessionId === sessionId || acpState.activePromptSessions.has(sessionId)) {
    return err({ code: 'INVALID_STATE', message: '该会话正在回答中，请等待结束后再回退' })
  }
  try {
    await sdkRequest(a.value, 'session/rewind', {
      sessionId,
      ...(payload.numTurns !== undefined ? { numTurns: payload.numTurns } : {}),
      ...(payload.userMessageId ? { userMessageId: payload.userMessageId } : {}),
      ...(payload.checkpointId ? { checkpointId: payload.checkpointId } : {}),
      ...(payload.beforeTurnId ? { beforeTurnId: payload.beforeTurnId } : {}),
      ...(payload.dryRun !== undefined ? { dryRun: payload.dryRun } : {}),
    })
    logAcpDiagnostic('acp.session.rewound', { sessionId })
    return ok(undefined)
  } catch (error) {
    return err(mapSessionOpError(error, '当前 Agent 未实现 session/rewind 方法', '回退会话失败'))
  }
}

export async function getAcpQuota(payload?: {
  sessionId?: string
  runtimeId?: string
  force?: boolean
}): Promise<Result<AcpAgentQuotaView | null, AppError>> {
  const runtimeId = payload?.runtimeId?.trim() || acpState.runtimeId || ''
  if (!runtimeId) return ok(null)
  const sessionId =
    payload?.sessionId?.trim() ||
    (runtimeId === acpState.runtimeId ? acpState.sessionId ?? undefined : undefined)
  const cached = acpState.quotaCache.get(sessionId, runtimeId)
  if (!payload?.force && cached && Date.now() - cached.updatedAt < QUOTA_CACHE_TTL_MS) {
    return ok(cached)
  }
  const adapter = safeGetAdapter(runtimeId)
  if (!adapter.probeQuota) {
    return ok(cached ?? null)
  }
  try {
    const liveAgent =
      runtimeId === acpState.runtimeId && acpState.status === 'connected'
        ? requireAgent()
        : null
    const proxySettings = await readAcpProxySettings().catch(() => undefined)
    const probed = await adapter.probeQuota({
      runtimeId,
      sessionId,
      force: payload?.force,
      env: process.env,
      ...(proxySettings ? { proxySettings } : {}),
      ...(liveAgent?.ok
        ? {
            requestAgent: <T = unknown>(method: string, params?: unknown) =>
              sdkRequest<T, unknown>(liveAgent.value, method, params, 15_000),
          }
        : {}),
    })
    if (probed) {
      acpState.quotaCache.set(probed, sessionId)
      return ok(probed)
    }
    return ok(cached ?? null)
  } catch (error) {
    console.warn('[acp] probeQuota 异常', error)
    return ok(cached ?? null)
  }
}

export function cancelAcp(payload: { sessionId: string }): Result<void, AppError> {
  cancelElicitations(payload.sessionId)
  cancelMcpRecovery(payload.sessionId)
  releaseAcpSessionTerminals(payload.sessionId)
  const a = requireAgent()
  if (!a.ok) return a
  try {
    void a.value.notify(methods.agent.session.cancel, { sessionId: payload.sessionId })
    return ok(undefined)
  } catch (error) {
    return err(toProtocolError(error, '取消失败'))
  }
}

export function disposeAllAcp(): void {
  // App 退出：先同步摘掉各上下文桥接（unpipe + destroy），再整树杀干净，不保温。
  // 顺序即修复——kill 同步先 `stdin.end()`，而 disconnect 排队后执行；
  // 桥若还连着，排队的收尾写入必抛 ERR_STREAM_WRITE_AFTER_END（主进程弹窗）。
  // 退出期 best-effort：后两步的拒绝一律吞掉，不许变成 unhandledRejection 弹窗。
  for (const context of listAcpContexts()) {
    context.closed = true
    runInAcpContext(context, () => {
      detachSdkStreamNow()
      void disconnectAcp(undefined, { killProcess: true }).catch(() => undefined)
      void stopWindowMcpServers().catch(() => undefined)
    })
  }
  void getAcpSessionJournal().flush().catch(() => undefined)
  disposeAllAcpProcesses()
}
