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
  it('clamps opacity and blur within safe readable bounds and defaults applyToReader', () => {
    const normalized = normalizeAppBackground({
      preset: 'aurora-mist',
      opacity: 0.99,
      blur: 100,
      fit: 'corner',
      applyToReader: false,
    })

    expect(normalized).toEqual({
      preset: 'aurora-mist',
      opacity: BACKGROUND_OPACITY_MAX,
      blur: BACKGROUND_BLUR_MAX,
      fit: 'corner',
      applyToReader: false,
    })

    expect(normalizeAppBackground({ preset: 'nebula-glow' }).applyToReader).toBe(true)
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

  it('builds live styles for all built-in presets and custom corner illustration', () => {
    for (const appearance of ['light', 'dark'] as const) {
      for (const preset of ['aurora-mist', 'paper-grain', 'blueprint-grid', 'nebula-glow'] as const) {
        const style = resolveBackgroundLayerStyle(
          { ...DEFAULT_APP_BACKGROUND, preset, opacity: 0.28, blur: 4 },
          appearance,
          null,
        )
        expect(style).not.toBeNull()
        expect(style?.opacity).toBe(0.28)
        expect(style?.filter).toBe('blur(4px)')
        expect(style?.backgroundImage).toBeTruthy()
      }
    }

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
