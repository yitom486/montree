import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Code2,
  Columns2,
  Copy,
  ExternalLink,
  Eye,
  Globe,
  Moon,
  RefreshCw,
  Save,
  Sun,
  SunMoon,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { cn } from '@/lib/utils'
import { useDocumentReader } from '@/hooks/agent/useDocumentReader'
import { appApi } from '@/api/app-api'
import { toast } from 'sonner'
import { useEditorUiStore, type AppTheme } from '@/stores/editor-ui-store'
import { DEFAULT_DARK_PRESET, DEFAULT_LIGHT_PRESET, getThemePreset } from '@/lib/editor/theme-presets'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { EditorState, Transaction } from '@codemirror/state'
import {
  EditorView,
  lineNumbers,
  highlightActiveLineGutter,
  highlightActiveLine,
  keymap,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, foldGutter, indentOnInput } from '@codemirror/language'
import { html } from '@codemirror/lang-html'
import { buildThemeExtensions } from '@/lib/editor/codemirror-theme'
import { takeLocalAnchor } from '@/lib/workspace/resolve-local-link'
import { readHtmlReaderContent } from '@/lib/html/reader-content'
import type { TextDocument } from '@/lib/editor/text-document'
import { useEditProposals } from '@/hooks/editor/useEditProposals'
import {
  clearReaderSelection,
  commitReaderSelection,
  registerSelectionProvider,
} from '@/lib/agent/context/reader-selection-registry'
import { htmlPreviewApi } from '@/api/html-preview-api'
import {
  HTML_PREVIEW_BRIDGE_CHANNEL,
  HTML_PREVIEW_FRAME_NAME_PREFIX,
  HTML_PREVIEW_SCHEME,
  type HtmlPreviewFrameMessage,
  type HtmlPreviewHostMessage,
  type HtmlPreviewRegistration,
} from '../../../contracts/html-preview'

export type HtmlViewMode = 'preview' | 'split' | 'source'
export type HtmlPreviewTheme = 'auto' | 'light' | 'dark'

interface HtmlViewerProps {
  filePath: string
  content: string
  onChange?: (newContent: string) => void
  /** 打开文档内的相对本地链接（由工作区统一处理未保存确认/文件切换） */
  onOpenLocalFile?: (path: string, anchor?: string) => void
  isDirty?: boolean
  isSaving?: boolean
  onSave?: () => void
  readOnly?: boolean
  className?: string
  textDocument?: TextDocument
}

interface HtmlSourceEditorProps {
  value: string
  onChange?: (val: string) => void
  readOnly?: boolean
  theme: AppTheme
  textDocument?: TextDocument
}

/** 解析为惰性文档（不执行脚本、不加载资源），并剔除脚本/样式/模板，供阅读正文提取。 */
function parseInertBody(html: string): HTMLElement {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('script, style, template').forEach((element) => element.remove())
  return doc.body
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** CodeMirror 6 驱动的 HTML 源代码高亮编辑器 */
const HtmlSourceEditor = memo(function HtmlSourceEditor({
  value,
  onChange,
  readOnly = false,
  theme,
  textDocument,
}: HtmlSourceEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const isInternalChangeRef = useRef(false)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    if (!containerRef.current) return

    const extensions = [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      history(),
      bracketMatching(),
      foldGutter(),
      indentOnInput(),
      html(),
      keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
      buildThemeExtensions(theme, 13),
      EditorView.editable.of(!readOnly),
      EditorView.updateListener.of((update) => {
        textDocument?.accept(update.state, update.changes)
        if (update.docChanged && !isInternalChangeRef.current && !update.transactions.every((transaction) => transaction.annotation(Transaction.remote))) {
          onChangeRef.current?.(update.state.doc.toString())
        }
      }),
    ]
    const state = textDocument
      ? textDocument.createEditorState({ extensions })
      : EditorState.create({ doc: value, extensions })

    const view = new EditorView({
      state,
      parent: containerRef.current,
    })
    viewRef.current = view
    const detach = textDocument?.attach(view)

    return () => {
      detach?.()
      view.destroy()
      viewRef.current = null
    }
  }, [readOnly, theme, textDocument])

  // 外部值变化时同步回编辑器（例如重新加载、撤销、Agent 编辑）
  useEffect(() => {
    const view = viewRef.current
    if (!view) return

    const currentDoc = view.state.doc.toString()
    if (currentDoc !== value) {
      isInternalChangeRef.current = true
      view.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: value },
        annotations: Transaction.remote.of(true),
      })
      isInternalChangeRef.current = false
    }
  }, [value])

  return (
    <div
      ref={containerRef}
      data-reader-surface="true"
      className="h-full w-full overflow-hidden bg-[var(--editor)] [&_.cm-editor]:h-full [&_.cm-scroller]:h-full"
    />
  )
})

