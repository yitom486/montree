import type { AppError, Result } from '@montree/contracts'

export const RESOURCE_SLOTS_IPC = {
  list: 'resource-slots:list',
  create: 'resource-slots:create',
  update: 'resource-slots:update',
  remove: 'resource-slots:remove',
  open: 'resource-slots:open',
  close: 'resource-slots:close',
  clearSession: 'resource-slots:clear-session',
  resetSlot: 'resource-slots:reset-slot',
  listDownloads: 'resource-slots:list-downloads',
  openDownloadedFile: 'resource-slots:open-downloaded-file',
  revealDownloadedFile: 'resource-slots:reveal-downloaded-file',
  pickDownloadDir: 'resource-slots:pick-download-dir',
  browserGetState: 'resource-slots:browser-get-state',
  browserCommand: 'resource-slots:browser-command',
  onBrowserState: 'resource-slots:browser-state',
  onDownloadEvent: 'resource-slots:download-event',
  onOpenFileRequest: 'resource-slots:open-file-request',
} as const

export type ResourceProxyMode = 'system' | 'direct' | 'custom'
export type ResourceDownloadTarget = 'library' | 'workspace' | 'custom'
export type ResourceDownloadState = 'progressing' | 'completed' | 'cancelled' | 'interrupted'

export interface ResourceSlot {
  /** 固定唯一槽位 ID，创建后永不变更（与入口域名彻底解耦） */
  id: string
  /** 用户可自由修改的展示名称 */
  name: string
  /** 用户可随时修改的入口 URL（换域名只改此处，不丢会话容器） */
  entryUrl: string
  /** 自动记忆最近一次成功访问的有效落点 URL */
  lastVisitedUrl?: string
  /** 固定 Electron Session 分区名：`persist:resource-${id}` */
  partition: string
  /** 是否开启自动记忆有效落点地址（默认 true） */
  rememberLastUrl: boolean
  /** 独立代理模式（默认 system） */
  proxyMode: ResourceProxyMode
  /** 自定义代理地址（如 socks5://127.0.0.1:7897 或 http://127.0.0.1:7897） */
  proxyUrl?: string
  /** 下载落盘目标位置（默认 library） */
  downloadTarget: ResourceDownloadTarget
  /** 自定义下载目录（downloadTarget === 'custom' 时使用） */
  customDownloadDir?: string
  createdAt: number
  updatedAt: number
}

export interface ResourceSlotCreatePayload {
  name: string
  entryUrl: string
  rememberLastUrl?: boolean
  proxyMode?: ResourceProxyMode
  proxyUrl?: string
  downloadTarget?: ResourceDownloadTarget
  customDownloadDir?: string
}

export interface ResourceSlotUpdatePayload {
  id: string
  name?: string
  entryUrl?: string
  clearLastVisitedUrl?: boolean
  rememberLastUrl?: boolean
  proxyMode?: ResourceProxyMode
  proxyUrl?: string
  downloadTarget?: ResourceDownloadTarget
  customDownloadDir?: string
}

export interface ResourceDownloadItem {
  id: string
  slotId: string
  slotName: string
  fileName: string
  savePath: string
  url: string
  mimeType: string
  receivedBytes: number
  totalBytes: number
  state: ResourceDownloadState
  supportedByMontree: boolean
  error?: string
  startedAt: number
  completedAt?: number
}

export interface ResourceBrowserLoadError {
  errorCode: number
  errorDescription: string
  validatedUrl: string
}

export interface ResourceBrowserState {
  slot: ResourceSlot
  currentUrl: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  loadError: ResourceBrowserLoadError | null
}

export type ResourceBrowserCommand =
  | { type: 'back' }
  | { type: 'forward' }
  | { type: 'reload' }
  | { type: 'stop' }
  | { type: 'home' }
  | { type: 'navigate'; url: string }
  | {
      type: 'set-chrome-layout'
      overlayVisible?: boolean
      topInset?: number
      bottomInset?: number
    }

export interface ResourceOpenFileRequest {
  filePath: string
  fileName: string
  slotId?: string
  slotName?: string
}

