import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { beforeAll, afterEach, describe, expect, it, vi } from 'vitest'
import { IPC, ok } from '@montree/contracts'
import { ACP_ELICITATION_IPC } from '../../contracts/acp-elicitation'
import { ACP_V1_IPC } from '../../contracts/acp'
import { TRANSLATION_IPC } from '../../contracts/translation'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  connect: vi.fn(),
  disconnect: vi.fn(async () => ok(undefined)),
  logout: vi.fn(async () => ok(undefined)),
  steer: vi.fn(async () => ok(undefined)),
  compact: vi.fn(async () => ok(undefined)),
  fork: vi.fn(async () => ok({ sessionId: 'forked-1', configOptions: [] })),
  rewind: vi.fn(async () => ok(undefined)),
  quota: vi.fn(async () => ok({ runtimeId: 'codex-native', status: 'ok' as const, updatedAt: 100 })),
  openExternal: vi.fn(async () => undefined),
}))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const ipc = new EventEmitter() as EventEmitter & { handle: (name: string, fn: (...args: any[]) => any) => void }
  ipc.handle = (name, fn) => mocks.handlers.set(name, fn)
  return {
    ipcMain: ipc,
    BrowserWindow: { fromWebContents: (sender: unknown) => sender },
    shell: { openExternal: mocks.openExternal },
    app: { getPath: () => process.cwd(), getVersion: () => 'test' },
  }
})
vi.mock('../services/acp/acp-connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/acp/acp-connection')>()
  return {
    connectAcp: mocks.connect,
    disconnectAcp: mocks.disconnect,
    authenticateAcp: vi.fn(),
    logoutAcp: mocks.logout,
    detachSdkStreamNow: actual.detachSdkStreamNow,
    setAntigravityTrustMontreeWrites: actual.setAntigravityTrustMontreeWrites,
    setAcpAutoApproveAllTools: actual.setAcpAutoApproveAllTools,
    setAcpMcpCodeMode: actual.setAcpMcpCodeMode,
    setAcpMcpDocumentProfile: actual.setAcpMcpDocumentProfile,
    setAcpGenerativeUiEnabled: actual.setAcpGenerativeUiEnabled,
  }
})
vi.mock('../services/acp/acp-session-ops', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/acp/acp-session-ops')>()
  return {
    ...actual,
    steerAcpSession: mocks.steer,
    compactAcpSession: mocks.compact,
    forkAcpSession: mocks.fork,
    rewindAcpSession: mocks.rewind,
    getAcpQuota: mocks.quota,
  }
})
vi.mock('../services/acp/process-manager', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/acp/process-manager')>(),
  disposeContextAcpProcesses: vi.fn(),
}))
vi.mock('../services/reader-screenshot-service', () => ({ captureReaderViewport: vi.fn() }))
import { ipcMain, type WebContents } from 'electron'
import {
  acpRuntimeHub,
  registerAcpWindowHandlers,
  withAcpWindow,
  withExistingAcpChatContext,
  MAX_SNAPSHOT_IN_FLIGHT,
} from './acp-window-handlers'
import { acpState, setStatus, getAcpState, claimAcpSession, ownsAcpSession } from '../services/acp/acp-state'
import { handleSnapshotRequest, handlePermissionRequest, emitSessionUpdate } from '../services/acp/acp-bridges'
import { currentAcpContext, getAcpContext, forgetAcpContext } from '../services/acp/acp-context'
import { disposeContextAcpProcesses } from '../services/acp/process-manager'
import { createSdkStreamHandle } from '../services/acp/sdk-client'
import { requestElicitation } from '../services/acp/elicitation'

let nextId = 800
const windows: FakeWindow[] = []
class FakeWindow extends EventEmitter {
  mainFrame = {}
  id = ++nextId
  destroyed = false
  sent: Array<{ channel: string; payload: any }> = []
  isDestroyed() { return this.destroyed }
  send(channel: string, payload: unknown) { this.sent.push({ channel, payload }) }
  get webContents() { return this as unknown as WebContents }
  destroy() { this.destroyed = true; this.emit('destroyed') }
}
const window = () => { const value = new FakeWindow(); windows.push(value); return value }
const invoke = (sender: FakeWindow, channel: string, payload?: unknown) => mocks.handlers.get(channel)!({ sender: sender.webContents, senderFrame: sender.mainFrame }, payload)
beforeAll(registerAcpWindowHandlers)
afterEach(async () => {
  windows.splice(0).forEach((window) => { window.destroy(); forgetAcpContext(getAcpContext(`window-${window.id}`)) })
  await Promise.resolve()
  mocks.connect.mockReset()
  mocks.logout.mockReset().mockResolvedValue(ok(undefined))
  mocks.openExternal.mockReset().mockResolvedValue(undefined)
  vi.mocked(disposeContextAcpProcesses).mockReset()
})

