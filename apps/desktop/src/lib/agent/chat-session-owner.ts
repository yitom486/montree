import {
  createChatSessionStore,
  type ChatSessionSnapshot,
  type ChatSessionStore,
  type ChatStoragePort,
} from '@yitom/chat-session'
import { appApi } from '@/api/app-api'
import { DEFAULT_ACP_RUNTIME_ID } from '@yitom/contracts'
import {
  readPersistedSessionSeqMap, windowChatStorageKey, windowStorageKey, writePersistedSessionSeqMap,
} from '@/stores/acp/window-storage'
import { enrichReaderToolMessage, finalizeReaderMessages } from '@/lib/agent/reader-chat'

/**
 * Package owns feed history. The host persists only product metadata in a separate key.
 * authorityVersion marks the one-time transition from legacy dual-write snapshots.
 */
export const OWNED_CHAT_SESSION_STORAGE_KEY = 'montree-chat-session/v1'
export const OWNED_CHAT_SESSION_STORAGE_VERSION = 1

interface OwnedStorageEnvelope {
  version: number
  authorityVersion?: number
  checkpointId?: string
  snapshot: ChatSessionSnapshot
}

/** localStorage 缺失（node 单测环境）时的进程内回落，保证不抛且同进程可 round-trip。 */
const memoryRaw = new Map<string, string>()

