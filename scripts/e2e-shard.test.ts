import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  assignE2eShards,
  discoverE2eSpecs,
  parseShardSpec,
  SPEC_DURATION_HINTS_SEC,
} from './e2e-shard'

const repoRoot = resolve(import.meta.dirname, '..')

describe('e2e-shard LPT planner', () => {
  it('discovers all repository E2E specs with POSIX relative paths and positive weights', () => {
    const specs = discoverE2eSpecs(repoRoot)
    expect(specs.length).toBeGreaterThanOrEqual(58)
    for (const spec of specs) {
      expect(spec.path).toMatch(/^apps\/desktop\/e2e\/.*\.spec\.ts$/)
      expect(spec.path).not.toContain('\\')
      expect(spec.weightSec).toBeGreaterThan(0)
    }
    const discoveredSet = new Set(specs.map((item) => item.path))
    for (const knownPath of Object.keys(SPEC_DURATION_HINTS_SEC)) {
      expect(discoveredSet.has(knownPath)).toBe(true)
    }
  })

  it('partitions all real E2E specs across 6 shards without gaps/duplicates and stays tightly balanced', () => {
    const specs = discoverE2eSpecs(repoRoot)
    const shards = assignE2eShards(specs, 6)
    expect(shards).toHaveLength(6)

    const assigned = shards.flatMap((bin) => bin.specs)
    expect(assigned).toHaveLength(specs.length)
    expect(new Set(assigned).size).toBe(specs.length)
    expect(new Set(assigned)).toEqual(new Set(specs.map((item) => item.path)))

    const weights = shards.map((bin) => bin.totalWeightSec)
    const maxWeight = Math.max(...weights)
    const minWeight = Math.min(...weights)
    expect(maxWeight - minWeight).toBeLessThanOrEqual(5)
    expect(maxWeight).toBeLessThanOrEqual(120)
  })

  it('assigns deterministic size-based fallback weights for newly added specs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'montree-shard-test-'))
    try {
      const tiny = join(dir, 'tiny.spec.ts')
      const large = join(dir, 'large.spec.ts')
      writeFileSync(tiny, 'test("tiny", () => {})')
      writeFileSync(large, 'x'.repeat(12_000))

      const specs = discoverE2eSpecs(dir, '.')
      expect(specs).toEqual([
        { path: 'large.spec.ts', weightSec: 10 },
        { path: 'tiny.spec.ts', weightSec: 3 },
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('parses valid shard selectors and rejects out-of-range or malformed inputs', () => {
    expect(parseShardSpec('1/6')).toEqual({ shard: 1, total: 6 })
    expect(parseShardSpec('6/6')).toEqual({ shard: 6, total: 6 })
    expect(() => parseShardSpec('0/6')).toThrow()
    expect(() => parseShardSpec('7/6')).toThrow()
    expect(() => parseShardSpec('1/0')).toThrow()
    expect(() => parseShardSpec('abc')).toThrow()
  })
})
