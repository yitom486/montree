// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  THEME_PRESETS,
  LIGHT_THEME_PRESETS,
  DARK_THEME_PRESETS,
  DEFAULT_LIGHT_PRESET,
  DEFAULT_DARK_PRESET,
  DERIVED_SURFACE_CSS_VARS,
  THEME_BOOT_STORAGE_KEY,
  applyThemePresetToRoot,
  getThemePreset,
  isThemePresetId,
  normalizeThemePreset,
} from './theme-presets'

describe('theme-presets', () => {
  beforeEach(() => {
    document.documentElement.className = ''
    document.documentElement.removeAttribute('style')
    delete document.documentElement.dataset.themePreset
    localStorage.clear()
  })

  it('provides curated light and dark presets without legacy sepia', () => {
    expect(THEME_PRESETS.length).toBe(10)
    expect(LIGHT_THEME_PRESETS.map((p) => p.id)).toEqual([
      'paper-white',
      'github-light',
      'catppuccin-latte',
      'solarized-light',
    ])
    expect(DARK_THEME_PRESETS.map((p) => p.id)).toEqual([
      'graphite-dark',
      'dracula',
      'github-dark',
      'tokyo-night',
      'catppuccin-mocha',
      'nord',
    ])
    expect(isThemePresetId('sepia')).toBe(false)

    for (const preset of THEME_PRESETS) {
      expect(preset.swatches).toHaveLength(3)
      expect(preset.cssVars['--theme-background']).toBeTruthy()
      expect(preset.cssVars['--theme-editor']).toBeTruthy()
      expect(preset.cssVars['--primary']).toBeTruthy()
      expect(preset.readerPalette.bg).toBeTruthy()
      for (const derivedVar of DERIVED_SURFACE_CSS_VARS) {
        expect(preset.cssVars[derivedVar]).toBeUndefined()
      }
    }
  })

  it('migrates legacy sepia theme cleanly to paper-white', () => {
    expect(normalizeThemePreset(undefined, 'sepia')).toBe(DEFAULT_LIGHT_PRESET)
    expect(normalizeThemePreset(undefined, 'dark')).toBe(DEFAULT_DARK_PRESET)
    expect(normalizeThemePreset('dracula', 'light')).toBe('dracula')
    expect(normalizeThemePreset('unknown-id', 'light')).toBe(DEFAULT_LIGHT_PRESET)
  })

  it('applies theme css variables, class, and boot cache onto documentElement without inline surface overrides', () => {
    document.documentElement.classList.add('sepia')
    document.documentElement.style.setProperty('--background', '#000000')
    document.documentElement.style.setProperty('--editor', '#000000')
    document.documentElement.style.setProperty('--card', '#000000')
    document.documentElement.style.setProperty('--secondary', '#000000')
    document.documentElement.style.setProperty('--muted', '#000000')
    const applied = applyThemePresetToRoot('dracula')

    expect(applied.id).toBe('dracula')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.classList.contains('sepia')).toBe(false)
    expect(document.documentElement.dataset.themePreset).toBe('dracula')
    expect(document.documentElement.style.getPropertyValue('--background')).toBe('')
    expect(document.documentElement.style.getPropertyValue('--editor')).toBe('')
    expect(document.documentElement.style.getPropertyValue('--card')).toBe('')
    expect(document.documentElement.style.getPropertyValue('--secondary')).toBe('')
    expect(document.documentElement.style.getPropertyValue('--muted')).toBe('')
    expect(document.documentElement.style.getPropertyValue('--theme-background')).toBe(
      getThemePreset('dracula').cssVars['--theme-background'],
    )

    const boot = JSON.parse(localStorage.getItem(THEME_BOOT_STORAGE_KEY) ?? '{}')
    expect(boot.id).toBe('dracula')
    expect(boot.appearance).toBe('dark')
    expect(boot.vars['--theme-background']).toBe(getThemePreset('dracula').cssVars['--theme-background'])
    for (const derivedVar of DERIVED_SURFACE_CSS_VARS) {
      expect(boot.vars[derivedVar]).toBeUndefined()
    }
  })
})
