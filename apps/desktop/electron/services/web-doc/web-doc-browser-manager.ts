import { join } from 'node:path'
import { BrowserWindow, WebContentsView, app, session, shell, type WebContents } from 'electron'
import { err, ok, toAppError, type AppError, type Result } from '@montree/contracts'
import {
  WEB_DOC_BROWSER_IPC,
  WEB_DOC_BROWSER_PARTITION,
  type WebDocBrowserBounds,
  type WebDocBrowserBoundsPayload,
  type WebDocBrowserCommand,
  type WebDocBrowserConsoleEntry,
  type WebDocBrowserConsoleLevel,
  type WebDocBrowserDiagnostics,
  type WebDocBrowserDiagnosticsOptions,
  type WebDocBrowserExtractedPage,
  type WebDocBrowserNetworkErrorEntry,
  type WebDocBrowserOpenPayload,
  type WebDocBrowserSnapshot,
  type WebDocBrowserState,
} from '../../../contracts/web-doc'
import {
  attachExternalPopupGuards,
  hardenExternalWebSession,
  redactDiagnosticsUrl,
  sanitizeExternalBrowserUserAgent,
  sanitizeWebDocDownloadFilename,
} from './browser-session-security'
import { assertWebDocUrlAllowed, getWebDocLoopbackOrigin } from './url-policy'

function normalizeWebDocBrowserUrl(raw: string, localOrigin?: string): string {
  return assertWebDocUrlAllowed(raw, localOrigin).toString()
}

const MIN_ZOOM_FACTOR = 0.5
const MAX_ZOOM_FACTOR = 2.0
const ZOOM_STEP = 0.1
const MAX_EXTRACTED_HTML_BYTES = 5 * 1024 * 1024
const MAX_CONSOLE_ENTRIES = 80
const MAX_NETWORK_ERRORS = 60
const MAX_CONSOLE_MESSAGE_CHARS = 2_000
const MAX_DEBUG_HOOK_CHARS = 64 * 1024

interface ManagedWebDocBrowser {
  ownerWindow: BrowserWindow
  ownerWcId: number
  webView: WebContentsView
  bounds: WebDocBrowserBounds
  visible: boolean
  loadError: string | null
  lastRequestedUrl: string
  allowedLocalOrigin: string | undefined
  onOwnerClosed: () => void
  consoleEntries: WebDocBrowserConsoleEntry[]
  networkErrors: WebDocBrowserNetworkErrorEntry[]
}

const activeBrowsers = new Map<number, ManagedWebDocBrowser>()
const ownerWcToWindowId = new Map<number, number>()
const managedPopupWcIds = new Set<number>()
const downloadListenerSessions = new WeakSet<object>()

export function clampWebDocBrowserZoom(factor: number): number {
  return Math.min(MAX_ZOOM_FACTOR, Math.max(MIN_ZOOM_FACTOR, Number(factor.toFixed(2))))
}

/**
 * 将渲染进程 getBoundingClientRect() 上报的 CSS 像素坐标换算为 WebContentsView 所需的窗口 DIP 坐标，
 * 并夹紧到所属窗口内容区内，避免主窗口缩放（如 90% / 125%）时视图漂移压住侧栏或 AI 面板。
 */
export function scaleBoundsForZoom(
  bounds: WebDocBrowserBounds,
  zoomFactor: number,
  contentSize?: readonly number[] | null,
): WebDocBrowserBounds {
  const safeZoom = typeof zoomFactor === 'number' && Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1
  let x = Math.max(0, Math.round(bounds.x * safeZoom))
  let y = Math.max(0, Math.round(bounds.y * safeZoom))
  let width = Math.max(0, Math.round(bounds.width * safeZoom))
  let height = Math.max(0, Math.round(bounds.height * safeZoom))

  if (
    contentSize &&
    contentSize.length >= 2 &&
    Number.isFinite(contentSize[0]) &&
    Number.isFinite(contentSize[1]) &&
    contentSize[0]! >= 0 &&
    contentSize[1]! >= 0
  ) {
    const maxW = Math.round(contentSize[0]!)
    const maxH = Math.round(contentSize[1]!)
    x = Math.min(x, maxW)
    y = Math.min(y, maxH)
    width = Math.min(width, Math.max(0, maxW - x))
    height = Math.min(height, Math.max(0, maxH - y))
  }

  return { x, y, width, height }
}

