import { MONTREE_BOOTSTRAP_VERSION } from './montree-static-skill'

const STORAGE_KEY = 'montree-acp-bootstrap-sent/v1'
const MAX_PERSISTED_BOOTSTRAP_SESSIONS = 100

/**
 * 持久化记录已下发过完整 Montree bootstrap 的 ACP 会话与规则版本。
 * 即使窗口刷新、应用重启或断开重连后恢复同一 sessionId，只要规则版本未变化，
 * 就不再重复灌入整份 `<montree-client>`。
 */
let sentSessions = new Map<string, string>()
let cacheLoaded = false
const pendingBootstrapSessions = new Map<string, string>()

function readPersistedMap(): Map<string, string> {
  const map = new Map<string, string>()
  if (typeof localStorage === 'undefined' || typeof localStorage.getItem !== 'function') {
    return map
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return map
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return map
    for (const item of parsed) {
      if (
        Array.isArray(item) &&
        item.length === 2 &&
        typeof item[0] === 'string' &&
        item[0].trim() &&
        typeof item[1] === 'string' &&
        item[1].trim()
      ) {
        map.set(item[0], item[1])
      }
    }
  } catch {
    // 忽略损坏或受限的本地存储
  }
  return map
}

function writePersistedMap(map: Map<string, string>): void {
  if (typeof localStorage === 'undefined' || typeof localStorage.setItem !== 'function') {
    return
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(map.entries())))
  } catch {
    // 存储配额不足或只读环境时退化为仅内存缓存
  }
}

function ensureLoaded(): Map<string, string> {
  if (!cacheLoaded) {
    sentSessions = readPersistedMap()
    cacheLoaded = true
  }
  return sentSessions
}

export function shouldSendSessionBootstrap(
  sessionId: string,
  version: string = MONTREE_BOOTSTRAP_VERSION,
): boolean {
  const cleanId = sessionId.trim()
  if (!cleanId) return true
  return ensureLoaded().get(cleanId) !== version
}

export function markSessionBootstrapSent(
  sessionId: string,
  version: string = MONTREE_BOOTSTRAP_VERSION,
): void {
  const cleanId = sessionId.trim()
  if (!cleanId) return
  const map = ensureLoaded()
  if (map.has(cleanId)) map.delete(cleanId)
  map.set(cleanId, version)
  while (map.size > MAX_PERSISTED_BOOTSTRAP_SESSIONS) {
    const oldest = map.keys().next().value
    if (!oldest) break
    map.delete(oldest)
  }
  writePersistedMap(map)
}

export function markSessionBootstrapPending(
  sessionId: string,
  version: string = MONTREE_BOOTSTRAP_VERSION,
): void {
  const cleanId = sessionId.trim()
  if (!cleanId) return
  pendingBootstrapSessions.set(cleanId, version)
}

export function clearSessionBootstrapPending(sessionId: string): void {
  const cleanId = sessionId.trim()
  if (!cleanId) return
  pendingBootstrapSessions.delete(cleanId)
}

/** 仅把已实际带 bootstrap 发起的在途会话提交为已发送（实时收尾早于 IPC 返回时避免下一轮重复灌入）。 */
export function commitPendingSessionBootstrap(sessionId: string): boolean {
  const cleanId = sessionId.trim()
  if (!cleanId) return false
  const version = pendingBootstrapSessions.get(cleanId)
  if (!version) return false
  pendingBootstrapSessions.delete(cleanId)
  markSessionBootstrapSent(cleanId, version)
  return true
}

export function resetSessionBootstrap(sessionId?: string): void {
  const map = ensureLoaded()
  if (sessionId) {
    const cleanId = sessionId.trim()
    map.delete(cleanId)
    pendingBootstrapSessions.delete(cleanId)
  } else {
    map.clear()
    pendingBootstrapSessions.clear()
  }
  writePersistedMap(map)
}

/** 仅用于单测模拟进程重启：清空内存视图并从 localStorage 重新惰性加载。 */
export function reloadSessionBootstrapCacheForTests(): void {
  sentSessions = new Map<string, string>()
  cacheLoaded = false
  pendingBootstrapSessions.clear()
}
