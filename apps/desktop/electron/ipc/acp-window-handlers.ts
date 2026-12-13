import { BrowserWindow, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { TRANSLATION_IPC, type TranslationAPI } from '../../contracts/translation'
import {
  IPC,
  err,
  ok,
  resolveSnapshotTimeoutMs,
  type AcpSnapshotResponsePayload,
} from '@montree/contracts'
import { type AcpPermissionResponsePayload } from '@yitom/contracts'
import type { Result, AppError } from '@montree/contracts'
import type {
  AcpConnectPayload,
  AcpAuthenticatePayload,
  AcpLoadSessionPayload,
  AcpSessionNewPayload,
  AcpPromptPayload,
  AcpCancelPayload,
  AcpSetConfigOptionPayload,
} from '@yitom/contracts'
import {
  acpState, ownsAcpSession, claimAcpSession, releaseAcpSession, getAcpV1Capabilities, onAcpSessionUpdate, onAcpStatusChanged,
  setAcpPermissionBridge, setAcpSnapshotBridge,
  connectAcp, authenticateAcp, logoutAcp, loadAcpSession, createAcpSession,
  disconnectAcp, detachSdkStreamNow, promptAcp, cancelAcp, setAcpConfigOption,
  steerAcpSession, compactAcpSession, forkAcpSession, rewindAcpSession, getAcpQuota,
  setAcpSessionMode, listAcpSessions, deleteAcpSession, setAcpSessionTitle, archiveAcpSession, unarchiveAcpSession, setAntigravityTrustMontreeWrites, setAcpAutoApproveAllTools, setAcpMcpCodeMode, setAcpMcpDocumentProfile, setAcpGenerativeUiEnabled,
} from '../services/acp/acp-client'
import {
  buildLiveRuntimeSnapshot,
  getAcpSessionJournal,
  getAcpState,
  isAcpContextBusy,
  resetWindowSeqCounters,
} from '../services/acp/acp-state'
import {
  AcpRuntimeHub,
  DEFAULT_IDLE_TTL_MS,
  DEFAULT_MAX_LIVE_RUNTIMES,
} from '../services/acp/runtime-hub'
import {
  ACP_V1_IPC,
  DEFAULT_MONTREE_GENERATIVE_UI_ENABLED,
  DEFAULT_MONTREE_MCP_CODE_MODE,
  DEFAULT_MONTREE_MCP_DOCUMENT_PROFILE,
  normalizeMontreeGenerativeUiEnabled,
  normalizeMontreeMcpCodeMode,
  normalizeMontreeMcpDocumentProfile,
  type AcpDisconnectRuntimePayload,
  type AcpLiveRuntimeSnapshot,
  type AcpReplaySessionEventsPayload,
  type AcpSnapshotProgressPayload,
  type MontreeMcpCodeMode,
  type MontreeMcpDocumentProfile,
} from '../../contracts/acp'
import {
  currentAcpContext,
  getAcpContext,
  listAcpContexts,
  listWindowAcpContexts,
  runInAcpContext,
  forgetAcpContext,
  type AcpContext,
} from '../services/acp/acp-context'
import { disposeContextAcpProcesses } from '../services/acp/process-manager'
import { captureFullWebContentsViewport, captureReaderViewport } from '../services/reader-screenshot-service'
import {
  getActiveWebDocBrowserWebContents,
  readWebDocBrowserDiagnosticsByOwnerWcId,
} from '../services/web-doc/web-doc-browser-manager'
import type { WebDocBrowserDiagnosticsOptions } from '../../contracts/web-doc'
import { startWindowMcpServer, stopWindowMcpServers } from '../services/acp/mcp/stdio-server'
import { handleSnapshotRequest } from '../services/acp/acp-bridges'
import { ACP_ELICITATION_IPC, type ElicitationReply } from '../../contracts/acp-elicitation'
import { cancelElicitations, openElicitationUrl, respondElicitation, setElicitationBridge } from '../services/acp/elicitation'
import { onTranslationOutput, openTranslationOutput, isTranslationOutputPermission } from '../services/acp/mcp/translation-tools'
import { discoverMontreeLocalRuntimes } from '../services/acp/runtimes'

const registered = new WeakSet<AcpContext>()
const windowDestroyedHooked = new Set<number>()
const activeRuntimeByWindow = new Map<number, string>()

interface WindowSharedMcpPrefs {
  mcpCodeMode: MontreeMcpCodeMode
  mcpDocumentProfile: MontreeMcpDocumentProfile
  generativeUiEnabled: boolean
  antigravityTrustMontreeWrites: boolean
  autoApproveAllTools: boolean
}

const windowMcpPrefs = new Map<number, WindowSharedMcpPrefs>()
const windowSnapshotGates = new Map<number, ReturnType<typeof createSnapshotGate>>()

function getWindowMcpPrefs(windowId: number): WindowSharedMcpPrefs {
  let prefs = windowMcpPrefs.get(windowId)
  if (!prefs) {
    prefs = {
      mcpCodeMode: DEFAULT_MONTREE_MCP_CODE_MODE,
      mcpDocumentProfile: DEFAULT_MONTREE_MCP_DOCUMENT_PROFILE,
      generativeUiEnabled: DEFAULT_MONTREE_GENERATIVE_UI_ENABLED,
      antigravityTrustMontreeWrites: false,
      autoApproveAllTools: false,
    }
    windowMcpPrefs.set(windowId, prefs)
  }
  return prefs
}

function getWindowSnapshotGate(windowId: number) {
  let gate = windowSnapshotGates.get(windowId)
  if (!gate) {
    gate = createSnapshotGate(MAX_SNAPSHOT_IN_FLIGHT)
    windowSnapshotGates.set(windowId, gate)
  }
  return gate
}

function normalizeChatRuntimeId(runtimeId: string | null | undefined): string {
  const trimmed = runtimeId?.trim() ?? ''
  if (trimmed === 'agy') return 'antigravity-cli'
  if (trimmed === 'claude' || trimmed === 'claude-native') return 'claude-sdk'
  return trimmed
}

function windowScopeId(windowId: number): string {
  return `window-${windowId}`
}

async function teardownContextResources(
  context: AcpContext,
  opts: { reason?: string; killProcess: boolean; forget: boolean },
): Promise<void> {
  await runInAcpContext(context, async () => {
    cancelElicitations()
    if (opts.forget) acpState.connectGeneration += 1
    if (opts.killProcess) {
      detachSdkStreamNow()
      disposeContextAcpProcesses()
    }
    try {
      // 先完成断连并把 disconnected 状态推送给仍存活的渲染窗口，再标记 closed 与遗忘上下文；
      // 否则空闲/LRU 自动回收会吞掉断连通知，导致前端停留在假“已连接”态。
      await disconnectAcp(opts.reason, { killProcess: opts.killProcess })
    } finally {
      if (opts.forget) {
        context.closed = true
        await stopWindowMcpServers()
        acpState.sessionUpdateListeners.clear()
        acpState.statusListeners.clear()
        acpState.snapshotBridge = null
        acpState.permissionBridge = null
        forgetAcpContext(context)
      }
    }
  }).catch((error) => console.error('[acp] Agent 上下文清理失败', { id: context.id, error }))
}

/**
 * 进程级多运行时持久化连接池（每窗口最多 5 个并存运行时；
 * 当前窗口前台选中的活跃运行时与运行中/待审批运行时永不因空闲或 LRU 被自动回收，
 * 仅切入后台的闲置运行时在 30 分钟后自动释放）。
 */
export const acpRuntimeHub = new AcpRuntimeHub<AcpContext>({
  maxLiveRuntimes: DEFAULT_MAX_LIVE_RUNTIMES,
  idleTtlMs: DEFAULT_IDLE_TTL_MS,
  isBusy: (slot) => isAcpContextBusy(slot.handle),
  isProtected: (slot) => {
    const match = /^window-(\d+)$/.exec(slot.scopeId)
    if (!match) return false
    return activeRuntimeByWindow.get(Number(match[1])) === slot.runtimeId
  },
  onEvict: async (slot, reason) => {
    if (reason === 'manual') return
    const message =
      reason === 'idle'
        ? '后台空闲超时已自动断开连接'
        : reason === 'lru'
          ? '后台运行时数量达到上限，已自动释放最久未用连接'
          : undefined
    await teardownContextResources(slot.handle, {
      reason: message,
      killProcess: true,
      forget: true,
    })
  },
})

/**
 * 同窗口快照并发门：agent 并行十几路 read 时，在途快照曾在 sender 上堆出
 * 十几个 destroyed 监听（MaxListeners 警告）。超限 FIFO 排队；计时器在
 * 拿到槽位后起算，排队不吃超时；窗口销毁时占槽者经 destroyed 收尾放行，
 * 排队者随后取槽即见 closed 而直接拒绝，不悬挂。
 * 无竞争时全同步（不改变既有调用时序），仅超限排队走异步。
 */
export const MAX_SNAPSHOT_IN_FLIGHT = 4

function createSnapshotGate(maxInflight: number) {
  let active = 0
  const waiters: Array<() => void> = []
  return {
    /** 有槽位立刻返回释放函数（同步）；满时返回 null，调用方排队等放行。 */
    tryAcquire(): (() => void) | null {
      if (active >= maxInflight) return null
      active += 1
      let released = false
      return () => {
        if (released) return
        released = true
        active -= 1
        waiters.shift()?.()
      }
    },
    /** 排队等放行。被唤醒后仍需 tryAcquire（槽位可能被新到请求先拿走，
     * 此时重新排队；active 只增不超，无超发、无丢失唤醒）。支持 AbortSignal 及时退队。 */
    waitForSlot(signal?: AbortSignal): Promise<void> {
      if (signal?.aborted) {
        return Promise.reject(new Error('Montree 快照请求已取消'))
      }
      return new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const index = waiters.indexOf(wake)
          if (index >= 0) waiters.splice(index, 1)
          reject(new Error('Montree 快照请求已取消'))
        }
        const wake = () => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }
        waiters.push(wake)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    },
  }
}

