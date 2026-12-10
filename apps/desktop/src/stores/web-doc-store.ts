import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { normalizeWebDocInputUrl } from '@montree/web-doc'
import {
  resolveDefaultWebDocViewMode,
  sanitizeWebDocHistoryUrl,
  type WebDocViewMode,
} from '../../contracts/web-doc'
import { useAppSettingsStore } from './app-settings-store'
import { useReaderHudUiStore } from './acp/reader-hud-store'

const MAX_RECENT = 12

function prependHistoryUrl(prev: readonly string[], rawUrl: string): string[] {
  const cleaned = sanitizeWebDocHistoryUrl(rawUrl)
  if (!cleaned) return [...prev]
  return [cleaned, ...prev.filter((item) => item !== cleaned)].slice(0, MAX_RECENT)
}

function sanitizeHistoryList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const cleaned = sanitizeWebDocHistoryUrl(item)
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    result.push(cleaned)
    if (result.length >= MAX_RECENT) break
  }
  return result
}

interface OpenWebDocOptions {
  preserveViewMode?: boolean
  initialViewMode?: WebDocViewMode
}

interface WebDocStore {
  pageUrl: string | null
  viewMode: WebDocViewMode
  recentUrls: string[]
  openPage: (rawUrl: string, options?: OpenWebDocOptions) => string | null
  setViewMode: (mode: WebDocViewMode) => void
  syncBrowserUrl: (rawUrl: string) => void
  closePage: () => void
}

export const useWebDocStore = create<WebDocStore>()(
  persist(
    (set) => ({
      pageUrl: null,
      viewMode: 'reader',
      recentUrls: [],

      openPage: (rawUrl, options) => {
        const normalized = normalizeWebDocInputUrl(rawUrl)
        if (!normalized) return null
        const defaultMode = resolveDefaultWebDocViewMode(
          normalized,
          useAppSettingsStore.getState().webDocDefaultViewMode,
        )

        set((state) => ({
          pageUrl: normalized,
          viewMode: options?.initialViewMode ?? (options?.preserveViewMode ? state.viewMode : defaultMode),
          recentUrls: prependHistoryUrl(state.recentUrls, normalized),
        }))
        return normalized
      },

      setViewMode: (mode) => {
        set({ viewMode: mode })
      },

      syncBrowserUrl: (rawUrl) => {
        const normalized = normalizeWebDocInputUrl(rawUrl)
        if (!normalized) return
        set((state) => {
          const recentUrls = prependHistoryUrl(state.recentUrls, normalized)
          const sameRecent =
            recentUrls.length === state.recentUrls.length &&
            recentUrls.every((item, idx) => item === state.recentUrls[idx])
          if (state.pageUrl === normalized && sameRecent) return state
          return { pageUrl: normalized, recentUrls }
        })
      },

      closePage: () => {
        set({ pageUrl: null, viewMode: 'reader' })
      },
    }),
    {
      name: 'montree-web-doc',
      partialize: (state) => ({
        recentUrls: state.recentUrls,
      }),
      merge: (persistedState, currentState) => {
        const persisted = persistedState as { recentUrls?: unknown } | null | undefined
        return {
          ...currentState,
          recentUrls: sanitizeHistoryList(persisted?.recentUrls),
        }
      },
    },
  ),
)

/**
 * 统一在 Montree 内部「原网页模式」打开 http(s) 链接（普通点击不跳外部浏览器；Ctrl/Cmd+点击才走系统浏览器）。
 */
export function openWebUrlInAppBrowser(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!/^https?:\/\//i.test(trimmed)) return false
  const normalized = useWebDocStore.getState().openPage(trimmed, { initialViewMode: 'browser' })
  if (!normalized) return false
  useAppSettingsStore.getState().setLastWebDocUrl(normalized)
  useReaderHudUiStore.getState().setIsLibraryOpen(false)
  return true
}
