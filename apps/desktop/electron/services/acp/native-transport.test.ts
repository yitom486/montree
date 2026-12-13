import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AcpSessionUpdateEvent } from '@yitom/contracts'
import { getAcpContext, forgetAcpContext, runInAcpContext } from './acp-context'
import { getAcpState } from './acp-state'
import { McpConnectionHealth } from './mcp/connection-health'
import type { AgentTransportPort, LaunchAgentProcessRequest } from '@yitom/acp-client/plugin'
import type { SpawnedAcpProcess } from './process-manager'

type FakeChild = EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  pid: number
  killed: boolean
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  kill: () => boolean
}

const mocks = vi.hoisted(() => ({
  userDataDir: '',
  currentChild: null as FakeChild | null,
  currentHandle: null as SpawnedAcpProcess | null,
  spawnSpy: vi.fn(),
  killSpy: vi.fn(),
  sdkLaunchSpy: vi.fn(),
  sdkKillSpy: vi.fn(),
  onOutgoingLine: null as null | ((line: Record<string, unknown>, child: FakeChild) => void),
}))

vi.mock('electron', async () => {
  const { tmpdir: osTmpdir } = await import('node:os')
  const { join: joinPath } = await import('node:path')
  mocks.userDataDir ||= joinPath(osTmpdir(), `montree-native-transport-${process.pid}`)
  return {
    app: {
      getVersion: () => '0.4.12',
      getAppPath: () => process.cwd(),
      getPath: () => mocks.userDataDir,
    },
  }
})

vi.mock('./agent-resources', () => ({
  initializeAgentResources: async () => join(process.cwd(), 'apps/desktop/resources/agent'),
  montreeAgentResourceDir: () => join(process.cwd(), 'apps/desktop/resources/agent'),
}))
vi.mock('./agent-sandbox-cwd', () => ({
  resolveAgentCwd: (cwd?: string) => ({ cwd: cwd || process.cwd(), source: 'workspace' }),
}))
vi.mock('../bun-runtime', async (original) => ({
  ...(await original<typeof import('../bun-runtime')>()),
  ensureBunForCommand: async () => ({ ok: true }),
}))
vi.mock('./acp-proxy-service', () => ({
  readAcpProxySettings: async () => ({ enabled: false }),
  buildAcpProxySpawnEnv: () => ({ env: {}, envRemove: [] }),
}))
vi.mock('./mcp/stdio-server', () => ({
  startWindowMcpServer: async () => ({
    url: 'native-test-pipe',
    authToken: 'native-test-token',
    health: new McpConnectionHealth(),
    close: async () => {},
  }),
  stopWindowMcpServers: async () => {},
}))