export const HtmlViewer = memo(function HtmlViewer({
  filePath,
  content,
  onChange,
  onOpenLocalFile,
  isDirty = false,
  isSaving = false,
  onSave,
  readOnly = false,
  className,
  textDocument,
}: HtmlViewerProps) {
  const appTheme = useEditorUiStore((state) => state.theme)
  const themePreset = useEditorUiStore((state) => state.themePreset)
  const applyReaderBg = useEditorUiStore(
    (state) => state.background.preset !== 'none' && state.background.applyToReader,
  )
  const [viewMode, setViewMode] = useState<HtmlViewMode>('preview')
  const [previewTheme, setPreviewTheme] = useState<HtmlPreviewTheme>('auto')
  const [zoom, setZoom] = useState(100)
  const [reloadKey, setReloadKey] = useState(0)
  const [isReloading, setIsReloading] = useState(false)
  const onSaveRef = useRef(onSave)
  onSaveRef.current = onSave

  // 收到新的待审 AI 修改建议且处于纯预览模式时，自动切至分屏模式便于同时对照 diff 与预览效果
  const proposals = useEditProposals(textDocument)
  const hasPendingProposals = proposals.some((item) => item.status === 'pending')
  const prevHasPendingRef = useRef(false)
  useEffect(() => {
    if (hasPendingProposals && !prevHasPendingRef.current) {
      setViewMode((mode) => (mode === 'preview' ? 'split' : mode))
    }
    prevHasPendingRef.current = hasPendingProposals
  }, [hasPendingProposals])

  // 预览防抖值（避免在 split 模式打字时频繁全量刷新 iframe）
  // 记录防抖值所属文件：切换文件时立即同步，避免新文件的预览会话先加载旧文件内容（会提前消费跨文件锚点）
  const [debounced, setDebounced] = useState({ filePath, content })
  useEffect(() => {
    if (debounced.filePath !== filePath) {
      setDebounced({ filePath, content })
      return
    }
    const timer = setTimeout(() => {
      setDebounced({ filePath, content })
    }, 200)
    return () => clearTimeout(timer)
  }, [content, filePath, debounced.filePath])
  const debouncedContent = debounced.content

  // 图片、CSS、JS 统一由协议检查授权范围，宿主不再代读并嵌入 Base64。
  const renderedDoc = useMemo(() => {
    const htmlSource = debouncedContent

    if (previewTheme === 'auto') {
      return htmlSource
    }

    const effectivePreset =
      previewTheme === appTheme
        ? themePreset
        : previewTheme === 'dark'
          ? DEFAULT_DARK_PRESET
          : DEFAULT_LIGHT_PRESET
    const palette = getThemePreset(effectivePreset).readerPalette
    const bgRule = applyReaderBg
      ? 'background-color: transparent !important; background-image: none !important;'
      : `background-color: ${palette.bg} !important;`
    const themeStyle = `
<style id="montree-theme-override">
  :root { color-scheme: ${previewTheme}; }
  html, body {
    ${bgRule}
    color: ${palette.text} !important;
  }
  a { color: ${palette.link} !important; }
</style>`

    if (htmlSource.includes('</head>')) {
      return htmlSource.replace('</head>', `${themeStyle}\n</head>`)
    }
    return `${themeStyle}\n${htmlSource}`
  }, [applyReaderBg, appTheme, debouncedContent, previewTheme, themePreset])

  // 预览页在 montree-html:// 独立源中运行，宿主拿不到它的 DOM：缩放/锚点/链接/阅读正文全部经桥接 postMessage。
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const viewModeRef = useRef(viewMode)
  viewModeRef.current = viewMode
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const sourceBody = useMemo(() => parseInertBody(content), [content])
  /** 桥接推来的渲染后正文（隐藏节点已标 hidden、脚本样式已剔除）与视口文本 */
  const snapshotRef = useRef<{ body: HTMLElement; viewport: string } | null>(null)
  const selectionRef = useRef('')

  // 阅读 MCP 以已渲染 DOM 快照为准；源码树只作为预览尚未就绪/源码模式的后备。
  const readerRoot = useCallback((): HTMLElement => {
    const snapshot = viewModeRef.current !== 'source' ? snapshotRef.current : null
    return snapshot && snapshot.body.childNodes.length > 0 ? snapshot.body : sourceBody
  }, [sourceBody])
  const readHtmlContent = useCallback(() => readHtmlReaderContent(readerRoot()), [readerRoot])
  useDocumentReader({
    filePath,
    root: readerRoot,
    text: () => readHtmlContent().text,
    units: () => readHtmlContent().units,
    viewportText: () =>
      (viewModeRef.current !== 'source' ? snapshotRef.current?.viewport : undefined) ?? readHtmlContent().text,
    selectionManaged: true,
  })

  useEffect(() => {
    selectionRef.current = ''
    const dispose = registerSelectionProvider({
      filePath,
      getSelectionText: () => {
        if (viewModeRef.current !== 'source') return selectionRef.current || null
        return textDocument?.selection()?.ranges.map((range) => range.text).join('\n') ?? null
      },
      getSelectionTarget: () => viewModeRef.current === 'source' ? textDocument?.selectionSnapshot() ?? null : null,
    })
    return () => {
      dispose()
      clearReaderSelection()
    }
  }, [filePath, textDocument])

  // 每个文件一个预览会话；主文档由下方推送当前文本（含未保存修改），iframe 以版本号重新加载
  const [preview, setPreview] = useState<(HtmlPreviewRegistration & { filePath: string }) | null>(null)
  const previewRef = useRef(preview)
  previewRef.current = preview?.filePath === filePath ? preview : null
  const [pendingExternal, setPendingExternal] = useState<{ token: string; url: string } | null>(null)
  useEffect(() => {
    let disposed = false
    let token: string | null = null
    setPreview(null)
    setPendingExternal(null)
    snapshotRef.current = null
    htmlPreviewApi
      .register(filePath)
      .then((registration) => {
        if (disposed) {
          void htmlPreviewApi.release(registration.token)
          return
        }
        token = registration.token
        setPreview({ ...registration, filePath })
      })
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : 'HTML 预览初始化失败'))
    return () => {
      disposed = true
      if (token) void htmlPreviewApi.release(token)
    }
  }, [filePath])

  const [frameSrc, setFrameSrc] = useState<{ filePath: string; url: string } | null>(null)
  const frameVersionRef = useRef(0)
  useEffect(() => {
    if (!preview || preview.filePath !== filePath) {
      setFrameSrc(null)
      return
    }
    if (debounced.filePath !== filePath) return
    let cancelled = false
    htmlPreviewApi
      .update(preview.token, renderedDoc)
      .then(() => {
        if (!cancelled) setFrameSrc({ filePath, url: `${preview.url}&v=${++frameVersionRef.current}` })
      })
      .catch((error: unknown) => {
        if (!cancelled) toast.error(error instanceof Error ? error.message : 'HTML 预览刷新失败')
      })
    return () => {
      cancelled = true
    }
  }, [preview, renderedDoc, reloadKey, debounced.filePath, filePath])

  const previewOrigin = preview && preview.filePath === filePath ? HTML_PREVIEW_SCHEME + '://' + new URL(preview.url).host : null
  const postToFrame = useCallback((message: HtmlPreviewHostMessage) => {
    if (previewOrigin) iframeRef.current?.contentWindow?.postMessage(message, previewOrigin)
  }, [previewOrigin])

  const openLink = useCallback(async (href: string) => {
    const current = previewRef.current
    if (!current || (navigator.userActivation && !navigator.userActivation.isActive)) return
    try {
      const link = await htmlPreviewApi.resolveLink(current.token, href)
      if (previewRef.current?.token !== current.token) return
      if (link.type === 'external') {
        // 网页可以伪造消息；只有宿主确认按钮可以打开外部应用。
        setPendingExternal(previous => previous ?? { token: current.token, url: link.url })
      } else if (link.filePath === filePath) {
        if (link.anchor) postToFrame({ channel: HTML_PREVIEW_BRIDGE_CHANNEL, type: 'anchor', id: link.anchor })
      } else if (onOpenLocalFile) onOpenLocalFile(link.filePath, link.anchor)
      else toast.error('当前 HTML 视图无法打开该本地链接')
    } catch (error) {
      if (previewRef.current?.token === current.token) toast.error(error instanceof Error ? error.message : '无法打开链接')
    }
  }, [filePath, onOpenLocalFile, postToFrame])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current?.contentWindow
      if (!frame || event.source !== frame || !previewOrigin || event.origin !== previewOrigin) return
      const data = event.data as Partial<HtmlPreviewFrameMessage> | null
      if (!data || data.channel !== HTML_PREVIEW_BRIDGE_CHANNEL) return
      if (data.type === 'link' && typeof data.href === 'string') {
        if (data.href.length <= 8192) void openLink(data.href)
      } else if (data.type === 'snapshot' && typeof data.html === 'string' && data.html.length <= 4 * 1024 * 1024) {
        snapshotRef.current = {
          body: parseInertBody(data.html),
          viewport: typeof data.viewport === 'string' ? data.viewport : '',
        }
      } else if (data.type === 'viewport' && typeof data.viewport === 'string') {
        if (snapshotRef.current) snapshotRef.current.viewport = data.viewport
      } else if (data.type === 'selection' && typeof data.text === 'string') {
        selectionRef.current = data.text
        if (data.commit && data.text.trim()) commitReaderSelection(filePath, data.text)
      } else if (data.type === 'save') {
        onSaveRef.current?.()
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [filePath, openLink, previewOrigin])

  // 先同步缩放再滚到跨文件跳转带来的锚点，顺序与桥接处理顺序一致
  const handleIframeLoad = useCallback(() => {
    setIsReloading(false)
    postToFrame({ channel: HTML_PREVIEW_BRIDGE_CHANNEL, type: 'zoom', zoom: zoomRef.current })
    const pendingAnchor = takeLocalAnchor(filePath)
    if (pendingAnchor) {
      postToFrame({ channel: HTML_PREVIEW_BRIDGE_CHANNEL, type: 'anchor', id: safeDecode(pendingAnchor) })
    }
  }, [filePath, postToFrame])

  useEffect(() => {
    postToFrame({ channel: HTML_PREVIEW_BRIDGE_CHANNEL, type: 'zoom', zoom })
  }, [zoom, postToFrame])

  const handleRefresh = useCallback(() => {
    setIsReloading(true)
    setReloadKey((k) => k + 1)
  }, [])

  const handleOpenExternal = useCallback(() => {
    if (filePath) {
      void appApi.openExternal(filePath)
      toast.info('已在系统默认浏览器中打开')
    }
  }, [filePath])

  const handleCopySource = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(content)
      toast.success('已复制 HTML 源代码')
    } catch {
      toast.error('复制失败')
    }
  }, [content])

  const fileName = useMemo(() => {
    return filePath.split(/[/\\]/).pop() || 'document.html'
  }, [filePath])

  const renderIframe = () => (
    <div data-reader-surface="true" className="relative h-full w-full overflow-hidden bg-editor">
      {frameSrc?.filePath === filePath && preview?.filePath === filePath ? (
        // allow-same-origin 保留的是预览页自己的 montree-html:// 源（存储、相对资源照常可用），与应用窗口天然跨源
        <iframe
          ref={iframeRef}
          name={HTML_PREVIEW_FRAME_NAME_PREFIX + preview.token}
          title="HTML Preview"
          src={frameSrc.url}
          sandbox="allow-scripts allow-forms allow-same-origin allow-modals"
          className="h-full w-full border-0 bg-transparent"
          style={{ colorScheme: previewTheme === 'auto' ? appTheme : previewTheme }}
          onLoad={handleIframeLoad}
        />
      ) : null}
    </div>
  )

  return (
    <div className={cn('flex h-full min-h-0 flex-1 flex-col overflow-hidden', className)}>
      {/* 顶部工具栏 */}
      <div data-testid="html-viewer-toolbar" className="@container flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-background/80 px-3 backdrop-blur-xs select-none">
        {/* 左侧：文件信息与视图模式切换；窄面板隐藏重复文件名，避免与右侧控制重叠 */}
        <div data-testid="html-viewer-toolbar-left" className="flex min-w-0 flex-1 items-center gap-3">
          <div className="flex min-w-0 items-center gap-2 @max-[38rem]:hidden">
            <Globe className="size-4 text-orange-500 shrink-0" />
            <span className="max-w-[240px] truncate text-xs font-medium text-foreground/90">
              {fileName}
            </span>
          </div>

          <div className="flex shrink-0 items-center rounded-md border border-border/60 bg-muted/40 p-0.5">
            <Button
              type="button"
              variant={viewMode === 'preview' ? 'secondary' : 'ghost'}
              size="xs"
              className={cn(
                'font-normal',
                viewMode === 'preview' && 'bg-background shadow-xs font-medium',
              )}
              onClick={() => setViewMode('preview')}
              title="仅预览模式"
            >
              <Eye className="size-3.5" />
              <span className="@max-[22rem]:hidden">预览</span>
            </Button>
            <Button
              type="button"
              variant={viewMode === 'split' ? 'secondary' : 'ghost'}
              size="xs"
              className={cn(
                'font-normal',
                viewMode === 'split' && 'bg-background shadow-xs font-medium',
              )}
              onClick={() => setViewMode('split')}
              title="分屏对照模式"
            >
              <Columns2 className="size-3.5" />
              <span className="@max-[22rem]:hidden">分屏</span>
            </Button>
            <Button
              type="button"
              variant={viewMode === 'source' ? 'secondary' : 'ghost'}
              size="xs"
              className={cn(
                'font-normal',
                viewMode === 'source' && 'bg-background shadow-xs font-medium',
              )}
              onClick={() => setViewMode('source')}
              title="源代码模式"
            >
              <Code2 className="size-3.5" />
              <span className="@max-[22rem]:hidden">源码</span>
            </Button>
          </div>
        </div>

        {/* 右侧：保存、预览控制、缩放、主题与操作按键 */}
        <div data-testid="html-viewer-toolbar-right" className="flex shrink-0 items-center gap-1.5">
          {onSave && !readOnly ? (
            <Button
              type="button"
              variant={isDirty ? 'default' : 'ghost'}
              size="xs"
              data-testid="html-save-button"
              disabled={!isDirty || isSaving}
              onClick={onSave}
              title={isDirty ? '保存 HTML 更改（Ctrl+S）' : '已保存（Ctrl+S）'}
              className={cn('h-7 gap-1 px-2 text-xs', !isDirty && 'text-muted-foreground')}
            >
              <Save className="size-3.5" />
              <span className="@max-[24rem]:hidden">{isSaving ? '保存中' : isDirty ? '保存' : '已保存'}</span>
            </Button>
          ) : null}
          {viewMode !== 'source' && (
            <>
              {/* 预览主题切换 */}
              <div className="flex items-center rounded-md border border-border/60 bg-muted/40 p-0.5 @max-[30rem]:hidden">
                <Button
                  type="button"
                  variant={previewTheme === 'auto' ? 'secondary' : 'ghost'}
                  size="icon-xs"
                  className={cn(
                    'h-6 w-6',
                    previewTheme === 'auto' && 'bg-background shadow-xs',
                  )}
                  onClick={() => setPreviewTheme('auto')}
                  title="原色模式（保留网页自带样式）"
                >
                  <SunMoon className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  variant={previewTheme === 'light' ? 'secondary' : 'ghost'}
                  size="icon-xs"
                  className={cn(
                    'h-6 w-6',
                    previewTheme === 'light' && 'bg-background shadow-xs',
                  )}
                  onClick={() => setPreviewTheme('light')}
                  title="亮色模式"
                >
                  <Sun className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  variant={previewTheme === 'dark' ? 'secondary' : 'ghost'}
                  size="icon-xs"
                  className={cn(
                    'h-6 w-6',
                    previewTheme === 'dark' && 'bg-background shadow-xs',
                  )}
                  onClick={() => setPreviewTheme('dark')}
                  title="暗色护眼模式"
                >
                  <Moon className="size-3.5" />
                </Button>
              </div>

              {/* 页面缩放控制 */}
              <div className="flex items-center gap-0.5 rounded-md border border-border/60 bg-muted/40 p-0.5 @max-[34rem]:hidden">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="h-6 w-6 text-muted-foreground hover:text-foreground"
                  onClick={() => setZoom((z) => Math.max(50, z - 10))}
                  disabled={zoom <= 50}
                  title="缩小"
                >
                  <ZoomOut className="size-3.5" />
                </Button>
                <button
                  type="button"
                  onClick={() => setZoom(100)}
                  className="h-6 px-1.5 text-[11px] font-mono text-muted-foreground hover:text-foreground"
                  title="重置缩放 100%"
                >
                  {zoom}%
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="h-6 w-6 text-muted-foreground hover:text-foreground"
                  onClick={() => setZoom((z) => Math.min(200, z + 10))}
                  disabled={zoom >= 200}
                  title="放大"
                >
                  <ZoomIn className="size-3.5" />
                </Button>
              </div>

              {/* 重新加载 */}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="h-7 w-7 text-muted-foreground hover:text-foreground"
                onClick={handleRefresh}
                title="重新加载"
              >
                <RefreshCw className={cn('size-3.5', isReloading && 'animate-spin')} />
              </Button>
            </>
          )}

          {/* 复制源码 */}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="h-7 w-7 text-muted-foreground hover:text-foreground"
            onClick={() => void handleCopySource()}
            title="复制 HTML 源码"
          >
            <Copy className="size-3.5" />
          </Button>

          {/* 默认浏览器打开 */}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="h-7 w-7 text-muted-foreground hover:text-foreground"
            onClick={handleOpenExternal}
            title="在系统默认浏览器中打开"
          >
            <ExternalLink className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* 主工作区 */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {viewMode === 'preview' ? (
          renderIframe()
        ) : viewMode === 'source' ? (
          <HtmlSourceEditor
            value={content}
            onChange={onChange}
            readOnly={readOnly}
            theme={appTheme}
            textDocument={textDocument}
          />
        ) : (
          <ResizablePanelGroup orientation="horizontal" className="h-full min-h-0">
            <ResizablePanel defaultSize={50} minSize={25} className="min-w-0">
              <HtmlSourceEditor
                value={content}
                onChange={onChange}
                readOnly={readOnly}
                theme={appTheme}
                textDocument={textDocument}
              />
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel defaultSize={50} minSize={25} className="min-w-0">
              {renderIframe()}
            </ResizablePanel>
          </ResizablePanelGroup>
        )}
      </div>
      <AlertDialog open={Boolean(pendingExternal)} onOpenChange={open => { if (!open) setPendingExternal(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>打开文档中的外部链接？</AlertDialogTitle>
            <AlertDialogDescription className="break-all">{pendingExternal?.url}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              if (pendingExternal && pendingExternal.token === previewRef.current?.token) void appApi.openExternal(pendingExternal.url)
              setPendingExternal(null)
            }}>打开链接</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
})
