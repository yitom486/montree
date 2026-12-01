import { describe, expect, it } from 'vitest'
import { mergeSessionMeta, supportsCodeMode } from '@yitom/acp-client'

describe('supportsCodeMode', () => {
  it('only accepts an explicit ptc declaration', () => {
    expect(supportsCodeMode({ _meta: { toolsMode: { values: ['native', 'ptc'] } } })).toBe(true)
    expect(supportsCodeMode({ _meta: { toolsMode: { values: ['native'] } } })).toBe(false)
    expect(supportsCodeMode({ _meta: {} })).toBe(false)
    expect(supportsCodeMode({})).toBe(false)
    expect(supportsCodeMode(undefined)).toBe(false)
  })

  it('ignores malformed declarations instead of enabling code mode', () => {
    expect(supportsCodeMode({ _meta: { toolsMode: { values: 'ptc' } } })).toBe(false)
    expect(supportsCodeMode({ _meta: { toolsMode: { values: [1, null] } } })).toBe(false)
    expect(supportsCodeMode({ _meta: null } as unknown as Record<string, unknown>)).toBe(false)
  })

  it('merges toolsMode=ptc only when requested and declared', () => {
    const caps = { _meta: { toolsMode: { values: ['native', 'ptc'] } } }
    expect(mergeSessionMeta({ app: 'montree' }, 'on', caps)).toEqual({ app: 'montree', toolsMode: 'ptc' })
    expect(mergeSessionMeta({ app: 'montree' }, 'off', caps)).toEqual({ app: 'montree' })
    expect(mergeSessionMeta({ app: 'montree' }, 'on', { _meta: { toolsMode: { values: ['native'] } } })).toEqual({ app: 'montree' })
  })
})
