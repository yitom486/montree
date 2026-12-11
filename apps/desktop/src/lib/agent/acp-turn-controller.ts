import { createChatTurnController } from '@yitom/chat-session'
import { appApi } from '@/api/app-api'
import {
  canonicalRuntimeKey,
  getRuntimeSessionView,
  threadAgentSessionForRuntime,
  useAcpUiStore,
} from '@/stores/acp-ui-store'

export interface TurnIdentity {
  scopeId: string
  threadId: string
  runtimeId: string
  sessionId: string | null
  routeGeneration: number
  sessionGeneration: number
  threadSessionGeneration: number
}

let routeGeneration = 0
let sessionGeneration = 0
const threadSessionGenerations = new Map<string, number>()
const reconnectingThreads = new Map<string, number>()
const controllers = new Map<string, ReturnType<typeof createChatTurnController>>()

function controllerKey(scope: string, threadId: string): string {
  return `${scope}:${threadId}`
}

function bumpThreadSessionGeneration(threadId: string): void {
  if ((reconnectingThreads.get(threadId) ?? 0) > 0) return
  const nextGen = (threadSessionGenerations.get(threadId) ?? 0) + 1
  threadSessionGenerations.set(threadId, nextGen)
  const suffix = `:${threadId}`
  for (const [key, controller] of controllers.entries()) {
    if (key.endsWith(suffix)) {
      controller.invalidateSendIfStale()
    }
  }
}

/**
 * 在当前回合内部执行受控的透明重连（如发送遇到 ACP_NOT_CONNECTED 时）：
 * 期间暂缓该线程的会话代际递增与发送锁释放，防止重连过程中的
 * disconnected → connecting → connected 状态切换把当前回合误判为失效。
 */
export async function runWithAcpTurnReconnect<T>(
  threadId: string,
  fn: () => Promise<T>,
): Promise<T> {
  reconnectingThreads.set(threadId, (reconnectingThreads.get(threadId) ?? 0) + 1)
  try {
    return await fn()
  } finally {
    const next = (reconnectingThreads.get(threadId) ?? 1) - 1
    if (next <= 0) reconnectingThreads.delete(threadId)
    else reconnectingThreads.set(threadId, next)
  }
}

useAcpUiStore.subscribe((next, previous) => {
  const routeChanged =
    next.activeThreadId !== previous.activeThreadId ||
    next.selectedRuntimeId !== previous.selectedRuntimeId
  const sessionChanged = next.sessionId !== previous.sessionId

  if (routeChanged) {
    routeGeneration += 1
  }
  if (sessionChanged) {
    sessionGeneration += 1
    // 同线程同运行时下替换或清空 sessionId：只作废该线程，不打断后台其他线程
    if (!routeChanged) {
      bumpThreadSessionGeneration(next.activeThreadId)
    }
  }

  // 检测线程绑定的 sessionId 变更或所属运行时断开/出错，精准作废对应线程的旧回合
  const prevThreadById = new Map(previous.threads.map((t) => [t.id, t]))
  for (const thread of next.threads) {
    const prevThread = prevThreadById.get(thread.id)
    if (!prevThread) continue
    const rid = canonicalRuntimeKey(thread.runtimeId)
    const prevSid = threadAgentSessionForRuntime(prevThread, rid)
    const nextSid = threadAgentSessionForRuntime(thread, rid)
    if (prevSid !== nextSid) {
      bumpThreadSessionGeneration(thread.id)
      continue
    }
    const prevStatus = getRuntimeSessionView(previous, rid).status
    const nextStatus = getRuntimeSessionView(next, rid).status
    if (
      prevStatus !== nextStatus &&
      (nextStatus === 'disconnected' || nextStatus === 'error')
    ) {
      bumpThreadSessionGeneration(thread.id)
    }
  }
})

/**
 * 窗口内按 `(scope, threadId)` 持有独立发送锁：
 * - 同线程在 docked 与 floating 实例间共享单 flight；
 * - 切到另一线程或另一运行时可立即并发发送，互不阻塞或作废后台进行中的回合。
 */
export function getAcpTurnController(threadId?: string) {
  const scope = appApi.getWindowScopeId()
  const tid = threadId ?? useAcpUiStore.getState().activeThreadId
  const key = controllerKey(scope, tid)
  let controller = controllers.get(key)
  if (!controller) {
    controller = createChatTurnController()
    controllers.set(key, controller)
  }
  return controller
}

export function captureAcpTurnIdentity(threadId?: string): TurnIdentity {
  const state = useAcpUiStore.getState()
  const tid = threadId ?? state.activeThreadId
  const thread = state.threads.find((t) => t.id === tid)
  const isActive = tid === state.activeThreadId
  const rid = isActive
    ? canonicalRuntimeKey(state.selectedRuntimeId)
    : canonicalRuntimeKey(thread?.runtimeId ?? state.selectedRuntimeId)
  const boundSid = thread ? threadAgentSessionForRuntime(thread, rid) : null
  const runtimeSid = isActive ? state.sessionId : getRuntimeSessionView(state, rid).sessionId
  const sid = isActive ? state.sessionId : (boundSid ?? runtimeSid)
  return {
    scopeId: appApi.getWindowScopeId(),
    threadId: tid,
    runtimeId: rid,
    sessionId: sid,
    routeGeneration,
    sessionGeneration,
    threadSessionGeneration: threadSessionGenerations.get(tid) ?? 0,
  }
}

/** Connection preparation may replace sessionId; it must never replace the intended route. */
export function isAcpTurnRouteCurrent(identity: TurnIdentity): boolean {
  const current = captureAcpTurnIdentity()
  return (
    current.scopeId === identity.scopeId &&
    current.threadId === identity.threadId &&
    current.runtimeId === identity.runtimeId &&
    current.routeGeneration === identity.routeGeneration
  )
}

export function isAcpTurnIdentityCurrent(identity: TurnIdentity): boolean {
  const current = captureAcpTurnIdentity()
  return (
    isAcpTurnRouteCurrent(identity) &&
    current.sessionId === identity.sessionId &&
    current.sessionGeneration === identity.sessionGeneration
  )
}

/**
 * 已发出回合的后台收尾校验：允许用户切到别的线程或别的 Agent 运行时，
 * 只要目标线程仍存在且该线程的会话代际未被替换/断连，回合结果仍应正常归档到原线程。
 */
export function isAcpTurnTargetCurrent(identity: TurnIdentity): boolean {
  if (appApi.getWindowScopeId() !== identity.scopeId) return false
  const state = useAcpUiStore.getState()
  const thread = state.threads.find((t) => t.id === identity.threadId)
  if (!thread) return false
  return (threadSessionGenerations.get(identity.threadId) ?? 0) === identity.threadSessionGeneration
}
