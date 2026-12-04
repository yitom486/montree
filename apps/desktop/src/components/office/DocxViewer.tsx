import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isOk } from '@montree/contracts'
import { fileApi } from '@/api/file-api'
import { queryKeys } from '@/api/query-keys'
import { renderAsync } from 'docx-preview'
import '@/styles/docx-viewer.css'
import { useBinaryDocumentOpen } from '@/hooks/reader/useBinaryDocumentOpen'
import { BinaryDocumentOpenStatus } from '@/components/shared/BinaryDocumentOpenStatus'
import { useEditorUiStore } from '@/stores/editor-ui-store'
import { appApi } from '@/api/app-api'
import { Button } from '@/components/ui/button'
import {
  FileText,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  RefreshCw,
  Sun,
  Moon,
  Coffee,
  ExternalLink,
  AlertCircle,
  Loader2,
  Search,
  ChevronUp,
  ChevronDown,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'
import { WordDocument } from '@/lib/data/word-document'
import { notifyDocumentTools, registerDocumentTools } from '@/lib/agent/context/document-tool-registry'
import { Input } from '@/components/ui/input'
import { useDocumentReader } from '@/hooks/agent/useDocumentReader'
import {
  activateHtmlFindMatch,
  applyHtmlFind,
  clearHtmlFind,
  officePreviewZoomFromWheel,
  officePreviewZoomStyle,
} from '@/lib/data/office-preview'

interface DocxViewerProps {
  filePath: string
  className?: string
}

export type DocxPaperTheme = 'auto' | 'dark' | 'sepia' | 'print'

export function DocxViewer({ filePath, className }: DocxViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const model = useRef<WordDocument | null>(null)
  const hash = useRef('')
  const queryClient = useQueryClient()
  const appTheme = useEditorUiStore((state) => state.theme)
  const binaryOpen = useBinaryDocumentOpen(filePath, true, { preserveBuffer: true })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [zoom, setZoom] = useState(100)
  const [paperTheme, setPaperTheme] = useState<DocxPaperTheme>('auto')
  const [pageCount, setPageCount] = useState<number | null>(null)
  const [findQuery, setFindQuery] = useState('')
  const [findIndex, setFindIndex] = useState(0)
  const [findCount, setFindCount] = useState(0)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [revision, setRevision] = useState(0)
  const dirty = Boolean(model.current?.dirty)
  useDocumentReader({ filePath, root: () => loading || error || !model.current ? null : containerRef.current,
    units: () => Array.from(containerRef.current?.querySelectorAll('.docx-document-wrapper > section, .docx-document-wrapper > article') ?? [])
      .map((page, i) => ({ label: `第 ${i + 1} 页`, text: (page as HTMLElement).innerText ?? page.textContent ?? '' })) })

  const renderBytes = useCallback(async (bytes: Uint8Array) => {
    if (!containerRef.current) return
    containerRef.current.innerHTML = ''
    const mountNode = document.createElement('div')
    mountNode.className = 'docx-render-host'
    containerRef.current.appendChild(mountNode)
    const copy = bytes.slice()
    await renderAsync(copy.buffer, mountNode, undefined, {
      className: 'docx-document-wrapper',
      inWrapper: true,
      ignoreWidth: false,
      ignoreHeight: false,
      breakPages: true,
      renderChanges: false,
      experimental: true,
    })
    const pages = mountNode.querySelectorAll('.docx-document-wrapper > section, .docx-document-wrapper > article')
    if (mountNode.isConnected) setPageCount(pages.length > 0 ? pages.length : null)
  }, [])

  const update = useCallback(() => {
    setRevision((value) => value + 1)
    notifyDocumentTools()
  }, [])

  const renderCurrent = useCallback(async () => {
    const doc = model.current
    if (!doc || !containerRef.current) return
    setLoading(true)
    setError(null)
    try {
      await renderBytes(doc.serialize())
    } catch (err: unknown) {
      console.error('[DocxViewer] Render failed:', err)
      setError(err instanceof Error ? err.message : 'DOCX 文档解析失败')
    } finally {
      setLoading(false)
    }
  }, [renderBytes])

  const edit = useCallback((args: Record<string, unknown>) => {
    if (!model.current) throw new Error('Word 文档尚未就绪')
    const result = model.current.edit(args)
    update()
    void renderCurrent()
    return result
  }, [renderCurrent, update])

  const save = useCallback(async () => {
    const doc = model.current
    if (!doc) throw new Error('Word 文档尚未就绪')
    const bytes = doc.serialize()
    setSaving(true)
    try {
      const result = await fileApi.saveBinaryDocument({ filePath, data: bytes, expectedHash: hash.current })
      if (!isOk(result)) throw new Error(result.error.message)
      void queryClient.invalidateQueries({ queryKey: queryKeys.readBinary(filePath), exact: true, refetchType: 'none' })
      if (model.current === doc) {
        hash.current = result.value.hash
        doc.markSaved(bytes)
        update()
      }
    } finally {
      setSaving(false)
    }
  }, [filePath, queryClient, update])

  useEffect(() => {
    let cancelled = false
    let dispose: (() => void) | undefined
    model.current = null
    setError(null)
    setLoading(true)
    const opened = binaryOpen.data
    if (binaryOpen.status !== 'ready' || !opened) return
    void (async () => {
      try {
        hash.current = opened.hash ?? ''
        const doc = new WordDocument(filePath, opened.data)
        model.current = doc
        await renderBytes(opened.data)
        if (cancelled) return
        dispose = registerDocumentTools({
          filePath,
          kind: 'docx',
          isDirty: () => doc.dirty,
          read: doc.read,
          edit,
          save,
          undo: () => { doc.undo(); update(); void renderCurrent() },
        })
        setLoading(false)
        update()
      } catch (err: unknown) {
        if (cancelled) return
        console.error('[DocxViewer] Load failed:', err)
        setError(err instanceof Error ? err.message : 'DOCX 文档解析失败')
        setLoading(false)
      }
    })()
    return () => { cancelled = true; dispose?.() }
  }, [filePath, binaryOpen.status, binaryOpen.data, edit, save, renderBytes, renderCurrent, update])

  const fileName = filePath.split(/[/\\]/).pop() ?? filePath

  // 计算最终呈现的纸张主题（默认 auto 跟随 Montree 全局主题）
  const effectiveTheme = paperTheme === 'auto' ? appTheme : paperTheme

  const cyclePaperTheme = () => {
    setPaperTheme((curr) => {
      if (curr === 'auto') return 'dark'
      if (curr === 'dark') return 'sepia'
      if (curr === 'sepia') return 'print'
      return 'auto'
    })
  }

  const handleOpenExternal = async () => {
    if (!filePath) return
    const fileUrl = filePath.startsWith('file://') ? filePath : `file:///${filePath.replace(/\\/g, '/')}`
    await appApi.openExternal(fileUrl)
  }

  // 根据当前生效主题计算高保真护眼滤镜
  const themeFilterClass = useMemo(() => {
    if (effectiveTheme === 'dark') {
      return '[filter:invert(0.88)_hue-rotate(180deg)_contrast(1.1)] [&_img]:[filter:invert(1)_hue-rotate(180deg)]'
    }
    if (effectiveTheme === 'sepia') {
      return '[filter:sepia(0.35)_contrast(0.95)_brightness(0.95)]'
    }
    return ''
  }, [effectiveTheme])

  useEffect(() => {
    const host = scrollerRef.current
    if (!host) return
    const onWheel = (event: WheelEvent): void => {
      if (!(event.ctrlKey || event.metaKey)) return
      event.preventDefault()
      setZoom((value) => officePreviewZoomFromWheel(value, event.deltaY))
    }
    host.addEventListener('wheel', onWheel, { passive: false })
    return () => host.removeEventListener('wheel', onWheel)
  }, [])

  useEffect(() => {
    if (loading || error) {
      setFindCount(0)
      return
    }
    const root = containerRef.current
    const matches = applyHtmlFind(root, findQuery)
    setFindCount(matches.length)
    setFindIndex((index) => matches.length ? Math.min(index, matches.length - 1) : 0)
    if (!findQuery.trim()) clearHtmlFind(root)
  }, [findQuery, loading, error, filePath, revision])

  useEffect(() => {
    if (loading || error || !findCount) return
    activateHtmlFindMatch(containerRef.current, findIndex)
  }, [findIndex, findCount, loading, error, findQuery])

  const getThemeLabel = () => {
    if (paperTheme === 'auto') {
      return `跟随主题 (${effectiveTheme === 'dark' ? '暗黑护眼' : effectiveTheme === 'sepia' ? '麦香暖色' : '纸张白'})`
    }
    if (paperTheme === 'dark') return '暗黑护眼'
    if (paperTheme === 'sepia') return '麦香暖色'
    return '经典打印白'
  }

  return (
    <div data-docx-revision={revision} className={cn('relative flex h-full w-full flex-col bg-transparent text-foreground', className)}>
      {/* 顶部现代化操作条 */}
      <div className="flex flex-wrap items-center justify-between border-b border-border bg-muted/40 px-3 py-2 text-xs backdrop-blur-sm">
        {/* 左侧：文件信息与分页 */}
        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1.5 font-medium text-foreground">
            <FileText className="size-4 text-primary" />
            <span className="max-w-[240px] truncate" title={fileName}>
              {fileName}{dirty ? ' · 未保存' : ''}
            </span>
          </span>
          <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-primary">
            DOCX 视图
          </span>
          {pageCount && (
            <span className="text-[11px] text-muted-foreground">
              共 {pageCount} 页
            </span>
          )}
        </div>

        {/* 右侧：缩放控制、纸张主题、系统打开、刷新 */}
        <div className="flex items-center gap-1.5">
          <div className="flex items-center rounded-md border border-border bg-background p-0.5">
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => setZoom((z) => Math.max(50, z - 10))}
              title="缩小"
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              <ZoomOut className="size-3" />
            </Button>
            <span className="min-w-10 text-center font-mono text-[11px] text-foreground select-none">
              {zoom}%
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => setZoom((z) => Math.min(200, z + 10))}
              title="放大"
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              <ZoomIn className="size-3" />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => setZoom(100)}
              title="恢复 100%"
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              <RotateCcw className="size-3" />
            </Button>
          </div>

          {/* 纸张主题切换 */}
          <Button
            variant="outline"
            size="xs"
            onClick={cyclePaperTheme}
            title="点击切换纸张主题：自动跟随 / 暗黑护眼 / 麦香暖色 / 原版打印白"
            className="h-7 gap-1 text-[11px]"
          >
            {effectiveTheme === 'dark' ? (
              <Moon className="size-3 text-primary" />
            ) : effectiveTheme === 'sepia' ? (
              <Coffee className="size-3 text-amber-500" />
            ) : (
              <Sun className="size-3 text-warning" />
            )}
            <span>{getThemeLabel()}</span>
          </Button>

          <div className="flex items-center gap-1">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1.5 left-2 size-3 text-muted-foreground" />
              <Input
                value={findQuery}
                onChange={(event) => setFindQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    setFindIndex((index) => findCount ? (event.shiftKey ? (index - 1 + findCount) % findCount : (index + 1) % findCount) : 0)
                  }
                }}
                placeholder="查找"
                className="h-7 w-36 pl-6 text-[11px]"
              />
            </div>
            <span className="min-w-10 text-center font-mono text-[10px] text-muted-foreground">
              {findQuery.trim() ? `${findCount ? findIndex + 1 : 0}/${findCount}` : ''}
            </span>
            <Button variant="ghost" size="icon-xs" title="上一个" disabled={!findCount} onClick={() => setFindIndex((index) => findCount ? (index - 1 + findCount) % findCount : 0)} className="size-6">
              <ChevronUp className="size-3" />
            </Button>
            <Button variant="ghost" size="icon-xs" title="下一个" disabled={!findCount} onClick={() => setFindIndex((index) => findCount ? (index + 1) % findCount : 0)} className="size-6">
              <ChevronDown className="size-3" />
            </Button>
          </div>

          <Button
            variant="ghost"
            size="xs"
            disabled={!model.current || loading}
            onClick={() => {
              try {
                model.current!.undo()
                update()
                void renderCurrent()
              } catch (reason) {
                toast.error(reason instanceof Error ? reason.message : String(reason))
              }
            }}
            className="h-7 text-[11px]"
          >
            撤销
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={!dirty || saving || loading}
            onClick={() => void save().then(() => toast.success('Word 文档已保存')).catch((reason: Error) => toast.error(reason.message))}
            className="h-7 text-[11px]"
          >
            {saving ? '保存中…' : '保存'}
          </Button>

          {/* 系统应用打开（无损深度编辑） */}
          <Button
            variant="ghost"
            size="xs"
            onClick={() => void handleOpenExternal()}
            title="在操作系统默认的 Microsoft Word 或 WPS 中打开并无损编辑"
            className="h-7 gap-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            <ExternalLink className="size-3" />
            <span>Word 中编辑</span>
          </Button>

          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => void renderCurrent()}
            title="重新渲染"
            disabled={loading}
            className="size-7 text-muted-foreground hover:text-foreground"
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
          </Button>
        </div>
      </div>

      {/* 核心渲染主区域 */}
      <div ref={scrollerRef} data-reader-surface="true" className="relative flex-1 overflow-auto bg-muted/20 p-4 md:p-8 montree-sheet-scroll">
        {binaryOpen.status !== 'ready' && binaryOpen.status !== 'idle' ? (
          <BinaryDocumentOpenStatus
            label=" Word 文档"
            open={binaryOpen}
            className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background/80 p-6 text-center backdrop-blur-xs"
          />
        ) : loading ? (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background/80 backdrop-blur-xs">
            <Loader2 className="size-6 animate-spin text-primary" />
            <span className="text-xs text-muted-foreground">正在高保真解析 Word 文档排版...</span>
          </div>
        ) : null}

        {error && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <AlertCircle className="size-8 text-destructive" />
            <div className="text-sm font-medium text-destructive">{error}</div>
            <Button variant="outline" size="sm" onClick={() => model.current ? void renderCurrent() : binaryOpen.retry()} className="gap-1.5">
              <RefreshCw className="size-3.5" />
              重试加载
            </Button>
          </div>
        )}

        {/* 文档外层缩放与自适应滤镜容器 */}
        <div
          className="flex min-h-full items-start justify-center"
          style={officePreviewZoomStyle(zoom)}
        >
          <div
            ref={containerRef}
            data-paper-theme={effectiveTheme}
            className={cn('docx-preview-container max-w-full', themeFilterClass)}
          />
        </div>
      </div>
    </div>
  )
}
