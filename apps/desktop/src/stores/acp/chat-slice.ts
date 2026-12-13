import type { StateCreator } from 'zustand'
import { isSameWorkspace } from '@montree/contracts'
import { DEFAULT_ACP_RUNTIME_ID, type AcpConfigOption } from '@yitom/contracts'
import type { AcpChatMessage } from '@/stores/acp-chat-types'
import type { AcpMessageAttachment } from '@/lib/agent/acp-composer'
import { finalizeFeedMessages } from '@yitom/chat-core'
import {
  enrichReaderToolMessage,
  finalizeReaderMessages,
  isProposeMarkToolTitle,
  resolveMarkProposalOnMessages,
  selectChapterMarkPlanOnMessages,
} from '@/lib/agent/reader-chat'
import { classifyAcpUpdate } from '@/lib/agent/acp-update-adapter'
import { pruneBlankThreads } from '@/lib/agent/acp-thread-prune'
import { acpDevLog } from '@/lib/agent/acp-dev-log'
import { emitThreadLifecycle } from '@/lib/agent/thread-lifecycle'
import {
  clearOwnedCardUiContext,
  dispatchOwnedChatEvent,
  reconcileOwnedChatThreadMetadata,
  updateOwnedChatThreadMessages,
  ensureOwnedChatThread,
  findOwnedChatThread,
} from '@/lib/agent/chat-session-authority'
import { getOwnedChatSessionStore } from '@/lib/agent/chat-session-owner'
import {
  hasReplayScaffoldingMarkers,
  stripReplayScaffolding,
} from '@/lib/agent/context/strip-replay-scaffolding'
import { collectStoreFallbackProposal } from '@/lib/agent/promote-mark-proposals'
import type { MarkProposalStatus } from '@montree/annotations'
import type { AcpAvailableCommandItem } from '../../../contracts/acp'
import {
  MAX_THREADS,
  canonicalRuntimeKey,
  createEmptyRuntimeSessionView,
  getRuntimeSessionView,
  projectRuntimeView,
  type AcpChatThread,
  type AcpRuntimeSessionView,
  type AcpUiStore,
} from './acp-types'
import {
  attachPendingMarkProposals,
  collectRunningThreadIds,
  createEmptyThread,
  newId,
  patchActiveThread,
  patchThreadById,
  resolvePendingPermissionForView,
  titleFromMessages,
} from './chat-helpers'
import { buildPermissionProjections } from './permission-slice'

