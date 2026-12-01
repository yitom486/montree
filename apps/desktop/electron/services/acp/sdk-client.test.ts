import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ shell: { openExternal: vi.fn(async () => undefined) } }))
import { agent, client, methods } from '@agentclientprotocol/sdk'
import {
  SdkRequestTimeoutError,
  createSdkRequestActivityController,
  createSdkStreamHandle,
  sdkRequestWithActivity,
} from './sdk-client'
import { registerAcpClientHandlers } from './client-handlers'

/** 退出期真实顺序的回归：先摘桥（dispose），再 end stdin（kill）。
 * 旧顺序（kill 先 end stdin，桥还连着）下，SDK 收尾写入经 pipe 直达
 * 已 end 的 stdin，抛 ERR_STREAM_WRITE_AFTER_END，主进程弹报错窗。
 */
function fakeChild() {
  return {
    stdout: new PassThrough(),
    stdin: new PassThrough(),
  } as unknown as ChildProcessWithoutNullStreams
}

describe('sdk-client 退出竞态（关应用弹窗回归）', () => {
  it('dispose 幂等且不抛', () => {
    const handle = createSdkStreamHandle(fakeChild())
    expect(() => handle.dispose()).not.toThrow()
    expect(() => handle.dispose()).not.toThrow()
  })

  it('先摘桥再 end stdin：收尾写入落定（resolve 或 reject 皆可），无未捕获异常', async () => {
    const child = fakeChild()
    const handle = createSdkStreamHandle(child)
    const writer = handle.stream.writable.getWriter()
    // App 退出顺序：同步摘桥 → kill（stdin.end）
    handle.dispose()
    ;(child.stdin as PassThrough).end()
    let outcome = 'pending'
    writer
      .write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's' } } as never)
      .then(
        () => {
          outcome = 'resolved'
        },
        () => {
          outcome = 'rejected'
        },
      )
    const deadline = Date.now() + 3000
    while (outcome === 'pending' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25))
    }
    expect(outcome).not.toBe('pending')
    writer.releaseLock()
    // 迟到数据不再流向已死 stdin（桥已摘）；留窗口给未捕获异常冒泡
    //（若回归，vitest 的 Unhandled Errors 直接判红本文件）。
    ;(child.stdout as PassThrough).end('late-bytes')
    await new Promise((r) => setTimeout(r, 200))
  }, 10000)
})

describe('sdkRequestWithActivity 与 client-handlers 活动计时', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('touch() 重置空闲超时，pause() 期间暂停计时并恢复后继续', async () => {
    vi.useFakeTimers()
    const activity = createSdkRequestActivityController()
    let resolveRpc!: (value: { stopReason: string }) => void
    const mockAgent = {
      request: vi.fn(() => new Promise<{ stopReason: string }>((resolve) => {
        resolveRpc = resolve
      })),
    }

    const pending = sdkRequestWithActivity(
      mockAgent as never,
      'session/prompt',
      { sessionId: 's1', prompt: [] },
      { idleTimeoutMs: 1000, maxDurationMs: 0, activity },
    )

    await vi.advanceTimersByTimeAsync(700)
    activity.touch()
    await vi.advanceTimersByTimeAsync(700)

    const resume = activity.pause()
    await vi.advanceTimersByTimeAsync(5000)
    resume()

    resolveRpc({ stopReason: 'end_turn' })
    expect(await pending).toEqual({ stopReason: 'end_turn' })
  })

  it('无活动超过 idleTimeoutMs 时触发 SdkRequestTimeoutError', async () => {
    vi.useFakeTimers()
    const activity = createSdkRequestActivityController()
    const mockAgent = {
      request: vi.fn(() => new Promise(() => {})),
    }

    const pending = sdkRequestWithActivity(
      mockAgent as never,
      'session/prompt',
      { sessionId: 's1', prompt: [] },
      { idleTimeoutMs: 500, maxDurationMs: 0, activity },
    )
    const caught = pending.catch((error) => error)
    await vi.advanceTimersByTimeAsync(500)
    const err = await caught
    expect(err).toBeInstanceOf(SdkRequestTimeoutError)
  })

  it('registerAcpClientHandlers 在审批期间调用 onPauseActivity，在 session/update 触发 onActivity', async () => {
    const app = client({ name: 'activity-handler-test' })
    const onActivity = vi.fn()
    const onResume = vi.fn()
    const onPauseActivity = vi.fn(() => onResume)
    const onSessionUpdate = vi.fn()
    let finishPerm!: () => void

    registerAcpClientHandlers(app, {
      getWorkspaceRoot: () => '/tmp',
      terminals: {} as never,
      readSnapshot: async () => '',
      onPermission: () => new Promise((resolve) => {
        finishPerm = () => resolve({ outcome: 'cancelled' })
      }),
      onSessionUpdate,
      onActivity,
      onPauseActivity,
    })

    const conn = agent({ name: 'activity-agent-test' }).connect(app)
    try {
      const permPromise = conn.client.request(methods.client.session.requestPermission, {
        sessionId: 's1',
        toolCall: { toolCallId: 't1', title: 'test' },
        options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }],
      })
      await new Promise((r) => setTimeout(r, 0))
      expect(onActivity).toHaveBeenCalledWith('s1')
      expect(onPauseActivity).toHaveBeenCalledWith('s1')
      expect(onResume).not.toHaveBeenCalled()

      finishPerm()
      await permPromise
      expect(onResume).toHaveBeenCalledTimes(1)

      await conn.client.notify(methods.client.session.update, {
        sessionId: 's1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } },
      })
      await new Promise((r) => setTimeout(r, 0))
      expect(onSessionUpdate).toHaveBeenCalled()
      expect(onActivity.mock.calls.length).toBeGreaterThanOrEqual(3)
    } finally {
      conn.close()
    }
  })
})
