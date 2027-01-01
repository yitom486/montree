import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type {
  AcpDurableRunState,
  AcpDurableSessionEvent,
  AcpReplaySessionEventsResult,
} from '../../../contracts/acp'

/**
 * 本地持久化会话事件 Journal（零 Electron 依赖，后续可直接抽入 `@yitom/acp-client`）。
 *
 * 职责：
 * - 为每个 `(runtimeId, sessionId)` 分配单调递增序号 `seq`；
 * - 维护有界内存环形缓冲，并异步落盘 JSONL（超阈值自动压缩轮转）；
 * - 维护每个会话的权威运行态（`idle | running | awaiting_permission | error`）；
 * - 支持渲染进程刷新/重连后通过 `replaySince(runtimeId, sessionId, sinceSeq)` 补播缺口事件。
 */

export const MAX_MEMORY_EVENTS_PER_SESSION = 4096
const MAX_REPLAY_BYTES = 8 * 1024 * 1024
export const MAX_DISK_LINES_BEFORE_COMPACT = 1200
export const COMPACT_KEEP_EVENTS = 600
export const MAX_SINGLE_EVENT_BYTES = 256 * 1024

export interface SessionJournalStoragePort {
  readEvents(streamKey: string): Promise<AcpDurableSessionEvent[]>
  appendEvent(streamKey: string, event: AcpDurableSessionEvent): Promise<void>
  rewriteEvents(streamKey: string, events: AcpDurableSessionEvent[]): Promise<void>
  deleteStream(streamKey: string): Promise<void>
}

interface SessionStreamRecord {
  runtimeId: string
  sessionId: string
  lastSeq: number
  runState: AcpDurableRunState
  updatedAt: number
  lastStopReason?: string
  events: AcpDurableSessionEvent[]
  eventBytes: number[]
  replayBytes: number
  diskLineCount: number
  hydrated: boolean
  writeChain: Promise<void>
}

export function journalStreamKey(runtimeId: string, sessionId: string): string {
  return `${runtimeId.trim()}::${sessionId.trim()}`
}

function safeStreamFileName(streamKey: string): string {
  const hash = createHash('sha256').update(streamKey, 'utf8').digest('hex').slice(0, 24)
  const prefix = streamKey.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32)
  return `${prefix}_${hash}.jsonl`
}

function isValidJournalEvent(raw: unknown): raw is AcpDurableSessionEvent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const rec = raw as Record<string, unknown>
  return (
    typeof rec.seq === 'number' &&
    Number.isSafeInteger(rec.seq) &&
    rec.seq > 0 &&
    typeof rec.ts === 'number' &&
    Number.isFinite(rec.ts) &&
    typeof rec.runtimeId === 'string' &&
    rec.runtimeId.length > 0 &&
    typeof rec.sessionId === 'string' &&
    rec.sessionId.length > 0 &&
    Boolean(rec.update && typeof rec.update === 'object' && !Array.isArray(rec.update))
  )
}

export class MemorySessionJournalStorage implements SessionJournalStoragePort {
  private readonly data = new Map<string, AcpDurableSessionEvent[]>()

  async readEvents(streamKey: string): Promise<AcpDurableSessionEvent[]> {
    return [...(this.data.get(streamKey) ?? [])]
  }

  async appendEvent(streamKey: string, event: AcpDurableSessionEvent): Promise<void> {
    const list = this.data.get(streamKey) ?? []
    list.push(event)
    this.data.set(streamKey, list)
  }

  async rewriteEvents(streamKey: string, events: AcpDurableSessionEvent[]): Promise<void> {
    this.data.set(streamKey, [...events])
  }

  async deleteStream(streamKey: string): Promise<void> {
    this.data.delete(streamKey)
  }
}

export class FileSessionJournalStorage implements SessionJournalStoragePort {
  private readonly dirResolver: () => string | null

  constructor(dirResolver: () => string | null) {
    this.dirResolver = dirResolver
  }

  private resolvePath(streamKey: string): { dir: string; filePath: string } | null {
    const dir = this.dirResolver()?.trim()
    if (!dir) return null
    return { dir, filePath: join(dir, safeStreamFileName(streamKey)) }
  }