function ensureWindowDestroyedCleanup(sender: WebContents): void {
  if (windowDestroyedHooked.has(sender.id)) return
  windowDestroyedHooked.add(sender.id)
  const senderId = sender.id
  sender.on('render-process-gone', () => {
    for (const ctx of listWindowAcpContexts(senderId, 'chat')) {
      runInAcpContext(ctx, () => cancelElicitations())
    }
  })
  sender.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      for (const ctx of listWindowAcpContexts(senderId, 'chat')) {
        runInAcpContext(ctx, () => cancelElicitations())
      }
    }
  })
  sender.once('destroyed', () => {
    windowDestroyedHooked.delete(senderId)
    activeRuntimeByWindow.delete(senderId)
    windowMcpPrefs.delete(senderId)
    windowSnapshotGates.delete(senderId)
    resetWindowSeqCounters(senderId)

    const allContexts = listWindowAcpContexts(senderId)
    for (const ctx of allContexts) {
      runInAcpContext(ctx, () => {
        cancelElicitations()
        ctx.closed = true
        acpState.connectGeneration += 1
        // destroyed 早于 window-all-closed：先摘桥，避免迟到响应写入 kill 已 end 的 stdin。
        detachSdkStreamNow()
        disposeContextAcpProcesses()
      })
    }
    void acpRuntimeHub.evictScope(windowScopeId(senderId), 'dispose')
    for (const ctx of allContexts) {
      void teardownContextResources(ctx, { killProcess: true, forget: true })
    }
  })
}