function readRaw(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return memoryRaw.get(key) ?? null
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeRaw(key: string, raw: string): boolean {
  try {
    if (typeof localStorage === 'undefined') {
      memoryRaw.set(key, raw)
    } else {
      localStorage.setItem(key, raw)
    }
    return true
  } catch {
    return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 存储内容来自旧版本或外部修改；至少保证恢复后的线程与正文可安全读取。 */
function isSnapshot(value: unknown): value is ChatSessionSnapshot {
  if (!isRecord(value) || !Array.isArray(value.threads) || value.threads.length === 0) return false
  if (value.activeThreadId !== null && typeof value.activeThreadId !== 'string') return false
  if (!isRecord(value.modelConfig) || typeof value.modelConfig.runtimeId !== 'string') return false
  if (value.modelConfig.modelId !== undefined && typeof value.modelConfig.modelId !== 'string') return false
  if (value.modelConfig.thinkingLevel !== undefined && typeof value.modelConfig.thinkingLevel !== 'string') return false
  const ids = new Set<string>()
  return value.threads.every((thread: unknown) => {
    if (!isRecord(thread) || typeof thread.id !== 'string' || !thread.id || ids.has(thread.id)) return false
    ids.add(thread.id)
    if (typeof thread.runtimeId !== 'string' || typeof thread.title !== 'string') return false
    if (thread.hostThreadId !== undefined && typeof thread.hostThreadId !== 'string') return false
    if (!isRecord(thread.feed) || typeof thread.feed.turnSettled !== 'boolean' || !Array.isArray(thread.feed.messages)) return false
    return thread.feed.messages.every((message: unknown) =>
      isRecord(message) && typeof message.id === 'string' && typeof message.text === 'string' &&
      typeof message.role === 'string' && ['user', 'agent', 'thought', 'tool', 'plan', 'system'].includes(message.role) &&
      typeof message.createdAt === 'number' && Number.isFinite(message.createdAt) &&
      (message.attachments === undefined || Array.isArray(message.attachments)),
    )
  })
}

type SavedThread = ChatSessionSnapshot['threads'][number]
type SavedMessage = SavedThread['feed']['messages'][number]
const MAX_MESSAGES = 300
const INCREMENTAL_THRESHOLD = 256 * 1024

// Owner dispatch and storage.save are synchronous. Couple the update and its
// replay cursor in one record, without advancing a cursor before the write.
let applying: { key: string; seq: number; failed: boolean } | undefined
export function persistChatEvent(key: string, seq: number, dispatch: () => void): boolean {
  const previous = applying
  const current = { key, seq, failed: false }
  applying = current
  try {
    dispatch()
    return !current.failed
  } finally {
    applying = previous
  }
}

function windowLifetime(scope: string): string | undefined {
  try {
    const key = windowStorageKey('montree-chat-lifetime/v1', scope)
    const id = sessionStorage.getItem(key)
    if (id) return id
    const fresh = crypto.randomUUID()
    sessionStorage.setItem(key, fresh)
    return fresh
  } catch {
    return undefined
  }
}

function persistedMessage(message: SavedMessage) {
  return {
    ...message, streaming: false,
    ...(message.attachments ? { attachments: message.attachments.map(attachment =>
      attachment.previewUrl?.startsWith('blob:') ? { ...attachment, previewUrl: undefined } : attachment,
    ) } : {}),
  }
}

// The store replaces edited messages immutably. Reference unchanged entries in the
// last full snapshot by position, never in the previous delta. One write suffices
// before the ACP replay cursor advances, even when the renderer exits mid-turn.
function canWritePending(snapshot: ChatSessionSnapshot, base: ChatSessionSnapshot) {
  if (snapshot.threads.length !== base.threads.length ||
      !snapshot.threads.every((t, i) => t.id === base.threads[i]?.id)) return false
  if (snapshot.threads.some(t => t.feed.messages.some(m => m.streaming))) return true
  // Connecting a runtime can append several system notices before the user
  // message. Keep these small too, without delaying a user edit or turn end.
  return snapshot.threads.every((t, i) => {
    const previous = base.threads[i]!.feed
    if (previous === t.feed) return true
    const messages = t.feed.messages
    return previous.turnSettled === t.feed.turnSettled && messages.length > previous.messages.length &&
      previous.messages.every((m, j) => m === messages[j]) &&
      messages.slice(previous.messages.length).every(m => m.role === 'system')
  })
}

function encodePending(snapshot: ChatSessionSnapshot, base: OwnedStorageEnvelope, scope: string): string {
  const threads = snapshot.threads.map((thread, i) => {
    const previous = base.snapshot.threads[i]!
    if (thread === previous) return i
    const indices = new Map(previous.feed.messages.slice(-MAX_MESSAGES).map((m, index) => [m, index]))
    const messages = thread.feed.messages.slice(-MAX_MESSAGES).map(m => indices.get(m) ?? persistedMessage(m))
    return { ...thread, feed: { ...thread.feed, messages } }
  })
  const cursors = readPersistedSessionSeqMap(scope)
  if (applying && applying.seq > 0) cursors[applying.key] = applying.seq
  return JSON.stringify({ ...snapshot, checkpointId: base.checkpointId, threads, cursors, lifetime: windowLifetime(scope) })
}

function recoverPending(base: OwnedStorageEnvelope, raw: string | null, scope: string): ChatSessionSnapshot {
  if (!raw || !base.checkpointId) return base.snapshot
  try {
    const pending: unknown = JSON.parse(raw)
    const originals = base.snapshot.threads
    if (!isRecord(pending) || pending.checkpointId !== base.checkpointId ||
        !Array.isArray(pending.threads) || pending.threads.length !== originals.length) return base.snapshot
    const threads = pending.threads.map((entry: unknown, index: number) => {
      const original = originals[index]!
      if (entry === index) return original
      if (!isRecord(entry) || entry.id !== original.id || !isRecord(entry.feed) ||
          !Array.isArray(entry.feed.messages) || entry.feed.messages.length > MAX_MESSAGES) return null
      const messages = entry.feed.messages.map((message: unknown) =>
        typeof message === 'number' ? original.feed.messages[message] : message)
      return { ...entry, feed: { ...entry.feed, messages } }
    })
    const snapshot = { activeThreadId: pending.activeThreadId, modelConfig: pending.modelConfig, threads }
    if (!isSnapshot(snapshot)) return base.snapshot
    // Only the same window of the same running application can replay this journal.
    if (typeof pending.lifetime === 'string' && pending.lifetime === windowLifetime(scope) && isRecord(pending.cursors)) {
      const cursors = readPersistedSessionSeqMap(scope)
      for (const [key, seq] of Object.entries(pending.cursors)) {
        if (typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0 && key.includes(':')) cursors[key] = seq
      }
      writePersistedSessionSeqMap(scope, cursors)
    }
    return snapshot
  } catch {
    return base.snapshot
  }
}

/** main 保留旧键兼容历史；其它窗口只读写自己的分区，绝不回退主窗口历史。 */
export function createOwnedChatSessionStorage(scopeId = appApi.getWindowScopeId()): ChatStoragePort {
  const key = windowStorageKey(OWNED_CHAT_SESSION_STORAGE_KEY, scopeId)
  const pendingKey = windowStorageKey('montree-chat-pending/v1', scopeId)
  let base: OwnedStorageEnvelope | undefined
  let lastSaved: ChatSessionSnapshot | undefined
  let checkedPrimary = false
  let hasPending = false
  const restore = (entry: OwnedStorageEnvelope, large: boolean) => {
    base = large && entry.checkpointId ? entry : undefined
    const pending = readRaw(pendingKey)
    hasPending = Boolean(pending)
    return base ? recoverPending(base, pending, scopeId) : entry.snapshot
  }
  const parse = (raw: string | null): OwnedStorageEnvelope | null => {
    try {
      const value: unknown = raw ? JSON.parse(raw) : null
      return isRecord(value) && value.version === OWNED_CHAT_SESSION_STORAGE_VERSION && isSnapshot(value.snapshot)
        ? value as unknown as OwnedStorageEnvelope : null
    } catch { return null }
  }
  return {
    load(): ChatSessionSnapshot | null {
      try {
        const raw = readRaw(key)
        const parsed = parse(raw)
        checkedPrimary = !raw || Boolean(parsed)
        if (parsed?.authorityVersion === 1) return restore(parsed, raw!.length >= INCREMENTAL_THRESHOLD)
        const backup = readRaw(`${key}:last-good`)
        const lastGood = parse(backup)
        if (!parsed && lastGood) return restore(lastGood, backup!.length >= INCREMENTAL_THRESHOLD)
        // Old host key is an immutable migration backup: metadata now uses a new key.
        // Only this window's legacy key is consulted, never the main-window fallback.
        const legacyRaw = readRaw(windowChatStorageKey(scopeId))
        const legacy: unknown = legacyRaw ? JSON.parse(legacyRaw) : null
        if (isRecord(legacy) && isRecord(legacy.state) && Array.isArray(legacy.state.threads)) {
          const legacyState = legacy.state
          const legacyThreads = legacy.state.threads
          // An explicitly empty legacy history is authoritative too; never resurrect
          // an old nonempty mirror after the user cleared the host's thread list.
          if (legacyThreads.length === 0) return null
          const threads = legacyThreads.filter(isRecord).map(thread => ({
            id: thread.id, hostThreadId: thread.id,
            runtimeId: thread.runtimeId || DEFAULT_ACP_RUNTIME_ID, title: thread.title,
            feed: { messages: Array.isArray(thread.messages) ? thread.messages.map(message =>
              isRecord(message) ? { ...message, streaming: false } : message,
            ) : thread.messages, turnSettled: false },
          }))
          const snapshot = {
            threads,
            activeThreadId: threads.some(thread => thread.id === legacyState.activeThreadId)
              ? legacyState.activeThreadId : threads[0]?.id,
            modelConfig: { runtimeId: legacyState.selectedRuntimeId || DEFAULT_ACP_RUNTIME_ID },
          }
          if (isSnapshot(snapshot)) {
            const migrated = { version: OWNED_CHAT_SESSION_STORAGE_VERSION, authorityVersion: 1, snapshot }
            const encoded = JSON.stringify(migrated)
            if (raw && !parsed && !readRaw(`${key}:corrupt-backup`)) writeRaw(`${key}:corrupt-backup`, raw)
            writeRaw(key, encoded)
            writeRaw(`${key}:last-good`, encoded)
            return snapshot
          }
        }
        return parsed?.snapshot ?? null
      } catch {
        return parse(readRaw(key))?.snapshot ?? parse(readRaw(`${key}:last-good`))?.snapshot ?? null
      }
    },
    save(snapshot: ChatSessionSnapshot): void {
      try {
        if (lastSaved?.threads === snapshot.threads && lastSaved.activeThreadId === snapshot.activeThreadId &&
            lastSaved.modelConfig.runtimeId === snapshot.modelConfig.runtimeId &&
            lastSaved.modelConfig.modelId === snapshot.modelConfig.modelId &&
            lastSaved.modelConfig.thinkingLevel === snapshot.modelConfig.thinkingLevel) return
        if (base && canWritePending(snapshot, base.snapshot) && writeRaw(pendingKey, encodePending(snapshot, base, scopeId))) {
          hasPending = true
          lastSaved = snapshot
          return
        }
        if (!checkedPrimary) {
          const previous = readRaw(key)
          if (previous && !parse(previous) && !readRaw(`${key}:corrupt-backup`)) writeRaw(`${key}:corrupt-backup`, previous)
          checkedPrimary = true
        }
        const checkpointId = crypto.randomUUID()
        const threads = snapshot.threads.map(thread => ({ ...thread, feed: {
          ...thread.feed, messages: thread.feed.messages.slice(-MAX_MESSAGES).map(persistedMessage),
        } }))
        const envelope: OwnedStorageEnvelope = {
          version: OWNED_CHAT_SESSION_STORAGE_VERSION, authorityVersion: 1, checkpointId,
          snapshot: { ...snapshot, threads },
        }
        const next = JSON.stringify(envelope)
        if (!writeRaw(key, next)) {
          if (applying) applying.failed = true
          return
        }
        // A stale delta cannot resurrect old messages after a successful checkpoint.
        base = next.length >= INCREMENTAL_THRESHOLD ? { ...envelope, snapshot } : undefined
        lastSaved = snapshot
        writeRaw(`${key}:last-good`, next)
        if (hasPending) {
          if (typeof localStorage === 'undefined') memoryRaw.delete(pendingKey)
          else localStorage.removeItem(pendingKey)
          hasPending = false
        }
      } catch {
        if (applying) applying.failed = true
      }
    },
  }
}

const ownedStores = new Map<string, ChatSessionStore>()
const hostSnapshotProviders = new Map<string, (store: ChatSessionStore) => void>()

/** Host registers its read-only projection after initialization, for the current window only. */
export function registerOwnedChatHostSnapshotProvider(provider: (store: ChatSessionStore) => void): () => void {
  const scopeId = appApi.getWindowScopeId()
  hostSnapshotProviders.set(scopeId, provider)
  const store = ownedStores.get(scopeId)
  if (store) provider(store)
  return () => {
    if (hostSnapshotProviders.get(scopeId) === provider) hostSnapshotProviders.delete(scopeId)
  }
}

/** 正式持有单例：包芯挂载前的唯一持有口（替代 P4a `getPackageMirrorStore` 临时单例）。 */
export function getOwnedChatSessionStore(): ChatSessionStore {
  // preload 同步注入 windowScopeId，首次访问时确定分区，不能在模块导入时缓存 main。
  const scopeId = appApi.getWindowScopeId()
  let ownedStore = ownedStores.get(scopeId)
  if (!ownedStore) {
    ownedStore = createChatSessionStore({
      storage: createOwnedChatSessionStorage(scopeId),
      enrichToolMessage: enrichReaderToolMessage,
      finalizeMessages: finalizeReaderMessages,
    })
    ownedStores.set(scopeId, ownedStore)
    hostSnapshotProviders.get(scopeId)?.(ownedStore)
  }
  return ownedStore
}

/** 仅单测用：清单例 + 内存回落（localStorage 内容由调用方自行清理）。 */
export function resetOwnedChatSessionStoreForTests(): void {
  ownedStores.clear()
  memoryRaw.clear()
}
