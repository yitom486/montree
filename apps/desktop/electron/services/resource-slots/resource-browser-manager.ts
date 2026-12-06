import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow, WebContentsView, app, session, shell, type WebContents } from 'electron'
import { err, ok, type AppError, type Result } from '@montree/contracts'
import {
  RESOURCE_SLOTS_IPC,
  isSupportedMontreeDocument,
  normalizeResourceHttpUrl,
  sanitizeResourceDownloadFilename,
  shouldRememberLastVisitedUrl,
  type ResourceBrowserCommand,
  type ResourceBrowserLoadError,
  type ResourceBrowserState,
  type ResourceDownloadItem,
  type ResourceSlot,
} from '../../../contracts/resource-slots'
import { resolveAppIconPath } from '../app-paths'
import { decideNavigation } from '../../window/navigation-policy'
import { getWindowSession } from '../../window/window-session'
import {
  attachExternalPopupGuards,
  hardenExternalWebSession,
  sanitizeExternalBrowserUserAgent,
} from '../web-doc/browser-session-security'

export { sanitizeExternalBrowserUserAgent }
import {
  getResourceSlot,
  removeResourceSlot,
  resolveDownloadDir,
  resolveUniqueSavePath,
  updateResourceSlotLastVisitedUrl,
  upsertResourceDownload,
} from './resource-slot-store'

interface ManagedResourceBrowser {
  slotId: string
  chromeWindow: BrowserWindow
  chromeWcId: number
  webView: WebContentsView
  viewWcId: number
  workspaceRoot: string | null
  topInset: number
  bottomInset: number
  overlayVisible: boolean
  pendingUrl: string | null
  didFailCurrentNavigation: boolean
  loadError: ResourceBrowserLoadError | null
}

const MIN_WEB_VIEW_ZOOM_FACTOR = 0.5
const MAX_WEB_VIEW_ZOOM_FACTOR = 2.0
const WEB_VIEW_ZOOM_STEP = 0.1

function clampWebViewZoom(factor: number): number {
  return Math.min(MAX_WEB_VIEW_ZOOM_FACTOR, Math.max(MIN_WEB_VIEW_ZOOM_FACTOR, Number(factor.toFixed(2))))
}

const DEFAULT_TOP_INSET = 48
const DOWNLOAD_PROGRESS_THROTTLE_MS = 150

const activeBrowsers = new Map<string, ManagedResourceBrowser>()
const chromeWebContentsToSlot = new Map<number, string>()
const viewWebContentsToSlot = new Map<number, string>()
const attachedDownloadPartitions = new Set<string>()

function broadcastToWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    try {
      win.webContents.send(channel, payload)
    } catch {
      // 忽略窗口关闭瞬间的发送竞态
    }
  }
}

function buildProxyConfig(slot: ResourceSlot): Electron.ProxyConfig {
  if (slot.proxyMode === 'direct') {
    return { mode: 'direct' }
  }
  if (slot.proxyMode === 'custom' && slot.proxyUrl) {
    return { mode: 'fixed_servers', proxyRules: slot.proxyUrl }
  }
  return { mode: 'system' }
}

async function applySlotProxy(slot: ResourceSlot): Promise<void> {
  const ses = session.fromPartition(slot.partition)
  await ses.setProxy(buildProxyConfig(slot))
}