function registerContextBridges(
  sender: WebContents,
  context: AcpContext,
  translationRuntime?: string,
): void {
  if (registered.has(context)) return
  registered.add(context)
  ensureWindowDestroyedCleanup(sender)

  if (!translationRuntime) {
    const prefs = getWindowMcpPrefs(sender.id)
    acpState.mcpCodeMode = prefs.mcpCodeMode
    acpState.mcpDocumentProfile = prefs.mcpDocumentProfile
    acpState.generativeUiEnabled = prefs.generativeUiEnabled
    acpState.antigravityTrustMontreeWrites = prefs.antigravityTrustMontreeWrites
    acpState.autoApproveAllTools = prefs.autoApproveAllTools
  }

  const send = (channel: string, payload: unknown) => {
    if (!sender.isDestroyed() && !context.closed) sender.send(channel, payload)
  }
  if (!translationRuntime) {
    setElicitationBridge(event => {
      const runtimeId = acpState.runtimeId ?? context.runtimeId
      if (event.kind === 'request' && runtimeId && !event.request.runtimeId) {
        send(ACP_ELICITATION_IPC.event, {
          kind: 'request',
          request: { ...event.request, runtimeId },
        })
        return
      }
      send(ACP_ELICITATION_IPC.event, event)
    })
  }
  onAcpSessionUpdate((event) => {
    if (!translationRuntime && context.runtimeId) {
      acpRuntimeHub.touch(windowScopeId(sender.id), context.runtimeId)
    }
    send(
      translationRuntime ? TRANSLATION_IPC.update : IPC.ACP_SESSION_UPDATE,
      translationRuntime
        ? { ...event, runtimeId: translationRuntime }
        : {
            ...event,
            ...(event.runtimeId || context.runtimeId
              ? { runtimeId: event.runtimeId ?? context.runtimeId }
              : {}),
          },
    )
  })
  onAcpStatusChanged((event) => {
    if (!translationRuntime && context.runtimeId && event.status !== 'disconnected') {
      acpRuntimeHub.touch(windowScopeId(sender.id), context.runtimeId)
    }
    send(
      translationRuntime ? TRANSLATION_IPC.status : IPC.ACP_STATUS_CHANGED,
      translationRuntime
        ? { ...event, runtimeId: translationRuntime }
        : {
            ...event,
            ...(event.runtimeId || context.runtimeId
              ? { runtimeId: event.runtimeId ?? context.runtimeId }
              : {}),
          },
    )
  })
  if (translationRuntime) {
    onTranslationOutput((event) => send(TRANSLATION_IPC.output, { ...event, runtimeId: translationRuntime }))
  }

  const snapshotGate = getWindowSnapshotGate(sender.id)
  setAcpPermissionBridge(({ requestId, sessionId, params, signal }) => new Promise((resolve) => {
    // 翻译只处理传入的选中文字，不申请工作区工具权限。
    if (translationRuntime) {
      const option = isTranslationOutputPermission(params.toolCall as Record<string, unknown> | undefined)
        ? (params.options as Array<{ kind: string; optionId: string }> | undefined)?.find((item) => item.kind === 'allow_once') : undefined
      resolve(option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' })
      return
    }
    if (sender.isDestroyed() || context.closed || signal?.aborted) { resolve({ outcome: 'cancelled' }); return }
    let settled = false
    const timer = setTimeout(() => finish({ outcome: 'cancelled' }), 120_000)
    const finish = (outcome: AcpPermissionResponsePayload['outcome']) => {
      // 响应与超时竞态只收一次：重复 finish 会重复 removeListener（无害）
      // 但会掩盖“已收尾又来响应”的时序，标记后直接返回
      if (settled) return
      settled = true
      clearTimeout(timer)
      ipcMain.removeListener(IPC.ACP_PERMISSION_RESPONSE, handler)
      sender.removeListener('destroyed', destroyed)
      signal?.removeEventListener('abort', aborted)
      resolve(outcome)
    }
    const destroyed = () => finish({ outcome: 'cancelled' })
    const aborted = () => finish({ outcome: 'cancelled' })
    const handler = (event: Electron.IpcMainEvent, payload: AcpPermissionResponsePayload) => {
      if (event.sender.id === sender.id && payload?.requestId === requestId) finish(payload.outcome)
    }
    ipcMain.on(IPC.ACP_PERMISSION_RESPONSE, handler)
    sender.once('destroyed', destroyed)
    signal?.addEventListener('abort', aborted, { once: true })
    const toolCall = params.toolCall as Record<string, unknown> | undefined
    const runtimeId = acpState.runtimeId ?? context.runtimeId
    send(IPC.ACP_PERMISSION_REQUEST, {
      requestId,
      ...(runtimeId ? { runtimeId } : {}),
      sessionId,
      toolCall,
      options: params.options,
      rawParams: params,
      summary: toolCall?.title ?? '工具调用',
    })
  }))

  setAcpSnapshotBridge(async ({ requestId, resource, args, signal, onProgress }) => {
    if (translationRuntime) throw new Error('翻译会话仅使用选中文字')
    if (signal?.aborted) throw new Error('Montree 快照请求已取消')
    // 先取槽位再计时：排队等待不消耗快照超时
    let release = snapshotGate.tryAcquire()
    while (!release) {
      await snapshotGate.waitForSlot(signal)
      release = snapshotGate.tryAcquire()
    }
    if (signal?.aborted) { release(); throw new Error('Montree 快照请求已取消') }
    if (sender.isDestroyed() || context.closed) { release(); throw new Error('Agent 所属窗口已关闭') }
    const content = await new Promise<string>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => finish(new Error(`Montree 快照请求超时：${resource}`)), resolveSnapshotTimeoutMs(resource))
      const finish = (error?: Error, text?: string) => {
        if (settled) return
        settled = true
        release()
        clearTimeout(timer)
        ipcMain.removeListener(IPC.ACP_SNAPSHOT_RESPONSE, handler)
        ipcMain.removeListener(ACP_V1_IPC.snapshotProgress, progressHandler)
        sender.removeListener('destroyed', destroyed)
        signal?.removeEventListener('abort', onAbort)
        if (error) reject(error)
        else resolve(text ?? '')
      }
      const destroyed = () => finish(new Error('Agent 所属窗口已关闭'))
      const onAbort = () => {
        send(ACP_V1_IPC.snapshotCancel, { requestId })
        finish(new Error('Montree 快照请求已取消'))
      }
      const handler = (event: Electron.IpcMainEvent, payload: AcpSnapshotResponsePayload) => {
        if (event.sender.id !== sender.id || payload?.requestId !== requestId) return
        if (payload.ok) finish(undefined, payload.content)
        else finish(new Error(payload.message))
      }
      const progressHandler = (event: Electron.IpcMainEvent, payload: AcpSnapshotProgressPayload) => {
        if (event.sender.id !== sender.id || payload?.requestId !== requestId) return
        onProgress?.({ progress: payload.progress, total: payload.total, message: payload.message })
      }
      ipcMain.on(IPC.ACP_SNAPSHOT_RESPONSE, handler)
      ipcMain.on(ACP_V1_IPC.snapshotProgress, progressHandler)
      sender.once('destroyed', destroyed)
      signal?.addEventListener('abort', onAbort, { once: true })
      send(IPC.ACP_SNAPSHOT_REQUEST, { requestId, resource, args })
    })
    if (resource !== 'viewport-image') return content
    const liveBrowserWc = getActiveWebDocBrowserWebContents(sender.id)
    if (liveBrowserWc) {
      return JSON.stringify(await captureFullWebContentsViewport(liveBrowserWc, content))
    }
    return JSON.stringify(await captureReaderViewport(sender, content))
  })

  const readBrowserDiagnostics = async (args?: WebDocBrowserDiagnosticsOptions): Promise<string> => {
    const res = await readWebDocBrowserDiagnosticsByOwnerWcId(sender.id, args)
    if (!res.ok) throw new Error(res.error.message)
    return JSON.stringify(res.value)
  }
  void startWindowMcpServer({
    readSnapshot: handleSnapshotRequest,
    readBrowserDiagnostics,
  }).then((handle) => {
    if (!context.closed) acpState.montreeMcp = handle
  }).catch(() => { /* connect retries and returns the actionable error */ })
}

