import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpawnedAcpProcess } from './process-manager'
import { getAcpContext, runInAcpContext, forgetAcpContext } from './acp-context'
import { getAcpState, syncSessionAudioPromptCapability } from './acp-state'
import { McpConnectionHealth } from './mcp/connection-health'
import { restoreOrCreateAcpSession as restoreSession, type RuntimeErrorClassifier } from '@yitom/acp-client/plugin'
import { bindSessionMcp, getSessionMcpBinding, type McpProcessRestartInput } from './mcp-session-recovery'

const mocks = vi.hoisted(() => ({
  live: null as SpawnedAcpProcess | null,
  spawn: vi.fn(), initialize: vi.fn(), restore: vi.fn(), sessionRequest: vi.fn(),
  active: 0, maximum: 0,
  classifyError: vi.fn<RuntimeErrorClassifier>(),
  mcpHealth: null as McpConnectionHealth | null,
  permissionHandler: null as null | ((payload: {
    sessionId?: string
    params: Record<string, unknown>
    normalized?: { kind?: string; nonAutoApprovable?: boolean; securityWarning?: { title?: string; message?: string } }
  }) => Promise<unknown>),
  safeDialect: null as null | Record<string, unknown>,
  initializeParams: null as Record<string, unknown> | null,
}))
// userData 指向系统临时目录：曾用字面量 'D:/test-home'，在 Linux/macOS 上会在仓库内生成 `D:` 目录
vi.mock('electron', async () => {
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  return { app: { getVersion: () => '0.4.12', getAppPath: () => process.cwd(), getPath: () => join(tmpdir(), 'montree-acp-connection-test-home') } }
})
vi.mock('./agent-resources', () => ({ initializeAgentResources: async () => process.cwd()+'/apps/desktop/resources/agent', montreeAgentResourceDir: () => process.cwd()+'/apps/desktop/resources/agent' }))
vi.mock('./agent-sandbox-cwd', () => ({ resolveAgentCwd: () => ({ cwd: 'D:\\books', source: 'workspace' }) }))
vi.mock('../bun-runtime', async (original) => ({ ...await original<typeof import('../bun-runtime')>(), ensureBunForCommand: async () => ({ ok: true }) }))
vi.mock('./acp-proxy-service', () => ({ readAcpProxySettings: async () => ({}), buildAcpProxySpawnEnv: () => ({ env: {}, envRemove: [] }) }))
vi.mock('./mcp/stdio-server', () => ({
  startWindowMcpServer: async () => ({
    url: 'test-pipe',
    authToken: 'test-token',
    health: mocks.mcpHealth ?? undefined,
    notifyToolListChanged: async () => 1,
  }),
}))
vi.mock('./client-handlers', () => ({
  registerAcpClientHandlers: (_sdk: unknown, handlers: { onPermission: (payload: { sessionId?: string; params: Record<string, unknown> }) => Promise<unknown> }) => {
    mocks.permissionHandler = handlers.onPermission
  },
}))
vi.mock('./acp-bridges', async (original) => ({
  ...await original<typeof import('./acp-bridges')>(),
  safeGetAdapter: () => (mocks.safeDialect ? { dialect: mocks.safeDialect } : {}),
  safeProbeAuth: () => ({ looksLoggedIn: true }),
}))
vi.mock('./process-manager', async (original) => ({
  ...await original<typeof import('./process-manager')>(),
  getLiveAcpProcess: (_runtimeId: string, _cwd?: string, tag?: string | null) =>
    tag !== undefined && (mocks.live?.profileTag ?? null) !== tag ? undefined : mocks.live,
  isSpawnedAcpProcessAlive: () => true,
  spawnAcpProcess: (...args: unknown[]) => mocks.spawn(...args),
}))
vi.mock('@yitom/acp-client/plugin', async (original) => {
  const sdk = await original<typeof import('@yitom/acp-client/plugin')>()
  return {
    ...sdk,
    getRuntimePlugin: (...args: Parameters<typeof sdk.getRuntimePlugin>) => ({
      ...sdk.getRuntimePlugin(...args), errors: { classifyError: mocks.classifyError },
    }),
  }
})
vi.mock('./session-open', async (original) => ({
  ...await original<typeof import('./session-open')>(),
  restoreOrCreateAcpSession: (...args: unknown[]) => mocks.restore(...args),
}))
vi.mock('./sdk-client', () => ({
  ACP_PROMPT_IDLE_TIMEOUT_MS: 300_000,
  ACP_PROMPT_MAX_DURATION_MS: 0,
  createSdkRequestActivityController: () => ({ touch: vi.fn(), pause: () => () => undefined }),
  connectSdkClient: (child: { label: string }, register?: (sdk: unknown) => void) => {
    mocks.maximum = Math.max(mocks.maximum, ++mocks.active)
    register?.({})
    let closed = false
    return { app: {}, connection: { agent: { label: child.label }, close: () => { if (!closed) { mocks.active--; closed = true } } }, streamHandle: { dispose: vi.fn() } }
  },
  sdkRequest: (agent: { label: string }, method: string, params:unknown) => {
    if (method === 'initialize') {
      mocks.initializeParams = (params && typeof params === 'object' ? params as Record<string, unknown> : null)
      return mocks.initialize(agent.label)
    }
    return mocks.sessionRequest(method,params)
  },
  sdkRequestWithActivity: (agent: { label: string }, method: string, params: unknown) => {
    if (method === 'initialize') return mocks.initialize(agent.label)
    return mocks.sessionRequest(method, params)
  },
}))

import { authenticateAcp, connectAcp, disconnectAcp, logoutAcp, restartAcpForMcp, setAcpGenerativeUiEnabled, setAntigravityTrustMontreeWrites } from './acp-connection'
import { setAcpPermissionBridge } from './acp-bridges'
import { archiveAcpSession, compactAcpSession, createAcpSession, deleteAcpSession, listAcpSessions, loadAcpSession, setAcpSessionMode, setAcpSessionTitle, unarchiveAcpSession } from './acp-session-ops'
import { emitSessionUpdate } from './acp-bridges'
import { onAcpSessionUpdate, releaseAcpSession } from './acp-state'

