import type { StateCreator } from 'zustand'
import { normalizeAcpRuntimeId } from '@/lib/agent/acp-runtimes'
import { isSameWorkspace } from '@montree/contracts'
import { DEFAULT_ACP_RUNTIME_ID } from '@yitom/contracts'
import {
  DEFAULT_MONTREE_GENERATIVE_UI_ENABLED,
  DEFAULT_MONTREE_MCP_CODE_MODE,
  normalizeMontreeGenerativeUiEnabled,
  normalizeMontreeMcpCodeMode,
  type AcpAvailableCommandItem,
  type AcpForkMode,
  type AcpSessionModesState,
  type AcpSteeringMode,
  type MontreeMcpCodeMode,
} from '../../../contracts/acp'
import type { AppErrorCode } from '@montree/contracts'
import type { AcpConfigOption, AcpConnectionStatus, AcpPromptCapabilities, AcpPromptMode } from '@yitom/contracts'
import {
  rememberPreferredConfig,
  type AcpPreferredConfigMap,
} from '@/lib/agent/acp-config-preferences'
import type { AcpProviderNoticeState, AcpSubagentState, AcpUiStore } from './acp-types'
import { createEmptyThread, patchActiveThread } from './chat-helpers'
import { getOwnedChatSessionStore } from '@/lib/agent/chat-session-owner'
import { reconcileOwnedChatThreadMetadata } from '@/lib/agent/chat-session-authority'

export interface SessionSlice {
  selectedRuntimeId: string
  status: AcpConnectionStatus
  sessionId: string | null
  statusError?: string
  statusErrorCode?: AppErrorCode
  configOptions: AcpConfigOption[]
  sessionModes: AcpSessionModesState | null
  availableCommands: AcpAvailableCommandItem[]
  prompting: boolean
  promptCapabilities: AcpPromptCapabilities
  /** 当前连接 Agent 是否声明会话级 code mode（PTC）；disconnect/切换清空。 */
  codeModeSupported: boolean
  logoutSupported: boolean
  listSessionsSupported: boolean
  deleteSessionSupported: boolean
  steeringMode: AcpSteeringMode
  compactionSupported: boolean
  compactionInstructionsSupported: boolean
  forkMode: AcpForkMode
  rewindSupported: boolean
  quotaSupported: boolean
  providerNotice: AcpProviderNoticeState | null
  activeSubagents: AcpSubagentState[]
  threadGoal: string | null
  /** Montree MCP 工具编排模式（持久化；下次连接/重连生效）。 */
  mcpCodeMode: MontreeMcpCodeMode
  /** 是否开启通用生成式 UI（持久化，默认关闭）。 */
  generativeUiEnabled: boolean
  antigravityTrustMontreeMcp: boolean
  preferCodexAcpBridge: boolean
  runtimeSelectionExplicit: boolean
  preferredConfigByRuntime: AcpPreferredConfigMap
  /**
   * 当前连接确认的 prompt 模式（内存态，不持久化）：
   * native = 静态规则已由原生 developer_instructions 下发，本轮只发动态上下文；
   * compatibility = 默认值，未确认前一律按原有每轮静态前缀发送。
   * connect 成功由 finalizeConnected 写入，disconnect/切换运行时清空。
   */
  sessionPromptMode: AcpPromptMode
  sessionPromptModeReason?: string
  /**
   * Cursor 横杠 canonical 模型目录（内存态，不持久化）：
   * connect 成功由渲染端写入，disconnect/切换清空。无目录=现状行为一字不改，
   * dash 受控尝试仅在有目录时作为 listed 门槛后的最后候补。
   */
  modelCatalogByRuntime: Record<string, string[]>

