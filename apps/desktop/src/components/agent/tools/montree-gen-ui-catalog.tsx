import { useState, useSyncExternalStore } from 'react'
import { BookOpen, Check, Copy, FilePlus2, MapPin } from 'lucide-react'
import { resolveGenUiValue, type GenUiCatalog, type GenUiComponentProps } from '@yitom/chat-ui/gen-ui'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { locateDocumentExcerpt } from '@/lib/agent/card-host-bridge'
import { subscribeDocumentTools } from '@/lib/agent/context/document-tool-registry'
import {
  canInsertGenUiToActiveEditor,
  insertMarkdownIntoActiveEditor,
} from '@/lib/agent/gen-ui-persist'
import { useActiveDocumentStore } from '@/stores/active-document-store'

function resolveText(value: unknown, scope: Record<string, unknown>): string {
  const resolved = resolveGenUiValue(value, scope)
  if (typeof resolved === 'string') return resolved.trim()
  if (typeof resolved === 'number' || typeof resolved === 'boolean') return String(resolved)
  return ''
}

/**
 * 宿主扩展组件 `Evidence`：原文摘录 + 章节标牌 + 一键校验并高亮定位当前文档原文。
 */
export function EvidenceGenUiComp({ props, runtime }: GenUiComponentProps) {
  const scope = runtime.resolvedState
  const excerpt = resolveText(props.excerpt ?? props.quote ?? props.text ?? props.content, scope)
  const chapterLabel = resolveText(props.chapterLabel ?? props.chapter ?? props.label, scope)
  const chapterKey = resolveText(props.chapterKey, scope)
  const note = resolveText(props.note ?? props.comment, scope)
  const rawIndex = resolveGenUiValue(props.flatIndex, scope)
  const explicitFlatIndex = typeof rawIndex === 'number' && Number.isInteger(rawIndex) ? rawIndex : undefined
  const [locating, setLocating] = useState(false)

  if (!excerpt) return null

  const handleLocate = () => {
    setLocating(true)
    void (async () => {
      try {
        const outcome = await locateDocumentExcerpt({
          excerpt,
          chapterKey,
          chapterLabel,
          flatIndex: explicitFlatIndex,
        })
        if (!outcome.ok && outcome.message) {
          toast.message(outcome.message)
        }
      } catch (error) {
        toast.message(error instanceof Error ? error.message : '原文定位失败，请重试')
      } finally {
        setLocating(false)
      }
    })()
  }

  return (
    <div
      className="min-w-0 space-y-1.5 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2"
      data-testid="gen-ui-evidence"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex min-w-0 items-center gap-1 text-[10.5px] font-medium text-primary">
          <BookOpen className="size-3 shrink-0" />
          <span className="truncate">{chapterLabel || chapterKey || '原文证据'}</span>
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={locating || runtime.streaming}
          onClick={handleLocate}
          className="h-6 gap-1 px-2 text-[10.5px] text-primary hover:bg-primary/10"
        >
          <MapPin className="size-3" />
          <span>{locating ? '定位中…' : '定位原文'}</span>
        </Button>
      </div>
      <blockquote className="border-l-2 border-primary/45 pl-2.5 text-xs leading-relaxed text-foreground/90 whitespace-pre-wrap break-words">
        {excerpt}
      </blockquote>
      {note ? <p className="text-[11px] leading-snug text-muted-foreground">{note}</p> : null}
    </div>
  )
}

/**
 * 宿主扩展组件 `DocPatchPreview`：文档改写/新增片段预览 + 一键插入当前打开的 Markdown/文本编辑器。
 */
export function DocPatchPreviewGenUiComp({ props, runtime }: GenUiComponentProps) {
  const scope = runtime.resolvedState
  const title = resolveText(props.title, scope)
  const before = resolveText(props.before ?? props.original, scope)
  const after = resolveText(props.after ?? props.content ?? props.text, scope)
  const note = resolveText(props.note ?? props.summary, scope)
  const activeFilePath = useActiveDocumentStore((s) => s.filePath)
  const canInsert = useSyncExternalStore(
    subscribeDocumentTools,
    () => canInsertGenUiToActiveEditor(activeFilePath),
    () => false,
  )
  const [copied, setCopied] = useState(false)
  const [inserted, setInserted] = useState(false)

  if (!after) return null

  const handleCopy = () => {
    void navigator.clipboard?.writeText(after).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }).catch(() => {
      toast.error('复制失败')
    })
  }

  const handleInsert = () => {
    if (!activeFilePath) return
    try {
      const outcome = insertMarkdownIntoActiveEditor(activeFilePath, after)
      setInserted(true)
      toast.success(outcome === 'proposed' ? '已作为审阅建议提交到当前文档' : '已插入到当前文档末尾')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '插入当前文档失败')
    }
  }

  return (
    <div
      className="min-w-0 overflow-hidden rounded-lg border border-border/60 bg-card/70"
      data-testid="gen-ui-doc-patch"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/45 bg-muted/35 px-2.5 py-1.5">
        <span className="truncate text-[11px] font-semibold text-foreground">
          {title || '文档片段预览'}
        </span>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleCopy}
            className="h-6 gap-1 px-2 text-[10.5px]"
          >
            {copied ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
            <span>{copied ? '已复制' : '复制'}</span>
          </Button>
          {canInsert ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={runtime.streaming}
              onClick={handleInsert}
              className="h-6 gap-1 px-2 text-[10.5px]"
            >
              {inserted ? <Check className="size-3 text-emerald-500" /> : <FilePlus2 className="size-3" />}
              <span>{inserted ? '已插入' : '插入文档'}</span>
            </Button>
          ) : null}
        </div>
      </div>
      <div className="space-y-1.5 p-2.5 text-xs">
        {before ? (
          <div className="rounded-md border border-destructive/25 bg-destructive/6 px-2.5 py-1.5 text-[11px] leading-relaxed text-muted-foreground line-through whitespace-pre-wrap break-words">
            {before}
          </div>
        ) : null}
        <div className="rounded-md border border-emerald-500/25 bg-emerald-500/6 px-2.5 py-1.5 text-xs leading-relaxed text-foreground whitespace-pre-wrap break-words">
          {after}
        </div>
        {note ? <p className="text-[10.5px] text-muted-foreground">{note}</p> : null}
      </div>
    </div>
  )
}

/** Montree 宿主注册到 GenUiCard / InlineGenUiCard 的专属扩展组件目录。 */
export const MONTREE_GEN_UI_HOST_CATALOG: GenUiCatalog = {
  Evidence: EvidenceGenUiComp,
  DocPatchPreview: DocPatchPreviewGenUiComp,
}
