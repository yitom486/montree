import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bug,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  Lock,
  MoreHorizontal,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react'
import { isOk } from '@montree/contracts'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { appApi } from '@/api/app-api'
import { webDocBrowserApi } from '@/api/web-doc-api'
import { hasOverlappingDomOverlay } from '@/lib/reader/web-doc/web-doc-overlay-overlap'
import { useReaderHudUiStore } from '@/stores/acp/reader-hud-store'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import { registerReaderContent } from '@/lib/agent/context/reader-content-registry'
import { registerSelectionProvider } from '@/lib/agent/context/reader-selection-registry'
import type {
  WebDocBrowserBounds,
  WebDocBrowserCommand,
  WebDocBrowserExtractedPage,
  WebDocBrowserHeading,
  WebDocBrowserSnapshot,
  WebDocBrowserState,
} from '../../../contracts/web-doc'

// DOM 浮层避让改为基于宿主容器的二维几何相交判定 + 截帧底图过渡，详见 web-doc-overlay-overlap.ts

function readHostBounds(el: HTMLElement | null): WebDocBrowserBounds {
  if (!el) return { x: 0, y: 0, width: 0, height: 0 }
  const rect = el.getBoundingClientRect()
  return {
    x: Math.max(0, Math.round(rect.left)),
    y: Math.max(0, Math.round(rect.top)),
    width: Math.max(0, Math.round(rect.width)),
    height: Math.max(0, Math.round(rect.height)),
  }
}

interface HostIndicatorInfo {
  host: string
  kind: 'https' | 'local-http' | 'insecure-http'
  tooltip: string
}

function parseHostIndicator(rawUrl: string): HostIndicatorInfo | null {
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.host
    if (!host) return null
    if (parsed.protocol === 'https:') {
      return {
        host,
        kind: 'https',
        tooltip: 'HTTPS 隔离浏览（零本地权限；麦克风/摄像头/定位/剪贴板读取已默认拦截）',
      }
    }
    if (parsed.protocol === 'http:') {
      const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
      const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
      return isLoopback
        ? {
            host,
            kind: 'local-http',
            tooltip: '本机回环 HTTP 隔离浏览（零本地权限）',
          }
        : {
            host,
            kind: 'insecure-http',
            tooltip: '非加密 HTTP 连接（隔离浏览，不建议输入敏感凭据）',
          }
    }
    return null
  } catch {
    return null
  }
}

interface WebDocBrowserViewProps {
  pageUrl: string
  onUrlChanged?: (nextUrl: string) => void
  onExtractedToReader: (page: WebDocBrowserExtractedPage) => Promise<void> | void
}

/**
 * 在线文档原网页辅助视图：
 * 宿主区域由主进程独立零 preload 的 WebContentsView 覆盖渲染，支持 Cloudflare 验证、
 * 需登录站点与 SPA 动态页，并提供一键「提取到阅读器」及只读 MCP 伴读桥接。
 */
