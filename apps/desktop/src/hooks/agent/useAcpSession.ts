import { useCallback, useEffect, useRef, useState } from 'react'
import { isOk, isSameWorkspace } from '@montree/contracts'
import { findMontreeAcpRuntime as findBuiltinAcpRuntime } from '@/lib/agent/acp-runtimes'
import type {
  AcpAuthMethod,
  AcpConfigOption,
  AcpConnectReadyResult,
  AcpContentBlock,
} from '@yitom/contracts'
import type { AcpMessageAttachment } from '@/lib/agent/acp-composer'
import { acpApi, type AcpConnectResultWithCodeMode } from '@/api/acp-api'
import { presentRecoveryToolCallIds, recoverPresentToolMessages } from '@yitom/chat-core'
import { buildMontreePromptPrefix } from '@/lib/agent/context/build-prompt-prefix'
import {
  clearSessionBootstrapPending,
  markSessionBootstrapPending,
  markSessionBootstrapSent,
  shouldSendSessionBootstrap,
} from '@/lib/agent/context/session-bootstrap'
import { resetTurnContextTracker } from '@/lib/agent/context/should-attach-turn-context'
import { resetRenderHintRefresh } from '@/lib/agent/context/render-hint-refresh'
import { listPreferredConfigPatches } from '@/lib/agent/acp-config-preferences'
import { selectFastDefaultOffTarget } from '@/lib/agent/acp-config-menu'
import {
  pickDashCounterpart,
  selectSuffixFastState,
} from '@/lib/agent/acp-model-thinking'
import { acpDevLog, acpDevWarn } from '@/lib/agent/acp-dev-log'
import { toast } from 'sonner'
import {
  flushAcpStreamBuffer,
  registerStreamAuthReset,
  replayDurableEventsIntoHost,
} from '@/lib/agent/acp-stream-host'
import { formatAcpConnectedMessage } from '@/lib/agent/acp-session-restore'
import {
  canonicalRuntimeKey,
  getRuntimeSessionView,
  selectActiveThreadAgentSessionId,
  selectActiveThreadHasSubstantiveMessages,
  sessionSeqKey,
  threadAgentSessionForRuntime,
} from '@/stores/acp-ui-store'
import { reportAppError, reportUnknownError } from '@/lib/workspace/report-error'
import { updateOwnedChatThreadMessages } from '@/lib/agent/chat-session-authority'
import {
  captureAcpTurnIdentity,
  getAcpTurnController,
  isAcpTurnIdentityCurrent,
  isAcpTurnRouteCurrent,
  isAcpTurnTargetCurrent,
  runWithAcpTurnReconnect,
} from '@/lib/agent/acp-turn-controller'
import { appApi } from '@/api/app-api'
import { useAcpUiStore } from '@/stores/acp-ui-store'

const hydratedWindowScopes = new Set<string>()

function threadForRuntime(runtimeId: string) {
  const state = useAcpUiStore.getState()
  const rid = canonicalRuntimeKey(runtimeId)
  if (rid === canonicalRuntimeKey(state.selectedRuntimeId)) {
    return state.threads.find((t) => t.id === state.activeThreadId)
  }
  return [...state.threads]
    .filter((t) => canonicalRuntimeKey(t.runtimeId) === rid)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0]
}

function activeThreadAgentSessionId(runtimeId?: string): string | undefined {
  if (!runtimeId) {
    return selectActiveThreadAgentSessionId(useAcpUiStore.getState())
  }
  const rid = canonicalRuntimeKey(runtimeId)
  const thread = threadForRuntime(rid)
  if (!thread) return undefined
  return threadAgentSessionForRuntime(thread, rid) || undefined
}

/**
 * 用户可见系统消息用运行时显示名（去技术化，不暴露 acp 名词）。
 * dev 日志与 bridge 日志保持 id 不变以便排障。
 */
function resolveAcpRuntimeDisplayName(runtimeId: string): string {
  return findBuiltinAcpRuntime(runtimeId)?.name ?? runtimeId
}

/** 空线程例外提示：目标线程是否有本地实质消息，供主进程决定 load 回放压制与否 */
function activeThreadHasLocalHistory(runtimeId?: string): boolean {
  if (!runtimeId) {
    return selectActiveThreadHasSubstantiveMessages(useAcpUiStore.getState())
  }
  const thread = threadForRuntime(runtimeId)
  if (!thread) return false
  return thread.messages.some((m) => m.role !== 'system')
}

function activeMcpCodeMode() {
  return useAcpUiStore.getState().mcpCodeMode
}

function activeGenerativeUiEnabled() {
  return useAcpUiStore.getState().generativeUiEnabled
}

/** 连接就绪后：把 Zustand 里记住的 Mode/Model 等写回当前 ACP session */
async function applyStoredConfigPreferences(
  sessionId: string,
  runtimeId: string,
  initialOptions: AcpConfigOption[],
): Promise<AcpConfigOption[]> {
  const preferred =
    useAcpUiStore.getState().preferredConfigByRuntime[runtimeId] ?? undefined
  const patches = listPreferredConfigPatches(initialOptions, preferred)
  if (patches.length === 0) return initialOptions

  let latest = initialOptions
  for (const patch of patches) {
    const result = await acpApi.setConfigOption({
      sessionId,
      configId: patch.configId,
      value: patch.value,
    })
    if (!isOk(result)) {
      console.warn('[acp-ui] 套用配置偏好失败', patch, result.error)
      continue
    }
    if (result.value.configOptions.length > 0) {
      latest = result.value.configOptions
    }
  }
  return latest
}

function extractV1Capabilities(value: AcpConnectResultWithCodeMode) {
  return {
    logout: value.logoutSupported,
    listSessions: value.listSessionsSupported,
    deleteSession: value.deleteSessionSupported,
    setSessionTitle: value.setSessionTitleSupported,
    archiveSession: value.archiveSessionSupported,
    steering: value.steeringMode,
    compaction: value.compactionSupported,
    compactionInstructions: value.compactionInstructionsSupported,
    fork: value.forkMode,
    rewind: value.rewindSupported,
    quota: value.quotaSupported,
  }
}

