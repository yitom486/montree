import { DEFAULT_ACP_RUNTIME_ID } from '@yitom/contracts'
import { type AcpChatMessage } from '@/stores/acp-chat-types'
import { pruneBlankThreads } from '@/lib/agent/acp-thread-prune'
import { ensureOwnedChatThread, updateOwnedChatThreadMessages } from '@/lib/agent/chat-session-authority'
import {
  attachMarkProposalsToCurrentTurn as attachMarkProposalsToCurrentTurnCore,
  attachPendingMarkProposals as attachPendingMarkProposalsCore,
} from '@/lib/agent/reader-chat'
import {
  MAX_MESSAGES_PER_THREAD,
  canonicalRuntimeKey,
  type AcpChatThread,
  type AcpPendingPermission,
  type AcpUiStore,
} from './acp-types'

export type { MarkProposalAttachResult } from '@/lib/agent/reader-chat'
export const attachMarkProposalsToCurrentTurn = attachMarkProposalsToCurrentTurnCore
export const attachPendingMarkProposals = attachPendingMarkProposalsCore

export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function createEmptyThread(
  workspaceRoot?: string,
  runtimeId = DEFAULT_ACP_RUNTIME_ID,
): AcpChatThread {
  const now = Date.now()
  return {
    id: newId('thread'),
    title: '新对话',
    createdAt: now,
    updatedAt: now,
    workspaceRoot,
    runtimeId,
    agentSessionIds: {},
    messages: [],
  }
}


export function titleFromMessages(messages: AcpChatMessage[]): string {
  const user = messages.find(
    (m) => m.role === 'user' && (m.text.trim() || (m.attachments?.length ?? 0) > 0),
  )
  if (!user) return '新对话'
  const t = user.text.replace(/\s+/g, ' ').trim()
  if (t) return t.length > 36 ? `${t.slice(0, 36)}…` : t
  const first = user.attachments?.[0]?.name
  return first ? `附件 · ${first}` : '新对话'
}

/**
 * 空线程例外判定：线程是否有本地实质消息。
 * 仅系统消息或空白视为无历史（load 回放应放行重建）；出现任一 user/agent（含
 * 空占位 streaming 气泡）即视为有历史，回放照常压制。
 */
export function threadHasSubstantiveMessages(
  thread: Pick<AcpChatThread, 'messages'>,
): boolean {
  return thread.messages.some((m) => m.role !== 'system')
}

export function freezeMessages(messages: AcpChatMessage[]): AcpChatMessage[] {
  return messages.slice(-MAX_MESSAGES_PER_THREAD).map((m) => {
    const base = m.streaming ? { ...m, streaming: false } : m
    if (!base.attachments?.length) return base
    return {
      ...base,
      attachments: base.attachments.map((a) =>
        a.previewUrl?.startsWith('blob:')
          ? { ...a, previewUrl: undefined }
          : a,
      ),
    }
  })
}

export function ensureThreadList(threads: AcpChatThread[], workspaceRoot?: string): {
  threads: AcpChatThread[]
  activeThreadId: string
} {
  if (threads.length === 0) {
    const fresh = createEmptyThread(workspaceRoot)
    return { threads: [fresh], activeThreadId: fresh.id }
  }
  return { threads, activeThreadId: threads[0]!.id }
}

export function openPanelPreservingThread(
  state: Pick<AcpUiStore, 'threads' | 'activeThreadId'>,
  workspaceRoot?: string,
): Pick<AcpUiStore, 'threads' | 'activeThreadId' | 'historyOpen'> {
  const pruned = pruneBlankThreads(state.threads, { keepId: state.activeThreadId })
  const next = ensureThreadList(pruned, workspaceRoot)
  const activeThreadId = next.threads.some((t) => t.id === state.activeThreadId)
    ? state.activeThreadId
    : next.activeThreadId
  return { threads: next.threads, activeThreadId, historyOpen: false }
}

export function ensureActiveThreadForRuntime(
  state: Pick<AcpUiStore, 'threads' | 'activeThreadId'> & {
    selectedRuntimeId?: string
  },
): { threads: AcpChatThread[]; activeThreadId: string } {
  const runtimeId = state.selectedRuntimeId || DEFAULT_ACP_RUNTIME_ID
  const active = state.threads.find((t) => t.id === state.activeThreadId)
  if (active && (active.runtimeId || DEFAULT_ACP_RUNTIME_ID) === runtimeId) {
    return { threads: state.threads, activeThreadId: state.activeThreadId }
  }
  const candidates = state.threads
    .filter((t) => (t.runtimeId || DEFAULT_ACP_RUNTIME_ID) === runtimeId)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  if (candidates.length > 0) {
    return { threads: state.threads, activeThreadId: candidates[0]!.id }
  }
  const fresh = createEmptyThread(undefined, runtimeId)
  return { threads: [fresh, ...state.threads], activeThreadId: fresh.id }
}

