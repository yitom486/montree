import type { ReactNode } from 'react'
import { useEffect } from 'react'
import { useEditorUiStore } from '@/stores/editor-ui-store'
import { applyThemePresetToRoot, type ThemePresetId } from '@/lib/editor/theme-presets'

export function useApplyTheme(themePreset: ThemePresetId) {
  useEffect(() => {
    applyThemePresetToRoot(themePreset)
  }, [themePreset])
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const themePreset = useEditorUiStore((state) => state.themePreset)
  useApplyTheme(themePreset)
  return children
}
