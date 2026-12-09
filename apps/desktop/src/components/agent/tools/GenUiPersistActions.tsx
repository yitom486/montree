import { useEffect, useState, useSyncExternalStore } from 'react'
import { BookmarkPlus, Check, Copy, FilePlus2 } from 'lucide-react'
import type { PresentGenUi } from '@yitom/contracts'
import { toChapterKey, type ReadingAnchor } from '@montree/contracts'
import { normalizeLoadKey } from '@montree/reader-core'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { queryKeys } from '@/api/query-keys'
import { readingMarksApi } from '@/api/reading-marks-api'
import { subscribeDocumentTools } from '@/lib/agent/context/document-tool-registry'
import { buildMarkdownFromGenUi } from '@/lib/agent/gen-ui-markdown'
import {
  canInsertGenUiToActiveEditor,
  canSaveGenUiAsBookCard,
  insertMarkdownIntoActiveEditor,
} from '@/lib/agent/gen-ui-persist'
import { useActiveDocumentStore } from '@/stores/active-document-store'
import { useReaderNavigationStore } from '@/stores/reader-navigation-store'

/** 解析当前阅读章节索引/标题/href，供图解与 GenUI 知识卡片共用的归档锚点构建。 */
export function resolveCurrentBookChapter() {
  const navState = useReaderNavigationStore.getState()
  const currentUnit =
    navState.nav.flatIndex >= 0
      ? navState.units[navState.nav.flatIndex]
      : navState.nav.current
  const chapterLabel = currentUnit?.label || navState.nav.current?.label || '当前章节'
  const rawHref =
    (currentUnit && 'href' in currentUnit && currentUnit.href
      ? currentUnit.href
      : navState.nav.current?.href) || ''
  const chapterKey = rawHref ? toChapterKey(normalizeLoadKey(rawHref)) : undefined
  const chapterIndex = navState.nav.flatIndex >= 0 ? navState.nav.flatIndex : 0
  const chapterRef = chapterKey
    ? {
        key: chapterKey,
        label: chapterLabel,
        index: chapterIndex,
      }
    : null
  return { chapterLabel, rawHref, chapterRef }
}

/** 按当前文档路径格式构建最小回落阅读锚点。 */
export function buildFallbackAnchor(
  filePath: string,
  selectedText?: string,
  chapterHref?: string,
): ReadingAnchor {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.pdf')) {
    return { format: 'pdf', page: 1, selectedText }
  }
  if (lower.endsWith('.mobi') || lower.endsWith('.azw3')) {
    return { format: 'mobi', chapterId: chapterHref || '', selectedText }
  }
  if (lower.startsWith('http://') || lower.startsWith('https://')) {
    return { format: 'web', url: filePath, selectedText }
  }
  return { format: 'epub', cfi: '', href: chapterHref || undefined, selectedText }
}

/**
 * 声明式 GenUI 卡片头部的持久化操作组（复制 Markdown / 插入当前文档 / 存为本书知识卡片）。
 * 工具调用渲染的 `GenUiCard` 与正文内联流式 ` ```gen-ui ` 卡片共用同一组件。
 */
