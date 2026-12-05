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
  setAcpSessionMode, listAcpSessions, deleteAcpSession, setAntigravityTrustMontreeWrites, setAcpMcpCodeMode, setAcpMcpDocumentProfile, setAcpGenerativeUiEnabled,
} from '../services/acp/acp-client'
import { ACP_V1_IPC, type AcpSnapshotProgressPayload } from '../../contracts/acp'
import { currentAcpContext, getAcpContext, listAcpContexts, runInAcpContext, forgetAcpContext, type AcpContext } from '../services/acp/acp-context'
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

/** Trusted IPC sender chooses the scope; renderer-supplied IDs never choose another window. */
export function withAcpWindow<T>(sender: WebContents, callback: () => T, translationRuntime?: string): T {
  // 上下文 ID 同时用于沙箱目录名，保持 Windows 文件名兼容。
  const context = getAcpContext(`window-${sender.id}${translationRuntime ? `-translation-${translationRuntime}` : ''}`)
  context.purpose = translationRuntime ? 'translation' : 'chat'
  return runInAcpContext(context, () => {
    if (!registered.has(context)) {
      registered.add(context)
      const send = (channel: string, payload: unknown) => {
        if (!sender.isDestroyed() && !context.closed) sender.send(channel, payload)
      }
      if (!translationRuntime) {
        setElicitationBridge(event => send(ACP_ELICITATION_IPC.event, event))
        sender.on('render-process-gone', () => runInAcpContext(context, () => cancelElicitations()))
        sender.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
          if (isMainFrame && !isInPlace) runInAcpContext(context, () => cancelElicitations())
        })
      }
      onAcpSessionUpdate((event) => send(translationRuntime ? TRANSLATION_IPC.update : IPC.ACP_SESSION_UPDATE,
        translationRuntime ? { ...event, runtimeId: translationRuntime } : event))
      onAcpStatusChanged((event) => send(translationRuntime ? TRANSLATION_IPC.status : IPC.ACP_STATUS_CHANGED,
        translationRuntime ? { ...event, runtimeId: translationRuntime } : event))
      if (translationRuntime) onTranslationOutput((event) => send(TRANSLATION_IPC.output, { ...event, runtimeId: translationRuntime }))
      const snapshotGate = createSnapshotGate(MAX_SNAPSHOT_IN_FLIGHT)
      setAcpPermissionBridge(({ requestId, sessionId, params }) => new Promise((resolve) => {
        // 翻译只处理传入的选中文字，不申请工作区工具权限。
        if (translationRuntime) {
          const option = isTranslationOutputPermission(params.toolCall as Record<string, unknown> | undefined)
            ? (params.options as Array<{ kind: string; optionId: string }> | undefined)?.find((item) => item.kind === 'allow_once') : undefined
          resolve(option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' })
          return
        }
        if (sender.isDestroyed() || context.closed) { resolve({ outcome: 'cancelled' }); return }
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
          resolve(outcome)
        }
        const destroyed = () => finish({ outcome: 'cancelled' })
        const handler = (event: Electron.IpcMainEvent, payload: AcpPermissionResponsePayload) => {
          if (event.sender.id === sender.id && payload?.requestId === requestId) finish(payload.outcome)
        }
        ipcMain.on(IPC.ACP_PERMISSION_RESPONSE, handler)
        sender.once('destroyed', destroyed)
        const toolCall = params.toolCall as Record<string, unknown> | undefined
        send(IPC.ACP_PERMISSION_REQUEST, { requestId, sessionId, toolCall, options: params.options, rawParams: params, summary: toolCall?.title ?? '工具调用' })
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
      sender.once('destroyed', () => {
        runInAcpContext(context, () => cancelElicitations())
        context.closed = true
        void runInAcpContext(context, async () => {
          acpState.connectGeneration += 1
          // destroyed 早于 window-all-closed：先摘桥，避免迟到响应写入 kill 已 end 的 stdin。
          detachSdkStreamNow()
          disposeContextAcpProcesses()
          try { await disconnectAcp(undefined, { killProcess: true }) }
          finally {
            await stopWindowMcpServers()
            acpState.sessionUpdateListeners.clear()
            acpState.statusListeners.clear()
            acpState.snapshotBridge = null
            acpState.permissionBridge = null
            forgetAcpContext(context)
          }
        }).catch((error) => console.error('[acp] 窗口 Agent 清理失败', error))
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
    return callback()
  })
}

function sessionError(sessionId: string | undefined, restoring = false, runtimeId = acpState.runtimeId): Result<never, AppError> | undefined {
  if (!sessionId) return undefined
  if (ownsAcpSession(sessionId, runtimeId)) return undefined
  const context = currentAcpContext()
  const foreign = listAcpContexts().some((other) => other !== context && !other.closed
    && (other.purpose ?? 'chat') === (context.purpose ?? 'chat') && ownsAcpSession(sessionId, runtimeId, other))
  if (foreign || !restoring) {
    return err({ code: 'ACP_PROTOCOL_ERROR', message: '该 Agent 会话不属于当前窗口，请在当前窗口新建对话' })
  }
  return undefined
}

function foreignSessionError(sessionId: string | undefined, runtimeId = acpState.runtimeId): Result<never, AppError> | undefined {
  if (!sessionId) return undefined
  const context = currentAcpContext()
  const foreign = listAcpContexts().some((other) => other !== context && !other.closed
    && (other.purpose ?? 'chat') === (context.purpose ?? 'chat') && ownsAcpSession(sessionId, runtimeId, other))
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

export function registerAcpWindowHandlers(): void {
  ipcMain.handle(ACP_ELICITATION_IPC.respond, (event, reply: ElicitationReply) => withAcpWindow(event.sender, () => respondElicitation(reply)))
  ipcMain.handle(ACP_ELICITATION_IPC.openUrl, (event, id: string) => {
    if (!BrowserWindow.fromWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      return err({ code: 'FORBIDDEN', message: '仅允许应用主窗口打开认证链接' })
    }
    return withAcpWindow(event.sender, () => openElicitationUrl(id))
  })
  ipcMain.handle(IPC.ACP_CONNECT, (event, payload: AcpConnectPayload) => withAcpWindow(event.sender, () => restoreOwnedSession(payload.resumeSessionId, payload.runtimeId, () => connectAcp(payload))))
  ipcMain.handle(IPC.ACP_AUTHENTICATE, (event, payload: AcpAuthenticatePayload) => withAcpWindow(event.sender, () => authenticateAcp(payload)))
  ipcMain.handle(IPC.ACP_LOAD_SESSION, (event, payload: AcpLoadSessionPayload) => withAcpWindow(event.sender, () => restoreOwnedSession(payload.sessionId, acpState.runtimeId, () => loadAcpSession(payload))))
  ipcMain.handle(IPC.ACP_DISCONNECT, (event) => withAcpWindow(event.sender, () => disconnectAcp()))
  ipcMain.handle(IPC.ACP_SESSION_NEW, (event, payload?: AcpSessionNewPayload) => withAcpWindow(event.sender, () => createAcpSession(payload?.cwd, payload?.toolScope === 'toc' ? 'toc' : 'full')))
  ipcMain.handle(IPC.ACP_PROMPT, (event, payload: AcpPromptPayload) => withAcpWindow(event.sender, () => sessionError(payload.sessionId) ?? promptAcp(payload)))
  ipcMain.handle(IPC.ACP_CANCEL, (event, payload: AcpCancelPayload) => withAcpWindow(event.sender, () => sessionError(payload.sessionId) ?? cancelAcp(payload)))
  ipcMain.handle(IPC.ACP_SET_CONFIG_OPTION, (event, payload: AcpSetConfigOptionPayload) => withAcpWindow(event.sender, () => sessionError(payload.sessionId) ?? setAcpConfigOption(payload)))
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
  ipcMain.handle(ACP_V1_IPC.getCapabilities, (event) => withAcpWindow(event.sender, () => ok(getAcpV1Capabilities())))
  ipcMain.handle(ACP_V1_IPC.logout, (event) => withAcpWindow(event.sender, () => logoutAcp()))
  ipcMain.handle(ACP_V1_IPC.setMode, (event, payload: { sessionId: string; modeId: string }) => withAcpWindow(event.sender, () => sessionError(payload?.sessionId) ?? setAcpSessionMode(payload)))
  ipcMain.handle(ACP_V1_IPC.listSessions, (event, payload?: { cwd?: string; cursor?: string }) => withAcpWindow(event.sender, () => listAcpSessions(payload)))
  ipcMain.handle(ACP_V1_IPC.deleteSession, (event, payload: { sessionId: string }) => withAcpWindow(event.sender, () => foreignSessionError(payload?.sessionId) ?? deleteAcpSession(payload)))
  ipcMain.handle(ACP_V1_IPC.steerSession, (event, payload) => withAcpWindow(event.sender, () => sessionError(payload?.sessionId) ?? steerAcpSession(payload)))
  ipcMain.handle(ACP_V1_IPC.compactSession, (event, payload) => withAcpWindow(event.sender, () => sessionError(payload?.sessionId) ?? compactAcpSession(payload)))
  ipcMain.handle(ACP_V1_IPC.forkSession, (event, payload) => withAcpWindow(event.sender, () => sessionError(payload?.sessionId) ?? forkAcpSession(payload)))
  ipcMain.handle(ACP_V1_IPC.rewindSession, (event, payload) => withAcpWindow(event.sender, () => sessionError(payload?.sessionId) ?? rewindAcpSession(payload)))
  ipcMain.handle(ACP_V1_IPC.getQuota, (event, payload) => withAcpWindow(event.sender, () => getAcpQuota(payload)))
  ipcMain.handle(ACP_V1_IPC.setAntigravityMcpWriteTrust, (event, enabled: boolean) => withAcpWindow(event.sender, () => {
    setAntigravityTrustMontreeWrites(enabled === true)
    return ok(undefined)
  }))
  ipcMain.handle(ACP_V1_IPC.setMcpCodeMode, (event, mode) => withAcpWindow(event.sender, async () => ok(await setAcpMcpCodeMode(mode))))
  ipcMain.handle(ACP_V1_IPC.setMcpDocumentProfile, (event, profile) => withAcpWindow(event.sender, async () => ok(await setAcpMcpDocumentProfile(profile))))
  ipcMain.handle(ACP_V1_IPC.setGenerativeUiEnabled, (event, enabled) => withAcpWindow(event.sender, async () => ok(await setAcpGenerativeUiEnabled(enabled))))
  ipcMain.handle(ACP_V1_IPC.recoverPresentOutputs, (event, items) =>
    withAcpWindow(event.sender, () => ok(acpState.presentResultCache.recoverItems(Array.isArray(items) ? items : []))),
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
