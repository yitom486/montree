import type { StateCreator } from 'zustand'
import { toolCallIdFromPermission } from '@/lib/agent/acp-permission'
import {
  canonicalRuntimeKey,
  findThreadForSession,
  type AcpPendingPermission,
  type AcpUiStore,
} from './acp-types'
import { resolvePendingPermissionForView } from './chat-helpers'

export interface PermissionSlice {
  pendingPermission: AcpPendingPermission | null
  pendingPermissionsByThread: Record<string, AcpPendingPermission>
  pendingPermissionQueuesByThread: Record<string, AcpPendingPermission[]>
  activePermissionIndexByThread: Record<string, number>
  setPendingPermission: (pending: AcpPendingPermission | null, threadId?: string) => void
  selectPendingPermissionIndex: (index: number, threadId?: string) => void
  stepPendingPermission: (delta: -1 | 1, threadId?: string) => void
  clearPendingPermission: (
    requestId?: number,
    opts?: { threadId?: string; runtimeId?: string },
  ) => void
  ingestPermissionRequest: (pending: AcpPendingPermission, threadId?: string) => void
}

/** 根据队列与索引表同步 `pendingPermissionsByThread` 与当前视图 `pendingPermission`。 */
export function buildPermissionProjections(
  queues: Record<string, AcpPendingPermission[]>,
  indices: Record<string, number>,
  threads: AcpUiStore['threads'],
  activeThreadId: string,
  selectedRuntimeId: string,
  sessionId?: string | null,
): {
  pendingPermissionQueuesByThread: Record<string, AcpPendingPermission[]>
  activePermissionIndexByThread: Record<string, number>
  pendingPermissionsByThread: Record<string, AcpPendingPermission>
  pendingPermission: AcpPendingPermission | null
} {
  const nextQueues: Record<string, AcpPendingPermission[]> = {}
  const nextIndices: Record<string, number> = {}
  const nextByThread: Record<string, AcpPendingPermission> = {}

  for (const [tid, list] of Object.entries(queues)) {
    if (!Array.isArray(list) || list.length === 0) continue
    nextQueues[tid] = list
    const rawIdx = indices[tid] ?? 0
    const clampedIdx = Math.max(0, Math.min(rawIdx, list.length - 1))
    nextIndices[tid] = clampedIdx
    nextByThread[tid] = list[clampedIdx]!
  }

  return {
    pendingPermissionQueuesByThread: nextQueues,
    activePermissionIndexByThread: nextIndices,
    pendingPermissionsByThread: nextByThread,
    pendingPermission: resolvePendingPermissionForView(
      nextByThread,
      threads,
      activeThreadId,
      selectedRuntimeId,
      sessionId,
    ),
  }
}

/** 兼容直接通过 `setState({ pendingPermissionsByThread })` 写测试夹具时的读取。 */
function readCurrentQueues(
  s: Pick<AcpUiStore, 'pendingPermissionQueuesByThread' | 'pendingPermissionsByThread'>,
): Record<string, AcpPendingPermission[]> {
  const queues: Record<string, AcpPendingPermission[]> = {}
  for (const [tid, list] of Object.entries(s.pendingPermissionQueuesByThread ?? {})) {
    if (Array.isArray(list) && list.length > 0) queues[tid] = [...list]
  }
  for (const [tid, perm] of Object.entries(s.pendingPermissionsByThread ?? {})) {
    if (!queues[tid]?.length) {
      queues[tid] = [perm]
    } else if (!queues[tid]!.some((item) => item.requestId === perm.requestId)) {
      queues[tid] = [perm, ...queues[tid]!]
    }
  }
  return queues
}

function resolvePermissionTarget(
  s: AcpUiStore,
  pending: AcpPendingPermission | null,
  explicitThreadId?: string,
): { threadId: string; runtimeId: string } {
  if (explicitThreadId) {
    const thread = s.threads.find((t) => t.id === explicitThreadId)
    const runtimeId = pending?.runtimeId
      ? canonicalRuntimeKey(pending.runtimeId)
      : canonicalRuntimeKey(thread?.runtimeId ?? s.selectedRuntimeId)
    return { threadId: explicitThreadId, runtimeId }
  }
  if (pending?.sessionId) {
    const found = findThreadForSession(s.threads, pending.sessionId, pending.runtimeId, s.activeThreadId)
    if (found) {
      return {
        threadId: found.thread.id,
        runtimeId: pending.runtimeId ? canonicalRuntimeKey(pending.runtimeId) : found.runtimeId,
      }
    }
  }
  if (pending?.runtimeId) {
    const targetRid = canonicalRuntimeKey(pending.runtimeId)
    if (targetRid !== canonicalRuntimeKey(s.selectedRuntimeId)) {
      const runtimeThread = [...s.threads]
        .filter((t) => canonicalRuntimeKey(t.runtimeId) === targetRid)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (runtimeThread) {
        return { threadId: runtimeThread.id, runtimeId: targetRid }
      }
    }
    return { threadId: s.activeThreadId, runtimeId: targetRid }
  }
  return {
    threadId: s.activeThreadId,
    runtimeId: canonicalRuntimeKey(s.selectedRuntimeId),
  }
}

export const createPermissionSlice: StateCreator<
  AcpUiStore,
  [],
  [],
  PermissionSlice
