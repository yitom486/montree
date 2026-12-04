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

const OVERLAY_SELECTORS = [
  '[data-slot="dialog-content"]',
  '[data-slot="alert-dialog-content"]',
  '[data-slot="dropdown-menu-content"]',
  '[data-slot="dropdown-menu-sub-content"]',
  '[data-slot="popover-content"]',
  '[data-slot="menubar-content"]',
  '[data-slot="menubar-sub-content"]',
  '[data-slot="context-menu-content"]',
  '[data-slot="select-content"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
].join(',')

function hasActiveDomOverlay(): boolean {
  if (typeof document === 'undefined') return false
  if (document.documentElement.dataset.fileDragging === 'true') return true
  return document.querySelector(OVERLAY_SELECTORS) !== null
}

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

  const obscured = isLibraryOpen || floatingAgentOpen || domOverlayOpen
  const obscuredRef = useRef(obscured)
  obscuredRef.current = obscured

  const syncBounds = useCallback(() => {
    const bounds = readHostBounds(hostRef.current)
    const visible = !obscuredRef.current && bounds.width > 0 && bounds.height > 0
    void webDocBrowserApi.setBounds({ bounds, visible })
  }, [])

  // 监测弹窗、下拉菜单、文件拖放蒙层等，自动隐藏原生 WebContentsView 避免遮挡 HTML 浮层
  useEffect(() => {
    const check = () => {
      const next = hasActiveDomOverlay()
      setDomOverlayOpen((prev) => (prev === next ? prev : next))
    }
    check()
    const bodyObserver = new MutationObserver(check)
    bodyObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state'] })
    const htmlObserver = new MutationObserver(check)
    htmlObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-file-dragging'] })
    return () => {
      bodyObserver.disconnect()
      htmlObserver.disconnect()
    }
  }, [])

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
    let active = true
    lastNavigatedUrlRef.current = pageUrl
    latestUrlRef.current = pageUrl
    const bounds = readHostBounds(hostRef.current)
    const visible = !obscuredRef.current && bounds.width > 0 && bounds.height > 0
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
      void webDocBrowserApi.close()
    }
  }, [])

  // 同步宿主容器几何尺寸与显隐（含应用快捷键缩放后的重排通知）
  useEffect(() => {
    syncBounds()
    const el = hostRef.current
    if (!el) return
    let rafId = 0
    const scheduleSyncBounds = () => {
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        rafId = 0
        syncBounds()
      })
    }
    const ro = new ResizeObserver(syncBounds)
    ro.observe(el)
    window.addEventListener('resize', syncBounds)
    window.addEventListener('montree-app-zoom-changed', scheduleSyncBounds)
    scheduleSyncBounds()
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      ro.disconnect()
      window.removeEventListener('resize', syncBounds)
      window.removeEventListener('montree-app-zoom-changed', scheduleSyncBounds)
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
          src: img.src,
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
        if (flatIndex !== 0) return null
        const snap = await fetchSnapshot()
        if (!snap) return null
        return {
          label: snap.title || snap.url || activeUrl,
          flatIndex: 0,
          text: snap.text,
          href: snap.url || activeUrl,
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
        className="relative flex min-h-0 flex-1 items-center justify-center bg-editor"
      >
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
        ) : obscured ? (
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