function getManagedState(managed: ManagedResourceBrowser): ResourceBrowserState {
  const slot = getResourceSlot(managed.slotId) ?? {
    id: managed.slotId,
    name: '外部资源',
    entryUrl: 'about:blank',
    partition: `persist:resource-${managed.slotId}`,
    rememberLastUrl: true,
    proxyMode: 'system' as const,
    downloadTarget: 'library' as const,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
  const wc = managed.webView.webContents
  const rawUrl = wc.isDestroyed() ? '' : wc.getURL()
  const currentUrl =
    managed.pendingUrl ||
    (!rawUrl || rawUrl.startsWith('chrome-error://')
      ? managed.loadError?.validatedUrl || slot.lastVisitedUrl || slot.entryUrl
      : rawUrl)
  return {
    slot,
    currentUrl,
    title: wc.isDestroyed() ? slot.name : wc.getTitle() || slot.name,
    loading: !wc.isDestroyed() && wc.isLoadingMainFrame(),
    canGoBack: !wc.isDestroyed() && (wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack()),
    canGoForward: !wc.isDestroyed() && (wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward()),
    loadError: managed.loadError,
  }
}

function emitBrowserState(managed: ManagedResourceBrowser): void {
  if (managed.chromeWindow.isDestroyed()) return
  const state = getManagedState(managed)
  try {
    managed.chromeWindow.setTitle(`${state.slot.name} — Montree 外部资源`)
  } catch {
    // 忽略窗口退出竞态
  }
  broadcastToWindows(RESOURCE_SLOTS_IPC.onBrowserState, state)
}

function syncViewBounds(managed: ManagedResourceBrowser): void {
  if (managed.chromeWindow.isDestroyed()) return
  const shouldHide = managed.overlayVisible || Boolean(managed.loadError)
  managed.webView.setVisible(!shouldHide)
  if (shouldHide) {
    managed.webView.setBounds({ x: 0, y: 0, width: 0, height: 0 })
    return
  }
  const [contentWidth, contentHeight] = managed.chromeWindow.getContentSize()
  const zoomFactor =
    typeof managed.chromeWindow.webContents?.getZoomFactor === 'function'
      ? managed.chromeWindow.webContents.getZoomFactor()
      : 1
  const safeZoom = typeof zoomFactor === 'number' && Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1
  const y = Math.max(0, Math.round(managed.topInset * safeZoom))
  const bottom = Math.max(0, Math.round(managed.bottomInset * safeZoom))
  const height = Math.max(0, contentHeight - y - bottom)
  managed.webView.setBounds({
    x: 0,
    y,
    width: Math.max(0, contentWidth),
    height,
  })
}

function ensureDownloadHandler(slotId: string, partition: string): void {
  if (attachedDownloadPartitions.has(partition)) return
  attachedDownloadPartitions.add(partition)

  const ses = session.fromPartition(partition)
  ses.on('will-download', (_event, item, webContents) => {
    const ownerSlotId = viewWebContentsToSlot.get(webContents.id) ?? slotId
    const slot = getResourceSlot(ownerSlotId)
    if (!slot) {
      item.cancel()
      return
    }
    const managed = activeBrowsers.get(ownerSlotId)
    const dir = resolveDownloadDir(slot, managed?.workspaceRoot)
    const rawFileName = item.getFilename() || 'download.bin'
    const savePath = resolveUniqueSavePath(dir, rawFileName)
    const cleanFileName = sanitizeResourceDownloadFilename(rawFileName)

    item.setSavePath(savePath)

    const downloadId = randomUUID()
    const startedAt = Date.now()
    const supported = isSupportedMontreeDocument(cleanFileName)
    let lastEmitAt = 0

    const emitItem = (
      state: ResourceDownloadItem['state'],
      error?: string,
      completedAt?: number,
    ): void => {
      const record: ResourceDownloadItem = {
        id: downloadId,
        slotId: slot.id,
        slotName: slot.name,
        fileName: cleanFileName,
        savePath: item.getSavePath() || savePath,
        url: item.getURL(),
        mimeType: item.getMimeType(),
        receivedBytes: item.getReceivedBytes(),
        totalBytes: item.getTotalBytes(),
        state,
        supportedByMontree: supported,
        ...(error ? { error } : {}),
        startedAt,
        ...(completedAt ? { completedAt } : {}),
      }
      upsertResourceDownload(record)
      broadcastToWindows(RESOURCE_SLOTS_IPC.onDownloadEvent, record)
    }

    emitItem('progressing')

    item.on('updated', (_ev, state) => {
      const now = Date.now()
      if (state === 'interrupted') {
        emitItem('interrupted', '下载已中断')
        return
      }
      if (now - lastEmitAt >= DOWNLOAD_PROGRESS_THROTTLE_MS) {
        lastEmitAt = now
        emitItem('progressing')
      }
    })

    item.once('done', (_ev, state) => {
      const finishedAt = Date.now()
      if (state === 'completed') {
        emitItem('completed', undefined, finishedAt)
      } else if (state === 'cancelled') {
        emitItem('cancelled', '已取消下载', finishedAt)
      } else {
        emitItem('interrupted', '下载失败或已中断', finishedAt)
      }
    })
  })
}

function loadChromeRenderer(win: BrowserWindow, slotId: string): void {
  const rendererUrl = process.env['ELECTRON_RENDERER_URL']
  if (rendererUrl) {
    const devUrl = new URL(rendererUrl)
    devUrl.searchParams.set('montreeMode', 'resource-browser')
    devUrl.searchParams.set('slotId', slotId)
    void win.loadURL(devUrl.toString())
    return
  }
  void win.loadFile(join(__dirname, '../renderer/index.html'), {
    query: { montreeMode: 'resource-browser', slotId },
  })
}

function attachWebViewListeners(managed: ManagedResourceBrowser, partition: string): void {
  const wc = managed.webView.webContents
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.alt) return
    if (!input.control && !input.meta) return
    if (input.code === 'Equal' || input.code === 'NumpadAdd' || input.key === '=' || input.key === '+') {
      event.preventDefault()
      wc.setZoomFactor(clampWebViewZoom(wc.getZoomFactor() + WEB_VIEW_ZOOM_STEP))
    } else if (input.code === 'Minus' || input.code === 'NumpadSubtract' || input.key === '-' || input.key === '_') {
      event.preventDefault()
      wc.setZoomFactor(clampWebViewZoom(wc.getZoomFactor() - WEB_VIEW_ZOOM_STEP))
    } else if (input.code === 'Digit0' || input.code === 'Numpad0' || input.key === '0') {
      event.preventDefault()
      wc.setZoomFactor(1.0)
    }
  })

  wc.on('will-navigate', (event, url) => {
    if (!/^https?:\/\//i.test(url)) {
      event.preventDefault()
    }
  })

  wc.on('will-redirect', (details) => {
    if (!details.isMainFrame) return
    if (!/^https?:\/\//i.test(details.url)) {
      details.preventDefault()
    }
  })

  wc.setWindowOpenHandler(({ url, disposition }) => {
    if (!/^https?:\/\//i.test(url)) {
      return { action: 'deny' }
    }
    if (disposition === 'foreground-tab' || disposition === 'background-tab') {
      void wc.loadURL(url).catch(() => undefined)
      return { action: 'deny' }
    }
    // 仅放行 https 登录/OAuth 弹窗，严格禁用 preload 与 Node 权限，并隔离在同一 slot 分区中
    if (/^https:\/\//i.test(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          webPreferences: {
            partition,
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
    attachExternalPopupGuards(childWindow, {
      partition,
      isAllowedNavigation: (u) => Boolean(normalizeResourceHttpUrl(u)),
      isAllowedPopup: (u) => /^https:\/\//i.test(u) && Boolean(normalizeResourceHttpUrl(u)),
    })
  })

  wc.on('did-start-navigation', (_event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame && /^https?:\/\//i.test(url)) {
      managed.pendingUrl = url
      managed.didFailCurrentNavigation = false
      managed.loadError = null
      syncViewBounds(managed)
      emitBrowserState(managed)
    }
  })

  wc.on('did-redirect-navigation', (_event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame && /^https?:\/\//i.test(url)) {
      managed.pendingUrl = url
      emitBrowserState(managed)
    }
  })

  wc.on('did-start-loading', () => emitBrowserState(managed))
  wc.on('did-stop-loading', () => {
    if (!wc.isDestroyed() && !wc.isLoadingMainFrame?.()) {
      managed.pendingUrl = null
    }
    emitBrowserState(managed)
  })
  wc.on('page-title-updated', () => emitBrowserState(managed))

  wc.on('did-navigate', (_event, url, httpResponseCode) => {
    managed.pendingUrl = null
    if (!managed.didFailCurrentNavigation && /^https?:\/\//i.test(url)) {
      managed.loadError = null
      syncViewBounds(managed)
    }
    const slot = getResourceSlot(managed.slotId)
    if (
      !managed.didFailCurrentNavigation &&
      slot?.rememberLastUrl &&
      shouldRememberLastVisitedUrl(url, httpResponseCode)
    ) {
      updateResourceSlotLastVisitedUrl(managed.slotId, url)
    }
    emitBrowserState(managed)
  })

  wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (!isMainFrame) return
    managed.pendingUrl = null
    const slot = getResourceSlot(managed.slotId)
    if (slot?.rememberLastUrl && shouldRememberLastVisitedUrl(url)) {
      updateResourceSlotLastVisitedUrl(managed.slotId, url)
    }
    emitBrowserState(managed)
  })

  wc.on('did-finish-load', () => {
    managed.pendingUrl = null
    syncViewBounds(managed)
    emitBrowserState(managed)
  })

  wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return
    managed.pendingUrl = null
    managed.didFailCurrentNavigation = true
    managed.loadError = {
      errorCode,
      errorDescription: errorDescription || '页面加载失败',
      validatedUrl: validatedUrl || managed.webView.webContents.getURL(),
    }
    syncViewBounds(managed)
    emitBrowserState(managed)
  })
}

