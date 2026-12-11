import {
  MONTREE_VIRTUAL_RESOURCES,
  isMontreeVirtualDirPath,
  parseMontreeVirtualPath,
  type MontreeVirtualResource,
} from '@montree/contracts'
import { type AcpPermissionOutcome } from '@yitom/contracts'
import {
  methods,
  RequestError,
  type ClientApp,
  type CreateElicitationRequest,
  type RequestPermissionRequest,
  type SessionNotification,
} from '@agentclientprotocol/sdk'
import { acpReadTextFile, acpWriteTextFile } from './acp-fs'
import {
  isAcpPermissionOutcome,
  type AcpNormalizedPermissionRequest,
} from '@yitom/acp-client'
import type { HostTerminalPort, RuntimeDialectCapability } from '@yitom/acp-client/plugin'
import type { TerminalApprovalPolicy } from './terminal-approval'
import { bindAcpContext } from './acp-context'
import { rememberReleasedTerminalOutput } from './acp-state'
import { completeElicitation, requestElicitation } from './elicitation'
import { logAcpDiagnostic } from './mcp/diagnostics'

const SAFE_DIAGNOSTIC_IDENT = /^[a-zA-Z][a-zA-Z0-9_.:-]{0,119}$/
const SAFE_OPTION_KIND = /^[a-zA-Z0-9_-]{1,40}$/

function diagnosticToolName(toolCall: unknown): string | undefined {
  if (!toolCall || typeof toolCall !== 'object') return undefined
  const tc = toolCall as Record<string, unknown>
  if (typeof tc.name === 'string' && SAFE_DIAGNOSTIC_IDENT.test(tc.name)) {
    return tc.name
  }
  const rawInput = tc.rawInput && typeof tc.rawInput === 'object' ? (tc.rawInput as Record<string, unknown>) : null
  if (rawInput && typeof rawInput.name === 'string' && SAFE_DIAGNOSTIC_IDENT.test(rawInput.name)) {
    return rawInput.name
  }
  if (typeof tc.title === 'string') {
    const match = tc.title.match(/^(?:Run\s+)?([a-zA-Z][a-zA-Z0-9_.:-]{0,119})(?:\s|$)/)
    if (match?.[1]) return match[1]
  }
  return undefined
}

function diagnosticOptionKinds(options: unknown): string | undefined {
  if (!Array.isArray(options)) return undefined
  const kinds: string[] = []
  for (const item of options) {
    if (kinds.length >= 8) break
    if (!item || typeof item !== 'object') continue
    const kind = (item as Record<string, unknown>).kind
    if (typeof kind === 'string' && SAFE_OPTION_KIND.test(kind)) {
      kinds.push(kind)
    }
  }
  return kinds.length > 0 ? kinds.join(',') : undefined
}

function findSelectedOptionKind(options: unknown, optionId: string): string | undefined {
  if (!Array.isArray(options)) return undefined
  for (const item of options) {
    if (!item || typeof item !== 'object') continue
    const option = item as Record<string, unknown>
    if (permissionOptionId(option) !== optionId) continue
    if (typeof option.kind === 'string' && SAFE_OPTION_KIND.test(option.kind)) {
      return option.kind
    }
  }
  return undefined
}

