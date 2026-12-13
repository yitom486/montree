// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ok, err } from '@montree/contracts'
import { DEFAULT_MONTREE_GENERATIVE_UI_ENABLED, DEFAULT_MONTREE_MCP_CODE_MODE } from '../../../contracts/acp'

vi.mock('@/api/acp-api', () => ({ acpApi: {
  prompt: vi.fn(), cancel: vi.fn(), connect: vi.fn(), disconnect: vi.fn(),
  setConfigOption: vi.fn(), authenticate: vi.fn(), setActiveRuntime: vi.fn(),
  steerSession: vi.fn(),
} }))
vi.mock('@/lib/agent/acp-stream-host', () => ({
  flushAcpStreamBuffer: vi.fn(),
  registerStreamAuthReset: () => () => {},
  replayDurableEventsIntoHost: vi.fn(),
}))
vi.mock('@/lib/agent/context/build-prompt-prefix', () => ({ buildMontreePromptPrefix: () => [] }))
vi.mock('@/lib/workspace/report-error', () => ({ reportAppError: vi.fn(), reportUnknownError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() } }))
// This hook owns transport orchestration, not the package panel's optional UI tree.
vi.mock('@yitom/chat-ui', () => ({}))

import { acpApi } from '@/api/acp-api'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import { reportUnknownError } from '@/lib/workspace/report-error'
import { appApi } from '@/api/app-api'
import { useAcpSession } from './useAcpSession'
import { captureAcpTurnIdentity, isAcpTurnIdentityCurrent } from '@/lib/agent/acp-turn-controller'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

let root: Root
let session: ReturnType<typeof useAcpSession>
let second: ReturnType<typeof useAcpSession>
let scope = 0
function Probe() {
  session = useAcpSession()
  second = useAcpSession()
  return null
}
const payload = { text: 'hello', prompt: [{ type: 'text' as const, text: 'hello' }] }

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.clearAllMocks()
  vi.spyOn(appApi, 'getWindowScopeId').mockReturnValue('turn-test-' + (++scope))
  root = createRoot(document.createElement('div'))
  await act(async () => { root.render(createElement(Probe)) })
  act(() => {
    useAcpUiStore.getState().createThread()
    useAcpUiStore.setState({ prompting: false, sessionId: 'session-a', selectedRuntimeId: 'codex-acp', status: 'connected', connectRequestedAt: 0, runtimeSwitchRequestedAt: 0, mcpCodeMode: DEFAULT_MONTREE_MCP_CODE_MODE, generativeUiEnabled: DEFAULT_MONTREE_GENERATIVE_UI_ENABLED, antigravityTrustMontreeMcp: false, logoutSupported: false, listSessionsSupported: false, deleteSessionSupported: false })
  })
  vi.mocked(acpApi.prompt).mockResolvedValue(ok({ stopReason: 'end_turn' }))
  vi.mocked(acpApi.cancel).mockResolvedValue(ok(undefined))
  vi.mocked(acpApi.disconnect).mockResolvedValue(ok(undefined))
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  vi.restoreAllMocks()
})