/** 判定给定 WebContents 是否为 Montree 受信任的外部资源浏览器外壳窗（非嵌入第三方网页）。 */
export function isResourceBrowserWebContents(webContents: WebContents): boolean {
  return chromeWebContentsToSlot.has(webContents.id)
}

/** 打开或聚焦指定外部资源槽位的独立受控浏览器窗口。 */
export async function openSlotBrowser(
  slotId: string,
  workspaceRoot?: string | null,
): Promise<Result<ResourceSlot, AppError>> {
  const slot = getResourceSlot(slotId)
  if (!slot) {
    return err({ code: 'FILE_NOT_FOUND', message: '未找到指定外部资源槽位' })
  }

  const existing = activeBrowsers.get(slotId)
  if (existing && !existing.chromeWindow.isDestroyed()) {
    if (workspaceRoot !== undefined) {
      existing.workspaceRoot = workspaceRoot?.trim() || null
    }
    await applySlotProxy(slot)
    if (existing.chromeWindow.isMinimized()) existing.chromeWindow.restore()
    existing.chromeWindow.focus()
    emitBrowserState(existing)
    return ok(slot)
  }

  await applySlotProxy(slot)
  const ses = session.fromPartition(slot.partition)
  hardenExternalWebSession(ses)
  if (typeof ses.getUserAgent === 'function' && typeof ses.setUserAgent === 'function') {
    const cleanedUa = sanitizeExternalBrowserUserAgent(ses.getUserAgent())
    if (cleanedUa) ses.setUserAgent(cleanedUa)
  }
  ensureDownloadHandler(slot.id, slot.partition)

  const iconPath = resolveAppIconPath()
  const chromeWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 760,
    minHeight: 540,
    show: true,
    autoHideMenuBar: true,
    title: `${slot.name} — Montree 外部资源`,
    ...(iconPath ? { icon: iconPath } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  chromeWindow.removeMenu()

  const appEntryUrl = pathToFileURL(join(__dirname, '../renderer/index.html')).href
  const handleChromeNavigation = (url: string, preventDefault: () => void): void => {
    const decision = decideNavigation(url, appEntryUrl, process.env['ELECTRON_RENDERER_URL'])
    if (decision === 'allow') return
    preventDefault()
    if (decision === 'external') {
      void Promise.resolve(shell.openExternal(url)).catch(() => undefined)
    }
  }
  chromeWindow.webContents.on('will-navigate', (event, url) => {
    handleChromeNavigation(url, () => event.preventDefault())
  })
  chromeWindow.webContents.on('will-redirect', (details) => {
    if (!details.isMainFrame) return
    handleChromeNavigation(details.url, () => details.preventDefault())
  })
  chromeWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (decideNavigation(url, appEntryUrl, process.env['ELECTRON_RENDERER_URL']) === 'external') {
      void Promise.resolve(shell.openExternal(url)).catch(() => undefined)
    }
    return { action: 'deny' }
  })

  // 嵌入的外部网页 WebContentsView：严格禁用 preload，仅使用该槽位固定的 persist 分区
  const webView = new WebContentsView({
    webPreferences: {
      partition: slot.partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  })

  chromeWindow.contentView.addChildView(webView)

  const chromeWcId = chromeWindow.webContents.id
  const viewWcId = webView.webContents.id

  const initialUrl = (slot.rememberLastUrl && slot.lastVisitedUrl) || slot.entryUrl

  const managed: ManagedResourceBrowser = {
    slotId: slot.id,
    chromeWindow,
    chromeWcId,
    webView,
    viewWcId,
    workspaceRoot: workspaceRoot?.trim() || null,
    topInset: DEFAULT_TOP_INSET,
    bottomInset: 0,
    overlayVisible: false,
    pendingUrl: initialUrl,
    didFailCurrentNavigation: false,
    loadError: null,
  }

  activeBrowsers.set(slot.id, managed)
  chromeWebContentsToSlot.set(chromeWcId, slot.id)
  viewWebContentsToSlot.set(viewWcId, slot.id)

  chromeWindow.on('resize', () => syncViewBounds(managed))
  chromeWindow.webContents.once('did-finish-load', () => {
    syncViewBounds(managed)
    emitBrowserState(managed)
  })
  chromeWindow.on('closed', () => {
    activeBrowsers.delete(slot.id)
    chromeWebContentsToSlot.delete(managed.chromeWcId)
    viewWebContentsToSlot.delete(managed.viewWcId)
    try {
      if (!webView.webContents.isDestroyed()) {
        webView.webContents.close({ waitForBeforeUnload: false })
      }
    } catch {
      // 忽略已销毁 webContents
    }
  })

  attachWebViewListeners(managed, slot.partition)
  syncViewBounds(managed)
  loadChromeRenderer(chromeWindow, slot.id)

  void webView.webContents.loadURL(initialUrl).catch(() => undefined)

  return ok(slot)
}