export function collectRunningThreadIds(
  state: Pick<AcpUiStore, 'promptingByThread' | 'pendingPermissionsByThread'>,
): Set<string> {
  const ids = new Set<string>()
  for (const [threadId, running] of Object.entries(state.promptingByThread ?? {})) {
    if (running) ids.add(threadId)
  }
  for (const threadId of Object.keys(state.pendingPermissionsByThread ?? {})) {
    ids.add(threadId)
  }
  return ids
}

export function resolvePendingPermissionForView(
  pendingPermissionsByThread: Record<string, AcpPendingPermission>,
  threads: Pick<AcpChatThread, 'id'>[],
  activeThreadId: string,
  selectedRuntimeId: string,
  runtimeSessionId?: string | null,
): AcpPendingPermission | null {
  const liveThreadIds = new Set(threads.map((t) => t.id))
  const direct = pendingPermissionsByThread[activeThreadId]
  if (direct && liveThreadIds.has(activeThreadId)) return direct
  const selectedRid = canonicalRuntimeKey(selectedRuntimeId)
  for (const [tid, perm] of Object.entries(pendingPermissionsByThread)) {
    if (!liveThreadIds.has(tid)) continue
    if (perm.runtimeId && canonicalRuntimeKey(perm.runtimeId) !== selectedRid) continue
    if (!perm.sessionId || (runtimeSessionId && perm.sessionId === runtimeSessionId)) {
      return perm
    }
  }
  return null
}

/**
 * 精确修改指定线程（支持后台非活跃线程），绝不切换 `activeThreadId`。
 * 若 `targetThreadId` 缺失或不存在则回退 `patchActiveThread`。
 */
export function patchThreadById(
  state: Pick<AcpUiStore, 'threads' | 'activeThreadId'> & {
    selectedRuntimeId?: string
  },
  targetThreadId: string | undefined,
  patch: (thread: AcpChatThread) => AcpChatThread,
): { threads: AcpChatThread[]; activeThreadId?: string } {
  if (!targetThreadId || targetThreadId === state.activeThreadId) {
    // 若显式指定了 targetThreadId 且它正好是当前活跃线程且存在，也只在未错位或显式指定时处理：
    // 未指定 targetThreadId 时仍走 patchActiveThread（保留错位纠偏防线）。
    if (!targetThreadId) {
      return patchActiveThread(state, patch)
    }
  }
  const exists = state.threads.some((t) => t.id === targetThreadId)
  if (!exists) return { threads: state.threads }
  const threads = state.threads.map((t) => {
    if (t.id !== targetThreadId) return t
    const owned = ensureOwnedChatThread(t)
    const projected =
      owned.feed.messages === t.messages ? t : { ...t, messages: owned.feed.messages }
    const next = patch(projected)
    updateOwnedChatThreadMessages(next, next.messages)
    return next
  })
  return { threads }
}

export function patchActiveThread(
  state: Pick<AcpUiStore, 'threads' | 'activeThreadId'> & {
    selectedRuntimeId?: string
  },
  patch: (thread: AcpChatThread) => AcpChatThread,
): { threads: AcpChatThread[]; activeThreadId?: string } {
  // 线程↔运行时绑定防线：若 activeThread.runtimeId 与 selectedRuntimeId 不一致，
  // 说明此前经跨 runtime switchThread（或旧持久化）进入了错位态。此处绝不把
  // 异 runtime 消息写入当前 thread，而是先纠偏到对的线程（同 runtime 最新；
  // 无则建专属空线程），再 patch。调用方 spread 返回值即可自动切 active。
  const ensured = ensureActiveThreadForRuntime(state)
  const threads = ensured.threads.map((t) => {
    if (t.id !== ensured.activeThreadId) return t
    const owned = ensureOwnedChatThread(t)
    const projected = owned.feed.messages === t.messages ? t : { ...t, messages: owned.feed.messages }
    const next = patch(projected)
    // Generic events already changed the owner. Only explicit product transformations
    // (cleaned replay / annotation enrichment / clearing) arrive here with a new array.
    updateOwnedChatThreadMessages(next, next.messages)
    return next
  })
  if (ensured.activeThreadId !== state.activeThreadId) {
    return { threads, activeThreadId: ensured.activeThreadId }
  }
  return { threads }
}
