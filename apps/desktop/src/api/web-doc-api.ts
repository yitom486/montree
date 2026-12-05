import type {
  WebDocDiscoverTocPayload,
  WebDocDiscoverTocResult,
} from '@montree/contracts'
import type { AppError } from '@montree/contracts'
import type { Result } from '@montree/contracts'
import type { ElectronAPI } from '@montree/contracts'
import { err } from '@montree/contracts'
import type {
  WebDocBrowserBoundsPayload,
  WebDocBrowserCommand,
  WebDocBrowserExtractedPage,
  WebDocBrowserOpenPayload,
  WebDocBrowserSnapshot,
  WebDocBrowserState,
  WebDocFetchPayloadWithMarkdown,
  WebDocFetchResultWithMarkdown,
  WebDocImagePayload,
  WebDocImageResult,
} from '../../contracts/web-doc'

function requireElectronAPI(): Result<ElectronAPI, AppError> {
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined
  if (!api?.fetchWebDocPage || !api.discoverWebDocToc) {
    return err({
      code: 'API_UNAVAILABLE',
      message: '在线文档 API 不可用（请重启应用以加载最新 preload）',
    })
  }
  return { ok: true, value: api }
}

export const webDocApi = {
  async fetchImage(payload: WebDocImagePayload): Promise<Result<WebDocImageResult, AppError>> {
    if (!window.montreeWebDocImages) return err({ code: 'API_UNAVAILABLE', message: '阅读器图片接口未就绪，请重启应用' })
    return window.montreeWebDocImages.fetch(payload)
  },
  async fetchPage(
    payload: WebDocFetchPayloadWithMarkdown,
  ): Promise<Result<WebDocFetchResultWithMarkdown, AppError>> {
    const api = requireElectronAPI()
    if (!api.ok) return api
    return api.value.fetchWebDocPage(payload)
  },

  async discoverToc(
    payload: WebDocDiscoverTocPayload,
  ): Promise<Result<WebDocDiscoverTocResult, AppError>> {
    const api = requireElectronAPI()
    if (!api.ok) return api
    return api.value.discoverWebDocToc(payload)
  },
}

const BROWSER_UNAVAILABLE: Result<never, AppError> = err({
  code: 'API_UNAVAILABLE',
  message: '原网页视图接口未就绪，请重启应用以加载最新 preload',
})

export const webDocBrowserApi = {
  isAvailable(): boolean {
    return typeof window !== 'undefined' && Boolean(window.montreeWebDocBrowser)
  },
  async open(payload: WebDocBrowserOpenPayload): Promise<Result<WebDocBrowserState, AppError>> {
    if (!window.montreeWebDocBrowser) return BROWSER_UNAVAILABLE
    return window.montreeWebDocBrowser.open(payload)
  },
  async setBounds(payload: WebDocBrowserBoundsPayload): Promise<Result<void, AppError>> {
    if (!window.montreeWebDocBrowser) return BROWSER_UNAVAILABLE
    return window.montreeWebDocBrowser.setBounds(payload)
  },
  async command(action: WebDocBrowserCommand): Promise<Result<WebDocBrowserState, AppError>> {
    if (!window.montreeWebDocBrowser) return BROWSER_UNAVAILABLE
    return window.montreeWebDocBrowser.command(action)
  },
  async extractPage(): Promise<Result<WebDocBrowserExtractedPage, AppError>> {
    if (!window.montreeWebDocBrowser) return BROWSER_UNAVAILABLE
    return window.montreeWebDocBrowser.extractPage()
  },
  async readSnapshot(): Promise<Result<WebDocBrowserSnapshot, AppError>> {
    if (!window.montreeWebDocBrowser) return BROWSER_UNAVAILABLE
    return window.montreeWebDocBrowser.readSnapshot()
  },
  async captureBackdrop(): Promise<Result<string | null, AppError>> {
    if (!window.montreeWebDocBrowser) return BROWSER_UNAVAILABLE
    return window.montreeWebDocBrowser.captureBackdrop()
  },
  async close(): Promise<Result<void, AppError>> {
    if (!window.montreeWebDocBrowser) return BROWSER_UNAVAILABLE
    return window.montreeWebDocBrowser.close()
  },
  async clearSession(): Promise<Result<void, AppError>> {
    if (!window.montreeWebDocBrowser) return BROWSER_UNAVAILABLE
    return window.montreeWebDocBrowser.clearSession()
  },
  onState(callback: (state: WebDocBrowserState) => void): () => void {
    if (!window.montreeWebDocBrowser) return () => {}
    return window.montreeWebDocBrowser.onState(callback)
  },
}