export function closeSlotBrowser(slotId: string): Result<void, AppError> {
  const managed = activeBrowsers.get(slotId)
  if (managed && !managed.chromeWindow.isDestroyed()) {
    managed.chromeWindow.close()
  }
  return ok(undefined)
}

export function getSlotBrowserState(slotId: string): Result<ResourceBrowserState, AppError> {
  const managed = activeBrowsers.get(slotId)
  if (!managed || managed.chromeWindow.isDestroyed()) {
    return err({ code: 'INVALID_STATE', message: '该外部资源浏览窗口未打开' })
  }
  return ok(getManagedState(managed))
}

export async function executeSlotBrowserCommand(
  slotId: string,
  command: ResourceBrowserCommand,
): Promise<Result<void, AppError>> {
  const managed = activeBrowsers.get(slotId)
  if (!managed || managed.chromeWindow.isDestroyed()) {
    return err({ code: 'INVALID_STATE', message: '该外部资源浏览窗口未打开' })
  }
  const wc = managed.webView.webContents
  if (wc.isDestroyed()) {
    return err({ code: 'INVALID_STATE', message: '浏览器视图已释放' })
  }

  switch (command.type) {
    case 'back':
      if (wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack()) {
        wc.navigationHistory?.goBack?.() ?? wc.goBack()
      }
      return ok(undefined)
    case 'forward':
      if (wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward()) {
        wc.navigationHistory?.goForward?.() ?? wc.goForward()
      }
      return ok(undefined)
    case 'reload':
      managed.loadError = null
      syncViewBounds(managed)
      wc.reload()
      return ok(undefined)
    case 'stop':
      managed.pendingUrl = null
      if (typeof wc.stop === 'function') wc.stop()
      emitBrowserState(managed)
      return ok(undefined)
    case 'home': {
      const slot = getResourceSlot(slotId)
      if (!slot) return err({ code: 'FILE_NOT_FOUND', message: '未找到指定外部资源槽位' })
      managed.loadError = null
      managed.pendingUrl = slot.entryUrl
      if (typeof wc.stop === 'function') wc.stop()
      syncViewBounds(managed)
      emitBrowserState(managed)
      void wc.loadURL(slot.entryUrl).catch(() => undefined)
      return ok(undefined)
    }
    case 'navigate': {
      const normalized = normalizeResourceHttpUrl(command.url)
      if (!normalized) {
        return err({ code: 'INVALID_ARGUMENT', message: '网址无效，仅支持 http / https 链接' })
      }
      managed.loadError = null
      managed.pendingUrl = normalized
      if (typeof wc.stop === 'function') wc.stop()
      syncViewBounds(managed)
      emitBrowserState(managed)
      void wc.loadURL(normalized).catch(() => undefined)
      return ok(undefined)
    }
    case 'set-chrome-layout': {
      if (typeof command.overlayVisible === 'boolean') {
        managed.overlayVisible = command.overlayVisible
      }
      if (typeof command.topInset === 'number' && Number.isFinite(command.topInset)) {
        managed.topInset = Math.max(0, Math.round(command.topInset))
      }
      if (typeof command.bottomInset === 'number' && Number.isFinite(command.bottomInset)) {
        managed.bottomInset = Math.max(0, Math.round(command.bottomInset))
      }
      syncViewBounds(managed)
      return ok(undefined)
    }
  }
}