export function WebDocBrowserView({
  pageUrl,
  onUrlChanged,
  onExtractedToReader,
}: WebDocBrowserViewProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const isLibraryOpen = useReaderHudUiStore((s) => s.isLibraryOpen)
  const floatingAgentOpen = useAcpUiStore((s) => s.hudDisplayMode === 'floating' && s.panelOpen)
  const [domOverlayOpen, setDomOverlayOpen] = useState(false)
  const [browserState, setBrowserState] = useState<WebDocBrowserState>({
    attached: false,
    visible: false,
    url: pageUrl,
    title: '',
    loading: true,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
  })
  const [extracting, setExtracting] = useState(false)
  const [clearingSession, setClearingSession] = useState(false)
  const lastNavigatedUrlRef = useRef<string>(pageUrl)
  const latestHeadingsRef = useRef<WebDocBrowserHeading[]>([])
  const latestTitleRef = useRef<string>('')
  const latestUrlRef = useRef<string>(pageUrl)
  const onUrlChangedRef = useRef(onUrlChanged)
  onUrlChangedRef.current = onUrlChanged

  const [backdropUrl, setBackdropUrl] = useState<string | null>(null)
  const obscured = isLibraryOpen || domOverlayOpen
  const obscuredRef = useRef(obscured)
  obscuredRef.current = obscured
  const isLibraryOpenRef = useRef(isLibraryOpen)
  isLibraryOpenRef.current = isLibraryOpen
  const browserStateRef = useRef(browserState)
  browserStateRef.current = browserState
  const isNativeVisibleRef = useRef(false)
  const targetVisibleRef = useRef(false)
  const pendingHideRef = useRef(false)
  const visibilitySeqRef = useRef(0)
  const openedRef = useRef(false)

  const syncBounds = useCallback(() => {
    const bounds = readHostBounds(hostRef.current)
    const nextVisible = !obscuredRef.current && bounds.width > 0 && bounds.height > 0

    if (nextVisible === targetVisibleRef.current) {
      if (!pendingHideRef.current) {
        void webDocBrowserApi.setBounds({ bounds, visible: nextVisible })
      }
      return
    }

    targetVisibleRef.current = nextVisible
    const seq = ++visibilitySeqRef.current

    if (nextVisible) {
      pendingHideRef.current = false
      isNativeVisibleRef.current = true
      void webDocBrowserApi.setBounds({ bounds, visible: true }).finally(() => {
        if (visibilitySeqRef.current !== seq) return
        requestAnimationFrame(() => {
          if (visibilitySeqRef.current === seq) {
            setBackdropUrl(null)
          }
        })
      })
      return
    }

    const currentBrowser = browserStateRef.current
    const shouldCapture =
      !isLibraryOpenRef.current
      && isNativeVisibleRef.current
      && !currentBrowser.loading
      && !currentBrowser.loadError
      && bounds.width > 0
      && bounds.height > 0

    if (!shouldCapture) {
      pendingHideRef.current = false
      isNativeVisibleRef.current = false
      setBackdropUrl(null)
      void webDocBrowserApi.setBounds({ bounds, visible: false })
      return
    }

    pendingHideRef.current = true
    void (async () => {
      try {
        const captured = await Promise.race<string | null>([
          webDocBrowserApi.captureBackdrop().then((res) => (res.ok ? res.value : null)),
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 120)),
        ])
        if (visibilitySeqRef.current !== seq) return

        if (captured) {
          setBackdropUrl(captured)
          await new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          })
          if (visibilitySeqRef.current !== seq) return
        }

        const latestBounds = readHostBounds(hostRef.current)
        pendingHideRef.current = false
        isNativeVisibleRef.current = false
        await webDocBrowserApi.setBounds({ bounds: latestBounds, visible: false })
      } catch {
        if (visibilitySeqRef.current !== seq) return
        pendingHideRef.current = false
        isNativeVisibleRef.current = false
        await webDocBrowserApi.setBounds({ bounds: readHostBounds(hostRef.current), visible: false })
      }
    })()
  }, [])

  // 监测与宿主视口几何重叠的弹窗、下拉菜单、悬浮 AI 窗口与文件拖放蒙层；未遮挡网页的侧栏/顶栏菜单不再触发避让
  useEffect(() => {
    let raf1 = 0
    let raf2 = 0
    const checkNow = () => {
      const next = hasOverlappingDomOverlay(hostRef.current)
      setDomOverlayOpen((prev) => (prev === next ? prev : next))
    }
    const checkSettled = () => {
      checkNow()
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(checkNow)
      })
    }
    checkSettled()
    const bodyObserver = new MutationObserver(checkSettled)
    bodyObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state', 'hidden'],
    })
    const htmlObserver = new MutationObserver(checkNow)
    htmlObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-file-dragging'],
    })
    window.addEventListener('resize', checkSettled)
    document.addEventListener('scroll', checkSettled, { passive: true, capture: true })
    return () => {
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
      bodyObserver.disconnect()
      htmlObserver.disconnect()
      window.removeEventListener('resize', checkSettled)
      document.removeEventListener('scroll', checkSettled, { capture: true })
    }
  }, [floatingAgentOpen])

  // 悬浮 AI 窗口展开期间实时跟踪拖拽坐标，仅在覆盖原网页区域时暂避
  useEffect(() => {
    if (!floatingAgentOpen) return
    let moveRaf = 0
    const checkHud = () => {
      const next = hasOverlappingDomOverlay(hostRef.current)
      setDomOverlayOpen((prev) => (prev === next ? prev : next))
    }
    const onPointerMove = () => {
      if (moveRaf) return
      moveRaf = requestAnimationFrame(() => {
        moveRaf = 0
        checkHud()
      })
    }
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerup', checkHud, { passive: true })
    return () => {
      if (moveRaf) cancelAnimationFrame(moveRaf)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', checkHud)
    }
  }, [floatingAgentOpen])

  // 订阅主进程原网页状态，并同步地址栏 URL
  useEffect(() => {
    return webDocBrowserApi.onState((next) => {
      setBrowserState(next)
      latestTitleRef.current = next.title
      if (next.url && /^https?:\/\//i.test(next.url)) {
        latestUrlRef.current = next.url
        if (next.url !== lastNavigatedUrlRef.current) {
          lastNavigatedUrlRef.current = next.url
          onUrlChangedRef.current?.(next.url)
        }
      }
    })
  }, [])

  // 打开 / 导航原网页视图，并在组件卸载时销毁 WebContentsView
  useEffect(() => {
    if (openedRef.current && pageUrl === lastNavigatedUrlRef.current) return
    openedRef.current = true
    let active = true
    lastNavigatedUrlRef.current = pageUrl
    latestUrlRef.current = pageUrl
    const bounds = readHostBounds(hostRef.current)
    const visible = !obscuredRef.current && bounds.width > 0 && bounds.height > 0
    ++visibilitySeqRef.current
    pendingHideRef.current = false
    targetVisibleRef.current = visible
    isNativeVisibleRef.current = visible
    setBackdropUrl(null)
    void webDocBrowserApi.open({ url: pageUrl, bounds, visible }).then((result) => {
      if (!active) return
      if (isOk(result)) {
        setBrowserState(result.value)
        latestTitleRef.current = result.value.title
      } else {
        setBrowserState((prev) => ({
          ...prev,
          loading: false,
          loadError: result.error.message,
        }))
      }
    })
    return () => {
      active = false
    }
  }, [pageUrl])

  useEffect(() => {
    return () => {
      openedRef.current = false
      ++visibilitySeqRef.current
      pendingHideRef.current = false
      isNativeVisibleRef.current = false
      void webDocBrowserApi.close()
    }
  }, [])

  // 同步宿主容器几何尺寸与显隐（含应用快捷键缩放后的重排通知，并在宿主区域变动时重算浮层遮挡）
  useEffect(() => {
    syncBounds()
    const el = hostRef.current
    if (!el) return
    let rafId = 0
    const handleGeometryChange = () => {
      const nextOverlap = hasOverlappingDomOverlay(hostRef.current)
      setDomOverlayOpen((prev) => (prev === nextOverlap ? prev : nextOverlap))
      syncBounds()
    }
    const scheduleGeometrySync = () => {
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        rafId = 0
        handleGeometryChange()
      })
    }
    const ro = new ResizeObserver(handleGeometryChange)
    ro.observe(el)
    window.addEventListener('resize', handleGeometryChange)
    window.addEventListener('montree-app-zoom-changed', scheduleGeometrySync)
    scheduleGeometrySync()
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      ro.disconnect()
      window.removeEventListener('resize', handleGeometryChange)
      window.removeEventListener('montree-app-zoom-changed', scheduleGeometrySync)
    }
  }, [obscured, syncBounds])

  // 只读 MCP 桥接：在原网页模式下继续支持 montree_read / get_selection / list_images / capture_viewport
  useEffect(() => {
    const activeUrl = browserState.url || pageUrl
    let inflight: Promise<WebDocBrowserSnapshot | null> | null = null
    const fetchSnapshot = (): Promise<WebDocBrowserSnapshot | null> => {
      if (inflight) return inflight
      inflight = webDocBrowserApi
        .readSnapshot()
        .then((res) => {
          if (!isOk(res)) return null
          latestHeadingsRef.current = res.value.headings
          latestTitleRef.current = res.value.title
          if (res.value.url) latestUrlRef.current = res.value.url
          return res.value
        })
        .finally(() => {
          inflight = null
        })
      return inflight
    }

    const unregisterContent = registerReaderContent({
      filePath: activeUrl,
      getCurrentText: async () => {
        const snap = await fetchSnapshot()
        return snap?.text ?? ''
      },
      getViewportText: async () => {
        const snap = await fetchSnapshot()
        return snap?.viewportText || snap?.text || ''
      },
      getUnits: () => {
        if (latestHeadingsRef.current.length > 0) {
          return latestHeadingsRef.current.map((h) => ({
            label: h.label,
            level: h.level,
            href: h.href,
          }))
        }
        return [{ label: latestTitleRef.current || latestUrlRef.current || activeUrl, level: 1, href: activeUrl }]
      },
      getCurrentUnitIndex: () => 0,
      getImages: async (scope) => {
        const snap = await fetchSnapshot()
        if (!snap) return []
        const list = scope === 'viewport' ? snap.images.filter((img) => img.visible !== false) : snap.images
        return list.map((img, index) => ({
          id: `image-${index + 1}`,
          kind: 'image' as const,
          ...(/^(?:https?|file):\/\//i.test(img.src) ? { src: img.src } : {}),
          alt: img.alt,
          loaded: img.loaded,
          visible: img.visible,
        }))
      },
      iterateUnits: async function* () {
        const snap = await fetchSnapshot()
        if (!snap) return
        yield {
          label: snap.title || snap.url || activeUrl,
          flatIndex: 0,
          text: snap.text,
          href: snap.url || activeUrl,
        }
      },
      getUnitByIndex: async (flatIndex) => {
        const snap = await fetchSnapshot()
        if (!snap) return null
        const headings = snap.headings.length > 0 ? snap.headings : latestHeadingsRef.current
        if (headings.length === 0) {
          if (flatIndex !== 0) return null
          return {
            label: snap.title || snap.url || activeUrl,
            flatIndex: 0,
            text: snap.text,
            href: snap.url || activeUrl,
          }
        }
        const target = headings[flatIndex]
        if (!target) return null
        const nextSibling = headings.slice(flatIndex + 1).find((h) => h.level <= target.level)
        const startPos = target.label ? snap.text.indexOf(target.label) : -1
        let sectionText = snap.text
        if (startPos >= 0) {
          const endPos = nextSibling?.label
            ? snap.text.indexOf(nextSibling.label, startPos + target.label.length)
            : -1
          sectionText = endPos > startPos ? snap.text.slice(startPos, endPos).trim() : snap.text.slice(startPos).trim()
        }
        return {
          label: target.label || snap.title || snap.url || activeUrl,
          flatIndex,
          text: sectionText || snap.text,
          href: target.href || snap.url || activeUrl,
        }
      },
    })

    const unregisterSelection = registerSelectionProvider({
      filePath: activeUrl,
      getSelectionText: () => null,
      getSelectionTextAsync: async () => {
        const snap = await fetchSnapshot()
        const text = snap?.selectionText?.trim()
        return text || null
      },
    })

    return () => {
      unregisterContent()
      unregisterSelection()
    }
  }, [browserState.url, pageUrl])

  const handleCommand = async (action: WebDocBrowserCommand) => {
    const res = await webDocBrowserApi.command(action)
    if (isOk(res)) {
      setBrowserState(res.value)
    } else if (action === 'toggle-devtools') {
      toast.error(res.error.message || '打开开发者工具失败')
    }
  }

  const handleExtract = async () => {
    if (extracting) return
    setExtracting(true)
    try {
      const res = await webDocBrowserApi.extractPage()
      if (!isOk(res)) {
        toast.error(res.error.message || '提取原网页内容失败')
        return
      }
      await onExtractedToReader(res.value)
    } finally {
      setExtracting(false)
    }
  }

  const handleClearSession = async () => {
    if (clearingSession) return
    setClearingSession(true)
    try {
      const res = await webDocBrowserApi.clearSession()
      if (isOk(res)) {
        toast.success('已清除原网页登录态与 Cookie')
        void handleCommand('reload')
      } else {
        toast.error(res.error.message || '清除会话失败')
      }
    } finally {
      setClearingSession(false)
    }
  }

  const hostIndicator = parseHostIndicator(browserState.url || pageUrl)

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="web-doc-browser-mode">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background/80 px-2.5">
        <div className="flex min-w-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-7"
            disabled={!browserState.canGoBack}
            onClick={() => void handleCommand('back')}
            title="后退"
          >
            <ArrowLeft className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-7"
            disabled={!browserState.canGoForward}
            onClick={() => void handleCommand('forward')}
            title="前进"
          >
            <ArrowRight className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-7"
            onClick={() => void handleCommand(browserState.loading ? 'stop' : 'reload')}
            title={browserState.loading ? '停止加载' : '刷新原网页'}
          >
            {browserState.loading ? <X className="size-3.5" /> : <RefreshCw className="size-3.5" />}
          </Button>
          {hostIndicator && (
            <span
              className={
                hostIndicator.kind === 'insecure-http'
                  ? 'ml-1 inline-flex max-w-[200px] shrink-0 items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400'
                  : 'ml-1 inline-flex max-w-[200px] shrink-0 items-center gap-1 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground'
              }
              title={hostIndicator.tooltip}
              data-testid="web-doc-browser-host-badge"
            >
              {hostIndicator.kind === 'https' ? (
                <Lock className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : hostIndicator.kind === 'insecure-http' ? (
                <AlertTriangle className="size-3 shrink-0" />
              ) : (
                <Globe className="size-3 shrink-0" />
              )}
              <span className="truncate">{hostIndicator.host}</span>
            </span>
          )}
          <span className="ml-1 min-w-0 truncate text-xs text-muted-foreground">
            {browserState.loading
              ? '正在加载原网页…'
              : browserState.title || '原网页模式（完成验证或登录后可提取到阅读器）'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {hostIndicator?.kind === 'local-http' && (
            <Button
              type="button"
              variant={browserState.devToolsOpen ? 'secondary' : 'ghost'}
              size="icon-sm"
              className="size-7"
              data-testid="web-doc-browser-devtools-toggle"
              onClick={() => void handleCommand('toggle-devtools')}
              title={browserState.devToolsOpen ? '关闭开发者工具（本地站点）' : '打开开发者工具（本地站点）'}
              aria-label={browserState.devToolsOpen ? '关闭开发者工具' : '打开开发者工具'}
              aria-pressed={Boolean(browserState.devToolsOpen)}
            >
              <Bug className="size-3.5" />
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            className="h-7 gap-1.5 px-2.5 text-xs"
            disabled={extracting || Boolean(browserState.loadError)}
            onClick={() => void handleExtract()}
            title="提取当前已渲染页面正文并切回阅读模式（支持批注、主题与朗读）"
          >
            {extracting ? <Loader2 className="size-3.5 animate-spin" /> : <FileText className="size-3.5" />}
            <span>提取到阅读器</span>
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-7"
                title="原网页更多操作"
                aria-label="原网页更多操作"
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void appApi.openExternal(browserState.url || pageUrl)}>
                <ExternalLink className="size-3.5" />
                在系统浏览器中打开
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={clearingSession} onSelect={() => void handleClearSession()}>
                <Trash2 className="size-3.5" />
                清除网页登录态与 Cookie
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div
        ref={hostRef}
        data-reader-viewport
        data-testid="web-doc-browser-viewport"
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-editor"
      >
        {backdropUrl && !isLibraryOpen ? (
          <img
            src={backdropUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
            data-testid="web-doc-browser-backdrop"
            className="pointer-events-none absolute inset-0 h-full w-full select-none object-fill"
          />
        ) : null}
        {browserState.loadError ? (
          <div className="flex max-w-md flex-col items-center gap-3 px-6 text-center">
            <Globe className="size-6 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">{browserState.loadError}</p>
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" variant="secondary" onClick={() => void handleCommand('reload')}>
                重新加载
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => void appApi.openExternal(browserState.url || pageUrl)}
              >
                在系统浏览器打开
              </Button>
            </div>
          </div>
        ) : obscured && !backdropUrl ? (
          <p className="text-xs text-muted-foreground">浮层打开时已暂避原网页视图</p>
        ) : browserState.loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            正在载入原网页视图…
          </div>
        ) : null}
      </div>
    </div>
  )
}
