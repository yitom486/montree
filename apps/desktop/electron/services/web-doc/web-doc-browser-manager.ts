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

/**
 * 防止外部网页（如 ChatGPT / Notion 等自带 PWA/桌面端样式的站点）的
 * `-webkit-app-region: drag` 规则在 Montree 无边框窗口内劫持顶栏按钮点击事件。
 */
export const WEB_DOC_BROWSER_NO_DRAG_CSS =
  '* { -webkit-app-region: no-drag !important; app-region: no-drag !important; }'

/**
 * 打开原网页主文档时附带标准 HTTP 重校验头（仅作用于顶层 HTML，不影响静态 JS/CSS 子资源缓存）：
 * 避免跨重启或代理节点切换后从磁盘吐出过期 SPA 外壳、导致后端 API 与站点会话/CDN 通行证失步。
 */
export const WEB_DOC_MAIN_FRAME_REVALIDATE_HEADERS = 'Cache-Control: no-cache\nPragma: no-cache\n'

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

/** 只读采集可见正文、视口文本、选区、结构化分节/标题与图片引用，供原网页模式下的只读 MCP 工具使用 */
export const WEB_DOC_BROWSER_SNAPSHOT_SCRIPT = `(() => {
  const MAX_TEXT = 200000;
  const MAX_VIEWPORT = 30000;
  const MAX_HEADINGS = 200;
  const MAX_SECTIONS = 120;
  const MAX_IMAGES = 20;
  const SHELL_SELECTOR = 'nav,aside,[role="navigation"],[role="banner"],[role="contentinfo"],[role="complementary"],[role="dialog"],[aria-modal="true"]';
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'DIALOG']);
  const BLOCK_TAGS = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'UL']);
  const NOISE_ROLES = new Set(['menu', 'menubar', 'toolbar', 'tablist', 'tooltip', 'status', 'alert', 'dialog', 'alertdialog', 'navigation', 'complementary', 'banner', 'contentinfo']);
  const vh = window.innerHeight || 800;
  const vw = window.innerWidth || 1200;

  const clean = (raw) => String(raw || '').replace(/\\r\\n/g, '\\n').replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
  const inlineClean = (raw) => String(raw || '').replace(/\\s+/g, ' ').trim();

  const hasLayoutBoxes = (() => {
    const bodyRect = document.body && document.body.getBoundingClientRect ? document.body.getBoundingClientRect() : null;
    if (bodyRect && (bodyRect.width > 0 || bodyRect.height > 0)) return true;
    const probe = document.body ? document.body.querySelector('main,article,section,div,p,h1,h2') : null;
    const probeRect = probe && probe.getBoundingClientRect ? probe.getBoundingClientRect() : null;
    return Boolean(probeRect && (probeRect.width > 0 || probeRect.height > 0));
  })();

  const visibilityCache = new WeakMap();
  const isElementVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (visibilityCache.has(el)) return visibilityCache.get(el);
    let visible = true;
    if (
      el.hidden === true ||
      (el.hasAttribute && (el.hasAttribute('hidden') || el.hasAttribute('inert'))) ||
      (el.getAttribute && el.getAttribute('aria-hidden') === 'true')
    ) {
      visible = false;
    }
    if (visible && typeof window.getComputedStyle === 'function') {
      try {
        const style = window.getComputedStyle(el);
        if (
          style &&
          (style.display === 'none' ||
            style.visibility === 'hidden' ||
            style.visibility === 'collapse' ||
            style.contentVisibility === 'hidden' ||
            style.opacity === '0')
        ) {
          visible = false;
        }
      } catch {}
    }
    if (visible && el.parentElement && el.parentElement !== document.documentElement) {
      visible = isElementVisible(el.parentElement);
    }
    visibilityCache.set(el, visible);
    return visible;
  };

  const hasRenderedArea = (el) => {
    if (!isElementVisible(el)) return false;
    if (!hasLayoutBoxes || typeof el.getBoundingClientRect !== 'function') return true;
    const rect = el.getBoundingClientRect();
    if (!rect) return false;
    return rect.width > 0 && rect.height > 0;
  };

  const isInViewport = (el) => {
    if (!isElementVisible(el)) return false;
    if (!hasLayoutBoxes || typeof el.getBoundingClientRect !== 'function') return true;
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    return rect.bottom >= 0 && rect.top <= vh && rect.right >= 0 && rect.left <= vw;
  };

  const viewportOverlapArea = (el) => {
    if (!hasRenderedArea(el)) return 0;
    if (!hasLayoutBoxes || typeof el.getBoundingClientRect !== 'function') return 1;
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return 0;
    const ox = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
    const oy = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
    return ox * oy;
  };

  const isShellOrNoise = (el, rootEl) => {
    if (!el || el.nodeType !== 1 || el === rootEl) return false;
    const tag = el.tagName;
    if (SKIP_TAGS.has(tag)) return true;
    if (tag === 'NAV' || tag === 'ASIDE' || tag === 'FORM' || tag === 'FOOTER') return true;
    if (el.getAttribute && el.getAttribute('contenteditable') === 'true') return true;
    const role = el.getAttribute ? (el.getAttribute('role') || '').toLowerCase() : '';
    if (role && NOISE_ROLES.has(role)) return true;
    if (role === 'button' && (!el.querySelector || !el.querySelector('p,li,h1,h2,h3,h4,h5,h6,pre,table,blockquote'))) {
      return true;
    }
    if (tag === 'HEADER') {
      if (el.querySelector && el.querySelector('nav,[role="navigation"]')) return true;
      if (!el.closest || !el.closest('article')) return true;
    }
    return false;
  };

  const readInlineText = (node, rootEl) => {
    if (!node) return '';
    if (node.nodeType === 3) return node.textContent || '';
    if (node.nodeType !== 1) return '';
    if (!isElementVisible(node) || isShellOrNoise(node, rootEl)) return '';
    if (node.tagName === 'BR') return '\\n';
    let out = '';
    for (const child of node.childNodes || []) {
      out += readInlineText(child, rootEl);
    }
    return out;
  };

  const serializeTable = (tableEl, viewportOnly, rootEl) => {
    if (!isElementVisible(tableEl)) return '';
    if (viewportOnly && !isInViewport(tableEl)) return '';
    const allRows = Array.from(tableEl.querySelectorAll('tr')).filter((tr) => {
      if (!isElementVisible(tr)) return false;
      const closestTable = tr.closest ? tr.closest('table') : null;
      return !closestTable || closestTable === tableEl;
    });
    if (allRows.length === 0) return '';

    const toCells = (tr) =>
      Array.from(tr.children || [])
        .filter((cell) => (cell.tagName === 'TH' || cell.tagName === 'TD') && isElementVisible(cell))
        .map((cell) => inlineClean(readInlineText(cell, rootEl)).replace(/\\|/g, '\\\\|'));

    const headerRows = [];
    const bodyRows = [];
    allRows.forEach((tr, idx) => {
      const inThead = Boolean(tr.closest && tr.closest('thead'));
      const isFirstHeaderRow = idx === 0 && Boolean(tr.querySelector && tr.querySelector('th'));
      if (inThead || isFirstHeaderRow) headerRows.push(tr);
      else bodyRows.push(tr);
    });

    const selectedBody = viewportOnly ? bodyRows.filter((tr) => isInViewport(tr)) : bodyRows;
    const rowsToRender = viewportOnly
      ? (selectedBody.length > 0 ? [...headerRows, ...selectedBody] : headerRows.filter((tr) => isInViewport(tr)))
      : [...headerRows, ...bodyRows];

    const parsed = rowsToRender.map(toCells).filter((cells) => cells.some((c) => c.length > 0));
    if (parsed.length === 0) return '';
    const colCount = Math.max(...parsed.map((r) => r.length));
    if (colCount <= 0) return '';
    const normalizeRow = (cells) => {
      const padded = cells.slice();
      while (padded.length < colCount) padded.push('');
      return '| ' + padded.join(' | ') + ' |';
    };

    const lines = [normalizeRow(parsed[0])];
    if (parsed.length > 1 || headerRows.length > 0) {
      lines.push('| ' + Array(colCount).fill('---').join(' | ') + ' |');
      for (let i = 1; i < parsed.length; i++) {
        lines.push(normalizeRow(parsed[i]));
      }
    }
    return lines.join('\\n');
  };

  const extractCleanText = (rootEl, viewportOnly, maxChars) => {
    if (!rootEl || !isElementVisible(rootEl)) return '';
    const parts = [];
    let total = 0;

    const pushBlock = (raw) => {
      const text = clean(raw);
      if (!text || total >= maxChars) return;
      parts.push(text);
      total += text.length + 2;
    };

    const walk = (el) => {
      if (!el || total >= maxChars) return;
      if (el.nodeType !== 1) return;
      if (!isElementVisible(el)) return;
      if (isShellOrNoise(el, rootEl)) return;

      const tag = el.tagName;
      if (tag === 'TABLE') {
        pushBlock(serializeTable(el, viewportOnly, rootEl));
        return;
      }
      if (tag === 'PRE') {
        if (viewportOnly && !isInViewport(el)) return;
        const code = String(readInlineText(el, rootEl) || '').replace(/\\r\\n/g, '\\n').replace(/^\\n+|\\n+$/g, '');
        if (code.trim()) pushBlock('\`\`\`\\n' + code + '\\n\`\`\`');
        return;
      }
      if (/^H[1-6]$/.test(tag)) {
        if (viewportOnly && !isInViewport(el)) return;
        const label = inlineClean(readInlineText(el, rootEl));
        if (label) {
          const level = Number(tag.slice(1)) || 1;
          pushBlock('#'.repeat(Math.min(6, Math.max(1, level))) + ' ' + label);
        }
        return;
      }

      const childNodes = Array.from(el.childNodes || []);
      const hasBlockChild = childNodes.some((child) => child.nodeType === 1 && BLOCK_TAGS.has(child.tagName));

      if (!hasBlockChild) {
        if (viewportOnly && !isInViewport(el)) return;
        if (!viewportOnly && hasLayoutBoxes && !hasRenderedArea(el)) return;
        const text = clean(readInlineText(el, rootEl));
        if (!text) return;
        if (tag === 'LI') pushBlock('- ' + text);
        else if (tag === 'BLOCKQUOTE') pushBlock('> ' + text);
        else pushBlock(text);
        return;
      }

      let inlineBuf = '';
      const flushInline = () => {
        const text = clean(inlineBuf);
        inlineBuf = '';
        if (!text) return;
        if (viewportOnly && !isInViewport(el)) return;
        if (tag === 'LI') pushBlock('- ' + text);
        else if (tag === 'BLOCKQUOTE') pushBlock('> ' + text);
        else pushBlock(text);
      };

      for (const child of childNodes) {
        if (total >= maxChars) break;
        if (child.nodeType === 3) {
          inlineBuf += child.textContent || '';
        } else if (child.nodeType === 1) {
          if (BLOCK_TAGS.has(child.tagName)) {
            flushInline();
            walk(child);
          } else {
            inlineBuf += readInlineText(child, rootEl);
          }
        }
      }
      flushInline();
    };

    walk(rootEl);
    return parts.join('\\n\\n').slice(0, maxChars);
  };

  const collectVisibleTopArticles = (scopeEl) => {
    if (!scopeEl) return [];
    const all = Array.from(scopeEl.querySelectorAll('article')).filter((art) => {
      if (!hasRenderedArea(art)) return false;
      if (art.closest && art.closest(SHELL_SELECTOR)) return false;
      return true;
    });
    return all.filter((art) => !all.some((other) => other !== art && other.contains(art)));
  };

  const buildArticleLabel = (art, artText, index) => {
    const roleNode = (art.getAttribute && art.getAttribute('data-message-author-role'))
      ? art
      : (art.querySelector ? art.querySelector('[data-message-author-role]') : null);
    const authorRole = roleNode && roleNode.getAttribute ? (roleNode.getAttribute('data-message-author-role') || '').toLowerCase() : '';
    const rolePrefix = authorRole === 'user' ? '用户：' : authorRole === 'assistant' ? '助手：' : '';
    const firstHeading = art.querySelector
      ? Array.from(art.querySelectorAll('h1,h2,h3,h4,h5,h6')).find((h) => isElementVisible(h) && inlineClean(readInlineText(h, art)))
      : null;
    const rawPreview = firstHeading
      ? inlineClean(readInlineText(firstHeading, art))
      : (artText.split('\\n').map((l) => l.replace(/^[#>\\-\\s]+/, '').trim()).find(Boolean) || ('第 ' + (index + 1) + ' 节'));
    const clipped = rawPreview.length > 64 ? rawPreview.slice(0, 64) + '…' : rawPreview;
    return (rolePrefix ? '第 ' + (index + 1) + ' 轮 · ' + rolePrefix : '') + clipped;
  };

  // 1. 优先筛选所有可见的 main / [role="main"]，按「当前视口交集面积 + 可见正文长度」择优，彻底避开 SPA 隐藏旧会话
  const mainCandidates = Array.from(document.querySelectorAll('main, [role="main"]')).filter((el) => {
    if (!hasRenderedArea(el)) return false;
    if (el.closest && el.closest(SHELL_SELECTOR)) return false;
    return true;
  });

  let bestMain = null;
  let bestMainText = '';
  let bestMainScore = -1;
  for (const el of mainCandidates) {
    const extracted = extractCleanText(el, false, MAX_TEXT);
    if (!extracted) continue;
    const overlap = viewportOverlapArea(el);
    const score = (overlap > 0 ? 1e12 + overlap * 1000 : 0) + extracted.length;
    if (score > bestMainScore) {
      bestMainScore = score;
      bestMain = el;
      bestMainText = extracted;
    }
  }

  // 2. 检测可见顶层 article 流（如 ChatGPT 多轮对话、论坛楼层或无 <main> 的正文页）
  const articleScope = bestMain || document.body;
  const visibleArticles = collectVisibleTopArticles(articleScope);
  const sections = [];
  if (visibleArticles.length >= 2) {
    let secTotal = 0;
    for (let i = 0; i < visibleArticles.length && sections.length < MAX_SECTIONS && secTotal < MAX_TEXT; i++) {
      const art = visibleArticles[i];
      const artText = extractCleanText(art, false, MAX_TEXT - secTotal);
      if (!artText) continue;
      const id = art.id ? '#' + encodeURIComponent(art.id) : undefined;
      sections.push({
        label: buildArticleLabel(art, artText, sections.length).slice(0, 200),
        level: 1,
        ...(id ? { href: id } : {}),
        text: artText,
      });
      secTotal += artText.length + 2;
    }
  }

  const singleArticle = !bestMain && visibleArticles.length === 1 ? visibleArticles[0] : null;
  const singleArticleText = singleArticle ? extractCleanText(singleArticle, false, MAX_TEXT) : '';
  const bodyClean = !bestMain && sections.length < 2 ? extractCleanText(document.body, false, MAX_TEXT) : '';

  let root = document.body;
  let text = '';
  if (bestMain && (bestMainText.length >= 40 || !bodyClean)) {
    root = bestMain;
    text = bestMainText;
  } else if (sections.length >= 2) {
    root = articleScope || document.body;
    text = sections.map((s) => s.text).join('\\n\\n').slice(0, MAX_TEXT);
  } else if (singleArticle && singleArticleText.length >= Math.min(80, Math.max(20, Math.floor(bodyClean.length * 0.25)))) {
    root = singleArticle;
    text = singleArticleText;
  } else {
    root = document.body;
    text = bodyClean;
  }

  // 3. 诚实采集当前视口可见内容：若选定主容器视口内无块，再尝试 body 视口兜底，绝不拿隐藏全文冒充视口
  let viewportText = '';
  if (sections.length >= 2 && !bestMain) {
    viewportText = visibleArticles
      .filter((art) => isInViewport(art))
      .map((art) => extractCleanText(art, true, MAX_VIEWPORT))
      .filter(Boolean)
      .join('\\n\\n')
      .slice(0, MAX_VIEWPORT);
  } else {
    viewportText = extractCleanText(root, true, MAX_VIEWPORT);
  }
  if (!viewportText && root !== document.body) {
    viewportText = extractCleanText(document.body, true, MAX_VIEWPORT);
  }

  const selectionText = clean(window.getSelection ? window.getSelection().toString() : '');

  // 4. 目录：多 article 流用分节列表（与 sections 索引一一对齐），普通页面采可见 h1~h6
  const headings = [];
  if (sections.length >= 2) {
    for (const sec of sections) {
      headings.push({
        label: sec.label,
        level: sec.level,
        ...(sec.href ? { href: sec.href } : {}),
      });
    }
  } else if (root) {
    for (const el of root.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      if (headings.length >= MAX_HEADINGS) break;
      if (!isElementVisible(el)) continue;
      if (isShellOrNoise(el, root) || (el.closest && el.closest(SHELL_SELECTOR))) continue;
      const label = inlineClean(readInlineText(el, root));
      if (!label) continue;
      const level = Number(el.tagName.slice(1)) || 1;
      const id = el.id ? '#' + encodeURIComponent(el.id) : undefined;
      headings.push({ label: label.slice(0, 200), level, ...(id ? { href: id } : {}) });
    }
  }

  const images = [];
  const seen = new Set();
  for (const img of Array.from((document.images && document.images.length ? document.images : document.querySelectorAll('img')) || [])) {
    if (images.length >= MAX_IMAGES) break;
    if (!isElementVisible(img)) continue;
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
    ...(sections.length >= 2 ? { sections } : {}),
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
    } else if (input.shift && (input.code === 'KeyR' || input.key === 'r' || input.key === 'R')) {
      event.preventDefault()
      if (typeof wc.reloadIgnoringCache === 'function') {
        wc.reloadIgnoringCache()
      } else {
        wc.reload()
      }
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

  wc.on('dom-ready', () => {
    if (typeof wc.insertCSS === 'function') {
      void wc.insertCSS(WEB_DOC_BROWSER_NO_DRAG_CSS).catch(() => undefined)
    }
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
      void managed.webView.webContents
        .loadURL(normalizedUrl, { extraHeaders: WEB_DOC_MAIN_FRAME_REVALIDATE_HEADERS })
        .catch(() => undefined)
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
      if (typeof wc.reloadIgnoringCache === 'function') {
        wc.reloadIgnoringCache()
      } else {
        wc.reload()
      }
    } else if (managed.lastRequestedUrl) {
      void wc
        .loadURL(managed.lastRequestedUrl, { extraHeaders: WEB_DOC_MAIN_FRAME_REVALIDATE_HEADERS })
        .catch(() => undefined)
    }
  } else if (action === 'stop') {
    wc.stop()
  } else if (action === 'toggle-devtools') {
    // 手动开发者工具由用户在原网页 UI 主动触发，供现场排查任意网页的 Network/Console；
    // Agent/MCP 只读诊断（readWebDocBrowserDiagnosticsByOwnerWcId）与日志缓存仍严格限定本机回环页。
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
    const rawSections = Array.isArray(raw?.sections)
      ? raw.sections
          .filter(
            (item): item is { label: string; level: number; href?: string; text: string } =>
              Boolean(item && typeof item === 'object' && typeof item.label === 'string' && typeof item.text === 'string'),
          )
          .map((item) => ({
            label: item.label,
            level: typeof item.level === 'number' && Number.isFinite(item.level) ? item.level : 1,
            ...(typeof item.href === 'string' && item.href ? { href: item.href } : {}),
            text: item.text,
          }))
      : undefined
    return ok({
      url,
      title: typeof raw?.title === 'string' ? raw.title : '',
      text: typeof raw?.text === 'string' ? raw.text : '',
      viewportText: typeof raw?.viewportText === 'string' ? raw.viewportText : '',
      selectionText: typeof raw?.selectionText === 'string' ? raw.selectionText : '',
      headings: Array.isArray(raw?.headings) ? raw.headings : [],
      ...(rawSections && rawSections.length > 0 ? { sections: rawSections } : {}),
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
