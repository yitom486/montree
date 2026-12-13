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
  type AcpLiveRuntimeSnapshot,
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
import { parsePermissionOptions, toolCallIdFromPermission } from '@/lib/agent/acp-permission'
import {
  canonicalRuntimeKey,
  createEmptyRuntimeSessionView,
  findThreadForSession,
  getRuntimeSessionView,
  projectRuntimeView,
  sessionSeqKey,
  type AcpCompactionState,
  type AcpPendingPermission,
  type AcpProviderNoticeState,
  type AcpQueuedPrompt,
  type AcpRuntimeSessionView,
  type AcpSubagentState,
  type AcpUiStore,
} from './acp-types'
import { buildPermissionProjections } from './permission-slice'
import {
  collectRunningThreadIds,
  createEmptyThread,
  patchActiveThread,
  patchThreadById,
  resolvePendingPermissionForView,
} from './chat-helpers'
import { getOwnedChatSessionStore } from '@/lib/agent/chat-session-owner'
import { findOwnedChatThread, reconcileOwnedChatThreadMetadata } from '@/lib/agent/chat-session-authority'
import { appApi } from '@/api/app-api'
import { readPersistedSessionSeqMap, writePersistedSessionSeqMap } from './window-storage'

function updateRuntimeSlice(
  s: AcpUiStore,
  runtimeId: string | undefined,
  updater: (prev: AcpRuntimeSessionView) => AcpRuntimeSessionView,
): Partial<AcpUiStore> | AcpUiStore {
  const rid = canonicalRuntimeKey(runtimeId ?? s.selectedRuntimeId)
  const selectedRid = canonicalRuntimeKey(s.selectedRuntimeId)
  const prev = getRuntimeSessionView(s, rid)
  const next = updater(prev)
  if (next === prev) return s
  const runtimeStates = { ...s.runtimeStates, [rid]: next }
  if (rid === selectedRid) {
    return {
      runtimeStates,
      ...projectRuntimeView(next),
    }
  }
  return { runtimeStates }
}

