import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useShallow } from 'zustand/react/shallow'
import { scopeDocumentKey } from '@montree/contracts'
import { useAppSettingsStore } from '@/stores/app-settings-store'
import { applyThemeWithViewTransition } from '@/lib/editor/theme-transition'
import {
  DEFAULT_DARK_PRESET,
  DEFAULT_LIGHT_PRESET,
  applyThemePresetToRoot,
  getThemePreset,
  isThemePresetId,
  normalizeThemePreset,
  type ThemeAppearance,
  type ThemePresetId,
} from '@/lib/editor/theme-presets'
import {
  DEFAULT_APP_BACKGROUND,
  normalizeAppBackground,
  type AppBackgroundSettings,
} from '@/lib/editor/app-background'

/** 编辑区布局：仅源码 / 仅预览 / 左右分栏 */
export type EditorViewMode = 'editor' | 'preview' | 'split'

/** 应用外观基调（由所选内置主题预设自动决定） */
export type AppTheme = ThemeAppearance

export interface FileUiState {
  viewMode: EditorViewMode
  editorScrollRatio: number
  previewScrollRatio: number
}

const DEFAULT_FILE_STATE: FileUiState = {
  viewMode: 'editor',
  editorScrollRatio: 0,
  previewScrollRatio: 0,
}

const UNTITLED_KEY = '__untitled__'

/**
 * 文件 UI 状态键：local/缺省沿用裸路径（回归零变化），远端按
 * workspaceId 命名空间隔离（同一相对路径在不同工作区是不同文档）。
 */
function resolveFileKey(filePath?: string, workspaceId?: string): string {
  return scopeDocumentKey(filePath ?? UNTITLED_KEY, workspaceId)
}

interface EditorUiStore {
  theme: AppTheme
  themePreset: ThemePresetId
  lastLightPreset: ThemePresetId
  lastDarkPreset: ThemePresetId
  background: AppBackgroundSettings
  outlineVisible: boolean
  webDocExpanded: boolean
  fileTreeExpanded: boolean
  sidebarVisible: boolean
  secondaryPaneOpen: boolean
  secondaryFilePath: string | null
  directoryReveal: { path: string; version: number } | null
  revealDirectory: (path: string) => void
  fileStates: Record<string, FileUiState>
  setTheme: (theme: AppTheme) => void
  setThemePreset: (presetId: ThemePresetId) => void
  toggleTheme: () => void
  cycleTheme: () => void
  setBackground: (patch: Partial<AppBackgroundSettings>) => void
  resetBackground: () => void
  setOutlineVisible: (visible: boolean) => void
  toggleOutlineVisible: () => void
  setWebDocExpanded: (expanded: boolean) => void
  setFileTreeExpanded: (expanded: boolean) => void
  setSidebarVisible: (visible: boolean) => void
  toggleSidebar: () => void
  openSecondaryPane: (filePath?: string | null) => void
  closeSecondaryPane: () => void
  toggleSecondaryPane: (fallbackFilePath?: string | null) => void
  syncSecondaryPathRemoved: (removedPath: string) => void
  syncSecondaryPathRenamed: (oldPath: string, newPath: string) => void
  getFileState: (filePath?: string, workspaceId?: string) => FileUiState
  setViewMode: (filePath: string | undefined, mode: EditorViewMode, workspaceId?: string) => void
  saveScrollState: (
    filePath: string | undefined,
    editorScrollRatio: number,
    previewScrollRatio: number,
    workspaceId?: string,
  ) => void
}