export interface AcpClientHandlerDeps {
  getWorkspaceRoot: () => string | null
  terminals: HostTerminalPort
  getTerminalSessionSignal?: (sessionId: string) => AbortSignal
  /** terminal/create 审批（未信任工作区先走审批卡；缺省时拒绝执行，绝不静默放行） */
  terminalApproval?: TerminalApprovalPolicy
  /** 读取 Montree 虚拟文件：向渲染进程要内存快照，不碰磁盘 */
  readSnapshot: (resource: MontreeVirtualResource) => Promise<string>
  /** 运行时方言钩子（扩展请求/通知、权限规范化与回复编码） */
  dialect?: RuntimeDialectCapability | null
  /** 扩展方法缺失 sessionId 时兜底取当前激活会话 ID */
  getActiveSessionId?: () => string | null
  /**
   * Agent 审批：直接返回 bridge 结果（直返，无待决 Map）。
   * 无 bridge 时由 SDK 层直接 cancelled，禁静默 allow。
   */
  onPermission: (payload: {
    sessionId?: string
    params: RequestPermissionRequest
    signal?: AbortSignal
    normalized?: AcpNormalizedPermissionRequest
  }) => Promise<AcpPermissionOutcome>
  /** session/update 通知透传（回放压制由调用方做） */
  onSessionUpdate: (params: SessionNotification) => void
  /** ACP v1 unstable `auth/status_update` 认证状态变更通知 */
  onAuthStatusUpdate?: (params: Record<string, unknown>) => void
  onActivity?: (sessionId?: string) => void
  onPauseActivity?: (sessionId?: string) => () => void
}

function toInvalidParams(message: string): RequestError {
  return RequestError.invalidParams(undefined, message)
}

function toServerError(error: unknown, fallback: string): RequestError {
  return new RequestError(-32000, error instanceof Error ? error.message : fallback)
}

/**
 * Agent → Client 回调：permission + fs + terminal（声明能力后才会收到）。
 * SDK 原生签名：onRequest/onNotification 注册；抛 RequestError 即回错误，
 * 无需手写 transport.respond/respondError。
 */