function parseIncomingConfigOptions(raw: unknown): AcpConfigOption[] {
  if (!Array.isArray(raw)) return []
  const result: AcpConfigOption[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const configId =
      typeof rec.configId === 'string' && rec.configId.trim()
        ? rec.configId.trim()
        : typeof rec.id === 'string' && rec.id.trim()
          ? rec.id.trim()
          : ''
    if (!configId) continue
    const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : configId
    const type: AcpConfigOption['type'] = rec.type === 'boolean' ? 'boolean' : 'select'
    const currentValue =
      typeof rec.currentValue === 'string' || typeof rec.currentValue === 'boolean'
        ? rec.currentValue
        : undefined
    const category = typeof rec.category === 'string' ? rec.category : undefined
    const description = typeof rec.description === 'string' ? rec.description : undefined
    const options = Array.isArray(rec.options)
      ? (rec.options as AcpConfigOption['options'])
      : undefined
    result.push({
      configId,
      name,
      type,
      ...(category !== undefined ? { category } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(currentValue !== undefined ? { currentValue } : {}),
      ...(options !== undefined ? { options } : {}),
    })
  }
  return result
}

function freezeLightMessages(thread: AcpChatThread): AcpChatMessage[] {
  return dispatchOwnedChatEvent(thread, { type: 'freeze-light' }).messages
}

export interface ChatScrollState {
  scrollTop: number
  pinned: boolean
  windowStart?: number | null
  windowCount?: number
}

export interface ChatSlice {
  threads: AcpChatThread[]
  activeThreadId: string
  historyOpen: boolean
  pendingMarkProposalSnapshotContents: string[]
  /**
   * cursor load 回放清洗中的跨 chunk 悬垂缓冲（不持久化）：
   * user chunk 以未闭合脚手架 opening 结尾时，暂缓渲染、把原文暂存此处，
   * 与下一 user chunk 拼接后再洗；定居收尾 / 切线程 / 清空时落定或丢弃。
   */
  pendingReplayUserText: { threadId: string; raw: string } | null
  /** 活动线程包 feed 的回合冻结状态兼容投影，通用生命周期由包归约。 */
  turnSettled: boolean
  /** 各线程的聊天滚动记忆（scrollTop + 是否贴底），悬浮/侧栏共用，关闭重开原位恢复 */
  chatScrollByThread: Record<string, ChatScrollState>

  setHistoryOpen: (open: boolean) => void
  appendUserMessage: (
    text: string,
    attachments?: AcpMessageAttachment[],
    threadId?: string,
  ) => void
  appendSystemMessage: (text: string, threadId?: string) => void
  beginAgentReply: (threadId?: string) => void
  clearMessages: () => void
  finishStreaming: (threadId?: string) => void
  freezeSettledStreaming: (threadId?: string) => void
  /**
   * 用户/服务端确认取消后调用：把仍在进行的工具调用显式标 cancelled。
   * 与收尾冻结配合——取消走 cancelled，未获知结果的残留走展示层“状态未知”。
   */
  cancelActiveTools: (threadId?: string) => void
  /**
   * 失败回合回滚：prompt 返回失败后，删掉本回合新增的 agent/thought 文本
   * （如额度/网络失败前流进来的错误正文不再以正常气泡残留），工具记录保留。
   * 由发送方传入回合开始时的已有消息 id 快照（id 锚定，不用墙钟）。
   */
  rollbackFailedTurn: (keepIds: string[], threadId?: string) => void
  attachMarkProposalsFromSnapshot: (content: string) => void
  resolveMarkProposal: (proposalId: string, status: Exclude<MarkProposalStatus, 'pending'>) => void
  selectChapterMarkPlan: (entryId: string) => void
  createThread: (workspaceRoot?: string | null, runtimeId?: string) => string
  forkActiveThread: (
    forkedSessionId: string,
    configOptions?: AcpConfigOption[],
    upToMessageId?: string,
  ) => string
  setThreadCodeMode: (threadId: string, enabled: boolean) => void
  switchThread: (threadId: string) => void
  switchWorkspace: (workspaceRoot?: string) => string
  deleteThread: (threadId: string) => void
  renameThread: (threadId: string, title: string) => void
  applySessionUpdate: (
    update: Record<string, unknown>,
    target?: { threadId?: string; runtimeId?: string },
  ) => void
  setChatScroll: (threadId: string, scroll: ChatScrollState) => void
}

export const initialThread = createEmptyThread()

type ReplayUserOutcome =
  | { kind: 'defer'; pending: { threadId: string; raw: string } }
  | { kind: 'drop' }
  | { kind: 'append'; text: string }

/**
 * user-chunk 回放清洗门限（cursor load 把发过的内容重播为 user chunks 的第二道网）。
 *
 * - 正常用户输入走 `appendUserMessage`，从不到这里；到这里的 user chunk 本就可疑。
 * - 定居/回放语境（`prompting === false`，load 回放只发生在此）或文本含我方标记时清洗；
 * - prompt 回合内（`prompting === true`）且无标记的 chunk 原样返回，零影响；
 * - 有同线程悬垂缓存时一律拼接原文续接再洗（无论 prompting，以保跨 chunk 完整）；
 * - 用户原文粘贴标记串的极端情况随定居门限走，不单独处理。
 */
function consumeReplayUserChunk(
  state: Pick<AcpUiStore, 'activeThreadId' | 'prompting' | 'promptingByThread' | 'pendingReplayUserText'>,
  chunk: string,
  targetThreadId?: string,
): ReplayUserOutcome {
  const threadId = targetThreadId ?? state.activeThreadId
  const pending = state.pendingReplayUserText
  const continuing = pending !== null && pending.threadId === threadId
  const isPrompting =
    threadId === state.activeThreadId
      ? state.prompting
      : Boolean(state.promptingByThread[threadId])
  if (!continuing && isPrompting && !hasReplayScaffoldingMarkers(chunk)) {
    return { kind: 'append', text: chunk }
  }
  const candidate = continuing && pending ? pending.raw + chunk : chunk
  const stripped = stripReplayScaffolding(candidate)
  if (stripped.dangling) {
    return { kind: 'defer', pending: { threadId, raw: candidate } }
  }
  if (!stripped.text) return { kind: 'drop' }
  return { kind: 'append', text: stripped.text }
}

/** 悬垂落定：把缓存原文强制清洗一次后作为 streaming 用户消息追加（保到达顺序） */
function appendFlushedReplayUserText(t: AcpChatThread, raw: string): AcpChatThread {
  const cleaned = stripReplayScaffolding(raw).text
  if (!cleaned) return t
  const messages: AcpChatMessage[] = [
    ...t.messages,
    {
      id: newId('user'),
      role: 'user' as const,
      text: cleaned,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      streaming: true,
    },
  ]
  return {
    ...t,
    messages,
    title: t.title === '新对话' ? titleFromMessages(messages) : t.title,
    updatedAt: Date.now(),
  }
}

export const createChatSlice: StateCreator<
  AcpUiStore,
  [],
  [],
  ChatSlice
> = (set, get) => ({
  threads: [initialThread],
  activeThreadId: initialThread.id,
  currentWorkspaceRoot: undefined,
  historyOpen: false,
  pendingMarkProposalSnapshotContents: [],
  pendingReplayUserText: null,
  chatScrollByThread: {},
  turnSettled: false,

  setChatScroll: (threadId, scroll) =>
    set((s) => ({
      chatScrollByThread: { ...s.chatScrollByThread, [threadId]: scroll },
    })),

  setHistoryOpen: (open) => set({ historyOpen: open }),

  appendUserMessage: (text, attachments, threadId) => {
    set((s) => ({
      pendingMarkProposalSnapshotContents: [],
      // 本地新输入 supersede 未落定的回放悬垂（load 半截时用户直接说话）
      pendingReplayUserText: null,
      ...patchThreadById(s, threadId, (t) => {
        const feed = dispatchOwnedChatEvent(t, { type: 'user-append', text, attachments })
        const messages = feed.messages
        return {
          ...t,
          messages,
          title: t.title === '新对话' ? titleFromMessages(messages) : t.title,
          updatedAt: Date.now(),
        }
      }),
    }))
  },

  appendSystemMessage: (text, threadId) => {
    set((s) =>
      patchThreadById(s, threadId, (t) => {
        const feed = dispatchOwnedChatEvent(t, { type: 'system-append', text })
        return { ...t, messages: feed.messages, updatedAt: Date.now() }
      }),
    )
  },

  beginAgentReply: (threadId) => {
    set((s) => {
      const targetId = threadId ?? s.activeThreadId
      const targetThread = s.threads.find((t) => t.id === targetId)
      const targetRid = canonicalRuntimeKey(targetThread?.runtimeId ?? s.selectedRuntimeId)
      const selectedRid = canonicalRuntimeKey(s.selectedRuntimeId)
      const patched = patchThreadById(s, threadId, (t) => {
        // 新回合边界先冻结上一回合可能漏掉的 streaming 残留，避免它让后续
        // 工作记录一直显示「工作中」；只处理最新 user 之前的消息，绝不误冻当前回合。
        const lastUserIndex = t.messages.findLastIndex((message) => message.role === 'user')
        if (lastUserIndex >= 0 && t.messages.some((message, index) => index < lastUserIndex && message.streaming)) {
          dispatchOwnedChatEvent(t, { type: 'freeze-light' })
        }
        const feed = dispatchOwnedChatEvent(t, { type: 'begin-reply' })
        if (feed.messages === t.messages) return t
        return { ...t, messages: feed.messages, updatedAt: Date.now() }
      })
      const prevView = getRuntimeSessionView(s, targetRid)
      const nextSubagents = prevView.activeSubagents.filter(
        (item) => item.state === 'running' || item.state === 'requires_action',
      )
      const nextView = { ...prevView, activeSubagents: nextSubagents }
      const runtimeStates = { ...s.runtimeStates, [targetRid]: nextView }
      // 新回合开场：迟到标记清零，清除上一轮已完结子代理气泡，后续 chunk 正常点亮流式
      return {
        ...patched,
        runtimeStates,
        ...(targetId === s.activeThreadId ? { turnSettled: false } : {}),
        ...(targetRid === selectedRid ? { activeSubagents: nextSubagents } : {}),
      }
    })
  },

  clearMessages: () => {
    emitThreadLifecycle({ kind: 'clear', threadId: get().activeThreadId })
    set((s) => {
      const selectedRid = canonicalRuntimeKey(s.selectedRuntimeId)
      const prevView = getRuntimeSessionView(s, selectedRid)
      const nextView = {
        ...prevView,
        providerNotice: null,
        compactionState: null,
        activeSubagents: [],
        threadGoal: null,
      }
      return {
        pendingMarkProposalSnapshotContents: [],
        pendingReplayUserText: null,
        turnSettled: false,
        runtimeStates: { ...s.runtimeStates, [selectedRid]: nextView },
        providerNotice: null,
        compactionState: null,
        activeSubagents: [],
        threadGoal: null,
        ...patchActiveThread(s, (t) => {
          const next = { ...t, messages: [] as AcpChatMessage[], title: '新对话', updatedAt: Date.now() }
          updateOwnedChatThreadMessages(next, next.messages, false)
          clearOwnedCardUiContext(next.id)
          return next
        }),
      }
    })
  },

  finishStreaming: (threadId) => {
    set((s) => {
      const targetId = threadId ?? s.activeThreadId
      const nextPromptingByThread = { ...s.promptingByThread }
      delete nextPromptingByThread[targetId]
      const isTargetActive = targetId === s.activeThreadId
      return {
        promptingByThread: nextPromptingByThread,
        ...(isTargetActive ? { prompting: false, turnSettled: true } : {}),
        ...patchThreadById(s, threadId, (t) => {
          const proposalFallback = collectStoreFallbackProposal(t.messages)
          const feed = dispatchOwnedChatEvent(t, { type: 'finish-turn', meta: { proposalFallback } })
          return { ...t, messages: feed.messages, updatedAt: Date.now() }
        }),
      }
    })
  },

  // 定居收尾：复用 finishStreaming 的冻结语义，但不碰 prompting。
  // load 恢复时 prompting 本就 false（断言式保持：prompt 回合的收尾仍走 finishStreaming）。
  freezeSettledStreaming: (threadId) => {
    set((s) => {
      return {
        ...patchThreadById(s, threadId, (t) => {
          const proposalFallback = collectStoreFallbackProposal(t.messages)
          const feed = dispatchOwnedChatEvent(t, { type: 'finish-turn', meta: { proposalFallback }, settle: false })
          return { ...t, messages: feed.messages, updatedAt: Date.now() }
        }),
      }
    })
  },

  cancelActiveTools: (threadId) => {
    const targetId = threadId ?? get().activeThreadId
    emitThreadLifecycle({ kind: 'cancel', threadId: targetId })
    set((s) =>
      patchThreadById(s, threadId, (t) => {
        const feed = dispatchOwnedChatEvent(t, { type: 'cancel-tools' })
        const now = Date.now()
        let changed = false
        const messages = feed.messages.map((m, i) => {
          if (m !== t.messages[i]) {
            changed = true
            return { ...m, updatedAt: now }
          }
          return m
        })
        if (!changed) return t
        return { ...t, messages, updatedAt: now }
      }),
    )
  },

  rollbackFailedTurn: (keepIds, threadId) => {
    set((s) =>
      patchThreadById(s, threadId, (t) => {
        const feed = dispatchOwnedChatEvent(t, { type: 'rollback-turn', keepIds })
        if (feed.messages.length === t.messages.length) return t
        return { ...t, messages: feed.messages, updatedAt: Date.now() }
      }),
    )
  },

  attachMarkProposalsFromSnapshot: (content) => {
    set((s) => {
      let remaining = [...s.pendingMarkProposalSnapshotContents, content]
      let attachedCount = 0
      const patched = patchActiveThread(s, (t) => {
        const attached = attachPendingMarkProposals(t.messages, remaining)
        const proposalFallback = collectStoreFallbackProposal(attached.messages)
        remaining = attached.remaining.slice(-3)
        attachedCount = attached.attachedCount
        const hasStreamingAgent = attached.messages.some(
          (message) => message.role === 'agent' && message.streaming,
        )
        return {
          ...t,
          messages: hasStreamingAgent
            ? attached.messages
            : finalizeFeedMessages(attached.messages, {
                enrichToolMessage: enrichReaderToolMessage,
                finalizeMessages: finalizeReaderMessages,
                meta: { proposalFallback },
              }),
          updatedAt: Date.now(),
        }
      })
      acpDevLog('mark-proposal snapshot result', {
        chars: content.length,
        attachedCount,
        queuedCount: remaining.length,
      })
      return { ...patched, pendingMarkProposalSnapshotContents: remaining }
    })
  },

  resolveMarkProposal: (proposalId, status) => {
    set((s) =>
      patchActiveThread(s, (t) => {
        const pkg = getOwnedChatSessionStore()
        pkg.transformThreadMessages(
          (msgs) => resolveMarkProposalOnMessages(msgs as AcpChatMessage[], proposalId, status),
          ensureOwnedChatThread(t).id,
        )
        return { ...t, messages: findOwnedChatThread(pkg, t.id)!.feed.messages, updatedAt: Date.now() }
      }),
    )
  },

  selectChapterMarkPlan: (entryId) => {
    set((s) =>
      patchActiveThread(s, (t) => {
        const pkg = getOwnedChatSessionStore()
        pkg.transformThreadMessages(
          (msgs) => selectChapterMarkPlanOnMessages(msgs as AcpChatMessage[], entryId),
          ensureOwnedChatThread(t).id,
        )
        return { ...t, messages: findOwnedChatThread(pkg, t.id)!.feed.messages, updatedAt: Date.now() }
      }),
    )
  },

  createThread: (workspaceRoot, runtimeId) => {
    const pkg = getOwnedChatSessionStore()
    const ws =
      workspaceRoot === null
        ? undefined
        : workspaceRoot !== undefined
          ? workspaceRoot
          : get().currentWorkspaceRoot
    const rId = canonicalRuntimeKey(runtimeId ?? get().selectedRuntimeId)
    const prevSelected = canonicalRuntimeKey(get().selectedRuntimeId)
    const thread = createEmptyThread(ws, rId)
    set((s) => {
      const runningIds = collectRunningThreadIds(s)
      const frozen = s.threads.map((t) =>
        t.id === s.activeThreadId && !runningIds.has(t.id)
          ? { ...t, messages: freezeLightMessages(t), updatedAt: Date.now() }
          : t,
      )
      // 新建时丢掉其它空白草稿（含刚离开的空会话，但保留后台运行中的线程）
      const kept = pruneBlankThreads(frozen, { keepIds: runningIds })
      const threads = [thread, ...kept].slice(0, MAX_THREADS)
      // 显式跨 runtime 建线程时同样对齐 selected，并保留旧运行时后台视图
      const runtimeChanged = rId !== prevSelected
      const runtimeStates: Record<string, AcpRuntimeSessionView> = runtimeChanged
        ? { ...s.runtimeStates, [prevSelected]: getRuntimeSessionView(s, prevSelected) }
        : s.runtimeStates
      const nextView = runtimeChanged
        ? (runtimeStates[rId] ?? createEmptyRuntimeSessionView(rId))
        : getRuntimeSessionView(s, prevSelected)
      return {
        threads,
        activeThreadId: thread.id,
        currentWorkspaceRoot: ws,
        ...(runtimeChanged
          ? {
              selectedRuntimeId: rId,
              runtimeStates,
              ...projectRuntimeView(nextView),
            }
          : {}),
        prompting: false,
        turnSettled: false,
        historyOpen: false,
        pendingMarkProposalSnapshotContents: [],
        pendingReplayUserText: null,
        pendingPermission: resolvePendingPermissionForView(
          s.pendingPermissionsByThread,
          threads,
          thread.id,
          rId,
          nextView.sessionId,
        ),
      }
    })
    // 生命周期边界同步完整线程表，包含宿主的空草稿修剪与历史上限。
    reconcileOwnedChatThreadMetadata(pkg, get(), {
      skipFreezeThreadIds: collectRunningThreadIds(get()),
    })
    return thread.id
  },

  switchWorkspace: (workspaceRoot) => {
    const pkg = getOwnedChatSessionStore()
    const s = get()
    const targetWs = workspaceRoot?.trim() || undefined
    const currentThread = s.threads.find((t) => t.id === s.activeThreadId)

    if (
      isSameWorkspace(s.currentWorkspaceRoot, targetWs) &&
      currentThread &&
      isSameWorkspace(currentThread.workspaceRoot, targetWs)
    ) {
      return s.activeThreadId
    }

    const currentRuntimeId = canonicalRuntimeKey(s.selectedRuntimeId)
    const runningIds = collectRunningThreadIds(s)

    // 冻结当前非运行中的线程消息（后台运行中的线程保持流式不中断）
    const frozen = s.threads.map((t) =>
      t.id === s.activeThreadId && !runningIds.has(t.id)
        ? { ...t, messages: freezeLightMessages(t), updatedAt: Date.now() }
        : t,
    )

    // 切走时清理空白草稿
    const kept = pruneBlankThreads(frozen, { keepIds: runningIds })

    // 寻找目标工作区下属于当前 Agent 运行时的历史线程
    const matching = kept.filter(
      (t) =>
        canonicalRuntimeKey(t.runtimeId) === currentRuntimeId &&
        isSameWorkspace(t.workspaceRoot, targetWs),
    )

    let targetThreadId: string
    let nextThreads = kept

    if (matching.length > 0) {
      const sorted = [...matching].sort((a, b) => b.updatedAt - a.updatedAt)
      targetThreadId = sorted[0]!.id
    } else {
      // 目标工作区尚无会话：创建专属空白线程
      const fresh = createEmptyThread(targetWs, currentRuntimeId)
      nextThreads = [fresh, ...kept].slice(0, MAX_THREADS)
      targetThreadId = fresh.id
    }

    const activeView = getRuntimeSessionView(s, currentRuntimeId)
    const nextTurnSettled = findOwnedChatThread(pkg, targetThreadId)?.feed.turnSettled ?? false

    set({
      currentWorkspaceRoot: targetWs,
      threads: nextThreads,
      activeThreadId: targetThreadId,
      prompting: Boolean(s.promptingByThread[targetThreadId]),
      turnSettled: nextTurnSettled,
      historyOpen: false,
      pendingMarkProposalSnapshotContents: [],
      pendingReplayUserText: null,
      providerNotice: null,
      activeSubagents: [],
      threadGoal: null,
      pendingPermission: resolvePendingPermissionForView(
        s.pendingPermissionsByThread,
        nextThreads,
        targetThreadId,
        currentRuntimeId,
        activeView.sessionId,
      ),
    })
    reconcileOwnedChatThreadMetadata(pkg, get(), {
      skipFreezeThreadIds: collectRunningThreadIds(get()),
    })

    return targetThreadId
  },

  switchThread: (threadId) => {
    const pkg = getOwnedChatSessionStore()
    const s = get()
    if (threadId === s.activeThreadId) return
    const target = s.threads.find((t) => t.id === threadId)
    if (!target) return
    const runningIds = collectRunningThreadIds(s)
    const frozen = s.threads.map((t) =>
      t.id === s.activeThreadId && !runningIds.has(t.id)
        ? { ...t, messages: freezeLightMessages(t), updatedAt: Date.now() }
        : t,
    )
    // 切走时若原会话空白则删除；目标会话与运行中会话均保留
    const threads = pruneBlankThreads(frozen, { keepId: threadId, keepIds: runningIds })
    // 线程↔运行时绑定：线程是归属真相源，切到异 runtime 线程时自动对齐
    // selectedRuntimeId，并投影目标运行时的持久化视图（保留原运行时后台态）。
    const prevRuntimeId = canonicalRuntimeKey(s.selectedRuntimeId)
    const targetRuntimeId = canonicalRuntimeKey(target.runtimeId)
    const runtimeChanged = targetRuntimeId !== prevRuntimeId
    const runtimeStates: Record<string, AcpRuntimeSessionView> = runtimeChanged
      ? { ...s.runtimeStates, [prevRuntimeId]: getRuntimeSessionView(s, prevRuntimeId) }
      : s.runtimeStates
    const nextView = runtimeChanged
      ? (runtimeStates[targetRuntimeId] ?? createEmptyRuntimeSessionView(targetRuntimeId))
      : getRuntimeSessionView(s, prevRuntimeId)
    const nextTurnSettled = findOwnedChatThread(pkg, threadId)?.feed.turnSettled ?? false

    set({
      activeThreadId: threadId,
      ...(runtimeChanged
        ? {
            selectedRuntimeId: targetRuntimeId,
            runtimeStates,
            ...projectRuntimeView(nextView),
          }
        : {}),
      prompting: Boolean(s.promptingByThread[threadId]),
      turnSettled: nextTurnSettled,
      historyOpen: false,
      threads,
      pendingMarkProposalSnapshotContents: [],
      pendingReplayUserText: null,
      pendingPermission: resolvePendingPermissionForView(
        s.pendingPermissionsByThread,
        threads,
        threadId,
        targetRuntimeId,
        nextView.sessionId,
      ),
    })
    reconcileOwnedChatThreadMetadata(pkg, get(), {
      skipFreezeThreadIds: collectRunningThreadIds(get()),
    })
  },

  deleteThread: (threadId) => {
    emitThreadLifecycle({ kind: 'delete', threadId })
    const pkg = getOwnedChatSessionStore()
    set((s) => {
      let threads = s.threads.filter((t) => t.id !== threadId)
      const chatScrollByThread = { ...s.chatScrollByThread }
      delete chatScrollByThread[threadId]
      const nextPromptingByThread = { ...s.promptingByThread }
      delete nextPromptingByThread[threadId]
      const nextQueuedPromptsByThread = { ...(s.queuedPromptsByThread ?? {}) }
      delete nextQueuedPromptsByThread[threadId]
      const nextPermissionQueues = { ...(s.pendingPermissionQueuesByThread ?? {}) }
      delete nextPermissionQueues[threadId]
      const nextPermissionIndices = { ...(s.activePermissionIndexByThread ?? {}) }
      delete nextPermissionIndices[threadId]
      for (const [tid, perm] of Object.entries(s.pendingPermissionsByThread)) {
        if (tid === threadId) continue
        if (!nextPermissionQueues[tid]?.some((item) => item.requestId === perm.requestId)) {
          nextPermissionQueues[tid] = [...(nextPermissionQueues[tid] ?? []), perm]
        }
      }
      const currentRuntimeId = canonicalRuntimeKey(s.selectedRuntimeId)
      const runtimeThreads = threads.filter(
        (t) => canonicalRuntimeKey(t.runtimeId) === currentRuntimeId,
      )
      const activeView = getRuntimeSessionView(s, currentRuntimeId)
      if (runtimeThreads.length === 0) {
        const fresh = createEmptyThread(undefined, currentRuntimeId)
        threads = [fresh, ...threads]
        return {
          threads,
          activeThreadId: fresh.id,
          promptingByThread: nextPromptingByThread,
          queuedPromptsByThread: nextQueuedPromptsByThread,
          prompting: false,
          ...buildPermissionProjections(
            nextPermissionQueues,
            nextPermissionIndices,
            threads,
            fresh.id,
            currentRuntimeId,
            activeView.sessionId,
          ),
          chatScrollByThread,
        }
      }
      const activeThreadId =
        s.activeThreadId === threadId ? runtimeThreads[0]!.id : s.activeThreadId
      return {
        threads,
        activeThreadId,
        promptingByThread: nextPromptingByThread,
        queuedPromptsByThread: nextQueuedPromptsByThread,
        prompting: Boolean(nextPromptingByThread[activeThreadId]),
        ...buildPermissionProjections(
          nextPermissionQueues,
          nextPermissionIndices,
          threads,
          activeThreadId,
          currentRuntimeId,
          activeView.sessionId,
        ),
        chatScrollByThread,
      }
    })
    // 宿主可能为当前运行时补建新草稿，按实际结果同步其稳定身份。
    reconcileOwnedChatThreadMetadata(pkg, get(), {
      skipFreezeThreadIds: collectRunningThreadIds(get()),
    })
  },

  renameThread: (threadId, title) => {
    const pkg = getOwnedChatSessionStore()

    set((s) => ({
      threads: s.threads.map((t) =>
        t.id === threadId
          ? { ...t, title: title.trim() || '新对话', updatedAt: Date.now() }
          : t,
      ),
    }))
    reconcileOwnedChatThreadMetadata(pkg, get())
  },

  setThreadCodeMode: (threadId, enabled) => {
    const pkg = getOwnedChatSessionStore()
    set((s) => ({
      threads: s.threads.map((t) =>
        t.id === threadId ? { ...t, codeMode: enabled === true, updatedAt: Date.now() } : t,
      ),
    }))
    reconcileOwnedChatThreadMetadata(pkg, get())
  },

  forkActiveThread: (forkedSessionId, configOptions, upToMessageId) => {
    const pkg = getOwnedChatSessionStore()
    const s = get()
    const active = s.threads.find((t) => t.id === s.activeThreadId)
    const now = Date.now()
    const baseTitle = active?.title?.trim() || '新对话'
    const rawMessages = active?.messages ?? []
    const cutIdx = upToMessageId
      ? rawMessages.findIndex((msg) => msg.id === upToMessageId)
      : -1
    const slicedMessages = cutIdx >= 0 ? rawMessages.slice(0, cutIdx + 1) : rawMessages
    const baseMessages = slicedMessages.map((msg) => ({
      ...msg,
      streaming: false,
    }))
    const forked: AcpChatThread = {
      id: newId('thread'),
      title: `${baseTitle} (分支)`,
      createdAt: now,
      updatedAt: now,
      workspaceRoot: active?.workspaceRoot,
      runtimeId: s.selectedRuntimeId,
      ...(active?.codeMode !== undefined ? { codeMode: active.codeMode } : {}),
      agentSessionIds: { [s.selectedRuntimeId]: forkedSessionId },
      messages: baseMessages,
      ...(active?.usage ? { usage: active.usage } : {}),
    }
    updateOwnedChatThreadMessages(forked, baseMessages, false)
    set((state) => {
      const rid = canonicalRuntimeKey(state.selectedRuntimeId)
      const prevView = getRuntimeSessionView(state, rid)
      const nextView: AcpRuntimeSessionView = {
        ...prevView,
        sessionId: forkedSessionId,
        ...(configOptions && configOptions.length > 0 ? { configOptions } : {}),
        providerNotice: null,
        compactionState: null,
        activeSubagents: [],
        threadGoal: null,
      }
      return {
        threads: [
          forked,
          ...pruneBlankThreads(
            state.threads.filter((t) => t.id !== forked.id),
            { keepIds: collectRunningThreadIds(state) },
          ),
        ].slice(0, MAX_THREADS),
        activeThreadId: forked.id,
        runtimeStates: { ...state.runtimeStates, [rid]: nextView },
        ...projectRuntimeView(nextView),
        prompting: false,
        turnSettled: false,
        historyOpen: false,
        pendingMarkProposalSnapshotContents: [],
        pendingReplayUserText: null,
        pendingPermission: null,
      }
    })
    reconcileOwnedChatThreadMetadata(pkg, get(), {
      skipFreezeThreadIds: collectRunningThreadIds(get()),
    })
    return forked.id
  },

  applySessionUpdate: (update, target) => {
    const targetThreadId = target?.threadId
    const targetRuntimeId = target?.runtimeId
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
    if (kind === 'config_option_update' || kind === 'config_options_update') {
      const parsed = parseIncomingConfigOptions(update.configOptions)
      if (parsed.length > 0) {
        get().setConfigOptions(parsed, targetRuntimeId)
      }
      return
    }
    if (kind === 'current_mode_update') {
      const modeId = typeof update.currentModeId === 'string' ? update.currentModeId.trim() : ''
      if (modeId) get().updateCurrentModeId(modeId, targetRuntimeId)
      return
    }
    if (kind === 'available_commands_update') {
      const rawList = Array.isArray(update.availableCommands) ? update.availableCommands : []
      const seen = new Set<string>()
      const parsed: AcpAvailableCommandItem[] = []
      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const name = typeof rec.name === 'string' ? rec.name.trim() : ''
        if (!name || seen.has(name)) continue
        seen.add(name)
        const description = typeof rec.description === 'string' ? rec.description : ''
        const inputObj = rec.input && typeof rec.input === 'object' ? (rec.input as Record<string, unknown>) : null
        const hint = inputObj && typeof inputObj.hint === 'string' ? inputObj.hint : null
        parsed.push({
          name,
          description,
          ...(hint !== null ? { input: { hint } } : {}),
        })
      }
      get().setAvailableCommands(parsed, targetRuntimeId)
      return
    }
    if (kind === 'provider_notice') {
      const msg = typeof update.message === 'string' ? update.message.trim() : ''
      if (msg) {
        const rawKind = typeof update.kind === 'string' ? update.kind : 'info'
        const noticeKind =
          rawKind === 'quota' || rawKind === 'retry' || rawKind === 'warning' || rawKind === 'info'
            ? rawKind
            : rawKind === 'error'
              ? 'warning'
              : 'info'
        const resetsAt =
          typeof update.resetsAt === 'string' && update.resetsAt.trim()
            ? update.resetsAt.trim()
            : typeof update.resetsAt === 'number' && Number.isFinite(update.resetsAt)
              ? String(update.resetsAt)
              : undefined
        get().setProviderNotice(
          {
            kind: noticeKind,
            message: msg,
            ...(resetsAt ? { resetsAt } : {}),
            receivedAt: Date.now(),
          },
          targetRuntimeId,
        )
      }
      return
    }
    if (kind === 'thread_goal') {
      if (update.state === 'cleared') {
        get().setThreadGoal(null, targetRuntimeId)
      } else {
        const rawGoal = update.goal
        const goalText =
          typeof rawGoal === 'string'
            ? rawGoal.trim()
            : rawGoal && typeof rawGoal === 'object'
              ? String(
                  (rawGoal as { text?: unknown; title?: unknown; description?: unknown }).text ??
                    (rawGoal as { title?: unknown }).title ??
                    (rawGoal as { description?: unknown }).description ??
                    '',
                ).trim()
              : ''
        get().setThreadGoal(goalText || null, targetRuntimeId)
      }
      return
    }
    if (kind === 'plan_proposed') {
      const text = typeof update.text === 'string' ? update.text.trim() : ''
      if (text) {
        get().setProviderNotice(
          {
            kind: 'plan',
            message: text,
            receivedAt: Date.now(),
          },
          targetRuntimeId,
        )
      }
      return
    }

    // 协议识别与字段归一化全在 `classifyAcpUpdate`（纯适配，复用包 mapper）；
    // 本层只按意图调用包权威归约器及更新宿主业务元数据，线程归属/回放清洗/快照旁路顺序一律不变。
    const intent = classifyAcpUpdate(update)
    if ('unknownKind' in intent && intent.unknownKind !== undefined) {
      acpDevLog('unknown session update kind', { kind: intent.unknownKind })
    }

    switch (intent.type) {
      case 'ignored':
        return

      case 'settle-complete': {
        // 主进程定居收尾：先把回放清洗悬垂落定（有则成泡、无则丢），再冻结残留，
        // 不新增空泡，不碰 prompting
        const st = get()
        const resolvedTid = targetThreadId ?? st.activeThreadId
        const pending = st.pendingReplayUserText
        if (pending && pending.threadId === resolvedTid && pending.raw) {
          set((s) => ({
            pendingReplayUserText: null,
            ...patchThreadById(s, targetThreadId, (t) => appendFlushedReplayUserText(t, pending.raw)),
          }))
        } else if (pending && (!targetThreadId || pending.threadId === resolvedTid)) {
          set({ pendingReplayUserText: null })
        }
        get().freezeSettledStreaming(targetThreadId)
        return
      }

      case 'tool-content-chunk': {
        const { toolCallId, text: chunkText } = intent
        set((s) => {
          return patchThreadById(s, targetThreadId, (t) => {
            const proposalFallback = collectStoreFallbackProposal(t.messages)
            const feed = dispatchOwnedChatEvent(t, { type: 'tool-chunk', toolCallId, text: chunkText, meta: { proposalFallback } })
            return { ...t, messages: feed.messages, updatedAt: Date.now() }
          })
        })
        return
      }

      // ACP usage_update：线程级纯记录（used/size/cost + `_meta.thinkingTokens`，
      // 缺省不写该键），只写目标线程的 `usage`，不新建消息，不碰其他分支。
      case 'usage': {
        const { usage } = intent
        set((s) =>
          patchThreadById(s, targetThreadId, (t) => ({ ...t, usage, updatedAt: Date.now() })),
        )
        return
      }
      case 'session-info': {
        const nextTitle = typeof intent.title === 'string' ? intent.title.trim() : ''
        const parsedUpdatedAt =
          typeof intent.updatedAt === 'string' && Number.isFinite(Date.parse(intent.updatedAt))
            ? Date.parse(intent.updatedAt)
            : undefined
        if (!nextTitle && parsedUpdatedAt === undefined) return
        set((s) =>
          patchThreadById(s, targetThreadId, (t) => ({
            ...t,
            ...(nextTitle ? { title: nextTitle } : {}),
            ...(parsedUpdatedAt !== undefined ? { updatedAt: Math.max(t.updatedAt, parsedUpdatedAt) } : {}),
          })),
        )
        return
      }
      case 'notice': {
        const { notice } = intent
        const text = notice.description ? `${notice.title}：${notice.description}` : notice.title
        get().setProviderNotice(
          {
            kind: notice.severity === 'error' ? 'error' : notice.severity === 'warning' ? 'warning' : 'info',
            message: text,
            receivedAt: Date.now(),
          },
          targetRuntimeId,
        )
        return
      }
      case 'compaction': {
        const { compaction } = intent
        get().setCompactionState(
          {
            ...(compaction.compactionId ? { compactionId: compaction.compactionId } : {}),
            status: compaction.status,
            ...(compaction.summaryText ? { summaryText: compaction.summaryText } : {}),
            ...(compaction.error ? { error: compaction.error } : {}),
            updatedAt: Date.now(),
          },
          targetRuntimeId,
        )
        return
      }
      case 'compaction-summary': {
        get().appendCompactionSummaryChunk(intent.text, intent.compactionId, targetRuntimeId)
        return
      }
      case 'subagent': {
        const { subagent } = intent
        get().upsertSubagent(
          {
            agentId: subagent.agentId,
            ...(subagent.sessionId ? { sessionId: subagent.sessionId } : {}),
            state: subagent.state,
            ...(subagent.label ? { label: subagent.label } : {}),
            ...(subagent.summary ? { summary: subagent.summary } : {}),
            ...(subagent.error ? { error: subagent.error } : {}),
            updatedAt: Date.now(),
          },
          targetRuntimeId,
        )
        return
      }
      case 'plan': {
        const { entries, active, planId, title, markdown, filePath } = intent
        set((s) =>
          patchThreadById(s, targetThreadId, (t) => {
            const feed = dispatchOwnedChatEvent(t, {
              type: 'plan',
              entries,
              active,
              ...(planId ? { planId } : {}),
              ...(title ? { title } : {}),
              ...(markdown ? { markdown } : {}),
              ...(filePath ? { filePath } : {}),
            })
            return { ...t, messages: feed.messages, updatedAt: Date.now() }
          }),
        )
        return
      }

      case 'tool-call': {
        const call = intent.call
        const toolCallId = intent.toolCallId
        // 无 id 时归约器 no-op，但仍需消费快照旁路并按 quiet 收尾（保原语义）
        set((s) => {
          let remaining = s.pendingMarkProposalSnapshotContents
          let attachedCount = 0
          let proposalToolTitle: string | undefined
          const patched = patchThreadById(s, targetThreadId, (t) => {
            const proposalFallback = isProposeMarkToolTitle(call?.title)
              ? null : collectStoreFallbackProposal(t.messages)
            const base = call
              ? dispatchOwnedChatEvent(t, { type: 'tool-call', call, meta: { proposalFallback } }).messages
              : t.messages
            const currentTool = [...base]
              .reverse()
              .find(
                (message) =>
                  message.role === 'tool' &&
                  message.toolCallId === toolCallId,
              )
            proposalToolTitle = currentTool?.toolTitle
            const attached = attachPendingMarkProposals(base, remaining)
            remaining = attached.remaining
            attachedCount = attached.attachedCount
            // 归约器已内聚 tool 更新的 finalize-if-quiet；此处仅为快照挂载后的
            // 增量收尾（幂等， streaming agent 存在则延迟）。
            const hasStreamingAgent = attached.messages.some(
              (message) => message.role === 'agent' && message.streaming,
            )
            return {
              ...t,
              messages: hasStreamingAgent
                ? attached.messages
                : finalizeFeedMessages(attached.messages, {
                    enrichToolMessage: enrichReaderToolMessage,
                    finalizeMessages: finalizeReaderMessages,
                    meta: { proposalFallback },
                  }),
              updatedAt: Date.now(),
            }
          })
          if (isProposeMarkToolTitle(proposalToolTitle)) {
            acpDevLog('mark-proposal tool update', {
              toolCallId,
              title: proposalToolTitle,
              status: update.status,
              queuedBefore: s.pendingMarkProposalSnapshotContents.length,
              attachedCount,
              queuedAfter: remaining.length,
            })
          }
          return { ...patched, pendingMarkProposalSnapshotContents: remaining }
        })
        return
      }

      case 'plan-remove': {
        // 计划删除：经包归约器 plan-remove 按 planId 或单例删卡（与包 ingest 同语义）。
        set((s) =>
          patchThreadById(s, targetThreadId, (t) => {
            const feed = dispatchOwnedChatEvent(t, {
              type: 'plan-remove',
              ...(intent.planId ? { planId: intent.planId } : {}),
            })
            if (feed.messages === t.messages) return t
            return { ...t, messages: feed.messages, updatedAt: Date.now() }
          }),
        )
        return
      }

      case 'text': {
        const { role, text, richBlocks } = intent
        const resolvedTid = targetThreadId ?? get().activeThreadId
        // cursor load 回放清洗（第二道网）：仅 user-chunk 分支洗脚手架。
        // 悬垂（defer）时暂缓渲染、缓存原文等下一 chunk；洗空（drop）即丢弃该消息。
        let effectiveText = text
        if (role === 'user') {
          const outcome = consumeReplayUserChunk(get(), text, resolvedTid)
          if (outcome.kind === 'defer') {
            set({ pendingReplayUserText: outcome.pending })
            return
          }
          if (outcome.kind === 'drop') {
            const pending = get().pendingReplayUserText
            if (pending && pending.threadId === resolvedTid) {
              set({ pendingReplayUserText: null })
            }
            return
          }
          effectiveText = outcome.text
        } else {
          // 非 user chunk 到达时若有同线程悬垂，先落定以保到达顺序
          //（同消息的撕裂 chunk 总是连续同 role，这是纯防御）
          const st = get()
          const pending = st.pendingReplayUserText
          if (pending && pending.threadId === resolvedTid && pending.raw) {
            set((s) => ({
              pendingReplayUserText: null,
              ...patchThreadById(s, targetThreadId, (t) => appendFlushedReplayUserText(t, pending.raw)),
            }))
          } else if (pending && !targetThreadId) {
            set({ pendingReplayUserText: null })
          }
        }

        const pkg = getOwnedChatSessionStore()
        set((s) => ({
          ...(role === 'user' && s.pendingReplayUserText?.threadId === resolvedTid
            ? { pendingReplayUserText: null }
            : {}),
          ...patchThreadById(s, targetThreadId, (t) => {
            const threadTurnSettled =
              t.id === s.activeThreadId
                ? s.turnSettled
                : (findOwnedChatThread(pkg, t.id)?.feed.turnSettled ?? false)
            // 迟到 chunk 合并：仅当回合已收尾（turnSettled=true，即 finishStreaming
            // 之后）到达的同 role 文本（如 agy 尾包“开启它。”）才拼入最后一个
            // 同 role 气泡，不另起新气泡。包归约器只在 last.streaming 时追加，
            // 冻结后会另起一条；此处先拦截，保证单气泡 + 不点亮流式。
            // 恢复定居（freezeSettledStreaming，不碰 turnSettled）不在此列：
            // 后续合法消息仍走包路径继续流式（见 stream-host 回归测试）。
            if ((role === 'agent' || role === 'thought') && (effectiveText || richBlocks?.length) && threadTurnSettled) {
              const last = t.messages[t.messages.length - 1]
              if (last && last.role === role && !last.streaming) {
                const messages = [...t.messages]
                messages[messages.length - 1] = {
                  ...last,
                  text: last.text + effectiveText,
                  ...(richBlocks?.length
                    ? { richBlocks: [...(last.richBlocks ?? []), ...richBlocks] }
                    : {}),
                  updatedAt: Date.now(),
                }
                return { ...t, messages, updatedAt: Date.now() }
              }
            }
            const feed = dispatchOwnedChatEvent(t, {
              type: 'text-chunk',
              role,
              text: effectiveText,
              ...(richBlocks?.length ? { richBlocks } : {}),
            })
            return { ...t, messages: feed.messages, updatedAt: Date.now() }
          }),
        }))
        return
      }

      default: {
        // 到达即覆盖缺口（编译期）：适配层意图新增而未接线时此处报错。
        const _exhaustive: never = intent
        return _exhaustive
      }
    }
  },
})
