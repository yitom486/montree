import type { WebDocFetchPayload, WebDocFetchResult, Result, AppError } from '@montree/contracts'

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

/** 在线文档打开时的默认模式策略：自动按页面类型判断 / 始终优先阅读 / 始终优先原网页 */
export type WebDocDefaultViewMode = 'auto' | 'reader' | 'browser'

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
  devToolsOpen?: boolean
}

export type WebDocBrowserCommand = 'back' | 'forward' | 'reload' | 'stop' | 'toggle-devtools'

export type WebDocBrowserConsoleLevel = 'verbose' | 'info' | 'warning' | 'error'

export interface WebDocBrowserConsoleEntry {
  level: WebDocBrowserConsoleLevel
  message: string
  source?: string
  line?: number
  timestamp: number
}

export interface WebDocBrowserNetworkErrorEntry {
  method: string
  url: string
  statusCode?: number
  error?: string
  resourceType?: string
  timestamp: number
}

export interface WebDocBrowserDiagnosticsOptions {
  includeConsole?: boolean
  includeNetwork?: boolean
  includeDebugHook?: boolean
  limit?: number
  clear?: boolean
}

export interface WebDocBrowserDiagnostics {
  url: string
  origin: string
  devToolsOpen: boolean
  consoleEntries: WebDocBrowserConsoleEntry[]
  networkErrors: WebDocBrowserNetworkErrorEntry[]
  debugState?: unknown
  debugStateTruncated?: boolean
  debugStateError?: string
}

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

export interface WebDocBrowserSection {
  label: string
  level: number
  href?: string
  text: string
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
  sections?: WebDocBrowserSection[]
  images: WebDocBrowserImageRef[]
}

export const WEB_DOC_BROWSER_IPC = {
  open: 'web-doc:browser-open',
  setBounds: 'web-doc:browser-set-bounds',
  command: 'web-doc:browser-command',
  extractPage: 'web-doc:browser-extract-page',
  readSnapshot: 'web-doc:browser-read-snapshot',
  captureBackdrop: 'web-doc:browser-capture-backdrop',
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
  captureBackdrop: () => Promise<Result<string | null, AppError>>
  close: () => Promise<Result<void, AppError>>
  clearSession: () => Promise<Result<void, AppError>>
  onState: (callback: (state: WebDocBrowserState) => void) => () => void
}

const TRANSIENT_AUTH_HOST_PATTERNS = [
  /^accounts\.google\./i,
  /^(?:login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|idmsa\.apple\.com|auth\.openai\.com|challenges\.cloudflare\.com)$/i,
  /\.(?:auth0\.com|okta\.com)$/i,
]

const TRANSIENT_AUTH_PATH_PATTERNS = [
  /\/(?:signin|sign-in|login|log-in|logout|signout|oauth2?|authorize|callback|auth|sso|saml|challenge|checkpoint|verify|captcha|cdn-cgi|servicelogin)(?:\/|$)/i,
  /\/accounts\/(?:setsid|checkconnection)(?:\/|$)/i,
]

const SENSITIVE_HISTORY_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'id_token',
  'refresh_token',
  'code',
  'state',
  'nonce',
  'session',
  'sid',
  'sig',
  'signature',
  'auth',
  'key',
  'api_key',
  'apikey',
  'password',
  'passwd',
  'secret',
  'ticket',
  'samlresponse',
  'continue',
])

/** 判定 URL 是否为登录、OAuth 跳转、人机验证等临时中转页（不应写入最近浏览历史）。 */
export function isTransientWebDocAuthUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim())
    if (!['http:', 'https:'].includes(parsed.protocol)) return true
    const host = parsed.hostname.toLowerCase()
    if (TRANSIENT_AUTH_HOST_PATTERNS.some((re) => re.test(host))) {
      return true
    }
    const path = parsed.pathname.toLowerCase()
    return TRANSIENT_AUTH_PATH_PATTERNS.some((re) => re.test(path))
  } catch {
    return true
  }
}

const INTERACTIVE_WEB_APP_ROOT_DOMAINS = [
  'chatgpt.com',
  'claude.ai',
  'perplexity.ai',
  'grok.com',
  'poe.com',
  'doubao.com',
  'kimi.com',
  'notion.so',
  'figma.com',
  'linear.app',
  'excalidraw.com',
  'miro.com',
  'discord.com',
  'x.com',
  'twitter.com',
  'youtube.com',
  'bilibili.com',
  'xiaohongshu.com',
  'weibo.com',
] as const

const INTERACTIVE_WEB_APP_EXACT_HOSTS = new Set<string>([
  'chat.openai.com',
  'gemini.google.com',
  'aistudio.google.com',
  'notebooklm.google.com',
  'chat.deepseek.com',
  'kimi.moonshot.cn',
  'app.slack.com',
  'web.whatsapp.com',
  'web.telegram.org',
  'mail.google.com',
  'calendar.google.com',
  'drive.google.com',
  'docs.google.com',
  'sheets.google.com',
  'slides.google.com',
])

function isInteractiveWebAppHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  if (INTERACTIVE_WEB_APP_EXACT_HOSTS.has(host)) return true
  return INTERACTIVE_WEB_APP_ROOT_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  )
}

/**
 * 依据用户偏好与页面特征决定打开在线文档时的默认浏览模式：
 * - `reader` / `browser`：直接遵循显式偏好；
 * - `auto`：交互式 Web 应用域名或站点根首页（无路径与查询参数）默认进入原网页，
 *   其余文章/文档子路径保持纯净阅读模式。
 */
export function resolveDefaultWebDocViewMode(
  rawUrl: string,
  preference: WebDocDefaultViewMode = 'auto',
): WebDocViewMode {
  if (preference === 'reader' || preference === 'browser') {
    return preference
  }
  try {
    const parsed = new URL(rawUrl.trim())
    if (!['http:', 'https:'].includes(parsed.protocol)) return 'reader'
    if (isInteractiveWebAppHost(parsed.hostname)) return 'browser'
    const isBareRootHomepage =
      (parsed.pathname === '' || parsed.pathname === '/') && parsed.search === ''
    return isBareRootHomepage ? 'browser' : 'reader'
  } catch {
    return 'reader'
  }
}

/** 过滤中转页并剥离敏感凭据/回调 query 参数后，返回可落入历史记录的纯净 URL。 */
export function sanitizeWebDocHistoryUrl(rawUrl: string): string | null {
  if (isTransientWebDocAuthUrl(rawUrl)) return null
  try {
    const parsed = new URL(rawUrl.trim())
    parsed.hash = ''
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_HISTORY_QUERY_KEYS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key)
      }
    }
    return parsed.toString()
  } catch {
    return null
  }
}