/** 槽位配置变更后，立即同步到该槽位已生效的代理策略和打开的浏览器窗口状态（不清理其会话）。 */
export async function syncUpdatedSlotRuntime(slot: ResourceSlot): Promise<void> {
  await applySlotProxy(slot)
  const managed = activeBrowsers.get(slot.id)
  if (managed && !managed.chromeWindow.isDestroyed()) {
    emitBrowserState(managed)
  }
}

export async function clearSlotSessionData(slotId: string): Promise<Result<void, AppError>> {
  const slot = getResourceSlot(slotId)
  if (!slot) {
    return err({ code: 'FILE_NOT_FOUND', message: '未找到指定外部资源槽位' })
  }
  const ses = session.fromPartition(slot.partition)
  await ses.clearStorageData()
  await ses.clearCache()
  const managed = activeBrowsers.get(slotId)
  if (managed && !managed.chromeWindow.isDestroyed() && !managed.webView.webContents.isDestroyed()) {
    managed.webView.webContents.reload()
  }
  return ok(undefined)
}

export async function resetResourceSlot(slotId: string): Promise<Result<ResourceSlot, AppError>> {
  const updated = updateResourceSlotLastVisitedUrl(slotId, undefined)
  if (!updated) {
    return err({ code: 'FILE_NOT_FOUND', message: '未找到指定外部资源槽位' })
  }
  const ses = session.fromPartition(updated.partition)
  await ses.clearStorageData()
  await ses.clearCache()
  const managed = activeBrowsers.get(slotId)
  if (managed && !managed.chromeWindow.isDestroyed() && !managed.webView.webContents.isDestroyed()) {
    managed.loadError = null
    managed.pendingUrl = updated.entryUrl
    if (typeof managed.webView.webContents.stop === 'function') {
      managed.webView.webContents.stop()
    }
    syncViewBounds(managed)
    void managed.webView.webContents.loadURL(updated.entryUrl).catch(() => undefined)
    emitBrowserState(managed)
  }
  return ok(updated)
}