  setSelectedRuntimeId: (id: string) => void
  setPreferCodexAcpBridge: (enabled: boolean) => void
  adoptDetectedDefaultRuntime: (id: string) => void
  setStatus: (status: AcpConnectionStatus, errorMessage?: string, errorCode?: AppErrorCode) => void
  setSession: (sessionId: string | null, configOptions?: AcpConfigOption[]) => void
  setPromptMode: (mode: AcpPromptMode, reason?: string) => void
  setConfigOptions: (options: AcpConfigOption[]) => void
  setSessionModes: (modes: AcpSessionModesState | null) => void
  updateCurrentModeId: (modeId: string) => void
  setAvailableCommands: (commands: AcpAvailableCommandItem[]) => void
  setPromptCapabilities: (caps: AcpPromptCapabilities) => void
  setCodeModeSupported: (supported: boolean) => void
  setV1Capabilities: (caps: {
    logout?: boolean
    listSessions?: boolean
    deleteSession?: boolean
    steering?: AcpSteeringMode
    compaction?: boolean
    compactionInstructions?: boolean
    fork?: AcpForkMode
    rewind?: boolean
    quota?: boolean
  }) => void
  setProviderNotice: (notice: AcpProviderNoticeState | null) => void
  dismissProviderNotice: () => void
  upsertSubagent: (entry: AcpSubagentState) => void
  clearCompletedSubagents: () => void
  setThreadGoal: (goal: string | null) => void
  setMcpCodeMode: (mode: MontreeMcpCodeMode) => void
  setGenerativeUiEnabled: (enabled: boolean) => void
  setAntigravityTrustMontreeMcp: (enabled: boolean) => void
  setPrompting: (prompting: boolean) => void
  setModelCatalog: (runtimeId: string, catalog: string[] | null) => void
  rememberConfigPreference: (
    runtimeId: string,
    configId: string,
    value: string | boolean,
  ) => void
  /**
   * 子会话（制卡/测验）的连接请求信令：nonce，0=无请求。
   * 故意不进 persist（重启不自连）；`useAcpSession` 监听并驱动完整 connect
   *（含认证弹窗），子会话只管发信号、不碰 auth 状态机。
   */
  connectRequestedAt: number
  requestConnect: () => void
  runtimeSwitchRequestedAt: number
  requestedRuntimeId: string | null
  requestSwitchRuntime: (runtimeId: string) => void
}

export const createSessionSlice: StateCreator<
  AcpUiStore,
  [],
  [],
  SessionSlice