vi.mock('./runtimes', async (original) => {
  const actual = await original<typeof import('./runtimes')>()
  return {
    ...actual,
    getAcpRuntimeAdapter: (runtimeId: string) => {
      const adapter = actual.getAcpRuntimeAdapter(runtimeId)
      if (runtimeId === 'codex-native' || runtimeId === 'claude-native') {
        return {
          ...adapter,
          resolveSpawnCommand: () => ({
            command: runtimeId === 'codex-native' ? 'codex' : 'claude',
            args: [],
          }),
        }
      }
      if (runtimeId === 'claude-sdk') {
        let sdkAlive = true
        return {
          ...adapter,
          resolveSpawnCommand: () => ({
            command: '/fake/bin/claude',
            args: [],
          }),
          transport: {
            launch: (req: LaunchAgentProcessRequest) => {
              mocks.sdkLaunchSpy(req.runtime.id, req.runtime.command)
              return {
                id: 'managed-claude-sdk-1',
                runtimeId: req.runtime.id,
                executionContext: req.executionContext,
                profileTag: req.profileTag,
                isAlive: () => sdkAlive,
                kill: () => {
                  if (sdkAlive) {
                    sdkAlive = false
                    mocks.sdkKillSpy(req.runtime.id)
                  }
                },
                rawHandle: null,
              }
            },
            connect: ({ handlers }: Parameters<AgentTransportPort['connect']>[0]) => {
              let mode = 'default'
              let model = 'claude-sonnet-4-6'
              return {
                endpoint: {
                  request: async <T>(method: string, params?: unknown) => {
                    const rec = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
                    if (method === 'initialize') {
                      return {
                        protocolVersion: 1,
                        agentInfo: { name: 'claude-sdk-mock', version: '0.3.336' },
                        agentCapabilities: { loadSession: true },
                        authMethods: [],
                      } as T
                    }
                    if (method === 'session/new') {
                      return {
                        sessionId: 'claude-sdk-sess-1',
                        configOptions: [
                          { configId: 'model', name: 'Model', type: 'select', currentValue: model },
                          { configId: 'mode', name: 'Mode', type: 'select', currentValue: mode },
                        ],
                      } as T
                    }
                    if (method === 'session/set_config_option') {
                      if (rec.configId === 'model' && typeof rec.value === 'string') model = rec.value
                      if (rec.configId === 'mode' && typeof rec.value === 'string') mode = rec.value
                      return {
                        configOptions: [
                          { configId: 'model', name: 'Model', type: 'select', currentValue: model },
                          { configId: 'mode', name: 'Mode', type: 'select', currentValue: mode },
                        ],
                      } as T
                    }
                    if (method === 'session/prompt') {
                      handlers.onSessionUpdate({
                        sessionId: String(rec.sessionId ?? 'claude-sdk-sess-1'),
                        update: {
                          sessionUpdate: 'agent_message_chunk',
                          content: { type: 'text', text: 'Claude SDK 直连答复' },
                        },
                      })
                      return { stopReason: 'end_turn' } as T
                    }
                    throw new Error(`unexpected method: ${method}`)
                  },
                  requestWithActivity: async <T>(method: string, params: unknown) => {
                    const rec = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
                    if (method === 'session/prompt') {
                      handlers.onSessionUpdate({
                        sessionId: String(rec.sessionId ?? 'claude-sdk-sess-1'),
                        update: {
                          sessionUpdate: 'agent_message_chunk',
                          content: { type: 'text', text: 'Claude SDK 直连答复' },
                        },
                      })
                      return { stopReason: 'end_turn' } as T
                    }
                    return {} as T
                  },
                  notify: async () => undefined,
                  closeSessions: async () => [],
                  createActivityController: () => ({
                    touch: () => undefined,
                    pause: () => () => undefined,
                    dispose: () => undefined,
                    signal: new AbortController().signal,
                  }) as never,
                },
                releaseSession: () => undefined,
                close: () => undefined,
              }
            },
          },
        }
      }
      return adapter
    },
  }
})

vi.mock('./process-manager', async (original) => {
  const actual = await original<typeof import('./process-manager')>()
  return {
    ...actual,
    getLiveAcpProcess: () => undefined,
    spawnAcpProcess: (options: { runtime: { id: string }; onExit?: (code: number | null, signal: NodeJS.Signals | null) => void }) => {
      mocks.spawnSpy(options.runtime.id)
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      const emitter = new EventEmitter()
      const child = Object.assign(emitter, {
        stdin,
        stdout,
        stderr,
        pid: 4242,
        killed: false,
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
        kill: () => {
          if (child.exitCode === null) {
            child.killed = true
            child.exitCode = 0
            stdin.end()
            stdout.end()
            stderr.end()
            emitter.emit('exit', 0, null)
            options.onExit?.(0, null)
          }
          return true
        },
      }) as FakeChild

      let buf = ''
      stdin.setEncoding('utf8')
      stdin.on('data', (chunk: string) => {
        buf += chunk
        while (true) {
          const nl = buf.indexOf('\n')
          if (nl === -1) break
          const raw = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!raw) continue
          const parsed = JSON.parse(raw) as Record<string, unknown>
          mocks.onOutgoingLine?.(parsed, child)
        }
      })

      const handle: SpawnedAcpProcess = {
        runtimeId: options.runtime.id,
        child: child as unknown as SpawnedAcpProcess['child'],
        spawnedAt: Date.now(),
        stderrTail: [],
        kill: () => {
          mocks.killSpy(options.runtime.id)
          child.kill()
        },
      }
      mocks.currentChild = child
      mocks.currentHandle = handle
      return handle
    },
  }
})

import { connectAcp, disconnectAcp } from './acp-connection'
import { setAcpPermissionBridge } from './acp-bridges'
import {
  cancelAcp,
  compactAcpSession,
  forkAcpSession,
  getAcpQuota,
  promptAcp,
  rewindAcpSession,
  setAcpConfigOption,
  steerAcpSession,
} from './acp-session-ops'
import { onAcpSessionUpdate } from './acp-state'
import { buildMissingRuntimeCliMessage } from './process-manager'