export async function removeResourceSlotAndData(slotId: string): Promise<Result<void, AppError>> {
  closeSlotBrowser(slotId)
  const removed = removeResourceSlot(slotId)
  if (!removed) {
    return err({ code: 'FILE_NOT_FOUND', message: '未找到指定外部资源槽位' })
  }
  const ses = session.fromPartition(removed.partition)
  await ses.clearStorageData()
  await ses.clearCache()
  return ok(undefined)
}

export function openDownloadedFileInMainWindow(payload: {
  filePath: string
  slotId?: string
}): Result<void, AppError> {
  const targetPath = payload.filePath.trim()
  if (!targetPath || !existsSync(targetPath)) {
    return err({ code: 'FILE_NOT_FOUND', message: '下载文件不存在或已被移动' })
  }
  const mainWin = BrowserWindow.getAllWindows().find(
    (win) => !win.isDestroyed() && Boolean(getWindowSession(win)),
  )
  if (!mainWin) {
    return err({ code: 'INVALID_STATE', message: '未找到可用的 Montree 主窗口' })
  }
  const slot = payload.slotId ? getResourceSlot(payload.slotId) : null
  const fileName = targetPath.split(/[\\/]/).pop() ?? targetPath
  if (mainWin.isMinimized()) mainWin.restore()
  mainWin.focus()
  mainWin.webContents.send(RESOURCE_SLOTS_IPC.onOpenFileRequest, {
    filePath: targetPath,
    fileName,
    ...(slot ? { slotId: slot.id, slotName: slot.name } : {}),
  })
  return ok(undefined)
}

export function revealDownloadedFileInFolder(filePath: string): Result<void, AppError> {
  const targetPath = filePath.trim()
  if (!targetPath || !existsSync(targetPath)) {
    return err({ code: 'FILE_NOT_FOUND', message: '文件不存在或已被移除' })
  }
  shell.showItemInFolder(targetPath)
  return ok(undefined)
}

export function disposeAllResourceBrowsers(): void {
  const browsers = [...activeBrowsers.values()]
  activeBrowsers.clear()
  chromeWebContentsToSlot.clear()
  viewWebContentsToSlot.clear()
  for (const managed of browsers) {
    try {
      if (!managed.chromeWindow.isDestroyed()) {
        managed.chromeWindow.destroy()
      }
    } catch {
      // 忽略窗口销毁过程中的竞态异常
    }
  }
}

export function defaultResourceBrowserTitle(): string {
  return `${app.getName()} 外部资源`
}
