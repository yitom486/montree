import { BrowserWindow, WebContentsView, session, type WebContents } from 'electron'
import { err, ok, toAppError, type AppError, type Result } from '@yitom/contracts'
import {
  WEB_DOC_BROWSER_IPC,
  WEB_DOC_BROWSER_PARTITION,
  type WebDocBrowserBounds,
  type WebDocBrowserBoundsPayload,
  type WebDocBrowserCommand,
  type WebDocBrowserExtractedPage,
  type WebDocBrowserOpenPayload,
  type WebDocBrowserSnapshot,
  type WebDocBrowserState,
} from '../../../contracts/web-doc'
import { getWebDocLoopbackOrigin, normalizeWebDocUrl } from './url-policy'

const MIN_ZOOM_FACTOR = 0.5
const MAX_ZOOM_FACTOR = 2.0
const ZOOM_STEP = 0.1
const MAX_EXTRACTED_HTML_BYTES = 5 * 1024 * 1024

interface ManagedWebDocBrowser {
  ownerWindow: BrowserWindow
  ownerWcId: number
  webView: WebContentsView
  bounds: WebDocBrowserBounds
  visible: boolean
  loadError: string | null
  lastRequestedUrl: string
}

const activeBrowsers = new Map<number, ManagedWebDocBrowser>()
const ownerWcToWindowId = new Map<number, number>()

export function clampWebDocBrowserZoom(factor: number): number {
  return Math.min(MAX_ZOOM_FACTOR, Math.max(MIN_ZOOM_FACTOR, Number(factor.toFixed(2))))
}

export function normalizeBrowserBounds(raw: WebDocBrowserBounds | null | undefined): WebDocBrowserBounds {
  if (!raw || typeof raw !== 'object') {
    return { x: 0, y: 0, width: 0, height: 0 }
  }
  const clampCoord = (value: unknown) => {
    const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0
    return Math.max(0, Math.min(10_000, n))
  }
  return {
    x: clampCoord(raw.x),
    y: clampCoord(raw.y),
    width: clampCoord(raw.width),
    height: clampCoord(raw.height),
  }
}

export function shouldIgnoreLoadFailure(errorCode: number): boolean {
  // Chromium ERR_ABORTED (-3) 在重定向或主动切页时常见，不作为加载失败展示
  return errorCode === -3
}

/** 仅执行只读序列化，不向目标网页注入任何 IPC 或特权对象 */
export const WEB_DOC_BROWSER_EXTRACT_SCRIPT = `(() => {
  const html = document.documentElement ? '<!DOCTYPE html>\\n' + document.documentElement.outerHTML : '';
  return {
    url: location.href,
    title: document.title || '',
    html,
  };
})()`