  async readEvents(streamKey: string): Promise<AcpDurableSessionEvent[]> {
    const target = this.resolvePath(streamKey)
    if (!target || !existsSync(target.filePath)) return []
    try {
      const content = await readFile(target.filePath, 'utf8')
      const out: AcpDurableSessionEvent[] = []
      for (const line of content.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const parsed: unknown = JSON.parse(trimmed)
          if (isValidJournalEvent(parsed)) out.push(parsed)
        } catch {
          // 忽略损坏的半截尾行，保证其余日志可恢复
        }
      }
      return out
    } catch {
      return []
    }
  }

  async appendEvent(streamKey: string, event: AcpDurableSessionEvent): Promise<void> {
    const target = this.resolvePath(streamKey)
    if (!target) return
    const serialized = JSON.stringify(event)
    if (Buffer.byteLength(serialized, 'utf8') > MAX_SINGLE_EVENT_BYTES) return
    await mkdir(target.dir, { recursive: true })
    await appendFile(target.filePath, `${serialized}\n`, 'utf8')
  }

  async rewriteEvents(streamKey: string, events: AcpDurableSessionEvent[]): Promise<void> {
    const target = this.resolvePath(streamKey)
    if (!target) return
    await mkdir(target.dir, { recursive: true })
    const lines: string[] = []
    for (const event of events) {
      const serialized = JSON.stringify(event)
      if (Buffer.byteLength(serialized, 'utf8') <= MAX_SINGLE_EVENT_BYTES) {
        lines.push(serialized)
      }
    }
    await writeFile(target.filePath, lines.length > 0 ? `${lines.join('\n')}\n` : '', 'utf8')
  }

  async deleteStream(streamKey: string): Promise<void> {
    const target = this.resolvePath(streamKey)
    if (!target) return
    await rm(target.filePath, { force: true })
  }
}

export interface AcpSessionJournalOptions {
  storage?: SessionJournalStoragePort
  maxMemoryEvents?: number
  maxDiskLinesBeforeCompact?: number
  compactKeepEvents?: number
  now?: () => number
}

export class AcpSessionJournal {
  private readonly storage: SessionJournalStoragePort
  private readonly maxMemoryEvents: number
  private readonly maxDiskLinesBeforeCompact: number
  private readonly compactKeepEvents: number
  private readonly now: () => number
  private readonly streams = new Map<string, SessionStreamRecord>()

  constructor(options?: AcpSessionJournalOptions) {
    this.storage = options?.storage ?? new MemorySessionJournalStorage()
    this.maxMemoryEvents = Math.max(20, options?.maxMemoryEvents ?? MAX_MEMORY_EVENTS_PER_SESSION)
    this.compactKeepEvents = Math.min(
      this.maxMemoryEvents,
      Math.max(20, options?.compactKeepEvents ?? COMPACT_KEEP_EVENTS),
    )
    // A longer live recovery window should not grow files on disk.
    this.maxDiskLinesBeforeCompact = Math.max(
      this.compactKeepEvents + 1,
      options?.maxDiskLinesBeforeCompact ?? MAX_DISK_LINES_BEFORE_COMPACT,
    )
    this.now = options?.now ?? (() => Date.now())
  }

  private getOrCreateRecord(runtimeId: string, sessionId: string): SessionStreamRecord {
    const key = journalStreamKey(runtimeId, sessionId)
    let record = this.streams.get(key)
    if (!record) {
      record = {
        runtimeId: runtimeId.trim(),
        sessionId: sessionId.trim(),
        lastSeq: 0,
        runState: 'idle',
        updatedAt: this.now(),
        events: [],
        eventBytes: [],
        replayBytes: 0,
        diskLineCount: 0,
        hydrated: false,
        writeChain: Promise.resolve(),
      }
      this.streams.set(key, record)
    }
    return record
  }

  private retain(record: SessionStreamRecord, event: AcpDurableSessionEvent) {
    const bytes = Buffer.byteLength(JSON.stringify(event), 'utf8') + 1
    record.events.push(event)
    record.eventBytes.push(bytes)
    record.replayBytes += bytes
    while (record.events.length > this.maxMemoryEvents || record.replayBytes > MAX_REPLAY_BYTES) {
      record.events.shift()
      record.replayBytes -= record.eventBytes.shift()!
    }
  }

  /** 在会话恢复或首次补播前确保磁盘历史已水合到内存，保证 seq 单调递增不回退。 */
  async hydrateSession(runtimeId: string, sessionId: string): Promise<number> {
    const cleanRuntime = runtimeId.trim()
    const cleanSession = sessionId.trim()
    if (!cleanRuntime || !cleanSession) return 0
    const key = journalStreamKey(cleanRuntime, cleanSession)
    const record = this.getOrCreateRecord(cleanRuntime, cleanSession)
    if (record.hydrated) return record.lastSeq
    record.hydrated = true
    const diskEvents = await this.storage.readEvents(key).catch(() => [])
    if (diskEvents.length === 0) return record.lastSeq

    const sorted = [...diskEvents].sort((a, b) => a.seq - b.seq)
    const maxDiskSeq = sorted[sorted.length - 1]!.seq
    const mergedBySeq = new Map<number, AcpDurableSessionEvent>()
    for (const item of sorted) mergedBySeq.set(item.seq, item)
    for (const item of record.events) mergedBySeq.set(item.seq, item)

    const merged = [...mergedBySeq.values()].sort((a, b) => a.seq - b.seq)
    record.events = []
    record.eventBytes = []
    record.replayBytes = 0
    for (const event of merged.slice(-this.maxMemoryEvents)) this.retain(record, event)
    record.lastSeq = Math.max(record.lastSeq, maxDiskSeq)
    record.diskLineCount = Math.max(record.diskLineCount, diskEvents.length)
    return record.lastSeq
  }