/**
 * 校验原网页视图导航/重定向目标是否符合 SSRF 策略：
 * 仅允许公网 http(s) 与用户显式打开的本机回环 origin，阻止私网/元数据/跨端口内网探测。
 */
export function isAllowedWebDocBrowserNavigation(url: string, allowedLocalOrigin?: string): boolean {
  try {
    assertWebDocUrlAllowed(url, allowedLocalOrigin)
    return true
  } catch {
    return false
  }
}

export type WebDocBrowserWindowOpenDecision = 'in-view' | 'external' | 'popup' | 'deny'

/**
 * 原网页视图内打开链接/新窗的统一路由策略：
 * - 非法/私网/跨端口目标：一律 `deny`；
 * - Ctrl/Cmd+点击或中键（`background-tab`）：交系统外部浏览器（`external`）；
 * - 带窗口尺寸特征的公网 HTTPS 登录/OAuth 弹窗（`new-window` + features）：放行沙盒隔离弹窗（`popup`）；
 * - 其余普通 `target="_blank"` 与本地回环站点跳转：原地加载在当前原网页视图内（`in-view`），不跳出外部浏览器。
 */
export function decideWebDocBrowserWindowOpen(params: {
  url: string
  disposition?: string
  features?: string
  allowedLocalOrigin?: string
}): WebDocBrowserWindowOpenDecision {
  const { url, disposition, features, allowedLocalOrigin } = params
  if (!isAllowedWebDocBrowserNavigation(url, allowedLocalOrigin)) {
    return 'deny'
  }
  if (disposition === 'background-tab') {
    return 'external'
  }
  const hasPopupFeatures = typeof features === 'string' && features.trim().length > 0
  if (
    disposition === 'new-window' &&
    hasPopupFeatures &&
    /^https:\/\//i.test(url) &&
    isAllowedWebDocBrowserNavigation(url, undefined)
  ) {
    return 'popup'
  }
  return 'in-view'
}

function shrinkLocalOriginIfNeeded(
  currentLocalOrigin: string | undefined,
  targetUrl: string,
): string | undefined {
  if (!currentLocalOrigin) return undefined
  try {
    return new URL(targetUrl).origin === currentLocalOrigin ? currentLocalOrigin : undefined
  } catch {
    return undefined
  }
}

function isOwnedBrowserWebContents(wcId: number): boolean {
  if (managedPopupWcIds.has(wcId)) return true
  for (const managed of activeBrowsers.values()) {
    if (!managed.webView.webContents.isDestroyed() && managed.webView.webContents.id === wcId) {
      return true
    }
  }
  return false
}

function findManagedBrowserByViewWcId(wcId: number): ManagedWebDocBrowser | null {
  for (const managed of activeBrowsers.values()) {
    if (!managed.webView.webContents.isDestroyed() && managed.webView.webContents.id === wcId) {
      return managed
    }
  }
  return null
}

function resolveVerifiedLoopbackOrigin(managed: ManagedWebDocBrowser): string | null {
  if (!managed.allowedLocalOrigin) return null
  const wc = managed.webView.webContents
  const rawUrl = !wc.isDestroyed() ? wc.getURL() : ''
  const url = !rawUrl || rawUrl.startsWith('chrome-error://') ? managed.lastRequestedUrl : rawUrl
  const currentLoopback = getWebDocLoopbackOrigin(url)
  if (!currentLoopback || currentLoopback !== managed.allowedLocalOrigin) return null
  return currentLoopback
}