/** 只读采集正文、视口文本、选区、标题与图片引用，供原网页模式下的只读 MCP 工具使用 */
export const WEB_DOC_BROWSER_SNAPSHOT_SCRIPT = `(() => {
  const MAX_TEXT = 200000;
  const MAX_VIEWPORT = 30000;
  const MAX_HEADINGS = 200;
  const MAX_IMAGES = 20;
  const clean = (raw) => String(raw || '').replace(/\\r\\n/g, '\\n').replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
  const bodyText = clean(document.body ? document.body.innerText : '');
  const mainEl = document.querySelector('article, main, [role="main"]');
  const mainText = mainEl ? clean(mainEl.innerText) : '';
  const text = (mainText.length >= 200 && mainText.length >= bodyText.length * 0.25 ? mainText : bodyText).slice(0, MAX_TEXT);

  const vh = window.innerHeight || 800;
  const vw = window.innerWidth || 1200;
  const root = mainEl && mainText.length >= 200 ? mainEl : document.body;
  const viewportParts = [];
  let viewportChars = 0;
  if (root) {
    const blocks = root.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,td,th,figcaption');
    for (const el of blocks) {
      if (viewportChars >= MAX_VIEWPORT) break;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) continue;
      const blockText = clean(el.innerText);
      if (!blockText) continue;
      viewportParts.push(blockText);
      viewportChars += blockText.length + 2;
    }
  }
  const viewportText = (viewportParts.length > 0 ? viewportParts.join('\\n\\n') : text.slice(0, 20000)).slice(0, MAX_VIEWPORT);

  const selectionText = clean(window.getSelection ? window.getSelection().toString() : '');

  const headings = [];
  if (root) {
    for (const el of root.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      if (headings.length >= MAX_HEADINGS) break;
      const label = clean(el.textContent);
      if (!label) continue;
      const level = Number(el.tagName.slice(1)) || 1;
      const id = el.id ? '#' + encodeURIComponent(el.id) : undefined;
      headings.push({ label: label.slice(0, 200), level, ...(id ? { href: id } : {}) });
    }
  }

  const images = [];
  const seen = new Set();
  for (const img of Array.from(document.images || [])) {
    if (images.length >= MAX_IMAGES) break;
    const src = img.currentSrc || img.src || '';
    if (!src || !/^(?:https?:|data:image\\/)/i.test(src) || seen.has(src)) continue;
    seen.add(src);
    const rect = img.getBoundingClientRect();
    const visible = rect.width > 0 && rect.height > 0 && rect.bottom >= 0 && rect.top <= vh && rect.right >= 0 && rect.left <= vw;
    images.push({
      src,
      ...(img.alt ? { alt: img.alt.slice(0, 200) } : {}),
      loaded: Boolean(img.complete && img.naturalWidth > 0),
      visible,
    });
  }

  return {
    url: location.href,
    title: document.title || '',
    text,
    viewportText,
    selectionText,
    headings,
    images,
  };
})()`

function buildState(managed: ManagedWebDocBrowser): WebDocBrowserState {
  const wc = managed.webView.webContents
  const alive = !wc.isDestroyed()
  const rawUrl = alive ? wc.getURL() : ''
  const url =
    !rawUrl || rawUrl.startsWith('chrome-error://')
      ? managed.lastRequestedUrl
      : rawUrl
  return {
    attached: alive,
    visible: managed.visible && managed.bounds.width > 0 && managed.bounds.height > 0 && !managed.loadError,
    url,
    title: alive ? wc.getTitle() || '' : '',
    loading: alive && wc.isLoadingMainFrame(),
    canGoBack: alive && (wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack()),
    canGoForward: alive && (wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward()),
    loadError: managed.loadError,
  }
}

function emitState(managed: ManagedWebDocBrowser): void {
  if (managed.ownerWindow.isDestroyed()) return
  const wc = managed.ownerWindow.webContents
  if (wc.isDestroyed()) return
  try {
    wc.send(WEB_DOC_BROWSER_IPC.onState, buildState(managed))
  } catch {
    // 忽略窗口销毁瞬间的发送竞态
  }
}

function applyBounds(managed: ManagedWebDocBrowser): void {
  if (managed.ownerWindow.isDestroyed() || managed.webView.webContents.isDestroyed()) return
  const shouldShow =
    managed.visible &&
    !managed.loadError &&
    managed.bounds.width > 0 &&
    managed.bounds.height > 0
  managed.webView.setVisible(shouldShow)
  if (!shouldShow) {
    managed.webView.setBounds({ x: 0, y: 0, width: 0, height: 0 })
    return
  }
  managed.webView.setBounds(managed.bounds)
}

function disposeManagedBrowser(windowId: number): void {
  const managed = activeBrowsers.get(windowId)
  if (!managed) return
  activeBrowsers.delete(windowId)
  ownerWcToWindowId.delete(managed.ownerWcId)
  try {
    if (!managed.ownerWindow.isDestroyed()) {
      managed.ownerWindow.contentView.removeChildView(managed.webView)
    }
  } catch {
    // 忽略视图已移除时的清理异常
  }
  try {
    if (!managed.webView.webContents.isDestroyed()) {
      managed.webView.webContents.close({ waitForBeforeUnload: false })
    }
  } catch {
    // 忽略销毁竞态
  }
}