describe('window-owned ACP IPC', () => {
  it('elicitation answers only settle the owning window and renderer loss closes pending forms', async () => {
    const a = window(), b = window()
    const form = { mode: 'form' as const, sessionId: 's1', message: '选择策略', requestedSchema: { properties: { strategy: { type: 'string', enum: ['clone', 'mirror'] } }, required: ['strategy'] } }
    const pending = withAcpWindow(a.webContents, () => requestElicitation(form, new AbortController().signal))
    const event = a.sent.find(event => event.channel === ACP_ELICITATION_IPC.event)!.payload
    const reply = { id: event.request.id, response: { action: 'accept', content: { strategy: 'mirror' } } }
    expect((await invoke(b, ACP_ELICITATION_IPC.respond, reply)).ok).toBe(false)
    expect((await invoke(a, ACP_ELICITATION_IPC.respond, reply)).ok).toBe(true)
    expect(await pending).toEqual(reply.response)
    expect((await invoke(a, ACP_ELICITATION_IPC.respond, reply)).ok).toBe(false)
    const crashed = withAcpWindow(a.webContents, () => requestElicitation(form, new AbortController().signal))
    a.emit('render-process-gone')
    expect(await crashed).toEqual({ action: 'cancel' })
    const navigated = withAcpWindow(a.webContents, () => requestElicitation(form, new AbortController().signal))
    a.emit('did-start-navigation', {}, 'file:///reload', false, true)
    expect(await navigated).toEqual({ action: 'cancel' })
  })
  it('翻译连接及事件独立于同窗口主聊天，跨用途会话不可操作', async () => {
    const owner = window()
    withAcpWindow(owner.webContents, () => { acpState.runtimeId = 'opencode'; acpState.sessionId = 'main'; claimAcpSession('main') })
    mocks.connect.mockImplementation(async () => {
      expect(currentAcpContext().id).toBe(`window-${owner.id}-translation-opencode`)
      acpState.runtimeId = 'opencode'
      acpState.sessionId = 'translation'
      claimAcpSession('translation')
      setStatus('connected')
      return ok({ phase: 'ready', sessionId: 'translation', configOptions: [] })
    })
    expect((await invoke(owner, TRANSLATION_IPC.connect, 'opencode')).ok).toBe(true)
    expect(getAcpState(getAcpContext(`window-${owner.id}`)).sessionId).toBe('main')
    expect(owner.sent.some((event) => event.channel === IPC.ACP_STATUS_CHANGED)).toBe(false)
    expect(owner.sent.some((event) => event.channel === TRANSLATION_IPC.status)).toBe(true)
    expect((await invoke(owner, TRANSLATION_IPC.prompt, { runtimeId: 'opencode', sessionId: 'main', prompt: [] })).ok).toBe(false)
    const blocked = await mocks.handlers.get(TRANSLATION_IPC.connect)!({ sender: owner.webContents, senderFrame: {} }, 'opencode')
    expect(blocked.error.code).toBe('FORBIDDEN')
  })

  it('翻译的同名会话不会阻止主聊天恢复自己的历史会话', async () => {
    const owner = window()
    withAcpWindow(owner.webContents, () => {
      acpState.runtimeId = 'opencode'
      claimAcpSession('repeated-id')
    }, 'opencode')
    mocks.connect.mockImplementation(async () => ok({ phase: 'ready', sessionId: 'repeated-id', configOptions: [] }))
    expect((await invoke(owner, IPC.ACP_CONNECT, { runtimeId: 'opencode', resumeSessionId: 'repeated-id' })).ok).toBe(true)
  })
  it('窗口销毁后迟到的 SDK 写入不再到达已结束的子进程 stdin，也不影响其他窗口', async () => {
    const a = window(), b = window()
    const makeChild = () => ({ stdin: new PassThrough(), stdout: new PassThrough() }) as unknown as ChildProcessWithoutNullStreams
    const childA = makeChild(), childB = makeChild()
    const errors: Error[] = []
    childA.stdin.on('error', error => errors.push(error))
    const handleA = createSdkStreamHandle(childA), handleB = createSdkStreamHandle(childB)
    withAcpWindow(a.webContents, () => { acpState.sdkStream = handleA })
    withAcpWindow(b.webContents, () => { acpState.sdkStream = handleB })
    const writerA = handleA.stream.writable.getWriter()
    const writerB = handleB.stream.writable.getWriter()
    const writesA = vi.spyOn(childA.stdin, 'write')
    const writesB = vi.spyOn(childB.stdin, 'write')
    vi.mocked(disposeContextAcpProcesses).mockImplementation(() => {
      if (currentAcpContext().id === `window-${a.id}`) childA.stdin.end()
    })
    try {
      a.destroy()
      // SDK 收尾/权限响应在窗口 destroyed 之后才排到，模拟截图中的退出竞态。
      await writerA.write({ jsonrpc: '2.0', id: 1, result: { outcome: 'cancelled' } } as never).catch(() => undefined)
      await new Promise(resolve => setImmediate(resolve))
      expect(writesA).not.toHaveBeenCalled()
      expect(errors).toEqual([])
      expect(getAcpState(getAcpContext(`window-${b.id}`)).sdkStream).toBe(handleB)
      await writerB.write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'b' } } as never)
      expect(writesB).toHaveBeenCalled()
      expect(childB.stdin.writableEnded).toBe(false)
    } finally {
      handleA.dispose()
      handleB.dispose()
      writerA.releaseLock()
      writerB.releaseLock()
      writesA.mockRestore()
      writesB.mockRestore()
      childA.stdin.destroy()
      childB.stdin.destroy()
      childA.stdout.destroy()
      childB.stdout.destroy()
    }
  })

  it('status and streamed updates reach only their owner, even when another window connects last', () => {
    const a = window(), b = window()
    withAcpWindow(a.webContents, () => { acpState.sessionId = 'a' })
    withAcpWindow(b.webContents, () => { acpState.sessionId = 'b' })
    withAcpWindow(a.webContents, () => {
      setStatus('connected')
      emitSessionUpdate({ sessionId: 'a', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'a only' } } })
    })
    expect(a.sent.map((event) => event.channel)).toEqual([IPC.ACP_STATUS_CHANGED, IPC.ACP_SESSION_UPDATE])
    expect(b.sent).toEqual([])
    expect(getAcpState(getAcpContext(`window-${b.id}`)).sessionId).toBe('b')
  })

  it('equal snapshot IDs resolve only the matching sender; owner closure rejects without a focused-window fallback', async () => {
    const a = window(), b = window()
    const pendingA = withAcpWindow(a.webContents, () => handleSnapshotRequest('viewport.txt'))
    const pendingB = withAcpWindow(b.webContents, () => handleSnapshotRequest('viewport.txt'))
    expect(a.sent[0].payload.requestId).toBe(b.sent[0].payload.requestId)
    let bResolved = false
    void pendingB.then(() => { bResolved = true })
    ipcMain.emit(IPC.ACP_SNAPSHOT_RESPONSE, { sender: a.webContents }, { requestId: 1, ok: true, content: 'a document' })
    expect(await pendingA).toBe('a document')
    expect(bResolved).toBe(false)
    ipcMain.emit(IPC.ACP_SNAPSHOT_RESPONSE, { sender: b.webContents }, { requestId: 1, ok: true, content: 'b document' })
    expect(await pendingB).toBe('b document')
    const pendingClose = withAcpWindow(a.webContents, () => handleSnapshotRequest('viewport.txt'))
    const rejected = expect(pendingClose).rejects.toThrow('窗口已关闭')
    a.destroy()
    await rejected
    expect(b.sent).toHaveLength(1)
  })

  it('同窗口快照并发限流：超限排队，释放后放行且监听器归零', async () => {
    const a = window()
    withAcpWindow(a.webContents, () => {})
    // 基线 = 每窗唯一的上下文销毁守卫；桥接监听器必须全部归零到它
    const baseline = a.listenerCount('destroyed')
    expect(baseline).toBe(1)
    const pendings = Array.from({ length: MAX_SNAPSHOT_IN_FLIGHT + 2 }, () =>
      withAcpWindow(a.webContents, () => handleSnapshotRequest('viewport.txt')),
    )
    const sentOf = () => a.sent.filter((s) => s.channel === IPC.ACP_SNAPSHOT_REQUEST)
    const respond = (requestId: number, content: string) => {
      ipcMain.emit(IPC.ACP_SNAPSHOT_RESPONSE, { sender: a.webContents }, { requestId, ok: true, content })
    }
    // 前 4 个同步发出（无竞争快路径），第 5、6 个排队
    expect(sentOf()).toHaveLength(MAX_SNAPSHOT_IN_FLIGHT)
    const results: string[] = []
    pendings.forEach((p, i) => void p.then((v) => { results[i] = v as string }))
    // 回前 4 个：第 5、6 个依次放行发出
    for (const s of sentOf()) respond(s.payload.requestId, `c-${s.payload.requestId}`)
    await expect.poll(() => sentOf().length).toBe(MAX_SNAPSHOT_IN_FLIGHT + 2)
    // 回剩下 2 个：6 个全决议，destroyed 监听器回到基线（无堆积）
    for (const s of sentOf().slice(MAX_SNAPSHOT_IN_FLIGHT)) respond(s.payload.requestId, `c-${s.payload.requestId}`)
    await expect.poll(() => results.filter(Boolean)).toHaveLength(MAX_SNAPSHOT_IN_FLIGHT + 2)
    expect(results.every((v) => typeof v === 'string')).toBe(true)
    expect(a.listenerCount('destroyed')).toBe(baseline)
    await Promise.all(pendings)
  })

  it('permission IDs cannot approve another window; closure cancels pending approval', async () => {
    const a = window(), b = window()
    const params = { toolCall: { title: 'test' }, options: [{ optionId: 'allow', kind: 'allow_once' }] }
    const pa = withAcpWindow(a.webContents, () => handlePermissionRequest('a', params))
    const pb = withAcpWindow(b.webContents, () => handlePermissionRequest('b', params))
    let bResolved = false
    void pb.then(() => { bResolved = true })
    ipcMain.emit(IPC.ACP_PERMISSION_RESPONSE, { sender: a.webContents }, { requestId: 1, outcome: { outcome: 'selected', optionId: 'allow' } })
    expect(await pa).toEqual({ outcome: 'selected', optionId: 'allow' })
    expect(bResolved).toBe(false)
    b.destroy()
    expect(await pb).toEqual({ outcome: 'cancelled' })
  })

  it('reserves a restoring session before await, rejects another window and releases failed claims', async () => {
    const a = window(), b = window()
    let finish!: (value: any) => void
    mocks.connect.mockImplementation(async () => {
      expect(currentAcpContext().id).toBe(`window-${a.id}-rt-opencode`)
      return await new Promise((resolve) => { finish = resolve })
    })
    const restoring = invoke(a, IPC.ACP_CONNECT, { runtimeId: 'opencode', resumeSessionId: 'shared-history' })
    expect((await invoke(b, IPC.ACP_CONNECT, { runtimeId: 'opencode', resumeSessionId: 'shared-history' })).ok).toBe(false)
    expect((await invoke(b, IPC.ACP_CONNECT, { runtimeId: 'opencode', resumeSessionId: ' shared-history ' })).ok).toBe(false)
    expect((await invoke(b, IPC.ACP_CANCEL, { sessionId: 'shared-history' })).ok).toBe(false)
    expect(mocks.connect).toHaveBeenCalledTimes(1)
    finish({ ok: false, error: { code: 'ACP_PROTOCOL_ERROR', message: 'fixture failure' } })
    await restoring
    expect(ownsAcpSession('shared-history', 'opencode', getAcpContext(`window-${a.id}-rt-opencode`))).toBe(false)
  })

  it('allows each connection to use its own opaque ID when independent Agents return identical IDs', async () => {
    const a = window(), b = window()
    for (const sender of [a, b]) withAcpWindow(sender.webContents, () => { acpState.runtimeId = 'opencode'; claimAcpSession('session-1') })
    // The ownership guard permits both; the unconnected test SDK returns the next-layer error.
    for (const sender of [a, b]) expect((await invoke(sender, IPC.ACP_CANCEL, { sessionId: 'session-1' })).error.code).toBe('ACP_NOT_CONNECTED')
  })

  it('url elicitation openUrl honors main-frame and window isolation', async () => {
    const a = window(), b = window()
    const urlReq = { mode: 'url' as const, sessionId: 's1', elicitationId: 'e1', url: 'https://auth.example.com', message: '请登录' }
    const pending = withAcpWindow(a.webContents, () => requestElicitation(urlReq, new AbortController().signal))
    const event = a.sent.find((item) => item.channel === ACP_ELICITATION_IPC.event && item.payload.kind === 'request')!.payload
    expect((await mocks.handlers.get(ACP_ELICITATION_IPC.openUrl)!({ sender: a.webContents, senderFrame: {} }, event.request.id)).error.code).toBe('FORBIDDEN')
    expect((await invoke(b, ACP_ELICITATION_IPC.openUrl, event.request.id)).ok).toBe(false)
    expect((await invoke(a, ACP_ELICITATION_IPC.openUrl, event.request.id)).ok).toBe(true)
    expect(mocks.openExternal).toHaveBeenCalledWith('https://auth.example.com')
    await invoke(a, ACP_ELICITATION_IPC.respond, { id: event.request.id, response: { action: 'accept' } })
    expect(await pending).toEqual({ action: 'accept' })
  })

  it('ACP v1 IPC exposes capabilities, routes logout, and protects foreign window sessions on delete', async () => {
    const a = window(), b = window()
    withAcpWindow(a.webContents, () => {
      acpState.runtimeId = 'codex-acp'
      acpState.status = 'connected'
      acpState.logoutSupported = true
      acpState.listSessionsSupported = true
      acpState.deleteSessionSupported = true
    })
    withAcpWindow(b.webContents, () => {
      acpState.runtimeId = 'codex-acp'
      acpState.status = 'connected'
      acpState.deleteSessionSupported = true
      claimAcpSession('foreign-session')
    })
    const caps = await invoke(a, ACP_V1_IPC.getCapabilities)
    expect(caps).toEqual(ok({
      logout: true,
      listSessions: true,
      deleteSession: true,
      setSessionTitle: false,
      archiveSession: false,
      closeSession: false,
      setMode: true,
      steering: 'queue',
      compaction: false,
      compactionInstructions: false,
      fork: false,
      rewind: false,
      quota: false,
    }))
    expect((await invoke(a, ACP_V1_IPC.logout)).ok).toBe(true)
    expect(mocks.logout).toHaveBeenCalledTimes(1)
    expect((await invoke(a, ACP_V1_IPC.setSessionTitle, { sessionId: 'foreign-session', title: 'x' })).ok).toBe(false)
    expect((await invoke(a, ACP_V1_IPC.archiveSession, { sessionId: 'foreign-session' })).ok).toBe(false)
    expect((await invoke(a, ACP_V1_IPC.unarchiveSession, { sessionId: 'foreign-session' })).ok).toBe(false)
    expect((await invoke(a, ACP_V1_IPC.steerSession, { sessionId: 'foreign-session', prompt: [{ type: 'text', text: 'hi' }] })).ok).toBe(false)
    expect((await invoke(a, ACP_V1_IPC.compactSession, { sessionId: 'foreign-session' })).ok).toBe(false)
    expect((await invoke(a, ACP_V1_IPC.forkSession, { sessionId: 'foreign-session' })).ok).toBe(false)
    expect((await invoke(a, ACP_V1_IPC.rewindSession, { sessionId: 'foreign-session' })).ok).toBe(false)
    expect(mocks.steer).not.toHaveBeenCalled()
    expect(mocks.compact).not.toHaveBeenCalled()
    expect(mocks.fork).not.toHaveBeenCalled()
    expect(mocks.rewind).not.toHaveBeenCalled()

    withAcpWindow(a.webContents, () => { claimAcpSession('own-session') })
    expect((await invoke(a, ACP_V1_IPC.steerSession, { sessionId: 'own-session', prompt: [{ type: 'text', text: 'go' }] })).ok).toBe(true)
    expect((await invoke(a, ACP_V1_IPC.compactSession, { sessionId: 'own-session' })).ok).toBe(true)
    expect((await invoke(a, ACP_V1_IPC.forkSession, { sessionId: 'own-session' }))).toEqual(ok({ sessionId: 'forked-1', configOptions: [] }))
    expect((await invoke(a, ACP_V1_IPC.rewindSession, { sessionId: 'own-session', numTurns: 1 })).ok).toBe(true)
    expect((await invoke(a, ACP_V1_IPC.getQuota, { runtimeId: 'codex-native' }))).toEqual(ok({ runtimeId: 'codex-native', status: 'ok', updatedAt: 100 }))
    const blockedDelete = await invoke(a, ACP_V1_IPC.deleteSession, { sessionId: 'foreign-session' })
    expect(blockedDelete.ok).toBe(false)
    expect(blockedDelete.error.message).toContain('其他窗口')
    expect((await invoke(a, ACP_V1_IPC.setAntigravityMcpWriteTrust, true)).ok).toBe(true)
    expect(withAcpWindow(a.webContents, () => acpState.antigravityTrustMontreeWrites)).toBe(true)
    expect(withAcpWindow(b.webContents, () => acpState.antigravityTrustMontreeWrites)).toBe(false)
    expect((await invoke(a, ACP_V1_IPC.setAutoApproveAllTools, true)).ok).toBe(true)
    expect(withAcpWindow(a.webContents, () => acpState.autoApproveAllTools)).toBe(true)
    expect(withAcpWindow(b.webContents, () => acpState.autoApproveAllTools)).toBe(false)
    expect((await invoke(a, ACP_V1_IPC.setMcpCodeMode, 'full')).ok).toBe(true)
    expect(withAcpWindow(a.webContents, () => acpState.mcpCodeMode)).toBe('full')
    expect(withAcpWindow(b.webContents, () => acpState.mcpCodeMode)).toBe('read-only')
    expect((await invoke(a, ACP_V1_IPC.setMcpDocumentProfile, 'reader')).ok).toBe(true)
    expect(withAcpWindow(a.webContents, () => acpState.mcpDocumentProfile)).toBe('reader')
    expect(withAcpWindow(b.webContents, () => acpState.mcpDocumentProfile)).toBe('all')
    const discovery = await invoke(a, ACP_V1_IPC.discoverRuntimes)
    expect(discovery.ok).toBe(true)
    expect(Array.isArray(discovery.value.runtimes)).toBe(true)
  })

  it('threads snapshot progress and AbortSignal cancellation between main and renderer', async () => {
    const win = window()
    const abortController = new AbortController()
    const progress: Array<{ progress: number; total?: number; message?: string }> = []
    const { runWithSnapshotCallOptions } = await import('../services/acp/mcp/snapshot-call-context')

    const bridged = withAcpWindow(win.webContents, () =>
      runWithSnapshotCallOptions(
        {
          signal: abortController.signal,
          onProgress: (update) => progress.push(update),
        },
        () => handleSnapshotRequest('search', { query: 'hello' }),
      ),
    )

    const req = win.sent.find((item) => item.channel === IPC.ACP_SNAPSHOT_REQUEST && item.payload.args?.query === 'hello')!
    expect(req).toBeDefined()
    ipcMain.emit(ACP_V1_IPC.snapshotProgress, { sender: win.webContents }, {
      requestId: req.payload.requestId,
      progress: 2,
      total: 10,
      message: '第 2 章',
    })
    expect(progress).toEqual([{ progress: 2, total: 10, message: '第 2 章' }])

    abortController.abort()
    await expect(bridged).rejects.toThrow('取消')
    expect(win.sent.some((item) => item.channel === ACP_V1_IPC.snapshotCancel && item.payload.requestId === req.payload.requestId)).toBe(true)
  })

  it('recoverPresentOutputs restores cached MontreePresentResult scoped per window', async () => {
    const a = window()
    const b = window()
    const genUi = JSON.stringify({
      schemaVersion: 1,
      kind: 'gen-ui',
      id: 'present-gen-ui-win11111',
      title: '窗口 A 卡片',
      spec: { version: '0.10', root: 'r', elements: { r: { type: 'Text', props: { content: 'a' } } } },
    })

    withAcpWindow(a.webContents, () => {
      acpState.presentResultCache.record(genUi, 'call-win-a')
    })

    const resA = await invoke(a, ACP_V1_IPC.recoverPresentOutputs, [{ toolCallId: 'call-win-a', contentText: 'truncated' }])
    expect(resA).toEqual(ok([{ toolCallId: 'call-win-a', text: genUi }]))

    const resB = await invoke(b, ACP_V1_IPC.recoverPresentOutputs, [{ toolCallId: 'call-win-a', contentText: 'truncated' }])
    expect(resB).toEqual(ok([]))
  })

  it('keeps multiple runtimes alive concurrently in the same window and supports targeted/all disconnect and journal replay', async () => {
    const win = window()
    const { getAcpSessionJournal } = await import('../services/acp/acp-state')
    const disconnectedContexts: string[] = []

    mocks.connect.mockImplementation(async (payload: { runtimeId: string }) => {
      const ctx = currentAcpContext()
      acpState.runtimeId = payload.runtimeId
      acpState.status = 'connected'
      const sid = `sid-${payload.runtimeId}`
      acpState.sessionId = sid
      claimAcpSession(sid)
      return ok({ phase: 'ready', runtimeId: payload.runtimeId, protocolVersion: 1, sessionId: sid })
    })
    mocks.disconnect.mockImplementation(async () => {
      disconnectedContexts.push(currentAcpContext().id)
      acpState.status = 'disconnected'
      acpState.sessionId = null
      return ok(undefined)
    })

    // 1. Connect two runtimes in the same window: neither disconnects the other
    expect((await invoke(win, IPC.ACP_CONNECT, { runtimeId: 'codex-native' })).ok).toBe(true)
    expect((await invoke(win, IPC.ACP_CONNECT, { runtimeId: 'antigravity-cli' })).ok).toBe(true)
    expect(disconnectedContexts).toEqual([])

    // 2. getRuntimeStates returns snapshots for both live runtimes
    const statesRes = await invoke(win, ACP_V1_IPC.getRuntimeStates)
    expect(statesRes.ok).toBe(true)
    const runtimeIds = (statesRes.value as Array<{ runtimeId: string; status: string }>)
      .filter((s) => s.status === 'connected')
      .map((s) => s.runtimeId)
    expect(runtimeIds).toContain('codex-native')
    expect(runtimeIds).toContain('antigravity-cli')

    // 3. Background session routing: steering/cancelling codex-native while antigravity-cli is active routes to codex-native
    const steerBefore = mocks.steer.mock.calls.length
    expect((await invoke(win, ACP_V1_IPC.setActiveRuntime, 'antigravity-cli')).ok).toBe(true)
    expect((await invoke(win, ACP_V1_IPC.steerSession, { sessionId: 'sid-codex-native', prompt: [{ type: 'text', text: 'bg' }] })).ok).toBe(true)
    expect(mocks.steer).toHaveBeenCalledTimes(steerBefore + 1)

    // 4. Journal replay returns events strictly after sinceSeq
    const journal = getAcpSessionJournal()
    const appended1 = journal.append('codex-native', 'sid-codex-native', {
      sessionUpdate: 'agent_message_chunk',
      content: [{ type: 'text', text: 'hello' }],
    })
    const appended2 = journal.append('codex-native', 'sid-codex-native', {
      sessionUpdate: 'agent_message_chunk',
      content: [{ type: 'text', text: ' world' }],
    })
    const replayRes = await invoke(win, ACP_V1_IPC.replaySessionEvents, {
      runtimeId: 'codex-native',
      sessionId: 'sid-codex-native',
      sinceSeq: appended1!.seq,
    })
    expect(replayRes.ok).toBe(true)
    expect(replayRes.value.events).toHaveLength(1)
    expect(replayRes.value.events[0].seq).toBe(appended2!.seq)

    // 5. Targeted disconnect closes only codex-native, keeping antigravity-cli alive
    expect((await invoke(win, ACP_V1_IPC.disconnectRuntime, { runtimeId: 'codex-native' })).ok).toBe(true)
    expect(disconnectedContexts).toEqual([`window-${win.id}-rt-codex-native`])

    // 6. disconnectRuntime({ all: true }) closes remaining live runtimes
    expect((await invoke(win, ACP_V1_IPC.disconnectRuntime, { all: true })).ok).toBe(true)
    expect(disconnectedContexts).toContain(`window-${win.id}-rt-antigravity-cli`)
  })

  it('withExistingAcpChatContext resolves connected runtime contexts without creating slots for offline runtimes', async () => {
    const win = window()
    mocks.connect.mockImplementation(async (payload: { runtimeId: string }) => {
      acpState.runtimeId = payload.runtimeId
      acpState.status = 'connected'
      acpState.sessionId = `sid-${payload.runtimeId}`
      claimAcpSession(`sid-${payload.runtimeId}`)
      return ok({ phase: 'ready', runtimeId: payload.runtimeId, protocolVersion: 1, sessionId: `sid-${payload.runtimeId}` })
    })

    expect((await invoke(win, IPC.ACP_CONNECT, { runtimeId: 'mock-window' })).ok).toBe(true)

    // 1. 按 sessionId 命中真实已连接运行时上下文（即使调用方传了不同的 runtimeId）
    const bySession = withExistingAcpChatContext(
      win.webContents,
      { sessionId: 'sid-mock-window', runtimeId: 'claude' },
      () => ({ id: currentAcpContext().id, runtimeId: acpState.runtimeId, sessionId: acpState.sessionId }),
    )
    expect(bySession).toEqual({
      id: `window-${win.id}-rt-mock-window`,
      runtimeId: 'mock-window',
      sessionId: 'sid-mock-window',
    })

    // 2. 缺省 sessionId 与 runtimeId 时回退到本窗口活跃运行时上下文
    const byActive = withExistingAcpChatContext(win.webContents, {}, () => ({
      id: currentAcpContext().id,
      sessionId: acpState.sessionId,
    }))
    expect(byActive).toEqual({
      id: `window-${win.id}-rt-mock-window`,
      sessionId: 'sid-mock-window',
    })

    // 3. 显式 sessionId=null 查看离线运行时时，不窃取已连接运行时，也不为离线运行时新建连接池槽位
    const offline = withExistingAcpChatContext(
      win.webContents,
      { sessionId: null, runtimeId: 'opencode' },
      () => ({ id: currentAcpContext().id, status: acpState.status, sessionId: acpState.sessionId }),
    )
    expect(offline).toEqual({
      id: `window-${win.id}`,
      status: 'disconnected',
      sessionId: null,
    })
    const statesRes = await invoke(win, ACP_V1_IPC.getRuntimeStates)
    expect(statesRes.ok).toBe(true)
    expect((statesRes.value as Array<{ runtimeId: string }>).map((s) => s.runtimeId)).toEqual(['mock-window'])
  })

  it('idle eviction notifies renderer of disconnected status before closing context and returns ACP_NOT_CONNECTED instead of foreign-window error', async () => {
    const win = window()
    const other = window()
    mocks.connect.mockImplementation(async (payload: { runtimeId: string; resumeSessionId?: string }) => {
      const sid = payload.resumeSessionId ?? `sid-${payload.runtimeId}`
      acpState.runtimeId = payload.runtimeId
      acpState.status = 'connected'
      acpState.sessionId = sid
      claimAcpSession(sid)
      return ok({ phase: 'ready', runtimeId: payload.runtimeId, protocolVersion: 1, sessionId: sid })
    })
    mocks.disconnect.mockImplementation(async (reason?: string) => {
      setStatus('disconnected', reason)
      acpState.sessionId = null
      acpState.runtimeId = null
      return ok(undefined)
    })

    expect((await invoke(win, IPC.ACP_CONNECT, { runtimeId: 'antigravity-cli', resumeSessionId: 'sid-agy-1' })).ok).toBe(true)
    win.sent.length = 0

    // 1. 触发空闲超时回收：渲染端必须收到 disconnected 状态推送（不能因提前 context.closed=true 被吞掉）
    await acpRuntimeHub.evict(`window-${win.id}`, 'antigravity-cli', 'idle')
    const statusEvents = win.sent.filter((item) => item.channel === IPC.ACP_STATUS_CHANGED)
    expect(statusEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          payload: expect.objectContaining({
            status: 'disconnected',
            runtimeId: 'antigravity-cli',
            errorMessage: '后台空闲超时已自动断开连接',
          }),
        }),
      ]),
    )

    // 2. 回收后若竞态发来 prompt：应报 ACP_NOT_CONNECTED（而非误报“不属于当前窗口”），且不得重建空槽位
    const stalePrompt = await invoke(win, IPC.ACP_PROMPT, {
      runtimeId: 'antigravity-cli',
      sessionId: 'sid-agy-1',
      prompt: [{ type: 'text', text: 'hello' }],
    })
    expect(stalePrompt.ok).toBe(false)
    expect(stalePrompt.error.code).toBe('ACP_NOT_CONNECTED')
    expect(stalePrompt.error.message).not.toContain('不属于当前窗口')
    expect(acpRuntimeHub.list(`window-${win.id}`)).toHaveLength(0)

    // 3. 若会话确实属于另一窗口，仍严格按跨窗口隔离拒绝
    expect((await invoke(other, IPC.ACP_CONNECT, { runtimeId: 'antigravity-cli', resumeSessionId: 'sid-other-1' })).ok).toBe(true)
    const crossWindow = await invoke(win, IPC.ACP_PROMPT, {
      runtimeId: 'antigravity-cli',
      sessionId: 'sid-other-1',
      prompt: [{ type: 'text', text: 'steal' }],
    })
    expect(crossWindow.ok).toBe(false)
    expect(crossWindow.error.code).toBe('ACP_PROTOCOL_ERROR')
    expect(crossWindow.error.message).toContain('不属于当前窗口')
  })

  it('protects active foreground runtime from idle sweep and starts background idle TTL on runtime switch', async () => {
    const win = window()
    mocks.connect.mockImplementation(async (payload: { runtimeId: string; resumeSessionId?: string }) => {
      const sid = payload.resumeSessionId ?? `sid-${payload.runtimeId}`
      acpState.runtimeId = payload.runtimeId
      acpState.status = 'connected'
      acpState.sessionId = sid
      claimAcpSession(sid)
      return ok({ phase: 'ready', runtimeId: payload.runtimeId, protocolVersion: 1, sessionId: sid })
    })
    mocks.disconnect.mockImplementation(async (reason?: string) => {
      setStatus('disconnected', reason)
      acpState.sessionId = null
      acpState.runtimeId = null
      return ok(undefined)
    })

    // 先连 codex-native（前台），再连 claude-sdk（前台切换为 claude-sdk，codex-native 切入后台）
    expect((await invoke(win, IPC.ACP_CONNECT, { runtimeId: 'codex-native', resumeSessionId: 'sid-codex-fg' })).ok).toBe(true)
    expect((await invoke(win, IPC.ACP_CONNECT, { runtimeId: 'claude-sdk', resumeSessionId: 'sid-claude-fg' })).ok).toBe(true)

    const scopeId = `window-${win.id}`
    const codexSlot = acpRuntimeHub.get(scopeId, 'codex-native')!
    const claudeSlot = acpRuntimeHub.get(scopeId, 'claude-sdk')!
    // 模拟两者都超过 30 分钟无交互：仅后台 codex-native 被回收，前台 claude-sdk 保持在线
    codexSlot.lastActiveAt = Date.now() - 45 * 60 * 1000
    claudeSlot.lastActiveAt = Date.now() - 45 * 60 * 1000

    const swept = await acpRuntimeHub.sweepIdle(scopeId)
    expect(swept).toEqual([{ scopeId, runtimeId: 'codex-native' }])
    expect(acpRuntimeHub.get(scopeId, 'codex-native')).toBeUndefined()
    expect(acpRuntimeHub.get(scopeId, 'claude-sdk')).toBeDefined()

    // 切走前台到 antigravity-cli：原前台 claude-sdk 活跃时间应被刷新，不会立刻被扫掉
    const beforeSwitch = Date.now()
    expect((await invoke(win, ACP_V1_IPC.setActiveRuntime, 'antigravity-cli')).ok).toBe(true)
    expect(claudeSlot.lastActiveAt).toBeGreaterThanOrEqual(beforeSwitch)
    expect(await acpRuntimeHub.sweepIdle(scopeId)).toEqual([])
  })
})
