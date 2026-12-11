import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ok, err } from '@montree/contracts'
import type { ElicitationEvent } from '../../../contracts/acp-elicitation'
const mocks = vi.hoisted(() => ({
  listener: undefined as ((event: ElicitationEvent) => void) | undefined,
  reply: vi.fn(),
  openUrl: vi.fn(),
  status: undefined as ((event: { status: string; runtimeId?: string }) => void) | undefined,
}))
vi.mock('@/api/acp-elicitation-api', () => ({ acpElicitationApi: {
  subscribe: (listener: typeof mocks.listener) => { mocks.listener = listener; return () => { mocks.listener = undefined } },
  respond: mocks.reply,
  openUrl: mocks.openUrl,
} }))
vi.mock('@/api/acp-api', () => ({ acpApi: { onStatusChanged: (listener: typeof mocks.status) => { mocks.status = listener; return () => { mocks.status = undefined } } } }))
import { startAcpElicitationIngest, respondToElicitation } from './useAcpElicitationIngest'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import { useElicitationStore } from '@/stores/acp/elicitation-store'
import { emitThreadLifecycle } from '@/lib/agent/thread-lifecycle'
let stop: (() => void) | undefined
const request = (id = 'question-1', sessionId = 's1') => mocks.listener?.({ kind: 'request', request: { id, sessionId, message: '选择', schema: { properties: { value: { type: 'string' } } } } })
beforeEach(() => {
  mocks.reply.mockReset().mockResolvedValue(ok(undefined))
  mocks.openUrl.mockReset().mockResolvedValue(ok(undefined))
  useAcpUiStore.setState({ activeThreadId: 't1', selectedRuntimeId: 'opencode', sessionId: 's1' })
  useElicitationStore.setState({ pending: [], receipts: [] })
  stop = startAcpElicitationIngest()
})
afterEach(() => { stop?.(); vi.restoreAllMocks() })
describe('elicitation routing and response races', () => {
  it('claims a response once across duplicate clicks, preserving a receipt after early close', async () => {
    let resolve!: (result: ReturnType<typeof ok<void>>) => void
    mocks.reply.mockImplementation(() => new Promise(done => { resolve = done }))
    request()
    const response = { action: 'accept' as const, content: { value: 'a' } }
    const pending = respondToElicitation('question-1', response)
    await respondToElicitation('question-1', response)
    expect(mocks.reply).toHaveBeenCalledTimes(1)
    mocks.listener?.({ kind: 'closed', id: 'question-1' })
    resolve(ok(undefined)); await pending
    expect(useElicitationStore.getState().receipts[0].response).toEqual(response)
  })
  it('preserves pending elicitations across thread/runtime switches, scopes disconnects by runtimeId, and refuses foreign sessions', () => {
    useAcpUiStore.setState({
      threads: [
        { id: 't1', title: '对话 1', createdAt: 1, updatedAt: 1, runtimeId: 'opencode', agentSessionIds: { opencode: 's1' }, messages: [] },
        { id: 't2', title: '对话 2', createdAt: 2, updatedAt: 2, runtimeId: 'codex-native', agentSessionIds: { 'codex-native': 's2' }, messages: [] },
      ],
      activeThreadId: 't1',
      selectedRuntimeId: 'opencode',
      sessionId: 's1',
    })
    request('q-open', 's1')
    expect(useElicitationStore.getState().pending).toHaveLength(1)
    expect(useElicitationStore.getState().pending[0]?.threadId).toBe('t1')

    // 切换线程与运行时不误取消原提问，并支持后台运行时提问精准落到对应线程
    useAcpUiStore.setState({ activeThreadId: 't2', selectedRuntimeId: 'codex-native', sessionId: 's2' })
    expect(mocks.reply).not.toHaveBeenCalled()
    expect(useElicitationStore.getState().pending).toHaveLength(1)

    // 其他运行时断连只清理该运行时，不误伤 opencode 的待回答提问
    mocks.status?.({ status: 'disconnected', runtimeId: 'codex-native' })
    expect(useElicitationStore.getState().pending).toHaveLength(1)
    expect(useElicitationStore.getState().pending[0]?.id).toBe('q-open')

    // 未绑定当前窗口任何会话的陌生 sessionId 仍被安全拒绝
    request('foreign', 'other-session')
    expect(mocks.reply).toHaveBeenCalledWith({ id: 'foreign', response: { action: 'cancel' } })
    expect(useElicitationStore.getState().pending).toHaveLength(1)
  })
  it('keeps a failed submission editable and cancels on status loss, clear and teardown', async () => {
    request()
    mocks.reply.mockResolvedValueOnce(err({ code: 'ACP_PROTOCOL_ERROR', message: 'invalid answer' }))
    await expect(respondToElicitation('question-1', { action: 'accept', content: {} })).rejects.toThrow('invalid answer')
    expect(useElicitationStore.getState().pending[0].submitting).toBe(false)
    emitThreadLifecycle({ kind: 'clear', threadId: 't1' })
    expect(useElicitationStore.getState().pending).toHaveLength(0)
    request('status'); mocks.status?.({ status: 'disconnected' })
    expect(useElicitationStore.getState().pending).toHaveLength(0)
    request('teardown'); stop?.(); stop = undefined
    expect(useElicitationStore.getState().pending).toHaveLength(0)
    expect(mocks.listener).toBeUndefined()
  })

  it('marks matching url elicitation receipts completed on elicitation/complete event', () => {
    mocks.listener?.({
      kind: 'request',
      request: { id: 'url-1', mode: 'url', elicitationId: 'oauth-1', url: 'https://example.com', sessionId: 's1', message: '登录' },
    })
    mocks.listener?.({ kind: 'closed', id: 'url-1' })
    mocks.listener?.({ kind: 'completed', elicitationId: 'oauth-1' })
    expect(useElicitationStore.getState().receipts[0]?.completed).toBe(true)
  })
})
