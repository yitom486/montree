import { useEffect } from 'react'
import { acpElicitationApi } from '@/api/acp-elicitation-api'
import { acpApi } from '@/api/acp-api'
import {
  canonicalRuntimeKey,
  findThreadForSession,
  getRuntimeSessionView,
  useAcpUiStore,
} from '@/stores/acp-ui-store'
import {
  closeElicitation,
  markElicitationCompleted,
  useElicitationStore,
  type PendingElicitation,
} from '@/stores/acp/elicitation-store'
import { onThreadLifecycle } from '@/lib/agent/thread-lifecycle'
import type { ElicitationRequest, ElicitationResponse } from '../../../contracts/acp-elicitation'

function resolveElicitationTarget(
  raw: ElicitationRequest,
): { threadId: string; runtimeId: string } | null {
  const host = useAcpUiStore.getState()
  const eventRid = raw.runtimeId ? canonicalRuntimeKey(raw.runtimeId) : undefined
  const selectedRid = canonicalRuntimeKey(host.selectedRuntimeId)
  const sid = raw.sessionId?.trim() || undefined

  if (sid) {
    const matched = findThreadForSession(host.threads, sid, eventRid, host.activeThreadId)
    if (matched) {
      return { threadId: matched.thread.id, runtimeId: eventRid ?? matched.runtimeId }
    }
    const targetRid = eventRid ?? selectedRid
    const runtimeView = getRuntimeSessionView(host, targetRid)
    if (runtimeView.sessionId === sid) {
      if (targetRid === selectedRid) {
        return { threadId: host.activeThreadId, runtimeId: targetRid }
      }
      const fallback = [...host.threads]
        .filter((t) => canonicalRuntimeKey(t.runtimeId) === targetRid)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (fallback) return { threadId: fallback.id, runtimeId: targetRid }
    }
    // 明确携带 sessionId 却不匹配当前窗口任何已绑定会话：拒绝外部串话请求
    return null
  }

  const targetRid = eventRid ?? selectedRid
  if (targetRid === selectedRid) {
    return { threadId: host.activeThreadId, runtimeId: targetRid }
  }
  const fallback = [...host.threads]
    .filter((t) => canonicalRuntimeKey(t.runtimeId) === targetRid)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0]
  return { threadId: fallback?.id ?? host.activeThreadId, runtimeId: targetRid }
}

function isElicitationThreadAlive(request: PendingElicitation): boolean {
  const host = useAcpUiStore.getState()
  return host.activeThreadId === request.threadId || host.threads.some((t) => t.id === request.threadId)
}

/** Synchronous claim prevents duplicate replies across mirrored chat surfaces. */
export async function respondToElicitation(id: string, response: ElicitationResponse): Promise<void> {
  const request = useElicitationStore.getState().pending.find((item) => item.id === id)
  if (!request || request.submitting) return
  if (!isElicitationThreadAlive(request) && response.action !== 'cancel') {
    throw new Error('该提问所属对话已不存在')
  }
  useElicitationStore.setState((state) => ({
    pending: state.pending.map((item) => (item.id === id ? { ...item, submitting: true } : item)),
  }))
  const result = await acpElicitationApi.respond({ id, response })
  if (!result.ok) {
    if (result.error.code === 'CANCELLED') {
      closeElicitation(id)
      return
    }
    useElicitationStore.setState((state) => ({
      pending: state.pending.map((item) => (item.id === id ? { ...item, submitting: false } : item)),
    }))
    throw new Error(result.error.message)
  }
  // The main-process closed event may arrive before invoke resolves.
  closeElicitation(id, response)
  useElicitationStore.setState((state) => ({
    receipts: state.receipts.map((item) =>
      item.request.id === id ? { ...item, response } : item,
    ),
  }))
}

export async function openElicitationUrl(id: string): Promise<void> {
  const request = useElicitationStore.getState().pending.find((item) => item.id === id)
  if (!request || request.mode !== 'url') return
  if (!isElicitationThreadAlive(request)) throw new Error('该提问所属对话已不存在')
  const result = await acpElicitationApi.openUrl(id)
  if (!result.ok) throw new Error(result.error.message)
}

export function startAcpElicitationIngest(): () => void {
  const cancel = (request: PendingElicitation) => {
    closeElicitation(request.id)
    void acpElicitationApi.respond({ id: request.id, response: { action: 'cancel' } })
  }
  const off = acpElicitationApi.subscribe((event) => {
    if (event.kind === 'closed') {
      closeElicitation(event.id)
      return
    }
    if (event.kind === 'completed') {
      markElicitationCompleted(event.elicitationId)
      return
    }
    const target = resolveElicitationTarget(event.request)
    if (!target) {
      void acpElicitationApi.respond({ id: event.request.id, response: { action: 'cancel' } })
      return
    }
    const request: PendingElicitation = {
      ...event.request,
      threadId: target.threadId,
      runtimeId: target.runtimeId,
      submitting: false,
    }
    useElicitationStore.setState((state) =>
      state.pending.some((item) => item.id === request.id)
        ? state
        : { pending: [...state.pending, request] },
    )
  })
  // 多运行时持久保活：切换线程或切换 Agent 运行时不再取消挂起中的提问；
  // 仅当归属该提问的运行时真实断连/报错，或对应线程被取消/清空/删除时才自动收尾。
  const offStatus = acpApi.onStatusChanged((event) => {
    if (event.status !== 'disconnected' && event.status !== 'error') return
    const eventRid = event.runtimeId ? canonicalRuntimeKey(event.runtimeId) : undefined
    const fallbackRid = canonicalRuntimeKey(useAcpUiStore.getState().selectedRuntimeId)
    for (const request of useElicitationStore.getState().pending) {
      const reqRid = canonicalRuntimeKey(request.runtimeId)
      if (!eventRid || reqRid === eventRid || (!request.runtimeId && reqRid === fallbackRid)) {
        cancel(request)
      }
    }
  })
  const offLifecycle = onThreadLifecycle((event) => {
    for (const request of useElicitationStore.getState().pending) {
      if (request.threadId === event.threadId) cancel(request)
    }
    if (event.kind !== 'cancel') {
      useElicitationStore.setState((state) => ({
        receipts: state.receipts.filter((item) => item.request.threadId !== event.threadId),
      }))
    }
  })
  return () => {
    off()
    offStatus()
    offLifecycle()
    for (const request of useElicitationStore.getState().pending) cancel(request)
  }
}

export function useAcpElicitationIngest(): void {
  useEffect(startAcpElicitationIngest, [])
}