/** Trusted IPC sender chooses the scope; renderer-supplied IDs never choose another window. */
export function withAcpWindow<T>(sender: WebContents, callback: () => T, translationRuntime?: string): T {
  // 上下文 ID 同时用于沙箱目录名，保持 Windows 文件名兼容。
  const context = getAcpContext(`window-${sender.id}${translationRuntime ? `-translation-${translationRuntime}` : ''}`)
  context.purpose = translationRuntime ? 'translation' : 'chat'
  context.windowId = sender.id
  if (translationRuntime) context.runtimeId = translationRuntime
  return runInAcpContext(context, () => {
    registerContextBridges(sender, context, translationRuntime)
    return callback()
  })
}

function getOrCreateWindowRuntimeContext(sender: WebContents, rawRuntimeId: string): AcpContext {
  const runtimeId = normalizeChatRuntimeId(rawRuntimeId)
  const scopeId = windowScopeId(sender.id)
  const { slot } = acpRuntimeHub.getOrCreate(scopeId, runtimeId, () => {
    // 使用 `-rt-` 而非 `:`，确保 context.id 作为 agent-sandbox 子目录名兼容 Windows 文件系统。
    const ctx = getAcpContext(`window-${sender.id}-rt-${runtimeId}`)
    ctx.purpose = 'chat'
    ctx.windowId = sender.id
    ctx.runtimeId = runtimeId
    return ctx
  })
  return slot.handle
}

function findWindowChatContextForSession(windowId: number, sessionId: string | undefined): AcpContext | undefined {
  const cleanId = sessionId?.trim()
  if (!cleanId) return undefined
  const contexts = listWindowAcpContexts(windowId, 'chat')
  for (const ctx of contexts) {
    const state = getAcpState(ctx)
    if (state.sessionId === cleanId || ownsAcpSession(cleanId, state.runtimeId ?? ctx.runtimeId, ctx)) {
      return ctx
    }
  }
  return undefined
}

function setWindowActiveRuntime(senderId: number, runtimeId: string): void {
  const prev = activeRuntimeByWindow.get(senderId)
  if (prev && prev !== runtimeId) {
    // 切离原前台运行时时刷新其活跃时间，让后台闲置 30 分钟倒计时从切入后台起算
    acpRuntimeHub.touch(windowScopeId(senderId), prev)
  }
  activeRuntimeByWindow.set(senderId, runtimeId)
  acpRuntimeHub.touch(windowScopeId(senderId), runtimeId)
}

function resolveWindowChatContext(
  sender: WebContents,
  opts?: { runtimeId?: string; sessionId?: string; markActive?: boolean; createIfMissing?: boolean },
): AcpContext {
  const createIfMissing = opts?.createIfMissing !== false
  const explicitRuntime = normalizeChatRuntimeId(opts?.runtimeId)
  if (explicitRuntime) {
    if (opts?.markActive) setWindowActiveRuntime(sender.id, explicitRuntime)
    if (createIfMissing) {
      return getOrCreateWindowRuntimeContext(sender, explicitRuntime)
    }
    const existing = acpRuntimeHub.get(windowScopeId(sender.id), explicitRuntime)
    if (existing && !existing.handle.closed) {
      acpRuntimeHub.touch(windowScopeId(sender.id), explicitRuntime)
      return existing.handle
    }
  }

  const bySession = findWindowChatContextForSession(sender.id, opts?.sessionId)
  if (bySession) {
    if (bySession.runtimeId) acpRuntimeHub.touch(windowScopeId(sender.id), bySession.runtimeId)
    return bySession
  }

  // 指定了 runtimeId 但未建槽且禁止自动建槽时，不误落到其他运行时的活跃槽位，直接回退空 legacy 上下文。
  if (!explicitRuntime) {
    const activeRuntime = activeRuntimeByWindow.get(sender.id)
    if (activeRuntime) {
      const slot = acpRuntimeHub.get(windowScopeId(sender.id), activeRuntime)
      if (slot && !slot.handle.closed) {
        acpRuntimeHub.touch(windowScopeId(sender.id), activeRuntime)
        return slot.handle
      }
    }
  }

  const legacy = getAcpContext(`window-${sender.id}`)
  legacy.purpose = 'chat'
  legacy.windowId = sender.id
  return legacy
}

export function withAcpChatContext<T>(
  sender: WebContents,
  opts: { runtimeId?: string; sessionId?: string; markActive?: boolean; createIfMissing?: boolean } | undefined,
  callback: () => T,
): T {
  const context = resolveWindowChatContext(sender, opts)
  return runInAcpContext(context, () => {
    registerContextBridges(sender, context)
    return callback()
  })
}

/**
 * 只读检查/查询专用上下文解析：按 sessionId → 已有 runtime 槽位 → 当前活跃 runtime → legacy 兜底，
 * 绝不为离线运行时凭空新建连接池槽位或拉起新的 MCP 服务。
 */