function processHandle(label: string): SpawnedAcpProcess {
  const child = Object.assign(new EventEmitter(), { label, stdout: {}, stdin: {} })
  return { child, kill: vi.fn(() => { mocks.live = null }), stderrTail: [] } as unknown as SpawnedAcpProcess
}
const initialized = { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } }, authMethods: [] }
let scope: ReturnType<typeof getAcpContext>
let configHome: string
beforeEach(() => {
  // 固定兼容路径，避免开发机现有 Codex 配置与 CI 空 HOME 导致不同温进程标签。
  configHome = mkdtempSync(join(tmpdir(), 'montree-reconnect-home-'))
  writeFileSync(join(configHome, 'config.toml'), 'model = "fixture"\n')
  vi.stubEnv('CODEX_HOME', configHome)
  vi.stubEnv('CODEX_PATH', '')
  vi.stubEnv('CODEX_CONFIG', '{}')
  vi.clearAllMocks()
  mocks.sessionRequest.mockResolvedValue({sessionId:'secondary',configOptions:[]})
  scope = getAcpContext(`reconnect-${Math.random()}`)
  mocks.active = 0; mocks.maximum = 0
  mocks.mcpHealth = null
  mocks.permissionHandler = null
  mocks.live = processHandle('warm')
  mocks.spawn.mockImplementation(() => (mocks.live = processHandle('cold')))
  mocks.initialize.mockImplementation(async (label: string) => { if (label === 'warm') throw new Error('Internal error'); return initialized })
  mocks.restore.mockResolvedValue({ sessionId: 'old-session', sessionRestored: true, restoreMethod: 'resume', restoreAttempts: [], configOptions: [] })
})
afterEach(async () => {
  await runInAcpContext(scope, () => disconnectAcp(undefined, { killProcess: true }))
  forgetAcpContext(scope)
  vi.unstubAllEnvs()
  rmSync(configHome, { recursive: true, force: true })
})
const payload = { runtimeId: 'codex-acp', resumeSessionId: 'old-session', hasLocalHistory: true }