export interface ResourceSlotsAPI {
  list: () => Promise<Result<ResourceSlot[], AppError>>
  create: (payload: ResourceSlotCreatePayload) => Promise<Result<ResourceSlot, AppError>>
  update: (payload: ResourceSlotUpdatePayload) => Promise<Result<ResourceSlot, AppError>>
  remove: (slotId: string) => Promise<Result<void, AppError>>
  open: (payload: { slotId: string; workspaceRoot?: string }) => Promise<Result<ResourceSlot, AppError>>
  close: (slotId: string) => Promise<Result<void, AppError>>
  clearSession: (slotId: string) => Promise<Result<void, AppError>>
  resetSlot: (slotId: string) => Promise<Result<ResourceSlot, AppError>>
  listDownloads: () => Promise<Result<ResourceDownloadItem[], AppError>>
  openDownloadedFile: (payload: { filePath: string; slotId?: string }) => Promise<Result<void, AppError>>
  revealDownloadedFile: (filePath: string) => Promise<Result<void, AppError>>
  pickDownloadDir: () => Promise<Result<string, AppError>>
  browserGetState: (slotId: string) => Promise<Result<ResourceBrowserState, AppError>>
  browserCommand: (slotId: string, command: ResourceBrowserCommand) => Promise<Result<void, AppError>>
  onBrowserState: (callback: (state: ResourceBrowserState) => void) => () => void
  onDownloadEvent: (callback: (item: ResourceDownloadItem) => void) => () => void
  onOpenFileRequest: (callback: (request: ResourceOpenFileRequest) => void) => () => void
}

const SUPPORTED_DOC_EXTENSIONS = new Set([
  '.pdf',
  '.epub',
  '.mobi',
  '.azw3',
  '.md',
  '.markdown',
  '.txt',
  '.docx',
  '.html',
  '.htm',
  '.typ',
  '.csv',
  '.xlsx',
  '.pptx',
])

const TRANSIENT_PATH_PATTERNS = [
  '/cdn-cgi/challenge-platform',
  '/oauth/callback',
  '/auth/callback',
]

/** 为槽位 ID 生成永久绑定的 Electron persist 分区名称。 */
export function resourceSlotPartition(id: string): string {
  return `persist:resource-${id}`
}

/** 校验并规范化外部资源站 URL（仅允许 http / https；裸域名自动补 https://）。 */
export function normalizeResourceHttpUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:/i.test(trimmed)) {
    return null
  }
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.hostname) return null
    return parsed.toString()
  } catch {
    return null
  }
}

/** 校验代理 URL（支持 http / https / socks4 / socks5）。 */
export function normalizeResourceProxyUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'socks4:' &&
      parsed.protocol !== 'socks5:'
    ) {
      return null
    }
    if (!parsed.hostname) return null
    const auth =
      parsed.username || parsed.password
        ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@`
        : ''
    return `${parsed.protocol}//${auth}${parsed.host}`
  } catch {
    return null
  }
}

/** 判断下载文件名是否为 Montree 阅读器或编辑器可直接打开的文档格式。 */
export function isSupportedMontreeDocument(fileName: string): boolean {
  const lower = fileName.trim().toLowerCase()
  const dot = lower.lastIndexOf('.')
  if (dot < 0) return false
  return SUPPORTED_DOC_EXTENSIONS.has(lower.slice(dot))
}

/** 清洗下载文件名：解码编码名、去除路径分隔符/控制字符与常见冗余站名后缀。 */
export function sanitizeResourceDownloadFilename(rawName: string): string {
  let decoded = rawName.trim()
  try {
    if (/%[0-9a-f]{2}/i.test(decoded)) {
      decoded = decodeURIComponent(decoded)
    }
  } catch {
    // 保留原字符串
  }
  const base = decoded.split(/[\\/]/).pop() ?? ''
  // 去掉控制字符与系统非法文件名字符
  // eslint-disable-next-line no-control-regex
  const cleanedChars = base.replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleanedChars || cleanedChars === '.' || cleanedChars === '..') {
    return 'download.bin'
  }
  const dot = cleanedChars.lastIndexOf('.')
  const stem = dot > 0 ? cleanedChars.slice(0, dot) : cleanedChars
  const ext = dot > 0 ? cleanedChars.slice(dot) : ''
  const cleanedStem = stem
    .replace(/\s*\(z-library\)\s*$/i, '')
    .replace(/\s*\(z-lib\.org\)\s*$/i, '')
    .trim()
  if (!cleanedStem) {
    return ext ? `download${ext}` : 'download.bin'
  }
  return `${cleanedStem}${ext}`
}

/** 仅在主框架成功加载常规 http(s) 页面时记忆 lastVisitedUrl，避免记住错误页或验证中转页。 */
export function shouldRememberLastVisitedUrl(url: string, statusCode?: number): boolean {
  if (typeof statusCode === 'number' && (statusCode < 200 || statusCode >= 400)) {
    return false
  }
  const normalized = normalizeResourceHttpUrl(url)
  if (!normalized) return false
  try {
    const parsed = new URL(normalized)
    const lowerPath = parsed.pathname.toLowerCase()
    return !TRANSIENT_PATH_PATTERNS.some((pattern) => lowerPath.includes(pattern))
  } catch {
    return false
  }
}
