import { MONTREE_SETTLE_COMPLETE_KIND } from '@yitom/contracts'
import {
  MONTREE_PROMPT_COMPLETE_KIND,
  type AcpDurableSessionEvent,
} from '../../../contracts/acp'
import { acpApi } from '@/api/acp-api'
import { STREAM_FLUSH_MS, StreamCoalescer, isCoalescableAgentChunk } from '@/lib/agent/stream-coalescer'
import {
  useAcpUiStore,
  selectActiveThreadAgentSessionId,
  canonicalRuntimeKey,
  findThreadForSession,
  getRuntimeSessionView,
  threadAgentSessionForRuntime,
  type AcpUiStore,
} from '@/stores/acp-ui-store'
import { useAnnotationAgentStore, annotationOwnsSessionId } from '@/stores/annotation-agent-store'
import { subsessionOwnsSessionId, accumulateSubsessionUpdate, isSubsessionPrompting } from '@/lib/agent/acp-subsession'

/**
 * ACP 流式推送应用级宿主（与组件挂载脱钩，支持多运行时并发后台流）。
 *
 * 原则：后端事件推送流的生命周期由应用自己管理，不由某个面板的挂载与否决定。
 * 每个线程独立持有流式合并缓冲，按 `(runtimeId, sessionId)` 精确投递至归属线程，
 * 切换 Agent 或切换线程时后台流持续写入对应线程且互不污染。
 *
 * 实例级 UI 状态（各 AgentPanel 的认证弹窗）通过回调注册表清理——
 * 注册只登记回调，不控制订阅生命周期，实例来去自由。
 */

interface StreamAuthResetter {
  resetAuthUi: (runtimeId?: string) => void
}

interface ThreadStreamBuffer {
  coalescer: StreamCoalescer
  timer: ReturnType<typeof setTimeout> | null
  owner: { threadId: string; sessionId: string | null; runtimeId: string }
}

const authResetters = new Set<StreamAuthResetter>()

/** 各 AgentPanel 实例登记认证弹窗清理回调；只登记，不影响订阅启停 */
export function registerStreamAuthReset(resetter: StreamAuthResetter): () => void {
  authResetters.add(resetter)
  return () => {
    authResetters.delete(resetter)
  }
}

const streamBuffers = new Map<string, ThreadStreamBuffer>()
let stopStreamHost: (() => void) | null = null

function flushSingleThreadBuffer(threadId: string): void {
  const buf = streamBuffers.get(threadId)
  if (!buf) return
  if (buf.timer) {
    clearTimeout(buf.timer)
    buf.timer = null
  }
  streamBuffers.delete(threadId)
  const owner = buf.owner
  const text = buf.coalescer.flush()
  if (!text) return

  const host = useAcpUiStore.getState()
  const thread = host.threads.find((t) => t.id === owner.threadId)
  if (!thread) return
  const boundSid = threadAgentSessionForRuntime(thread, owner.runtimeId)
  const runtimeSid = getRuntimeSessionView(host, owner.runtimeId).sessionId
  const currentSid =
    boundSid ?? (host.activeThreadId === owner.threadId ? runtimeSid : null)
  // 同线程换 session 后旧 session 缓冲必须丢弃，绝不混入新 session 正文
  if (owner.sessionId !== null && currentSid !== owner.sessionId) return
  if (owner.sessionId === null && boundSid !== null) return
  host.applySessionUpdate(
    { sessionUpdate: 'agent_message_chunk', content: [{ type: 'text', text }] },
    { threadId: owner.threadId, runtimeId: owner.runtimeId },
  )
}

/** 各发送/取消/断开路径先冲刷再收尾，否则尾部 chunk 可能丢失或错序 */
export function flushAcpStreamBuffer(threadId?: string): void {
  if (threadId) {
    flushSingleThreadBuffer(threadId)
    return
  }
  for (const tid of [...streamBuffers.keys()]) {
    flushSingleThreadBuffer(tid)
  }
}

function scheduleStreamFlush(threadId: string): void {
  const buf = streamBuffers.get(threadId)
  if (!buf || buf.timer) return
  buf.timer = setTimeout(() => flushSingleThreadBuffer(threadId), STREAM_FLUSH_MS)
}

function findFallbackThreadForRuntime(
  state: AcpUiStore,
  runtimeId: string,
): string | null {
  const targetRid = canonicalRuntimeKey(runtimeId)
  const selectedRid = canonicalRuntimeKey(state.selectedRuntimeId)
  if (targetRid === selectedRid) {
    const active = state.threads.find((t) => t.id === state.activeThreadId)
    if (active && canonicalRuntimeKey(active.runtimeId) === targetRid) {
      return active.id
    }
  }
  const matching = state.threads
    .filter((t) => canonicalRuntimeKey(t.runtimeId) === targetRid)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  return matching[0]?.id ?? null
}

