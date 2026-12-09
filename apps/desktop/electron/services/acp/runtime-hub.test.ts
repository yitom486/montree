import { describe, expect, it, vi } from 'vitest'
import {
  AcpRuntimeHub,
  DEFAULT_IDLE_TTL_MS,
  DEFAULT_MAX_LIVE_RUNTIMES,
} from './runtime-hub'

interface FakeHandle {
  id: string
  busy: boolean
  disposed: boolean
}

function makeHandle(id: string, busy = false): FakeHandle {
  return { id, busy, disposed: false }
}

describe('AcpRuntimeHub', () => {
  it('exposes agreed default policy (max 5 live runtimes, 30 min idle TTL)', () => {
    expect(DEFAULT_MAX_LIVE_RUNTIMES).toBe(5)
    expect(DEFAULT_IDLE_TTL_MS).toBe(30 * 60 * 1000)
  })

  it('evicts the least-recently-used idle runtime when exceeding maxLiveRuntimes', async () => {
    let now = 1_000
    const evicted: string[] = []
    const hub = new AcpRuntimeHub<FakeHandle>({
      maxLiveRuntimes: 5,
      idleTtlMs: 30 * 60 * 1000,
      sweepIntervalMs: 0,
      now: () => now,
      isBusy: (slot) => slot.handle.busy,
      onEvict: async (slot) => {
        slot.handle.disposed = true
        evicted.push(slot.runtimeId)
      },
    })

    for (const rid of ['r1', 'r2', 'r3', 'r4', 'r5']) {
      now += 100
      const created = hub.getOrCreate('win-1', rid, () => makeHandle(rid))
      await created.evicted
    }
    // Touch r1 so r2 becomes the oldest idle runtime
    now += 100
    hub.touch('win-1', 'r1')

    // Adding r6 triggers eviction of r2
    now += 100
    const added = hub.getOrCreate('win-1', 'r6', () => makeHandle('r6'))
    await added.evicted

    expect(evicted).toEqual(['r2'])
    expect(hub.get('win-1', 'r2')).toBeUndefined()
    expect(hub.get('win-1', 'r1')).toBeDefined()
    expect(hub.get('win-1', 'r6')).toBeDefined()
    expect(hub.list('win-1')).toHaveLength(5)
    await hub.dispose()
  })

  it('never evicts busy runtimes during LRU or idle sweep, then evicts once settled', async () => {
    let now = 1_000
    const evicted: string[] = []
    const hub = new AcpRuntimeHub<FakeHandle>({
      maxLiveRuntimes: 2,
      idleTtlMs: 10_000,
      sweepIntervalMs: 0,
      now: () => now,
      isBusy: (slot) => slot.handle.busy,
      onEvict: async (slot) => {
        slot.handle.disposed = true
        evicted.push(slot.runtimeId)
      },
    })

    const h1 = makeHandle('r1', true)
    const h2 = makeHandle('r2', true)
    const h3 = makeHandle('r3', false)
    await hub.getOrCreate('win-1', 'r1', () => h1).evicted
    now += 100
    await hub.getOrCreate('win-1', 'r2', () => h2).evicted
    now += 100
    // r3 is newly created (protected on creation), r1 & r2 are busy -> temporarily 3 live slots
    await hub.getOrCreate('win-1', 'r3', () => h3).evicted
    expect(hub.list('win-1')).toHaveLength(3)

    // Sweep well past idle TTL: busy r1 & r2 must NEVER be evicted, only idle r3
    now += 60_000
    const swept = await hub.sweepIdle()
    expect(swept).toEqual([{ scopeId: 'win-1', runtimeId: 'r3' }])
    expect(evicted).toEqual(['r3'])
    expect(hub.get('win-1', 'r1')).toBeDefined()
    expect(hub.get('win-1', 'r2')).toBeDefined()

    // Now r1 settles -> adding r4 causes r1 (no longer busy) to be evicted via LRU
    h1.busy = false
    now += 100
    await hub.getOrCreate('win-1', 'r4', () => makeHandle('r4', true)).evicted
    expect(evicted).toEqual(['r3', 'r1'])
    expect(hub.get('win-1', 'r1')).toBeUndefined()
    expect(hub.get('win-1', 'r2')).toBeDefined()
    expect(hub.get('win-1', 'r4')).toBeDefined()
    await hub.dispose()
  })

  it('evicts all runtimes of a scope on evictScope and stops sweep timer on dispose', async () => {
    const onEvict = vi.fn(async () => {})
    const hub = new AcpRuntimeHub<FakeHandle>({
      maxLiveRuntimes: 5,
      idleTtlMs: 30_000,
      sweepIntervalMs: 60_000,
      isBusy: (slot) => slot.handle.busy,
      onEvict,
    })
    hub.getOrCreate('win-a', 'codex-native', () => makeHandle('a1', true))
    hub.getOrCreate('win-a', 'antigravity-cli', () => makeHandle('a2', false))
    hub.getOrCreate('win-b', 'codex-native', () => makeHandle('b1', false))

    const removed = await hub.evictScope('win-a', 'dispose')
    expect(removed).toBe(2)
    expect(hub.list('win-a')).toHaveLength(0)
    expect(hub.list('win-b')).toHaveLength(1)
    expect(onEvict).toHaveBeenCalledTimes(2)

    await hub.dispose()
    expect(hub.listAll()).toHaveLength(0)
    expect(onEvict).toHaveBeenCalledTimes(3)
  })
})