> = (set, get) => ({
  pendingPermission: null,
  pendingPermissionsByThread: {},
  pendingPermissionQueuesByThread: {},
  activePermissionIndexByThread: {},

  setPendingPermission: (pending, threadId) =>
    set((s) => {
      const target = resolvePermissionTarget(s, pending, threadId)
      const nextQueues = readCurrentQueues(s)
      const nextIndices = { ...(s.activePermissionIndexByThread ?? {}) }
      if (pending) {
        const normalized: AcpPendingPermission = { ...pending, runtimeId: target.runtimeId }
        const existing = nextQueues[target.threadId] ?? []
        const replaceIdx = existing.findIndex((item) => item.requestId === normalized.requestId)
        if (replaceIdx >= 0) {
          nextQueues[target.threadId] = existing.map((item, i) =>
            i === replaceIdx ? normalized : item,
          )
        } else {
          nextQueues[target.threadId] = [...existing, normalized]
          if (!(target.threadId in nextIndices)) {
            nextIndices[target.threadId] = 0
          }
        }
      } else {
        delete nextQueues[target.threadId]
        delete nextIndices[target.threadId]
      }
      return buildPermissionProjections(
        nextQueues,
        nextIndices,
        s.threads,
        s.activeThreadId,
        s.selectedRuntimeId,
        s.sessionId,
      )
    }),

  selectPendingPermissionIndex: (index, threadId) =>
    set((s) => {
      const tid = threadId ?? s.activeThreadId
      const queues = readCurrentQueues(s)
      const list = queues[tid]
      if (!list || list.length === 0) return s
      const clamped = Math.max(0, Math.min(Math.trunc(index), list.length - 1))
      if (s.activePermissionIndexByThread[tid] === clamped && s.pendingPermissionsByThread[tid] === list[clamped]) {
        return s
      }
      return buildPermissionProjections(
        queues,
        { ...s.activePermissionIndexByThread, [tid]: clamped },
        s.threads,
        s.activeThreadId,
        s.selectedRuntimeId,
        s.sessionId,
      )
    }),

  stepPendingPermission: (delta, threadId) => {
    const s = get()
    const tid = threadId ?? s.activeThreadId
    const list = readCurrentQueues(s)[tid]
    if (!list || list.length <= 1) return
    const current = s.activePermissionIndexByThread[tid] ?? 0
    s.selectPendingPermissionIndex(current + delta, tid)
  },

  clearPendingPermission: (requestId, opts) =>
    set((s) => {
      const currentQueues = readCurrentQueues(s)
      const nextQueues: Record<string, AcpPendingPermission[]> = {}
      const nextIndices = { ...(s.activePermissionIndexByThread ?? {}) }
      const filterRid = opts?.runtimeId ? canonicalRuntimeKey(opts.runtimeId) : undefined
      const selectedRid = canonicalRuntimeKey(s.selectedRuntimeId)
      const threadRuntimeById = new Map(
        s.threads.map((t) => [t.id, canonicalRuntimeKey(t.runtimeId)]),
      )
      let removedAny = false

      for (const [tid, list] of Object.entries(currentQueues)) {
        const remaining: AcpPendingPermission[] = []
        for (const perm of list) {
          const permRid = perm.runtimeId
            ? canonicalRuntimeKey(perm.runtimeId)
            : threadRuntimeById.get(tid)
          let shouldRemove = false
          if (filterRid) {
            shouldRemove =
              permRid === filterRid && (requestId == null || perm.requestId === requestId)
          } else if (opts?.threadId) {
            shouldRemove =
              tid === opts.threadId && (requestId == null || perm.requestId === requestId)
          } else if (requestId != null) {
            shouldRemove = perm.requestId === requestId
          } else {
            shouldRemove = tid === s.activeThreadId || permRid === selectedRid || !perm.runtimeId
          }
          if (shouldRemove) {
            removedAny = true
            continue
          }
          remaining.push(perm)
        }
        if (remaining.length > 0) {
          nextQueues[tid] = remaining
        } else {
          delete nextIndices[tid]
        }
      }

      if (!removedAny) {
        if (
          requestId != null &&
          s.pendingPermission &&
          s.pendingPermission.requestId !== requestId
        ) {
          return s
        }
        if (filterRid && filterRid !== selectedRid) {
          return s
        }
        if (opts?.threadId && opts.threadId !== s.activeThreadId) {
          return s
        }
        if (s.pendingPermission === null) return s
        return { pendingPermission: null }
      }

      return buildPermissionProjections(
        nextQueues,
        nextIndices,
        s.threads,
        s.activeThreadId,
        s.selectedRuntimeId,
        s.sessionId,
      )
    }),

  ingestPermissionRequest: (pending, threadId) => {
    const target = resolvePermissionTarget(get(), pending, threadId)
    get().setPendingPermission({ ...pending, runtimeId: target.runtimeId }, target.threadId)
    const toolCall = pending.toolCall
    if (!toolCall) return
    const toolCallId = pending.toolCallId ?? toolCallIdFromPermission(toolCall)
    if (!toolCallId) return
    const update: Record<string, unknown> = {
      sessionUpdate: 'tool_call',
      toolCallId,
      title:
        typeof toolCall.title === 'string' ? toolCall.title : pending.summary,
      kind: typeof toolCall.kind === 'string' ? toolCall.kind : 'other',
      status:
        typeof toolCall.status === 'string' ? toolCall.status : 'pending',
    }
    if ('content' in toolCall) update.content = toolCall.content
    if ('locations' in toolCall) update.locations = toolCall.locations
    if ('name' in toolCall) update.name = toolCall.name
    if ('rawInput' in toolCall) update.rawInput = toolCall.rawInput
    get().applySessionUpdate(update, {
      threadId: target.threadId,
      runtimeId: target.runtimeId,
    })
  },
})
