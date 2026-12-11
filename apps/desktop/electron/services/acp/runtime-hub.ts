/**
 * 多运行时持久化连接池（零 Electron 依赖，后续可直接抽入 `@yitom/acp-client`）。
 *
 * 职责：
 * - 按 `(scopeId, runtimeId)` 维护并存的运行时槽位；
 * - 跟踪最近活跃时间，提供 LRU 数量上限与空闲超时回收；
 * - 硬不变量：处于运行中（running / connecting / awaiting_auth / awaiting_permission）或
 *   受保护（如当前窗口前台选中的活跃运行时）的槽位绝不因 LRU 或空闲回收被驱逐。
 */

export const DEFAULT_MAX_LIVE_RUNTIMES = 5
export const DEFAULT_IDLE_TTL_MS = 30 * 60 * 1000
export const DEFAULT_SWEEP_INTERVAL_MS = 60 * 1000

export type RuntimeEvictReason = 'lru' | 'idle' | 'manual' | 'dispose'

export interface RuntimeHubSlot<THandle = unknown> {
  readonly scopeId: string
  readonly runtimeId: string
  handle: THandle
  createdAt: number
  lastActiveAt: number
}

export interface RuntimeHubOptions<THandle = unknown> {
  maxLiveRuntimes?: number
  idleTtlMs?: number
  sweepIntervalMs?: number
  now?: () => number
  isBusy: (slot: RuntimeHubSlot<THandle>) => boolean
  /** 可选保护谓词（如当前窗口前台选中的运行时）：返回 true 时不因自动闲置或 LRU 被回收。 */
  isProtected?: (slot: RuntimeHubSlot<THandle>, reason: 'idle' | 'lru') => boolean
  onEvict: (slot: RuntimeHubSlot<THandle>, reason: RuntimeEvictReason) => Promise<void> | void
}

export class AcpRuntimeHub<THandle = unknown> {
  readonly maxLiveRuntimes: number
  readonly idleTtlMs: number
  private readonly now: () => number
  private readonly isBusy: (slot: RuntimeHubSlot<THandle>) => boolean
  private readonly isProtected?: (slot: RuntimeHubSlot<THandle>, reason: 'idle' | 'lru') => boolean
  private readonly onEvict: (slot: RuntimeHubSlot<THandle>, reason: RuntimeEvictReason) => Promise<void> | void
  private readonly scopes = new Map<string, Map<string, RuntimeHubSlot<THandle>>>()
  private sweepTimer: ReturnType<typeof setInterval> | null = null

  constructor(options: RuntimeHubOptions<THandle>) {
    this.maxLiveRuntimes = Math.max(1, Math.floor(options.maxLiveRuntimes ?? DEFAULT_MAX_LIVE_RUNTIMES))
    this.idleTtlMs = Math.max(1_000, Math.floor(options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS))
    this.now = options.now ?? (() => Date.now())
    this.isBusy = options.isBusy
    this.isProtected = options.isProtected
    this.onEvict = options.onEvict

    const intervalMs = options.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS
    if (intervalMs > 0) {
      this.sweepTimer = setInterval(() => {
        void this.sweepIdle()
      }, intervalMs)
      const timer = this.sweepTimer as unknown as { unref?: () => void }
      if (typeof timer.unref === 'function') timer.unref()
    }
  }

  get(scopeId: string, runtimeId: string): RuntimeHubSlot<THandle> | undefined {
    return this.scopes.get(scopeId)?.get(runtimeId)
  }

  list(scopeId: string): RuntimeHubSlot<THandle>[] {
    const scope = this.scopes.get(scopeId)
    return scope ? [...scope.values()] : []
  }

  listAll(): RuntimeHubSlot<THandle>[] {
    const all: RuntimeHubSlot<THandle>[] = []
    for (const scope of this.scopes.values()) {
      for (const slot of scope.values()) all.push(slot)
    }
    return all
  }

  /**
   * 获取或注册 `(scopeId, runtimeId)` 槽位，同时刷新活跃时间戳并在超出上限时
   * 异步驱逐最久未用的空闲槽位（运行中/待审批槽位永不驱逐）。
   */
  getOrCreate(
    scopeId: string,
    runtimeId: string,
    factory: () => THandle,
  ): { slot: RuntimeHubSlot<THandle>; created: boolean; evicted: Promise<string[]> } {
    let scope = this.scopes.get(scopeId)
    if (!scope) {
      scope = new Map()
      this.scopes.set(scopeId, scope)
    }
    const ts = this.now()
    const existing = scope.get(runtimeId)
    if (existing) {
      existing.lastActiveAt = ts
      return { slot: existing, created: false, evicted: Promise.resolve([]) }
    }
    const slot: RuntimeHubSlot<THandle> = {
      scopeId,
      runtimeId,
      handle: factory(),
      createdAt: ts,
      lastActiveAt: ts,
    }
    scope.set(runtimeId, slot)
    const evicted = this.evictLruOverflow(scopeId, runtimeId)
    return { slot, created: true, evicted }
  }

