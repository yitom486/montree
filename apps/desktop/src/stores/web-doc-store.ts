import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { normalizeWebDocInputUrl } from '@montree/web-doc'
import { sanitizeWebDocHistoryUrl, type WebDocViewMode } from '../../contracts/web-doc'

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

        set((state) => ({
          pageUrl: normalized,
          viewMode: options?.preserveViewMode ? state.viewMode : 'reader',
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