export function useAcpSession(workspaceRoot?: string) {
  const setStatus = useAcpUiStore((s) => s.setStatus)
  const setSession = useAcpUiStore((s) => s.setSession)
  const setConfigOptions = useAcpUiStore((s) => s.setConfigOptions)
  const setSessionModes = useAcpUiStore((s) => s.setSessionModes)
  const setAvailableCommands = useAcpUiStore((s) => s.setAvailableCommands)
  const updateCurrentModeId = useAcpUiStore((s) => s.updateCurrentModeId)
  const rememberConfigPreference = useAcpUiStore((s) => s.rememberConfigPreference)
  const applySessionUpdate = useAcpUiStore((s) => s.applySessionUpdate)
  const finishStreaming = useAcpUiStore((s) => s.finishStreaming)
  const appendUserMessage = useAcpUiStore((s) => s.appendUserMessage)
  const appendSystemMessage = useAcpUiStore((s) => s.appendSystemMessage)
  const beginAgentReply = useAcpUiStore((s) => s.beginAgentReply)
  const setPrompting = useAcpUiStore((s) => s.setPrompting)
  const setPromptCapabilities = useAcpUiStore((s) => s.setPromptCapabilities)
  const setCodeModeSupported = useAcpUiStore((s) => s.setCodeModeSupported)
  const setV1Capabilities = useAcpUiStore((s) => s.setV1Capabilities)
  const setPromptMode = useAcpUiStore((s) => s.setPromptMode)
  const clearMessagesInStore = useAcpUiStore((s) => s.clearMessages)
  const sessionId = useAcpUiStore((s) => s.sessionId)
  const prompting = useAcpUiStore((s) => s.prompting)

  const [authOpen, setAuthOpen] = useState(false)
  const [authMethods, setAuthMethods] = useState<AcpAuthMethod[]>([])
  const [authBusy, setAuthBusy] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)
  /** 弹窗内 methods 归属的运行时：completeAuth 前必须与当前选中一致，防止串 runtime */
  const [authRuntimeId, setAuthRuntimeId] = useState<string | null>(null)
  const [authRuntimeCommand, setAuthRuntimeCommand] = useState<string | undefined>(undefined)
  const authRuntimeIdRef = useRef<string | null>(null)
  const updateAuthRuntimeId = useCallback((rid: string | null) => {
    authRuntimeIdRef.current = rid
    setAuthRuntimeId(rid)
    if (rid === null) setAuthRuntimeCommand(undefined)
  }, [])

  /**
   * 按运行时分桶的连接代际：每个运行时独立维护 epoch，
   * 并行连接运行时 B 时绝不误弃运行时 A 的在途握手响应。
   */
  const connectionEpochByRuntimeRef = useRef<Map<string, number>>(new Map())
  const bumpConnectionEpoch = useCallback((runtimeId?: string) => {
    const rid = canonicalRuntimeKey(runtimeId ?? useAcpUiStore.getState().selectedRuntimeId)
    const next = (connectionEpochByRuntimeRef.current.get(rid) ?? 0) + 1
    connectionEpochByRuntimeRef.current.set(rid, next)
    return next
  }, [])
  const isConnectionEpochCurrent = useCallback((runtimeId: string, epoch: number) => {
    const rid = canonicalRuntimeKey(runtimeId)
    return (connectionEpochByRuntimeRef.current.get(rid) ?? 0) === epoch
  }, [])
  // 接收冲刷走应用级宿主（`acp-stream-host`）；各发送/取消/断开路径先冲刷再收尾，
  // 否则尾部 chunk 可能丢失或错序
  const flushBufferedChunks = useCallback((threadId?: string) => {
    flushAcpStreamBuffer(threadId)
  }, [])

  useEffect(() => {
    // 本实例只登记认证弹窗清理回调；仅当弹窗归属的运行时断连时才关闭，
    // 后台其他运行时断连不会误关当前弹窗。
    return registerStreamAuthReset({
      resetAuthUi: (runtimeId) => {
        if (
          runtimeId &&
          authRuntimeIdRef.current !== null &&
          canonicalRuntimeKey(authRuntimeIdRef.current) !== canonicalRuntimeKey(runtimeId)
        ) {
          return
        }
        setAuthOpen(false)
        setAuthMethods([])
        updateAuthRuntimeId(null)
      },
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 应用启动 / 渲染进程重载：从主进程连接池水合存活运行时状态，并按游标重放遗漏的事件日志
  useEffect(() => {
    if (typeof acpApi.getRuntimeStates !== 'function') return
    const scope = appApi.getWindowScopeId()
    if (hydratedWindowScopes.has(scope)) return
    hydratedWindowScopes.add(scope)

    let cancelled = false
    let completed = false
    void (async () => {
      try {
        const res = await acpApi.getRuntimeStates()
        if (cancelled || !isOk(res)) return
        completed = true
        if (res.value.length === 0) return
        useAcpUiStore.getState().hydrateLiveRuntimes(res.value)
        if (typeof acpApi.replaySessionEvents !== 'function') return
        for (const snap of res.value) {
          if (cancelled) return
          const sessionIds = new Set<string>()
          if (snap.sessionId) sessionIds.add(snap.sessionId)
          for (const activeSid of snap.activePromptSessionIds ?? []) {
            if (activeSid) sessionIds.add(activeSid)
          }
          for (const sid of sessionIds) {
            const serverLastSeq = snap.lastSeqBySession?.[sid] ?? 0
            if (serverLastSeq <= 0) continue
            const seenSeq =
              useAcpUiStore.getState().lastSeenSeqBySession[sessionSeqKey(snap.runtimeId, sid)] ?? 0
            if (serverLastSeq <= seenSeq) continue
            const replay = await acpApi.replaySessionEvents({
              runtimeId: snap.runtimeId,
              sessionId: sid,
              sinceSeq: seenSeq,
            })
            if (cancelled) return
            if (isOk(replay) && replay.value.events.length > 0) {
              replayDurableEventsIntoHost(replay.value.events)
            }
          }
        }
      } catch (error) {
        acpDevWarn('hydrate live runtimes failed', error)
      }
    })()

    return () => {
      cancelled = true
      if (!completed) {
        hydratedWindowScopes.delete(scope)
      }
    }
  }, [])

  const finalizeConnected = useCallback(
    async (
      result: AcpConnectReadyResult,
      prefix: string,
      explicitRuntimeId?: string,
      targetThreadId?: string,
      silent = false,
    ) => {
      const rid = canonicalRuntimeKey(
        explicitRuntimeId ?? result.runtimeId ?? useAcpUiStore.getState().selectedRuntimeId,
      )
      setStatus('connected', undefined, undefined, rid)
      // 成功即收掉归属该运行时的认证弹窗
      if (
        authRuntimeIdRef.current === null ||
        canonicalRuntimeKey(authRuntimeIdRef.current) === rid
      ) {
        setAuthOpen(false)
        setAuthMethods([])
        updateAuthRuntimeId(null)
        setAuthError(null)
      }
      const options = result.configOptions ?? []
      acpDevLog('session configOptions', {
        runtimeId: rid,
        options,
      })
      setSession(result.sessionId, options, rid, targetThreadId)
      const extResult = result as AcpConnectResultWithCodeMode
      setSessionModes(extResult.modes ?? null, rid)
      if (Array.isArray(extResult.availableCommands) && extResult.availableCommands.length > 0) {
        setAvailableCommands(extResult.availableCommands, rid)
      }
      if (result.sessionRestored && result.requestedSessionId === result.sessionId && result.recoveredToolOutputs?.length) {
        const outputs = result.recoveredToolOutputs
        const state = useAcpUiStore.getState()
        const resolvedTid = targetThreadId ?? state.activeThreadId
        const thread = state.threads.find((t) => t.id === resolvedTid)
        if (thread) updateOwnedChatThreadMessages(thread, recoverPresentToolMessages(thread.messages, outputs))
      }
      setPromptCapabilities(result.promptCapabilities ?? {}, rid)
      // 原生绑定模式随连接确认写入（缺席=兼容）；断开由 slice 清零
      setPromptMode(result.promptMode ?? 'compatibility', result.promptModeReason, rid)
      // 横杠目录写入内存态（无目录=后续逻辑一律跳过，行为与现状一致）
      try {
        useAcpUiStore.getState().setModelCatalog(rid, result.modelCatalog ?? null)
      } catch {
        // 目录写入失败不阻断连接
      }
      if (!silent) {
        appendSystemMessage(formatAcpConnectedMessage(result, prefix), targetThreadId)
      }

      const applied = await applyStoredConfigPreferences(result.sessionId, rid, options)
      let latest = applied
      // fast 默认关一次：首次连接该运行时若 Agent 默认开且用户从未拨过，关一次并记住；
      // 有存储偏好后永不强改（用户偏好为准）。失败不抛，静默保留 Agent 原值。
      const fastTarget = selectFastDefaultOffTarget(
        applied,
        useAcpUiStore.getState().preferredConfigByRuntime,
        rid,
      )
      if (fastTarget) {
        const offResult = await acpApi.setConfigOption({
          sessionId: result.sessionId,
          configId: fastTarget.configId,
          value: false,
        })
        if (isOk(offResult)) {
          useAcpUiStore.getState().rememberConfigPreference(rid, fastTarget.configId, false)
          if (offResult.value.configOptions.length > 0) {
            latest = offResult.value.configOptions
          }
        } else {
          acpDevWarn('fast 默认关闭失败', { configId: fastTarget.configId, error: offResult.error })
        }
      }
      if (!fastTarget) {
        try {
          const suffix = selectSuffixFastState(latest)
          const cid = suffix?.configId.trim() ?? ''
          const stored = cid ? (useAcpUiStore.getState().preferredConfigByRuntime[rid]?.[cid] ?? null) : '__skip__'
          if (suffix?.checked && cid && (stored == null || stored === '')) {
            const modelOpt = latest.find((o) => o.configId === suffix.configId)
            const currentValue =
              typeof modelOpt?.currentValue === 'string' ? modelOpt.currentValue : null
            const dashOff =
              currentValue && result.modelCatalog && result.modelCatalog.length > 0
                ? pickDashCounterpart(result.modelCatalog, currentValue, {
                    key: 'fast',
                    value: 'false',
                  })
                : null
            if (dashOff) {
              const dashResult = await acpApi.setConfigOption({
                sessionId: result.sessionId,
                configId: suffix.configId,
                value: dashOff,
              })
              if (isOk(dashResult)) {
                useAcpUiStore.getState().rememberConfigPreference(rid, suffix.configId, dashOff)
                if (dashResult.value.configOptions.length > 0) {
                  latest = dashResult.value.configOptions
                }
              } else {
                acpDevWarn('fast 默认关闭失败（dash 候补）', {
                  configId: suffix.configId,
                  error: dashResult.error,
                })
              }
            }
          }
        } catch (error) {
          acpDevWarn('fast 默认关闭异常（dash 候补）', error)
        }
      }
      if (latest !== options) {
        setConfigOptions(latest, rid)
      }

      if (
        result.requestedSessionId &&
        !result.sessionRestored &&
        (result.restoreAttempts?.length ?? 0) > 0
      ) {
        acpDevWarn('session restore fell back to new', {
          requestedSessionId: result.requestedSessionId,
          newSessionId: result.sessionId,
          restoreAttempts: result.restoreAttempts,
          restoreMethod: result.restoreMethod,
        })
      } else {
        acpDevLog('session ready', {
          runtimeId: rid,
          sessionId: result.sessionId,
          sessionRestored: result.sessionRestored,
          restoreMethod: result.restoreMethod,
          requestedSessionId: result.requestedSessionId,
        })
      }
    },
    [
      appendSystemMessage,
      setAvailableCommands,
      setConfigOptions,
      setPromptCapabilities,
      setPromptMode,
      setSession,
      setSessionModes,
      setStatus,
      updateAuthRuntimeId,
    ],
  )

  const connect = useCallback(async (explicitRuntimeId?: string) => {
    const cwd = workspaceRoot?.trim() || undefined
    const runtimeIdToUse = canonicalRuntimeKey(
      explicitRuntimeId || useAcpUiStore.getState().selectedRuntimeId,
    )
    const statusNow = getRuntimeSessionView(useAcpUiStore.getState(), runtimeIdToUse).status
    const targetThread = threadForRuntime(runtimeIdToUse)
    const targetThreadId =
      targetThread?.id ??
      (runtimeIdToUse === canonicalRuntimeKey(useAcpUiStore.getState().selectedRuntimeId)
        ? useAcpUiStore.getState().activeThreadId
        : undefined)

    if (statusNow === 'connecting' || statusNow === 'awaiting_auth') {
      appendSystemMessage('正在连接中，请稍候…', targetThreadId)
      return
    }
    const epoch = bumpConnectionEpoch(runtimeIdToUse)
    setStatus('connecting', undefined, undefined, runtimeIdToUse)
    setAuthError(null)
    const resumeSessionId = activeThreadAgentSessionId(runtimeIdToUse)
    const displayName = resolveAcpRuntimeDisplayName(runtimeIdToUse)
    appendSystemMessage(
      resumeSessionId
        ? `正在连接 ${displayName}（尝试恢复会话 ${resumeSessionId.slice(0, 8)}…）…`
        : `正在连接 ${displayName}${cwd ? '' : '（网页会话）'}…`,
      targetThreadId,
    )
    const result = await acpApi.connect({
      runtimeId: runtimeIdToUse,
      cwd,
      resumeSessionId,
      hasLocalHistory: activeThreadHasLocalHistory(runtimeIdToUse),
      mcpCodeMode: activeMcpCodeMode(),
      generativeUiEnabled: activeGenerativeUiEnabled(),
      antigravityTrustMontreeMcp: useAcpUiStore.getState().antigravityTrustMontreeMcp,
      autoApproveAllTools: useAcpUiStore.getState().autoApproveAllTools,
      recoverToolCallIds: presentRecoveryToolCallIds(targetThread?.messages ?? []),
    })
    // 滞后响应：连接期间同一运行时开启了新连接或已断开，一律丢弃
    if (!isConnectionEpochCurrent(runtimeIdToUse, epoch)) return
    if (!isOk(result)) {
      setStatus('error', result.error.message, result.error.code, runtimeIdToUse)
      reportAppError(result.error)
      appendSystemMessage(`连接失败：${result.error.message}`, targetThreadId)
      return
    }

    setCodeModeSupported(result.value.codeModeSupported === true, runtimeIdToUse)
    setV1Capabilities(extractV1Capabilities(result.value), runtimeIdToUse)
    if (result.value.phase === 'needs_auth') {
      setStatus('awaiting_auth', undefined, undefined, runtimeIdToUse)
      // 仅当目标运行时仍为当前视图时自动弹出认证框，避免后台运行时突然抢弹窗
      if (canonicalRuntimeKey(result.value.runtimeId) === canonicalRuntimeKey(useAcpUiStore.getState().selectedRuntimeId)) {
        setAuthMethods(result.value.authMethods)
        updateAuthRuntimeId(result.value.runtimeId)
        setAuthRuntimeCommand(result.value.runtimeCommand)
        setAuthOpen(true)
      }
      appendSystemMessage('需要认证：请选择登录方式', targetThreadId)
      return
    }

    await finalizeConnected(result.value, '已连接', runtimeIdToUse, targetThreadId)
  }, [
    appendSystemMessage,
    bumpConnectionEpoch,
    finalizeConnected,
    isConnectionEpochCurrent,
    setCodeModeSupported,
    setV1Capabilities,
    setStatus,
    updateAuthRuntimeId,
    workspaceRoot,
  ])

  // 子会话连接请求信令（制卡/测验）：nonce 变化且当前未连/出错时，
  // 走完整 connect（含认证弹窗与 epoch 防线）。认证仍需用户点一下——
  // 这是唯一需要主 UI 出面的环节，子会话自己绝不碰 auth 状态机。
  const connectRequestedAt = useAcpUiStore((s) => s.connectRequestedAt)
  useEffect(() => {
    if (!connectRequestedAt) return
    const statusNow = useAcpUiStore.getState().status
    if (statusNow === 'disconnected' || statusNow === 'error') {
      void connect()
    }
  }, [connectRequestedAt, connect])

  const completeAuth = useCallback(
    async (methodId: string) => {
      const selectedRid = canonicalRuntimeKey(useAcpUiStore.getState().selectedRuntimeId)
      // 弹窗打开后用户可能已切换 Agent：归属不一致则拒绝，避免把旧方式发给新服务端
      if (
        authRuntimeId !== null &&
        canonicalRuntimeKey(authRuntimeId) !== selectedRid
      ) {
        setAuthError('已切换 Agent，该登录方式已过期，请重新连接。')
        return
      }
      const targetRid = authRuntimeId ? canonicalRuntimeKey(authRuntimeId) : selectedRid
      const targetThreadId = useAcpUiStore.getState().activeThreadId
      setAuthBusy(true)
      setAuthError(null)
      const result = await acpApi.authenticate({ methodId, runtimeId: targetRid })
      setAuthBusy(false)
      if (!isOk(result)) {
        setAuthError(result.error.message)
        reportAppError(result.error)
        return
      }
      setAuthOpen(false)
      setAuthMethods([])
      updateAuthRuntimeId(null)
      const typed = result.value as AcpConnectResultWithCodeMode
      setCodeModeSupported(typed.codeModeSupported === true, targetRid)
      setV1Capabilities(extractV1Capabilities(typed), targetRid)
      await finalizeConnected(result.value, '已认证并连接', targetRid, targetThreadId)
    },
    [authRuntimeId, finalizeConnected, setCodeModeSupported, setV1Capabilities, updateAuthRuntimeId],
  )

  const cancelAuth = useCallback(async () => {
    const targetRid = canonicalRuntimeKey(
      authRuntimeIdRef.current ?? useAcpUiStore.getState().selectedRuntimeId,
    )
    bumpConnectionEpoch(targetRid)
    setAuthOpen(false)
    setAuthMethods([])
    updateAuthRuntimeId(null)
    setAuthError(null)
    await acpApi.disconnect({ runtimeId: targetRid })
    setSession(null, undefined, targetRid)
    setStatus('disconnected', undefined, undefined, targetRid)
    appendSystemMessage('已取消认证')
  }, [appendSystemMessage, bumpConnectionEpoch, setSession, setStatus, updateAuthRuntimeId])

  const disconnect = useCallback(
    async (explicitRuntimeId?: string) => {
      const targetRid = canonicalRuntimeKey(
        explicitRuntimeId ?? useAcpUiStore.getState().selectedRuntimeId,
      )
      bumpConnectionEpoch(targetRid)
      const result = await acpApi.disconnect({ runtimeId: targetRid })
      if (!isOk(result)) {
        reportAppError(result.error)
        return
      }
      setSession(null, undefined, targetRid)
      setStatus('disconnected', undefined, undefined, targetRid)
      const state = useAcpUiStore.getState()
      for (const thread of state.threads) {
        if (canonicalRuntimeKey(thread.runtimeId) !== targetRid) continue
        getAcpTurnController(thread.id).invalidateSend()
        flushBufferedChunks(thread.id)
        if (state.promptingByThread[thread.id] || thread.id === state.activeThreadId) {
          finishStreaming(thread.id)
        }
      }
      if (
        authRuntimeIdRef.current === null ||
        canonicalRuntimeKey(authRuntimeIdRef.current) === targetRid
      ) {
        setAuthOpen(false)
        setAuthMethods([])
        updateAuthRuntimeId(null)
      }
      if (targetRid === canonicalRuntimeKey(useAcpUiStore.getState().selectedRuntimeId)) {
        appendSystemMessage('已断开连接（本对话会话 id 已保留，重连时可恢复）')
      }
    },
    [
      appendSystemMessage,
      bumpConnectionEpoch,
      finishStreaming,
      flushBufferedChunks,
      setSession,
      setStatus,
      updateAuthRuntimeId,
    ],
  )

  const disconnectAll = useCallback(async () => {
    const state = useAcpUiStore.getState()
    const runtimeIds = new Set<string>([
      canonicalRuntimeKey(state.selectedRuntimeId),
      ...Object.keys(state.runtimeStates).map((id) => canonicalRuntimeKey(id)),
    ])
    for (const rid of runtimeIds) {
      bumpConnectionEpoch(rid)
    }
    const result = await acpApi.disconnect({ all: true })
    if (!isOk(result)) {
      reportAppError(result.error)
      return
    }
    for (const rid of runtimeIds) {
      setSession(null, undefined, rid)
      setStatus('disconnected', undefined, undefined, rid)
    }
    flushBufferedChunks()
    const latest = useAcpUiStore.getState()
    for (const tid of Object.keys(latest.promptingByThread)) {
      getAcpTurnController(tid).invalidateSend()
      finishStreaming(tid)
    }
    finishStreaming()
    setAuthOpen(false)
    setAuthMethods([])
    updateAuthRuntimeId(null)
    appendSystemMessage('已断开全部后台 Agent 连接（各对话会话 id 已保留，重连时可恢复）')
    toast.message('已断开全部后台 Agent 连接')
  }, [
    appendSystemMessage,
    bumpConnectionEpoch,
    finishStreaming,
    flushBufferedChunks,
    setSession,
    setStatus,
    updateAuthRuntimeId,
  ])

  const logout = useCallback(async () => {
    const targetRid = canonicalRuntimeKey(useAcpUiStore.getState().selectedRuntimeId)
    const result = await acpApi.logout({ runtimeId: targetRid })
    if (!isOk(result)) {
      reportAppError(result.error)
      return
    }
    bumpConnectionEpoch(targetRid)
    setSession(null, undefined, targetRid)
    setStatus('disconnected', undefined, undefined, targetRid)
    const state = useAcpUiStore.getState()
    for (const thread of state.threads) {
      if (canonicalRuntimeKey(thread.runtimeId) !== targetRid) continue
      flushBufferedChunks(thread.id)
      if (state.promptingByThread[thread.id] || thread.id === state.activeThreadId) {
        finishStreaming(thread.id)
      }
    }
    if (
      authRuntimeIdRef.current === null ||
      canonicalRuntimeKey(authRuntimeIdRef.current) === targetRid
    ) {
      setAuthOpen(false)
    }
    appendSystemMessage('已退出当前 Agent 登录，下次连接需重新认证')
    toast.message('已退出 Agent 登录')
  }, [appendSystemMessage, bumpConnectionEpoch, finishStreaming, flushBufferedChunks, setSession, setStatus])

  /**
   * 对齐 Agent 到当前本地线程：
   * - 离线自动连接；
   * - 已连接且会话一致 → 直接复用（零耗时）；
   * - 已连接但需切/建会话 → 默认不杀进程、直走主进程 live 快速通道（不打断后台会话）；
   * - `forceReconnect = true`（如切换工作区 cwd）→ 仅断开当前运行时并按新目录重连，不波及其他运行时。
   */
  const syncAgentSessionToActiveThread = useCallback(async (
    forceReconnect = false,
    options?: { silent?: boolean },
  ): Promise<boolean> => {
    const route = captureAcpTurnIdentity()
    const cwd = workspaceRoot?.trim() || undefined
    const liveRuntimeId = canonicalRuntimeKey(useAcpUiStore.getState().selectedRuntimeId)
    const runtimeView = getRuntimeSessionView(useAcpUiStore.getState(), liveRuntimeId)
    const statusNow = runtimeView.status
    if (statusNow === 'connecting' || statusNow === 'awaiting_auth') {
      acpDevLog('sync skip: status busy', { statusNow, runtimeId: liveRuntimeId })
      return false
    }

    const epoch = bumpConnectionEpoch(liveRuntimeId)
    const targetThreadId = useAcpUiStore.getState().activeThreadId
    const resumeSessionId = activeThreadAgentSessionId(liveRuntimeId)
    const liveSessionId = runtimeView.sessionId?.trim() || undefined
    const alreadyAligned =
      !forceReconnect &&
      statusNow === 'connected' &&
      Boolean(resumeSessionId) &&
      Boolean(liveSessionId) &&
      resumeSessionId === liveSessionId

    if (alreadyAligned) {
      acpDevLog('sync skip: already on target session', { resumeSessionId })
      return true
    }

    const wasOnline = statusNow === 'connected' || statusNow === 'error'
    acpDevLog('sync start', {
      statusNow,
      wasOnline,
      forceReconnect,
      resumeSessionId: resumeSessionId ?? null,
      liveSessionId: liveSessionId ?? null,
      runtimeId: liveRuntimeId,
      cwd: cwd ?? '(sandbox)',
    })

    // 仅在强制冷重连或当前未连时显示连接中；已连走 live 切会话快速通道时保持平滑过渡
    if (!wasOnline || forceReconnect || statusNow === 'error') {
      setStatus('connecting', undefined, undefined, liveRuntimeId)
    }
    setAuthError(null)
    if (!options?.silent) {
      appendSystemMessage(
        resumeSessionId
          ? wasOnline
            ? `正在切换到历史会话 ${resumeSessionId.slice(0, 8)}…`
            : `正在连接并恢复历史会话 ${resumeSessionId.slice(0, 8)}…`
          : wasOnline
            ? '正在为当前对话创建新的 Agent 会话…'
            : `正在连接 ${resolveAcpRuntimeDisplayName(liveRuntimeId)}${cwd ? '' : '（网页会话）'}…`,
        targetThreadId,
      )
    }

    if (wasOnline && forceReconnect) {
      const disconnected = await acpApi.disconnect({ runtimeId: liveRuntimeId })
      if (!isAcpTurnRouteCurrent(route) || !isConnectionEpochCurrent(liveRuntimeId, epoch)) {
        return false
      }
      if (!isOk(disconnected)) {
        acpDevWarn('sync disconnect failed', disconnected.error)
        setStatus('error', disconnected.error.message, disconnected.error.code, liveRuntimeId)
        reportAppError(disconnected.error)
        appendSystemMessage(`切换会话失败：${disconnected.error.message}`, targetThreadId)
        return false
      }
      setSession(null, undefined, liveRuntimeId)
      flushBufferedChunks(targetThreadId)
      finishStreaming(targetThreadId)
      setStatus('connecting', undefined, undefined, liveRuntimeId)
    }

    const result = await acpApi.connect({
      runtimeId: liveRuntimeId,
      cwd,
      resumeSessionId,
      hasLocalHistory: activeThreadHasLocalHistory(liveRuntimeId),
      mcpCodeMode: activeMcpCodeMode(),
      generativeUiEnabled: activeGenerativeUiEnabled(),
      antigravityTrustMontreeMcp: useAcpUiStore.getState().antigravityTrustMontreeMcp,
      autoApproveAllTools: useAcpUiStore.getState().autoApproveAllTools,
      recoverToolCallIds: presentRecoveryToolCallIds(
        useAcpUiStore.getState().threads.find((t) => t.id === targetThreadId)?.messages ?? [],
      ),
    })
    if (!isConnectionEpochCurrent(liveRuntimeId, epoch) || !isAcpTurnRouteCurrent(route)) {
      return false
    }
    if (!isOk(result)) {
      acpDevWarn('sync connect failed', result.error)
      setStatus('error', result.error.message, result.error.code, liveRuntimeId)
      reportAppError(result.error)
      appendSystemMessage(`连接失败：${result.error.message}`, targetThreadId)
      return false
    }

    setCodeModeSupported(result.value.codeModeSupported === true, liveRuntimeId)
    setV1Capabilities(extractV1Capabilities(result.value), liveRuntimeId)
    if (result.value.phase === 'needs_auth') {
      if (canonicalRuntimeKey(result.value.runtimeId) !== canonicalRuntimeKey(useAcpUiStore.getState().selectedRuntimeId)) {
        return false
      }
      acpDevLog('sync needs auth', { methods: result.value.authMethods.length })
      setStatus('awaiting_auth', undefined, undefined, liveRuntimeId)
      setAuthMethods(result.value.authMethods)
      updateAuthRuntimeId(result.value.runtimeId)
      setAuthRuntimeCommand(result.value.runtimeCommand)
      setAuthOpen(true)
      appendSystemMessage('需要认证：请选择登录方式', targetThreadId)
      return false
    }

    const prefix = resumeSessionId
      ? wasOnline
        ? '已切换历史会话'
        : '已连接并恢复历史会话'
      : wasOnline
        ? '已为当前对话新建会话'
        : '已连接'

    await finalizeConnected(result.value, prefix, liveRuntimeId, targetThreadId, options?.silent)
    acpDevLog('sync done', {
      runtimeId: liveRuntimeId,
      sessionId: result.value.sessionId,
      sessionRestored: result.value.sessionRestored,
      restoreAttempts: result.value.restoreAttempts,
    })
    return true
  }, [
    appendSystemMessage,
    bumpConnectionEpoch,
    finalizeConnected,
    finishStreaming,
    flushBufferedChunks,
    isConnectionEpochCurrent,
    setCodeModeSupported,
    setSession,
    setStatus,
    setV1Capabilities,
    updateAuthRuntimeId,
    workspaceRoot,
  ])

  /**
   * 切换 ACP 运行时（后台持久保活）：
   * - 绝不断开旧运行时（旧运行时与运行中任务在主进程连接池中继续保活）；
   * - 若目标运行时已在线且会话已对齐，零耗时即时切换；
   * - 若目标运行时已在线但线程绑定了其他会话，走 live 快速通道复用连接；
   * - 若目标运行时尚未连接，仅按需懒连接目标运行时。
   */
  const switchRuntime = useCallback(
    async (nextRuntimeId: string) => {
      if (!nextRuntimeId) return
      const targetRid = canonicalRuntimeKey(nextRuntimeId)
      const current = canonicalRuntimeKey(useAcpUiStore.getState().selectedRuntimeId)
      if (targetRid === current) {
        if (getRuntimeSessionView(useAcpUiStore.getState(), targetRid).status === 'disconnected') {
          void connect(targetRid)
        }
        return
      }
      useAcpUiStore.getState().setSelectedRuntimeId(targetRid)
      if (typeof acpApi.setActiveRuntime === 'function') {
        void acpApi.setActiveRuntime(targetRid)
      }

      const targetView = getRuntimeSessionView(useAcpUiStore.getState(), targetRid)
      if (targetView.status === 'connected') {
        const resumeSid = activeThreadAgentSessionId(targetRid)
        const liveSid = targetView.sessionId?.trim() || undefined
        if (resumeSid && liveSid && resumeSid !== liveSid) {
          void syncAgentSessionToActiveThread(false)
        }
        return
      }
      if (targetView.status === 'connecting' || targetView.status === 'awaiting_auth') {
        return
      }
      void connect(targetRid)
    },
    [connect, syncAgentSessionToActiveThread],
  )

  // 子会话运行时切换请求信令（目录/制卡/测验）
  const runtimeSwitchRequestedAt = useAcpUiStore((s) => s.runtimeSwitchRequestedAt)
  const requestedRuntimeId = useAcpUiStore((s) => s.requestedRuntimeId)
  useEffect(() => {
    if (!runtimeSwitchRequestedAt || !requestedRuntimeId) return
    void switchRuntime(requestedRuntimeId)
  }, [runtimeSwitchRequestedAt, requestedRuntimeId, switchRuntime])

  /** 打开 / 关闭或切换工作区时，对齐工作区会话并按需重连（沙箱 ↔ 本地目录 ↔ WSL） */
  const cwdKeyRef = useRef<string | undefined>(undefined)
  const cwdReadyRef = useRef(false)
  useEffect(() => {
    const next = workspaceRoot?.trim() || undefined
    if (!cwdReadyRef.current) {
      cwdReadyRef.current = true
      cwdKeyRef.current = next
      useAcpUiStore.getState().switchWorkspace(next)
      return
    }
    if (isSameWorkspace(cwdKeyRef.current, next)) return
    cwdKeyRef.current = next

    // 1. 切换 Store 状态至目标工作区（自动匹配历史会话或创建空白专属会话）
    useAcpUiStore.getState().switchWorkspace(next)

    // 2. 检查是否处于在线状态；若主进程存活连接本就在目标工作区上（如渲染进程重载首帧从 undefined 恢复），直接复用绝不误断重连
    const liveView = getRuntimeSessionView(
      useAcpUiStore.getState(),
      useAcpUiStore.getState().selectedRuntimeId,
    )
    const statusNow = liveView.status
    if (
      statusNow === 'connected' &&
      liveView.workspaceRoot !== undefined &&
      isSameWorkspace(liveView.workspaceRoot ?? undefined, next)
    ) {
      return
    }
    const wasOnline =
      statusNow === 'connected' ||
      statusNow === 'connecting' ||
      statusNow === 'awaiting_auth' ||
      statusNow === 'error'

    if (wasOnline) {
      appendSystemMessage(
        next
          ? `已切换工作区目录至 ${next}，正在对齐 Agent 会话…`
          : '工作区已关闭，正在切换为独立会话…',
      )
      // 强制重连：此时 activeThread 已经切换到目标工作区，
      // syncAgentSessionToActiveThread 会读取目标工作区线程在当前运行时下的 sessionId 进行 resume，或发起 session/new！
      void syncAgentSessionToActiveThread(true)
    } else {
      // 离线状态：Store 已就绪，清空旧 session 引用，等待后续连接
      setSession(null)
    }
  }, [appendSystemMessage, setSession, syncAgentSessionToActiveThread, workspaceRoot])

  const sendPromptRef = useRef<
    (payload: {
      text: string
      prompt: AcpContentBlock[]
      messageAttachments?: AcpMessageAttachment[]
      threadId?: string
    }) => Promise<void>
  >(async () => undefined)
  /** 用户手动点击「停止」或发起打断插队时，暂禁该线程当前收尾回合的自动出队，避免误发队列下一条。 */
  const suppressAutoDrainByThreadRef = useRef<Set<string>>(new Set())

  const sendPrompt = useCallback(
    async (payload: {
      text: string
      prompt: AcpContentBlock[]
      messageAttachments?: AcpMessageAttachment[]
      threadId?: string
    }) => {
      if (!payload.prompt.length) return
      const targetThreadId = payload.threadId ?? useAcpUiStore.getState().activeThreadId
      const isBackgroundThread = Boolean(payload.threadId && payload.threadId !== useAcpUiStore.getState().activeThreadId)
      if (useAcpUiStore.getState().promptingByThread[targetThreadId]) {
        toast.info('上一轮还没结束，请稍候或取消后再发送')
        return
      }
      suppressAutoDrainByThreadRef.current.delete(targetThreadId)
      const initial = captureAcpTurnIdentity(targetThreadId)
      const controller = getAcpTurnController(initial.threadId)
      await controller.send({
        onBusy: () => toast.info('上一轮还没结束，请稍候或取消后再发送'),
        prepare: async () => {
          const currentState = useAcpUiStore.getState()
          const currentSid = isBackgroundThread
            ? captureAcpTurnIdentity(initial.threadId).sessionId
            : currentState.sessionId
          if (!currentSid) {
            if (isBackgroundThread) return null
            acpDevLog('sendPrompt: offline, auto-connect before send')
            const ok = await syncAgentSessionToActiveThread()
            if (!isAcpTurnRouteCurrent(initial)) return null
            if (!ok || !useAcpUiStore.getState().sessionId) {
              appendSystemMessage('自动连接未完成，请完成认证后再发送。', initial.threadId)
              return null
            }
          }
          if (isBackgroundThread ? !isAcpTurnTargetCurrent(initial) : !isAcpTurnRouteCurrent(initial)) return null
          const identity = captureAcpTurnIdentity(initial.threadId)
          if (!identity.sessionId) return null
          const keepIds =
            useAcpUiStore
              .getState()
              .threads.find((t) => t.id === identity.threadId)
              ?.messages.map((m) => m.id) ?? []
          return { identity, sessionId: identity.sessionId, keepIds, includeBootstrap: false }
        },
        isCurrent: (target) => isAcpTurnTargetCurrent(target.identity),
        execute: async (target) => {
          const tid = target.identity.threadId
          const rid = target.identity.runtimeId
          appendUserMessage(payload.text, payload.messageAttachments, tid)
          setPrompting(true, tid)
          beginAgentReply(tid)
          target.keepIds =
            useAcpUiStore
              .getState()
              .threads.find((t) => t.id === tid)
              ?.messages.map((m) => m.id) ?? []
          const runAttempt = async (sessionId: string, reusedPrefix?: AcpContentBlock[]) => {
            target.sessionId = sessionId
            target.includeBootstrap = reusedPrefix ? target.includeBootstrap : shouldSendSessionBootstrap(sessionId)
            if (target.includeBootstrap) {
              markSessionBootstrapPending(sessionId)
            }
            const prefix =
              reusedPrefix ??
              buildMontreePromptPrefix(tid, {
                includeBootstrap: target.includeBootstrap,
                mode: getRuntimeSessionView(useAcpUiStore.getState(), rid).sessionPromptMode,
                generativeUiEnabled: activeGenerativeUiEnabled(),
              })
            try {
              const res = await acpApi.prompt({
                runtimeId: rid,
                sessionId,
                prompt: [...prefix, ...payload.prompt],
              })
              if (isOk(res) && target.includeBootstrap) {
                markSessionBootstrapSent(sessionId)
              }
              return { res, prefix }
            } finally {
              if (target.includeBootstrap) {
                clearSessionBootstrapPending(sessionId)
              }
            }
          }

          const firstSessionId = target.sessionId
          const first = await runAttempt(firstSessionId)
          if (
            !isOk(first.res) &&
            first.res.error.code === 'ACP_NOT_CONNECTED' &&
            isAcpTurnRouteCurrent(target.identity)
          ) {
            acpDevLog('sendPrompt: ACP_NOT_CONNECTED, attempting one-shot auto-reconnect')
            const reconnected = await runWithAcpTurnReconnect(tid, async () => {
              setStatus('disconnected', undefined, undefined, rid)
              useAcpUiStore.getState().setSession(null, undefined, rid)
              return syncAgentSessionToActiveThread(true, { silent: true })
            })
            const nextSessionId = getRuntimeSessionView(useAcpUiStore.getState(), rid).sessionId
            if (reconnected && nextSessionId && isAcpTurnRouteCurrent(target.identity)) {
              target.identity = captureAcpTurnIdentity(tid)
              const retry = await runAttempt(
                nextSessionId,
                nextSessionId === firstSessionId ? first.prefix : undefined,
              )
              return retry.res
            }
          }
          return first.res
        },
        onResult: (target, result) => {
          const tid = target.identity.threadId
          if (isOk(result) && target.includeBootstrap) markSessionBootstrapSent(target.sessionId)
          flushBufferedChunks(tid)
          if (isOk(result) && result.value.stopReason === 'cancelled') {
            useAcpUiStore.getState().cancelActiveTools(tid)
          }
          finishStreaming(tid)
          if (!isOk(result)) {
            if (result.error.code === 'ACP_NOT_CONNECTED') {
              const rid = target.identity.runtimeId
              const curStatus = getRuntimeSessionView(useAcpUiStore.getState(), rid).status
              if (curStatus !== 'awaiting_auth' && curStatus !== 'error') {
                setStatus('disconnected', undefined, undefined, rid)
              }
              useAcpUiStore.getState().setSession(null, undefined, rid)
            }
            reportAppError(result.error)
            useAcpUiStore.getState().rollbackFailedTurn(target.keepIds, tid)
            appendSystemMessage('发送失败：' + result.error.message, tid)
          } else if (result.value.stopReason && result.value.stopReason !== 'end_turn') {
            const reason = result.value.stopReason
            const rid = target.identity.runtimeId
            if (reason === 'max_tokens') {
              appendSystemMessage('回答因达到最大输出长度而截断，可点击上方「继续生成」接续。', tid)
              useAcpUiStore.getState().setProviderNotice(
                {
                  kind: 'warning',
                  message: '本轮输出达到 token 上限已截断',
                  action: { kind: 'continue', label: '继续生成' },
                  receivedAt: Date.now(),
                },
                rid,
              )
            } else if (reason === 'max_turn_requests') {
              appendSystemMessage('本轮已达到单次最大工具调用步数上限，可点击「继续生成」接续执行。', tid)
              useAcpUiStore.getState().setProviderNotice(
                {
                  kind: 'warning',
                  message: '已达到本轮最大连续步骤上限',
                  action: { kind: 'continue', label: '继续生成' },
                  receivedAt: Date.now(),
                },
                rid,
              )
            } else if (reason === 'refusal') {
              appendSystemMessage('Agent 拒绝了该请求（安全或策略限制）。', tid)
              useAcpUiStore.getState().setProviderNotice(
                {
                  kind: 'warning',
                  message: 'Agent 因安全或策略限制拒绝了该请求',
                  receivedAt: Date.now(),
                },
                rid,
              )
            } else if (reason === 'cancelled') {
              appendSystemMessage('回合已取消', tid)
            } else {
              appendSystemMessage('回合结束：' + reason, tid)
            }
          }
          // 回合自然结束（非取消、非拒绝、非失败且未被手动停止抑制）时，按 FIFO 自动发出队列下一条
          const allowAutoDrain =
            isOk(result) &&
            result.value.stopReason !== 'cancelled' &&
            result.value.stopReason !== 'refusal' &&
            !suppressAutoDrainByThreadRef.current.has(tid) &&
            isAcpTurnTargetCurrent(target.identity)
          if (allowAutoDrain) {
            const storeNow = useAcpUiStore.getState()
            const runtimeStatus = getRuntimeSessionView(storeNow, target.identity.runtimeId).status
            if (runtimeStatus === 'connected' && (storeNow.queuedPromptsByThread[tid]?.length ?? 0) > 0) {
              const next = storeNow.shiftQueuedPrompt(tid)
              if (next) {
                queueMicrotask(() => {
                  void sendPromptRef.current({
                    text: next.text,
                    prompt: next.prompt,
                    messageAttachments: next.messageAttachments,
                    threadId: tid,
                  })
                })
              }
            }
          }
        },
        onError: (target, error) => {
          if (target ? !isAcpTurnTargetCurrent(target.identity) : !isAcpTurnRouteCurrent(initial)) {
            return
          }
          const tid = target?.identity.threadId ?? initial.threadId
          if (target) {
            flushBufferedChunks(tid)
            finishStreaming(tid)
            useAcpUiStore.getState().rollbackFailedTurn(target.keepIds, tid)
          } else {
            setStatus(
              'error',
              error instanceof Error ? error.message : String(error),
              'UNKNOWN',
              initial.runtimeId,
            )
          }
          reportUnknownError(error)
          appendSystemMessage('发送失败：' + (error instanceof Error ? error.message : String(error)), tid)
        },
      })
    },
    [appendSystemMessage, appendUserMessage, beginAgentReply, finishStreaming, setPrompting, setStatus, syncAgentSessionToActiveThread, flushBufferedChunks],
  )

  sendPromptRef.current = sendPrompt

  /** 清空时间线等于重新开场：turn-context、待发队列与渲染速览计数一并归零 */
  const clearMessages = useCallback(() => {
    const tid = useAcpUiStore.getState().activeThreadId
    resetTurnContextTracker(tid)
    resetRenderHintRefresh(tid)
    useAcpUiStore.getState().clearQueuedPrompts(tid)
    clearMessagesInStore()
  }, [clearMessagesInStore])

  const cancel = useCallback(async () => {
    const identity = captureAcpTurnIdentity()
    if (!identity.sessionId) return
    suppressAutoDrainByThreadRef.current.add(identity.threadId)
    const controller = getAcpTurnController(identity.threadId)
    await controller.cancel({
      prepare: () => identity,
      isCurrent: isAcpTurnIdentityCurrent,
      execute: (target) => acpApi.cancel({ runtimeId: target.runtimeId, sessionId: target.sessionId! }),
      onResult: (target, result) => {
        if (!isOk(result)) {
          reportAppError(result.error)
          return
        }
        controller.invalidateSend()
        useAcpUiStore.getState().clearPendingPermission(undefined, { threadId: target.threadId })
        useAcpUiStore.getState().cancelActiveTools(target.threadId)
        flushBufferedChunks(target.threadId)
        finishStreaming(target.threadId)
      },
      onError: (_target, error) => reportUnknownError(error),
    })
  }, [finishStreaming, flushBufferedChunks])

  const setModel = useCallback(
    async (configId: string, value: string | boolean): Promise<boolean> => {
      const state = useAcpUiStore.getState()
      const sid = state.sessionId
      if (!sid) return false
      const runtimeId = canonicalRuntimeKey(state.selectedRuntimeId)
      const result = await acpApi.setConfigOption({ runtimeId, sessionId: sid, configId, value })
      // 报错收敛：失败只返回 false，由面板调用方弹一个 toast；此处不写全局 toast、不写时间线
      if (!isOk(result)) {
        return false
      }
      rememberConfigPreference(runtimeId, configId, value)
      if (result.value.configOptions.length > 0) {
        setConfigOptions(result.value.configOptions, runtimeId)
      }
      return true
    },
    [rememberConfigPreference, setConfigOptions],
  )

  const setSessionMode = useCallback(
    async (modeId: string): Promise<boolean> => {
      const state = useAcpUiStore.getState()
      const sid = state.sessionId
      if (!sid) return false
      const runtimeId = canonicalRuntimeKey(state.selectedRuntimeId)
      const result = await acpApi.setSessionMode({ sessionId: sid, modeId, runtimeId })
      if (!isOk(result)) {
        return false
      }
      updateCurrentModeId(modeId, runtimeId)
      return true
    },
    [updateCurrentModeId],
  )

  const steerPrompt = useCallback(
    async (payload: {
      text: string
      prompt: AcpContentBlock[]
      messageAttachments?: AcpMessageAttachment[]
    }): Promise<boolean> => {
      const state = useAcpUiStore.getState()
      const sid = state.sessionId
      const threadId = state.activeThreadId
      const runtimeId = canonicalRuntimeKey(state.selectedRuntimeId)
      if (!sid || state.status !== 'connected') {
        toast.error('请先连接 Agent')
        return false
      }
      if (!state.prompting) {
        toast.error('当前没有进行中的回答，无需中途引导')
        return false
      }
      // 不支持原生 session/steer RPC 的运行时（steeringMode === 'queue'，如 Antigravity / OpenCode / Gemini）：
      // 自动取消当前回合后立即发出该消息，提供跨运行时一致的「插队」体验。
      if (state.steeringMode !== 'inject') {
        suppressAutoDrainByThreadRef.current.add(threadId)
        await cancel()
        const after = useAcpUiStore.getState()
        if (after.status !== 'connected' || after.activeThreadId !== threadId || after.promptingByThread[threadId]) {
          return false
        }
        toast.success('已打断当前回合并立即插队发送')
        void sendPromptRef.current({
          text: payload.text,
          prompt: payload.prompt,
          messageAttachments: payload.messageAttachments,
          threadId,
        })
        return true
      }
      const result = await acpApi.steerSession({ sessionId: sid, prompt: payload.prompt, runtimeId })
      if (!isOk(result)) {
        toast.error(result.error.message)
        return false
      }
      const current = useAcpUiStore.getState()
      if (current.status === 'connected' && current.sessionId === sid && current.activeThreadId === threadId) {
        const preview = payload.text.trim()
        current.setProviderNotice(
          {
            kind: 'info',
            message: preview ? `已注入中途引导：${preview}` : '已发送补充指令',
            receivedAt: Date.now(),
          },
          runtimeId,
        )
      }
      toast.success('已注入补充引导')
      return true
    },
    [cancel],
  )

  const queuePrompt = useCallback(
    (payload: {
      text: string
      prompt: AcpContentBlock[]
      messageAttachments?: AcpMessageAttachment[]
    }): boolean => {
      if (!payload.prompt.length) return false
      const state = useAcpUiStore.getState()
      if (state.status !== 'connected' || !state.sessionId) {
        toast.error('请先连接 Agent')
        return false
      }
      state.enqueuePrompt(
        {
          text: payload.text,
          prompt: payload.prompt,
          messageAttachments: payload.messageAttachments ?? [],
        },
        state.activeThreadId,
      )
      return true
    },
    [],
  )

  /** 排队后再插队：将队列中指定消息摘出并立即插队（回复中走 steerPrompt，暂停/空闲时直接发送）；失败则放回队首。 */
  const promoteQueuedPrompt = useCallback(
    async (queuedId: string): Promise<boolean> => {
      const state = useAcpUiStore.getState()
      const threadId = state.activeThreadId
      const item = state.removeQueuedPrompt(queuedId, threadId)
      if (!item) return false
      if (state.prompting) {
        const ok = await steerPrompt({
          text: item.text,
          prompt: item.prompt,
          messageAttachments: item.messageAttachments,
        })
        if (!ok) {
          useAcpUiStore.getState().prependQueuedPrompt(item, threadId)
        }
        return ok
      }
      if (state.status !== 'connected' || !state.sessionId) {
        useAcpUiStore.getState().prependQueuedPrompt(item, threadId)
        toast.error('请先连接 Agent')
        return false
      }
      void sendPromptRef.current({
        text: item.text,
        prompt: item.prompt,
        messageAttachments: item.messageAttachments,
        threadId,
      })
      return true
    },
    [steerPrompt],
  )

  const compactSession = useCallback(
    async (instructions?: string): Promise<boolean> => {
      const state = useAcpUiStore.getState()
      const sid = state.sessionId
      const threadId = state.activeThreadId
      const runtimeId = canonicalRuntimeKey(state.selectedRuntimeId)
      if (!sid || state.status !== 'connected' || state.prompting) return false
      const result = await acpApi.compactSession({ sessionId: sid, instructions, runtimeId })
      if (!isOk(result)) {
        toast.error(result.error.message)
        return false
      }
      appendSystemMessage('已完成会话上下文压缩', threadId)
      toast.success('已完成上下文压缩')
      return true
    },
    [appendSystemMessage],
  )

  const forkSession = useCallback(
    async (options?: { upToMessageId?: string }): Promise<boolean> => {
      const state = useAcpUiStore.getState()
      const sid = state.sessionId
      const runtimeId = canonicalRuntimeKey(state.selectedRuntimeId)
      if (!sid || state.status !== 'connected' || state.prompting) return false
      const upToMessageId = options?.upToMessageId
      const result = await acpApi.forkSession({
        sessionId: sid,
        cwd: workspaceRoot,
        runtimeId,
        ...(upToMessageId ? { upToMessageId } : {}),
      })
      if (!isOk(result)) {
        toast.error(result.error.message)
        return false
      }
      state.forkActiveThread(result.value.sessionId, result.value.configOptions, upToMessageId)
      appendSystemMessage(upToMessageId ? '已从所选消息创建分支对话' : '已从当前会话创建分支对话')
      toast.success('已创建分支对话')
      return true
    },
    [appendSystemMessage, workspaceRoot],
  )

  const rewindSession = useCallback(
    async (
      options: number | { numTurns?: number; userMessageId?: string } = 1,
    ): Promise<boolean> => {
      const state = useAcpUiStore.getState()
      const sid = state.sessionId
      const threadId = state.activeThreadId
      const runtimeId = canonicalRuntimeKey(state.selectedRuntimeId)
      if (!sid || state.status !== 'connected' || state.prompting) return false
      const numTurns = typeof options === 'number' ? options : options.numTurns
      const userMessageId = typeof options === 'number' ? undefined : options.userMessageId
      const result = await acpApi.rewindSession({
        sessionId: sid,
        runtimeId,
        ...(numTurns !== undefined ? { numTurns } : {}),
        ...(userMessageId ? { userMessageId } : {}),
      })
      if (!isOk(result)) {
        toast.error(result.error.message)
        return false
      }
      appendSystemMessage(
        userMessageId || (numTurns && numTurns > 1)
          ? `已回退 ${numTurns ?? 1} 轮会话与文件改动`
          : '已回退上一轮会话与文件改动',
        threadId,
      )
      toast.success('已完成会话回退')
      return true
    },
    [appendSystemMessage],
  )

  const openSubagentSession = useCallback(
    async (subagentSessionId: string, label?: string): Promise<boolean> => {
      const sid = subagentSessionId.trim()
      if (!sid) return false
      const state = useAcpUiStore.getState()
      const rid = canonicalRuntimeKey(state.selectedRuntimeId)
      const existing = state.threads.find(
        (t) => threadAgentSessionForRuntime(t, rid) === sid,
      )
      if (existing) {
        state.switchThread(existing.id)
      } else {
        const threadId = state.createThread(workspaceRoot, rid)
        useAcpUiStore.setState((s) => ({
          threads: s.threads.map((t) =>
            t.id === threadId
              ? {
                  ...t,
                  title: label?.trim() ? `子代理 · ${label.trim()}` : `子代理 ${sid.slice(0, 8)}`,
                  agentSessionIds: {
                    ...(t.agentSessionIds ?? {}),
                    [rid]: sid,
                  },
                }
              : t,
          ),
        }))
      }
      return syncAgentSessionToActiveThread()
    },
    [syncAgentSessionToActiveThread, workspaceRoot],
  )

  const activeThreadId = useAcpUiStore((s) => s.activeThreadId)
  // B3：重连或历史加载后若仍存在未富集的已完成 present/render_ui 工具调用，向主进程按窗口恢复一次。
  const recoverySignature = useAcpUiStore((s) => {
    const thread = s.threads.find((t) => t.id === s.activeThreadId)
    if (!thread) return ''
    const ids = new Set(presentRecoveryToolCallIds(thread.messages))
    if (ids.size === 0) return ''
    return thread.messages
      .filter((m) => m.role === 'tool' && m.toolCallId && ids.has(m.toolCallId))
      .map((m) => `${m.toolCallId}:${m.toolContentText?.length ?? 0}`)
      .join('|')
  })
  const attemptedPresentRecoveryRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    if (!recoverySignature) return
    const state = useAcpUiStore.getState()
    const thread = state.threads.find((t) => t.id === state.activeThreadId)
    if (!thread) return

    const ids = new Set(presentRecoveryToolCallIds(thread.messages))
    const candidates = thread.messages
      .filter((m) => m.role === 'tool' && m.toolCallId && ids.has(m.toolCallId))
      .filter((m) => !attemptedPresentRecoveryRef.current.has(`${thread.id}:${m.toolCallId}:${m.toolContentText?.length ?? 0}`))

    if (candidates.length === 0) return

    for (const m of candidates) {
      attemptedPresentRecoveryRef.current.add(`${thread.id}:${m.toolCallId}:${m.toolContentText?.length ?? 0}`)
    }

    let cancelled = false
    const targetThreadId = thread.id
    const items = candidates.map((m) => ({
      toolCallId: m.toolCallId!,
      ...(m.toolContentText ? { contentText: m.toolContentText } : {}),
      ...(m.toolTitle ? { title: m.toolTitle } : {}),
    }))

    void acpApi.recoverPresentOutputs(items).then((res) => {
      if (cancelled || !isOk(res) || res.value.length === 0) return
      const freshThread = useAcpUiStore.getState().threads.find((t) => t.id === targetThreadId)
      if (!freshThread) return
      updateOwnedChatThreadMessages(freshThread, recoverPresentToolMessages(freshThread.messages, res.value))
    })

    return () => {
      cancelled = true
    }
  }, [activeThreadId, recoverySignature])

  return {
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
    sessionId,
    prompting,
    authOpen,
    authMethods,
    authRuntimeCommand,
    authBusy,
    authError,
    completeAuth,
    cancelAuth,
  }
}