export function withExistingAcpChatContext<T>(
  sender: WebContents,
  opts: { runtimeId?: string | null; sessionId?: string | null } | undefined,
  callback: () => T,
): T {
  const requestedSession = typeof opts?.sessionId === 'string' ? opts.sessionId.trim() : ''
  if (requestedSession) {
    const bySession = findWindowChatContextForSession(sender.id, requestedSession)
    if (bySession && !bySession.closed) {
      return runInAcpContext(bySession, callback)
    }
    return withAcpWindow(sender, callback)
  }

  const explicitRuntime = normalizeChatRuntimeId(opts?.runtimeId)
  if (explicitRuntime) {
    const slot = acpRuntimeHub.get(windowScopeId(sender.id), explicitRuntime)
    if (slot && !slot.handle.closed) {
      return runInAcpContext(slot.handle, callback)
    }
    if (opts?.sessionId === null) {
      return withAcpWindow(sender, callback)
    }
  }

  const activeRuntime = activeRuntimeByWindow.get(sender.id)
  if (activeRuntime) {
    const slot = acpRuntimeHub.get(windowScopeId(sender.id), activeRuntime)
    if (slot && !slot.handle.closed) {
      return runInAcpContext(slot.handle, callback)
    }
  }

  if (opts?.sessionId === undefined) {
    const connected = listWindowAcpContexts(sender.id, 'chat').find(
      (ctx) => !ctx.closed && (getAcpState(ctx).status === 'connected' || getAcpState(ctx).sessionId !== null),
    )
    if (connected) {
      return runInAcpContext(connected, callback)
    }
  }

  return withAcpWindow(sender, callback)
}

function isForeignContext(other: AcpContext, current: AcpContext): boolean {
  if (other === current || other.closed) return false
  if ((other.purpose ?? 'chat') !== (current.purpose ?? 'chat')) return false
  if (other.windowId !== undefined && current.windowId !== undefined && other.windowId === current.windowId) {
    return false
  }
  return true
}

function sessionError(sessionId: string | undefined, restoring = false, runtimeId?: string | null): Result<never, AppError> | undefined {
  if (!sessionId) return undefined
  const normalizedArg = normalizeChatRuntimeId(runtimeId)
  const effectiveRuntime = normalizedArg || acpState.runtimeId || currentAcpContext().runtimeId || null
  if (effectiveRuntime && ownsAcpSession(sessionId, effectiveRuntime)) return undefined
  if (!effectiveRuntime && ownsAcpSession(sessionId, null)) return undefined
  const context = currentAcpContext()
  const foreign = listAcpContexts().some((other) => {
    if (!isForeignContext(other, context)) return false
    const otherRuntime = effectiveRuntime ?? getAcpState(other).runtimeId ?? other.runtimeId ?? null
    return ownsAcpSession(sessionId, otherRuntime, other)
  })
  if (foreign) {
    return err({ code: 'ACP_PROTOCOL_ERROR', message: '该 Agent 会话不属于当前窗口，请在当前窗口新建对话' })
  }
  if (!restoring) {
    // 非跨窗口冲突且当前上下文已断连（如空闲/LRU 回收或尚未重连）：明确返回未连接，而非误报“不属于当前窗口”。
    if (acpState.status === 'disconnected') {
      return err({ code: 'ACP_NOT_CONNECTED', message: '当前 Agent 连接已断开，请重新连接后重试' })
    }
    return err({ code: 'ACP_PROTOCOL_ERROR', message: '该 Agent 会话不属于当前窗口，请在当前窗口新建对话' })
  }
  return undefined
}

function foreignSessionError(sessionId: string | undefined, runtimeId = acpState.runtimeId): Result<never, AppError> | undefined {
  if (!sessionId) return undefined
  const effectiveRuntime = runtimeId ?? currentAcpContext().runtimeId ?? null
  const context = currentAcpContext()
  const foreign = listAcpContexts().some((other) => isForeignContext(other, context) && ownsAcpSession(sessionId, effectiveRuntime, other))
  if (foreign) {
    return err({ code: 'ACP_PROTOCOL_ERROR', message: '该 Agent 会话正在其他窗口使用，无法在此删除' })
  }
  return undefined
}

/** 恢复前同步占用，避免两个窗口同时恢复同一历史会话的竞态。 */
async function restoreOwnedSession<T>(sessionId: string | undefined, runtimeId: string | null, callback: () => Promise<Result<T, AppError>>): Promise<Result<T, AppError>> {
  const invalid = sessionError(sessionId, true, runtimeId)
  if (invalid) return invalid
  const alreadyOwned = sessionId ? ownsAcpSession(sessionId, runtimeId) : false
  if (sessionId) claimAcpSession(sessionId, runtimeId)
  try {
    const result = await callback()
    if (!result.ok && sessionId && !alreadyOwned) releaseAcpSession(sessionId, runtimeId)
    return result
  } catch (error) {
    if (sessionId && !alreadyOwned) releaseAcpSession(sessionId, runtimeId)
    throw error
  }
}

function listLiveWindowRuntimeSnapshots(windowId: number): AcpLiveRuntimeSnapshot[] {
  const snapshots: AcpLiveRuntimeSnapshot[] = []
  const seen = new Set<string>()
  const slots = acpRuntimeHub.list(windowScopeId(windowId))
  for (const slot of slots) {
    if (slot.handle.closed) continue
    const snap = buildLiveRuntimeSnapshot(slot.handle, slot.lastActiveAt)
    if (snap) {
      seen.add(snap.runtimeId)
      snapshots.push(snap)
    }
  }
  // 兼容直接经 legacy `window-${id}` 建连的上下文
  for (const ctx of listWindowAcpContexts(windowId, 'chat')) {
    const snap = buildLiveRuntimeSnapshot(ctx)
    if (snap && !seen.has(snap.runtimeId) && snap.status !== 'disconnected') {
      seen.add(snap.runtimeId)
      snapshots.push(snap)
    }
  }
  return snapshots
}

async function disconnectWindowRuntimes(
  sender: WebContents,
  payload?: AcpDisconnectRuntimePayload,
): Promise<Result<void, AppError>> {
  const scopeId = windowScopeId(sender.id)
  if (payload?.all) {
    const contexts = listWindowAcpContexts(sender.id, 'chat')
    await acpRuntimeHub.evictScope(scopeId, 'manual')
    await Promise.allSettled(
      contexts.map((ctx) =>
        runInAcpContext(ctx, async () => {
          await disconnectAcp(undefined, { killProcess: true })
          await stopWindowMcpServers()
        }),
      ),
    )
    return ok(undefined)
  }

  const targetRuntime = normalizeChatRuntimeId(payload?.runtimeId) || activeRuntimeByWindow.get(sender.id)
  if (targetRuntime) {
    const slot = acpRuntimeHub.get(scopeId, targetRuntime)
    if (slot) {
      const result = await runInAcpContext(slot.handle, () => disconnectAcp())
      await acpRuntimeHub.evict(scopeId, targetRuntime, 'manual')
      return result
    }
  }
  return withAcpChatContext(sender, { runtimeId: payload?.runtimeId }, () => disconnectAcp())
}

