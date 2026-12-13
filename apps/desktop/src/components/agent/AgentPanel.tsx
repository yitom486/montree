import { useRenderProbe } from '@/lib/perf/render-probe'
import { subscribeAgentPrompts } from '@/lib/agent/agent-prompt-bus'
import {
  ChevronDown,
  Globe,
  Loader2,
  RefreshCw,
  Settings2,
  Unplug,
  Wifi,
  X,
  Zap,
} from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AgentComposer } from '@/components/agent/AgentComposer'
import { AgentMark } from '@/components/agent/AgentMark'
import { AgentAuthDialog } from '@/components/agent/AgentAuthDialog'
import { AgentProviderDialog } from '@/components/agent/AgentProviderDialog'
import { AgentBunInstallBanner } from '@/components/agent/AgentBunInstallBanner'
import { AgentAgyInstallBanner } from '@/components/agent/AgentAgyInstallBanner'
import { AgentHistoryMenu } from '@/components/agent/AgentHistoryMenu'
import { AgentHeaderOverflowMenu } from '@/components/agent/AgentHeaderOverflowMenu'
import { AgentResourcesDialog } from '@/components/agent/AgentResourcesDialog'
import {
  AgentRuntimeMenuGroups,
  type RuntimeLiveIndicator,
} from '@/components/agent/AgentRuntimeMenuGroups'
import { AgentQuotaBadge } from '@/components/agent/AgentQuotaBadge'
import {
  collectQuotaWindows,
  formatQuotaResetText,
  formatQuotaShortGroupPrefix,
  formatQuotaWindowTitle,
} from '@/lib/agent/agent-quota-format'
import { AgentRuntimeStatusBar } from '@/components/agent/AgentRuntimeStatusBar'
import { CompactConfigMenu } from '@/components/agent/CompactConfigMenu'
import { AgentMessageList } from '@/components/agent/chat/AgentMessageList'
import type { ChapterMarkPlanSelectPayload } from '@/components/agent/propose/ChapterMarkPlanCard'
import type { ChatPlanStepAction, GenerativeSubmitPayload } from '@yitom/chat-ui'
import { isStaleGenerativeSubmit, type AcpPlanEntry } from '@yitom/chat-core'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { appendSelectionChatMarker } from '@/lib/agent/context/selection-chat-marker'
import { splitConfigOptions, rankPrimary } from '@/lib/agent/acp-config-menu'
import {
  ACP_FALLBACK_MODE_CONFIG_ID,
  mergeFallbackSessionMode,
} from '@/lib/agent/acp-session-mode-fallback'
import {
  findListedVariantId,
  listedModelOptionValues,
  pickDashCounterpart,
  selectModelThinkingControl,
  selectReadonlyModelThinking,
  selectSuffixFastState,
} from '@/lib/agent/acp-model-thinking'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useAcpRuntimeDiscovery } from '@/hooks/agent/useAcpRuntimeDiscovery'
import { useAcpSession } from '@/hooks/agent/useAcpSession'
import { useHighlightTheme } from '@/hooks/preview/useHighlightTheme'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import { canonicalRuntimeKey, useAcpChatShell, useAcpUiStore, type AcpChatMessage, type AcpQueuedPrompt } from '@/stores/acp-ui-store'

const EMPTY_QUEUED_PROMPTS: readonly AcpQueuedPrompt[] = []
import { useElicitationStore } from '@/stores/acp/elicitation-store'
import { useReaderHudUiStore } from '@/stores/acp/reader-hud-store'
import { useEditorUiStore } from '@/stores/editor-ui-store'
import { acpApi } from '@/api/acp-api'
import { respondPermissionRequest } from '@/lib/agent/permission-respond'
import { pickDefaultAllowOption } from '@/lib/agent/acp-permission'
import { queryKeys } from '@/api/query-keys'
import { isOk } from '@montree/contracts'
import type { AcpConfigOption, AcpProviderStatus, AcpProxySettings } from '@yitom/contracts'
import {
  ANTIGRAVITY_RUNTIME_ID,
  CLAUDE_SDK_RUNTIME_ID,
  findMontreeAcpRuntime as findBuiltinAcpRuntime,
  isCodexRuntimeId,
} from '@/lib/agent/acp-runtimes'

interface AgentPanelProps {
  workspaceRoot?: string
  /** 工作区共享辅助区提供边框、页签与关闭入口。 */
  embedded?: boolean
  floating?: boolean
  onToggleFloating?: () => void
  onMinimizeToCapsule?: () => void
  /** 嵌入阅读器内框行时限定宽度（如 w-[340px] shrink-0），默认占满父容器 */
  className?: string

}

/**
 * docked 侧栏可见性单一真相源：面板开 + 侧栏态 + 非禅模式。
 * 工作区共享辅助区使用此状态；阅读器不再单独挂载聊天面板。
 */
export function useIsDockedAgentVisible(): boolean {
  const panelOpen = useAcpUiStore((s) => s.panelOpen)
  const hudDisplayMode = useAcpUiStore((s) => s.hudDisplayMode)
  const zenMode = useReaderHudUiStore((s) => s.zenMode)
  return panelOpen && hudDisplayMode === 'docked' && !zenMode
}

