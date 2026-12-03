// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { getThemePreset } from '@/lib/editor/theme-presets'
import {
  applyDocTheme,
  applyFoliateHostTheme,
  FOLIATE_HOST_SCROLLBAR_STYLE_ID,
  FOLIATE_READER_STYLE_ID,
  FOLIATE_SCROLLBAR_THUMB_HOVER_VAR,
  FOLIATE_SCROLLBAR_THUMB_VAR,
  syncFoliateRendererBackground,
} from './foliate-theme'

function createSectionDoc(): Document {
  return new DOMParser().parseFromString(
    '<!DOCTYPE html><html><head></head><body><p>Hello EPUB</p></body></html>',
    'text/html',
  )
}

describe('foliate-theme applyDocTheme', () => {
  it('syncs color-scheme meta and root style for light and dark themes', () => {
    const doc = createSectionDoc()
    applyDocTheme(doc, 'dark', { fontSize: 18, lineHeight: 1.85 })
    expect(doc.documentElement.style.colorScheme).toBe('dark')
    expect(doc.head.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('dark')

    applyDocTheme(doc, 'light', { fontSize: 18, lineHeight: 1.85 })
    expect(doc.documentElement.style.colorScheme).toBe('light')
    expect(doc.head.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('light')
  })

  it('sets transparent inline background when transparentBg is enabled and restores preset bg when disabled', () => {
    const doc = createSectionDoc()
    applyDocTheme(doc, 'dark', { fontSize: 18, lineHeight: 1.85 }, {
      themePreset: 'dracula',
      transparentBg: true,
    })

    expect(doc.documentElement.style.getPropertyValue('background-color')).toBe('transparent')
    expect(doc.body.style.getPropertyValue('background-color')).toBe('transparent')
    expect(doc.documentElement.style.getPropertyValue('background-image')).toBe('none')
    expect(doc.body.style.getPropertyValue('background-image')).toBe('none')
    const layoutStyle = doc.getElementById('reader-layout-styles')?.textContent ?? ''
    expect(layoutStyle).toContain('background-color: transparent;')
    const readerThemeCss = doc.getElementById(FOLIATE_READER_STYLE_ID)?.textContent ?? ''
    expect(readerThemeCss).toContain('background:transparent;')
    expect(readerThemeCss).toContain('background-color:transparent !important;background-image:none !important;')
    expect(readerThemeCss).toContain(`color:${getThemePreset('dracula').readerPalette.text} !important;`)

    applyDocTheme(doc, 'dark', { fontSize: 18, lineHeight: 1.85 }, {
      themePreset: 'dracula',
      transparentBg: false,
    })
    expect(doc.documentElement.style.getPropertyValue('background-color')).toBe(
      getThemePreset('dracula').readerPalette.bg,
    )
    expect(doc.body.style.getPropertyValue('background-color')).toBe(
      getThemePreset('dracula').readerPalette.bg,
    )
    expect(doc.documentElement.style.getPropertyValue('background-image')).toBe('')
    expect(doc.body.style.getPropertyValue('background-image')).toBe('')
  })

  it('injects theme-aware scrollbar style into foliate renderer shadowRoot', () => {
    const host = document.createElement('div')
    const shadow = host.attachShadow({ mode: 'open' })
    const container = document.createElement('div')
    container.id = 'container'
    shadow.appendChild(container)

    applyFoliateHostTheme(host, 'light', 'paper-white')
    expect(host.style.colorScheme).toBe('light')
    const lightStyle = shadow.getElementById(FOLIATE_HOST_SCROLLBAR_STYLE_ID)?.textContent ?? ''
    expect(lightStyle).toContain(getThemePreset('paper-white').readerPalette.muted)
    expect(lightStyle).not.toContain('!important')

    applyFoliateHostTheme(host, 'dark', 'dracula')
    expect(host.style.colorScheme).toBe('dark')
    const darkStyle = shadow.getElementById(FOLIATE_HOST_SCROLLBAR_STYLE_ID)?.textContent ?? ''
    expect(darkStyle).toContain(getThemePreset('dracula').readerPalette.muted)
    expect(shadow.querySelectorAll(`#${FOLIATE_HOST_SCROLLBAR_STYLE_ID}`)).toHaveLength(1)
  })

  it('sets CSS custom properties on host even when shadowRoot is closed (null)', () => {
    const host = document.createElement('div')
    host.attachShadow({ mode: 'closed' })
    expect(host.shadowRoot).toBeNull()

    applyFoliateHostTheme(host, 'light', 'paper-white')
    expect(host.style.colorScheme).toBe('light')
    expect(host.style.getPropertyValue(FOLIATE_SCROLLBAR_THUMB_VAR)).toContain(
      getThemePreset('paper-white').readerPalette.muted,
    )
    expect(host.style.getPropertyValue(FOLIATE_SCROLLBAR_THUMB_HOVER_VAR)).toContain(
      getThemePreset('paper-white').readerPalette.muted,
    )

    applyFoliateHostTheme(host, 'dark', 'dracula')
    expect(host.style.colorScheme).toBe('dark')
    expect(host.style.getPropertyValue(FOLIATE_SCROLLBAR_THUMB_VAR)).toContain(
      getThemePreset('dracula').readerPalette.muted,
    )
    expect(host.style.getPropertyValue(FOLIATE_SCROLLBAR_THUMB_HOVER_VAR)).toContain(
      getThemePreset('dracula').readerPalette.muted,
    )
  })

  it('syncs colorScheme on optional viewElement and refreshes renderer shadow background safely', () => {
    const calls: string[] = []
    const renderer = { setStyles: (styles: string) => { calls.push(styles) } }
    const viewEl = document.createElement('div')

    applyFoliateHostTheme(renderer, 'dark', 'dracula', viewEl)
    expect(viewEl.style.colorScheme).toBe('dark')

    syncFoliateRendererBackground(renderer)
    expect(calls).toEqual([''])

    expect(() => syncFoliateRendererBackground(null)).not.toThrow()
    expect(() => syncFoliateRendererBackground({
      setStyles() { throw new Error('boom') },
    })).not.toThrow()
  })
})
