import { describe, expect, it } from 'vitest'
import {
  BACKGROUND_BLUR_MAX,
  BACKGROUND_OPACITY_MAX,
  BACKGROUND_OPACITY_MIN,
  DEFAULT_APP_BACKGROUND,
  normalizeAppBackground,
  resolveBackgroundLayerStyle,
} from './app-background'

describe('app-background', () => {
  it('clamps opacity and blur within safe readable bounds', () => {
    const normalized = normalizeAppBackground({
      preset: 'aurora-mist',
      opacity: 0.99,
      blur: 100,
      fit: 'corner',
      applyToReader: true,
    })

    expect(normalized).toEqual({
      preset: 'aurora-mist',
      opacity: BACKGROUND_OPACITY_MAX,
      blur: BACKGROUND_BLUR_MAX,
      fit: 'corner',
      applyToReader: true,
    })

    expect(normalizeAppBackground({ preset: 'bogus', opacity: 0.001 }).preset).toBe('none')
    expect(normalizeAppBackground({ opacity: 0.001 }).opacity).toBe(BACKGROUND_OPACITY_MIN)
  })

  it('returns null style when preset is none or custom image is missing', () => {
    expect(resolveBackgroundLayerStyle(DEFAULT_APP_BACKGROUND, 'light', null)).toBeNull()
    expect(
      resolveBackgroundLayerStyle(
        { ...DEFAULT_APP_BACKGROUND, preset: 'custom' },
        'dark',
        null,
      ),
    ).toBeNull()
  })

  it('builds live styles for built-in presets and custom corner illustration', () => {
    const aura = resolveBackgroundLayerStyle(
      { ...DEFAULT_APP_BACKGROUND, preset: 'aurora-mist', opacity: 0.2, blur: 6 },
      'dark',
      null,
    )
    expect(aura?.opacity).toBe(0.2)
    expect(aura?.filter).toBe('blur(6px)')
    expect(aura?.backgroundImage).toContain('radial-gradient')

    const custom = resolveBackgroundLayerStyle(
      { ...DEFAULT_APP_BACKGROUND, preset: 'custom', fit: 'corner', opacity: 0.3, blur: 0 },
      'light',
      'data:image/png;base64,AAAA',
    )
    expect(custom?.backgroundImage).toBe('url("data:image/png;base64,AAAA")')
    expect(custom?.backgroundPosition).toBe('right 24px bottom 24px')
    expect(custom?.backgroundRepeat).toBe('no-repeat')
    expect(custom?.filter).toBeUndefined()
  })
})
