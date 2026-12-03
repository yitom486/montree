import type { WebDocFetchPayload, WebDocFetchResult, Result, AppError } from '@yitom/contracts'

export const WEB_DOC_IMAGE_IPC = 'web-doc:fetch-image'
export interface WebDocImagePayload { pageUrl: string; url: string }
export interface WebDocImageResult { url: string; dataUrl: string }
export interface WebDocImagesAPI {
  fetch: (payload: WebDocImagePayload) => Promise<Result<WebDocImageResult, AppError>>
}

/** 页面声明的 Markdown 正文源（`<link rel="alternate" type="text/markdown">`）。 */
export interface WebDocMarkdownSource {
  url: string
  text: string
}

export interface WebDocFetchPayloadWithMarkdown extends WebDocFetchPayload {
  /** 优先抓取页面声明的 Markdown 源；抓取失败时仍回退 HTML。 */
  preferMarkdown?: boolean
}

export type WebDocFetchResultWithMarkdown = WebDocFetchResult & {
  markdown?: WebDocMarkdownSource
}

/** 在线文档原网页模式的持久化会话分区（与主窗口和其他外部资源槽位隔离，零 preload） */
export const WEB_DOC_BROWSER_PARTITION = 'persist:web-doc-browser'

export type WebDocViewMode = 'reader' | 'browser'

export interface WebDocBrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface WebDocBrowserState {
  attached: boolean
  visible: boolean
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  loadError: string | null
}

export type WebDocBrowserCommand = 'back' | 'forward' | 'reload' | 'stop'

export interface WebDocBrowserOpenPayload {
  url: string
  bounds: WebDocBrowserBounds
  visible?: boolean
}

export interface WebDocBrowserBoundsPayload {
  bounds: WebDocBrowserBounds
  visible: boolean
}

export interface WebDocBrowserExtractedPage {
  url: string
  title: string
  html: string
}

export interface WebDocBrowserHeading {
  label: string
  level: number
  href?: string
}

export interface WebDocBrowserImageRef {
  src: string
  alt?: string
  loaded?: boolean
  visible?: boolean
}

export interface WebDocBrowserSnapshot {
  url: string
  title: string
  text: string
  viewportText: string
  selectionText: string
  headings: WebDocBrowserHeading[]
  images: WebDocBrowserImageRef[]
}

export const WEB_DOC_BROWSER_IPC = {
  open: 'web-doc:browser-open',
  setBounds: 'web-doc:browser-set-bounds',
  command: 'web-doc:browser-command',
  extractPage: 'web-doc:browser-extract-page',
  readSnapshot: 'web-doc:browser-read-snapshot',
  close: 'web-doc:browser-close',
  clearSession: 'web-doc:browser-clear-session',
  onState: 'web-doc:browser-state',
} as const

export interface WebDocBrowserAPI {
  open: (payload: WebDocBrowserOpenPayload) => Promise<Result<WebDocBrowserState, AppError>>
  setBounds: (payload: WebDocBrowserBoundsPayload) => Promise<Result<void, AppError>>
  command: (action: WebDocBrowserCommand) => Promise<Result<WebDocBrowserState, AppError>>
  extractPage: () => Promise<Result<WebDocBrowserExtractedPage, AppError>>
  readSnapshot: () => Promise<Result<WebDocBrowserSnapshot, AppError>>
  close: () => Promise<Result<void, AppError>>
  clearSession: () => Promise<Result<void, AppError>>
  onState: (callback: (state: WebDocBrowserState) => void) => () => void
}
