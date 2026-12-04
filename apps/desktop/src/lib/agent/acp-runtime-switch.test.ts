// @vitest-environment happy-dom
/**
 * ACP 运行时切换语义测试（跨 store 集成）。
 *
 * 目标：把「换 Agent（acp runtime）时，Agent 相关状态必须整体联动/隔离」的契约
 * 巩固成测试，防止后续实现回退：
 * 1. 断开/出错 → 瞬态状态清空（configOptions、promptCapabilities、待审批权限、prompting）
 * 2. sessionId 按运行时分桶 → 换 Agent 不串线、旧 Agent 恢复能力不丢
 * 3. 模型偏好按运行时隔离
 * 4. 本地聊天记录（threads/messages）跨运行时保留
 * 5. 旧版持久化（单值 agentSessionId）自动迁移到 codex 桶
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_ACP_RUNTIME_ID,
} from '@yitom/contracts'
import {
  MONTREE_ACP_RUNTIMES as BUILTIN_ACP_RUNTIMES,
  buildMontreeRuntimeCatalog,
  formatAcpAvailabilityBadge,
  formatAcpRuntimeTitle,
  formatAcpSupportTierLabel,
  isCodexRuntimeId,
  mergeAcpRuntimeMetadata,
  normalizeAcpRuntimeId,
} from './acp-runtimes'
import type { AcpRuntimeDiscoverySnapshot } from '../../../contracts/acp'
import {
  selectActiveThreadAgentSessionId,
  selectThreadsForRuntime,
  useAcpUiStore,
  ACP_METADATA_STORAGE_KEY,
} from '@/stores/acp-ui-store'
import { OWNED_CHAT_SESSION_STORAGE_KEY, resetOwnedChatSessionStoreForTests } from './chat-session-owner'
import {
  annotationFileKey,
  annotationOwnsSessionId,
  useAnnotationAgentStore,
} from '@/stores/annotation-agent-store'

const CODEX = DEFAULT_ACP_RUNTIME_ID
// 第二运行时（隔离语义的通用占位；Antigravity 已淘汰，不再引用真实运行时 id）
const ALT = 'alt-acp'

function freshMainThread(): void {
  const threadId = useAcpUiStore.getState().createThread(undefined, CODEX)
  useAcpUiStore.setState({
    prompting: false,
    sessionId: null,
    status: 'disconnected',
    selectedRuntimeId: CODEX,
    pendingMarkProposalSnapshotContents: [],
  })
  const thread = useAcpUiStore.getState().threads.find((t) => t.id === threadId)
  useAcpUiStore.setState({
    threads: thread ? [thread] : useAcpUiStore.getState().threads,
    activeThreadId: threadId,
  })
}

describe('ACP 运行时切换：状态联动语义', () => {
  beforeEach(() => {
    localStorage.clear()
    freshMainThread()
    useAnnotationAgentStore.setState({
      byFileKey: {},
      activeFileKey: null,
      sessionsStale: false,
      capturing: false,
      prompting: false,
    })
  })

  it('断开/出错时瞬态状态全部清空，切运行时后依然干净', () => {
    useAcpUiStore.setState({
      status: 'connected',
      sessionId: 'sess-live',
      configOptions: [
        { configId: 'model', name: '模型', type: 'select', currentValue: 'gpt-5' },
      ],
      promptCapabilities: { image: true },
      prompting: true,
    })
    useAcpUiStore.getState().setPendingPermission({
      requestId: 1,
      summary: 'delete',
      options: [],
    })

    // 断开即清瞬态（真实流程：hook 收到 status 事件后先 setSession(null)）
    useAcpUiStore.getState().setStatus('disconnected')
    useAcpUiStore.getState().setSession(null)
    let state = useAcpUiStore.getState()
    expect(state.configOptions).toEqual([])
    expect(state.promptCapabilities).toEqual({})
    expect(state.pendingPermission).toBeNull()
    expect(state.prompting).toBe(false)
    expect(state.sessionId).toBeNull()

    // 换 Agent 后仍干净（不会被旧 Agent 残留污染）
    useAcpUiStore.getState().setSelectedRuntimeId(ALT)
    state = useAcpUiStore.getState()
    expect(state.configOptions).toEqual([])
    expect(state.promptCapabilities).toEqual({})
    expect(state.pendingPermission).toBeNull()
  })

  it('错误状态同样清空模型列表与权限', () => {
    useAcpUiStore.setState({
      status: 'connected',
      configOptions: [{ configId: 'model', name: '模型', type: 'select' }],
    })
    useAcpUiStore.getState().setStatus('error', 'spawn failed')
    expect(useAcpUiStore.getState().configOptions).toEqual([])
    expect(useAcpUiStore.getState().pendingPermission).toBeNull()
  })

  it('sessionId 按运行时分桶：切 Agent 不串线，旧 Agent 恢复能力不丢', () => {
    // codex 连接 → 记入 codex 桶
    useAcpUiStore.getState().setSession('sess-codex-1', [])
    expect(selectActiveThreadAgentSessionId(useAcpUiStore.getState())).toBe('sess-codex-1')

    // 切到第二运行时：新运行时无旧会话 → resume 取不到 codex 的 id（不跨 Agent 串线）
    useAcpUiStore.getState().setSelectedRuntimeId(ALT)
    useAcpUiStore.getState().setSession(null)
    expect(selectActiveThreadAgentSessionId(useAcpUiStore.getState())).toBeUndefined()

    // 第二运行时连接 → 记入自己的桶（活动线程为其专属线程）
    useAcpUiStore.getState().setSession('sess-alt-1', [])
    const threadId = useAcpUiStore.getState().activeThreadId
    let thread = useAcpUiStore.getState().threads.find((t) => t.id === threadId)
    expect(thread?.agentSessionIds?.[ALT]).toBe('sess-alt-1')

    // codex 桶仍由 codex 专属线程持有，互不覆盖
    const codexThread = useAcpUiStore
      .getState()
      .threads.find((t) => (t.runtimeId || DEFAULT_ACP_RUNTIME_ID) === CODEX)
    expect(codexThread?.agentSessionIds?.[CODEX]).toBe('sess-codex-1')

    // 切回 codex：回到 codex 线程，原会话仍可恢复
    useAcpUiStore.getState().setSelectedRuntimeId(CODEX)
    expect(useAcpUiStore.getState().activeThreadId).toBe(codexThread!.id)
    expect(selectActiveThreadAgentSessionId(useAcpUiStore.getState())).toBe('sess-codex-1')

    // 断开保留两侧恢复能力
    useAcpUiStore.getState().setSession(null)
    thread = useAcpUiStore
      .getState()
      .threads.find((t) => t.id === useAcpUiStore.getState().activeThreadId)
    expect(thread?.agentSessionIds?.[CODEX]).toBe('sess-codex-1')
    const altThread = useAcpUiStore
      .getState()
      .threads.find((t) => (t.runtimeId || DEFAULT_ACP_RUNTIME_ID) === ALT)
    expect(altThread?.agentSessionIds?.[ALT]).toBe('sess-alt-1')
  })

  it('模型偏好按运行时隔离，互不污染', () => {
    useAcpUiStore.getState().rememberConfigPreference(CODEX, 'model', 'gpt-5')
    useAcpUiStore.getState().setSelectedRuntimeId(ALT)
    useAcpUiStore.getState().rememberConfigPreference(ALT, 'model', 'alt-model-x')
    const prefs = useAcpUiStore.getState().preferredConfigByRuntime
    expect(prefs[CODEX]?.model).toBe('gpt-5')
    expect(prefs[ALT]?.model).toBe('alt-model-x')
    expect(prefs[ALT]?.mode).toBeUndefined()
  })

  it('聊天记录按运行时各线程隔离：换 Agent 不清旧历史，新 Agent 从空白开始', () => {
    useAcpUiStore.getState().appendUserMessage('在 codex 下问的问题')
    useAcpUiStore.getState().setSelectedRuntimeId(ALT)
    // 第二运行时使用自己的专属线程，从空白开始
    const altMessages =
      useAcpUiStore
        .getState()
        .threads.find((t) => t.id === useAcpUiStore.getState().activeThreadId)?.messages ??
      []
    expect(altMessages.some((m) => m.role === 'user')).toBe(false)

    // 切回 codex：旧对话记录仍在
    useAcpUiStore.getState().setSelectedRuntimeId(CODEX)
    const codexMessages =
      useAcpUiStore
        .getState()
        .threads.find((t) => t.id === useAcpUiStore.getState().activeThreadId)?.messages ?? []
    expect(codexMessages.some((m) => m.text === '在 codex 下问的问题')).toBe(true)
  })

  it('旧版持久化自动迁移：单值 agentSessionId 归入 codex 桶', async () => {
    // Simulate a pre-migration installation, not a later legacy-key edit after
    // the owned feed has already become authoritative.
    localStorage.removeItem(ACP_METADATA_STORAGE_KEY)
    localStorage.removeItem(OWNED_CHAT_SESSION_STORAGE_KEY)
    localStorage.removeItem(`${OWNED_CHAT_SESSION_STORAGE_KEY}:last-good`)
    resetOwnedChatSessionStoreForTests()
    const threadId = 'thread_legacy'
    localStorage.setItem(
      'montree-acp-ui',
      JSON.stringify({
        state: {
          selectedRuntimeId: CODEX,
          activeThreadId: threadId,
          threads: [
            {
              id: threadId,
              title: '旧会话',
              createdAt: 1,
              updatedAt: 2,
              agentSessionId: 'sess-legacy-codex',
              messages: [
                { id: 'u1', role: 'user', text: '历史消息', createdAt: 3 },
              ],
            },
          ],
        },
        version: 0,
      }),
    )
    await useAcpUiStore.persist.rehydrate()
    const state = useAcpUiStore.getState()
    const thread = state.threads.find((t) => t.id === threadId)
    expect(thread?.agentSessionIds?.[CODEX]).toBe('sess-legacy-codex')
    expect((thread as unknown as Record<string, unknown>)['agentSessionId']).toBeUndefined()
    expect(selectActiveThreadAgentSessionId(state)).toBe('sess-legacy-codex')
  })

  it('批注会话同样按运行时分桶：换 Agent 后旧桶保留、新桶独立', async () => {
    const key = annotationFileKey('fp-switch', '/book.epub')
    useAnnotationAgentStore.getState().ensureFile(key)
    useAnnotationAgentStore.getState().bindSessionId('ann-codex-1', CODEX)
    expect(
      annotationOwnsSessionId(useAnnotationAgentStore.getState(), 'ann-codex-1'),
    ).toBe(true)

    // 换运行时后新建的批注会话记入新桶，旧桶不动
    useAcpUiStore.getState().setSelectedRuntimeId(ALT)
    useAnnotationAgentStore.getState().bindSessionId('ann-alt-1', ALT)
    const thread =
      useAnnotationAgentStore.getState().byFileKey[key]!.threads[0]!
    expect(thread.agentSessionIds?.[CODEX]).toBe('ann-codex-1')
    expect(thread.agentSessionIds?.[ALT]).toBe('ann-alt-1')
  })

  it('多运行时连续切换：A→B→C 各自建专属线程，隔离且回切恢复', () => {
    // 真实模板 id（Claude 收敛为 claude-sdk，兼容旧 id 自动归一化）
    const RUNTIME_B = 'claude-sdk'
    const RUNTIME_C = 'gemini'
    // codex 起点已由 freshMainThread 建好
    const codexThreadId = useAcpUiStore.getState().activeThreadId
    useAcpUiStore.getState().setSession('sess-codex-multi', [])

    // 切 B：无历史则自动建专属空白线程（session-slice.setSelectedRuntimeId 语义）
    useAcpUiStore.getState().setSelectedRuntimeId(RUNTIME_B)
    const bThreadId = useAcpUiStore.getState().activeThreadId
    expect(bThreadId).not.toBe(codexThreadId)
    expect(selectActiveThreadAgentSessionId(useAcpUiStore.getState())).toBeUndefined()
    useAcpUiStore.getState().setSession('sess-b-1', [])
    expect(selectActiveThreadAgentSessionId(useAcpUiStore.getState())).toBe('sess-b-1')

    // 切 C：同样专属线程，与 A/B 均隔离
    useAcpUiStore.getState().setSelectedRuntimeId(RUNTIME_C)
    const cThreadId = useAcpUiStore.getState().activeThreadId
    expect(cThreadId).not.toBe(codexThreadId)
    expect(cThreadId).not.toBe(bThreadId)
    expect(selectActiveThreadAgentSessionId(useAcpUiStore.getState())).toBeUndefined()
    useAcpUiStore.getState().setSession('sess-c-1', [])

    // 回切 B：回到 B 专属线程，原会话可恢复
    useAcpUiStore.getState().setSelectedRuntimeId(RUNTIME_B)
    expect(useAcpUiStore.getState().activeThreadId).toBe(bThreadId)
    expect(selectActiveThreadAgentSessionId(useAcpUiStore.getState())).toBe('sess-b-1')

    // 回切 codex：同样恢复
    useAcpUiStore.getState().setSelectedRuntimeId(CODEX)
    expect(useAcpUiStore.getState().activeThreadId).toBe(codexThreadId)
    expect(selectActiveThreadAgentSessionId(useAcpUiStore.getState())).toBe('sess-codex-multi')

    // 历史菜单过滤：各 runtime 只见自己的线程
    const state = useAcpUiStore.getState()
    expect(selectThreadsForRuntime(state.threads, CODEX).every((t) => (t.runtimeId || CODEX) === CODEX)).toBe(true)
    expect(selectThreadsForRuntime(state.threads, RUNTIME_B).map((t) => t.id)).toContain(bThreadId)
    expect(selectThreadsForRuntime(state.threads, RUNTIME_C).map((t) => t.id)).toContain(cThreadId)
    expect(selectThreadsForRuntime(state.threads, RUNTIME_B).map((t) => t.id)).not.toContain(cThreadId)
  })

  it('切换运行时自动建专属线程：同 runtime 二次切换复用，不重复建', () => {
    const NEXT = 'copilot'
    useAcpUiStore.getState().setSelectedRuntimeId(NEXT)
    const first = useAcpUiStore.getState().activeThreadId
    const countAfterFirst = useAcpUiStore.getState().threads.length
    // 切走再回来：应回到同一专属线程，不新增
    useAcpUiStore.getState().setSelectedRuntimeId(CODEX)
    useAcpUiStore.getState().setSelectedRuntimeId(NEXT)
    expect(useAcpUiStore.getState().activeThreadId).toBe(first)
    expect(useAcpUiStore.getState().threads.length).toBe(countAfterFirst)
  })

  it('BUILTIN 运行时模板契约：9 项策展运行时与 ID 归一化（ChatGPT 原生优先 + Claude 收敛 SDK）', () => {
    expect(BUILTIN_ACP_RUNTIMES.map((rt) => rt.id)).toEqual([
      'codex-native',
      'codex-acp',
      'claude-sdk',
      'gemini',
      'copilot',
      'opencode',
      'cursor-cli',
      'deepseek',
      'antigravity-cli',
    ])
    expect(BUILTIN_ACP_RUNTIMES.find((rt) => rt.id === 'codex-native')?.name).toBe('ChatGPT 原生')
    expect(BUILTIN_ACP_RUNTIMES.find((rt) => rt.id === 'claude-sdk')?.name).toBe('Claude')
    expect(isCodexRuntimeId('codex-acp')).toBe(true)
    expect(isCodexRuntimeId('codex-native')).toBe(true)
    expect(isCodexRuntimeId('claude-sdk')).toBe(false)
    const agy = BUILTIN_ACP_RUNTIMES.find((rt) => rt.id === 'antigravity-cli')
    expect(agy).toMatchObject({ name: 'Antigravity', command: 'agy', args: ['acp'] })
    expect(normalizeAcpRuntimeId('agy')).toBe('antigravity-cli')
    expect(normalizeAcpRuntimeId('claude')).toBe('claude-sdk')
    expect(normalizeAcpRuntimeId('claude-native')).toBe('claude-sdk')
    const codex = BUILTIN_ACP_RUNTIMES.find((rt) => rt.id === DEFAULT_ACP_RUNTIME_ID)
    expect(codex).toBeDefined()
    for (const rt of BUILTIN_ACP_RUNTIMES) {
      expect(rt.id.trim()).not.toBe('')
      expect(rt.command.trim()).not.toBe('')
      expect(Array.isArray(rt.args)).toBe(true)
    }
  })

  it('批注旧版持久化自动迁移：单值 agentSessionId 归入 codex 桶', async () => {
    const key = annotationFileKey('fp-legacy', '/book.epub')
    localStorage.setItem(
      'montree-annotation-agent',
      JSON.stringify({
        state: {
          byFileKey: {
            [key]: {
              activeThreadId: 'ann-thread-legacy',
              threads: [
                {
                  id: 'ann-thread-legacy',
                  title: '批注助手',
                  createdAt: 1,
                  updatedAt: 2,
                  agentSessionId: 'ann-legacy-codex',
                  messages: [],
                },
              ],
            },
          },
        },
        version: 0,
      }),
    )
    await useAnnotationAgentStore.persist.rehydrate()
    const thread =
      useAnnotationAgentStore.getState().byFileKey[key]!.threads[0]!
    expect(thread.agentSessionIds?.[CODEX]).toBe('ann-legacy-codex')
    expect((thread as unknown as Record<string, unknown>)['agentSessionId']).toBeUndefined()
    expect(
      annotationOwnsSessionId(useAnnotationAgentStore.getState(), 'ann-legacy-codex'),
    ).toBe(true)
  })

  it('合入 live SDK 运行时的 supportTier 与 verifiedVersions，同时保持 9 个策展运行时且不注入历史条目', () => {
    const live = [
      { id: 'codex-acp', name: 'ChatGPT', description: 'codex', command: 'bunx', args: [], requiredEnvKeys: [], supportTier: 'tier1-verified', verifiedVersions: ['2.2.2'] },
      { id: 'codex-native', name: 'Codex (Native)', description: 'codex native', command: 'codex', args: ['app-server'], requiredEnvKeys: [], supportTier: 'experimental' },
      { id: 'claude', name: 'Claude', description: 'claude', command: 'bunx', args: [], requiredEnvKeys: [], supportTier: 'tier2-contract', verifiedVersions: ['0.91.0'] },
      { id: 'claude-native', name: 'Claude (Native)', description: 'claude native', command: 'claude', args: [], requiredEnvKeys: [], supportTier: 'experimental' },
      { id: 'gemini', name: 'Gemini', description: 'gemini', command: 'gemini', args: [], requiredEnvKeys: [], supportTier: 'experimental' },
      { id: 'claude-sdk', name: 'Claude SDK', description: 'sdk', command: 'claude', args: [], requiredEnvKeys: [], supportTier: 'tier1-verified', verifiedVersions: ['0.3.336'] },
      { id: 'agy', name: 'Legacy', description: 'legacy', command: 'bunx', args: [], requiredEnvKeys: [], supportTier: 'tier1-verified', verifiedVersions: ['0.1.26'] },
      { id: 'antigravity-cli', name: 'Antigravity', description: 'native', command: 'agy', args: ['acp'], requiredEnvKeys: [], supportTier: 'tier2-contract' },
      { id: 'opencode-v2', name: 'OpenCode v2', description: 'v2', command: 'opencode', args: [], requiredEnvKeys: [], supportTier: 'experimental' },
    ]
    const merged = mergeAcpRuntimeMetadata(BUILTIN_ACP_RUNTIMES, live as never)
    expect(merged).toHaveLength(BUILTIN_ACP_RUNTIMES.length)
    expect(merged.some((r) => r.id === 'opencode-v2' || r.id === 'agy' || r.id === 'claude-native' || r.id === 'claude')).toBe(false)
    const codex = merged.find((r) => r.id === 'codex-acp')!
    expect(codex.supportTier).toBe('tier1-verified')
    expect(codex.verifiedVersions).toEqual(['2.2.2'])
    expect(formatAcpSupportTierLabel(codex.supportTier)).toBe('已验证')
    expect(formatAcpRuntimeTitle(codex)).toContain('2.2.2')
    expect(merged.find((r) => r.id === 'codex-native')?.supportTier).toBe('experimental')
    expect(merged.find((r) => r.id === 'claude-sdk')?.supportTier).toBe('tier1-verified')
    const agy = merged.find((r) => r.id === 'antigravity-cli')!
    expect(agy.supportTier).toBe('tier2-contract')
    expect(formatAcpSupportTierLabel(agy.supportTier)).toBeNull()
    expect(formatAcpSupportTierLabel('experimental')).toBe('实验')
  })

  it('buildMontreeRuntimeCatalog：动态分组本机可用与更多运行时，并在缺失本机 codex 时平滑回退 ChatGPT', () => {
    const makeDiscovery = (codexNativeReady: boolean): AcpRuntimeDiscoverySnapshot => ({
      checkedAt: 1000,
      runtimes: [
        {
          id: 'codex-native',
          name: 'Codex',
          description: 'native',
          launchKind: 'native-cli',
          availability: codexNativeReady ? 'ready' : 'not_installed',
          installed: codexNativeReady,
          ...(codexNativeReady ? { commandPath: '/usr/local/bin/codex' } : {}),
          looksLoggedIn: codexNativeReady,
          hasAuthFile: codexNativeReady,
          hasApiKeyEnv: false,
        },
        {
          id: 'codex-acp',
          name: 'ChatGPT',
          description: 'bridge',
          launchKind: 'bunx-bridge',
          availability: 'bridge_fallback',
          installed: true,
          looksLoggedIn: true,
          hasAuthFile: true,
          hasApiKeyEnv: false,
        },
        {
          id: 'claude-sdk',
          name: 'Claude',
          description: 'sdk',
          launchKind: 'sdk',
          availability: 'needs_auth',
          installed: true,
          sdkInstalled: true,
          commandPath: '/usr/local/bin/claude',
          looksLoggedIn: false,
          hasAuthFile: false,
          hasApiKeyEnv: false,
        },
        {
          id: 'deepseek',
          name: 'DeepSeek',
          description: 'dsh',
          launchKind: 'bunx-bridge',
          availability: 'blocked',
          installed: true,
          looksLoggedIn: false,
          hasAuthFile: false,
          hasApiKeyEnv: false,
          blocker: '未检测到 DEEPSEEK_API_KEY',
        },
        {
          id: 'gemini',
          name: 'Gemini',
          description: 'gemini',
          launchKind: 'acp-cli',
          availability: 'not_installed',
          installed: false,
          looksLoggedIn: false,
          hasAuthFile: false,
          hasApiKeyEnv: false,
        },
      ],
    })

    // 1. 检测到本机 codex：ChatGPT 原生进入「本机可用」，隐藏冗余 codex-acp
    const nativeCatalog = buildMontreeRuntimeCatalog({
      discovery: makeDiscovery(true),
      selectedRuntimeId: 'codex-native',
    })
    expect(nativeCatalog.preferredChatGptRuntimeId).toBe('codex-native')
    expect(nativeCatalog.codexNativeAvailable).toBe(true)
    expect(nativeCatalog.available.map((r) => r.id)).toEqual(['codex-native', 'claude-sdk'])
    expect(nativeCatalog.available[0]?.name).toBe('ChatGPT 原生')
    expect(nativeCatalog.more.some((r) => r.id === 'codex-acp')).toBe(false)
    expect(nativeCatalog.more.map((r) => r.id)).toContain('gemini')
    expect(nativeCatalog.more.map((r) => r.id)).toContain('deepseek')
    expect(formatAcpAvailabilityBadge(nativeCatalog.available[0]!)).toEqual({ label: '就绪', tone: 'ready' })
    expect(formatAcpAvailabilityBadge(nativeCatalog.available[1]!)).toEqual({ label: '需登录', tone: 'warn' })

    // 2. 未检测到本机 codex：回退显示 ChatGPT (codex-acp) 在「更多运行时」
    const fallbackCatalog = buildMontreeRuntimeCatalog({
      discovery: makeDiscovery(false),
      selectedRuntimeId: 'codex-acp',
    })
    expect(fallbackCatalog.preferredChatGptRuntimeId).toBe('codex-acp')
    expect(fallbackCatalog.codexNativeAvailable).toBe(false)
    expect(fallbackCatalog.more[0]?.id).toBe('codex-acp')
    expect(fallbackCatalog.more[0]?.name).toBe('ChatGPT')
    expect(fallbackCatalog.available.map((r) => r.id)).toEqual(['claude-sdk'])

    // 3. 开启兼容模式：即使本机有 codex，仍使用 codex-acp
    const compatCatalog = buildMontreeRuntimeCatalog({
      discovery: makeDiscovery(true),
      selectedRuntimeId: 'codex-acp',
      preferCodexAcpBridge: true,
    })
    expect(compatCatalog.preferredChatGptRuntimeId).toBe('codex-acp')
    expect(compatCatalog.more.some((r) => r.id === 'codex-acp')).toBe(true)
    expect(compatCatalog.all.some((r) => r.id === 'codex-native')).toBe(false)

    // 4. 当前选中 codex-acp 且未开兼容模式：仍保留已选项避免下拉失配
    const keepSelectedCatalog = buildMontreeRuntimeCatalog({
      discovery: makeDiscovery(true),
      selectedRuntimeId: 'codex-acp',
      preferCodexAcpBridge: false,
    })
    expect(keepSelectedCatalog.all.some((r) => r.id === 'codex-native')).toBe(true)
    expect(keepSelectedCatalog.all.some((r) => r.id === 'codex-acp')).toBe(true)
  })

  it('adoptDetectedDefaultRuntime 仅在未显式选定且空会话时静默采用默认运行时', () => {
    // 1. 空白默认线程：允许从 codex-acp 静默切换为 codex-native
    useAcpUiStore.setState({
      runtimeSelectionExplicit: false,
      preferCodexAcpBridge: false,
      selectedRuntimeId: DEFAULT_ACP_RUNTIME_ID,
    })
    const initialCount = useAcpUiStore.getState().threads.length
    useAcpUiStore.getState().adoptDetectedDefaultRuntime('codex-native')
    expect(useAcpUiStore.getState().selectedRuntimeId).toBe('codex-native')
    expect(useAcpUiStore.getState().runtimeSelectionExplicit).toBe(false)
    expect(useAcpUiStore.getState().threads.length).toBe(initialCount)

    // 2. 已有实质消息：不覆盖既有会话归属
    freshMainThread()
    useAcpUiStore.setState({ runtimeSelectionExplicit: false, preferCodexAcpBridge: false })
    useAcpUiStore.getState().appendUserMessage('已有历史消息')
    useAcpUiStore.getState().adoptDetectedDefaultRuntime('codex-native')
    expect(useAcpUiStore.getState().selectedRuntimeId).toBe(DEFAULT_ACP_RUNTIME_ID)

    // 3. 显式选择后：不覆写
    freshMainThread()
    useAcpUiStore.getState().setSelectedRuntimeId('codex-acp')
    expect(useAcpUiStore.getState().runtimeSelectionExplicit).toBe(true)
    useAcpUiStore.getState().adoptDetectedDefaultRuntime('codex-native')
    expect(useAcpUiStore.getState().selectedRuntimeId).toBe('codex-acp')
  })
})