function attachBrowserListeners(managed: ManagedWebDocBrowser): void {
  const wc = managed.webView.webContents

  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.alt) return
    if (!input.control && !input.meta) return
    if (input.code === 'Equal' || input.code === 'NumpadAdd' || input.key === '=' || input.key === '+') {
      event.preventDefault()
      wc.setZoomFactor(clampWebDocBrowserZoom(wc.getZoomFactor() + ZOOM_STEP))
    } else if (input.code === 'Minus' || input.code === 'NumpadSubtract' || input.key === '-' || input.key === '_') {
      event.preventDefault()
      wc.setZoomFactor(clampWebDocBrowserZoom(wc.getZoomFactor() - ZOOM_STEP))
    } else if (input.code === 'Digit0' || input.code === 'Numpad0' || input.key === '0') {
      event.preventDefault()
      wc.setZoomFactor(1.0)
    }
  })

  wc.on('will-navigate', (event, url) => {
    if (!/^https?:\/\//i.test(url)) {
      event.preventDefault()
      return
    }
    managed.lastRequestedUrl = url
  })

  wc.setWindowOpenHandler(({ url, disposition }) => {
    if (!/^https?:\/\//i.test(url)) {
      return { action: 'deny' }
    }
    if (disposition === 'foreground-tab' || disposition === 'background-tab') {
      managed.lastRequestedUrl = url
      void wc.loadURL(url).catch(() => undefined)
      return { action: 'deny' }
    }
    // 仅放行 https 登录 / OAuth 弹窗，严格禁用 preload 与 Node 权限，隔离在同一持久化分区中
    if (/^https:\/\//i.test(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          webPreferences: {
            partition: WEB_DOC_BROWSER_PARTITION,
            sandbox: true,
            nodeIntegration: false,
            contextIsolation: true,
            webSecurity: true,
          },
        },
      }
    }
    return { action: 'deny' }
  })

  wc.on('did-start-loading', () => {
    managed.loadError = null
    applyBounds(managed)
    emitState(managed)
  })
  wc.on('did-stop-loading', () => {
    emitState(managed)
  })
  wc.on('did-navigate', (_event, url) => {
    if (url && !url.startsWith('chrome-error://')) {
      managed.lastRequestedUrl = url
      managed.loadError = null
      applyBounds(managed)
    }
    emitState(managed)
  })
  wc.on('did-navigate-in-page', (_event, url) => {
    if (url && !url.startsWith('chrome-error://')) {
      managed.lastRequestedUrl = url
    }
    emitState(managed)
  })
  wc.on('page-title-updated', () => {
    emitState(managed)
  })
  wc.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
    if (!isMainFrame || shouldIgnoreLoadFailure(errorCode)) return
    managed.loadError = errorDescription ? `页面加载失败（${errorDescription}）` : `页面加载失败（错误码 ${errorCode}）`
    applyBounds(managed)
    emitState(managed)
  })
}

function ensureManagedBrowser(ownerWindow: BrowserWindow, initialUrl: string, bounds: WebDocBrowserBounds, visible: boolean): ManagedWebDocBrowser {
  const existing = activeBrowsers.get(ownerWindow.id)
  if (existing && !existing.webView.webContents.isDestroyed()) {
    existing.bounds = bounds
    existing.visible = visible
    return existing
  }
  if (existing) {
    disposeManagedBrowser(ownerWindow.id)
  }

  const webView = new WebContentsView({
    webPreferences: {
      partition: WEB_DOC_BROWSER_PARTITION,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
    },
  })
  ownerWindow.contentView.addChildView(webView)

  const managed: ManagedWebDocBrowser = {
    ownerWindow,
    ownerWcId: ownerWindow.webContents.id,
    webView,
    bounds,
    visible,
    loadError: null,
    lastRequestedUrl: initialUrl,
  }
  activeBrowsers.set(ownerWindow.id, managed)
  ownerWcToWindowId.set(ownerWindow.webContents.id, ownerWindow.id)
  attachBrowserListeners(managed)

  ownerWindow.once('closed', () => {
    disposeManagedBrowser(ownerWindow.id)
  })
  return managed
}

