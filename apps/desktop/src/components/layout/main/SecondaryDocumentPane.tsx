import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeftRight,
  BookOpen,
  ChevronDown,
  Columns2,
  Eye,
  FilePlus2,
  FileText,
  Image as ImageIcon,
  Loader2,
  PenLine,
  Save,
  X,
} from 'lucide-react'
import {
  getDocumentKind,
  isOk,
  isTextDocumentKind,
  type FileTreeNode,
} from '@montree/contracts'
import { toast } from 'sonner'
import { fileApi } from '@/api/file-api'
import { toHostTextRef, workspaceApi } from '@/api/workspace-api'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { MarkdownEditor } from '@/components/editor/MarkdownEditor'
import { PreviewPane } from '@/components/preview/PreviewPane'
import { PaneErrorBoundary } from '@/components/shared/PaneErrorBoundary'
import { useMarkdownPreview } from '@/hooks/editor/useMarkdownPreview'
import { useAppSettingsStore } from '@/stores/app-settings-store'
import { useWorkspaceIdentity } from '@/stores/workspace-store'
import type { AppTheme } from '@/stores/editor-ui-store'
import { isImagePath } from '@/lib/workspace/image-types'
import { flattenFileTree } from '@/lib/workspace/quick-open'
import { cn } from '@/lib/utils'

const ImageViewer = lazy(() =>
  import('@/components/preview/ImageViewer').then((m) => ({ default: m.ImageViewer })),
)

export interface SecondaryDocumentPaneProps {
  filePath: string | null
  primaryFilePath?: string
  workspaceRoot?: string
  fileTree: FileTreeNode[]
  recentFiles: string[]
  theme: AppTheme
  onSelectSecondaryFile: (path: string) => void
  onOpenInPrimary: (path: string) => void
  onSwapPanes: () => void
  onCreateNote?: () => void
  onClose: () => void
}

function getBaseName(filePath: string): string {
  return filePath.split(/[/\\]/).pop() ?? filePath
}

export function isSecondaryDirectSupportedPath(filePath?: string | null): boolean {
  if (!filePath) return false
  if (isImagePath(filePath)) return true
  return isTextDocumentKind(getDocumentKind(filePath))
}

