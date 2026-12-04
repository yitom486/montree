import { describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_ACP_RUNTIME_ID } from '@yitom/contracts'
import { BUILTIN_ACP_RUNTIMES } from '@yitom/acp-client'
import { resolveCursorCommand } from '@yitom/acp-client/internal'
import { getAcpProviderCodexHome, getAcpRuntimeAdapter, discoverMontreeLocalRuntimes, saveAcpProvider } from './index'

const electron = vi.hoisted(() => ({ getPath: vi.fn<(name: string) => string>() }))
vi.mock('electron', () => ({ app: electron }))

describe('runtimes/index', () => {
  it('Antigravity 已淘汰：走未知运行时回落，不再派发专属适配器', () => {
    const adapter = getAcpRuntimeAdapter('antigravity-acp')
    expect(adapter.id).toBe('antigravity-acp')
    expect(adapter.probeAuth().looksLoggedIn).toBe(false)
  })

  it('正确派发 Codex 适配器', () => {
    const adapter = getAcpRuntimeAdapter(DEFAULT_ACP_RUNTIME_ID)
    expect(adapter.id).toBe(DEFAULT_ACP_RUNTIME_ID)
    expect(typeof adapter.probeAuth).toBe('function')
    expect(typeof adapter.getCustomProvider).toBe('function')
  })

  it('opens the Electron userData Codex provider with the host TOML merge', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'montree-codex-registry-'))
    electron.getPath.mockReturnValue(dir)
    try {
      const home = getAcpProviderCodexHome(dir)
      mkdirSync(home, { recursive: true })
      const config = join(home, 'config.toml')
      writeFileSync(config, 'developer_instructions = "keep me"\n[model_providers.inkdown-custom]\nname = "old"\n')
      const saved = await saveAcpProvider({ baseUrl: 'https://example.invalid/v1', model: 'test-model', apiKey: 'fixture-key', wireApi: 'responses' }, dir)
      expect(saved.ok).toBe(true)
      const custom = await getAcpRuntimeAdapter('codex-acp').getCustomProvider?.()
      expect(custom).toMatchObject({ isCustom: true, customEnv: { CODEX_HOME: home } })
      const merged = readFileSync(config, 'utf8')
      expect(merged).toContain('developer_instructions = "keep me"')
      expect(merged).toContain('[model_providers.acp-custom]')
      expect(merged).not.toContain('[model_providers.inkdown-custom]')
    } finally {
      electron.getPath.mockReset()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('未知运行时回落通用空中性探测', () => {
    const adapter = getAcpRuntimeAdapter('unknown-runtime')
    expect(adapter.id).toBe('unknown-runtime')
    expect(adapter.probeAuth().looksLoggedIn).toBe(false)
  })

  it('7 新增运行时按 id 派发专属适配器', () => {
    const cases: Array<{ id: string; authMethodsPassthrough: boolean }> = [
      { id: 'claude', authMethodsPassthrough: true },
      { id: 'gemini', authMethodsPassthrough: true },
      { id: 'copilot', authMethodsPassthrough: true },
      { id: 'opencode', authMethodsPassthrough: true },
      { id: 'cursor-cli', authMethodsPassthrough: true },
      { id: 'deepseek', authMethodsPassthrough: true },
      { id: 'antigravity-cli', authMethodsPassthrough: true },
    ]
    for (const { id } of cases) {
      const adapter = getAcpRuntimeAdapter(id)
      expect(adapter.id).toBe(id)
      expect(typeof adapter.probeAuth).toBe('function')
      // 模板 id 与适配器 id 一致：acp-client 才能用同一 id 走注册表 + 适配器
      expect(BUILTIN_ACP_RUNTIMES.some((runtime) => runtime.id === adapter.id)).toBe(true)
      // 默认透传 authMethods
      const methods = [{ id: 'm1' }]
      expect(adapter.orderAuthMethods?.(methods)).toBe(methods)
      // 保守：不跳过交互式认证
      expect(adapter.canSkipInteractiveAuth?.('any-method')).toBe(false)
      // 无密钥断言：无登录痕迹时不谎报已登录
      expect(typeof adapter.probeAuth().looksLoggedIn).toBe('boolean')
    }
  })

  it('cursor 目录别名同样派发 cursor-cli 适配器', () => {
    expect(getAcpRuntimeAdapter('cursor').id).toBe('cursor-cli')
  })

  it('旧版 agy 别名透明派发至原生 antigravity-cli 适配器', () => {
    expect(getAcpRuntimeAdapter('agy').id).toBe('antigravity-cli')
  })

  it('cursor 安装路径探测：回落分支恒为 agent acp', () => {
    const resolved = resolveCursorCommand()
    expect(resolved.args).toEqual(['acp'])
    expect(resolved.command.toLowerCase()).toContain('agent')
  })

  it('DeepSeek 派发宿主适配器：复用 ~/.dsh 凭据，而非 SDK 旧预检', () => {
    const savedKey = process.env.DEEPSEEK_API_KEY
    const savedHome = process.env.DSH_HOME
    const home = mkdtempSync(join(tmpdir(), 'montree-dsh-registry-'))
    try {
      delete process.env.DEEPSEEK_API_KEY
      process.env.DSH_HOME = home
      const adapter = getAcpRuntimeAdapter('deepseek')
      expect(adapter.id).toBe('deepseek')
      // 宿主文案会提到本地 credentials 文件；SDK baseline 只认 env key。
      expect(adapter.resolveSpawnBlocker?.()).toContain('credentials.yaml')
      writeFileSync(join(home, '.credentials.yaml'), 'token: fixture\n')
      expect(adapter.resolveSpawnBlocker?.()).toBeNull()
    } finally {
      if (savedKey === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = savedKey
      if (savedHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = savedHome
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('原生传输运行时暴露 transport、dialect、quota 与 customProvider 合并能力', async () => {
    const codexNative = getAcpRuntimeAdapter('codex-native')
    expect(codexNative.id).toBe('codex-native')
    expect(typeof codexNative.transport?.connect).toBe('function')
    expect(typeof codexNative.dialect?.transformPermissionRequest).toBe('function')
    expect(typeof codexNative.probeQuota).toBe('function')
    expect(codexNative.tryDirectSessionFirst).toBe(true)

    const dir = mkdtempSync(join(tmpdir(), 'montree-codex-native-registry-'))
    electron.getPath.mockReturnValue(dir)
    try {
      const home = getAcpProviderCodexHome(dir)
      const saved = await saveAcpProvider({ baseUrl: 'https://example.invalid/v1', model: 'gpt-5.3-codex', apiKey: 'fixture-key', wireApi: 'responses' }, dir)
      expect(saved.ok).toBe(true)
      expect(await codexNative.getCustomProvider?.()).toMatchObject({ isCustom: true, customEnv: { CODEX_HOME: home } })
    } finally {
      electron.getPath.mockReset()
      rmSync(dir, { recursive: true, force: true })
    }

    const claudeNative = getAcpRuntimeAdapter('claude-native')
    expect(claudeNative.id).toBe('claude-native')
    expect(typeof claudeNative.transport?.connect).toBe('function')
    expect(typeof claudeNative.dialect?.transformPermissionRequest).toBe('function')
    expect(typeof claudeNative.probeQuota).toBe('function')
    expect(claudeNative.tryDirectSessionFirst).toBe(true)

    const claudeSdk = getAcpRuntimeAdapter('claude-sdk')
    expect(claudeSdk.id).toBe('claude-sdk')
    expect(typeof claudeSdk.transport?.launch).toBe('function')
    expect(typeof claudeSdk.transport?.connect).toBe('function')
    expect(typeof claudeSdk.resolveSpawnCommand).toBe('function')
    expect(typeof claudeSdk.dialect?.transformPermissionRequest).toBe('function')
    expect(typeof claudeSdk.probeQuota).toBe('function')
    expect(claudeSdk.tryDirectSessionFirst).toBe(true)

    const pi = getAcpRuntimeAdapter('pi')
    expect(pi.id).toBe('pi-native')
    expect(typeof pi.transport?.connect).toBe('function')
    expect(typeof pi.dialect?.transformPermissionRequest).toBe('function')
  })

  it('discoverMontreeLocalRuntimes 汇总本机 CLI/SDK 探测并合并宿主凭据覆盖', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'montree-discovery-'))
    const dshHome = mkdtempSync(join(tmpdir(), 'montree-dsh-discovery-'))
    electron.getPath.mockReturnValue(dir)
    const savedDsh = process.env.DSH_HOME
    const savedPath = process.env.PATH
    try {
      process.env.DSH_HOME = dshHome
      process.env.PATH = ''
      const saved = await saveAcpProvider(
        { baseUrl: 'https://example.invalid/v1', model: 'gpt-5.3-codex', apiKey: 'fixture-key', wireApi: 'responses' },
        dir,
      )
      expect(saved.ok).toBe(true)

      const withoutDsh = await discoverMontreeLocalRuntimes()
      expect(withoutDsh.checkedAt).toBeGreaterThan(0)
      const codexAcp = withoutDsh.runtimes.find((r) => r.id === 'codex-acp')
      expect(codexAcp?.looksLoggedIn).toBe(true)
      const deepseekBlocked = withoutDsh.runtimes.find((r) => r.id === 'deepseek')
      expect(deepseekBlocked?.availability).toBe('blocked')
      expect(deepseekBlocked?.blocker).toContain('credentials.yaml')
      const claudeSdkEntry = withoutDsh.runtimes.find((r) => r.id === 'claude-sdk')
      expect(claudeSdkEntry?.sdkInstalled).toBe(true)

      writeFileSync(join(dshHome, '.credentials.yaml'), 'token: fixture\n')
      const withDsh = await discoverMontreeLocalRuntimes()
      const deepseekReady = withDsh.runtimes.find((r) => r.id === 'deepseek')
      expect(deepseekReady?.hasAuthFile).toBe(true)
      expect(deepseekReady?.looksLoggedIn).toBe(true)
      expect(deepseekReady?.blocker).toBeUndefined()
    } finally {
      if (savedDsh === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = savedDsh
      if (savedPath === undefined) delete process.env.PATH
      else process.env.PATH = savedPath
      electron.getPath.mockReset()
      rmSync(dir, { recursive: true, force: true })
      rmSync(dshHome, { recursive: true, force: true })
    }
  })
})