export async function openWebDocBrowser(
  ownerWindow: BrowserWindow,
  payload: WebDocBrowserOpenPayload,
): Promise<Result<WebDocBrowserState, AppError>> {
  try {
    const rawUrl = typeof payload?.url === 'string' ? payload.url.trim() : ''
    if (!rawUrl) {
      return err({ code: 'INVALID_ARGUMENT', message: '原网页 URL 不能为空' })
    }
    const localOrigin = getWebDocLoopbackOrigin(rawUrl)
    const normalizedUrl = normalizeWebDocUrl(rawUrl, localOrigin)
    const bounds = normalizeBrowserBounds(payload.bounds)
    const visible = payload.visible !== false

    const managed = ensureManagedBrowser(ownerWindow, normalizedUrl, bounds, visible)
    managed.bounds = bounds
    managed.visible = visible
    applyBounds(managed)

    const currentUrl = managed.webView.webContents.getURL()
    if (currentUrl !== normalizedUrl || managed.loadError) {
      managed.loadError = null
      managed.lastRequestedUrl = normalizedUrl
      applyBounds(managed)
      void managed.webView.webContents.loadURL(normalizedUrl).catch(() => undefined)
    }

    const state = buildState(managed)
    emitState(managed)
    return ok(state)
  } catch (cause) {
    return err(toAppError(cause, '打开原网页视图失败'))
  }
}

export function setWebDocBrowserBounds(
  ownerWindow: BrowserWindow,
  payload: WebDocBrowserBoundsPayload,
): Result<void, AppError> {
  const managed = activeBrowsers.get(ownerWindow.id)
  if (!managed || managed.webView.webContents.isDestroyed()) {
    return ok(undefined)
  }
  managed.bounds = normalizeBrowserBounds(payload?.bounds)
  managed.visible = Boolean(payload?.visible)
  applyBounds(managed)
  return ok(undefined)
}

export function runWebDocBrowserCommand(
  ownerWindow: BrowserWindow,
  action: WebDocBrowserCommand,
): Result<WebDocBrowserState, AppError> {
  const managed = activeBrowsers.get(ownerWindow.id)
  if (!managed || managed.webView.webContents.isDestroyed()) {
    return err({ code: 'FILE_NOT_FOUND', message: '原网页视图尚未打开' })
  }
  const wc = managed.webView.webContents
  if (action === 'back') {
    if (wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack()) {
      wc.navigationHistory?.goBack?.() ?? wc.goBack()
    }
  } else if (action === 'forward') {
    if (wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward()) {
      wc.navigationHistory?.goForward?.() ?? wc.goForward()
    }
  } else if (action === 'reload') {
    managed.loadError = null
    applyBounds(managed)
    if (wc.getURL() && !wc.getURL().startsWith('chrome-error://')) {
      wc.reload()
    } else if (managed.lastRequestedUrl) {
      void wc.loadURL(managed.lastRequestedUrl).catch(() => undefined)
    }
  } else if (action === 'stop') {
    wc.stop()
  }
  const state = buildState(managed)
  emitState(managed)
  return ok(state)
}

