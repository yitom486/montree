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
  setPendingPermission: (pending: AcpPendingPermission | null, threadId?: string) => void
  clearPendingPermission: (
    requestId?: number,
    opts?: { threadId?: string; runtimeId?: string },
  ) => void
  ingestPermissionRequest: (pending: AcpPendingPermission, threadId?: string) => void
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

  setPendingPermission: (pending, threadId) =>
    set((s) => {
      const target = resolvePermissionTarget(s, pending, threadId)
      const nextMap = { ...s.pendingPermissionsByThread }
      if (pending) {
        nextMap[target.threadId] = { ...pending, runtimeId: target.runtimeId }
      } else {
        delete nextMap[target.threadId]
      }
      return {
        pendingPermissionsByThread: nextMap,
        pendingPermission: resolvePendingPermissionForView(
          nextMap,
          s.threads,
          s.activeThreadId,
          s.selectedRuntimeId,
          s.sessionId,
        ),
      }
    }),

  clearPendingPermission: (requestId, opts) =>
    set((s) => {
      const nextMap: Record<string, AcpPendingPermission> = {}
      const filterRid = opts?.runtimeId ? canonicalRuntimeKey(opts.runtimeId) : undefined
      const selectedRid = canonicalRuntimeKey(s.selectedRuntimeId)
      const threadRuntimeById = new Map(
        s.threads.map((t) => [t.id, canonicalRuntimeKey(t.runtimeId)]),
      )
      let removedAny = false

      for (const [tid, perm] of Object.entries(s.pendingPermissionsByThread)) {
        const permRid = perm.runtimeId
          ? canonicalRuntimeKey(perm.runtimeId)
          : threadRuntimeById.get(tid)
        if (filterRid) {
          if (permRid === filterRid && (requestId == null || perm.requestId === requestId)) {
            removedAny = true
            continue
          }
        } else if (opts?.threadId) {
          if (tid === opts.threadId && (requestId == null || perm.requestId === requestId)) {
            removedAny = true
            continue
          }
        } else if (requestId != null) {
          if (perm.requestId === requestId) {
            removedAny = true
            continue
          }
        } else if (tid === s.activeThreadId || permRid === selectedRid || !perm.runtimeId) {
          removedAny = true
          continue
        }
        nextMap[tid] = perm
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

      return {
        pendingPermissionsByThread: nextMap,
        pendingPermission: resolvePendingPermissionForView(
          nextMap,
          s.threads,
          s.activeThreadId,
          s.selectedRuntimeId,
          s.sessionId,
        ),
      }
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