  append(runtimeId: string, sessionId: string, update: Record<string, unknown>): AcpDurableSessionEvent {
    const cleanRuntime = runtimeId.trim()
    const cleanSession = sessionId.trim()
    const key = journalStreamKey(cleanRuntime, cleanSession)
    const record = this.getOrCreateRecord(cleanRuntime, cleanSession)
    const event: AcpDurableSessionEvent = {
      seq: ++record.lastSeq,
      ts: this.now(),
      runtimeId: cleanRuntime,
      sessionId: cleanSession,
      update,
    }
    record.updatedAt = event.ts
    this.retain(record, event)
    record.diskLineCount += 1

    const shouldCompact = record.diskLineCount >= this.maxDiskLinesBeforeCompact
    const compactSnapshot = shouldCompact ? record.events.slice(-this.compactKeepEvents) : null
    if (shouldCompact && compactSnapshot) {
      record.diskLineCount = compactSnapshot.length
    }

    record.writeChain = record.writeChain
      .then(async () => {
        if (compactSnapshot) {
          await this.storage.rewriteEvents(key, compactSnapshot)
        } else {
          await this.storage.appendEvent(key, event)
        }
      })
      .catch((error) => {
        console.warn('[acp:journal] 落盘失败，保留内存态继续运行', { key, error })
      })

    return event
  }

  setRunState(runtimeId: string, sessionId: string, runState: AcpDurableRunState, stopReason?: string): void {
    const cleanRuntime = runtimeId.trim()
    const cleanSession = sessionId.trim()
    if (!cleanRuntime || !cleanSession) return
    const record = this.getOrCreateRecord(cleanRuntime, cleanSession)
    record.runState = runState
    record.updatedAt = this.now()
    if (stopReason !== undefined) {
      record.lastStopReason = stopReason
    }
  }

  getRunState(runtimeId: string, sessionId: string): AcpDurableRunState {
    const key = journalStreamKey(runtimeId, sessionId)
    return this.streams.get(key)?.runState ?? 'idle'
  }

  getLastSeq(runtimeId: string, sessionId: string): number {
    const key = journalStreamKey(runtimeId, sessionId)
    return this.streams.get(key)?.lastSeq ?? 0
  }

  getLastSeqMapForRuntime(runtimeId: string): Record<string, number> {
    const cleanRuntime = runtimeId.trim()
    const out: Record<string, number> = {}
    for (const record of this.streams.values()) {
      if (record.runtimeId === cleanRuntime && record.lastSeq > 0) {
        out[record.sessionId] = record.lastSeq
      }
    }
    return out
  }

  async replaySince(
    runtimeId: string,
    sessionId: string,
    sinceSeq = 0,
  ): Promise<AcpReplaySessionEventsResult> {
    const cleanRuntime = runtimeId.trim()
    const cleanSession = sessionId.trim()
    const safeSince = Number.isFinite(sinceSeq) && sinceSeq > 0 ? Math.floor(sinceSeq) : 0
    if (!cleanRuntime || !cleanSession) {
      return {
        runtimeId: cleanRuntime,
        sessionId: cleanSession,
        events: [],
        lastSeq: 0,
        truncated: false,
        runState: 'idle',
      }
    }
    await this.hydrateSession(cleanRuntime, cleanSession)
    const key = journalStreamKey(cleanRuntime, cleanSession)
    const record = this.streams.get(key)
    if (!record) {
      return {
        runtimeId: cleanRuntime,
        sessionId: cleanSession,
        events: [],
        lastSeq: 0,
        truncated: false,
        runState: 'idle',
      }
    }
    const events = record.events.filter((event) => event.seq > safeSince)
    const truncated = record.lastSeq > safeSince && (
      events.length !== record.lastSeq - safeSince || events.some((event, i) => event.seq !== safeSince + i + 1)
    )
    return {
      runtimeId: cleanRuntime,
      sessionId: cleanSession,
      events,
      lastSeq: record.lastSeq,
      truncated,
      runState: record.runState,
    }
  }

  async clearSession(runtimeId: string, sessionId: string): Promise<void> {
    const cleanRuntime = runtimeId.trim()
    const cleanSession = sessionId.trim()
    if (!cleanRuntime || !cleanSession) return
    const key = journalStreamKey(cleanRuntime, cleanSession)
    const record = this.streams.get(key)
    this.streams.delete(key)
    if (record) {
      await record.writeChain.catch(() => undefined)
    }
    await this.storage.deleteStream(key).catch(() => undefined)
  }

  async flush(): Promise<void> {
    await Promise.allSettled([...this.streams.values()].map((record) => record.writeChain))
  }
}