export interface SessionSlice {
  selectedRuntimeId: string
  runtimeStates: Record<string, AcpRuntimeSessionView>
  promptingByThread: Record<string, boolean>
  queuedPromptsByThread: Record<string, AcpQueuedPrompt[]>
  lastSeenSeqBySession: Record<string, number>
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
  setSessionTitleSupported: boolean
  archiveSessionSupported: boolean
  steeringMode: AcpSteeringMode
  compactionSupported: boolean
  compactionInstructionsSupported: boolean
  forkMode: AcpForkMode
  rewindSupported: boolean
  quotaSupported: boolean
  providerNotice: AcpProviderNoticeState | null
  compactionState: AcpCompactionState | null
  activeSubagents: AcpSubagentState[]
  threadGoal: string | null
  /** Montree MCP 工具编排模式（持久化；下次连接/重连生效）。 */
  mcpCodeMode: MontreeMcpCodeMode
  /** 是否开启通用生成式 UI（持久化，默认开启）。 */
  generativeUiEnabled: boolean
  antigravityTrustMontreeMcp: boolean
  autoApproveAllTools: boolean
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
  setStatus: (
    status: AcpConnectionStatus,
    errorMessage?: string,
    errorCode?: AppErrorCode,
    runtimeId?: string,
  ) => void
  setSession: (
    sessionId: string | null,
    configOptions?: AcpConfigOption[],
    runtimeId?: string,
    threadId?: string,
  ) => void
  setPromptMode: (mode: AcpPromptMode, reason?: string, runtimeId?: string) => void
  setConfigOptions: (options: AcpConfigOption[], runtimeId?: string) => void
  setSessionModes: (modes: AcpSessionModesState | null, runtimeId?: string) => void
  updateCurrentModeId: (modeId: string, runtimeId?: string) => void
  setAvailableCommands: (commands: AcpAvailableCommandItem[], runtimeId?: string) => void
  setPromptCapabilities: (caps: AcpPromptCapabilities, runtimeId?: string) => void
  setCodeModeSupported: (supported: boolean, runtimeId?: string) => void
  setV1Capabilities: (
    caps: {
      logout?: boolean
      listSessions?: boolean
      deleteSession?: boolean
      setSessionTitle?: boolean
      archiveSession?: boolean
      steering?: AcpSteeringMode
      compaction?: boolean
      compactionInstructions?: boolean
      fork?: AcpForkMode
      rewind?: boolean
      quota?: boolean
    },
    runtimeId?: string,
  ) => void
  setProviderNotice: (notice: AcpProviderNoticeState | null, runtimeId?: string) => void
  dismissProviderNotice: (runtimeId?: string) => void
  setCompactionState: (compaction: AcpCompactionState | null, runtimeId?: string) => void
  appendCompactionSummaryChunk: (text: string, compactionId?: string, runtimeId?: string) => void
  upsertSubagent: (entry: AcpSubagentState, runtimeId?: string) => void
  clearCompletedSubagents: (runtimeId?: string) => void
  setThreadGoal: (goal: string | null, runtimeId?: string) => void
  hydrateLiveRuntimes: (snapshots: AcpLiveRuntimeSnapshot[]) => void
  recordSessionSeq: (
    runtimeId: string,
    sessionId: string,
    seq: number,
    opts?: { persist?: boolean },
  ) => boolean
  commitSessionSeq: (runtimeId: string, sessionId: string, seq: number) => void
  setMcpCodeMode: (mode: MontreeMcpCodeMode) => void
  setGenerativeUiEnabled: (enabled: boolean) => void
  setAntigravityTrustMontreeMcp: (enabled: boolean) => void
  setAutoApproveAllTools: (enabled: boolean) => void
  setPrompting: (prompting: boolean, threadId?: string) => void
  enqueuePrompt: (
    item: Omit<AcpQueuedPrompt, 'id' | 'queuedAt'>,
    threadId?: string,
  ) => AcpQueuedPrompt
  prependQueuedPrompt: (item: AcpQueuedPrompt, threadId?: string) => void
  removeQueuedPrompt: (id: string, threadId?: string) => AcpQueuedPrompt | null
  shiftQueuedPrompt: (threadId?: string) => AcpQueuedPrompt | null
  clearQueuedPrompts: (threadId?: string) => void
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
  runtimeStates: {},
  promptingByThread: {},
  queuedPromptsByThread: {},
  lastSeenSeqBySession: readPersistedSessionSeqMap(appApi.getWindowScopeId()),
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
  setSessionTitleSupported: false,
  archiveSessionSupported: false,
  steeringMode: 'queue',
  compactionSupported: false,
  compactionInstructionsSupported: false,
  forkMode: false,
  rewindSupported: false,
  quotaSupported: false,
  providerNotice: null,
  compactionState: null,
  activeSubagents: [],
  threadGoal: null,
  mcpCodeMode: DEFAULT_MONTREE_MCP_CODE_MODE,
  generativeUiEnabled: DEFAULT_MONTREE_GENERATIVE_UI_ENABLED,
  antigravityTrustMontreeMcp: false,
  autoApproveAllTools: false,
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

      // 快照离开中的运行时状态，确保后台保活运行时信息完整保留不丢失
      const prevRid = canonicalRuntimeKey(s.selectedRuntimeId)
      const prevView = getRuntimeSessionView(s, prevRid)
      const runtimeStates: Record<string, AcpRuntimeSessionView> = {
        ...s.runtimeStates,
        [prevRid]: prevView,
      }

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

      const nextView = runtimeStates[id] ?? createEmptyRuntimeSessionView(id)
      const nextTurnSettled = findOwnedChatThread(pkg, activeThreadId)?.feed.turnSettled ?? false