export function GenUiPersistActions({
  result,
  state,
}: {
  result: PresentGenUi
  state?: Record<string, unknown>
}) {
  const queryClient = useQueryClient()
  const activeFilePath = useActiveDocumentStore((s) => s.filePath)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [insertedIds, setInsertedIds] = useState<Set<string>>(() => new Set())
  const [savedIds, setSavedIds] = useState<Set<string>>(() => new Set())

  const canInsertActiveDoc = useSyncExternalStore(
    subscribeDocumentTools,
    () => canInsertGenUiToActiveEditor(activeFilePath),
    () => false,
  )
  const canSaveBookCard = canSaveGenUiAsBookCard(activeFilePath)

  useEffect(() => {
    if (copiedId !== result.id) return
    const timer = window.setTimeout(() => {
      setCopiedId((prev) => (prev === result.id ? null : prev))
    }, 2000)
    return () => window.clearTimeout(timer)
  }, [copiedId, result.id])

  const handleCopy = async (): Promise<void> => {
    const markdown = buildMarkdownFromGenUi(result, state)
    if (!markdown) {
      toast.error('当前卡片暂无可复制的文本内容')
      return
    }
    try {
      await navigator.clipboard.writeText(markdown)
      setCopiedId(result.id)
      toast.success('已复制结构化 Markdown 到剪贴板')
    } catch {
      toast.error('写入剪贴板失败')
    }
  }

  const handleInsert = (): void => {
    if (!activeFilePath) {
      toast.error('未检测到当前打开的文本文档')
      return
    }
    const markdown = buildMarkdownFromGenUi(result, state)
    try {
      const outcome = insertMarkdownIntoActiveEditor(activeFilePath, markdown)
      setInsertedIds((prev) => new Set(prev).add(result.id))
      toast.success(
        outcome === 'proposed'
          ? '已生成文档插入建议，请在编辑器中确认'
          : '已插入当前文档末尾',
      )
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '插入当前文档失败')
    }
  }

  const handleSaveAsKnowledgeCard = async (): Promise<void> => {
    if (!activeFilePath) {
      toast.error('未检测到当前打开的图书文档，无法沉淀知识卡片')
      return
    }
    const markdown = buildMarkdownFromGenUi(result, state)
    if (!markdown) {
      toast.error('当前卡片内容为空，无法存入知识卡片')
      return
    }
    const { chapterLabel, rawHref, chapterRef } = resolveCurrentBookChapter()
    const cardTitle = result.title?.trim() || '交互式知识卡片'
    const excerpt = (result.summary?.trim() || markdown.slice(0, 140)).slice(0, 180)
    const res = await readingMarksApi.create({
      filePath: activeFilePath,
      fileFingerprint: activeFilePath,
      kind: 'note',
      category: 'note',
      title: cardTitle,
      aiSummary: result.summary?.trim() || undefined,
      excerpt,
      chapter: chapterRef,
      anchor: buildFallbackAnchor(activeFilePath, excerpt, rawHref),
      note: markdown,
      tags: ['知识卡片', '生成式UI'],
    })
    if (!res.ok) {
      toast.error(`存入知识卡片失败：${res.error.message}`)
      return
    }
    setSavedIds((prev) => new Set(prev).add(result.id))
    void queryClient.invalidateQueries({ queryKey: queryKeys.readingMarks(activeFilePath) })
    toast.success(`已将「${cardTitle}」存入本书知识卡片（${chapterLabel}）`)
  }

  const copied = copiedId === result.id
  const inserted = insertedIds.has(result.id)
  const saved = savedIds.has(result.id)

  return (
    <div
      className="flex flex-wrap items-center gap-0.5"
      data-testid="gen-ui-persist-actions"
    >
      <Button
        type="button"
        variant="ghost"
        size="xs"
        title="复制结构化 Markdown（含当前交互状态）"
        onClick={() => void handleCopy()}
        className="h-6 cursor-pointer gap-1 px-1.5 text-[11px] font-normal text-muted-foreground hover:bg-muted/60 hover:text-foreground"
      >
        {copied ? <Check className="text-primary" /> : <Copy />}
        <span>{copied ? '已复制' : '复制'}</span>
      </Button>
      {canInsertActiveDoc ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          title="插入当前打开的 Markdown / TXT 文档末尾"
          onClick={handleInsert}
          className="h-6 cursor-pointer gap-1 px-1.5 text-[11px] font-normal text-muted-foreground hover:bg-muted/60 hover:text-foreground"
        >
          {inserted ? <Check className="text-primary" /> : <FilePlus2 />}
          <span>{inserted ? '已插入' : '插入'}</span>
        </Button>
      ) : null}
      {canSaveBookCard ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          title="存为当前图书的知识卡片（含当前交互状态）"
          onClick={() => void handleSaveAsKnowledgeCard()}
          disabled={saved}
          className="h-6 cursor-pointer gap-1 px-1.5 text-[11px] font-normal text-muted-foreground hover:bg-muted/60 hover:text-foreground disabled:cursor-default"
        >
          {saved ? <Check className="text-primary" /> : <BookmarkPlus />}
          <span>{saved ? '已存卡' : '存卡'}</span>
        </Button>
      ) : null}
    </div>
  )
}