export const useEditorUiStore = create<EditorUiStore>()(
  persist(
    (set, get) => ({
      theme: 'light',
      themePreset: DEFAULT_LIGHT_PRESET,
      lastLightPreset: DEFAULT_LIGHT_PRESET,
      lastDarkPreset: DEFAULT_DARK_PRESET,
      background: { ...DEFAULT_APP_BACKGROUND },
      outlineVisible: true,
      webDocExpanded: true,
      fileTreeExpanded: true,
      sidebarVisible: true,
      secondaryPaneOpen: false,
      secondaryFilePath: null,
      directoryReveal: null,
      revealDirectory: (path) =>
        set((state) => ({
          directoryReveal: { path, version: (state.directoryReveal?.version ?? 0) + 1 },
          sidebarVisible: true,
          fileTreeExpanded: true,
        })),
      fileStates: {},

      setThemePreset: (presetId) => {
        const preset = getThemePreset(presetId)
        applyThemeWithViewTransition(preset.appearance, () => {
          applyThemePresetToRoot(preset.id)
          set({
            theme: preset.appearance,
            themePreset: preset.id,
            ...(preset.appearance === 'dark'
              ? { lastDarkPreset: preset.id }
              : { lastLightPreset: preset.id }),
          })
        })
      },

      setTheme: (theme) => {
        const targetPreset =
          theme === 'dark' ? get().lastDarkPreset : get().lastLightPreset
        get().setThemePreset(targetPreset)
      },

      toggleTheme: () => {
        const nextAppearance: AppTheme = get().theme === 'dark' ? 'light' : 'dark'
        get().setTheme(nextAppearance)
      },

      cycleTheme: () => {
        const nextAppearance: AppTheme = get().theme === 'dark' ? 'light' : 'dark'
        get().setTheme(nextAppearance)
      },

      setBackground: (patch) =>
        set((state) => ({
          background: normalizeAppBackground({ ...state.background, ...patch }),
        })),

      resetBackground: () => set({ background: { ...DEFAULT_APP_BACKGROUND } }),

      setOutlineVisible: (visible) => set({ outlineVisible: visible }),
      toggleOutlineVisible: () => set((state) => ({ outlineVisible: !state.outlineVisible })),
      setWebDocExpanded: (expanded) => set({ webDocExpanded: expanded }),
      setFileTreeExpanded: (expanded) => set({ fileTreeExpanded: expanded }),

      setSidebarVisible: (visible) => set({ sidebarVisible: visible }),

      toggleSidebar: () => set((state) => ({ sidebarVisible: !state.sidebarVisible })),

      openSecondaryPane: (filePath) =>
        set((state) => ({
          secondaryPaneOpen: true,
          ...(filePath !== undefined ? { secondaryFilePath: filePath } : {}),
        })),

      closeSecondaryPane: () => set({ secondaryPaneOpen: false }),

      toggleSecondaryPane: (fallbackFilePath) =>
        set((state) => {
          if (state.secondaryPaneOpen) {
            return { secondaryPaneOpen: false }
          }
          return {
            secondaryPaneOpen: true,
            secondaryFilePath: state.secondaryFilePath ?? fallbackFilePath ?? null,
          }
        }),

      syncSecondaryPathRemoved: (removedPath) =>
        set((state) => {
          if (!state.secondaryFilePath) return state
          const normalizedRemoved = removedPath.replace(/\\/g, '/').replace(/\/+$/, '')
          const normalizedCurrent = state.secondaryFilePath.replace(/\\/g, '/')
          if (
            normalizedCurrent === normalizedRemoved ||
            normalizedCurrent.startsWith(`${normalizedRemoved}/`)
          ) {
            return { secondaryFilePath: null }
          }
          return state
        }),

      syncSecondaryPathRenamed: (oldPath, newPath) =>
        set((state) => {
          if (!state.secondaryFilePath) return state
          const normalizedOld = oldPath.replace(/\\/g, '/').replace(/\/+$/, '')
          const normalizedCurrent = state.secondaryFilePath.replace(/\\/g, '/')
          if (normalizedCurrent === normalizedOld) {
            return { secondaryFilePath: newPath }
          }
          if (normalizedCurrent.startsWith(`${normalizedOld}/`)) {
            const sep = newPath.includes('\\') ? '\\' : '/'
            const suffix = normalizedCurrent.slice(normalizedOld.length + 1).replace(/\//g, sep)
            return { secondaryFilePath: `${newPath.replace(/[/\\]+$/, '')}${sep}${suffix}` }
          }
          return state
        }),

      getFileState: (filePath, workspaceId) => {
        const key = resolveFileKey(filePath, workspaceId)
        const stored = get().fileStates[key]
        if (stored) return stored
        const defaultViewMode = useAppSettingsStore.getState().defaultViewMode
        return { ...DEFAULT_FILE_STATE, viewMode: defaultViewMode }
      },

      setViewMode: (filePath, mode, workspaceId) => {
        const key = resolveFileKey(filePath, workspaceId)
        const prev = get().fileStates[key]
        if (prev?.viewMode === mode) return

        set((state) => ({
          fileStates: {
            ...state.fileStates,
            [key]: {
              ...(state.fileStates[key] ?? DEFAULT_FILE_STATE),
              viewMode: mode,
            },
          },
        }))
      },

      saveScrollState: (filePath, editorScrollRatio, previewScrollRatio, workspaceId) => {
        const key = resolveFileKey(filePath, workspaceId)
        const prev = get().fileStates[key]
        if (
          prev &&
          prev.editorScrollRatio === editorScrollRatio &&
          prev.previewScrollRatio === previewScrollRatio
        ) {
          return
        }

        set((state) => ({
          fileStates: {
            ...state.fileStates,
            [key]: {
              ...(state.fileStates[key] ?? DEFAULT_FILE_STATE),
              editorScrollRatio,
              previewScrollRatio,
            },
          },
        }))
      },
    }),
    {
      name: 'markdown-editor-ui',
      partialize: (state) => ({
        theme: state.theme,
        themePreset: state.themePreset,
        lastLightPreset: state.lastLightPreset,
        lastDarkPreset: state.lastDarkPreset,
        background: state.background,
        outlineVisible: state.outlineVisible,
        webDocExpanded: state.webDocExpanded,
        fileTreeExpanded: state.fileTreeExpanded,
        sidebarVisible: state.sidebarVisible,
        fileStates: state.fileStates,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<EditorUiStore> & { theme?: unknown }
        const themePreset = normalizeThemePreset(p.themePreset, p.theme)
        const activePreset = getThemePreset(themePreset)
        const lastLightPreset =
          isThemePresetId(p.lastLightPreset) &&
          getThemePreset(p.lastLightPreset).appearance === 'light'
            ? p.lastLightPreset
            : activePreset.appearance === 'light'
              ? activePreset.id
              : DEFAULT_LIGHT_PRESET
        const lastDarkPreset =
          isThemePresetId(p.lastDarkPreset) &&
          getThemePreset(p.lastDarkPreset).appearance === 'dark'
            ? p.lastDarkPreset
            : activePreset.appearance === 'dark'
              ? activePreset.id
              : DEFAULT_DARK_PRESET

        return {
          ...current,
          ...p,
          theme: activePreset.appearance,
          themePreset: activePreset.id,
          lastLightPreset,
          lastDarkPreset,
          background: normalizeAppBackground(p.background),
        }
      },
    },
  ),
)

/** 读取单文件 UI 状态；须用 useShallow，避免 getFileState 每次返回新对象导致无限重渲染 */
export function useFileUiState(filePath?: string, workspaceId?: string): FileUiState {
  const defaultViewMode = useAppSettingsStore((state) => state.defaultViewMode)

  return useEditorUiStore(
    useShallow((state) => {
      const key = resolveFileKey(filePath, workspaceId)
      const stored = state.fileStates[key]
      if (stored) return stored
      return { ...DEFAULT_FILE_STATE, viewMode: defaultViewMode }
    }),
  )
}