function sendLine(child: FakeChild, frame: Record<string, unknown>): void {
  child.stdout.write(`${JSON.stringify(frame)}\n`)
}

let tempHome = ''
let scope: ReturnType<typeof getAcpContext>
let otherScope: ReturnType<typeof getAcpContext>

beforeEach(() => {
  tempHome = mkdtempSync(join(tmpdir(), 'montree-native-transport-'))
  mocks.userDataDir = tempHome
  mocks.currentChild = null
  mocks.currentHandle = null
  mocks.onOutgoingLine = null
  mocks.killSpy.mockClear()
  scope = getAcpContext(`native-win-${Math.random()}`)
  otherScope = getAcpContext(`native-other-${Math.random()}`)
})

afterEach(async () => {
  await runInAcpContext(scope, () => disconnectAcp('test-cleanup', { killProcess: true }))
  forgetAcpContext(scope)
  forgetAcpContext(otherScope)
  rmSync(tempHome, { recursive: true, force: true })
})

describe('Wave 2: @yitom/acp-client plugin.transport 原生运行时接线', () => {
  it('codex-native 完整生命周期：握手/建会话/MCP 注入/模型与思考配置/审批/流式回复与缓存用量/断连回收', async () => {
    const receivedMethods: string[] = []
    let capturedMcpServers: Record<string, unknown> | undefined
    let approvalDecision: unknown
    let unsubscribedThread: string | undefined

    mocks.onOutgoingLine = (msg, child) => {
      if (typeof msg.method === 'string') {
        receivedMethods.push(msg.method)
        const id = msg.id
        const params = (msg.params ?? {}) as Record<string, unknown>

        if (msg.method === 'initialize') {
          sendLine(child, {
            id,
            result: { serverInfo: { name: 'codex-app-server', version: '0.118.0' } },
          })
          return
        }
        if (msg.method === 'model/list') {
          sendLine(child, {
            id,
            result: {
              data: [
                {
                  model: 'gpt-5.3-codex',
                  displayName: 'GPT-5.3 Codex',
                  supportedReasoningEfforts: ['low', 'medium', 'high'],
                  isDefault: true,
                },
              ],
            },
          })
          return
        }
        if (msg.method === 'account/read') {
          sendLine(child, {
            id,
            result: { account: { email: 'user@example.com', planType: 'plus' }, requiresOpenaiAuth: true },
          })
          return
        }
        if (msg.method === 'account/rateLimits/read') {
          sendLine(child, {
            id,
            result: {
              rateLimits: {
                limitId: 'codex',
                limitName: '5h limit',
                primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1800000000 },
              },
            },
          })
          return
        }
        if (msg.method === 'turn/steer') {
          receivedMethods.push('turn/steer')
          sendLine(child, { id, result: {} })
          return
        }
        if (msg.method === 'thread/compact/start') {
          receivedMethods.push('thread/compact/start')
          sendLine(child, { id, result: {} })
          return
        }
        if (msg.method === 'thread/fork') {
          receivedMethods.push('thread/fork')
          sendLine(child, {
            id,
            result: { thread: { id: 'thr-forked' }, model: 'gpt-5.3-codex', effort: 'high' },
          })
          return
        }
        if (msg.method === 'thread/turns/list') {
          receivedMethods.push('thread/turns/list')
          sendLine(child, {
            id,
            result: { data: [{ id: 'turn-1' }], nextCursor: null },
          })
          return
        }
        if (msg.method === 'thread/revert') {
          receivedMethods.push('thread/revert')
          sendLine(child, { id, result: { thread: { id: 'thr-1' } } })
          return
        }
        if (msg.method === 'thread/start') {
          const config = params.config as Record<string, unknown> | undefined
          capturedMcpServers = config?.mcp_servers as Record<string, unknown> | undefined
          sendLine(child, {
            id,
            result: {
              thread: { id: 'thr-1' },
              model: 'gpt-5.3-codex',
              effort: 'medium',
            },
          })
          return
        }
        if (msg.method === 'turn/start') {
          sendLine(child, { id, result: { turn: { id: 'turn-1' } } })
          sendLine(child, { method: 'turn/started', params: { threadId: 'thr-1', turn: { id: 'turn-1' } } })
          sendLine(child, {
            method: 'item/agentMessage/delta',
            params: { threadId: 'thr-1', delta: 'Codex 原生流式输出 ' },
          })
          sendLine(child, {
            id: 'srv-approval-1',
            method: 'item/commandExecution/requestApproval',
            params: {
              threadId: 'thr-1',
              itemId: 'cmd-1',
              command: 'ls -la',
              availableDecisions: ['accept', 'decline'],
            },
          })
          return
        }
        if (msg.method === 'thread/unsubscribe') {
          unsubscribedThread = String(params.threadId ?? '')
          sendLine(child, { id, result: {} })
          return
        }
        if (id !== undefined) {
          sendLine(child, { id, result: {} })
        }
      } else if (msg.id === 'srv-approval-1' && child) {
        approvalDecision = msg.result
        sendLine(child, {
          method: 'thread/tokenUsage/updated',
          params: {
            threadId: 'thr-1',
            tokenUsage: {
              modelContextWindow: 200_000,
              last: {
                inputTokens: 1200,
                outputTokens: 300,
                cachedInputTokens: 900,
                totalTokens: 1500,
              },
            },
          },
        })
        sendLine(child, {
          method: 'turn/completed',
          params: { threadId: 'thr-1', turn: { id: 'turn-1', status: 'completed' } },
        })
      }
    }

    const permissionRequests: Array<Record<string, unknown>> = []
    let steerPromise: Promise<unknown> | null = null
    const updates: AcpSessionUpdateEvent[] = []
    const otherUpdates: AcpSessionUpdateEvent[] = []

    const unsubMain = runInAcpContext(scope, () => {
      setAcpPermissionBridge(async ({ params }) => {
        permissionRequests.push(params)
        steerPromise = steerAcpSession({
          sessionId: 'thr-1',
          prompt: [{ type: 'text', text: '补充约束：只看第一章' }],
        })
        await steerPromise
        return { outcome: 'selected', optionId: 'accept' }
      })
      return onAcpSessionUpdate((ev) => updates.push(ev))
    })
    const unsubOther = runInAcpContext(otherScope, () =>
      onAcpSessionUpdate((ev) => otherUpdates.push(ev)),
    )

    try {
      const connected = await runInAcpContext(scope, () =>
        connectAcp({ runtimeId: 'codex-native', cwd: tempHome }),
      )
      expect(connected.ok).toBe(true)
      if (!connected.ok || connected.value.phase !== 'ready') {
        throw new Error('codex-native failed to become ready')
      }
      expect(connected.value.sessionId).toBe('thr-1')
      expect(connected.value).toMatchObject({
        steeringMode: 'inject',
        compactionSupported: true,
        forkMode: 'checkpoint',
        rewindSupported: true,
        quotaSupported: true,
      })
      expect(connected.value.configOptions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ configId: 'model', currentValue: 'gpt-5.3-codex' }),
          expect.objectContaining({ configId: 'effort', currentValue: 'medium' }),
        ]),
      )
      expect(receivedMethods).toContain('initialized')
      expect(capturedMcpServers).toHaveProperty('montree')
      expect(runInAcpContext(scope, () => getAcpState().transportConn)).not.toBeNull()
      expect(runInAcpContext(scope, () => getAcpState().sdkConn)).toBeNull()

      const updatedOpt = await runInAcpContext(scope, () =>
        setAcpConfigOption({ sessionId: 'thr-1', configId: 'effort', value: 'high' }),
      )
      expect(updatedOpt.ok).toBe(true)
      if (updatedOpt.ok) {
        expect(updatedOpt.value.configOptions.find((o) => o.configId === 'effort')?.currentValue).toBe('high')
      }

      const prompted = await runInAcpContext(scope, () =>
        promptAcp({
          sessionId: 'thr-1',
          prompt: [{ type: 'text', text: '测试原生 Codex' }],
        }),
      )
      expect(prompted).toEqual({ ok: true, value: { stopReason: 'end_turn' } })
      expect(await steerPromise).toEqual({ ok: true, value: undefined })
      expect(receivedMethods).toContain('turn/steer')
      expect(permissionRequests).toHaveLength(1)
      expect(approvalDecision).toEqual({ decision: 'accept' })
      expect(otherUpdates).toHaveLength(0)

      const compactRes = await runInAcpContext(scope, () =>
        compactAcpSession({ sessionId: 'thr-1' }),
      )
      expect(compactRes).toEqual({ ok: true, value: undefined })
      expect(receivedMethods).toContain('thread/compact/start')

      const rewindRes = await runInAcpContext(scope, () =>
        rewindAcpSession({ sessionId: 'thr-1', numTurns: 1 }),
      )
      expect(rewindRes).toEqual({ ok: true, value: undefined })
      expect(receivedMethods).toContain('thread/turns/list')
      expect(receivedMethods).toContain('thread/revert')

      const forkRes = await runInAcpContext(scope, () =>
        forkAcpSession({ sessionId: 'thr-1' }),
      )
      expect(forkRes.ok).toBe(true)
      if (forkRes.ok) {
        expect(forkRes.value.sessionId).toBe('thr-forked')
      }
      expect(receivedMethods).toContain('thread/fork')

      const quotaRes = await runInAcpContext(scope, () =>
        getAcpQuota({ runtimeId: 'codex-native', sessionId: 'thr-forked', force: true }),
      )
      expect(quotaRes.ok).toBe(true)
      if (quotaRes.ok) {
        expect(quotaRes.value?.primaryWindow?.percentLeft).toBe(88)
      }

      expect(updates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sessionId: 'thr-1',
            update: expect.objectContaining({
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Codex 原生流式输出 ' },
            }),
          }),
          expect.objectContaining({
            sessionId: 'thr-1',
            update: expect.objectContaining({
              sessionUpdate: 'usage_update',
              used: 1500,
              size: 200_000,
              _meta: expect.objectContaining({
                promptTokens: 1200,
                inputTokens: 300,
                outputTokens: 300,
                cachedReadTokens: 900,
              }),
            }),
          }),
        ]),
      )

      const disconnected = await runInAcpContext(scope, () => disconnectAcp('done'))
      expect(disconnected).toEqual({ ok: true, value: undefined })
      expect(unsubscribedThread).toBe('thr-forked')
      expect(mocks.killSpy).toHaveBeenCalledWith('codex-native')
      expect(runInAcpContext(scope, () => getAcpState().transportConn)).toBeNull()
    } finally {
      unsubMain()
      unsubOther()
    }
  })

  it('claude-native 完整生命周期：control_request 握手/MCP 注入/模型切换/权限回调/中途引导/压缩/分支/回退与取消中断', async () => {
    let capturedMcpServers: Record<string, unknown> | undefined
    let setModelTo: string | undefined
    let interrupted = false
    let canUseToolResponse: Record<string, unknown> | undefined
    let compactedCommand = ''
    let forkedCalled = false
    let rewoundCalled = false
    const userMessages: unknown[] = []

    mocks.onOutgoingLine = (msg, child) => {
      if (msg.type === 'control_request') {
        const requestId = String(msg.request_id)
        const req = (msg.request ?? {}) as Record<string, unknown>
        const subtype = String(req.subtype)

        if (subtype === 'initialize') {
          sendLine(child, {
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: requestId,
              response: {
                models: [{ value: 'claude-sonnet-4-6', displayName: 'Claude Sonnet 4.6' }],
                model: 'claude-sonnet-4-6',
                version: '2.1.0',
              },
            },
          })
          return
        }
        if (subtype === 'mcp_set_servers') {
          capturedMcpServers = req.servers as Record<string, unknown> | undefined
          sendLine(child, {
            type: 'control_response',
            response: { subtype: 'success', request_id: requestId, response: {} },
          })
          return
        }
        if (subtype === 'set_model') {
          setModelTo = String(req.model ?? '')
          sendLine(child, {
            type: 'control_response',
            response: { subtype: 'success', request_id: requestId, response: {} },
          })
          return
        }
        if (subtype === 'fork_session') {
          forkedCalled = true
          sendLine(child, {
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: requestId,
              response: { session_id: 'claude-forked-1' },
            },
          })
          return
        }
        if (subtype === 'rewind_files') {
          rewoundCalled = true
          sendLine(child, {
            type: 'control_response',
            response: { subtype: 'success', request_id: requestId, response: {} },
          })
          return
        }
        if (subtype === 'interrupt') {
          interrupted = true
          sendLine(child, {
            type: 'control_response',
            response: { subtype: 'success', request_id: requestId, response: {} },
          })
          return
        }
        sendLine(child, {
          type: 'control_response',
          response: { subtype: 'success', request_id: requestId, response: {} },
        })
        return
      }

      if (msg.type === 'user') {
        const sid = String(msg.session_id ?? 'claude-session-1')
        const message = (msg.message ?? {}) as { content?: Array<{ type?: string; text?: string }> }
        const firstText = message.content?.[0]?.text ?? ''
        userMessages.push(firstText)
        if (firstText.startsWith('/compact')) {
          compactedCommand = firstText
          sendLine(child, {
            type: 'result',
            subtype: 'success',
            session_id: sid,
          })
          return
        }
        if (firstText === 'hello') {
          sendLine(child, {
            type: 'stream_event',
            session_id: sid,
            event: {
              type: 'content_block_delta',
              delta: { type: 'text_delta', text: 'Claude 原生直连答复' },
            },
          })
          sendLine(child, {
            type: 'control_request',
            request_id: 'claude-perm-1',
            request: {
              subtype: 'can_use_tool',
              tool_name: 'Bash',
              tool_use_id: 'tu-1',
              input: { command: 'pwd' },
            },
          })
        }
        return
      }

      if (msg.type === 'control_response') {
        const resp = (msg.response ?? {}) as Record<string, unknown>
        if (resp.request_id === 'claude-perm-1') {
          canUseToolResponse = resp.response as Record<string, unknown> | undefined
          sendLine(child, {
            type: 'result',
            subtype: 'success',
            session_id: runInAcpContext(scope, () => getAcpState().sessionId) ?? 'claude-session',
            total_cost_usd: 0.012,
            usage: {
              input_tokens: 400,
              output_tokens: 150,
              cache_read_input_tokens: 300,
              cache_creation_input_tokens: 50,
            },
            modelUsage: {
              'claude-sonnet-4-6': { contextWindow: 200_000 },
            },
          })
        }
      }
    }

    let claudeSteerResult: unknown
    const updates: AcpSessionUpdateEvent[] = []
    const unsub = runInAcpContext(scope, () => {
      setAcpPermissionBridge(async ({ sessionId: permSid }) => {
        if (permSid) {
          claudeSteerResult = await steerAcpSession({
            sessionId: permSid,
            prompt: [{ type: 'text', text: '补充引导' }],
          })
        }
        return { outcome: 'selected', optionId: 'allow' }
      })
      return onAcpSessionUpdate((ev) => updates.push(ev))
    })

    try {
      const connected = await runInAcpContext(scope, () =>
        connectAcp({ runtimeId: 'claude-native', cwd: tempHome }),
      )
      expect(connected.ok).toBe(true)
      if (!connected.ok || connected.value.phase !== 'ready') {
        throw new Error('claude-native failed to become ready')
      }
      const sid = connected.value.sessionId
      expect(connected.value).toMatchObject({
        steeringMode: 'inject',
        compactionSupported: true,
        compactionInstructionsSupported: true,
        forkMode: 'checkpoint',
        rewindSupported: true,
        quotaSupported: true,
      })
      expect(capturedMcpServers?.montree).toMatchObject({ type: 'stdio' })

      const optRes = await runInAcpContext(scope, () =>
        setAcpConfigOption({ sessionId: sid, configId: 'model', value: 'claude-opus-4-6' }),
      )
      expect(optRes.ok).toBe(true)
      expect(setModelTo).toBe('claude-opus-4-6')

      const promptRes = await runInAcpContext(scope, () =>
        promptAcp({ sessionId: sid, prompt: [{ type: 'text', text: 'hello' }] }),
      )
      expect(promptRes).toEqual({ ok: true, value: { stopReason: 'end_turn' } })
      expect(claudeSteerResult).toEqual({ ok: true, value: undefined })
      expect(userMessages).toContain('补充引导')
      expect(canUseToolResponse).toMatchObject({ behavior: 'allow', toolUseID: 'tu-1' })

      const compactRes = await runInAcpContext(scope, () =>
        compactAcpSession({ sessionId: sid, instructions: '保留重点' }),
      )
      expect(compactRes).toEqual({ ok: true, value: undefined })
      expect(compactedCommand).toBe('/compact 保留重点')

      const rewindRes = await runInAcpContext(scope, () =>
        rewindAcpSession({ sessionId: sid, userMessageId: 'u-1' }),
      )
      expect(rewindRes).toEqual({ ok: true, value: undefined })
      expect(rewoundCalled).toBe(true)

      const forkRes = await runInAcpContext(scope, () =>
        forkAcpSession({ sessionId: sid }),
      )
      expect(forkRes.ok).toBe(true)
      expect(forkedCalled).toBe(true)
      if (forkRes.ok) {
        expect(forkRes.value.sessionId).toBe('claude-forked-1')
      }

      expect(updates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            update: expect.objectContaining({
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Claude 原生直连答复' },
            }),
          }),
          expect.objectContaining({
            update: expect.objectContaining({
              sessionUpdate: 'usage_update',
              used: 900,
              size: 200_000,
              cost: { amount: 0.012, currency: 'USD' },
              _meta: expect.objectContaining({
                inputTokens: 400,
                outputTokens: 150,
                cachedReadTokens: 300,
                cachedWriteTokens: 50,
              }),
            }),
          }),
        ]),
      )

      const cancelled = runInAcpContext(scope, () => cancelAcp({ sessionId: 'claude-forked-1' }))
      expect(cancelled).toEqual({ ok: true, value: undefined })
      await new Promise((r) => setTimeout(r, 20))
      expect(interrupted).toBe(true)

      await runInAcpContext(scope, () => disconnectAcp('done'))
      expect(mocks.killSpy).toHaveBeenCalledWith('claude-native')
      expect(runInAcpContext(scope, () => getAcpState().transportConn)).toBeNull()
    } finally {
      unsub()
    }
  })

  it('claude-sdk 通过 transport.launch 托管会话，跳过 spawnAcpProcess 并在断开时回收', async () => {
    const scope = getAcpContext('claude-sdk-test')
    mocks.spawnSpy.mockClear()
    mocks.sdkLaunchSpy.mockClear()
    mocks.sdkKillSpy.mockClear()
    const tempHome = mkdtempSync(join(tmpdir(), 'montree-claude-sdk-'))
    const updates: AcpSessionUpdateEvent[] = []
    const unsub = runInAcpContext(scope, () => onAcpSessionUpdate((event) => updates.push(event)))
    try {
      const connected = await runInAcpContext(scope, () =>
        connectAcp({ runtimeId: 'claude-sdk', cwd: tempHome }),
      )
      expect(connected.ok).toBe(true)
      expect(mocks.spawnSpy).not.toHaveBeenCalled()
      expect(mocks.sdkLaunchSpy).toHaveBeenCalledWith('claude-sdk', '/fake/bin/claude')
      expect(runInAcpContext(scope, () => getAcpState().processHandle)).toBeNull()
      expect(runInAcpContext(scope, () => getAcpState().managedTransportProcess)).not.toBeNull()

      const updated = await runInAcpContext(scope, () =>
        setAcpConfigOption({ sessionId: 'claude-sdk-sess-1', configId: 'model', value: 'claude-opus-4-6' }),
      )
      expect(updated.ok).toBe(true)
      if (updated.ok) {
        expect(updated.value.configOptions.find((opt) => opt.configId === 'model')?.currentValue).toBe('claude-opus-4-6')
      }

      const prompted = await runInAcpContext(scope, () =>
        promptAcp({ sessionId: 'claude-sdk-sess-1', prompt: [{ type: 'text', text: 'hello' }] }),
      )
      expect(prompted).toEqual({ ok: true, value: { stopReason: 'end_turn' } })
      expect(updates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sessionId: 'claude-sdk-sess-1',
            update: expect.objectContaining({
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Claude SDK 直连答复' },
            }),
          }),
        ]),
      )

      await runInAcpContext(scope, () => disconnectAcp('done'))
      expect(mocks.sdkKillSpy).toHaveBeenCalledWith('claude-sdk')
      expect(runInAcpContext(scope, () => getAcpState().managedTransportProcess)).toBeNull()
      expect(runInAcpContext(scope, () => getAcpState().transportConn)).toBeNull()
    } finally {
      unsub()
      forgetAcpContext(scope)
      rmSync(tempHome, { recursive: true, force: true })
    }
  })

  it('缺少原生 CLI 时返回明确的中文安装引导文案', () => {
    expect(buildMissingRuntimeCliMessage({ id: 'codex-native', name: 'ChatGPT 原生', command: 'codex' })).toContain('codex login')
    expect(buildMissingRuntimeCliMessage({ id: 'claude-native', name: 'Claude 原生', command: 'claude' })).toContain('claude login')
    expect(buildMissingRuntimeCliMessage({ id: 'claude-sdk', name: 'Claude', command: 'claude' })).toContain('claude login')
    expect(buildMissingRuntimeCliMessage({ id: 'pi-native', name: 'Pi 原生', command: 'pi' })).toContain('Pi CLI')
  })
})
