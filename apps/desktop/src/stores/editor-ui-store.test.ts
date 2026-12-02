// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { useEditorUiStore } from './editor-ui-store'
import { BACKGROUND_OPACITY_MAX, DEFAULT_APP_BACKGROUND } from '@/lib/editor/app-background'

describe('editor-ui-store', () => {
  beforeEach(() => {
    localStorage.clear()
    useEditorUiStore.setState({
      theme: 'light',
      themePreset: 'paper-white',
      lastLightPreset: 'paper-white',
      lastDarkPreset: 'graphite-dark',
      background: { ...DEFAULT_APP_BACKGROUND },
    })
  })

  it('remembers last light and dark preset when cycling theme', () => {
    const store = useEditorUiStore.getState()
    store.setThemePreset('github-light')
    expect(useEditorUiStore.getState().theme).toBe('light')
    expect(useEditorUiStore.getState().lastLightPreset).toBe('github-light')

    store.setThemePreset('dracula')
    expect(useEditorUiStore.getState().theme).toBe('dark')
    expect(useEditorUiStore.getState().lastDarkPreset).toBe('dracula')

    store.cycleTheme()
    expect(useEditorUiStore.getState().themePreset).toBe('github-light')
    expect(useEditorUiStore.getState().theme).toBe('light')

    store.cycleTheme()
    expect(useEditorUiStore.getState().themePreset).toBe('dracula')
    expect(useEditorUiStore.getState().theme).toBe('dark')
  })

  it('migrates legacy sepia persisted state to paper-white and clamps background settings', async () => {
    localStorage.setItem(
      'markdown-editor-ui',
      JSON.stringify({
        state: {
          theme: 'sepia',
          background: { preset: 'aurora-mist', opacity: 0.9, blur: 99 },
        },
        version: 0,
      }),
    )

    await useEditorUiStore.persist.rehydrate()
    const state = useEditorUiStore.getState()
    expect(state.theme).toBe('light')
    expect(state.themePreset).toBe('paper-white')
    expect(state.background.preset).toBe('aurora-mist')
    expect(state.background.opacity).toBe(BACKGROUND_OPACITY_MAX)
    expect(state.background.blur).toBe(20)
  })
})