export function mapConsoleLevel(raw: unknown): WebDocBrowserConsoleLevel {
  if (typeof raw === 'string') {
    const lower = raw.toLowerCase()
    if (lower === 'error') return 'error'
    if (lower === 'warning' || lower === 'warn') return 'warning'
    if (lower === 'info' || lower === 'log') return 'info'
    return 'verbose'
  }
  if (raw === 3) return 'error'
  if (raw === 2) return 'warning'
  if (raw === 1) return 'info'
  return 'verbose'
}

export function pushBoundedEntry<T>(buffer: T[], entry: T, maxItems: number): void {
  buffer.push(entry)
  if (buffer.length > maxItems) {
    buffer.splice(0, buffer.length - maxItems)
  }
}

function resetDiagnosticsIfOriginChanged(managed: ManagedWebDocBrowser, nextLocalOrigin: string | undefined): void {
  if (managed.allowedLocalOrigin !== nextLocalOrigin) {
    managed.consoleEntries.length = 0
    managed.networkErrors.length = 0
    if (!nextLocalOrigin && !managed.webView.webContents.isDestroyed() && managed.webView.webContents.isDevToolsOpened?.()) {
      managed.webView.webContents.closeDevTools()
    }
  }
}

function ensureWebDocBrowserSessionHardened(): void {
  const ses = session.fromPartition(WEB_DOC_BROWSER_PARTITION)
  hardenExternalWebSession(ses)
  if (!ses || typeof ses !== 'object') return
  if (typeof ses.getUserAgent === 'function' && typeof ses.setUserAgent === 'function') {
    const cleanedUa = sanitizeExternalBrowserUserAgent(ses.getUserAgent())
    if (cleanedUa && cleanedUa !== ses.getUserAgent()) {
      ses.setUserAgent(cleanedUa)
    }
  }
  if (downloadListenerSessions.has(ses)) return
  downloadListenerSessions.add(ses)

  if (ses.webRequest && typeof ses.webRequest.onCompleted === 'function') {
    ses.webRequest.onCompleted((details) => {
      if (typeof details.webContentsId !== 'number' || details.statusCode < 400) return
      const managed = findManagedBrowserByViewWcId(details.webContentsId)
      if (!managed || !resolveVerifiedLoopbackOrigin(managed)) return
      pushBoundedEntry(
        managed.networkErrors,
        {
          method: details.method || 'GET',
          url: redactDiagnosticsUrl(details.url),
          statusCode: details.statusCode,
          resourceType: details.resourceType,
          timestamp: Date.now(),
        },
        MAX_NETWORK_ERRORS,
      )
    })
  }

  if (ses.webRequest && typeof ses.webRequest.onErrorOccurred === 'function') {
    ses.webRequest.onErrorOccurred((details) => {
      if (typeof details.webContentsId !== 'number') return
      if (details.error === 'net::ERR_ABORTED') return
      const managed = findManagedBrowserByViewWcId(details.webContentsId)
      if (!managed || !resolveVerifiedLoopbackOrigin(managed)) return
      pushBoundedEntry(
        managed.networkErrors,
        {
          method: details.method || 'GET',
          url: redactDiagnosticsUrl(details.url),
          error: details.error || 'network_error',
          resourceType: details.resourceType,
          timestamp: Date.now(),
        },
        MAX_NETWORK_ERRORS,
      )
    })
  }

  if (typeof ses.on === 'function') {
    ses.on('will-download', (_event, item, webContents) => {
      const downloadUrl = typeof item.getURL === 'function' ? item.getURL() : ''
      if (!webContents || !isOwnedBrowserWebContents(webContents.id) || !/^(?:https?|blob|data):/i.test(downloadUrl)) {
        item.cancel()
        return
      }
      const rawName = typeof item.getFilename === 'function' ? item.getFilename() : ''
      const safeName = sanitizeWebDocDownloadFilename(rawName || 'download.bin')
      let downloadsDir = ''
      try {
        downloadsDir = typeof app?.getPath === 'function' ? app.getPath('downloads') : ''
      } catch {
        downloadsDir = ''
      }
      if (typeof item.setSaveDialogOptions === 'function') {
        item.setSaveDialogOptions({
          title: '保存网页文件',
          defaultPath: downloadsDir ? join(downloadsDir, safeName) : safeName,
        })
      }
    })
  }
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
  const SHELL_SELECTOR = 'nav,header,footer,aside,[role="navigation"],[role="banner"],[role="contentinfo"],[role="complementary"],[role="dialog"],[aria-modal="true"]';
  const BLOCK_SELECTOR = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,td,th,figcaption';
  const clean = (raw) => String(raw || '').replace(/\\r\\n/g, '\\n').replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
  const hasDirectText = (el) => Array.from(el.childNodes || []).some((node) => node.nodeType === 3 && clean(node.textContent));
  const hasAcceptedAncestor = (el, accepted) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (accepted.has(p)) return true;
    }
    return false;
  };
  const collectBlocks = (container, viewportOnly, maxChars) => {
    if (!container) return '';
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1200;
    const accepted = new Set();
    const parts = [];
    let total = 0;
    for (const el of container.querySelectorAll(BLOCK_SELECTOR)) {
      if (total >= maxChars) break;
      if (el.closest && el.closest(SHELL_SELECTOR)) continue;
      if (hasAcceptedAncestor(el, accepted)) continue;
      if (el.querySelector && el.querySelector(BLOCK_SELECTOR) && !hasDirectText(el)) continue;
      if (viewportOnly) {
        const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (!rect || rect.width <= 0 || rect.height <= 0) continue;
        if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) continue;
      }
      const blockText = clean(el.innerText || el.textContent);
      if (!blockText) continue;
      accepted.add(el);
      parts.push(blockText);
      total += blockText.length + 2;
    }
    return parts.join('\\n\\n').slice(0, maxChars);
  };

  const bodyText = clean(document.body ? (document.body.innerText || document.body.textContent) : '');
  const mainEl = document.querySelector('article, main, [role="main"]');
  const mainText = mainEl ? clean(mainEl.innerText || mainEl.textContent) : '';
  const hasMain = mainText.length >= 200 && mainText.length >= bodyText.length * 0.25;
  const fallbackClean = !hasMain ? collectBlocks(document.body, false, MAX_TEXT) : '';
  const text = (hasMain ? mainText : (fallbackClean.length >= Math.min(80, Math.max(20, Math.floor(bodyText.length * 0.2))) ? fallbackClean : bodyText)).slice(0, MAX_TEXT);

  const root = hasMain ? mainEl : document.body;
  const viewportCollected = collectBlocks(root, true, MAX_VIEWPORT);
  const viewportText = (viewportCollected || text.slice(0, 20000)).slice(0, MAX_VIEWPORT);

  const selectionText = clean(window.getSelection ? window.getSelection().toString() : '');

  const headings = [];
  if (root) {
    for (const el of root.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      if (headings.length >= MAX_HEADINGS) break;
      if (!hasMain && el.closest && el.closest(SHELL_SELECTOR)) continue;
      const label = clean(el.textContent);
      if (!label) continue;
      const level = Number(el.tagName.slice(1)) || 1;
      const id = el.id ? '#' + encodeURIComponent(el.id) : undefined;
      headings.push({ label: label.slice(0, 200), level, ...(id ? { href: id } : {}) });
    }
  }

  const vh = window.innerHeight || 800;
  const vw = window.innerWidth || 1200;
  const images = [];
  const seen = new Set();
  for (const img of Array.from((document.images && document.images.length ? document.images : document.querySelectorAll('img')) || [])) {
    if (images.length >= MAX_IMAGES) break;
    const src = img.currentSrc || img.src || '';
    if (!src || !/^https?:/i.test(src) || src.length > 2000 || seen.has(src)) continue;
    const rect = img.getBoundingClientRect ? img.getBoundingClientRect() : { width: 0, height: 0, bottom: 0, top: 0, right: 0, left: 0 };
    if ((rect.width > 0 && rect.height > 0 && rect.width < 24 && rect.height < 24) ||
        (img.naturalWidth > 0 && img.naturalHeight > 0 && img.naturalWidth < 24 && img.naturalHeight < 24)) continue;
    seen.add(src);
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

/**
 * 仅在已验证的本机回环开发站点上执行只读调试钩子读取：
 * 约定前端可在 dev 模式下挂 `window.__MONTREE_DEBUG__`（纯对象或零参读取函数，
 * 如 TanStack Query 缓存摘要、Zustand 状态等），安全序列化并限制体积在 64KB 内。
 */
export const WEB_DOC_BROWSER_DEBUG_HOOK_SCRIPT = `(() => {
  const MAX_CHARS = ${MAX_DEBUG_HOOK_CHARS};
  const hook = window.__MONTREE_DEBUG__;
  if (hook === undefined || hook === null) {
    return { present: false };
  }
  const safeSerialize = (value) => {
    const seen = new WeakSet();
    return JSON.stringify(value, (_key, val) => {
      if (typeof val === 'bigint') return val.toString();
      if (typeof val === 'function') return '[Function]';
      if (val instanceof Error) return { name: val.name, message: val.message };
      if (val && typeof val === 'object') {
        if (seen.has(val)) return '[Circular]';
        seen.add(val);
      }
      return val;
    });
  };
  try {
    let resolved;
    if (typeof hook === 'function') {
      resolved = hook();
    } else if (typeof hook === 'object') {
      resolved = {};
      for (const key of Object.keys(hook).slice(0, 30)) {
        const entry = hook[key];
        if (typeof entry === 'function') {
          try {
            resolved[key] = entry();
          } catch (err) {
            resolved[key] = { __error: err instanceof Error ? err.message : String(err) };
          }
        } else {
          resolved[key] = entry;
        }
      }
    } else {
      resolved = hook;
    }
    const serialized = safeSerialize(resolved) ?? 'null';
    if (serialized.length > MAX_CHARS) {
      return {
        present: true,
        truncated: true,
        rawText: serialized.slice(0, MAX_CHARS),
      };
    }
    return {
      present: true,
      truncated: false,
      data: JSON.parse(serialized),
    };
  } catch (err) {
    return {
      present: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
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
    devToolsOpen: alive && Boolean(wc.isDevToolsOpened?.()),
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
  const zoomFactor =
    typeof managed.ownerWindow.webContents?.getZoomFactor === 'function'
      ? managed.ownerWindow.webContents.getZoomFactor()
      : 1
  const contentSize =
    typeof managed.ownerWindow.getContentSize === 'function'
      ? managed.ownerWindow.getContentSize()
      : null
  const scaled = scaleBoundsForZoom(managed.bounds, zoomFactor, contentSize)
  const shouldShow =
    managed.visible &&
    !managed.loadError &&
    scaled.width > 0 &&
    scaled.height > 0
  managed.webView.setVisible(shouldShow)
  if (!shouldShow) {
    managed.webView.setBounds({ x: 0, y: 0, width: 0, height: 0 })
    return
  }
  managed.webView.setBounds(scaled)
}

function disposeManagedBrowser(windowId: number): void {
  const managed = activeBrowsers.get(windowId)
  if (!managed) return
  activeBrowsers.delete(windowId)
  ownerWcToWindowId.delete(managed.ownerWcId)
  try {
    if (!managed.ownerWindow.isDestroyed() && typeof managed.ownerWindow.removeListener === 'function') {
      managed.ownerWindow.removeListener('closed', managed.onOwnerClosed)
    }
  } catch {
    // 忽略移除监听器异常
  }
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
    if (!isAllowedWebDocBrowserNavigation(url, managed.allowedLocalOrigin)) {
      event.preventDefault()
      return
    }
    const nextLocal = shrinkLocalOriginIfNeeded(managed.allowedLocalOrigin, url)
    resetDiagnosticsIfOriginChanged(managed, nextLocal)
    managed.allowedLocalOrigin = nextLocal
    managed.lastRequestedUrl = url
  })

  wc.on('will-redirect', (details) => {
    if (!details.isMainFrame) return
    if (!isAllowedWebDocBrowserNavigation(details.url, managed.allowedLocalOrigin)) {
      details.preventDefault()
      return
    }
    const nextLocal = shrinkLocalOriginIfNeeded(managed.allowedLocalOrigin, details.url)
    resetDiagnosticsIfOriginChanged(managed, nextLocal)
    managed.allowedLocalOrigin = nextLocal
    managed.lastRequestedUrl = details.url
  })

  wc.setWindowOpenHandler(({ url, disposition, features }) => {
    const decision = decideWebDocBrowserWindowOpen({
      url,
      disposition,
      features,
      allowedLocalOrigin: managed.allowedLocalOrigin,
    })
    if (decision === 'external') {
      void shell.openExternal(url).catch(() => undefined)
      return { action: 'deny' }
    }
    if (decision === 'in-view') {
      const nextLocal = shrinkLocalOriginIfNeeded(managed.allowedLocalOrigin, url)
      resetDiagnosticsIfOriginChanged(managed, nextLocal)
      managed.allowedLocalOrigin = nextLocal
      managed.lastRequestedUrl = url
      void wc.loadURL(url).catch(() => undefined)
      return { action: 'deny' }
    }
    if (decision === 'popup') {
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

  wc.on('did-create-window', (childWindow) => {
    const childWcId = childWindow?.webContents?.id
    if (typeof childWcId === 'number') {
      managedPopupWcIds.add(childWcId)
      childWindow.once('closed', () => {
        managedPopupWcIds.delete(childWcId)
      })
    }
    attachExternalPopupGuards(childWindow, {
      partition: WEB_DOC_BROWSER_PARTITION,
      isAllowedNavigation: (u) => isAllowedWebDocBrowserNavigation(u, undefined),
      isAllowedPopup: (u) => /^https:\/\//i.test(u) && isAllowedWebDocBrowserNavigation(u, undefined),
    })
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
  wc.on('devtools-opened', () => {
    emitState(managed)
  })
  wc.on('devtools-closed', () => {
    emitState(managed)
  })
  ;(wc as unknown as { on: (event: string, listener: (...args: unknown[]) => void) => void }).on(
    'console-message',
    (eventOrFirst: unknown, legacyLevel?: unknown, legacyMessage?: unknown, legacyLine?: unknown, legacySourceId?: unknown) => {
      if (!resolveVerifiedLoopbackOrigin(managed)) return
      const evt = eventOrFirst && typeof eventOrFirst === 'object'
        ? (eventOrFirst as { level?: unknown; message?: unknown; lineNumber?: unknown; sourceId?: unknown })
        : null
      const rawLevel = evt && evt.level !== undefined ? evt.level : legacyLevel
      const rawMessage = evt && typeof evt.message === 'string'
        ? evt.message
        : typeof legacyMessage === 'string'
          ? legacyMessage
          : ''
      if (!rawMessage.trim()) return
      const rawLine = evt && typeof evt.lineNumber === 'number'
        ? evt.lineNumber
        : typeof legacyLine === 'number'
          ? legacyLine
          : undefined
      const rawSource = evt && typeof evt.sourceId === 'string'
        ? evt.sourceId
        : typeof legacySourceId === 'string'
          ? legacySourceId
          : undefined
      pushBoundedEntry(
        managed.consoleEntries,
        {
          level: mapConsoleLevel(rawLevel),
          message: rawMessage.slice(0, MAX_CONSOLE_MESSAGE_CHARS),
          ...(rawSource ? { source: redactDiagnosticsUrl(rawSource) } : {}),
          ...(rawLine !== undefined && rawLine > 0 ? { line: rawLine } : {}),
          timestamp: Date.now(),
        },
        MAX_CONSOLE_ENTRIES,
      )
    },
  )
  wc.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
    if (!isMainFrame || shouldIgnoreLoadFailure(errorCode)) return
    managed.loadError = errorDescription ? `页面加载失败（${errorDescription}）` : `页面加载失败（错误码 ${errorCode}）`
    applyBounds(managed)
    emitState(managed)
  })
}

function ensureManagedBrowser(
  ownerWindow: BrowserWindow,
  initialUrl: string,
  bounds: WebDocBrowserBounds,
  visible: boolean,
  allowedLocalOrigin: string | undefined,
): ManagedWebDocBrowser {
  const existing = activeBrowsers.get(ownerWindow.id)
  if (existing && !existing.webView.webContents.isDestroyed()) {
    resetDiagnosticsIfOriginChanged(existing, allowedLocalOrigin)
    existing.bounds = bounds
    existing.visible = visible
    existing.allowedLocalOrigin = allowedLocalOrigin
    return existing
  }
  if (existing) {
    disposeManagedBrowser(ownerWindow.id)
  }

  ensureWebDocBrowserSessionHardened()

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

  const onOwnerClosed = () => {
    disposeManagedBrowser(ownerWindow.id)
  }
  const managed: ManagedWebDocBrowser = {
    ownerWindow,
    ownerWcId: ownerWindow.webContents.id,
    webView,
    bounds,
    visible,
    loadError: null,
    lastRequestedUrl: initialUrl,
    allowedLocalOrigin,
    onOwnerClosed,
    consoleEntries: [],
    networkErrors: [],
  }
  activeBrowsers.set(ownerWindow.id, managed)
  ownerWcToWindowId.set(ownerWindow.webContents.id, ownerWindow.id)
  attachBrowserListeners(managed)

  ownerWindow.once('closed', onOwnerClosed)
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
    const normalizedUrl = normalizeWebDocBrowserUrl(rawUrl, localOrigin)
    const bounds = normalizeBrowserBounds(payload.bounds)
    const visible = payload.visible !== false

    const managed = ensureManagedBrowser(ownerWindow, normalizedUrl, bounds, visible, localOrigin)
    managed.bounds = bounds
    managed.visible = visible
    managed.allowedLocalOrigin = localOrigin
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

/**
 * 截取当前原网页视口的静态画面（JPEG Data URL），供上层 DOM 浮层展开时作为底图暂代，避免直接隐去视图造成闪烁。
 */
export async function captureWebDocBrowserBackdrop(
  ownerWindow: BrowserWindow,
): Promise<Result<string | null, AppError>> {
  const managed = activeBrowsers.get(ownerWindow.id)
  if (
    !managed
    || !managed.visible
    || managed.loadError
    || managed.bounds.width <= 0
    || managed.bounds.height <= 0
    || managed.webView.webContents.isDestroyed()
  ) {
    return ok(null)
  }
  try {
    const image = await managed.webView.webContents.capturePage()
    if (image.isEmpty()) {
      return ok(null)
    }
    const jpeg = image.toJPEG(82)
    if (jpeg.length > 0) {
      return ok(`data:image/jpeg;base64,${jpeg.toString('base64')}`)
    }
    return ok(image.toDataURL())
  } catch {
    return ok(null)
  }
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
  } else if (action === 'toggle-devtools') {
    if (!resolveVerifiedLoopbackOrigin(managed)) {
      return err({
        code: 'INVALID_ARGUMENT',
        message: '开发者工具仅支持在本地开发站点（localhost / 127.0.0.1）的原网页模式下打开',
      })
    }
    if (wc.isDevToolsOpened?.()) {
      wc.closeDevTools()
    } else {
      wc.openDevTools({ mode: 'detach' })
    }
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

/**
 * 供只读 MCP 调试工具使用：采集当前窗口原网页（仅限已验证的 localhost/127.0.0.1 本地开发站点）的
 * 控制台日志、失败网络请求（4xx/5xx/断网）与可选的 `window.__MONTREE_DEBUG__` 状态快照。
 */
export async function readWebDocBrowserDiagnosticsByOwnerWcId(
  ownerWebContentsId: number,
  options?: WebDocBrowserDiagnosticsOptions,
): Promise<Result<WebDocBrowserDiagnostics, AppError>> {
  const windowId = ownerWcToWindowId.get(ownerWebContentsId)
  if (windowId === undefined) {
    return err({
      code: 'FILE_NOT_FOUND',
      message: '当前窗口未打开原网页模式。请先在在线文档地址栏打开本地开发站点（如 http://localhost:5173）并切换到「原网页」模式。',
    })
  }
  const managed = activeBrowsers.get(windowId)
  if (!managed || managed.webView.webContents.isDestroyed()) {
    return err({
      code: 'FILE_NOT_FOUND',
      message: '原网页视图尚未打开或已关闭。',
    })
  }
  const origin = resolveVerifiedLoopbackOrigin(managed)
  if (!origin) {
    return err({
      code: 'INVALID_ARGUMENT',
      message: '出于安全边界，网页只读调试诊断仅对本机回环开发站点（http://localhost:* / http://127.0.0.1:*）开放，不对公网站点启用。',
    })
  }

  const wc = managed.webView.webContents
  const rawUrl = wc.getURL()
  const url = !rawUrl || rawUrl.startsWith('chrome-error://') ? managed.lastRequestedUrl : rawUrl
  const includeConsole = options?.includeConsole !== false
  const includeNetwork = options?.includeNetwork !== false
  const includeDebugHook = options?.includeDebugHook !== false
  const limit =
    typeof options?.limit === 'number' && Number.isFinite(options.limit)
      ? Math.max(1, Math.min(80, Math.floor(options.limit)))
      : 40

  const consoleEntries = includeConsole ? managed.consoleEntries.slice(-limit) : []
  const networkErrors = includeNetwork ? managed.networkErrors.slice(-limit) : []

  let debugState: unknown
  let debugStateTruncated: boolean | undefined
  let debugStateError: string | undefined

  if (includeDebugHook) {
    try {
      const hookResult = (await wc.executeJavaScript(WEB_DOC_BROWSER_DEBUG_HOOK_SCRIPT, false)) as {
        present?: boolean
        truncated?: boolean
        data?: unknown
        rawText?: string
        error?: string
      } | null
      if (hookResult?.present) {
        if (hookResult.error) {
          debugStateError = hookResult.error
        } else if (hookResult.truncated) {
          debugState = hookResult.rawText
          debugStateTruncated = true
        } else {
          debugState = hookResult.data
        }
      }
    } catch (cause) {
      debugStateError = cause instanceof Error ? cause.message : String(cause)
    }
  }

  if (options?.clear) {
    managed.consoleEntries.length = 0
    managed.networkErrors.length = 0
  }

  return ok({
    url: redactDiagnosticsUrl(url),
    origin,
    devToolsOpen: Boolean(wc.isDevToolsOpened?.()),
    consoleEntries,
    networkErrors,
    ...(debugState !== undefined ? { debugState } : {}),
    ...(debugStateTruncated ? { debugStateTruncated: true } : {}),
    ...(debugStateError ? { debugStateError } : {}),
  })
}

export function disposeAllWebDocBrowsers(): void {
  for (const windowId of [...activeBrowsers.keys()]) {
    disposeManagedBrowser(windowId)
  }
}