export function registerAcpClientHandlers(app: ClientApp, deps: AcpClientHandlerDeps): void {
  app.onRequest(methods.client.elicitation.create, bindAcpContext(async (ctx) => {
    const sessionId = 'sessionId' in ctx.params && typeof ctx.params.sessionId === 'string' ? ctx.params.sessionId : undefined
    deps.onActivity?.(sessionId)
    const resume = deps.onPauseActivity?.(sessionId)
    try {
      return await requestElicitation(ctx.params, ctx.signal)
    } finally {
      resume?.()
      deps.onActivity?.(sessionId)
    }
  }))
  app.onNotification(methods.client.elicitation.complete, bindAcpContext(async (ctx) => {
    deps.onActivity?.()
    completeElicitation(ctx.params.elicitationId)
  }))
  app.onRequest(methods.client.session.requestPermission, bindAcpContext(async (ctx) => {
    const rawParams = ctx.params as unknown as Record<string, unknown>
    const sessionId = typeof rawParams.sessionId === 'string' ? rawParams.sessionId : undefined
    let normalized: AcpNormalizedPermissionRequest | undefined
    if (deps.dialect?.transformPermissionRequest) {
      try {
        normalized = deps.dialect.transformPermissionRequest({
          sessionId,
          method: 'session/request_permission',
          params: rawParams,
        })
      } catch (error) {
        console.warn('[acp] dialect transformPermissionRequest failed', error)
      }
    }
    const params = (normalized?.params ?? ctx.params) as RequestPermissionRequest
    const toolCall = params.toolCall
    const toolHint =
      toolCall && typeof toolCall === 'object'
        ? {
            id:
              typeof (toolCall as { toolCallId?: unknown }).toolCallId === 'string'
                ? (toolCall as { toolCallId: string }).toolCallId
                : undefined,
            title:
              typeof (toolCall as { title?: unknown }).title === 'string'
                ? (toolCall as { title: string }).title
                : undefined,
            kind:
              typeof (toolCall as { kind?: unknown }).kind === 'string'
                ? (toolCall as { kind: string }).kind
                : undefined,
          }
        : undefined
    const startedAt = Date.now()
    deps.onActivity?.(sessionId)
    const resume = deps.onPauseActivity?.(sessionId)
    const tool = diagnosticToolName(toolCall)
    const optionCount = Array.isArray(params.options) ? params.options.length : 0
    const optionKinds = diagnosticOptionKinds(params.options)
    console.info('[acp] ← Agent request', {
      requestId: ctx.requestId,
      method: 'session/request_permission',
      toolCall: toolHint,
      optionCount: Array.isArray(params.options) ? params.options.length : undefined,
    })
    logAcpDiagnostic('acp.permission.requested', {
      sessionId,
      tool,
      kind: toolHint?.kind,
      optionCount,
      optionKinds,
    })
    try {
      const outcome = await deps.onPermission({
        sessionId,
        params,
        signal: ctx.signal,
        normalized,
      })
      const decision: AcpPermissionOutcome =
        !ctx.signal.aborted && isAcpPermissionOutcome(outcome, rawParams)
          ? outcome
          : { outcome: 'cancelled' }
      const optionKind =
        decision.outcome === 'selected'
          ? findSelectedOptionKind(params.options, decision.optionId)
          : undefined
      logAcpDiagnostic('acp.permission.resolved', {
        sessionId,
        tool,
        kind: toolHint?.kind,
        outcome: decision.outcome,
        optionKind,
        durationMs: Date.now() - startedAt,
      })
      if (deps.dialect?.encodePermissionReply) {
        try {
          const reply = deps.dialect.encodePermissionReply(rawParams, decision)
          if (reply) return reply
        } catch (error) {
          console.warn('[acp] dialect encodePermissionReply failed', error)
        }
      }
      return { outcome: decision }
    } catch (error) {
      console.error('[acp] request_permission 失败', error)
      logAcpDiagnostic('acp.permission.resolved', {
        sessionId,
        tool,
        kind: toolHint?.kind,
        outcome: 'cancelled',
        failed: true,
        durationMs: Date.now() - startedAt,
      })
      return { outcome: { outcome: 'cancelled' } as AcpPermissionOutcome }
    } finally {
      resume?.()
      deps.onActivity?.(sessionId)
    }
  }))

  app.onRequest(methods.client.fs.readTextFile, bindAcpContext(async (ctx) => {
    deps.onActivity?.()
    const workspaceRoot = deps.getWorkspaceRoot()
    const filePath = ctx.params.path
    if (!workspaceRoot || !filePath) {
      throw toInvalidParams('fs/read_text_file 需要 path 与已连接工作区')
    }
    const virtualResource = parseMontreeVirtualPath(filePath, workspaceRoot)
    if (virtualResource) {
      try {
        const content = await deps.readSnapshot(virtualResource)
        console.info('[acp] fs/read_text_file 虚拟快照 ok', {
          resource: virtualResource,
          chars: content.length,
        })
        deps.onActivity?.()
        return { content }
      } catch (error) {
        throw toServerError(error, '读取 Montree 快照失败')
      }
    }

    if (isMontreeVirtualDirPath(filePath, workspaceRoot)) {
      throw toInvalidParams(`Montree 虚拟目录下可读：${MONTREE_VIRTUAL_RESOURCES.join('、')}`)
    }

    try {
      const result = await acpReadTextFile({
        path: filePath,
        workspaceRoot,
        line: ctx.params.line ?? undefined,
        limit: ctx.params.limit ?? undefined,
      })
      console.info('[acp] fs/read_text_file ok', { path: filePath })
      deps.onActivity?.()
      return result
    } catch (error) {
      throw toServerError(error, '读取文件失败')
    }
  }))

  app.onRequest(methods.client.fs.writeTextFile, bindAcpContext(async (ctx) => {
    deps.onActivity?.()
    const workspaceRoot = deps.getWorkspaceRoot()
    const filePath = ctx.params.path
    const content = ctx.params.content
    if (!workspaceRoot || !filePath || typeof content !== 'string') {
      throw toInvalidParams('fs/write_text_file 需要 path、content 与已连接工作区')
    }
    try {
      // 注意：ACP 约定敏感写操作应由 Agent 先 session/request_permission；
      // 若此处直接写入且从未见 request_permission，说明 Agent 认为工作区内写无需再问。
      console.info('[acp] fs/write_text_file（无内嵌审批，依赖 Agent 是否先 request_permission）', {
        path: filePath,
        bytes: content.length,
      })
      const written = await acpWriteTextFile({ path: filePath, content, workspaceRoot })
      deps.onActivity?.()
      return written
    } catch (error) {
      throw toServerError(error, '写入文件失败')
    }
  }))

  app.onRequest(methods.client.terminal.create, bindAcpContext(async (ctx) => {
    const workspaceRoot = deps.getWorkspaceRoot()
    const sessionId = ctx.params.sessionId
    const command = ctx.params.command
    if (!workspaceRoot || !sessionId || !command) {
      throw toInvalidParams('terminal/create 需要 sessionId、command 与已连接工作区')
    }
    if (!deps.terminalApproval) {
      throw new RequestError(-32000, '终端审批不可用，已拒绝执行命令')
    }
    const args = ctx.params.args ?? undefined
    const cwd = ctx.params.cwd ?? undefined
    const sessionSignal = deps.getTerminalSessionSignal?.(sessionId)
    deps.onActivity?.(sessionId)
    const resume = deps.onPauseActivity?.(sessionId)
    let approval: Awaited<ReturnType<TerminalApprovalPolicy['authorize']>>
    try {
      approval = await deps.terminalApproval.authorize({ sessionId, command, args, cwd, workspaceRoot })
    } catch (error) {
      throw toServerError(error, '终端审批失败')
    } finally {
      resume?.()
      deps.onActivity?.(sessionId)
    }
    if (!approval.allowed) {
      throw new RequestError(-32000, approval.decision === 'cancelled' ? '用户未确认，命令未执行' : '用户拒绝执行该命令')
    }
    if (ctx.signal.aborted || sessionSignal?.aborted) throw new RequestError(-32000, '终端请求已取消')
    try {
      return deps.terminals.create({
        sessionId,
        command,
        args: ctx.params.args ?? undefined,
        env: ctx.params.env ?? undefined,
        cwd: ctx.params.cwd ?? undefined,
        outputByteLimit: ctx.params.outputByteLimit ?? undefined,
        workspaceRoot,
      })
    } catch (error) {
      throw toServerError(error, '创建终端失败')
    }
  }))

  app.onRequest(methods.client.terminal.output, bindAcpContext(async (ctx) => {
    const terminalId = ctx.params.terminalId
    if (!terminalId) {
      throw toInvalidParams('terminal/output 需要 terminalId')
    }
    deps.onActivity?.()
    try {
      return deps.terminals.getOutput(terminalId)
    } catch (error) {
      throw toServerError(error, '读取终端输出失败')
    }
  }))

  app.onRequest(methods.client.terminal.waitForExit, bindAcpContext(async (ctx) => {
    const terminalId = ctx.params.terminalId
    if (!terminalId) {
      throw toInvalidParams('terminal/wait_for_exit 需要 terminalId')
    }
    deps.onActivity?.()
    try {
      const exited = await deps.terminals.waitForExit(terminalId)
      deps.onActivity?.()
      return exited
    } catch (error) {
      throw toServerError(error, '等待终端退出失败')
    }
  }))

  app.onRequest(methods.client.terminal.kill, bindAcpContext(async (ctx) => {
    const terminalId = ctx.params.terminalId
    if (!terminalId) {
      throw toInvalidParams('terminal/kill 需要 terminalId')
    }
    deps.onActivity?.()
    try {
      return deps.terminals.kill(terminalId)
    } catch (error) {
      throw toServerError(error, '终止终端失败')
    }
  }))

  app.onRequest(methods.client.terminal.release, bindAcpContext(async (ctx) => {
    const terminalId = ctx.params.terminalId
    if (!terminalId) {
      throw toInvalidParams('terminal/release 需要 terminalId')
    }
    deps.onActivity?.()
    try {
      try {
        const snapshot = deps.terminals.getOutput(terminalId)
        rememberReleasedTerminalOutput(terminalId, snapshot)
      } catch {
        // Ignore if terminal was already released or not found.
      }
      return deps.terminals.release(terminalId)
    } catch (error) {
      throw toServerError(error, '释放终端失败')
    }
  }))

  app.onNotification(methods.client.session.update, bindAcpContext(async (ctx) => {
    deps.onActivity?.(ctx.params.sessionId)
    deps.onSessionUpdate({
      sessionId: ctx.params.sessionId,
      update: ctx.params.update,
      ...(ctx.params._meta ? { _meta: ctx.params._meta } : {}),
    } as SessionNotification)
  }))

  const extensionRequests = deps.dialect?.extensionRequests
  if (extensionRequests) {
    app.onRequest('*', bindAcpContext(async (ctx) => {
      if (!Object.hasOwn(extensionRequests, ctx.method)) {
        throw new RequestError(-32601, 'Method not found')
      }
      const raw = ctx.params
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw toInvalidParams('扩展请求参数必须是 JSON 对象')
      }
      const params = raw as Record<string, unknown>
      const sessionId =
        typeof params.sessionId === 'string'
          ? params.sessionId
          : (deps.getActiveSessionId?.() ?? undefined)
      deps.onActivity?.(sessionId)
      const resume = deps.onPauseActivity?.(sessionId)
      try {
        return await extensionRequests[ctx.method]({
          params,
          askQuestion: async (question) => {
            const outcome = await deps.onPermission({
              sessionId,
              params: question as unknown as RequestPermissionRequest,
              normalized: { kind: 'question', nonAutoApprovable: true },
            })
            return !ctx.signal.aborted && isAcpPermissionOutcome(outcome, question)
              ? outcome
              : { outcome: 'cancelled' }
          },
          elicit: (payload) =>
            requestElicitation(
              {
                ...payload,
                ...(sessionId ? { sessionId } : {}),
              } as unknown as CreateElicitationRequest,
              ctx.signal,
            ),
          emitUpdate: (update) => {
            if (!sessionId || ctx.signal.aborted) return false
            deps.onSessionUpdate({
              sessionId,
              update,
            } as unknown as SessionNotification)
            return true
          },
        })
      } finally {
        resume?.()
        deps.onActivity?.(sessionId)
      }
    }))
  }

  const extensionNotifications = deps.dialect?.extensionNotifications
  const completionMethods = deps.dialect?.extensionElicitationCompleteMethods
  if (extensionNotifications || completionMethods || deps.onAuthStatusUpdate) {
    app.onNotification('*', bindAcpContext(async (ctx) => {
      const raw = ctx.params
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
      const params = raw as Record<string, unknown>
      if (ctx.method === 'auth/status_update') {
        deps.onAuthStatusUpdate?.(params)
        return
      }
      if (completionMethods?.includes(ctx.method)) {
        if (typeof params.elicitationId === 'string') {
          completeElicitation(params.elicitationId)
        }
        return
      }
      if (!extensionNotifications || !Object.hasOwn(extensionNotifications, ctx.method)) return
      let mapped: Record<string, unknown> | undefined
      try {
        mapped = extensionNotifications[ctx.method](params)
      } catch (error) {
        console.warn('[acp] dialect extensionNotifications failed', ctx.method, error)
        return
      }
      if (!mapped) return
      if (typeof mapped.sessionId === 'string') {
        deps.onActivity?.(mapped.sessionId)
      }
      deps.onSessionUpdate(mapped as unknown as SessionNotification)
    }))
  }
}

function permissionOptionId(option: Record<string, unknown>): string | null {
  if (typeof option.optionId === 'string') return option.optionId
  if (typeof option.id === 'string') return option.id
  return null
}

/** 从 permission options 中挑一个「允许」类 optionId，否则 cancelled */
export function pickAllowOptionId(params: Record<string, unknown>): string | null {
  const options = params.options
  if (!Array.isArray(options)) return null
  for (const item of options) {
    if (!item || typeof item !== 'object') continue
    const option = item as Record<string, unknown>
    const id = permissionOptionId(option)
    const kind = typeof option.kind === 'string' ? option.kind : ''
    if (id && (kind.includes('allow') || kind === 'allow_once' || kind === 'allow_always')) {
      return id
    }
  }
  for (const item of options) {
    if (!item || typeof item !== 'object') continue
    const id = permissionOptionId(item as Record<string, unknown>)
    if (id) return id
  }
  return null
}