describe('useAcpSession shared turn controller', () => {
  it('two hook instances share send preparation and only append/send once', async () => {
    const result = deferred<Awaited<ReturnType<typeof acpApi.prompt>>>()
    vi.mocked(acpApi.prompt).mockReturnValue(result.promise)
    await act(async () => {
      const first = session.sendPrompt(payload)
      const duplicate = second.sendPrompt(payload)
      await Promise.resolve()
      expect(acpApi.prompt).toHaveBeenCalledTimes(1)
      result.resolve(ok({ stopReason: 'end_turn' }))
      await Promise.all([first, duplicate])
    })
    const state = useAcpUiStore.getState()
    expect(state.threads.find(t => t.id === state.activeThreadId)!.messages.filter(m => m.role === 'user')).toHaveLength(1)
    expect(state.prompting).toBe(false)
  })

  it.each(['thread', 'runtime', 'session'] as const)('late prompt failure never rolls back/finishes the new %s', async kind => {
    const result = deferred<Awaited<ReturnType<typeof acpApi.prompt>>>()
    vi.mocked(acpApi.prompt).mockReturnValue(result.promise)
    let sending!: Promise<void>
    await act(async () => { sending = session.sendPrompt(payload); await Promise.resolve() })
    act(() => {
      if (kind === 'thread') useAcpUiStore.getState().createThread()
      else if (kind === 'runtime') useAcpUiStore.setState({ selectedRuntimeId: 'opencode' })
      else useAcpUiStore.setState({ sessionId: 'session-b' })
      useAcpUiStore.getState().appendUserMessage('new route question')
      useAcpUiStore.getState().beginAgentReply()
      useAcpUiStore.getState().applySessionUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'new route answer' } })
      useAcpUiStore.getState().setPrompting(true)
    })
    const before = useAcpUiStore.getState()
    const messages = before.threads.find(t => t.id === before.activeThreadId)!.messages
    await act(async () => { result.resolve(err({ code: 'UNKNOWN', message: 'old failure' })); await sending })
    const after = useAcpUiStore.getState()
    expect(after.prompting).toBe(true)
    expect(after.threads.find(t => t.id === after.activeThreadId)!.messages).toBe(messages)
  })

  it('preparing auto-connect is single flight and abandons a changed route before applying connection result', async () => {
    act(() => { useAcpUiStore.setState({ sessionId: null, status: 'disconnected' }) })
    const ready = deferred<Awaited<ReturnType<typeof acpApi.connect>>>()
    vi.mocked(acpApi.connect).mockReturnValue(ready.promise)
    let sending!: Promise<void>
    await act(async () => {
      sending = session.sendPrompt(payload)
      await second.sendPrompt(payload)
    })
    expect(acpApi.connect).toHaveBeenCalledTimes(1)
    act(() => {
      useAcpUiStore.getState().createThread()
      useAcpUiStore.setState({ sessionId: 'new-session', status: 'connected' })
    })
    await act(async () => {
      ready.resolve(ok({ phase: 'ready', runtimeId: 'codex-acp', protocolVersion: 1, sessionId: 'old-session' }))
      await sending
    })
    expect(acpApi.prompt).not.toHaveBeenCalled()
    expect(useAcpUiStore.getState().sessionId).toBe('new-session')
  })

  it('rejected transport reports a host error, clears prompting and permits retry', async () => {
    vi.mocked(acpApi.prompt).mockRejectedValueOnce(new Error('transport rejected'))
    await act(async () => { await session.sendPrompt(payload) })
    expect(reportUnknownError).toHaveBeenCalledOnce()
    expect(useAcpUiStore.getState().prompting).toBe(false)
    const state = useAcpUiStore.getState()
    expect(state.threads.find(t => t.id === state.activeThreadId)!.messages.some(m => m.text.includes('发送失败：transport rejected'))).toBe(true)
    await act(async () => { await session.sendPrompt(payload) })
    expect(acpApi.prompt).toHaveBeenCalledTimes(2)
  })

  it('confirmed stop works during send and suppresses its late failure', async () => {
    const result = deferred<Awaited<ReturnType<typeof acpApi.prompt>>>()
    vi.mocked(acpApi.prompt).mockReturnValue(result.promise)
    let sending!: Promise<void>
    await act(async () => { sending = session.sendPrompt(payload); await Promise.resolve() })
    await act(async () => { await second.cancel() })
    expect(acpApi.cancel).toHaveBeenCalledOnce()
    expect(useAcpUiStore.getState().prompting).toBe(false)
    const state = useAcpUiStore.getState()
    const messages = state.threads.find(t => t.id === state.activeThreadId)!.messages
    await act(async () => { result.resolve(err({ code: 'UNKNOWN', message: 'after stop' })); await sending })
    expect(useAcpUiStore.getState().threads.find(t => t.id === state.activeThreadId)!.messages).toBe(messages)
  })

  it('late cancel confirmation does not finish another thread', async () => {
    const result = deferred<Awaited<ReturnType<typeof acpApi.cancel>>>()
    vi.mocked(acpApi.cancel).mockReturnValue(result.promise)
    let cancelling!: Promise<void>
    await act(async () => { cancelling = session.cancel(); await Promise.resolve() })
    act(() => {
      useAcpUiStore.getState().createThread()
      useAcpUiStore.getState().setPrompting(true)
    })
    await act(async () => { result.resolve(ok(undefined)); await cancelling })
    expect(useAcpUiStore.getState().prompting).toBe(true)
  })

  it('identity detects session replacement even when the id is restored', () => {
    const identity = captureAcpTurnIdentity()
    act(() => {
      useAcpUiStore.setState({ sessionId: null })
      useAcpUiStore.setState({ sessionId: identity.sessionId })
    })
    expect(isAcpTurnIdentityCurrent(identity)).toBe(false)
  })

  it('a successful auto-connect may establish a new session before the queued send', async () => {
    act(() => { useAcpUiStore.setState({ sessionId: null, status: 'disconnected' }) })
    vi.mocked(acpApi.connect).mockResolvedValue(ok({ phase: 'ready', runtimeId: 'codex-acp', protocolVersion: 1, sessionId: 'prepared-session' }))
    await act(async () => { await session.sendPrompt(payload) })
    expect(acpApi.prompt).toHaveBeenCalledWith({ runtimeId: 'codex-acp', sessionId: 'prepared-session', prompt: payload.prompt })
    expect(useAcpUiStore.getState().prompting).toBe(false)
  })

  it('a rejected auto-connect releases prepare and shows the host error path', async () => {
    act(() => { useAcpUiStore.setState({ sessionId: null, status: 'disconnected' }) })
    vi.mocked(acpApi.connect).mockRejectedValueOnce(new Error('connect rejected')).mockResolvedValueOnce(ok({ phase: 'ready', runtimeId: 'codex-acp', protocolVersion: 1, sessionId: 'retry-session' }))
    await act(async () => { await session.sendPrompt(payload) })
    expect(reportUnknownError).toHaveBeenCalledOnce()
    expect(useAcpUiStore.getState().status).toBe('error')
    await act(async () => { await second.sendPrompt(payload) })
    expect(acpApi.prompt).toHaveBeenCalledWith({ runtimeId: 'codex-acp', sessionId: 'retry-session', prompt: payload.prompt })
  })

  it('a new route may send while an old transport remains pending', async () => {
    const old = deferred<Awaited<ReturnType<typeof acpApi.prompt>>>()
    vi.mocked(acpApi.prompt).mockReturnValueOnce(old.promise)
    let sending!: Promise<void>
    await act(async () => { sending = session.sendPrompt(payload); await Promise.resolve() })
    act(() => {
      useAcpUiStore.getState().createThread()
      useAcpUiStore.setState({ prompting: false, sessionId: 'new-route', status: 'connected' })
    })
    await act(async () => { await second.sendPrompt(payload) })
    expect(acpApi.prompt).toHaveBeenCalledTimes(2)
    await act(async () => { old.resolve(ok({ stopReason: 'end_turn' })); await sending })
  })

  it('confirmed cancel frees a hanging prompt slot and the old finally cannot release the next turn', async () => {
    const old = deferred<Awaited<ReturnType<typeof acpApi.prompt>>>()
    const next = deferred<Awaited<ReturnType<typeof acpApi.prompt>>>()
    vi.mocked(acpApi.prompt).mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
    let sending!: Promise<void>
    let nextSending!: Promise<void>
    await act(async () => { sending = session.sendPrompt(payload); await Promise.resolve() })
    await act(async () => { await second.cancel() })
    await act(async () => { nextSending = second.sendPrompt(payload); await Promise.resolve() })
    expect(acpApi.prompt).toHaveBeenCalledTimes(2)
    await act(async () => { old.resolve(ok({ stopReason: 'cancelled' })); await sending })
    expect(useAcpUiStore.getState().prompting).toBe(true)
    await act(async () => { await session.sendPrompt(payload) })
    expect(acpApi.prompt).toHaveBeenCalledTimes(2)
    await act(async () => { next.resolve(ok({ stopReason: 'end_turn' })); await nextSending })
    expect(useAcpUiStore.getState().prompting).toBe(false)
  })

  it('does not forward legacy ACP PTC codeMode on connect', async () => {
    const state = useAcpUiStore.getState()
    state.setThreadCodeMode(state.activeThreadId, true)
    useAcpUiStore.setState({ status: 'disconnected', sessionId: null })
    vi.mocked(acpApi.connect).mockResolvedValue(ok({
      phase: 'ready',
      runtimeId: 'deepseek',
      protocolVersion: 1,
      sessionId: 'unified-code-mode-session',
      codeModeSupported: true,
    }))
    await act(async () => { await session.connect('deepseek') })
    expect(acpApi.connect).toHaveBeenCalledWith(expect.objectContaining({ mcpCodeMode: 'read-only' }))
    expect(vi.mocked(acpApi.connect).mock.calls[0]?.[0]).not.toHaveProperty('codeMode')
  })

  it('defaults mcpCodeMode to read-only and explicitly forwards off when selected', async () => {
    useAcpUiStore.setState({ status: 'disconnected', sessionId: null })
    vi.mocked(acpApi.connect).mockResolvedValue(ok({
      phase: 'ready',
      runtimeId: 'antigravity-cli',
      protocolVersion: 1,
      sessionId: 'mcp-cm-default',
    }))
    await act(async () => { await session.connect('antigravity-cli') })
    expect(acpApi.connect).toHaveBeenCalledWith(expect.objectContaining({ mcpCodeMode: 'read-only' }))

    useAcpUiStore.setState({ status: 'disconnected', sessionId: null, mcpCodeMode: 'off' })
    await act(async () => { await session.connect('antigravity-cli') })
    expect(acpApi.connect).toHaveBeenLastCalledWith(expect.objectContaining({ mcpCodeMode: 'off' }))
  })

  it('forwards antigravityTrustMontreeMcp write-approval preference on connect without restarting', async () => {
    const state = useAcpUiStore.getState()
    act(() => {
      state.setSelectedRuntimeId('antigravity-cli')
      useAcpUiStore.getState().setAntigravityTrustMontreeMcp(true)
    })
    vi.mocked(acpApi.connect).mockResolvedValue(ok({
      phase: 'ready', runtimeId: 'antigravity-cli', protocolVersion: 1,
      sessionId: 'agy-session',
    }))
    await act(async () => { await session.connect('antigravity-cli') })
    expect(acpApi.connect).toHaveBeenCalledWith(expect.objectContaining({
      runtimeId: 'antigravity-cli', antigravityTrustMontreeMcp: true,
    }))
  })

  it('defaults generativeUiEnabled to true and forwards false when disabled', async () => {
    useAcpUiStore.setState({ status: 'disconnected', sessionId: null })
    vi.mocked(acpApi.connect).mockResolvedValue(ok({
      phase: 'ready', runtimeId: 'deepseek', protocolVersion: 1, sessionId: 'genui-conn-1',
    }))
    await act(async () => { await session.connect('deepseek') })
    expect(acpApi.connect).toHaveBeenCalledWith(expect.objectContaining({ generativeUiEnabled: true }))

    useAcpUiStore.setState({ status: 'disconnected', sessionId: null, generativeUiEnabled: false })
    await act(async () => { await session.connect('deepseek') })
    expect(acpApi.connect).toHaveBeenLastCalledWith(expect.objectContaining({ generativeUiEnabled: false }))
  })

  it('switchRuntime preserves the outgoing connected runtime without calling disconnect and reuses it on return', async () => {
    act(() => {
      useAcpUiStore.setState({ runtimeStates: {}, promptingByThread: {}, pendingPermissionsByThread: {} })
      useAcpUiStore.getState().createThread(undefined, 'codex-acp')
      useAcpUiStore.getState().setStatus('connected', undefined, undefined, 'codex-acp')
      useAcpUiStore.getState().setSession('session-a', [], 'codex-acp')
    })
    vi.mocked(acpApi.connect).mockResolvedValueOnce(
      ok({ phase: 'ready', runtimeId: 'antigravity-cli', protocolVersion: 1, sessionId: 'agy-live-1' }),
    )
    // Start connected on codex-acp (session-a)
    expect(useAcpUiStore.getState().status).toBe('connected')
    expect(useAcpUiStore.getState().sessionId).toBe('session-a')

    // Switch to antigravity-cli: must NOT disconnect codex-acp
    await act(async () => {
      await session.switchRuntime('antigravity-cli')
    })
    expect(acpApi.disconnect).not.toHaveBeenCalled()
    expect(acpApi.connect).toHaveBeenCalledTimes(1)
    expect(useAcpUiStore.getState().selectedRuntimeId).toBe('antigravity-cli')
    expect(useAcpUiStore.getState().status).toBe('connected')
    expect(useAcpUiStore.getState().sessionId).toBe('agy-live-1')
    expect(useAcpUiStore.getState().runtimeStates['codex-acp']?.status).toBe('connected')
    expect(useAcpUiStore.getState().runtimeStates['codex-acp']?.sessionId).toBe('session-a')

    // Switch back to codex-acp: instant 0ms reuse, no disconnect & no extra connect
    await act(async () => {
      await session.switchRuntime('codex-acp')
    })
    expect(acpApi.disconnect).not.toHaveBeenCalled()
    expect(acpApi.connect).toHaveBeenCalledTimes(1)
    expect(useAcpUiStore.getState().selectedRuntimeId).toBe('codex-acp')
    expect(useAcpUiStore.getState().status).toBe('connected')
    expect(useAcpUiStore.getState().sessionId).toBe('session-a')
  })

  it('runs concurrent prompts across two runtimes and settles each into its own thread cleanly', async () => {
    act(() => {
      useAcpUiStore.setState({ runtimeStates: {}, promptingByThread: {}, pendingPermissionsByThread: {} })
      useAcpUiStore.getState().createThread(undefined, 'codex-acp')
      useAcpUiStore.getState().setStatus('connected', undefined, undefined, 'codex-acp')
      useAcpUiStore.getState().setSession('session-a', [], 'codex-acp')
    })
    const firstTurn = deferred<Awaited<ReturnType<typeof acpApi.prompt>>>()
    const secondTurn = deferred<Awaited<ReturnType<typeof acpApi.prompt>>>()
    vi.mocked(acpApi.prompt)
      .mockReturnValueOnce(firstTurn.promise)
      .mockReturnValueOnce(secondTurn.promise)
    vi.mocked(acpApi.connect).mockResolvedValueOnce(
      ok({ phase: 'ready', runtimeId: 'antigravity-cli', protocolVersion: 1, sessionId: 'agy-concurrent' }),
    )

    const codexThreadId = useAcpUiStore.getState().activeThreadId
    let p1!: Promise<void>
    await act(async () => {
      p1 = session.sendPrompt(payload)
      await Promise.resolve()
    })
    expect(useAcpUiStore.getState().promptingByThread[codexThreadId]).toBe(true)

    // Switch to antigravity-cli while codex-acp turn is still running in background
    await act(async () => {
      await session.switchRuntime('antigravity-cli')
    })
    const agyThreadId = useAcpUiStore.getState().activeThreadId
    expect(agyThreadId).not.toBe(codexThreadId)
    expect(useAcpUiStore.getState().prompting).toBe(false)
    expect(useAcpUiStore.getState().promptingByThread[codexThreadId]).toBe(true)

    // Start a second concurrent prompt on antigravity-cli
    let p2!: Promise<void>
    await act(async () => {
      p2 = session.sendPrompt({ text: 'second', prompt: [{ type: 'text', text: 'second' }] })
      await Promise.resolve()
    })
    expect(acpApi.prompt).toHaveBeenCalledTimes(2)
    expect(useAcpUiStore.getState().promptingByThread[codexThreadId]).toBe(true)
    expect(useAcpUiStore.getState().promptingByThread[agyThreadId]).toBe(true)

    // Resolve background codex turn first: clears ONLY codex thread, leaves agy running
    await act(async () => {
      firstTurn.resolve(ok({ stopReason: 'end_turn' }))
      await p1
    })
    expect(useAcpUiStore.getState().promptingByThread[codexThreadId]).toBeUndefined()
    expect(useAcpUiStore.getState().promptingByThread[agyThreadId]).toBe(true)
    expect(useAcpUiStore.getState().prompting).toBe(true)

    // Resolve foreground agy turn
    await act(async () => {
      secondTurn.resolve(ok({ stopReason: 'end_turn' }))
      await p2
    })
    expect(useAcpUiStore.getState().promptingByThread[agyThreadId]).toBeUndefined()
    expect(useAcpUiStore.getState().prompting).toBe(false)
  })

  it('auto-reconnects and retries once transparently when prompt returns ACP_NOT_CONNECTED', async () => {
    vi.mocked(acpApi.prompt)
      .mockResolvedValueOnce(err({ code: 'ACP_NOT_CONNECTED', message: '尚未连接 Agent' }))
      .mockResolvedValueOnce(ok({ stopReason: 'end_turn' }))
    vi.mocked(acpApi.connect).mockResolvedValueOnce(
      ok({ phase: 'ready', runtimeId: 'codex-acp', protocolVersion: 1, sessionId: 'session-reconnected' }),
    )

    await act(async () => {
      await session.sendPrompt(payload)
    })

    expect(acpApi.connect).toHaveBeenCalledTimes(1)
    expect(acpApi.prompt).toHaveBeenCalledTimes(2)
    expect(acpApi.prompt).toHaveBeenNthCalledWith(1, {
      runtimeId: 'codex-acp',
      sessionId: 'session-a',
      prompt: payload.prompt,
    })
    expect(acpApi.prompt).toHaveBeenNthCalledWith(2, {
      runtimeId: 'codex-acp',
      sessionId: 'session-reconnected',
      prompt: payload.prompt,
    })
    const state = useAcpUiStore.getState()
    expect(state.prompting).toBe(false)
    expect(state.status).toBe('connected')
    expect(state.sessionId).toBe('session-reconnected')
    const messages = state.threads.find((t) => t.id === state.activeThreadId)!.messages
    expect(messages.filter((m) => m.role === 'user')).toHaveLength(1)
    expect(messages.some((m) => m.text.includes('发送失败'))).toBe(false)
    expect(messages.some((m) => m.text.includes('正在连接'))).toBe(false)
  })

  it('settles cleanly without looping when ACP_NOT_CONNECTED reconnect fails', async () => {
    vi.mocked(acpApi.prompt).mockResolvedValueOnce(
      err({ code: 'ACP_NOT_CONNECTED', message: '尚未连接 Agent' }),
    )
    vi.mocked(acpApi.connect).mockResolvedValueOnce(
      err({ code: 'ACP_PROTOCOL_ERROR', message: '进程启动失败' }),
    )

    await act(async () => {
      await session.sendPrompt(payload)
    })

    expect(acpApi.connect).toHaveBeenCalledTimes(1)
    expect(acpApi.prompt).toHaveBeenCalledTimes(1)
    const state = useAcpUiStore.getState()
    expect(state.prompting).toBe(false)
    expect(state.sessionId).toBeNull()
    const messages = state.threads.find((t) => t.id === state.activeThreadId)!.messages
    expect(messages.some((m) => m.text.includes('发送失败：尚未连接 Agent'))).toBe(true)
  })

  it('auto-drains queued prompts after natural end_turn, and pauses auto-drain after manual cancel', async () => {
    const firstTurn = deferred<ReturnType<typeof ok<{ stopReason: string }>>>()
    const secondTurn = deferred<ReturnType<typeof ok<{ stopReason: string }>>>()
    vi.mocked(acpApi.prompt)
      .mockReturnValueOnce(firstTurn.promise)
      .mockReturnValueOnce(secondTurn.promise)
    vi.mocked(acpApi.cancel).mockResolvedValueOnce(ok(undefined))

    let p1!: Promise<void>
    await act(async () => {
      p1 = session.sendPrompt(payload)
      await Promise.resolve()
    })
    expect(useAcpUiStore.getState().prompting).toBe(true)

    act(() => {
      expect(session.queuePrompt({ text: '排队第二条', prompt: [{ type: 'text', text: '排队第二条' }] })).toBe(true)
      expect(session.queuePrompt({ text: '排队第三条', prompt: [{ type: 'text', text: '排队第三条' }] })).toBe(true)
    })
    const tid = useAcpUiStore.getState().activeThreadId
    expect(useAcpUiStore.getState().queuedPromptsByThread[tid]).toHaveLength(2)

    // 第一轮自然结束后自动发出第二条
    await act(async () => {
      firstTurn.resolve(ok({ stopReason: 'end_turn' }))
      await p1
      await Promise.resolve()
    })
    expect(acpApi.prompt).toHaveBeenCalledTimes(2)
    expect(acpApi.prompt).toHaveBeenNthCalledWith(2, {
      runtimeId: 'codex-acp',
      sessionId: 'session-a',
      prompt: [{ type: 'text', text: '排队第二条' }],
    })
    expect(useAcpUiStore.getState().queuedPromptsByThread[tid]?.map((q) => q.text)).toEqual(['排队第三条'])

    // 第二轮被用户手动 cancel：停止后不再自动发出第三条，保留在队列中
    await act(async () => {
      await session.cancel()
      secondTurn.resolve(ok({ stopReason: 'cancelled' }))
      await Promise.resolve()
    })
    expect(acpApi.prompt).toHaveBeenCalledTimes(2)
    expect(useAcpUiStore.getState().queuedPromptsByThread[tid]?.map((q) => q.text)).toEqual(['排队第三条'])
  })

  it('promoteQueuedPrompt supports inject-mode steer (with failure rollback) and queue-mode interrupt-and-send', async () => {
    const firstTurn = deferred<ReturnType<typeof ok<{ stopReason: string }>>>()
    const promotedTurn = deferred<ReturnType<typeof ok<{ stopReason: string }>>>()
    vi.mocked(acpApi.prompt)
      .mockReturnValueOnce(firstTurn.promise)
      .mockReturnValueOnce(promotedTurn.promise)
    vi.mocked(acpApi.cancel).mockResolvedValueOnce(ok(undefined))
    vi.mocked(acpApi.steerSession)
      .mockResolvedValueOnce(err({ code: 'ACP_PROTOCOL_ERROR', message: 'steer failed' }))
      .mockResolvedValueOnce(ok(undefined))

    let p1!: Promise<void>
    await act(async () => {
      p1 = session.sendPrompt(payload)
      await Promise.resolve()
    })
    const tid = useAcpUiStore.getState().activeThreadId

    // 1. inject 模式：排队后点插队，失败回填队首，重试成功走 steerSession
    act(() => {
      useAcpUiStore.getState().setV1Capabilities({ steering: 'inject' })
      session.queuePrompt({ text: '紧急补充 A', prompt: [{ type: 'text', text: '紧急补充 A' }] })
    })
    const queuedA = useAcpUiStore.getState().queuedPromptsByThread[tid]![0]!
    await act(async () => {
      expect(await session.promoteQueuedPrompt(queuedA.id)).toBe(false)
    })
    // 失败后自动放回队列，消息不丢
    expect(useAcpUiStore.getState().queuedPromptsByThread[tid]?.[0]?.id).toBe(queuedA.id)

    await act(async () => {
      expect(await session.promoteQueuedPrompt(queuedA.id)).toBe(true)
    })
    expect(acpApi.steerSession).toHaveBeenCalledTimes(2)
    expect(useAcpUiStore.getState().queuedPromptsByThread[tid]).toBeUndefined()

    // 2. queue 模式：排队后点插队 -> 自动 cancel 当前回合并立即发出
    act(() => {
      useAcpUiStore.getState().setV1Capabilities({ steering: 'queue' })
      session.queuePrompt({ text: '打断插队 B', prompt: [{ type: 'text', text: '打断插队 B' }] })
      session.queuePrompt({ text: '继续排队 C', prompt: [{ type: 'text', text: '继续排队 C' }] })
    })
    const queuedB = useAcpUiStore.getState().queuedPromptsByThread[tid]![0]!
    await act(async () => {
      expect(await session.promoteQueuedPrompt(queuedB.id)).toBe(true)
      await Promise.resolve()
    })
    expect(acpApi.cancel).toHaveBeenCalledTimes(1)
    expect(acpApi.prompt).toHaveBeenCalledTimes(2)
    expect(acpApi.prompt).toHaveBeenNthCalledWith(2, {
      runtimeId: 'codex-acp',
      sessionId: 'session-a',
      prompt: [{ type: 'text', text: '打断插队 B' }],
    })
    // 剩余的 C 仍留在队列中等待 B 完成后接续
    expect(useAcpUiStore.getState().queuedPromptsByThread[tid]?.map((q) => q.text)).toEqual(['继续排队 C'])

    // 清理挂起 promise
    await act(async () => {
      firstTurn.resolve(ok({ stopReason: 'cancelled' }))
      promotedTurn.resolve(ok({ stopReason: 'end_turn' }))
      await p1
    })
  })
})