export const AgentPanel = memo(function AgentPanel({
  workspaceRoot,
  embedded = false,
  floating = false,
  onToggleFloating,
  onMinimizeToCapsule,
  className,
}: AgentPanelProps) {
  useRenderProbe(floating ? 'agent-panel-floating' : 'agent-panel')
  const view = useAcpChatShell()
  const inspectionThreadId = useAcpUiStore((s) => s.activeThreadId)
  const inspectionSessionId = useAcpUiStore((s) => s.sessionId)
  const setSelectedRuntimeId = useAcpUiStore((s) => s.setSelectedRuntimeId)
  const setPanelOpen = useAcpUiStore((s) => s.setPanelOpen)
  const setHudDisplayMode = useAcpUiStore((s) => s.setHudDisplayMode)
  const createThread = useAcpUiStore((s) => s.createThread)
  const logoutSupported = useAcpUiStore((s) => s.logoutSupported)
  const steeringMode = useAcpUiStore((s) => s.steeringMode)
  const compactionSupported = useAcpUiStore((s) => s.compactionSupported)
  const compactionInstructionsSupported = useAcpUiStore((s) => s.compactionInstructionsSupported)
  const forkMode = useAcpUiStore((s) => s.forkMode)
  const rewindSupported = useAcpUiStore((s) => s.rewindSupported)
  const quotaSupported = useAcpUiStore((s) => s.quotaSupported)
  const threadUsage = useAcpUiStore((s) => s.threads.find((t) => t.id === s.activeThreadId)?.usage)
  const queuedPrompts = useAcpUiStore(
    (s) => s.queuedPromptsByThread[s.activeThreadId] ?? EMPTY_QUEUED_PROMPTS,
  )
  const pendingElicitations = useElicitationStore((s) => s.pending)
  const mcpCodeMode = useAcpUiStore((s) => s.mcpCodeMode)
  const setMcpCodeMode = useAcpUiStore((s) => s.setMcpCodeMode)
  const generativeUiEnabled = useAcpUiStore((s) => s.generativeUiEnabled)
  const setGenerativeUiEnabled = useAcpUiStore((s) => s.setGenerativeUiEnabled)
  const antigravityTrustMontreeMcp = useAcpUiStore((s) => s.antigravityTrustMontreeMcp)
  const setAntigravityTrustMontreeMcp = useAcpUiStore((s) => s.setAntigravityTrustMontreeMcp)
  const autoApproveAllTools = useAcpUiStore((s) => s.autoApproveAllTools)
  const setAutoApproveAllTools = useAcpUiStore((s) => s.setAutoApproveAllTools)
  const {
    connect,
    disconnect,
    disconnectAll,
    logout,
    switchRuntime,
    syncAgentSessionToActiveThread,
    sendPrompt,
    steerPrompt,
    queuePrompt,
    promoteQueuedPrompt,
    compactSession,
    forkSession,
    rewindSession,
    openSubagentSession,
    cancel,
    setModel,
    setSessionMode,
    clearMessages,
    authOpen,
    authMethods,
    authRuntimeCommand,
    authBusy,
    authError,
    completeAuth,
    cancelAuth,
  } = useAcpSession(workspaceRoot)
  const [draft, setDraft] = useState('')
  const [resourceKind, setResourceKind] = useState<'mcp' | 'skills' | null>(null)
  const [compactDialogOpen, setCompactDialogOpen] = useState(false)
  const [compactInstructions, setCompactInstructions] = useState('')
  const [runtimeMenuOpen, setRuntimeMenuOpen] = useState(false)
  const [quotaRefreshing, setQuotaRefreshing] = useState(false)
  const queryClient = useQueryClient()
  const [authHint, setAuthHint] = useState<string | null>(null)
  const composerInsertNonce = useAcpUiStore((s) => s.composerInsertNonce)
  const composerDraftNonce = useAcpUiStore((s) => s.composerDraftNonce)
  const bottomRef = useRef<HTMLDivElement>(null)
  const messagesRef = useRef<HTMLDivElement>(null)
  const theme = useEditorUiStore((s) => s.theme)

  useHighlightTheme(theme)

  const selectChapterMarkPlan = useAcpUiStore((s) => s.selectChapterMarkPlan)

  // 编辑器选区操作（润色/改写…）经提示总线回到当前会话
  useEffect(() => subscribeAgentPrompts((request) => {
    void sendPrompt({ text: request.displayText, prompt: [{ type: 'text', text: request.promptText }] })
  }), [sendPrompt])

  const handleChapterPlanSelect = useCallback(
    (payload: ChapterMarkPlanSelectPayload) => {
      selectChapterMarkPlan(payload.entry.id)
      void sendPrompt({
        text: payload.displayText,
        prompt: [{ type: 'text', text: payload.promptText }],
      })
    },
    [selectChapterMarkPlan, sendPrompt],
  )

  /**
   * 生成式 UI 提交（G3）：选择态经宿主回调沿原 sendPrompt 回到同一会话。
   * 归属校验：提交时活动线程须与界面所属线程一致，否则拒绝（防切线程串线）；
   * busy/会话有效性由 sendPrompt 统一处理（prompting 时 toast，不另起历史/执行器）。
   */
  const [pendingQuickAction, setPendingQuickAction] = useState<string | null>(null)
  const generativeSubmitInFlight = useRef(false)
  const handleGenerativeSubmit = useCallback(
    async (payload: GenerativeSubmitPayload) => {
      const currentThreadId = useAcpUiStore.getState().activeThreadId
      if (isStaleGenerativeSubmit(payload.threadId, currentThreadId)) {
        toast.message('该界面属于历史对话，已切换线程；请在当前对话重新生成后再提交')
        return
      }
      if (generativeSubmitInFlight.current || useAcpUiStore.getState().prompting) return
      generativeSubmitInFlight.current = true
      try { await sendPrompt({
        text: payload.displayText,
        prompt: [{ type: 'text', text: payload.promptText }],
      }) } finally { generativeSubmitInFlight.current = false }
    },
    [sendPrompt],
  )

  useEffect(() => {
    if (composerInsertNonce === 0) return
    setDraft((prev) => appendSelectionChatMarker(prev))
  }, [composerInsertNonce])

  useEffect(() => {
    if (composerDraftNonce === 0) return
    const next = useAcpUiStore.getState().consumePendingComposerDraft()
    if (next) setDraft(next)
  }, [composerDraftNonce])

  const effectiveConfigOptions = useMemo(
    () => mergeFallbackSessionMode(view.configOptions, view.sessionModes),
    [view.configOptions, view.sessionModes],
  )
  const { primary, secondary, fastToggle: booleanFastToggle } = useMemo(
    () => splitConfigOptions(effectiveConfigOptions),
    [effectiveConfigOptions],
  )

  // 无独立思考档时，模型值尾缀自带档位则显示只读徽标（跟随模型切换，不可单独改）
  const readonlyThinking = useMemo(() => selectReadonlyModelThinking(primary), [primary])
  // 尾缀含思考类 key 且同 base listed 候选过滤后≥2 → 只读徽标升级为可设下拉；否则保持只读
  const thinkingControl = useMemo(() => selectModelThinkingControl(primary), [primary])
  // 尾缀含 fast=true|false → 输入栏渲染尾缀版 fast 开关，优先于 boolean 版（两者互斥）
  const suffixFast = useMemo(() => selectSuffixFastState(primary), [primary])
  const fastToggle = suffixFast ? null : booleanFastToggle
  // 保守门槛：尾缀切换只发 listed id。listed 原值取自 Agent 下发的 model options。
  const modelListedValues = useMemo(() => {
    const model = primary.find((o) => rankPrimary(o) === 1)
    return model ? listedModelOptionValues(model) : []
  }, [primary])
  // 横杠 canonical 目录（connect 成功后主进程附带，无则 null=跳过，行为与现状一致）
  const modelCatalog = useAcpUiStore((s) => s.modelCatalogByRuntime[s.selectedRuntimeId] ?? null)
  // dash 匹配用当前模型方括号原值（非字符串即跳过 dash）
  const modelCurrentValue = useMemo(() => {
    const model = primary.find((o) => rankPrimary(o) === 1)
    return typeof model?.currentValue === 'string' ? model.currentValue : null
  }, [primary])
  // fast 开关可用条件：listed 命中即用；未命中时 dash 为最后候补（需目录，否则禁用）
  const suffixFastTarget = suffixFast ? (suffixFast.checked ? 'false' : 'true') : null
  const suffixFastAvailable = useMemo(() => {
    if (!suffixFast || !suffixFastTarget) return false
    if (
      findListedVariantId(
        modelListedValues,
        { base: suffixFast.base, params: suffixFast.params },
        { key: 'fast', value: suffixFastTarget },
      ) != null
    ) {
      return true
    }
    if (!modelCurrentValue || !modelCatalog || modelCatalog.length === 0) return false
    return (
      pickDashCounterpart(modelCatalog, modelCurrentValue, {
        key: 'fast',
        value: suffixFastTarget,
      }) != null
    )
  }, [suffixFast, suffixFastTarget, modelListedValues, modelCurrentValue, modelCatalog])

  const {
    catalog,
    discovery,
    isDiscoveryFetching,
    refreshDiscovery,
  } = useAcpRuntimeDiscovery()

  const liveRuntimeSummary = useAcpUiStore(
    useShallow((s) => ({
      runtimeStates: s.runtimeStates,
      promptingByThread: s.promptingByThread,
      pendingPermissionsByThread: s.pendingPermissionsByThread,
    })),
  )

  const { runtimeIndicators, connectedRuntimeCount, backgroundActivity } = useMemo(() => {
    const indicators: Record<string, RuntimeLiveIndicator> = {}
    const selectedRid = canonicalRuntimeKey(view.selectedRuntimeId)
    for (const [rid, rt] of Object.entries(liveRuntimeSummary.runtimeStates)) {
      const key = canonicalRuntimeKey(rid)
      indicators[key] = {
        status: rt.status,
        runningCount: 0,
        pendingApprovalCount: 0,
      }
    }
    indicators[selectedRid] = {
      status: view.status,
      runningCount: 0,
      pendingApprovalCount: 0,
    }

    const threadMap = new Map(
      useAcpUiStore.getState().threads.map((t) => [t.id, canonicalRuntimeKey(t.runtimeId)]),
    )
    for (const [tid, running] of Object.entries(liveRuntimeSummary.promptingByThread)) {
      if (!running) continue
      const rid = threadMap.get(tid)
      if (!rid) continue
      const entry = indicators[rid] ?? {
        status: 'connected' as const,
        runningCount: 0,
        pendingApprovalCount: 0,
      }
      entry.runningCount += 1
      indicators[rid] = entry
    }
    for (const [tid, perm] of Object.entries(liveRuntimeSummary.pendingPermissionsByThread)) {
      if (!threadMap.has(tid)) continue
      const rid = perm.runtimeId ? canonicalRuntimeKey(perm.runtimeId) : threadMap.get(tid)
      if (!rid) continue
      const entry = indicators[rid] ?? {
        status: 'connected' as const,
        runningCount: 0,
        pendingApprovalCount: 0,
      }
      entry.pendingApprovalCount += 1
      indicators[rid] = entry
    }
    for (const elicitation of pendingElicitations) {
      const rid = canonicalRuntimeKey(elicitation.runtimeId)
      const entry = indicators[rid] ?? {
        status: 'connected' as const,
        runningCount: 0,
        pendingApprovalCount: 0,
      }
      entry.pendingApprovalCount += 1
      indicators[rid] = entry
    }

    let connectedCount = 0
    const bgItems: Array<{
      runtimeId: string
      name: string
      runningCount: number
      pendingApprovalCount: number
    }> = []
    for (const [rid, info] of Object.entries(indicators)) {
      if (
        info.status === 'connected' ||
        info.status === 'connecting' ||
        info.status === 'awaiting_auth'
      ) {
        connectedCount += 1
      }
      if (rid !== selectedRid && (info.pendingApprovalCount > 0 || info.runningCount > 0)) {
        const name =
          catalog.all.find((rt) => rt.id === rid)?.name ??
          findBuiltinAcpRuntime(rid)?.name ??
          rid
        bgItems.push({
          runtimeId: rid,
          name,
          runningCount: info.runningCount,
          pendingApprovalCount: info.pendingApprovalCount,
        })
      }
    }
    // 待审批优先于运行中展示
    bgItems.sort((a, b) => b.pendingApprovalCount - a.pendingApprovalCount || b.runningCount - a.runningCount)

    return {
      runtimeIndicators: indicators,
      connectedRuntimeCount: connectedCount,
      backgroundActivity: bgItems,
    }
  }, [catalog.all, liveRuntimeSummary, pendingElicitations, view.selectedRuntimeId, view.status])

  const selectedDiscoveryCommand = useMemo(() => {
    const rid = canonicalRuntimeKey(view.selectedRuntimeId)
    const fromDiscovery = discovery?.runtimes.find((item) => canonicalRuntimeKey(item.id) === rid)?.commandPath
    if (fromDiscovery?.trim()) return fromDiscovery
    const fromCatalog = catalog.all.find((item) => canonicalRuntimeKey(item.id) === rid)?.command
    if (fromCatalog?.trim()) return fromCatalog
    return undefined
  }, [catalog.all, discovery, view.selectedRuntimeId])

  const effectiveCompactionSupported = useMemo(
    () =>
      compactionSupported ||
      view.availableCommands.some((cmd) => {
        const name = cmd.name.trim().toLowerCase()
        return name === 'compact' || name === 'compress'
      }),
    [compactionSupported, view.availableCommands],
  )

  const contextUsageView = useMemo(() => {
    if (!threadUsage || !Number.isFinite(threadUsage.size) || threadUsage.size <= 0) return null
    const pct = Math.min(100, Math.max(0, Math.round((threadUsage.used / threadUsage.size) * 100)))
    const fmt = (n: number) => {
      if (n >= 1_000_000) {
        const m = n / 1_000_000
        return `${Number(m.toFixed(m >= 10 ? 1 : 2))}M`
      }
      return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n)}`
    }
    const costText =
      threadUsage.cost &&
      Number.isFinite(threadUsage.cost.amount) &&
      threadUsage.cost.amount > 0
        ? ` · ${threadUsage.cost.currency === 'USD' ? '$' : `${threadUsage.cost.currency} `}${threadUsage.cost.amount.toFixed(threadUsage.cost.amount < 0.01 ? 4 : 2)}`
        : ''
    return {
      pct,
      warning: pct >= 80,
      tooltip: `上下文占用 ${pct}%（${fmt(threadUsage.used)} / ${fmt(threadUsage.size)} tokens${costText}）${pct >= 80 && effectiveCompactionSupported ? ' · 点击压缩上下文' : ''}`,
    }
  }, [effectiveCompactionSupported, threadUsage])

  const handlePlanStepAction = useCallback(
    (action: ChatPlanStepAction, entry: AcpPlanEntry, index: number) => {
      if (view.prompting) return
      const stepNo = index + 1
      const verb = action === 'retry' ? '重试' : action === 'skip' ? '跳过' : '执行'
      const text = `请${verb}计划中的第 ${stepNo} 步：「${entry.content}」${entry.id ? ` (id=${entry.id})` : ''}。`
      void sendPrompt({
        text: `${verb}计划步骤 #${stepNo}：${entry.content}`,
        prompt: [{ type: 'text', text }],
      })
    },
    [sendPrompt, view.prompting],
  )

  const handleForkMessage = useCallback(
    (message: AcpChatMessage) => {
      if (view.status !== 'connected' || forkMode === false || view.prompting) return
      void forkSession({ upToMessageId: message.id })
    },
    [forkMode, forkSession, view.prompting, view.status],
  )

  const handleRewindMessage = useCallback(
    (message: AcpChatMessage) => {
      if (view.status !== 'connected' || !rewindSupported || view.prompting) return
      const state = useAcpUiStore.getState()
      const thread = state.threads.find((t) => t.id === state.activeThreadId)
      const userMessages = (thread?.messages ?? []).filter((m) => m.role === 'user')
      const idx = userMessages.findIndex((m) => m.id === message.id)
      const numTurns = idx >= 0 ? Math.max(1, userMessages.length - idx) : 1
      void rewindSession({ numTurns, userMessageId: message.id })
    },
    [rewindSession, rewindSupported, view.prompting, view.status],
  )

  const handleContinueTurn = useCallback(() => {
    if (view.prompting) return
    void sendPrompt({
      text: '继续生成',
      prompt: [{ type: 'text', text: '请紧接上一轮被截断的位置继续完成剩余内容，不要重复已输出部分。' }],
    })
  }, [sendPrompt, view.prompting])

  const quotaQueryKey = queryKeys.acpQuota(
    view.selectedRuntimeId,
    view.status === 'connected' ? inspectionSessionId : null,
  )
  const { data: quotaData } = useQuery({
    queryKey: quotaQueryKey,
    queryFn: async () => {
      const result = await acpApi.getQuota({
        runtimeId: view.selectedRuntimeId,
        ...(view.status === 'connected' && inspectionSessionId ? { sessionId: inspectionSessionId } : {}),
      })
      return isOk(result) ? result.value : null
    },
    enabled: runtimeMenuOpen || (view.status === 'connected' && quotaSupported),
    staleTime: 60_000,
    retry: false,
  })
  const refreshQuota = useCallback(async () => {
    setQuotaRefreshing(true)
    try {
      const result = await acpApi.getQuota({
        runtimeId: view.selectedRuntimeId,
        ...(view.status === 'connected' && inspectionSessionId ? { sessionId: inspectionSessionId } : {}),
        force: true,
      })
      if (isOk(result)) {
        queryClient.setQueryData(quotaQueryKey, result.value)
      }
    } finally {
      setQuotaRefreshing(false)
    }
  }, [inspectionSessionId, queryClient, quotaQueryKey, view.selectedRuntimeId, view.status])

  const selectedDiscoveryEntry = useMemo(
    () => discovery?.runtimes.find((entry) => entry.id === view.selectedRuntimeId) ?? null,
    [discovery, view.selectedRuntimeId],
  )

  const runtimeName =
    catalog.all.find((rt) => rt.id === view.selectedRuntimeId)?.name ??
    findBuiltinAcpRuntime(view.selectedRuntimeId)?.name ??
    view.selectedRuntimeId

  /** Codex 专属能力：本机登录提示 / 自定义 API 同时适用于 codex-acp 与 codex-native 运行时 */
  const isCodexRuntime = isCodexRuntimeId(view.selectedRuntimeId)

  useEffect(() => {
    let cancelled = false
    if (!isCodexRuntime) {
      setProviderStatus(null)
      if (view.selectedRuntimeId === CLAUDE_SDK_RUNTIME_ID && selectedDiscoveryEntry) {
        if (selectedDiscoveryEntry.availability === 'ready') {
          setAuthHint('已检测到本机 Claude Code CLI 与登录状态，连接时将通过 Claude Agent SDK 驱动')
        } else if (selectedDiscoveryEntry.availability === 'not_installed') {
          setAuthHint('未检测到本机 claude CLI，请先安装 Claude Code 并在终端运行 claude login 后重试')
        } else {
          setAuthHint('已检测到本机 claude CLI，请先在终端运行 claude login 或配置 ANTHROPIC_API_KEY')
        }
        return
      }
      setAuthHint(`当前运行时 ${runtimeName}：连接后按 Agent 指引完成认证`)
      return
    }

    void (async () => {
      const providerResult = await acpApi.getProvider()
      if (cancelled) return
      if (isOk(providerResult) && providerResult.value.configured) {
        setProviderStatus(providerResult.value)
        setAuthHint(
          `已启用自定义 API（${providerResult.value.name ?? '自定义'} · ${
            providerResult.value.model ?? ''
          }），连接时使用该 Key 认证`,
        )
        return
      }
      const result = await acpApi.authPreflight({ runtimeId: view.selectedRuntimeId })
      if (cancelled || !isOk(result)) return
      const p = result.value
      if (p.looksLoggedIn) {
        const via = [
          p.hasAuthFile ? 'auth.json' : null,
          p.hasApiKeyEnv ? '环境变量 API Key' : null,
        ]
          .filter(Boolean)
          .join(' · ')
        setAuthHint(`已检测到本机 Codex 登录（${via}）`)
      } else {
        setAuthHint('未检测到本机 Codex 登录，连接后可能需要 ChatGPT / API Key 认证')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isCodexRuntime, view.selectedRuntimeId, runtimeName, selectedDiscoveryEntry])

  // 代理设置：全局一份，spawn Agent 子进程时注入；保存后需重新连接
  const [proxySettings, setProxySettings] = useState<AcpProxySettings | null>(null)
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const result = await acpApi.getProxySettings()
      if (cancelled) return
      if (isOk(result)) setProxySettings(result.value)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const updateProxySettings = useCallback(
    (patch: Partial<AcpProxySettings>) => {
      setProxySettings((prev) => {
        const next: AcpProxySettings = {
          enabled: prev?.enabled ?? false,
          host: prev?.host ?? '127.0.0.1',
          port: prev?.port ?? 7897,
          ...patch,
        }
        void acpApi.saveProxySettings(next)
        return next
      })
    },
    [],
  )

  const statusLabel =
    view.status === 'connected'
      ? '已连接'
      : view.status === 'connecting'
        ? '连接中'
        : view.status === 'awaiting_auth'
          ? '待认证'
          : view.status === 'error'
            ? '错误'
            : '未连接'

  const configsDisabled = view.status !== 'connected' || view.prompting

  const handleThinkingSelect = useCallback(
    async (next: string) => {
      if (!thinkingControl || configsDisabled) return
      if (next === thinkingControl.current) return
      // 先走 listed 门槛；未命中时再查 dash 对应（需目录，否则跳过）
      let newId = findListedVariantId(
        modelListedValues,
        { base: thinkingControl.base, params: thinkingControl.params },
        { key: thinkingControl.key, value: next },
      )
      if (!newId && modelCurrentValue && modelCatalog && modelCatalog.length > 0) {
        newId = pickDashCounterpart(modelCatalog, modelCurrentValue, {
          key: thinkingControl.key,
          value: next,
        })
      }
      if (!newId) {
        toast.error('切换配置失败')
        return
      }
      // 同一 setModel 链路：Agent 仍可能拒收 dash id，由单 toast 兜底（旧值保持即回滚）
      const ok = await setModel(thinkingControl.configId, newId)
      if (!ok) {
        toast.error('切换配置失败')
      }
    },
    [thinkingControl, configsDisabled, setModel, modelListedValues, modelCurrentValue, modelCatalog],
  )

  const handleSuffixFastChange = useCallback(
    async (checked: boolean) => {
      if (!suffixFast || configsDisabled) return
      if (checked === suffixFast.checked) return
      // 先走 listed 门槛；未命中时再查 dash 对应（需目录，否则跳过）
      let newId = findListedVariantId(
        modelListedValues,
        { base: suffixFast.base, params: suffixFast.params },
        { key: 'fast', value: checked ? 'true' : 'false' },
      )
      if (!newId && modelCurrentValue && modelCatalog && modelCatalog.length > 0) {
        newId = pickDashCounterpart(modelCatalog, modelCurrentValue, {
          key: 'fast',
          value: checked ? 'true' : 'false',
        })
      }
      if (!newId) {
        toast.error('切换配置失败')
        return
      }
      // 同一 setModel 链路：Agent 仍可能拒收 dash id，由单 toast 兜底（旧值保持即回滚）
      const ok = await setModel(suffixFast.configId, newId)
      if (!ok) {
        toast.error('切换配置失败')
      }
    },
    [suffixFast, configsDisabled, setModel, modelListedValues, modelCurrentValue, modelCatalog],
  )

  // 通用配置切换：setModel 失败只弹一个 toast，不写时间线（收敛三报为一处）
  const handleConfigChange = useCallback(
    async (configId: string, value: string | boolean) => {
      if (configId === ACP_FALLBACK_MODE_CONFIG_ID && typeof value === 'string') {
        const ok = await setSessionMode(value)
        if (!ok) {
          toast.error('切换配置失败')
        }
        return
      }
      const ok = await setModel(configId, value)
      if (!ok) {
        toast.error('切换配置失败')
      }
    },
    [setModel, setSessionMode],
  )

  const thinkingDisplay = thinkingControl ? thinkingControl.current : null
  const suffixFastChecked = suffixFast ? suffixFast.checked : false

  const [providerDialogOpen, setProviderDialogOpen] = useState(false)
  const [providerStatus, setProviderStatus] = useState<AcpProviderStatus | null>(null)

  return (
    <aside
      className={cn(
        'flex h-full w-full min-w-0 flex-col overflow-hidden bg-transparent',
        className,
      )}
      role="region"
      aria-label="Agent 聊天"
      data-testid="agent-panel"
      data-keep-reader-selection
    >
      <AgentResourcesDialog
        key={`${inspectionThreadId}:${inspectionSessionId}:${resourceKind}`}
        context={{ threadId: inspectionThreadId, sessionId: inspectionSessionId, runtimeId: view.selectedRuntimeId }}
        kind={resourceKind}
        onClose={() => setResourceKind(null)}
      />
      <div className={cn(
        'flex min-h-0 flex-1 flex-col overflow-hidden',
        embedded ? 'bg-transparent' : 'm-2 ml-1 rounded-xl border border-border/50 bg-sidebar/95 shadow-sm backdrop-blur-sm',
      )}>
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border/50 px-3">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <AgentMark className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <DropdownMenu open={runtimeMenuOpen} onOpenChange={setRuntimeMenuOpen}>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex min-w-0 items-center gap-1 rounded px-1 -ml-1 text-sm font-semibold tracking-tight hover:bg-muted/70 transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  title={
                    view.activeTitle
                      ? `点击切换 Agent 运行时 · 当前会话：${view.activeTitle}`
                      : '点击切换 Agent 运行时'
                  }
                >
                  <span className="truncate max-w-[130px]">{runtimeName}</span>
                  <ChevronDown className="size-3 text-muted-foreground shrink-0" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-60">
                <AgentRuntimeMenuGroups
                  catalog={catalog}
                  selectedRuntimeId={view.selectedRuntimeId}
                  connected={view.status === 'connected'}
                  runtimeIndicators={runtimeIndicators}
                  refreshing={isDiscoveryFetching}
                  onRefresh={() => void refreshDiscovery()}
                  onSelect={(val) => void switchRuntime(val)}
                />

                {isCodexRuntime ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel className="text-[10px] text-muted-foreground">
                      认证 / 供应商
                    </DropdownMenuLabel>
                    <DropdownMenuItem
                      className="text-xs"
                      onSelect={() => setProviderDialogOpen(true)}
                    >
                      自定义 API…
                      {providerStatus?.configured ? (
                        <span className="ml-auto text-[10px] text-muted-foreground">
                          {providerStatus.name ?? '已配置'}
                        </span>
                      ) : null}
                    </DropdownMenuItem>
                  </>
                ) : null}

                {quotaData &&
                quotaData.status !== 'unavailable' &&
                (quotaData.account ||
                  quotaData.primaryWindow ||
                  quotaData.credits ||
                  quotaData.message) ? (
                  <>
                    <DropdownMenuSeparator />
                    <div className="px-2 py-1.5 text-[10.5px] text-muted-foreground">
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-medium text-foreground/85 truncate">
                          {quotaData.account?.plan || quotaData.account?.email || '账户与配额'}
                        </span>
                        <button
                          type="button"
                          aria-label="刷新配额"
                          title="刷新配额状态"
                          disabled={quotaRefreshing}
                          onClick={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            void refreshQuota()
                          }}
                          className="rounded p-0.5 hover:bg-muted disabled:opacity-50"
                        >
                          <RefreshCw className={cn('size-3', quotaRefreshing && 'animate-spin')} />
                        </button>
                      </div>
                      {collectQuotaWindows(quotaData).map((win, idx) => {
                        const groupPrefix = win.group ? `${formatQuotaShortGroupPrefix(win.group)} · ` : ''
                        const resetText = formatQuotaResetText(win.resetsAt)
                        return (
                          <p key={`${win.group ?? ''}-${win.label}-${idx}`} className="mt-0.5 truncate">
                            {groupPrefix}
                            {formatQuotaWindowTitle(win)}：剩余 {Math.round(win.percentLeft)}%
                            {resetText ? `（${resetText}）` : ''}
                          </p>
                        )
                      })}
                      {quotaData.credits ? (
                        <p className="truncate">
                          余额：{quotaData.credits.unlimited ? '无限' : `${quotaData.credits.balance ?? ''}${quotaData.credits.currency ? ` ${quotaData.credits.currency}` : ''}`}
                        </p>
                      ) : null}
                      {quotaData.message ? (
                        <p className="mt-0.5 text-amber-600 dark:text-amber-400 break-words">{quotaData.message}</p>
                      ) : null}
                    </div>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>

            <AgentQuotaBadge
              quota={quotaData}
              refreshing={quotaRefreshing}
              onRefresh={() => void refreshQuota()}
            />

            {autoApproveAllTools ? (
              <button
                type="button"
                data-testid="agent-auto-approve-badge"
                title="已开启全自动审批：所有工具调用与终端命令将自动放行 · 点击关闭"
                onClick={() => {
                  setAutoApproveAllTools(false)
                  void acpApi.setAutoApproveAllTools(false).then((result) => {
                    if (!isOk(result)) {
                      toast.error(result.error.message)
                      return
                    }
                    toast.message('已关闭全自动审批（恢复工具审批确认）')
                  })
                }}
                className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 transition-colors hover:bg-amber-500/25 dark:text-amber-400"
              >
                <Zap className="size-2.5" />
                <span>全自动</span>
              </button>
            ) : null}

            {contextUsageView ? (
              <button
                type="button"
                data-testid="agent-context-usage-badge"
                title={contextUsageView.tooltip}
                disabled={!(view.status === 'connected' && effectiveCompactionSupported && !view.prompting)}
                onClick={() => {
                  if (view.status === 'connected' && effectiveCompactionSupported && !view.prompting) {
                    void compactSession()
                  }
                }}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums transition-colors disabled:cursor-default',
                  contextUsageView.warning
                    ? 'cursor-pointer bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:text-amber-400'
                    : 'bg-muted/70 text-muted-foreground',
                )}
              >
                <span>{contextUsageView.pct}%</span>
              </button>
            ) : null}

            {view.status === 'connected' ? (
              <button
                type="button"
                onClick={() => setResourceKind('mcp')}
                title="已连接 · 点击查看 MCP 与工具调用统计"
                aria-label="已连接，查看 MCP 与工具详情"
                className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 transition-colors hover:bg-emerald-500/25 dark:text-emerald-400"
              >
                <span className="size-2 rounded-full bg-emerald-500" />
                <span className="sr-only">{statusLabel}</span>
              </button>
            ) : view.status === 'disconnected' ? (
              <span
                title="未连接 · 点击右侧连接按钮开始会话"
                className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted"
              >
                <span className="size-2 rounded-full bg-muted-foreground/50" />
                <span className="sr-only">{statusLabel}</span>
              </span>
            ) : (
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium shrink-0',
                  view.status === 'connecting' &&
                    'bg-amber-500/15 text-amber-700 dark:text-amber-400',
                  view.status === 'awaiting_auth' &&
                    'bg-sky-500/15 text-sky-700 dark:text-sky-400',
                  view.status === 'error' && 'bg-destructive/15 text-destructive',
                )}
              >
                {view.status === 'connecting' ? (
                  <Loader2 className="size-2.5 animate-spin motion-reduce:animate-none" />
                ) : (
                  <span
                    className={cn(
                      'size-1.5 rounded-full',
                      view.status === 'error' && 'bg-destructive',
                    )}
                  />
                )}
                {statusLabel}
              </span>
            )}
            {backgroundActivity.length > 0 ? (() => {
              const primaryBg = backgroundActivity[0]!
              const totalApprovals = backgroundActivity.reduce((acc, item) => acc + item.pendingApprovalCount, 0)
              const totalRunning = backgroundActivity.reduce((acc, item) => acc + item.runningCount, 0)
              const names = backgroundActivity.map((item) => item.name).join('、')
              return (
                <button
                  type="button"
                  onClick={() => void switchRuntime(primaryBg.runtimeId)}
                  title={
                    totalApprovals > 0
                      ? `后台待审批（${names}）· 点击切换处理`
                      : `后台运行中（${names}）· 点击查看`
                  }
                  className={cn(
                    'inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                    totalApprovals > 0
                      ? 'bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:text-amber-400'
                      : 'bg-sky-500/15 text-sky-700 hover:bg-sky-500/25 dark:text-sky-400',
                  )}
                >
                  <span
                    className={cn(
                      'size-1.5 rounded-full',
                      totalApprovals > 0
                        ? 'bg-amber-500'
                        : 'animate-pulse bg-sky-500 motion-reduce:animate-none',
                    )}
                  />
                  <span>
                    {totalApprovals > 0
                      ? `后台待审批${totalApprovals > 1 ? ` ${totalApprovals}` : ''}`
                      : `后台运行${totalRunning > 1 ? ` ${totalRunning}` : ''}`}
                  </span>
                </button>
              )
            })() : null}
            {!workspaceRoot ? (
              <span
                title="网页会话（无本地工作区）：可读在线文档，附加本地文件需先打开文件夹"
                aria-label="网页会话说明"
                className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-sky-600/80 dark:text-sky-400/80"
              >
                <Globe className="size-3" />
              </span>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {view.status === 'connected' ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7 rounded-lg"
              title={
                connectedRuntimeCount > 1
                  ? '断开当前 Agent（其余后台保持连接）'
                  : '断开'
              }
              onClick={() => void disconnect()}
            >
              <Unplug className="size-3.5" />
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7 rounded-lg"
              title="连接"
              disabled={view.status === 'connecting' || view.status === 'awaiting_auth'}
              onClick={() => void connect()}
            >
              {view.status === 'connecting' ? (
                <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
              ) : (
                <Wifi className="size-3.5" />
              )}
            </Button>
          )}
          <AgentHistoryMenu
            workspaceRoot={workspaceRoot}
            onAfterSwitchThread={() => void syncAgentSessionToActiveThread()}
          />
          <AgentHeaderOverflowMenu
            floating={floating}
            onInspectMcp={() => setResourceKind('mcp')}
            onInspectSkills={() => setResourceKind('skills')}
            actionDisabled={view.prompting}
            mcpCodeMode={mcpCodeMode}
            generativeUiEnabled={generativeUiEnabled}
            antigravityTrustMontreeMcp={antigravityTrustMontreeMcp}
            autoApproveAllTools={autoApproveAllTools}
            onChangeAutoApproveAllTools={(enabled) => {
              setAutoApproveAllTools(enabled)
              void acpApi.setAutoApproveAllTools(enabled).then((result) => {
                if (!isOk(result)) {
                  toast.error(result.error.message)
                  return
                }
                if (enabled) {
                  // 开启瞬间同步自动放行当前仍挂在界面上的待审批请求
                  const st = useAcpUiStore.getState()
                  const queued = [
                    ...Object.values(st.pendingPermissionQueuesByThread ?? {}).flat(),
                    ...Object.values(st.pendingPermissionsByThread ?? {}),
                  ]
                  const seen = new Set<number>()
                  for (const pending of queued) {
                    if (seen.has(pending.requestId)) continue
                    seen.add(pending.requestId)
                    const allowOpt = pickDefaultAllowOption(pending.options)
                    if (allowOpt) respondPermissionRequest(pending, allowOpt.optionId)
                  }
                }
                toast.message(
                  enabled
                    ? '已开启全自动审批（所有运行时工具与终端调用自动放行，即时生效）'
                    : '已关闭全自动审批（恢复工具审批确认）',
                )
              })
            }}
            onChangeAntigravityMcpTrust={view.selectedRuntimeId === ANTIGRAVITY_RUNTIME_ID || view.selectedRuntimeId === 'agy' ? enabled => {
              setAntigravityTrustMontreeMcp(enabled)
              if (view.status === 'connected') {
                void acpApi.setAntigravityMcpWriteTrust(enabled).then((result) => {
                  if (!isOk(result)) {
                    toast.error(result.error.message)
                    return
                  }
                  toast.message(enabled ? '已开启 Full mode（内置读写免确认，即时生效）' : '已关闭 Full mode（仅只读内置工具免确认）')
                })
              } else {
                toast.message(enabled ? '已开启 Full mode，下次连接时生效' : '已关闭 Full mode，仅只读内置工具免确认')
              }
            } : undefined}
            logoutSupported={view.status === 'connected' && logoutSupported}
            onLogout={() => void logout()}
            compactionSupported={view.status === 'connected' && effectiveCompactionSupported}
            compactionInstructionsSupported={view.status === 'connected' && compactionInstructionsSupported}
            onCompact={() => void compactSession()}
            onCompactWithInstructions={() => {
              setCompactInstructions('')
              setCompactDialogOpen(true)
            }}
            forkSupported={view.status === 'connected' && forkMode !== false}
            onFork={() => void forkSession()}
            rewindSupported={view.status === 'connected' && rewindSupported}
            onRewind={() => void rewindSession(1)}
            connectedRuntimeCount={connectedRuntimeCount}
            onDisconnectAll={() => void disconnectAll()}
            onChangeMcpCodeMode={(mode) => {
              setMcpCodeMode(mode)
              const label =
                mode === 'read-only'
                  ? '已设为 Code Mode 只读编排（推荐阅读）'
                  : mode === 'full'
                    ? '已设为 Code Mode 读写编排（全工具精简）'
                    : '已关闭 Code Mode（展示完整直出工具列表）'
              if (view.status === 'connected') {
                void acpApi.setMcpCodeMode(mode).then((result) => {
                  if (!isOk(result)) {
                    toast.error(result.error.message)
                    return
                  }
                  toast.message(
                    `${label}（已通知刷新工具目录）`,
                    !view.prompting
                      ? {
                          action: {
                            label: '立即重连',
                            onClick: () => void syncAgentSessionToActiveThread(true),
                          },
                        }
                      : undefined,
                  )
                })
              } else {
                toast.message(`${label}，下次连接时生效`)
              }
            }}
            onChangeGenerativeUiEnabled={(enabled) => {
              setGenerativeUiEnabled(enabled)
              const label = enabled
                ? '已开启生成式 UI（Agent 可自主渲染交互组件与小应用）'
                : '已关闭生成式 UI（保留阅读预设与图解）'
              if (view.status === 'connected') {
                void acpApi.setGenerativeUiEnabled(enabled).then((result) => {
                  if (!isOk(result)) {
                    toast.error(result.error.message)
                    return
                  }
                  toast.message(
                    `${label}（已通知刷新工具目录）`,
                    !view.prompting
                      ? {
                          action: {
                            label: '立即重连',
                            onClick: () => void syncAgentSessionToActiveThread(true),
                          },
                        }
                      : undefined,
                  )
                })
              } else {
                toast.message(`${label}，下次连接时生效`)
              }
            }}
            onNewThread={() => {
              createThread(workspaceRoot)
              void syncAgentSessionToActiveThread()
            }}
            onClearMessages={clearMessages}
            onMinimizeToCapsule={onMinimizeToCapsule}
            onDockPanel={onToggleFloating}
            onFloatPanel={() => {
              setHudDisplayMode('floating')
            }}
          />
          {!embedded && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7 rounded-lg"
              title="关闭面板"
              onClick={() => {
                setPanelOpen(false)
                if (floating) setHudDisplayMode('docked')
              }}
            >
              <X className="size-3.5" />
            </Button>
          )}
        </div>
      </div>

      <AgentRuntimeStatusBar
        onOpenSubagentSession={(sid, label) => void openSubagentSession(sid, label)}
        onContinueTurn={handleContinueTurn}
      />

      <AgentMessageList
        bottomRef={bottomRef}
        messagesRef={messagesRef}
        authHint={authHint}
        runtimeName={runtimeName}
        onChapterPlanSelect={handleChapterPlanSelect}
        onGenerativeSubmit={handleGenerativeSubmit}
        onEditMessage={(text) => setDraft(text)}
        onPlanStepAction={handlePlanStepAction}
        onOpenSubagentSession={(sid) => void openSubagentSession(sid)}
        onForkMessage={view.status === 'connected' && forkMode !== false ? handleForkMessage : undefined}
        onRewindMessage={view.status === 'connected' && rewindSupported ? handleRewindMessage : undefined}
        onQuote={(text) => {
          setDraft((previous) => `${previous.trimEnd()}${previous.trim() ? '\n\n' : ''}> ${text.split('\n').join('\n> ')}\n\n`)
          useAcpUiStore.getState().requestComposerFocus()
        }}
      />

      <div className="shrink-0 space-y-1.5 p-3 pt-2">
        {/* 底部快捷动作：真实 Agent 请求（经 MCP 工具执行），非本地 mock */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {(
            [
              {
                key: 'cross-ref',
                label: '跨章引证',
                hint: '调用交叉引用分析当前阅读位置',
                text: '请对当前阅读位置做跨章节引证分析：调用 montree_cross_reference 工具，找出与当前内容相关的章节与实体，给出可跳转的结论。',
              },
              {
                key: 'probe',
                label: '全篇探针',
                hint: '扫描全篇字数与规约约束',
                text: '请对当前文档做全篇探针扫描：统计总字数与预估通读用时，并列出正文中 MUST / SHOULD / MAY 规约约束原句及分布。',
              },
              {
                key: 'resume',
                label: '续读脉络',
                hint: '总结会话并给出续读建议',
                text: '请基于当前会话总结已研读要点，并给出下一步续读建议。',
              },
            ] as const
          ).map((action) => (
            <button
              key={action.key}
              type="button"
              title={action.hint}
              disabled={view.status !== 'connected' || view.prompting || pendingQuickAction !== null}
              aria-busy={pendingQuickAction === action.key || undefined}
              onClick={() => {
                if (pendingQuickAction !== null) return
                setPendingQuickAction(action.key)
                void sendPrompt({
                  text: action.text,
                  prompt: [{ type: 'text', text: action.text }],
                }).finally(() => {
                  setPendingQuickAction(null)
                })
              }}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2.5 py-1 text-[10.5px] text-muted-foreground transition-all active:scale-95 motion-reduce:active:scale-100 hover:border-primary/40 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100"
            >
              {pendingQuickAction === action.key ? (
                <Loader2 className="size-2.5 animate-spin motion-reduce:animate-none" />
              ) : null}
              <span>{action.label}</span>
            </button>
          ))}
        </div>
        <AgentComposer
          disabled={
            view.status === 'connecting' ||
            view.status === 'awaiting_auth'
          }
          prompting={view.prompting}
          canSteer={view.status === 'connected' && steeringMode === 'inject'}
          canQueue={view.status === 'connected'}
          canInterruptSteer={view.status === 'connected' && steeringMode !== 'inject'}
          workspaceRoot={workspaceRoot}
          promptCapabilities={view.promptCapabilities}
          availableCommands={view.availableCommands}
          queuedPrompts={queuedPrompts}
          draft={draft}
          onDraftChange={setDraft}
          onCancel={() => void cancel()}
          onSteer={(payload) =>
            steerPrompt({
              text: payload.text,
              prompt: payload.prompt,
              messageAttachments: payload.messageAttachments,
            })
          }
          onQueue={(payload) =>
            queuePrompt({
              text: payload.text,
              prompt: payload.prompt,
              messageAttachments: payload.messageAttachments,
            })
          }
          onPromoteQueued={(id) => promoteQueuedPrompt(id)}
          onEditQueued={(id) => {
            const removed = useAcpUiStore.getState().removeQueuedPrompt(id)
            if (!removed) return
            if (removed.text.trim()) {
              setDraft((prev) =>
                prev.trim() ? `${prev.trimEnd()}\n${removed.text}` : removed.text,
              )
            }
            useAcpUiStore.getState().requestComposerFocus()
          }}
          onRemoveQueued={(id) => {
            useAcpUiStore.getState().removeQueuedPrompt(id)
          }}
          onClearQueued={() => {
            useAcpUiStore.getState().clearQueuedPrompts()
          }}
          onSubmit={(payload) => {
            void sendPrompt({
              text: payload.text,
              prompt: payload.prompt,
              messageAttachments: payload.messageAttachments,
            })
          }}
          toolbarStart={
            <>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    title="更多设置"
                  >
                    <Settings2 className="size-3.5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-56">
                  <AgentRuntimeMenuGroups
                    catalog={catalog}
                    selectedRuntimeId={view.selectedRuntimeId}
                    connected={view.status === 'connected'}
                    runtimeIndicators={runtimeIndicators}
                    refreshing={isDiscoveryFetching}
                    headerLabel="运行时（本机可用）"
                    onRefresh={() => void refreshDiscovery()}
                    onSelect={(val) => void switchRuntime(val)}
                  />

                  <DropdownMenuSeparator />
                  {isCodexRuntime ? (
                    <>
                      <DropdownMenuLabel className="text-[10px] text-muted-foreground">
                        认证 / 供应商
                      </DropdownMenuLabel>
                      <DropdownMenuItem
                        className="text-xs"
                        onSelect={() => setProviderDialogOpen(true)}
                      >
                        自定义 API…
                        {providerStatus?.configured ? (
                          <span className="ml-auto text-[10px] text-muted-foreground">
                            {providerStatus.name ?? '已配置'}
                          </span>
                        ) : null}
                      </DropdownMenuItem>
                    </>
                  ) : null}

                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-[10px] text-muted-foreground">
                    代理（Agent 子进程）
                  </DropdownMenuLabel>
                  <div className="flex items-center justify-between px-2 py-1">
                    <label
                      className="flex cursor-pointer items-center gap-2 text-xs shrink-0 whitespace-nowrap"
                      title="连接 Agent 时注入 HTTP(S)_PROXY 环境变量"
                    >
                      <input
                        type="checkbox"
                        className="size-3.5 accent-primary"
                        checked={proxySettings?.enabled ?? false}
                        disabled={view.status === 'connected' || view.status === 'connecting' || view.status === 'awaiting_auth'}
                        onChange={(e) => updateProxySettings({ enabled: e.target.checked })}
                      />
                      启用代理
                    </label>
                    <div className="flex items-center gap-1">
                      <input
                        className="h-6 w-24 rounded-md border border-border/70 bg-background px-1.5 text-[11px] outline-none disabled:opacity-50"
                        value={proxySettings?.host ?? '127.0.0.1'}
                        disabled={!proxySettings?.enabled}
                        spellCheck={false}
                        onChange={(e) => updateProxySettings({ host: e.target.value })}
                      />
                      <span className="text-[10px] text-muted-foreground">:</span>
                      <input
                        className="h-6 w-14 rounded-md border border-border/70 bg-background px-1.5 text-[11px] outline-none disabled:opacity-50"
                        value={proxySettings?.port ?? 7897}
                        disabled={!proxySettings?.enabled}
                        inputMode="numeric"
                        onChange={(e) => {
                          const port = Number(e.target.value)
                          if (Number.isInteger(port) && port >= 1 && port <= 65535) {
                            updateProxySettings({ port })
                          }
                        }}
                      />
                    </div>
                  </div>
                  <p className="px-2 pb-1 text-[10px] text-muted-foreground">
                    仅对 Agent 进程生效；保存后需重新连接
                  </p>

                  {secondary.length > 0 ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel className="text-[10px] text-muted-foreground">
                        其它配置
                      </DropdownMenuLabel>
                      {secondary.map((opt) =>
                        opt.type === 'boolean' ? (
                          <label
                            key={opt.configId}
                            className="flex cursor-pointer items-center gap-2 px-2 py-1.5 text-xs"
                            title={opt.description || opt.name}
                          >
                            <input
                              type="checkbox"
                              className="size-3.5 accent-[hsl(var(--primary))]"
                              checked={Boolean(opt.currentValue)}
                              disabled={configsDisabled}
                              onChange={(e) => void handleConfigChange(opt.configId, e.target.checked)}
                            />
                            {opt.name}
                          </label>
                        ) : (
                          <div key={opt.configId} className="px-2 py-1.5">
                            <p className="mb-1 text-[10px] text-muted-foreground">{opt.name}</p>
                            <select
                              className="h-7 w-full rounded-md border border-border/70 bg-background px-2 text-[11px] outline-none disabled:opacity-50"
                              value={String(opt.currentValue ?? '')}
                              disabled={configsDisabled}
                              onChange={(e) => void handleConfigChange(opt.configId, e.target.value)}
                            >
                              {opt.options?.map((item) => (
                                <option key={item.value} value={item.value}>
                                  {item.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        ),
                      )}
                    </>
                  ) : null}

                  <DropdownMenuSeparator />
                  <div className="px-2 py-1.5">
                    <p className="text-[10px] text-muted-foreground">工作区</p>
                    <p className="mt-0.5 truncate text-[11px]" title={workspaceRoot ?? ''}>
                      {workspaceRoot ?? '网页会话（应用沙箱）'}
                    </p>
                    <p className="mt-1 truncate text-[10px] text-muted-foreground" title={runtimeName}>
                      当前运行时 · {runtimeName}
                    </p>
                    {authHint ? (
                      <p className="mt-1.5 text-[10px] leading-relaxed text-muted-foreground">
                        {authHint}
                      </p>
                    ) : null}
                  </div>
                </DropdownMenuContent>
              </DropdownMenu>

              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-1">
                {suffixFast ? (
                  <label
                    className="inline-flex max-w-[7.5rem] shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground has-disabled:pointer-events-none has-disabled:opacity-40"
                    title={
                      suffixFastAvailable
                        ? '快速模式（模型尾缀 fast，优先于 boolean 配置）'
                        : `当前模型无 fast=${suffixFastTarget} 可选版本`
                    }
                  >
                    <input
                      type="checkbox"
                      className="size-3.5 shrink-0 accent-primary"
                      checked={suffixFastChecked}
                      disabled={configsDisabled || !suffixFastAvailable}
                      onChange={(e) => void handleSuffixFastChange(e.target.checked)}
                    />
                    <span className="truncate">快速</span>
                  </label>
                ) : fastToggle ? (
                  <label
                    className="inline-flex max-w-[7.5rem] shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground has-disabled:pointer-events-none has-disabled:opacity-40"
                    title={fastToggle.description || fastToggle.name}
                  >
                    <input
                      type="checkbox"
                      className="size-3.5 shrink-0 accent-primary"
                      checked={Boolean(fastToggle.currentValue)}
                      disabled={configsDisabled}
                      onChange={(e) => void handleConfigChange(fastToggle.configId, e.target.checked)}
                    />
                    <span className="truncate">{fastToggle.name}</span>
                  </label>
                ) : null}
                {primary.map((opt, index) => (
                  <CompactConfigMenu
                    key={opt.configId}
                    option={opt}
                    disabled={configsDisabled}
                    onChange={(configId, value) => void handleConfigChange(configId, value)}
                    emphasize={index === 0}
                  />
                ))}
                {thinkingControl && thinkingDisplay ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        disabled={configsDisabled}
                        title={`思考档（改写模型尾缀 ${thinkingControl.key}）`}
                        className="inline-flex max-w-[7.5rem] items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                      >
                        <span className="truncate">思考 {thinkingDisplay}</span>
                        <ChevronDown className="size-3 shrink-0 opacity-60" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-40">
                      <DropdownMenuLabel className="text-[10px] text-muted-foreground">
                        思考档
                      </DropdownMenuLabel>
                      <DropdownMenuRadioGroup
                        value={thinkingDisplay}
                        onValueChange={(v) => void handleThinkingSelect(v)}
                      >
                        {thinkingControl.candidates.map((c) => (
                          <DropdownMenuRadioItem key={c} value={c} className="text-xs">
                            {c}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : readonlyThinking ? (
                  <button
                    type="button"
                    disabled
                    title="当前模型内置思考参数（跟随模型切换）"
                    className="inline-flex max-w-[7.5rem] items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground disabled:pointer-events-none disabled:opacity-70"
                  >
                    <span className="truncate">思考 {readonlyThinking}（只读）</span>
                  </button>
                ) : null}
              </div>
            </>
          }
        />

        {view.statusErrorCode === 'BUN_NOT_INSTALLED' ? (
          <AgentBunInstallBanner onInstalled={() => {
            void refreshDiscovery()
            void connect()
          }} />
        ) : (view.selectedRuntimeId === ANTIGRAVITY_RUNTIME_ID || view.selectedRuntimeId === 'agy') &&
          (view.statusError?.includes('Antigravity CLI') ||
            view.statusError?.includes('未安装') ||
            view.statusError?.includes('agy')) ? (
          <AgentAgyInstallBanner onInstalled={() => {
            void refreshDiscovery()
            void connect()
          }} />
        ) : view.statusError ? (
          <p className="px-3 pb-2 text-[10px] text-destructive">{view.statusError}</p>
        ) : null}
      </div>
      </div>
      {/* ↑ 内嵌子卡结束；以下弹窗保持与卡片同级，避免被圆角裁剪 */}

      <AgentAuthDialog
        open={authOpen}
        methods={authMethods}
        busy={authBusy}
        error={authError}
        runtimeName={runtimeName}
        runtimeId={view.selectedRuntimeId}
        runtimeCommand={authRuntimeCommand ?? selectedDiscoveryCommand}
        onSelect={(methodId) => void completeAuth(methodId)}
        onCancel={() => void cancelAuth()}
      />

      <Dialog open={compactDialogOpen} onOpenChange={setCompactDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>按自定义指令压缩上下文</DialogTitle>
            <DialogDescription>
              输入希望保留的重点信息（留空则使用 Agent 默认压缩策略）。
            </DialogDescription>
          </DialogHeader>
          <Textarea
            rows={3}
            placeholder="例如：保留架构取舍结论、接口契约与未完成待办，压缩中间排查日志…"
            value={compactInstructions}
            onChange={(e) => setCompactInstructions(e.target.value)}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setCompactDialogOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              disabled={view.prompting}
              onClick={() => {
                const instructions = compactInstructions.trim() || undefined
                setCompactDialogOpen(false)
                void compactSession(instructions)
              }}
            >
              开始压缩
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AgentProviderDialog
        open={providerDialogOpen}
        onOpenChange={setProviderDialogOpen}
        onChanged={(status) => {
          setProviderStatus(status)
          void refreshDiscovery()
          if (status.configured) {
            setAuthHint(
              `已启用自定义 API（${status.name ?? '自定义'} · ${status.model ?? ''}），连接时使用该 Key 认证`,
            )
            if (view.status === 'disconnected' || view.status === 'error') {
              void connect()
            }
          } else {
            setAuthHint('已清除自定义 API，连接时回到本机 ~/.codex 订阅登录')
          }
        }}
      />
    </aside>
  )
})