function resolveMainUpdateTarget(
  mainStore: AcpUiStore,
  rawRuntimeId?: string,
  rawSessionId?: string,
): { threadId: string; runtimeId: string; sessionId: string | null } | null {
  const eventRid = rawRuntimeId ? canonicalRuntimeKey(rawRuntimeId) : undefined
  const selectedRid = canonicalRuntimeKey(mainStore.selectedRuntimeId)
  const sid = rawSessionId?.trim() || undefined

  if (sid) {
    // 1. 优先按线程持久化分桶匹配（精确支持后台多运行时、非活跃线程）
    const owned = findThreadForSession(mainStore.threads, sid, eventRid, mainStore.activeThreadId)
    if (owned) {
      return {
        threadId: owned.thread.id,
        runtimeId: eventRid ?? owned.runtimeId,
        sessionId: sid,
      }
    }

    // 2. 尚未写回 thread.agentSessionIds 的短窗口：按各运行时 live sessionId 匹配
    if ((!eventRid || eventRid === selectedRid) && mainStore.sessionId === sid) {
      return {
        threadId: mainStore.activeThreadId,
        runtimeId: selectedRid,
        sessionId: sid,
      }
    }
    for (const [rid, view] of Object.entries(mainStore.runtimeStates)) {
      if (eventRid && rid !== eventRid) continue
      if (view.sessionId === sid) {
        const tid = findFallbackThreadForRuntime(mainStore, rid)
        if (tid) return { threadId: tid, runtimeId: rid, sessionId: sid }
      }
    }

    // 3. 兼容单测或首个尚未 setSession 的事件：仅当目标运行时当前无绑定 sessionId 且无他线程拥有时放行
    const targetRid = eventRid ?? selectedRid
    if (targetRid === selectedRid) {
      const activeMainSid = selectActiveThreadAgentSessionId(mainStore) ?? mainStore.sessionId
      const ownedByOtherThread = mainStore.threads.some(
        (thread) =>
          thread.id !== mainStore.activeThreadId &&
          Object.values(thread.agentSessionIds ?? {}).includes(sid),
      )
      if (!activeMainSid && !ownedByOtherThread) {
        return {
          threadId: mainStore.activeThreadId,
          runtimeId: selectedRid,
          sessionId: null,
        }
      }
      return null
    }
    return null
  }

  // 全局广播（无 sessionId）
  const targetRid = eventRid ?? selectedRid
  const tid =
    targetRid === selectedRid
      ? mainStore.activeThreadId
      : findFallbackThreadForRuntime(mainStore, targetRid)
  if (!tid) return null
  const activeSid =
    targetRid === selectedRid
      ? (selectActiveThreadAgentSessionId(mainStore) ?? mainStore.sessionId)
      : (getRuntimeSessionView(mainStore, targetRid).sessionId ?? null)
  return { threadId: tid, runtimeId: targetRid, sessionId: activeSid }
}

function processSessionUpdateEvent(event: {
  runtimeId?: string
  sessionId?: string
  seq?: number
  update: Record<string, unknown>
}): void {
  const eventSessionId = event.sessionId ?? ''
  const updateKind =
    typeof event.update?.sessionUpdate === 'string' ? event.update.sessionUpdate : ''

  // 带主进程单调序号的事件先按 (runtimeId, sessionId) 去重，防止重载回放与实时推送重复写入
  if (eventSessionId && typeof event.seq === 'number' && event.seq > 0) {
    const preStore = useAcpUiStore.getState()
    const owned = findThreadForSession(
      preStore.threads,
      eventSessionId,
      event.runtimeId,
      preStore.activeThreadId,
    )
    const dedupRid = event.runtimeId
      ? canonicalRuntimeKey(event.runtimeId)
      : (owned?.runtimeId ?? canonicalRuntimeKey(preStore.selectedRuntimeId))
    if (!preStore.recordSessionSeq(dedupRid, eventSessionId, event.seq)) {
      return
    }
  }

  if (updateKind === MONTREE_PROMPT_COMPLETE_KIND) {
    const ann = useAnnotationAgentStore.getState()
    if (annotationOwnsSessionId(ann, eventSessionId)) return
    if (subsessionOwnsSessionId(eventSessionId)) return
    if (!eventSessionId) return
    const mainStore = useAcpUiStore.getState()
    const target = resolveMainUpdateTarget(mainStore, event.runtimeId, eventSessionId)
    if (!target) return
    flushAcpStreamBuffer(target.threadId)
    useAcpUiStore.getState().finishStreaming(target.threadId)
    return
  }

  if (updateKind === MONTREE_SETTLE_COMPLETE_KIND) {
    const mainStore = useAcpUiStore.getState()
    const target = resolveMainUpdateTarget(mainStore, event.runtimeId, eventSessionId)
    if (!target) return
    flushAcpStreamBuffer(target.threadId)
    useAcpUiStore
      .getState()
      .applySessionUpdate(event.update, { threadId: target.threadId, runtimeId: target.runtimeId })
    return
  }

  const ann = useAnnotationAgentStore.getState()
  if (annotationOwnsSessionId(ann, eventSessionId)) {
    ann.applySessionUpdate(event.update)
    return
  }
  if (ann.capturing) {
    ann.applySessionUpdate(event.update)
    return
  }
  if (subsessionOwnsSessionId(eventSessionId) || isSubsessionPrompting()) {
    accumulateSubsessionUpdate(eventSessionId, event.update)
    return
  }

  const mainStore = useAcpUiStore.getState()
  const target = resolveMainUpdateTarget(mainStore, event.runtimeId, eventSessionId)
  if (!target) return

  const chunkText = isCoalescableAgentChunk(event.update)
  if (chunkText) {
    let buf = streamBuffers.get(target.threadId)
    if (
      buf &&
      (buf.owner.sessionId !== target.sessionId || buf.owner.runtimeId !== target.runtimeId)
    ) {
      flushSingleThreadBuffer(target.threadId)
      buf = undefined
    }
    if (!buf) {
      buf = {
        coalescer: new StreamCoalescer(),
        timer: null,
        owner: {
          threadId: target.threadId,
          sessionId: target.sessionId,
          runtimeId: target.runtimeId,
        },
      }
      streamBuffers.set(target.threadId, buf)
    }
    buf.coalescer.push(chunkText)
    scheduleStreamFlush(target.threadId)
    return
  }

  flushAcpStreamBuffer(target.threadId)
  mainStore.applySessionUpdate(event.update, {
    threadId: target.threadId,
    runtimeId: target.runtimeId,
  })
}

