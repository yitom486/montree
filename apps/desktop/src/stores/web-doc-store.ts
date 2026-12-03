import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { normalizeWebDocInputUrl } from '@montree/web-doc'
import type { WebDocViewMode } from '../../contracts/web-doc'

const MAX_RECENT = 12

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

        set((state) => {
          const recentUrls = [
            normalized,
            ...state.recentUrls.filter((item) => item !== normalized),
          ].slice(0, MAX_RECENT)
          return {
            pageUrl: normalized,
            viewMode: options?.preserveViewMode ? state.viewMode : 'reader',
            recentUrls,
          }
        })
        return normalized
      },

      setViewMode: (mode) => {
        set({ viewMode: mode })
      },

      syncBrowserUrl: (rawUrl) => {
        const normalized = normalizeWebDocInputUrl(rawUrl)
        if (!normalized) return
        set((state) => {
          if (state.pageUrl === normalized) return state
          const recentUrls = [
            normalized,
            ...state.recentUrls.filter((item) => item !== normalized),
          ].slice(0, MAX_RECENT)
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
    },
  ),
)