      return {
        selectedRuntimeId: id,
        runtimeSelectionExplicit: true,
        runtimeStates,
        threads,
        activeThreadId,
        turnSettled: nextTurnSettled,
        prompting: Boolean(s.promptingByThread[activeThreadId]),
        pendingPermission: resolvePendingPermissionForView(
          s.pendingPermissionsByThread,
          threads,
          activeThreadId,
          id,
          nextView.sessionId,
        ),
        ...projectRuntimeView(nextView),
      }
    })
    reconcileOwnedChatThreadMetadata(pkg, get(), {
      skipFreezeThreadIds: collectRunningThreadIds(get()),
    })
  },

  setPreferCodexAcpBridge: (enabled) => set({ preferCodexAcpBridge: enabled === true }),

  adoptDetectedDefaultRuntime: (rawId) => {
    const id = normalizeAcpRuntimeId(rawId) || DEFAULT_ACP_RUNTIME_ID
    const current = get()
    if (current.runtimeSelectionExplicit || current.preferCodexAcpBridge) return
    const prevSelectedRid = canonicalRuntimeKey(current.selectedRuntimeId)
    if (prevSelectedRid === canonicalRuntimeKey(id)) return
    const selectedView = getRuntimeSessionView(current, prevSelectedRid)
    if (selectedView.status !== 'disconnected' || selectedView.sessionId) return
    const activeThread = current.threads.find((t) => t.id === current.activeThreadId)
    if (activeThread) {
      const hasMessages = activeThread.messages.some((m) => m.role !== 'system')
      const hasBoundSession = Object.values(activeThread.agentSessionIds ?? {}).some((sid) =>
        Boolean(sid?.trim()),
      )
      if (hasMessages || hasBoundSession) return
    }
    const pkg = getOwnedChatSessionStore()
    set((s) => {
      const curSelectedRid = canonicalRuntimeKey(s.selectedRuntimeId)
      const curView = getRuntimeSessionView(s, curSelectedRid)
      if (
        s.runtimeSelectionExplicit ||
        s.preferCodexAcpBridge ||
        curSelectedRid === canonicalRuntimeKey(id) ||
        curView.status !== 'disconnected' ||
        curView.sessionId
      ) {
        return s
      }
      return {
        selectedRuntimeId: id,
        threads: s.threads.map((t) =>
          t.id === s.activeThreadId &&
          canonicalRuntimeKey(t.runtimeId) === curSelectedRid
            ? { ...t, runtimeId: id }
            : t,
        ),
      }
    })
    reconcileOwnedChatThreadMetadata(pkg, get(), {
      skipFreezeThreadIds: collectRunningThreadIds(get()),
    })
  },

  setStatus: (status, errorMessage, errorCode, runtimeId) =>
    set((s) => {
      const explicitRuntime = runtimeId !== undefined && runtimeId.trim().length > 0
      const rid = canonicalRuntimeKey(runtimeId ?? s.selectedRuntimeId)
      const selectedRid = canonicalRuntimeKey(s.selectedRuntimeId)
      const prev = getRuntimeSessionView(s, rid)

      const isTerminal = status === 'disconnected' || status === 'error'
      const nextView: AcpRuntimeSessionView = isTerminal
        ? {
            ...createEmptyRuntimeSessionView(rid),
            status,
            statusError: errorMessage,
            statusErrorCode: errorCode,
          }
        : {
            ...prev,
            status,
            statusError: status === 'connected' ? undefined : errorMessage,
            statusErrorCode: status === 'connected' ? undefined : errorCode,
          }

      const runtimeStates = { ...s.runtimeStates, [rid]: nextView }

      if (!isTerminal) {
        return rid === selectedRid
          ? { runtimeStates, ...projectRuntimeView(nextView) }
          : { runtimeStates }
      }

      // 仅清理归属该运行时的运行态与待审批，绝不误伤后台其他运行时
      const threadRuntimeById = new Map(
        s.threads.map((t) => [t.id, canonicalRuntimeKey(t.runtimeId)]),
      )
      const nextPromptingByThread: Record<string, boolean> = {}
      for (const [tid, running] of Object.entries(s.promptingByThread)) {
        if (!running) continue
        const tRid = threadRuntimeById.get(tid)
        if (tRid === rid || (!explicitRuntime && tid === s.activeThreadId)) continue
        nextPromptingByThread[tid] = true
      }

      const nextQueues: Record<string, AcpPendingPermission[]> = {}
      for (const [tid, list] of Object.entries(s.pendingPermissionQueuesByThread ?? {})) {
        const remaining = list.filter((perm) => {
          const permRid = perm.runtimeId
            ? canonicalRuntimeKey(perm.runtimeId)
            : threadRuntimeById.get(tid)
          return !(permRid === rid || (!explicitRuntime && (!perm.runtimeId || tid === s.activeThreadId)))
        })
        if (remaining.length > 0) nextQueues[tid] = remaining
      }
      for (const [tid, perm] of Object.entries(s.pendingPermissionsByThread)) {
        const permRid = perm.runtimeId
          ? canonicalRuntimeKey(perm.runtimeId)
          : threadRuntimeById.get(tid)
        if (permRid === rid || (!explicitRuntime && (!perm.runtimeId || tid === s.activeThreadId))) {
          continue
        }
        if (!nextQueues[tid]?.some((item) => item.requestId === perm.requestId)) {
          nextQueues[tid] = [...(nextQueues[tid] ?? []), perm]
        }
      }

      let nextModelCatalog = s.modelCatalogByRuntime
      if (!explicitRuntime) {
        nextModelCatalog = {}
      } else if (rid in s.modelCatalogByRuntime) {
        const copy = { ...s.modelCatalogByRuntime }
        delete copy[rid]
        nextModelCatalog = copy
      }

      const activeView = rid === selectedRid ? nextView : getRuntimeSessionView(s, selectedRid)
      return {
        runtimeStates,
        promptingByThread: nextPromptingByThread,
        modelCatalogByRuntime: nextModelCatalog,
        prompting: Boolean(nextPromptingByThread[s.activeThreadId]),
        ...buildPermissionProjections(
          nextQueues,
          s.activePermissionIndexByThread,
          s.threads,
          s.activeThreadId,
          selectedRid,
          activeView.sessionId,
        ),
        ...(rid === selectedRid ? projectRuntimeView(nextView) : {}),
      }
    }),

  setSession: (sessionId, configOptions, runtimeId, threadId) =>
    set((s) => {
      const rid = canonicalRuntimeKey(runtimeId ?? s.selectedRuntimeId)
      const selectedRid = canonicalRuntimeKey(s.selectedRuntimeId)
      const prev = getRuntimeSessionView(s, rid)
      const nextView: AcpRuntimeSessionView = {
        ...prev,
        sessionId,
        ...(sessionId ? { workspaceRoot: s.currentWorkspaceRoot ?? null } : {}),
        ...(configOptions ? { configOptions } : {}),
      }
      const runtimeStates = { ...s.runtimeStates, [rid]: nextView }

      let threadPatch: { threads: AcpUiStore['threads']; activeThreadId?: string } = {
        threads: s.threads,
      }
      if (sessionId) {
        if (threadId) {
          threadPatch = patchThreadById(s, threadId, (t) => ({
            ...t,
            agentSessionIds: {
              ...(t.agentSessionIds ?? {}),
              [rid]: sessionId,
            },
            updatedAt: Date.now(),
          }))
        } else if (rid === selectedRid) {
          threadPatch = patchActiveThread(s, (t) => ({
            ...t,
            agentSessionIds: {
              ...(t.agentSessionIds ?? {}),
              [rid]: sessionId,
            },
            updatedAt: Date.now(),
          }))
        } else {
          // 后台运行时拿到 sessionId：只更新该运行时最新线程，不切 activeThreadId
          const targetThread = [...s.threads]
            .filter((t) => canonicalRuntimeKey(t.runtimeId) === rid)
            .sort((a, b) => b.updatedAt - a.updatedAt)[0]
          if (targetThread) {
            threadPatch = patchThreadById(s, targetThread.id, (t) => ({
              ...t,
              agentSessionIds: {
                ...(t.agentSessionIds ?? {}),
                [rid]: sessionId,
              },
              updatedAt: Date.now(),
            }))
          }
        }
      }

      return {
        runtimeStates,
        ...(rid === selectedRid ? projectRuntimeView(nextView) : {}),
        ...(sessionId ? threadPatch : {}),
      }
    }),

  setConfigOptions: (options, runtimeId) =>
    set((s) => updateRuntimeSlice(s, runtimeId, (prev) => ({ ...prev, configOptions: options }))),
  setSessionModes: (modes, runtimeId) =>
    set((s) => updateRuntimeSlice(s, runtimeId, (prev) => ({ ...prev, sessionModes: modes }))),
  updateCurrentModeId: (modeId, runtimeId) =>
    set((s) =>
      updateRuntimeSlice(s, runtimeId, (prev) => {
        if (!prev.sessionModes) return prev
        if (prev.sessionModes.currentModeId === modeId) return prev
        return { ...prev, sessionModes: { ...prev.sessionModes, currentModeId: modeId } }
      }),
    ),
  setAvailableCommands: (commands, runtimeId) =>
    set((s) =>
      updateRuntimeSlice(s, runtimeId, (prev) => ({ ...prev, availableCommands: commands })),
    ),
  setPromptMode: (mode, reason, runtimeId) =>
    set((s) =>
      updateRuntimeSlice(s, runtimeId, (prev) => {
        if (prev.sessionPromptMode === mode && prev.sessionPromptModeReason === reason) return prev
        return { ...prev, sessionPromptMode: mode, sessionPromptModeReason: reason }
      }),
    ),
  setPromptCapabilities: (caps, runtimeId) =>
    set((s) =>
      updateRuntimeSlice(s, runtimeId, (prev) => ({ ...prev, promptCapabilities: caps })),
    ),
  setCodeModeSupported: (supported, runtimeId) =>
    set((s) =>
      updateRuntimeSlice(s, runtimeId, (prev) => ({
        ...prev,
        codeModeSupported: supported === true,
      })),
    ),
  setV1Capabilities: (caps, runtimeId) =>
    set((s) =>
      updateRuntimeSlice(s, runtimeId, (prev) => ({
        ...prev,
        logoutSupported: caps.logout === true,
        listSessionsSupported: caps.listSessions === true,
        deleteSessionSupported: caps.deleteSession === true,
        setSessionTitleSupported: caps.setSessionTitle === true,
        archiveSessionSupported: caps.archiveSession === true,
        steeringMode: caps.steering === 'inject' ? 'inject' : 'queue',
        compactionSupported: caps.compaction === true,
        compactionInstructionsSupported: caps.compactionInstructions === true,
        forkMode: caps.fork === 'checkpoint' || caps.fork === 'tip' ? caps.fork : false,
        rewindSupported: caps.rewind === true,
        quotaSupported: caps.quota === true,
      })),
    ),
  setProviderNotice: (notice, runtimeId) =>
    set((s) => updateRuntimeSlice(s, runtimeId, (prev) => ({ ...prev, providerNotice: notice }))),
  dismissProviderNotice: (runtimeId) =>
    set((s) => updateRuntimeSlice(s, runtimeId, (prev) => ({ ...prev, providerNotice: null }))),
  setCompactionState: (compaction, runtimeId) =>
    set((s) =>
      updateRuntimeSlice(s, runtimeId, (prev) => {
        if (!compaction) return { ...prev, compactionState: null }
        const cur = prev.compactionState
        const sameId =
          !compaction.compactionId ||
          !cur?.compactionId ||
          cur.compactionId === compaction.compactionId
        const summaryText =
          compaction.summaryText !== undefined
            ? compaction.summaryText
            : sameId
              ? cur?.summaryText
              : undefined
        return {
          ...prev,
          compactionState: {
            ...compaction,
            ...(summaryText !== undefined ? { summaryText } : {}),
          },
        }
      }),
    ),
  appendCompactionSummaryChunk: (text, compactionId, runtimeId) =>
    set((s) =>
      updateRuntimeSlice(s, runtimeId, (prev) => {
        const cur = prev.compactionState
        const sameId = !compactionId || !cur?.compactionId || cur.compactionId === compactionId
        const nextText = (sameId ? (cur?.summaryText ?? '') : '') + text
        return {
          ...prev,
          compactionState: {
            compactionId: compactionId ?? cur?.compactionId,
            status: cur?.status ?? 'in_progress',
            summaryText: nextText.slice(-4000),
            updatedAt: Date.now(),
          },
        }
      }),
    ),
  upsertSubagent: (entry, runtimeId) =>
    set((s) =>
      updateRuntimeSlice(s, runtimeId, (prev) => {
        const idx = prev.activeSubagents.findIndex((item) => item.agentId === entry.agentId)
        const next = [...prev.activeSubagents]
        if (idx >= 0) {
          const existing = next[idx]!
          next[idx] = {
            ...existing,
            ...entry,
            label: entry.label ?? existing.label,
            sessionId: entry.sessionId ?? existing.sessionId,
          }
        } else {
          next.push(entry)
        }
        return {
          ...prev,
          activeSubagents: next.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8),
        }
      }),
    ),
  clearCompletedSubagents: (runtimeId) =>
    set((s) =>
      updateRuntimeSlice(s, runtimeId, (prev) => ({
        ...prev,
        activeSubagents: prev.activeSubagents.filter(
          (item) => item.state === 'running' || item.state === 'requires_action',
        ),
      })),
    ),
  setThreadGoal: (goal, runtimeId) =>
    set((s) => updateRuntimeSlice(s, runtimeId, (prev) => ({ ...prev, threadGoal: goal }))),

  hydrateLiveRuntimes: (snapshots) =>
    set((s) => {
      const nextRuntimeStates: Record<string, AcpRuntimeSessionView> = { ...s.runtimeStates }
      const nextModelCatalog: Record<string, string[]> = { ...s.modelCatalogByRuntime }
      const nextPromptingByThread: Record<string, boolean> = { ...s.promptingByThread }
      const nextPermissionQueues: Record<string, AcpPendingPermission[]> = {}
      for (const [tid, list] of Object.entries(s.pendingPermissionQueuesByThread ?? {})) {
        if (list.length > 0) nextPermissionQueues[tid] = [...list]
      }
      for (const [tid, perm] of Object.entries(s.pendingPermissionsByThread)) {
        if (!nextPermissionQueues[tid]?.some((item) => item.requestId === perm.requestId)) {
          nextPermissionQueues[tid] = [...(nextPermissionQueues[tid] ?? []), perm]
        }
      }
      const selectedRid = canonicalRuntimeKey(s.selectedRuntimeId)

      for (const snap of snapshots) {
        const rid = canonicalRuntimeKey(snap.runtimeId)
        const base = nextRuntimeStates[rid] ?? createEmptyRuntimeSessionView(rid)
        // 本地挂载后若已发起连接或认证，陈旧的 disconnected 快照不得把状态回退覆盖。
        if (
          snap.status === 'disconnected' &&
          (base.status === 'connecting' || base.status === 'awaiting_auth' || base.status === 'connected')
        ) {
          continue
        }
        const caps = snap.v1Capabilities
        const view: AcpRuntimeSessionView = {
          ...base,
          runtimeId: rid,
          workspaceRoot: snap.workspaceRoot,
          status: snap.status,
          sessionId: snap.sessionId,
          statusError: snap.errorMessage,
          statusErrorCode: undefined,
          configOptions: snap.configOptions ?? [],
          sessionModes: snap.sessionModes ?? null,
          availableCommands: snap.availableCommands ?? [],
          promptCapabilities: snap.promptCapabilities ?? {},
          codeModeSupported: snap.codeModeSupported === true,
          logoutSupported: caps?.logout === true,
          listSessionsSupported: caps?.listSessions === true,
          deleteSessionSupported: caps?.deleteSession === true,
          setSessionTitleSupported: caps?.setSessionTitle === true,
          archiveSessionSupported: caps?.archiveSession === true,
          steeringMode: caps?.steering === 'inject' ? 'inject' : 'queue',
          compactionSupported: caps?.compaction === true,
          compactionInstructionsSupported: caps?.compactionInstructions === true,
          forkMode: caps?.fork === 'checkpoint' || caps?.fork === 'tip' ? caps.fork : false,
          rewindSupported: caps?.rewind === true,
          quotaSupported: caps?.quota === true,
          sessionPromptMode: snap.promptMode ?? 'compatibility',
          sessionPromptModeReason: snap.promptModeReason,
        }
        nextRuntimeStates[rid] = view

        if (snap.modelCatalog && snap.modelCatalog.length > 0) {
          nextModelCatalog[rid] = [...snap.modelCatalog]
        }

        // 合并主进程仍在运行的会话：仅做增量标记，绝不清掉挂载后本地刚发起的新回合 prompting 态，
        // 避免陈旧快照（activePromptSessionIds=[]）把进行中的本地回合误置回 false。
        const runtimeThreads = s.threads.filter((t) => canonicalRuntimeKey(t.runtimeId) === rid)
        for (const activeSid of snap.activePromptSessionIds ?? []) {
          const found = findThreadForSession(s.threads, activeSid, rid, s.activeThreadId)
          if (found) {
            nextPromptingByThread[found.thread.id] = true
          } else if (rid === selectedRid) {
            nextPromptingByThread[s.activeThreadId] = true
          }
        }

        // 恢复主进程仍挂起的工具审批（按队列保留，同线程多条互不覆盖）
        for (const perm of snap.pendingPermissions ?? []) {
          const found = perm.sessionId
            ? findThreadForSession(s.threads, perm.sessionId, rid, s.activeThreadId)
            : null
          const tid =
            found?.thread.id ??
            (rid === selectedRid ? s.activeThreadId : runtimeThreads[0]?.id)
          if (!tid) continue
          const hydrated: AcpPendingPermission = {
            requestId: perm.requestId,
            runtimeId: rid,
            sessionId: perm.sessionId,
            toolCallId: toolCallIdFromPermission(perm.toolCall),
            summary: perm.summary,
            options: parsePermissionOptions(perm.options),
            toolCall: perm.toolCall,
          }
          const existing = nextPermissionQueues[tid] ?? []
          const idx = existing.findIndex((item) => item.requestId === hydrated.requestId)
          nextPermissionQueues[tid] =
            idx >= 0
              ? existing.map((item, i) => (i === idx ? hydrated : item))
              : [...existing, hydrated]
        }
      }

      const activeView = nextRuntimeStates[selectedRid] ?? getRuntimeSessionView(s, selectedRid)
      return {
        runtimeStates: nextRuntimeStates,
        modelCatalogByRuntime: nextModelCatalog,
        promptingByThread: nextPromptingByThread,
        prompting: Boolean(nextPromptingByThread[s.activeThreadId]),
        ...buildPermissionProjections(
          nextPermissionQueues,
          s.activePermissionIndexByThread,
          s.threads,
          s.activeThreadId,
          selectedRid,
          activeView.sessionId,
        ),
        ...projectRuntimeView(activeView),
      }
    }),

  recordSessionSeq: (runtimeId, sessionId, seq, opts) => {
    if (!sessionId || !Number.isFinite(seq) || seq <= 0) return true
    const key = sessionSeqKey(runtimeId, sessionId)
    const prev = get().lastSeenSeqBySession[key] ?? 0
    if (seq <= prev) return false
    set((s) => ({
      lastSeenSeqBySession: { ...s.lastSeenSeqBySession, [key]: seq },
    }))
    if (opts?.persist !== false) {
      get().commitSessionSeq(runtimeId, sessionId, seq)
    }
    return true
  },

  commitSessionSeq: (runtimeId, sessionId, seq) => {
    if (!sessionId || !Number.isFinite(seq) || seq <= 0) return
    const key = sessionSeqKey(runtimeId, sessionId)
    const scope = appApi.getWindowScopeId()
    const current = readPersistedSessionSeqMap(scope)
    if (seq <= (current[key] ?? 0)) return
    writePersistedSessionSeqMap(scope, { ...current, [key]: seq })
  },

  setMcpCodeMode: (mode) => set({ mcpCodeMode: normalizeMontreeMcpCodeMode(mode) }),
  setGenerativeUiEnabled: (enabled) => set({ generativeUiEnabled: normalizeMontreeGenerativeUiEnabled(enabled) }),
  setAntigravityTrustMontreeMcp: (enabled) => set({ antigravityTrustMontreeMcp: enabled }),
  setAutoApproveAllTools: (enabled) => set({ autoApproveAllTools: enabled }),
  setPrompting: (prompting, threadId) =>
    set((s) => {
      const tid = threadId ?? s.activeThreadId
      const nextMap = { ...s.promptingByThread }
      if (prompting) {
        nextMap[tid] = true
      } else {
        delete nextMap[tid]
      }
      return {
        promptingByThread: nextMap,
        ...(tid === s.activeThreadId ? { prompting } : {}),
      }
    }),
  enqueuePrompt: (item, threadId) => {
    const tid = threadId ?? get().activeThreadId
    const entry: AcpQueuedPrompt = {
      ...item,
      id: `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      queuedAt: Date.now(),
    }
    set((s) => ({
      queuedPromptsByThread: {
        ...s.queuedPromptsByThread,
        [tid]: [...(s.queuedPromptsByThread[tid] ?? []), entry],
      },
    }))
    return entry
  },
  prependQueuedPrompt: (item, threadId) =>
    set((s) => {
      const tid = threadId ?? s.activeThreadId
      const existing = s.queuedPromptsByThread[tid] ?? []
      if (existing.some((q) => q.id === item.id)) return s
      return {
        queuedPromptsByThread: {
          ...s.queuedPromptsByThread,
          [tid]: [item, ...existing],
        },
      }
    }),
  removeQueuedPrompt: (id, threadId) => {
    const tid = threadId ?? get().activeThreadId
    const current = get().queuedPromptsByThread[tid] ?? []
    const found = current.find((q) => q.id === id) ?? null
    if (!found) return null
    set((s) => {
      const nextList = (s.queuedPromptsByThread[tid] ?? []).filter((q) => q.id !== id)
      const nextMap = { ...s.queuedPromptsByThread }
      if (nextList.length > 0) nextMap[tid] = nextList
      else delete nextMap[tid]
      return { queuedPromptsByThread: nextMap }
    })
    return found
  },
  shiftQueuedPrompt: (threadId) => {
    const tid = threadId ?? get().activeThreadId
    const current = get().queuedPromptsByThread[tid] ?? []
    if (current.length === 0) return null
    const [head, ...rest] = current
    set((s) => {
      const nextMap = { ...s.queuedPromptsByThread }
      if (rest.length > 0) nextMap[tid] = rest
      else delete nextMap[tid]
      return { queuedPromptsByThread: nextMap }
    })
    return head ?? null
  },
  clearQueuedPrompts: (threadId) =>
    set((s) => {
      const tid = threadId ?? s.activeThreadId
      if (!(tid in s.queuedPromptsByThread)) return s
      const nextMap = { ...s.queuedPromptsByThread }
      delete nextMap[tid]
      return { queuedPromptsByThread: nextMap }
    }),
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