export async function extractWebDocBrowserPage(
  ownerWindow: BrowserWindow,
): Promise<Result<WebDocBrowserExtractedPage, AppError>> {
  const managed = activeBrowsers.get(ownerWindow.id)
  if (!managed || managed.webView.webContents.isDestroyed()) {
    return err({ code: 'FILE_NOT_FOUND', message: '原网页视图尚未打开' })
  }
  try {
    const raw = (await managed.webView.webContents.executeJavaScript(
      WEB_DOC_BROWSER_EXTRACT_SCRIPT,
      false,
    )) as { url?: unknown; title?: unknown; html?: unknown } | null
    const html = typeof raw?.html === 'string' ? raw.html : ''
    if (!html.trim()) {
      return err({ code: 'FILE_READ_ERROR', message: '当前原网页内容为空，请等待页面加载完成后再提取' })
    }
    if (Buffer.byteLength(html, 'utf8') > MAX_EXTRACTED_HTML_BYTES) {
      return err({ code: 'FILE_READ_ERROR', message: '当前网页体积超过 5MB 限制，无法提取到阅读器' })
    }
    const pageUrl =
      typeof raw?.url === 'string' && /^https?:\/\//i.test(raw.url)
        ? raw.url
        : managed.lastRequestedUrl
    const title = typeof raw?.title === 'string' ? raw.title.trim() : ''
    return ok({ url: pageUrl, title, html })
  } catch (cause) {
    return err(toAppError(cause, '提取原网页内容失败'))
  }
}

export async function readWebDocBrowserSnapshot(
  ownerWindow: BrowserWindow,
): Promise<Result<WebDocBrowserSnapshot, AppError>> {
  const managed = activeBrowsers.get(ownerWindow.id)
  if (!managed || managed.webView.webContents.isDestroyed()) {
    return err({ code: 'FILE_NOT_FOUND', message: '原网页视图尚未打开' })
  }
  try {
    const raw = (await managed.webView.webContents.executeJavaScript(
      WEB_DOC_BROWSER_SNAPSHOT_SCRIPT,
      false,
    )) as Partial<WebDocBrowserSnapshot> | null
    const url =
      typeof raw?.url === 'string' && /^https?:\/\//i.test(raw.url)
        ? raw.url
        : managed.lastRequestedUrl
    return ok({
      url,
      title: typeof raw?.title === 'string' ? raw.title : '',
      text: typeof raw?.text === 'string' ? raw.text : '',
      viewportText: typeof raw?.viewportText === 'string' ? raw.viewportText : '',
      selectionText: typeof raw?.selectionText === 'string' ? raw.selectionText : '',
      headings: Array.isArray(raw?.headings) ? raw.headings : [],
      images: Array.isArray(raw?.images) ? raw.images : [],
    })
  } catch (cause) {
    return err(toAppError(cause, '读取原网页快照失败'))
  }
}

export function closeWebDocBrowser(ownerWindow: BrowserWindow): Result<void, AppError> {
  disposeManagedBrowser(ownerWindow.id)
  return ok(undefined)
}

export async function clearWebDocBrowserSession(): Promise<Result<void, AppError>> {
  try {
    const ses = session.fromPartition(WEB_DOC_BROWSER_PARTITION)
    await ses.clearStorageData()
    await ses.clearCache()
    return ok(undefined)
  } catch (cause) {
    return err(toAppError(cause, '清除网页登录会话失败'))
  }
}

/** 供 MCP 视口截图复用：当主窗口当前正展示原网页 WebContentsView 时直接截该视图 */
export function getActiveWebDocBrowserWebContents(ownerWebContentsId: number): WebContents | null {
  const windowId = ownerWcToWindowId.get(ownerWebContentsId)
  if (windowId === undefined) return null
  const managed = activeBrowsers.get(windowId)
  if (!managed || !managed.visible || managed.loadError) return null
  if (managed.bounds.width <= 0 || managed.bounds.height <= 0) return null
  if (managed.webView.webContents.isDestroyed()) return null
  return managed.webView.webContents
}

export function disposeAllWebDocBrowsers(): void {
  for (const windowId of [...activeBrowsers.keys()]) {
    disposeManagedBrowser(windowId)
  }
}