/** 重载恢复或切回后，把主进程持久化事件日志按序重放进同一去重/路由管线并立即冲刷。 */
export function replayDurableEventsIntoHost(events: AcpDurableSessionEvent[]): void {
  if (!events.length) return
  for (const event of events) {
    processSessionUpdateEvent({
      runtimeId: event.runtimeId,
      sessionId: event.sessionId,
      seq: event.seq,
      update: event.update,
    })
  }
  flushAcpStreamBuffer()
}

/**
 * 启动流式宿主（幂等）。调用方（App 根 `useAcpStreamHost`）持有返回的 stop，
 * 在 effect cleanup 中调用；重复 start 不会重复订阅。
 */
export function startAcpStreamHost(): () => void {
  if (stopStreamHost) return stopStreamHost

  const offStatus = acpApi.onStatusChanged((event) => {
    const preStore = useAcpUiStore.getState()
    const eventRid = event.runtimeId ? canonicalRuntimeKey(event.runtimeId) : undefined
    if (
      event.status === 'connected' &&
      eventRid &&
      eventRid !== canonicalRuntimeKey(preStore.selectedRuntimeId) &&
      !preStore.threads.some((t) => canonicalRuntimeKey(t.runtimeId) === eventRid)
    ) {
      preStore.adoptDetectedDefaultRuntime(eventRid)
    }
    const store = useAcpUiStore.getState()
    store.setStatus(event.status, event.errorMessage, undefined, eventRid)
    if (event.sessionId) store.setSession(event.sessionId, undefined, eventRid)
    if (event.status === 'disconnected') {
      // 清「当前连接」；勿清 thread.agentSessionIds（setSession(null) 已按运行时保留）
      store.setSession(null, undefined, eventRid)
      if (eventRid) {
        const latest = useAcpUiStore.getState()
        for (const thread of latest.threads) {
          if (canonicalRuntimeKey(thread.runtimeId) !== eventRid) continue
          flushAcpStreamBuffer(thread.id)
          if (latest.promptingByThread[thread.id] || thread.id === latest.activeThreadId) {
            useAcpUiStore.getState().finishStreaming(thread.id)
          }
        }
      } else {
        flushAcpStreamBuffer()
        store.finishStreaming()
      }
      for (const resetter of authResetters) resetter.resetAuthUi(eventRid)
      // 批注：保留 agentSessionIds，仅标记 stale，重连后 session/load 续上
      useAnnotationAgentStore.getState().markSessionsStale()
    }
  })

  const offUpdate = acpApi.onSessionUpdate((event) => {
    processSessionUpdateEvent(event)
  })

  const stop = () => {
    if (stopStreamHost !== stop) return
    flushAcpStreamBuffer()
    offStatus()
    offUpdate()
    streamBuffers.clear()
    stopStreamHost = null
  }
  stopStreamHost = stop
  return stop
}

/** 仅单测用：复位宿主（关订阅、清缓冲） */
export function resetAcpStreamHostForTests(): void {
  stopStreamHost?.()
  streamBuffers.clear()
  authResetters.clear()
}