> = (set, get) => ({
  selectedRuntimeId: DEFAULT_ACP_RUNTIME_ID,
  status: 'disconnected',
  sessionId: null,
  statusError: undefined,
  configOptions: [],
  sessionModes: null,
  availableCommands: [],
  prompting: false,
  promptCapabilities: {},
  codeModeSupported: false,
  logoutSupported: false,
  listSessionsSupported: false,
  deleteSessionSupported: false,
  steeringMode: 'queue',
  compactionSupported: false,
  compactionInstructionsSupported: false,
  forkMode: false,
  rewindSupported: false,
  quotaSupported: false,
  providerNotice: null,
  activeSubagents: [],
  threadGoal: null,
  mcpCodeMode: DEFAULT_MONTREE_MCP_CODE_MODE,
  generativeUiEnabled: DEFAULT_MONTREE_GENERATIVE_UI_ENABLED,
  antigravityTrustMontreeMcp: false,
  preferCodexAcpBridge: false,
  runtimeSelectionExplicit: false,
  preferredConfigByRuntime: {},
  modelCatalogByRuntime: {},
  sessionPromptMode: 'compatibility',
  sessionPromptModeReason: undefined,
  connectRequestedAt: 0,
  runtimeSwitchRequestedAt: 0,
  requestedRuntimeId: null,

  setSelectedRuntimeId: (rawId) => {
    const id = normalizeAcpRuntimeId(rawId) || DEFAULT_ACP_RUNTIME_ID
    if (get().selectedRuntimeId === id) {
      if (!get().runtimeSelectionExplicit) {
        set({ runtimeSelectionExplicit: true })
      }
      return
    }
    const pkg = getOwnedChatSessionStore()
    set((s) => {
      if (s.selectedRuntimeId === id) return { runtimeSelectionExplicit: true }

      // 寻找目标 Agent 下的已有线程列表，同时保证工作区亲和性（优先匹配当前工作区）
      const wsMatching = s.threads.filter(
        (t) =>
          (normalizeAcpRuntimeId(t.runtimeId) || DEFAULT_ACP_RUNTIME_ID) === id &&
          isSameWorkspace(t.workspaceRoot, s.currentWorkspaceRoot),
      )
      let threads = s.threads
      let activeThreadId = s.activeThreadId

      if (wsMatching.length > 0) {
        const sorted = [...wsMatching].sort((a, b) => b.updatedAt - a.updatedAt)
        activeThreadId = sorted[0]!.id
      } else {
        // 该 Agent 在当前工作区下尚无历史线程，自动为其创建专属空白线程
        const fresh = createEmptyThread(s.currentWorkspaceRoot, id)
        threads = [fresh, ...threads]
        activeThreadId = fresh.id
      }

      return {
        selectedRuntimeId: id,
        runtimeSelectionExplicit: true,
        threads,
        activeThreadId,
        prompting: false,
        pendingPermission: null,
        // 切换 Agent 后立即清空旧 Agent 遗留的模型选项与能力缓存（含横杠目录）
        configOptions: [],
        sessionModes: null,
        availableCommands: [],
        promptCapabilities: {},
        codeModeSupported: false,
        logoutSupported: false,
        listSessionsSupported: false,
        deleteSessionSupported: false,
        steeringMode: 'queue',
        compactionSupported: false,
        compactionInstructionsSupported: false,
        forkMode: false,
        rewindSupported: false,
        quotaSupported: false,
        providerNotice: null,
        activeSubagents: [],
        threadGoal: null,
        modelCatalogByRuntime: {},
        // 连接模式随新连接重裁，未确认前回落兼容（防旧 native 标记串到新会话）
        sessionPromptMode: 'compatibility',
        sessionPromptModeReason: undefined,
      }
    })
    reconcileOwnedChatThreadMetadata(pkg, get())
  },

  setPreferCodexAcpBridge: (enabled) => set({ preferCodexAcpBridge: enabled === true }),

  adoptDetectedDefaultRuntime: (rawId) => {
    const id = normalizeAcpRuntimeId(rawId) || DEFAULT_ACP_RUNTIME_ID
    const current = get()
    if (current.runtimeSelectionExplicit || current.preferCodexAcpBridge) return
    if (current.selectedRuntimeId === id) return
    const activeThread = current.threads.find((t) => t.id === current.activeThreadId)
    if (activeThread) {
      const hasMessages = activeThread.messages.some((m) => m.role !== 'system')
      const hasBoundSession = Boolean(activeThread.agentSessionIds?.[DEFAULT_ACP_RUNTIME_ID]?.trim())
      if (hasMessages || hasBoundSession) return
    }
    const pkg = getOwnedChatSessionStore()
    set((s) => {
      if (s.runtimeSelectionExplicit || s.preferCodexAcpBridge || s.selectedRuntimeId === id) return s
      return {
        selectedRuntimeId: id,
        threads: s.threads.map((t) =>
          t.id === s.activeThreadId &&
          (normalizeAcpRuntimeId(t.runtimeId) || DEFAULT_ACP_RUNTIME_ID) === DEFAULT_ACP_RUNTIME_ID
            ? { ...t, runtimeId: id }
            : t,
        ),
      }
    })
    reconcileOwnedChatThreadMetadata(pkg, get())
  },

  setStatus: (status, errorMessage, errorCode) =>
    set({
      status,
      statusError: errorMessage,
      statusErrorCode: errorCode,
      ...(status === 'connected'
        ? { statusError: undefined, statusErrorCode: undefined }
        : {}),
      ...(status === 'disconnected' || status === 'error'
        ? {
            prompting: false,
            pendingPermission: null,
            promptCapabilities: {},
            codeModeSupported: false,
            logoutSupported: false,
            listSessionsSupported: false,
            deleteSessionSupported: false,
            steeringMode: 'queue' as AcpSteeringMode,
            compactionSupported: false,
            compactionInstructionsSupported: false,
            forkMode: false as AcpForkMode,
            rewindSupported: false,
            quotaSupported: false,
            providerNotice: null,
            activeSubagents: [],
            threadGoal: null,
            configOptions: [],
            sessionModes: null,
            availableCommands: [],
            modelCatalogByRuntime: {},
            sessionPromptMode: 'compatibility' as AcpPromptMode,
            sessionPromptModeReason: undefined,
          }
        : {}),
    }),

  setSession: (sessionId, configOptions) =>
    set((s) => ({
      sessionId,
      ...(configOptions ? { configOptions } : {}),
      // 仅在拿到有效 session 时写入 thread；断开时按运行时保留以便恢复
      ...(sessionId
        ? patchActiveThread(s, (t) => ({
            ...t,
            agentSessionIds: {
              ...(t.agentSessionIds ?? {}),
              [s.selectedRuntimeId]: sessionId,
            },
            updatedAt: Date.now(),
          }))
        : {}),
    })),

  setConfigOptions: (options) => set({ configOptions: options }),
  setSessionModes: (modes) => set({ sessionModes: modes }),
  updateCurrentModeId: (modeId) =>
    set((s) => {
      if (!s.sessionModes) return s
      if (s.sessionModes.currentModeId === modeId) return s
      return { sessionModes: { ...s.sessionModes, currentModeId: modeId } }
    }),
  setAvailableCommands: (commands) => set({ availableCommands: commands }),
  setPromptMode: (mode, reason) =>
    set((s) => {
      if (s.sessionPromptMode === mode && s.sessionPromptModeReason === reason) return s
      return { sessionPromptMode: mode, sessionPromptModeReason: reason }
    }),
  setPromptCapabilities: (caps) => set({ promptCapabilities: caps }),
  setCodeModeSupported: (supported) => set({ codeModeSupported: supported === true }),
  setV1Capabilities: (caps) =>
    set({
      logoutSupported: caps.logout === true,
      listSessionsSupported: caps.listSessions === true,
      deleteSessionSupported: caps.deleteSession === true,
      steeringMode: caps.steering === 'inject' ? 'inject' : 'queue',
      compactionSupported: caps.compaction === true,
      compactionInstructionsSupported: caps.compactionInstructions === true,
      forkMode: caps.fork === 'checkpoint' || caps.fork === 'tip' ? caps.fork : false,
      rewindSupported: caps.rewind === true,
      quotaSupported: caps.quota === true,
    }),
  setProviderNotice: (notice) => set({ providerNotice: notice }),
  dismissProviderNotice: () => set({ providerNotice: null }),
  upsertSubagent: (entry) =>
    set((s) => {
      const idx = s.activeSubagents.findIndex((item) => item.agentId === entry.agentId)
      const next = [...s.activeSubagents]
      if (idx >= 0) {
        const prev = next[idx]!
        next[idx] = {
          ...prev,
          ...entry,
          label: entry.label ?? prev.label,
        }
      } else {
        next.push(entry)
      }
      return {
        activeSubagents: next
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, 8),
      }
    }),
  clearCompletedSubagents: () =>
    set((s) => ({
      activeSubagents: s.activeSubagents.filter((item) => item.state === 'running'),
    })),
  setThreadGoal: (goal) => set({ threadGoal: goal }),
  setMcpCodeMode: (mode) => set({ mcpCodeMode: normalizeMontreeMcpCodeMode(mode) }),
  setGenerativeUiEnabled: (enabled) => set({ generativeUiEnabled: normalizeMontreeGenerativeUiEnabled(enabled) }),
  setAntigravityTrustMontreeMcp: (enabled) => set({ antigravityTrustMontreeMcp: enabled }),
  setPrompting: (prompting) => set({ prompting }),
  setModelCatalog: (runtimeId, catalog) =>
    set((s) => {
      const rid = runtimeId.trim()
      if (!rid) return s
      if (!catalog || catalog.length === 0) {
        if (!(rid in s.modelCatalogByRuntime)) return s
        const next = { ...s.modelCatalogByRuntime }
        delete next[rid]
        return { modelCatalogByRuntime: next }
      }
      return { modelCatalogByRuntime: { ...s.modelCatalogByRuntime, [rid]: [...catalog] } }
    }),
  rememberConfigPreference: (runtimeId, configId, value) =>
    set((s) => ({
      preferredConfigByRuntime: rememberPreferredConfig(
        s.preferredConfigByRuntime,
        runtimeId,
        configId,
        value,
      ),
    })),
  requestConnect: () => set({ connectRequestedAt: Date.now() }),
  requestSwitchRuntime: (id: string) =>
    set({ requestedRuntimeId: id, runtimeSwitchRequestedAt: Date.now() }),
})