export function SecondaryDocumentPane({
  filePath,
  primaryFilePath,
  workspaceRoot,
  fileTree,
  recentFiles,
  theme,
  onSelectSecondaryFile,
  onOpenInPrimary,
  onSwapPanes,
  onCreateNote,
  onClose,
}: SecondaryDocumentPaneProps) {
  const { workspaceId } = useWorkspaceIdentity()
  const editorFontSize = useAppSettingsStore((s) => s.editorFontSize)
  const editorTabSize = useAppSettingsStore((s) => s.tabSize)
  const autoSaveEnabled = useAppSettingsStore((s) => s.autoSaveEnabled)
  const autoSaveIntervalMs = useAppSettingsStore((s) => s.autoSaveIntervalMs)

  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [content, setContent] = useState('')
  const [savedContent, setSavedContent] = useState('')
  const [revision, setRevision] = useState<string | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const [mdMode, setMdMode] = useState<'edit' | 'preview'>('edit')

  const isImage = Boolean(filePath && isImagePath(filePath))
  const docKind = filePath ? getDocumentKind(filePath) : 'markdown'
  const isText = Boolean(filePath && !isImage && isTextDocumentKind(docKind))
  const isMarkdown = Boolean(isText && docKind === 'markdown')
  const isUnsupportedDirect = Boolean(filePath && !isImage && !isText)
  const isDirty = isText && content !== savedContent
  const isSameAsPrimary = Boolean(filePath && primaryFilePath && filePath === primaryFilePath)

  const latestRef = useRef({ filePath, content, savedContent, revision, workspaceId, saving, isText })
  latestRef.current = { filePath, content, savedContent, revision, workspaceId, saving, isText }

  useEffect(() => {
    if (!filePath || !isText) {
      setLoading(false)
      setLoadError(null)
      setContent('')
      setSavedContent('')
      setRevision(undefined)
      return
    }
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    void (async () => {
      const hosted = await workspaceApi.readText(toHostTextRef(workspaceId, filePath))
      if (cancelled) return
      if (isOk(hosted)) {
        setContent(hosted.value.content)
        setSavedContent(hosted.value.content)
        setRevision(hosted.value.revision)
        setLoading(false)
        return
      }
      if (hosted.error.code !== 'API_UNAVAILABLE') {
        setLoadError(hosted.error.message || '读取文件失败')
        setLoading(false)
        return
      }
      const fallback = await fileApi.readFile(filePath)
      if (cancelled) return
      if (isOk(fallback)) {
        setContent(fallback.value.content)
        setSavedContent(fallback.value.content)
        setRevision(undefined)
        setLoading(false)
        return
      }
      setLoadError(fallback.error.message || '读取文件失败')
      setLoading(false)
    })()
    return () => {
      cancelled = true
    }
  }, [filePath, isText, workspaceId])

  const handleSave = useCallback(async (silent = false) => {
    const cur = latestRef.current
    if (!cur.filePath || !cur.isText || cur.saving || cur.content === cur.savedContent) return
    setSaving(true)
    try {
      const targetPath = cur.filePath
      const nextContent = cur.content
      const written = await workspaceApi.writeText({
        ...toHostTextRef(cur.workspaceId, targetPath),
        content: nextContent,
        expectedRevision: cur.revision,
      })
      if (isOk(written)) {
        if (latestRef.current.filePath === targetPath) {
          setSavedContent(nextContent)
          setRevision(written.value.revision)
        }
        if (!silent) toast.success(`已保存 ${getBaseName(targetPath)}`)
        return
      }
      if (written.error.code !== 'API_UNAVAILABLE') {
        if (!silent) toast.error(written.error.message || '保存失败')
        return
      }
      const fallback = await fileApi.saveFile({ filePath: targetPath, content: nextContent })
      if (isOk(fallback)) {
        if (latestRef.current.filePath === targetPath) {
          setSavedContent(nextContent)
        }
        if (!silent) toast.success(`已保存 ${getBaseName(targetPath)}`)
      } else if (!silent) {
        toast.error(fallback.error.message || '保存失败')
      }
    } finally {
      setSaving(false)
    }
  }, [])

  useEffect(() => {
    if (!autoSaveEnabled || !isDirty || !isText) return
    const timer = window.setTimeout(() => {
      void handleSave(true)
    }, Math.max(800, autoSaveIntervalMs))
    return () => window.clearTimeout(timer)
  }, [autoSaveEnabled, autoSaveIntervalMs, handleSave, isDirty, isText, content])

  const html = useMarkdownPreview(isMarkdown && mdMode === 'preview' ? content : '', filePath ?? undefined)

  const candidateFiles = useMemo(() => {
    const seen = new Set<string>()
    const list: Array<{ path: string; name: string }> = []
    const push = (p: string) => {
      if (!p || seen.has(p) || !isSecondaryDirectSupportedPath(p)) return
      seen.add(p)
      list.push({ path: p, name: getBaseName(p) })
    }
    for (const recent of recentFiles) push(recent)
    for (const item of flattenFileTree(fileTree, workspaceRoot)) {
      push(item.path)
      if (list.length >= 24) break
    }
    // 优先展示与主屏不同的文档
    return list.sort((a, b) => {
      const aPrimary = a.path === primaryFilePath ? 1 : 0
      const bPrimary = b.path === primaryFilePath ? 1 : 0
      return aPrimary - bPrimary
    })
  }, [fileTree, primaryFilePath, recentFiles, workspaceRoot])

  const displayName = filePath ? getBaseName(filePath) : '选择副屏文档'

  return (
    <section
      data-testid="secondary-document-pane"
      aria-label="副屏文档区"
      className="flex h-full min-h-0 min-w-0 flex-col border-l border-border/60 bg-editor"
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 's') {
          if (isText) {
            event.preventDefault()
            event.stopPropagation()
            void handleSave(false)
          }
        }
      }}
    >
      {/* 副屏紧凑顶栏 */}
      <div className="flex h-[40px] shrink-0 items-center justify-between gap-1.5 border-b border-border/60 bg-background/60 px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
            副屏
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="secondary-pane-file-picker"
                className="flex max-w-[220px] min-w-0 items-center gap-1 rounded px-1.5 py-1 text-xs font-medium text-foreground/90 transition-colors hover:bg-muted/80"
                title={filePath ?? '切换副屏文档'}
              >
                {isImage ? (
                  <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" />
                ) : isUnsupportedDirect ? (
                  <BookOpen className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="truncate">{displayName}</span>
                {isDirty && (
                  <span
                    className="size-1.5 shrink-0 rounded-full bg-amber-500"
                    title="未保存更改"
                  />
                )}
                <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-72 w-64 overflow-y-auto">
              <DropdownMenuLabel className="text-[11px] text-muted-foreground">
                在副屏打开文档
              </DropdownMenuLabel>
              {onCreateNote && (
                <>
                  <DropdownMenuItem onSelect={onCreateNote} className="gap-2 text-xs">
                    <FilePlus2 className="size-3.5" />
                    <span>新建伴读笔记</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              {candidateFiles.length === 0 ? (
                <div className="px-2 py-2 text-xs text-muted-foreground">
                  暂无可选文本或图片文档
                </div>
              ) : (
                candidateFiles.map((item) => (
                  <DropdownMenuItem
                    key={item.path}
                    onSelect={() => onSelectSecondaryFile(item.path)}
                    className={cn(
                      'flex items-center justify-between gap-2 text-xs',
                      item.path === filePath && 'bg-accent/70 font-medium',
                    )}
                  >
                    <span className="truncate">{item.name}</span>
                    {item.path === primaryFilePath && (
                      <span className="shrink-0 text-[10px] text-muted-foreground">主屏</span>
                    )}
                  </DropdownMenuItem>
                ))
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {isText && isDirty && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="size-7 text-amber-500 hover:text-amber-600"
                  aria-label="保存副屏文档"
                  disabled={saving}
                  onClick={() => void handleSave(false)}
                >
                  {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                保存副屏文档 (Ctrl+S)
              </TooltipContent>
            </Tooltip>
          )}

          {isMarkdown && (
            <div className="mr-0.5 flex items-center rounded-md border border-border/60 bg-muted/30 p-0.5">
              <button
                type="button"
                aria-label="副屏编辑模式"
                onClick={() => setMdMode('edit')}
                className={cn(
                  'flex h-5.5 items-center gap-1 rounded px-1.5 text-[11px] transition-colors',
                  mdMode === 'edit'
                    ? 'bg-background text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <PenLine className="size-3" />
                <span>编辑</span>
              </button>
              <button
                type="button"
                aria-label="副屏预览模式"
                onClick={() => setMdMode('preview')}
                className={cn(
                  'flex h-5.5 items-center gap-1 rounded px-1.5 text-[11px] transition-colors',
                  mdMode === 'preview'
                    ? 'bg-background text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Eye className="size-3" />
                <span>预览</span>
              </button>
            </div>
          )}

          {filePath && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="size-7 text-muted-foreground hover:text-foreground"
                  aria-label="主副屏互换"
                  onClick={onSwapPanes}
                >
                  <ArrowLeftRight className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                主副屏互换
              </TooltipContent>
            </Tooltip>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-7 text-muted-foreground hover:text-foreground"
                aria-label="关闭副屏"
                onClick={onClose}
              >
                <X className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              关闭副屏
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      {isSameAsPrimary && isText && (
        <div className="border-b border-amber-500/25 bg-amber-500/10 px-3 py-1 text-[11px] text-amber-600 dark:text-amber-300">
          副屏与主屏打开了同一文档，保存时将直接写入磁盘。
        </div>
      )}

      {/* 副屏正文区 */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {!filePath ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
            <div className="flex size-10 items-center justify-center rounded-xl border border-border/60 bg-muted/40 text-muted-foreground">
              <Columns2 className="size-5" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">双屏对照 · 副屏</p>
              <p className="max-w-xs text-xs text-muted-foreground">
                在左侧文件树右键任意文件点击「在副屏打开」，或从下方快速挑选伴读笔记。
              </p>
            </div>
            {onCreateNote && (
              <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={onCreateNote}>
                <FilePlus2 className="size-3.5" />
                新建伴读笔记
              </Button>
            )}
            {candidateFiles.length > 0 && (
              <div className="w-full max-w-xs space-y-1 text-left">
                <p className="px-1 text-[11px] font-medium text-muted-foreground">快速打开</p>
                <div className="max-h-52 space-y-0.5 overflow-y-auto rounded-lg border border-border/60 bg-background/50 p-1">
                  {candidateFiles.slice(0, 8).map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      onClick={() => onSelectSecondaryFile(item.path)}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground/85 transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{item.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : isUnsupportedDirect ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
            <BookOpen className="size-8 text-muted-foreground/80" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">{displayName}</p>
              <p className="max-w-xs text-xs text-muted-foreground">
                PDF / 电子书 / Office 富文档使用主阅读器渲染，建议放在主屏精读、副屏写笔记。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="default"
                className="gap-1.5 text-xs"
                onClick={() => onOpenInPrimary(filePath)}
              >
                <ArrowLeftRight className="size-3.5" />
                移至主屏阅读
              </Button>
            </div>
          </div>
        ) : isImage ? (
          <PaneErrorBoundary name="副屏图片预览" filePath={filePath}>
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                  正在加载图片…
                </div>
              }
            >
              <ImageViewer filePath={filePath} />
            </Suspense>
          </PaneErrorBoundary>
        ) : loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            <span>正在加载 {displayName}…</span>
          </div>
        ) : loadError ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-xs text-destructive">
            <p>{loadError}</p>
            <Button size="sm" variant="outline" onClick={onClose}>
              关闭副屏
            </Button>
          </div>
        ) : isMarkdown && mdMode === 'preview' ? (
          <PaneErrorBoundary name="副屏预览" filePath={filePath}>
            <PreviewPane
              html={html}
              filePath={filePath}
              theme={theme}
              onOpenLocalFile={(path) => onSelectSecondaryFile(path)}
            />
          </PaneErrorBoundary>
        ) : (
          <PaneErrorBoundary name="副屏编辑器" filePath={filePath}>
            <MarkdownEditor
              value={content}
              filePath={filePath}
              theme={theme}
              fontSize={editorFontSize}
              tabSize={editorTabSize}
              livePreview={isMarkdown}
              onChange={setContent}
            />
          </PaneErrorBoundary>
        )}
      </div>
    </section>
  )
}