  touch(scopeId: string, runtimeId: string): boolean {
    const slot = this.scopes.get(scopeId)?.get(runtimeId)
    if (!slot) return false
    slot.lastActiveAt = this.now()
    return true
  }

  /** 若因全部运行中导致槽位数曾临时超限，在某回合结束时调用可顺手回收多余空闲槽位。 */
  async enforceLimit(scopeId: string, protectRuntimeId?: string): Promise<string[]> {
    return this.evictLruOverflow(scopeId, protectRuntimeId)
  }

  private async evictLruOverflow(scopeId: string, protectRuntimeId?: string): Promise<string[]> {
    const scope = this.scopes.get(scopeId)
    if (!scope || scope.size <= this.maxLiveRuntimes) return []

    const candidates = [...scope.values()]
      .filter((slot) => slot.runtimeId !== protectRuntimeId && !this.isBusy(slot) && !this.isProtected?.(slot, 'lru'))
      .sort((a, b) => a.lastActiveAt - b.lastActiveAt)

    const excess = scope.size - this.maxLiveRuntimes
    const targets = candidates.slice(0, Math.max(0, excess))
    const evictedIds: string[] = []
    for (const target of targets) {
      if (scope.get(target.runtimeId) !== target) continue
      if (this.isBusy(target) || this.isProtected?.(target, 'lru')) continue
      scope.delete(target.runtimeId)
      evictedIds.push(target.runtimeId)
      try {
        await this.onEvict(target, 'lru')
      } catch (error) {
        console.warn('[acp:hub] LRU 驱逐回调失败', { scopeId, runtimeId: target.runtimeId, error })
      }
    }
    if (scope.size === 0) this.scopes.delete(scopeId)
    return evictedIds
  }

  async sweepIdle(scopeId?: string): Promise<Array<{ scopeId: string; runtimeId: string }>> {
    const cutoff = this.now() - this.idleTtlMs
    const scopeEntries = scopeId !== undefined
      ? (this.scopes.has(scopeId) ? [[scopeId, this.scopes.get(scopeId)!] as const] : [])
      : [...this.scopes.entries()]

    const evicted: Array<{ scopeId: string; runtimeId: string }> = []
    for (const [sid, scope] of scopeEntries) {
      for (const slot of [...scope.values()]) {
        if (slot.lastActiveAt > cutoff) continue
        if (this.isBusy(slot) || this.isProtected?.(slot, 'idle')) continue
        if (scope.get(slot.runtimeId) !== slot) continue
        scope.delete(slot.runtimeId)
        evicted.push({ scopeId: sid, runtimeId: slot.runtimeId })
        try {
          await this.onEvict(slot, 'idle')
        } catch (error) {
          console.warn('[acp:hub] 空闲驱逐回调失败', { scopeId: sid, runtimeId: slot.runtimeId, error })
        }
      }
      if (scope.size === 0) this.scopes.delete(sid)
    }
    return evicted
  }

  async evict(scopeId: string, runtimeId: string, reason: RuntimeEvictReason = 'manual'): Promise<boolean> {
    const scope = this.scopes.get(scopeId)
    const slot = scope?.get(runtimeId)
    if (!scope || !slot) return false
    scope.delete(runtimeId)
    if (scope.size === 0) this.scopes.delete(scopeId)
    await this.onEvict(slot, reason)
    return true
  }

  async evictScope(scopeId: string, reason: RuntimeEvictReason = 'dispose'): Promise<number> {
    const scope = this.scopes.get(scopeId)
    if (!scope) return 0
    const slots = [...scope.values()]
    this.scopes.delete(scopeId)
    await Promise.allSettled(slots.map((slot) => Promise.resolve(this.onEvict(slot, reason))))
    return slots.length
  }

  async dispose(): Promise<void> {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
    const scopeIds = [...this.scopes.keys()]
    await Promise.allSettled(scopeIds.map((scopeId) => this.evictScope(scopeId, 'dispose')))
  }
}