describe('ACP reconnect', () => {
  function recoveryInput(): McpProcessRestartInput {
    const state = getAcpState(scope)
    const health = new McpConnectionHealth()
    const handle = { url: 'test-pipe', authToken: 'test-token', health, close: async () => undefined }
    state.runtimeId = 'opencode'; state.sessionId = 'old-session'; state.montreeMcp = handle
    state.processHandle = mocks.live
    mocks.initialize.mockResolvedValue(initialized)
    mocks.restore.mockImplementation(restoreSession)
    return { sessionId: 'old-session', cwd: 'D:\\books', handle, signal: new AbortController().signal,
      generation: state.connectGeneration, advanceGeneration: vi.fn() }
  }

  it('MCP 超时后强制杀旧进程并冷启动，恢复同一会话且等待新 tools/list', async () => {
    const input = recoveryInput()
    const old = mocks.live!
    mocks.sessionRequest.mockImplementation(async (method: string, params) => {
      expect(method).toBe('session/resume')
      expect(params).toMatchObject({ sessionId: 'old-session', mcpServers: [{ name: 'montree' }] })
      input.handle.health!.discovered({})
      return { sessionId: 'old-session', configOptions: [] }
    })
    await runInAcpContext(scope, () => restartAcpForMcp(input))
    expect(old.kill).toHaveBeenCalledOnce()
    expect(mocks.spawn).toHaveBeenCalledOnce()
    expect(mocks.initialize).toHaveBeenCalledTimes(1)
    expect(mocks.sessionRequest).toHaveBeenCalledOnce()
    expect(getAcpState(scope).sessionId).toBe('old-session')
    expect(input.advanceGeneration).toHaveBeenCalledWith(input.generation + 1)
  })

  it('冷恢复的 resume/load 均失败时禁止调用 session/new，且关闭失败进程', async () => {
    const input = recoveryInput()
    mocks.sessionRequest.mockRejectedValue(new Error('session not found'))
    await expect(runInAcpContext(scope, () => restartAcpForMcp(input))).rejects.toThrow()
    expect(mocks.sessionRequest.mock.calls.map(([method]) => method)).toEqual(['session/resume', 'session/load'])
    expect(mocks.spawn).toHaveBeenCalledOnce()
    expect(getAcpState(scope).sdkConn).toBeNull()
  })

  it('冷恢复不得接收其他会话 ID，也不会发送 prompt', async () => {
    const input = recoveryInput()
    mocks.sessionRequest.mockResolvedValue({ sessionId: 'wrong-session' })
    await expect(runInAcpContext(scope, () => restartAcpForMcp(input))).rejects.toThrow()
    expect(mocks.sessionRequest.mock.calls.every(([method]) => ['session/resume', 'session/load'].includes(method))).toBe(true)
    expect(getAcpState(scope).sessionId).toBeNull()
  })

  it('存在其他活动 prompt 或请求已经取消时不重启进程', async () => {
    const input = recoveryInput()
    getAcpState(scope).activePromptSessionId = 'busy'
    await expect(runInAcpContext(scope, () => restartAcpForMcp(input))).rejects.toThrow('状态已变化')
    getAcpState(scope).activePromptSessionId = null
    const controller = new AbortController(); controller.abort()
    await expect(runInAcpContext(scope, () => restartAcpForMcp({ ...input, signal: controller.signal }))).rejects.toThrow('已取消')
    expect(mocks.spawn).not.toHaveBeenCalled()
  })

  it('冷启动 RPC 成功但没有新的工具发现时仍失败，不把旧目录当作恢复', async () => {
    const input = recoveryInput()
    input.handle.health!.discovered({})
    const health = input.handle.health!
    health.waitForDiscovery = (after, signal) => McpConnectionHealth.prototype.waitForDiscovery.call(health, after, signal, 10)
    mocks.sessionRequest.mockResolvedValue({ sessionId: 'old-session' })
    const failure = await runInAcpContext(scope, () => restartAcpForMcp(input)).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toContain('重新发现')
    expect(mocks.spawn).toHaveBeenCalledOnce()
    expect(getAcpState(scope).sdkConn).toBeNull()
  })

  it('冷启动期间取消会清理进程，不继续恢复或发送消息', async () => {
    const input = recoveryInput()
    const controller = new AbortController()
    let started!: () => void
    let release!: () => void
    const entered = new Promise<void>(resolve => { started = resolve })
    const handshake = new Promise<void>(resolve => { release = resolve })
    mocks.initialize.mockImplementation(async () => { started(); await handshake; return initialized })
    const pending = runInAcpContext(scope, () => restartAcpForMcp({ ...input, signal: controller.signal }))
      .catch((error: unknown) => error)
    await entered
    runInAcpContext(scope, () => controller.abort())
    release()
    expect(await pending).toBeInstanceOf(Error)
    await runInAcpContext(scope, () => disconnectAcp(undefined, { killProcess: true }))
    expect(mocks.sessionRequest).not.toHaveBeenCalled()
    expect(getAcpState(scope).sdkConn).toBeNull()
  })

  it('冷启动后 Code mode 能力丢失时不降级发送', async () => {
    const input = recoveryInput()
    input.meta = { toolsMode: 'ptc' }
    await expect(runInAcpContext(scope, () => restartAcpForMcp(input))).rejects.toThrow('Code mode')
    expect(mocks.sessionRequest).not.toHaveBeenCalled()
  })

  it('规则标签变化时不取消仍在回答的旧会话', async () => {
    const old = mocks.live!
    old.profileTag = 'old-native-binding'
    const state = getAcpState(scope)
    state.processHandle = old
    state.activePromptSessionId = 'busy-session'
    state.codeModeSupported = true
    const health = new McpConnectionHealth()
    const handle = { url: 'test-pipe', authToken: 'test-token', health, close: vi.fn(async () => {}) }
    runInAcpContext(scope, () => bindSessionMcp('busy-session', handle, 'D:\\books'))
    const prevGeneration = state.connectGeneration

    const result = await runInAcpContext(scope, () => connectAcp(payload))
    expect(result.ok).toBe(false)
    expect(old.kill).not.toHaveBeenCalled()
    expect(mocks.initialize).not.toHaveBeenCalled()
    expect(mocks.spawn).not.toHaveBeenCalled()
    expect(state.activePromptSessionId).toBe('busy-session')
    expect(state.connectGeneration).toBe(prevGeneration)
    expect(state.codeModeSupported).toBe(true)
    expect(runInAcpContext(scope, () => getSessionMcpBinding('busy-session'))?.handle).toBe(handle)
  })

  it('新会话回显 native 必须对应真实 spawn 中的追加配置，恢复仍兼容', async () => {
    const home = mkdtempSync(join(tmpdir(), 'montree-connect-rules-'))
    vi.stubEnv('CODEX_HOME', home)
    try {
      mocks.initialize.mockResolvedValue({ ...initialized, agentInfo: { name: 'codex-acp', version: '2.2.2' } })
      mocks.restore.mockResolvedValue({ sessionId: 'fresh', sessionRestored: false, restoreMethod: 'new', restoreAttempts: [], configOptions: [] })
      const result = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'codex-acp' }))
      expect(result.ok && result.value.phase === 'ready' && result.value.promptMode).toBe('native')
      const env = mocks.spawn.mock.calls[0]![0].env
      expect(JSON.parse(env.CODEX_CONFIG).developer_instructions).toContain('montree_present')
      mocks.restore.mockResolvedValue({ sessionId: 'fresh', sessionRestored: true, restoreMethod: 'resume', restoreAttempts: [], configOptions: [] })
      const resumed = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'codex-acp', resumeSessionId: 'fresh' }))
      expect(resumed.ok && resumed.value.phase === 'ready' && resumed.value.promptMode).toBe('compatibility')
    } finally {
      vi.unstubAllEnvs()
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('温进程握手失败后自动冷启动一次，继续恢复原会话且不发中间错误状态', async () => {
    const statuses: string[] = []
    getAcpState(scope).statusListeners.add((event) => statuses.push(event.status))
    const old = mocks.live!
    const result = await runInAcpContext(scope, () => connectAcp(payload))
    expect(result.ok && result.value.phase === 'ready' && result.value.sessionId).toBe('old-session')
    expect(old.kill).toHaveBeenCalledOnce()
    expect(mocks.spawn).toHaveBeenCalledOnce()
    expect(mocks.restore.mock.calls[0]![0]).toMatchObject({ resumeSessionId: 'old-session' })
    expect(statuses).not.toContain('error')
    expect(mocks.maximum).toBe(1)
  })

  it('快速断连重连按顺序清理，连续相同连接共用请求，旧响应不拆新连接', async () => {
    let release!: () => void
    let entered!: () => void
    const started = new Promise<void>((resolve) => { entered = resolve })
    const paused = new Promise<void>((resolve) => { release = resolve })
    mocks.initialize.mockImplementationOnce(async () => { entered(); await paused; return initialized }).mockResolvedValue(initialized)
    const first = runInAcpContext(scope, () => connectAcp(payload))
    await started
    const disconnected = runInAcpContext(scope, () => disconnectAcp())
    const second = runInAcpContext(scope, () => connectAcp(payload))
    expect(runInAcpContext(scope, () => connectAcp(payload))).toBe(second)
    release()
    expect((await first).ok).toBe(false)
    await disconnected
    expect((await second).ok).toBe(true)
    expect(mocks.maximum).toBe(1)
    expect(getAcpState(scope).status).toBe('connected')
  })

  it('冷启动握手仍失败时停止重试并只报告最终错误', async () => {
    mocks.initialize.mockRejectedValue(new Error('Internal error'))
    const result = await runInAcpContext(scope, () => connectAcp(payload))
    expect(result.ok).toBe(false)
    expect(mocks.spawn).toHaveBeenCalledOnce()
    expect(mocks.initialize).toHaveBeenCalledTimes(2)
    expect(getAcpState(scope).status).toBe('error')
  })
  it('正常断开先等待会话 close 确认，再摘桥和结束进程', async () => {
    const state=getAcpState(scope)
    const handle=mocks.live!
    const order:string[]=[]
    let release!:()=>void
    let entered!:()=>void
    const started=new Promise<void>(r=>{entered=r})
    const acknowledged=new Promise<void>(r=>{release=r})
    state.runtimeId='agy';state.closeSessionSupported=true;state.processHandle=handle
    state.ownedSessionIds.set('agy',new Set(['owned']))
    state.sdkConn={agent:{request:async(method:string,params:{sessionId:string})=>{
      expect(method).toBe('session/close');expect(params.sessionId).toBe('owned')
      order.push('request');entered();await acknowledged;order.push('ack');return {}
    }},close:()=>{order.push('transport')}} as unknown as NonNullable<typeof state.sdkConn>
    const pending=runInAcpContext(scope,()=>disconnectAcp(undefined,{killProcess:true}))
    await started
    expect(handle.kill).not.toHaveBeenCalled()
    expect(order).toEqual(['request'])
    release();await pending
    expect(order).toEqual(['request','ack','transport'])
    expect(handle.kill).toHaveBeenCalledOnce()
  })

  it('主会话与批注副会话下发 SDK 原生参数，目录副会话不携带完整宿主规则', async () => {
    mocks.initialize.mockResolvedValue({...initialized,agentInfo:{name:'claude',version:'0.91.0'}})
    mocks.restore.mockResolvedValue({sessionId:'main',restoreMethod:'resume',sessionRestored:true,restoreAttempts:[],nativeSessionAccepted:true})
    const result=await runInAcpContext(scope,()=>connectAcp({runtimeId:'claude',resumeSessionId:'main'}))
    expect(result.ok && result.value.phase==='ready' && result.value.promptMode).toBe('native')
    const meta=mocks.restore.mock.calls[0]![0].sessionMeta
    expect(meta.systemPrompt.append).toContain('montree_present')
    expect(meta.claudeCode.options.plugins[0].path).toContain('resources')
    await runInAcpContext(scope,()=>createAcpSession())
    expect(mocks.sessionRequest.mock.lastCall).toEqual(['session/new',expect.objectContaining({_meta:meta})])
    await runInAcpContext(scope,()=>loadAcpSession({sessionId:'secondary',secondary:true}))
    expect(mocks.sessionRequest.mock.lastCall).toEqual(['session/load',expect.objectContaining({_meta:meta})])
    await runInAcpContext(scope,()=>createAcpSession(undefined,'toc'))
    expect(mocks.sessionRequest.mock.lastCall![1]).not.toHaveProperty('_meta')
    expect(getAcpState(scope).sessionId).toBe('main')
  })

  it('uses the runtime classifier on open, load and create session paths', async () => {
    const vendorError = new Error('vendor rejected extension')
    mocks.initialize.mockResolvedValue(initialized)
    mocks.restore.mockResolvedValue({ sessionId: 'main', restoreMethod: 'new', restoreAttempts: [] })
    expect((await runInAcpContext(scope, () => connectAcp({ runtimeId: 'claude' }))).ok).toBe(true)
    expect(mocks.restore.mock.calls[0]?.[0].classifyError).toBe(mocks.classifyError)

    const state = getAcpState(scope)
    state.connectionBinding!.sessionMeta = { fixture: true }
    mocks.classifyError.mockReturnValueOnce({ kind: 'unsupported_meta' }).mockReturnValueOnce({ kind: 'unsupported_meta' })
    mocks.sessionRequest.mockImplementation(async (_method, params) => {
      if (params._meta) throw vendorError
      return { sessionId: 'secondary' }
    })
    expect((await runInAcpContext(scope, () => loadAcpSession({ sessionId: 'secondary', secondary: true }))).ok).toBe(true)
    expect((await runInAcpContext(scope, () => createAcpSession())).ok).toBe(true)
    expect(mocks.classifyError.mock.calls).toEqual([
      [vendorError, { stage: 'open_session', method: 'session/load' }],
      [vendorError, { stage: 'open_session', method: 'session/new' }],
    ])
  })

  it.each([
    ['vendor login token expired', 'auth_required', true],
    ['authentication required in upstream diagnostic', 'protocol', false],
  ] as const)('uses classified %s to decide interactive authentication', async (message, kind, needsAuth) => {
    mocks.initialize.mockResolvedValue({ ...initialized, authMethods: [{ id: 'login', name: 'Login' }] })
    mocks.restore.mockRejectedValueOnce(new Error(message))
    mocks.classifyError.mockReturnValueOnce({ kind })
    const result = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'claude' }))
    if (needsAuth) {
      expect(result).toMatchObject({ ok: true, value: { phase: 'needs_auth' } })
    } else {
      expect(result).toMatchObject({ ok: false, error: { message } })
    }
  })

  it('releases only the previous primary session terminals on a successful switch', async () => {
    mocks.initialize.mockResolvedValue(initialized)
    await runInAcpContext(scope, () => connectAcp(payload))
    const manager = getAcpState(scope).terminalManager
    const release = vi.spyOn(manager, 'releaseSession')
    await runInAcpContext(scope, () => loadAcpSession({ sessionId: 'secondary', secondary: true }))
    expect(release).not.toHaveBeenCalled()
    await runInAcpContext(scope, () => loadAcpSession({ sessionId: 'secondary' }))
    expect(release.mock.calls).toEqual([['old-session']])
    expect(getAcpState(scope).sessionId).toBe('secondary')
  })

  it('声明 ptc 时把 _meta.toolsMode 合并进 new/resume 并回带能力', async () => {
    mocks.initialize.mockResolvedValue({
      ...initialized,
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { resume: {} },
        _meta: { toolsMode: { values: ['native', 'ptc'] } },
      },
    })
    mocks.restore.mockResolvedValue({ sessionId: 'code-mode', restoreMethod: 'new', sessionRestored: false, restoreAttempts: [], nativeSessionAccepted: true, configOptions: [] })
    const result = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'deepseek', codeMode: true }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect((result.value as { codeModeSupported?: boolean }).codeModeSupported).toBe(true)
    const input = mocks.restore.mock.calls.at(-1)?.[0] as { sessionMeta?: Record<string, unknown> }
    expect(input.sessionMeta).toMatchObject({ toolsMode: 'ptc' })
  })

  it('只声明 native 时不注入 code mode', async () => {
    mocks.initialize.mockResolvedValue({
      ...initialized,
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { resume: {} },
        _meta: { toolsMode: { values: ['native'] } },
      },
    })
    mocks.restore.mockResolvedValue({ sessionId: 'native', restoreMethod: 'new', sessionRestored: false, restoreAttempts: [], configOptions: [] })
    const result = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'deepseek', codeMode: true }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect((result.value as { codeModeSupported?: boolean }).codeModeSupported).toBe(false)
    const input = mocks.restore.mock.calls.at(-1)?.[0] as { sessionMeta?: Record<string, unknown> }
    expect(input.sessionMeta?.toolsMode).toBeUndefined()
  })

  it('不把 code mode 元数据被拒后的 native 回退当成成功', async () => {
    mocks.initialize.mockResolvedValue({
      ...initialized,
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { resume: {} },
        _meta: { toolsMode: { values: ['native', 'ptc'] } },
      },
    })
    mocks.restore.mockResolvedValue({ sessionId: 'downgraded', restoreMethod: 'new', sessionRestored: false, restoreAttempts: [], nativeSessionAccepted: false, configOptions: [] })
    const result = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'deepseek', codeMode: true }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.message).toContain('拒绝了 code mode')
  })

  it('将 mcpCodeMode 同步写入 acpState 并在缺省时重置为 read-only', async () => {
    mocks.initialize.mockResolvedValue({ ...initialized })
    mocks.restore.mockResolvedValue({ sessionId: 'mcp-cm', restoreMethod: 'new', sessionRestored: false, restoreAttempts: [], configOptions: [] })
    const rOff = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'deepseek', mcpCodeMode: 'off' }))
    expect(rOff.ok).toBe(true)
    expect(getAcpState(scope).mcpCodeMode).toBe('off')
    const rFull = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'deepseek', mcpCodeMode: 'full' }))
    expect(rFull.ok).toBe(true)
    expect(getAcpState(scope).mcpCodeMode).toBe('full')
    const rDefault = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'deepseek' }))
    expect(rDefault.ok).toBe(true)
    expect(getAcpState(scope).mcpCodeMode).toBe('read-only')
  })

  it('将 generativeUiEnabled 同步写入 acpState（默认 true）并支持运行时热切换通知', async () => {
    mocks.initialize.mockResolvedValue({ ...initialized })
    mocks.restore.mockResolvedValue({ sessionId: 'genui-s1', restoreMethod: 'new', sessionRestored: false, restoreAttempts: [], configOptions: [] })
    const rDefault = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'deepseek' }))
    expect(rDefault.ok).toBe(true)
    expect(getAcpState(scope).generativeUiEnabled).toBe(true)

    const toggledOff = await runInAcpContext(scope, () => setAcpGenerativeUiEnabled(false))
    expect(toggledOff).toEqual({ notified: 1 })
    expect(getAcpState(scope).generativeUiEnabled).toBe(false)

    const rExplicitOff = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'deepseek', generativeUiEnabled: false }))
    expect(rExplicitOff.ok).toBe(true)
    expect(getAcpState(scope).generativeUiEnabled).toBe(false)

    const toggledOn = await runInAcpContext(scope, () => setAcpGenerativeUiEnabled(true))
    expect(toggledOn).toEqual({ notified: 1 })
    expect(getAcpState(scope).generativeUiEnabled).toBe(true)
  })

  it('auto-approves read-only Montree MCP tools by default on Antigravity and hot-toggles writes without restarting', async () => {
    mocks.initialize.mockResolvedValue(initialized)
    mocks.restore.mockImplementation(restoreSession)
    mocks.sessionRequest.mockResolvedValue({
      sessionId: 'agy-session',
      configOptions: [],
      modes: {
        currentModeId: 'auto',
        availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'auto', name: 'Auto' }],
      },
    })
    const health = new McpConnectionHealth()
    const clientToken = {}
    health.discovered(clientToken)
    health.recordCatalog([
      { name: 'montree_read', readOnly: true },
      { name: 'montree_text_edit', readOnly: false },
    ], 128)
    mocks.mcpHealth = health
    const bridge = vi.fn(async () => ({ outcome: 'selected' as const, optionId: 'deny' }))
    runInAcpContext(scope, () => setAcpPermissionBridge(bridge))

    const connected = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'antigravity-cli', resumeSessionId: 'agy-session' }))
    expect(connected).toMatchObject({
      ok: true,
      value: {
        sessionId: 'agy-session',
        modes: {
          currentModeId: 'auto',
          availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'auto', name: 'Auto' }],
        },
      },
    })
    expect(mocks.spawn).not.toHaveBeenCalled()
    expect(mocks.permissionHandler).not.toBeNull()

    const options = [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }]
    const ask = (toolCall: Record<string, unknown>) =>
      runInAcpContext(scope, () => mocks.permissionHandler!({ sessionId: 'agy-session', params: { toolCall, options } }))

    // 默认：只读工具免确认，写入工具与非 Montree 命令仍弹给用户
    expect(await ask({ name: 'mcp_montree_montree_read' })).toEqual({ outcome: 'selected', optionId: 'allow' })
    expect(bridge).not.toHaveBeenCalled()
    expect(await ask({ name: 'mcp_montree_montree_text_edit' })).toEqual({ outcome: 'selected', optionId: 'deny' })
    expect(await ask({ name: 'run_command', title: 'Run mcp_montree_montree_read' })).toEqual({ outcome: 'selected', optionId: 'deny' })
    expect(bridge).toHaveBeenCalledTimes(2)

    // 热开启写入免确认：不杀进程、不重连，写入工具即时免确认，shell 仍受保护
    runInAcpContext(scope, () => setAntigravityTrustMontreeWrites(true))
    expect(await ask({ name: 'mcp_montree_montree_text_edit' })).toEqual({ outcome: 'selected', optionId: 'allow' })
    expect(bridge).toHaveBeenCalledTimes(2)
    expect(await ask({ name: 'run_command' })).toEqual({ outcome: 'selected', optionId: 'deny' })
    expect(bridge).toHaveBeenCalledTimes(3)

    // 热关闭写入免确认：写入工具立刻恢复弹窗，只读工具仍免确认
    runInAcpContext(scope, () => setAntigravityTrustMontreeWrites(false))
    expect(await ask({ name: 'mcp_montree_montree_text_edit' })).toEqual({ outcome: 'selected', optionId: 'deny' })
    expect(bridge).toHaveBeenCalledTimes(4)
    expect(await ask({ name: 'mcp_montree_montree_read' })).toEqual({ outcome: 'selected', optionId: 'allow' })
    expect(bridge).toHaveBeenCalledTimes(4)

    // MCP 客户端失连（fail-closed）：连只读工具也必须重新走用户审批
    health.closed(clientToken)
    expect(await ask({ name: 'mcp_montree_montree_read' })).toEqual({ outcome: 'selected', optionId: 'deny' })
    expect(bridge).toHaveBeenCalledTimes(5)
  })

  it('handshake 合并 dialect.clientMetadata，Antigravity 不得自动放行 nonAutoApprovable 或带 securityWarning 的请求', async () => {
    mocks.initializeParams = null
    mocks.safeDialect = { clientMetadata: { customHandshakeFlag: true } }
    mocks.initialize.mockResolvedValue({ ...initialized })
    mocks.restore.mockResolvedValue({ sessionId: 'agy-guard', restoreMethod: 'new', sessionRestored: false, restoreAttempts: [], configOptions: [] })
    const health = new McpConnectionHealth()
    const clientToken = {}
    health.discovered(clientToken)
    health.recordCatalog([{ name: 'montree_read', readOnly: true }], 128)
    mocks.mcpHealth = health
    const bridge = vi.fn(async () => ({ outcome: 'cancelled' as const }))
    runInAcpContext(scope, () => setAcpPermissionBridge(bridge))
    try {
      const connected = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'antigravity-cli' }))
      expect(connected.ok).toBe(true)
      const capturedInit = mocks.initializeParams as { clientCapabilities?: { _meta?: unknown } } | null
      expect(capturedInit?.clientCapabilities?._meta).toEqual({
        parameterizedModelPicker: true,
        customHandshakeFlag: true,
      })

      const ask = (
        normalized?: { kind?: string; nonAutoApprovable?: boolean; securityWarning?: { title?: string; message?: string } },
      ) =>
        runInAcpContext(scope, () =>
          mocks.permissionHandler?.({
            sessionId: 'agy-guard',
            params: {
              toolCall: { name: 'mcp_montree_montree_read', title: 'mcp_montree_montree_read' },
              options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
            },
            normalized,
          }),
        )

      // Normal read-only tool still auto-approves
      expect(await ask()).toEqual({ outcome: 'selected', optionId: 'allow' })
      expect(bridge).not.toHaveBeenCalled()

      // Non-auto-approvable question and securityWarning must always reach user bridge
      await ask({ kind: 'question', nonAutoApprovable: true })
      await ask({ kind: 'permission', securityWarning: { title: 'Warning', message: 'Dangerous' } })
      expect(bridge).toHaveBeenCalledTimes(2)
    } finally {
      mocks.safeDialect = null
      runInAcpContext(scope, () => setAcpPermissionBridge(null))
    }
  })

  it('解析 ACP v1 能力并支持 logout、set_mode、session/list 与 session/delete', async () => {
    mocks.initialize.mockResolvedValue({
      ...initialized,
      agentCapabilities: {
        loadSession: true,
        auth: { logout: {} },
        sessionCapabilities: { resume: {}, list: {}, delete: {}, close: {} },
      },
    })
    mocks.restore.mockResolvedValue({ sessionId: 'v1-session', restoreMethod: 'new', sessionRestored: false, restoreAttempts: [], configOptions: [] })
    const connected = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'deepseek' }))
    expect(connected.ok).toBe(true)
    if (!connected.ok) return
    expect(connected.value.logoutSupported).toBe(true)
    expect(connected.value.listSessionsSupported).toBe(true)
    expect(connected.value.deleteSessionSupported).toBe(true)

    mocks.sessionRequest.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === 'session/list') {
        expect(params).toEqual({ cwd: '/home/user/book' })
        return { sessions: [{ sessionId: 'remote-1', cwd: '/home/user/book', title: 'Remote' }], cursor: 'next-1' }
      }
      return {}
    })

    const listed = await runInAcpContext(scope, () => listAcpSessions({ cwd: '\\\\wsl.localhost\\Ubuntu\\home\\user\\book' }))
    expect(listed.ok).toBe(true)
    if (listed.ok) {
      expect(listed.value.sessions[0]?.sessionId).toBe('remote-1')
      expect(listed.value.nextCursor).toBe('next-1')
    }

    const modeRes = await runInAcpContext(scope, () => setAcpSessionMode({ sessionId: 'v1-session', modeId: 'plan' }))
    expect(modeRes.ok).toBe(true)
    expect(mocks.sessionRequest).toHaveBeenCalledWith('session/set_mode', { sessionId: 'v1-session', modeId: 'plan' })

    const releaseSpy = vi.spyOn(getAcpState(scope).terminalManager, 'releaseSession')
    const delRes = await runInAcpContext(scope, () => deleteAcpSession({ sessionId: 'v1-session' }))
    expect(delRes.ok).toBe(true)
    expect(releaseSpy).toHaveBeenCalledWith('v1-session')
    expect(getAcpState(scope).sessionId).toBeNull()

    const proc = getAcpState(scope).processHandle!
    const logoutRes = await runInAcpContext(scope, () => logoutAcp())
    expect(logoutRes.ok).toBe(true)
    expect(mocks.sessionRequest).toHaveBeenCalledWith('logout', {})
    expect(proc.kill).toHaveBeenCalled()
    expect(getAcpState(scope).status).toBe('disconnected')

    // Recreate clean capability check for NOT_SUPPORTED when disconnected/unsupported
    await runInAcpContext(scope, () => disconnectAcp(undefined, { killProcess: true }))
    releaseAcpSession('v1-session')
  })

  it('未声明 logout 或 session/list 能力时直接返回 NOT_SUPPORTED', async () => {
    mocks.initialize.mockResolvedValue({ ...initialized })
    mocks.restore.mockResolvedValue({ sessionId: 'basic-session', restoreMethod: 'new', sessionRestored: false, restoreAttempts: [], configOptions: [] })
    const connected = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'deepseek' }))
    expect(connected.ok).toBe(true)
    const logoutRes = await runInAcpContext(scope, () => logoutAcp())
    expect(!logoutRes.ok && logoutRes.error.code).toBe('NOT_SUPPORTED')
    const listRes = await runInAcpContext(scope, () => listAcpSessions())
    expect(!listRes.ok && listRes.error.code).toBe('NOT_SUPPORTED')
    const delRes = await runInAcpContext(scope, () => deleteAcpSession({ sessionId: 'basic-session' }))
    expect(!delRes.ok && delRes.error.code).toBe('NOT_SUPPORTED')
  })

  it('冷启动 spawn 触发 ENOENT 时不误报连接被取代，直接返回友好 ACP_SPAWN_ERROR', async () => {
    mocks.live = null
    mocks.spawn.mockImplementationOnce((opts: { onExit?: () => void }) => {
      const handle = processHandle('missing')
      handle.spawnError = Object.assign(new Error('spawn opencode.exe ENOENT'), { code: 'ENOENT' })
      handle.spawnErrorCode = 'ACP_SPAWN_ERROR'
      handle.spawnErrorMessage = '未检测到 OpenCode CLI（未找到命令 opencode.exe）。请先安装 OpenCode 并在终端运行 opencode auth login 完成登录，或切换为其他已安装的 Agent。'
      setTimeout(() => opts.onExit?.(), 0)
      return handle
    })
    mocks.initialize.mockImplementationOnce(
      () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('ACP connection closed')), 15)),
    )

    const result = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'opencode' }))
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('ACP_SPAWN_ERROR')
      expect(result.error.message).toContain('未检测到 OpenCode CLI')
      expect(result.error.message).not.toContain('连接已被更新的请求取代')
      expect(result.error.message).not.toContain('ACP connection closed')
    }
  })

  it('握手失败且仅有连接关闭文案时返回友好中文说明而非裸 ACP connection closed', async () => {
    mocks.live = null
    mocks.initialize.mockRejectedValueOnce(new Error('ACP connection closed'))

    const result = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'deepseek' }))
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.message).toContain('无法连接到 DeepSeek')
      expect(result.error.message).not.toBe('ACP connection closed')
    }
  })

  it('标准 ACP v1 服务端声明 sessionCapabilities.fork/compact/rewind 时自动开放能力', async () => {
    mocks.initialize.mockResolvedValue({
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: {
          list: {},
          fork: {},
          compact: { instructions: true },
          rewind: {},
        },
      },
      authMethods: [],
    })
    mocks.restore.mockResolvedValue({
      sessionId: 'v1-ctrl-session',
      restoreMethod: 'new',
      sessionRestored: false,
      restoreAttempts: [],
      configOptions: [],
    })
    const res = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'deepseek' }))
    expect(res.ok).toBe(true)
    if (res.ok && res.value.phase === 'ready') {
      expect(res.value.listSessionsSupported).toBe(true)
      expect(res.value.compactionSupported).toBe(true)
      expect(res.value.compactionInstructionsSupported).toBe(true)
      expect(res.value.forkMode).toBe('checkpoint')
      expect(res.value.rewindSupported).toBe(true)
    }
    await runInAcpContext(scope, () => disconnectAcp(undefined, { killProcess: true }))
    releaseAcpSession('v1-ctrl-session')
  })

  it('AuthMethodTerminal 在 needs_auth 返回实际 runtimeCommand，且完成连接时按 ACP v1 跳过 authenticate RPC', async () => {
    mocks.initialize.mockResolvedValue({
      protocolVersion: 1,
      agentCapabilities: { loadSession: true },
      authMethods: [
        { id: 'cli-login', name: 'CLI 登录', type: 'terminal', args: ['login'] },
      ],
    })
    mocks.restore.mockRejectedValueOnce(new Error('Authentication required'))
    mocks.restore.mockResolvedValueOnce({
      sessionId: 'term-auth-session',
      restoreMethod: 'new',
      sessionRestored: false,
      restoreAttempts: [],
      configOptions: [],
    })

    const conn = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'deepseek' }))
    expect(conn.ok).toBe(true)
    if (!conn.ok) return
    expect(conn.value.phase).toBe('needs_auth')
    expect(conn.value.runtimeCommand).toBeTruthy()

    mocks.sessionRequest.mockClear()
    const authed = await runInAcpContext(scope, () => authenticateAcp({ methodId: 'cli-login' }))
    expect(authed.ok).toBe(true)
    if (authed.ok) {
      expect(authed.value.sessionId).toBe('term-auth-session')
    }
    expect(mocks.sessionRequest).not.toHaveBeenCalledWith('authenticate', expect.anything())
    await runInAcpContext(scope, () => disconnectAcp(undefined, { killProcess: true }))
    releaseAcpSession('term-auth-session')
  })

  it('antigravity-cli 未声明 session/steer 与 session/compact RPC 时：收窄 steeringMode=queue 并经 availableCommands 走 /compact 触发压缩', async () => {
    mocks.initialize.mockResolvedValue({
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { resume: {}, close: {}, load: {}, list: {} },
      },
      authMethods: [],
    })
    mocks.restore.mockResolvedValue({
      sessionId: 'agy-compact-session',
      restoreMethod: 'new',
      sessionRestored: false,
      restoreAttempts: [],
      configOptions: [],
    })
    mocks.sessionRequest.mockImplementation(async (method: string) => {
      if (method === 'session/prompt') {
        return { stopReason: 'end_turn' }
      }
      if (method === 'session/compact') {
        throw Object.assign(new Error('Method not found: session/compact'), { code: -32601 })
      }
      return { sessionId: 'secondary', configOptions: [] }
    })

    const res = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'antigravity-cli' }))
    expect(res.ok).toBe(true)
    if (res.ok && res.value.phase === 'ready') {
      expect(res.value.steeringMode).toBe('queue')
    }

    runInAcpContext(scope, () => {
      emitSessionUpdate({
        sessionId: 'agy-compact-session',
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [{ name: 'compact', description: 'Compact conversation' }],
        },
      })
    })
    mocks.sessionRequest.mockClear()

    const compactRes = await runInAcpContext(scope, () =>
      compactAcpSession({ sessionId: 'agy-compact-session' }),
    )
    expect(compactRes.ok).toBe(true)
    expect(mocks.sessionRequest).not.toHaveBeenCalledWith('session/compact', expect.anything())
    expect(mocks.sessionRequest).toHaveBeenCalledWith(
      'session/prompt',
      expect.objectContaining({
        sessionId: 'agy-compact-session',
        prompt: expect.arrayContaining([expect.objectContaining({ type: 'text', text: '/compact' })]),
      }),
    )

    await runInAcpContext(scope, () => disconnectAcp(undefined, { killProcess: true }))
    releaseAcpSession('agy-compact-session')
  })

  it('声明 sessionCapabilities.title 与 archive 时支持 set_title、archive/unarchive 与按 archived 过滤列会话', async () => {
    mocks.initialize.mockResolvedValue({
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { list: {}, title: {}, archive: {} },
      },
      authMethods: [],
    })
    mocks.restore.mockResolvedValue({
      sessionId: 'cap-title-session',
      restoreMethod: 'new',
      sessionRestored: false,
      restoreAttempts: [],
      configOptions: [],
    })
    mocks.sessionRequest.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === 'session/set_title') return { title: `Norm: ${String(params.title)}` }
      if (method === 'session/archive' || method === 'session/unarchive') return {}
      if (method === 'session/list') {
        return {
          sessions: [{ sessionId: 'cap-title-session', cwd: '/ws', title: 'Norm: 测试', archived: Boolean(params.archived) }],
        }
      }
      return { sessionId: 'secondary', configOptions: [] }
    })

    const res = await runInAcpContext(scope, () => connectAcp({ runtimeId: 'deepseek' }))
    expect(res.ok).toBe(true)
    if (res.ok && res.value.phase === 'ready') {
      expect(res.value.setSessionTitleSupported).toBe(true)
      expect(res.value.archiveSessionSupported).toBe(true)
    }

    const updates: Array<Record<string, unknown>> = []
    const unsub = runInAcpContext(scope, () => onAcpSessionUpdate((ev) => updates.push(ev.update)))
    try {
      const titled = await runInAcpContext(scope, () =>
        setAcpSessionTitle({ sessionId: 'cap-title-session', title: '  测试  ' }),
      )
      expect(titled).toEqual({ ok: true, value: { title: 'Norm: 测试' } })
      expect(updates).toContainEqual({ sessionUpdate: 'session_info_update', title: 'Norm: 测试' })

      const archived = await runInAcpContext(scope, () =>
        archiveAcpSession({ sessionId: 'cap-title-session' }),
      )
      expect(archived.ok).toBe(true)
      expect(mocks.sessionRequest).toHaveBeenCalledWith('session/archive', { sessionId: 'cap-title-session' })

      const listed = await runInAcpContext(scope, () =>
        listAcpSessions({ cwd: '/ws', archived: true }),
      )
      expect(listed.ok).toBe(true)
      if (listed.ok) {
        expect(listed.value.sessions[0]?.archived).toBe(true)
      }

      const unarchived = await runInAcpContext(scope, () =>
        unarchiveAcpSession({ sessionId: 'cap-title-session' }),
      )
      expect(unarchived.ok).toBe(true)
      expect(mocks.sessionRequest).toHaveBeenCalledWith('session/unarchive', { sessionId: 'cap-title-session' })
    } finally {
      unsub()
      await runInAcpContext(scope, () => disconnectAcp(undefined, { killProcess: true }))
      releaseAcpSession('cap-title-session')
    }
  })

  it('按会话同步原生传输层 audioInputFor 能力至 cachedPromptCapabilities', () => {
    const scope = getAcpContext('audio-sync-test')
    try {
      runInAcpContext(scope, () => {
        const state = getAcpState(scope)
        state.cachedPromptCapabilities = { image: true, audio: false }
        let mode: 'supported' | 'unsupported' | 'unknown' | 'transport-unavailable' = 'supported'
        state.transportConn = {
          endpoint: {} as never,
          audioInputFor: () => mode,
          close: () => {},
        }

        syncSessionAudioPromptCapability('sess-audio')
        expect(state.cachedPromptCapabilities.audio).toBe(true)

        mode = 'unsupported'
        syncSessionAudioPromptCapability('sess-audio')
        expect(state.cachedPromptCapabilities.audio).toBe(false)

        mode = 'transport-unavailable'
        syncSessionAudioPromptCapability('sess-audio')
        expect(state.cachedPromptCapabilities.audio).toBe(false)
      })
    } finally {
      forgetAcpContext(scope)
    }
  })

})
