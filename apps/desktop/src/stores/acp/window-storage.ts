import type { StateStorage } from 'zustand/middleware'

export const LEGACY_CHAT_KEY = 'montree-acp-ui'
export const ACP_SESSION_SEQ_KEY = 'montree-acp-seq/v1'
const MAX_PERSISTED_SESSION_SEQS = 64

export function windowChatStorageKey(scopeId: string): string {
  return windowStorageKey(LEGACY_CHAT_KEY, scopeId)
}

export function windowStorageKey(key: string, scopeId: string): string {
  return scopeId === 'main' ? key : `${key}:${scopeId}`
}

function getSessionStorageSafe(): Storage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null
  } catch {
    return null
  }
}

/**
 * 窗口会话级事件序号游标（落 `sessionStorage`）：
 * - 渲染进程重载时保留，防止从 `seq=0` 重复回放已持久化的历史消息；
 * - 窗口关闭或应用重启时自动清空，不与新主进程实例产生陈旧序号冲突。
 */
export function readPersistedSessionSeqMap(scopeId: string): Record<string, number> {
  const store = getSessionStorageSafe()
  if (!store) return {}
  try {
    const raw = store.getItem(windowStorageKey(ACP_SESSION_SEQ_KEY, scopeId))
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) {
        out[k] = v
      }
    }
    return out
  } catch {
    return {}
  }
}

export function writePersistedSessionSeqMap(
  scopeId: string,
  seqMap: Record<string, number>,
): void {
  const store = getSessionStorageSafe()
  if (!store) return
  try {
    const entries = Object.entries(seqMap).filter(
      ([, v]) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0,
    )
    const bounded = entries.slice(-MAX_PERSISTED_SESSION_SEQS)
    store.setItem(
      windowStorageKey(ACP_SESSION_SEQ_KEY, scopeId),
      JSON.stringify(Object.fromEntries(bounded)),
    )
  } catch {
    // 忽略受限环境或配额错误
  }
}

export function clearPersistedSessionSeqMap(scopeId: string): void {
  const store = getSessionStorageSafe()
  if (!store) return
  try {
    store.removeItem(windowStorageKey(ACP_SESSION_SEQ_KEY, scopeId))
  } catch {
    // 忽略受限环境错误
  }
}

/** 新窗口只继承界面/运行时偏好，历史与会话标识永远从自己的分区读取。 */
export function createWindowChatStorage(storage: Storage, scopeId: string): StateStorage {
  return {
    getItem(key) {
      const own = storage.getItem(key)
      if (own !== null || scopeId === 'main') return own
      try {
        const legacy = JSON.parse(storage.getItem(LEGACY_CHAT_KEY) ?? 'null')
        if (!legacy?.state) return null
        const { panelOpen, hudDisplayMode, selectedRuntimeId, preferredConfigByRuntime } = legacy.state
        return JSON.stringify({ state: { panelOpen, hudDisplayMode, selectedRuntimeId, preferredConfigByRuntime }, version: legacy.version })
      } catch { return null }
    },
    setItem: (key, value) => storage.setItem(key, value),
    removeItem: (key) => storage.removeItem(key),
  }
}