export function registerAcpWindowHandlers(): void {
  ipcMain.handle(ACP_ELICITATION_IPC.respond, (event, reply: ElicitationReply) => {
    const contexts = listWindowAcpContexts(event.sender.id, 'chat')
    for (const ctx of contexts) {
      const res = runInAcpContext(ctx, () => respondElicitation(reply))
      if (res.ok) return res
    }
    return withAcpWindow(event.sender, () => respondElicitation(reply))
  })
  ipcMain.handle(ACP_ELICITATION_IPC.openUrl, async (event, id: string) => {
    if (!BrowserWindow.fromWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      return err({ code: 'FORBIDDEN', message: '仅允许应用主窗口打开认证链接' })
    }
    const contexts = listWindowAcpContexts(event.sender.id, 'chat')
    for (const ctx of contexts) {
      const res = await runInAcpContext(ctx, () => openElicitationUrl(id))
      if (res.ok) return res
    }
    return withAcpWindow(event.sender, () => openElicitationUrl(id))
  })

  ipcMain.handle(IPC.ACP_CONNECT, (event, payload: AcpConnectPayload) => {
    const runtimeId = normalizeChatRuntimeId(payload?.runtimeId)
    return withAcpChatContext(
      event.sender,
      { runtimeId: runtimeId || undefined, markActive: true },
      () => restoreOwnedSession(payload.resumeSessionId, runtimeId || payload.runtimeId, () => connectAcp(payload)),
    )
  })
  ipcMain.handle(IPC.ACP_AUTHENTICATE, (event, payload: AcpAuthenticatePayload & { runtimeId?: string }) =>
    withAcpChatContext(event.sender, { runtimeId: payload?.runtimeId }, () => authenticateAcp(payload)),
  )
  ipcMain.handle(IPC.ACP_LOAD_SESSION, (event, payload: AcpLoadSessionPayload & { runtimeId?: string }) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId, sessionId: payload?.sessionId },
      () => restoreOwnedSession(payload.sessionId, acpState.runtimeId ?? currentAcpContext().runtimeId ?? null, () => loadAcpSession(payload)),
    ),
  )
  ipcMain.handle(IPC.ACP_DISCONNECT, (event, payload?: AcpDisconnectRuntimePayload) =>
    disconnectWindowRuntimes(event.sender, payload),
  )
  ipcMain.handle(IPC.ACP_SESSION_NEW, (event, payload?: AcpSessionNewPayload & { runtimeId?: string }) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId },
      () => createAcpSession(payload?.cwd, payload?.toolScope === 'toc' ? 'toc' : 'full'),
    ),
  )
  ipcMain.handle(IPC.ACP_PROMPT, (event, payload: AcpPromptPayload & { runtimeId?: string }) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId, sessionId: payload?.sessionId, createIfMissing: false },
      async () => {
        const invalid = sessionError(payload.sessionId, false, payload?.runtimeId)
        if (invalid) return invalid
        const runtimeId = currentAcpContext().runtimeId
        try {
          return await promptAcp(payload)
        } finally {
          if (runtimeId) {
            void acpRuntimeHub.enforceLimit(windowScopeId(event.sender.id), runtimeId)
          }
        }
      },
    ),
  )
  ipcMain.handle(IPC.ACP_CANCEL, (event, payload: AcpCancelPayload & { runtimeId?: string }) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId, sessionId: payload?.sessionId, createIfMissing: false },
      () => sessionError(payload.sessionId, false, payload?.runtimeId) ?? cancelAcp(payload),
    ),
  )
  ipcMain.handle(IPC.ACP_SET_CONFIG_OPTION, (event, payload: AcpSetConfigOptionPayload & { runtimeId?: string }) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId, sessionId: payload?.sessionId, createIfMissing: false },
      () => sessionError(payload.sessionId, false, payload?.runtimeId) ?? setAcpConfigOption(payload),
    ),
  )

  ipcMain.handle(ACP_V1_IPC.discoverRuntimes, async () => {
    try {
      return ok(await discoverMontreeLocalRuntimes())
    } catch (error) {
      return err({
        code: 'ACP_PROTOCOL_ERROR',
        message: error instanceof Error ? error.message : '探测本机 Agent 运行时失败',
      })
    }
  })
  ipcMain.handle(ACP_V1_IPC.getCapabilities, (event, payload?: { runtimeId?: string }) =>
    withAcpChatContext(event.sender, { runtimeId: payload?.runtimeId, createIfMissing: false }, () => ok(getAcpV1Capabilities())),
  )
  ipcMain.handle(ACP_V1_IPC.getRuntimeStates, (event) => {
    ensureWindowDestroyedCleanup(event.sender)
    return ok(listLiveWindowRuntimeSnapshots(event.sender.id))
  })
  ipcMain.handle(ACP_V1_IPC.replaySessionEvents, (event, payload: AcpReplaySessionEventsPayload) => {
    const runtimeId = normalizeChatRuntimeId(payload?.runtimeId)
    const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
    if (!runtimeId || !sessionId) {
      return err({ code: 'INVALID_ARGUMENT', message: 'replaySessionEvents 需要有效的 runtimeId 与 sessionId' })
    }
    return withAcpChatContext(event.sender, { runtimeId, sessionId }, async () => {
      const foreign = foreignSessionError(sessionId, runtimeId)
      if (foreign) return foreign
      return ok(await getAcpSessionJournal().replaySince(runtimeId, sessionId, payload?.sinceSeq ?? 0))
    })
  })
  ipcMain.handle(ACP_V1_IPC.disconnectRuntime, (event, payload?: AcpDisconnectRuntimePayload) =>
    disconnectWindowRuntimes(event.sender, payload),
  )
  ipcMain.handle(ACP_V1_IPC.setActiveRuntime, (event, runtimeId: string) => {
    const normalized = normalizeChatRuntimeId(runtimeId)
    if (normalized) {
      setWindowActiveRuntime(event.sender.id, normalized)
    }
    return ok(undefined)
  })
  ipcMain.handle(ACP_V1_IPC.logout, (event, payload?: { runtimeId?: string }) =>
    withAcpChatContext(event.sender, { runtimeId: payload?.runtimeId, createIfMissing: false }, async () => {
      const runtimeId = currentAcpContext().runtimeId
      const res = await logoutAcp()
      if (res.ok && runtimeId) {
        await acpRuntimeHub.evict(windowScopeId(event.sender.id), runtimeId, 'manual')
      }
      return res
    }),
  )
  ipcMain.handle(ACP_V1_IPC.setMode, (event, payload: { runtimeId?: string; sessionId: string; modeId: string }) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId, sessionId: payload?.sessionId, createIfMissing: false },
      () => sessionError(payload?.sessionId, false, payload?.runtimeId) ?? setAcpSessionMode(payload),
    ),
  )
  ipcMain.handle(ACP_V1_IPC.listSessions, (event, payload?: { runtimeId?: string; cwd?: string; cursor?: string; archived?: boolean }) =>
    withAcpChatContext(event.sender, { runtimeId: payload?.runtimeId, createIfMissing: false }, () => listAcpSessions(payload)),
  )
  ipcMain.handle(ACP_V1_IPC.deleteSession, (event, payload: { runtimeId?: string; sessionId: string }) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId, sessionId: payload?.sessionId, createIfMissing: false },
      () => foreignSessionError(payload?.sessionId, payload?.runtimeId) ?? deleteAcpSession(payload),
    ),
  )
  ipcMain.handle(ACP_V1_IPC.setSessionTitle, (event, payload: { runtimeId?: string; sessionId: string; title: string }) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId, sessionId: payload?.sessionId, createIfMissing: false },
      () => foreignSessionError(payload?.sessionId, payload?.runtimeId) ?? setAcpSessionTitle(payload),
    ),
  )
  ipcMain.handle(ACP_V1_IPC.archiveSession, (event, payload: { runtimeId?: string; sessionId: string }) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId, sessionId: payload?.sessionId, createIfMissing: false },
      () => foreignSessionError(payload?.sessionId, payload?.runtimeId) ?? archiveAcpSession(payload),
    ),
  )
  ipcMain.handle(ACP_V1_IPC.unarchiveSession, (event, payload: { runtimeId?: string; sessionId: string }) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId, sessionId: payload?.sessionId, createIfMissing: false },
      () => foreignSessionError(payload?.sessionId, payload?.runtimeId) ?? unarchiveAcpSession(payload),
    ),
  )
  ipcMain.handle(ACP_V1_IPC.steerSession, (event, payload) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId, sessionId: payload?.sessionId, createIfMissing: false },
      () => sessionError(payload?.sessionId, false, payload?.runtimeId) ?? steerAcpSession(payload),
    ),
  )
  ipcMain.handle(ACP_V1_IPC.compactSession, (event, payload) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId, sessionId: payload?.sessionId, createIfMissing: false },
      () => sessionError(payload?.sessionId, false, payload?.runtimeId) ?? compactAcpSession(payload),
    ),
  )
  ipcMain.handle(ACP_V1_IPC.forkSession, (event, payload) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId, sessionId: payload?.sessionId, createIfMissing: false },
      () => sessionError(payload?.sessionId, false, payload?.runtimeId) ?? forkAcpSession(payload),
    ),
  )
  ipcMain.handle(ACP_V1_IPC.rewindSession, (event, payload) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId, sessionId: payload?.sessionId, createIfMissing: false },
      () => sessionError(payload?.sessionId, false, payload?.runtimeId) ?? rewindAcpSession(payload),
    ),
  )
  ipcMain.handle(ACP_V1_IPC.getQuota, (event, payload) =>
    withAcpChatContext(
      event.sender,
      { runtimeId: payload?.runtimeId, sessionId: payload?.sessionId, createIfMissing: false },
      () => getAcpQuota(payload),
    ),
  )
  ipcMain.handle(ACP_V1_IPC.setAntigravityMcpWriteTrust, (event, enabled: boolean) => {
    const allow = enabled === true
    getWindowMcpPrefs(event.sender.id).antigravityTrustMontreeWrites = allow
    const contexts = listWindowAcpContexts(event.sender.id, 'chat')
    if (contexts.length === 0) {
      return withAcpWindow(event.sender, () => {
        setAntigravityTrustMontreeWrites(allow)
        return ok(undefined)
      })
    }
    for (const ctx of contexts) {
      runInAcpContext(ctx, () => setAntigravityTrustMontreeWrites(allow))
    }
    return ok(undefined)
  })
  ipcMain.handle(ACP_V1_IPC.setAutoApproveAllTools, (event, enabled: boolean) => {
    const allow = enabled === true
    getWindowMcpPrefs(event.sender.id).autoApproveAllTools = allow
    const contexts = listWindowAcpContexts(event.sender.id, 'chat')
    if (contexts.length === 0) {
      return withAcpWindow(event.sender, () => {
        setAcpAutoApproveAllTools(allow)
        return ok(undefined)
      })
    }
    for (const ctx of contexts) {
      runInAcpContext(ctx, () => setAcpAutoApproveAllTools(allow))
    }
    return ok(undefined)
  })
  ipcMain.handle(ACP_V1_IPC.setMcpCodeMode, async (event, mode: MontreeMcpCodeMode) => {
    const normalized = normalizeMontreeMcpCodeMode(mode)
    getWindowMcpPrefs(event.sender.id).mcpCodeMode = normalized
    const contexts = listWindowAcpContexts(event.sender.id, 'chat')
    if (contexts.length === 0) {
      return withAcpWindow(event.sender, async () => ok(await setAcpMcpCodeMode(normalized)))
    }
    let notified = 0
    for (const ctx of contexts) {
      const res = await runInAcpContext(ctx, () => setAcpMcpCodeMode(normalized))
      notified += res.notified
    }
    return ok({ notified })
  })
  ipcMain.handle(ACP_V1_IPC.setMcpDocumentProfile, async (event, profile: MontreeMcpDocumentProfile) => {
    const normalized = normalizeMontreeMcpDocumentProfile(profile)
    getWindowMcpPrefs(event.sender.id).mcpDocumentProfile = normalized
    const contexts = listWindowAcpContexts(event.sender.id, 'chat')
    if (contexts.length === 0) {
      return withAcpWindow(event.sender, async () => ok(await setAcpMcpDocumentProfile(normalized)))
    }
    let notified = 0
    for (const ctx of contexts) {
      const res = await runInAcpContext(ctx, () => setAcpMcpDocumentProfile(normalized))
      notified += res.notified
    }
    return ok({ notified })
  })
  ipcMain.handle(ACP_V1_IPC.setGenerativeUiEnabled, async (event, enabled: boolean) => {
    const normalized = normalizeMontreeGenerativeUiEnabled(enabled)
    getWindowMcpPrefs(event.sender.id).generativeUiEnabled = normalized
    const contexts = listWindowAcpContexts(event.sender.id, 'chat')
    if (contexts.length === 0) {
      return withAcpWindow(event.sender, async () => ok(await setAcpGenerativeUiEnabled(normalized)))
    }
    let notified = 0
    for (const ctx of contexts) {
      const res = await runInAcpContext(ctx, () => setAcpGenerativeUiEnabled(normalized))
      notified += res.notified
    }
    return ok({ notified })
  })
  ipcMain.handle(ACP_V1_IPC.recoverPresentOutputs, (event, items) => {
    const list = Array.isArray(items) ? items : []
    const recovered = new Map<string, string>()
    const contexts = listWindowAcpContexts(event.sender.id, 'chat')
    for (const ctx of contexts) {
      const found = runInAcpContext(ctx, () => acpState.presentResultCache.recoverItems(list))
      for (const item of found) {
        if (!recovered.has(item.toolCallId)) recovered.set(item.toolCallId, item.text)
      }
    }
    if (recovered.size < list.length) {
      const fallback = withAcpWindow(event.sender, () => acpState.presentResultCache.recoverItems(list))
      for (const item of fallback) {
        if (!recovered.has(item.toolCallId)) recovered.set(item.toolCallId, item.text)
      }
    }
    return ok([...recovered.entries()].map(([toolCallId, text]) => ({ toolCallId, text })))
  })
  ipcMain.handle(
    ACP_V1_IPC.readTerminalOutput,
    (event, payload: { terminalId: string; runtimeId?: string }) => {
      const terminalId = typeof payload?.terminalId === 'string' ? payload.terminalId.trim() : ''
      if (!terminalId) {
        return err({ code: 'INVALID_ARGUMENT', message: 'readTerminalOutput 需要有效的 terminalId' })
      }
      const contexts = listWindowAcpContexts(event.sender.id, 'chat')
      const preferredRid = normalizeChatRuntimeId(payload?.runtimeId)
      const ordered = preferredRid
        ? [
            ...contexts.filter((ctx) => ctx.runtimeId === preferredRid),
            ...contexts.filter((ctx) => ctx.runtimeId !== preferredRid),
          ]
        : contexts
      for (const ctx of ordered) {
        const snapshot = runInAcpContext(ctx, () => {
          try {
            return acpState.terminalManager.getOutput(terminalId)
          } catch {
            return acpState.releasedTerminalOutputs.get(terminalId) ?? null
          }
        })
        if (snapshot) return ok(snapshot)
      }
      return err({ code: 'NOT_FOUND', message: '终端输出已释放或不存在' })
    },
  )
  ipcMain.handle(
    ACP_V1_IPC.killTerminal,
    (event, payload: { terminalId: string; runtimeId?: string }) => {
      const terminalId = typeof payload?.terminalId === 'string' ? payload.terminalId.trim() : ''
      if (!terminalId) {
        return err({ code: 'INVALID_ARGUMENT', message: 'killTerminal 需要有效的 terminalId' })
      }
      const contexts = listWindowAcpContexts(event.sender.id, 'chat')
      const preferredRid = normalizeChatRuntimeId(payload?.runtimeId)
      const ordered = preferredRid
        ? [
            ...contexts.filter((ctx) => ctx.runtimeId === preferredRid),
            ...contexts.filter((ctx) => ctx.runtimeId !== preferredRid),
          ]
        : contexts
      for (const ctx of ordered) {
        try {
          runInAcpContext(ctx, () => {
            acpState.terminalManager.kill(terminalId)
          })
          return ok(undefined)
        } catch {
          // Try next live runtime context in the same window.
        }
      }
      return err({ code: 'NOT_FOUND', message: '终端已释放或不存在' })
    },
  )

  const translation = <T>(event: IpcMainInvokeEvent, runtimeId: string, action: () => T) => {
    if (!BrowserWindow.fromWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      return err({ code: 'FORBIDDEN', message: '仅允许应用主窗口使用翻译' })
    }
    if (typeof runtimeId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(runtimeId)) {
      return err({ code: 'INVALID_ARGUMENT', message: '翻译 Agent 无效' })
    }
    return withAcpWindow(event.sender, action, runtimeId)
  }
  ipcMain.handle(TRANSLATION_IPC.connect, (event, runtimeId: string) => translation(event, runtimeId, () => connectAcp({ runtimeId })))
  ipcMain.handle(TRANSLATION_IPC.authenticate, (event, payload: Parameters<TranslationAPI['authenticate']>[0]) => translation(event, payload?.runtimeId, () => authenticateAcp(payload)))
  ipcMain.handle(TRANSLATION_IPC.sessionNew, (event, payload: Parameters<TranslationAPI['sessionNew']>[0]) => translation(event, payload?.runtimeId, () => createAcpSession(payload.cwd)))
  ipcMain.handle(TRANSLATION_IPC.loadSession, (event, payload: Parameters<TranslationAPI['loadSession']>[0]) => translation(event, payload?.runtimeId, () => sessionError(payload.sessionId) ?? loadAcpSession(payload)))
  ipcMain.handle(TRANSLATION_IPC.prompt, (event, payload: Parameters<TranslationAPI['prompt']>[0]) => translation(event, payload?.runtimeId, async () => {
    const invalid = sessionError(payload.sessionId)
    if (invalid) return invalid
    let close: () => void
    try { close = openTranslationOutput(payload.requestId, payload.sessionId) }
    catch { return err({ code: 'INVALID_ARGUMENT', message: '翻译请求无效或重复' }) }
    try { return await promptAcp(payload) } finally { close() }
  }))
  ipcMain.handle(TRANSLATION_IPC.setConfigOption, (event, payload: Parameters<TranslationAPI['setConfigOption']>[0]) => translation(event, payload?.runtimeId, () => sessionError(payload.sessionId) ?? setAcpConfigOption(payload)))
}
