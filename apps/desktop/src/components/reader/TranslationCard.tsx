import { memo, useEffect, useMemo, useState } from 'react'
import { ArrowRight, BookmarkPlus, Check, Copy, Loader2, MessageSquarePlus, RefreshCw, X } from 'lucide-react'
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type TextMessagePartProps,
} from '@assistant-ui/react'
import { copyTextToClipboard } from '@montree/reader-core'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { TranslationSurface } from './TranslationSurface'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { ReaderTranslationState } from '@/hooks/reader/useReaderTranslation'
import {
  normalizeTranslationMatchKey,
  splitSourceTextWithHighlights,
  type TranslationFollowUpFocus,
} from '@/lib/reader/translation-highlight'

/**
 * 划词翻译卡：非模态锚定浮层，主译文是唯一视觉重点。
 * 流式文本交给 assistant-ui 的 external store runtime + parts 管线；
 * 卡片外壳不套聊天气泡、Thread Viewport 或 Composer。
 */
function TranslationText({ text, status }: TextMessagePartProps) {
  return (
    <div className="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-foreground">
      {text}
      {status.type === 'running' ? (
        <span className="ml-0.5 inline-block h-3.5 w-px animate-pulse bg-primary align-[-2px]" />
      ) : null}
    </div>
  )
}

function TranslationMessage() {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts components={{ Text: TranslationText }} />
    </MessagePrimitive.Root>
  )
}

const TRANSLATION_MESSAGE_COMPONENTS = { Message: TranslationMessage }

type TranslationMessageItem = {
  id: string
  role: 'assistant'
  content: [{ type: 'text'; text: string }]
}

const convertTranslationMessage = (message: TranslationMessageItem) => message
const noopAsync = async () => {}

const TranslationBody = memo(function TranslationBody({
  text,
  isRunning,
}: {
  text: string
  isRunning: boolean
}) {
  const messages = useMemo<TranslationMessageItem[]>(
    () => [
      {
        id: 'translation',
        role: 'assistant',
        content: [{ type: 'text', text }],
      },
    ],
    [text],
  )
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage: convertTranslationMessage,
    isRunning,
    onNew: noopAsync,
    onCancel: noopAsync,
  })
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.MessageByIndex index={0} components={TRANSLATION_MESSAGE_COMPONENTS} />
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  )
})

export function TranslationCard({
  translation,
  onClose,
  onRetry,
  onCopy,
  onSave,
  onMove,
  onAskAgent,
}: {
  translation: ReaderTranslationState
  onClose: () => void
  onRetry: () => void
  onCopy: () => void
  onSave: () => void
  onMove: (position: { x: number; y: number }) => void
  onAskAgent?: (focusItem?: TranslationFollowUpFocus) => void
}) {
  const [copied, setCopied] = useState(false)
  const [hoveredMatchKey, setHoveredMatchKey] = useState<string | null>(null)
  const [pinnedMatchKey, setPinnedMatchKey] = useState<string | null>(null)
  const [copiedItemKey, setCopiedItemKey] = useState<string | null>(null)

  const activeMatchKey = hoveredMatchKey ?? pinnedMatchKey

  useEffect(() => {
    setHoveredMatchKey(null)
    setPinnedMatchKey(null)
    setCopiedItemKey(null)
  }, [translation.requestId])

  useEffect(() => {
    if (!copiedItemKey) return
    const timer = window.setTimeout(() => {
      setCopiedItemKey(null)
    }, 1200)
    return () => window.clearTimeout(timer)
  }, [copiedItemKey])

  const sourceSegments = useMemo(
    () =>
      splitSourceTextWithHighlights(
        translation.sourceText,
        translation.details?.phrases ?? [],
        translation.details?.terms ?? [],
      ),
    [translation.sourceText, translation.details?.phrases, translation.details?.terms],
  )

  const handleCopy = () => {
    onCopy()
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1200)
  }

  const copyItemText = (key: string, text: string) => {
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) return
      setCopiedItemKey(key)
      toast.success(`已复制「${text}」`)
    })
  }

  const togglePin = (key: string) => {
    setPinnedMatchKey((prev) => (prev === key ? null : key))
  }

  const pending = translation.phase === 'recognizing' || translation.phase === 'preparing' || translation.phase === 'streaming' || translation.phase === 'enriching'

  return (
    <TranslationSurface key={translation.requestId} x={translation.position.x} y={translation.position.y} floatingPosition={translation.floatingPosition} onMove={onMove}>
      <div data-translation-drag tabIndex={0} aria-label="拖动翻译卡，方向键移动" className="flex shrink-0 touch-none cursor-grab select-none items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <span className="flex min-w-0 items-center gap-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
          <span className="shrink-0">译</span>
          <span className="truncate">{translation.details?.sourceLanguage || '自动识别'}</span>
          <ArrowRight className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">{translation.targetLabel}</span>
          {pending ? <Loader2 className="size-3 animate-spin text-primary" /> : null}
        </span>
        <button
          type="button"
          className="rounded-md p-1 text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
          aria-label="关闭翻译"
          onClick={onClose}
        >
          <X className="size-3.5" />
        </button>
      </div>

      <ScrollArea type="always" className="min-h-0 overflow-hidden [&_[data-slot=scroll-area-viewport]]:max-h-[min(26rem,calc(100dvh-7rem))]">
      <div role="region" aria-label="译文与解读" tabIndex={0}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || !['Home', 'End'].includes(event.key)) return
          const viewport = event.currentTarget.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')
          viewport?.scrollTo({ top: event.key === 'Home' ? 0 : viewport.scrollHeight })
          event.preventDefault()
        }}
        className="min-h-0 space-y-2.5 overflow-y-auto px-3 py-2.5 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring">
        <p
          data-testid="translation-source-excerpt"
          className="line-clamp-4 border-l-2 border-border/70 pl-2 text-[11px] leading-relaxed text-muted-foreground"
        >
          {sourceSegments.map((segment, index) => {
            if (!segment.matchKey) {
              return <span key={index}>{segment.text}</span>
            }
            const matchKey = segment.matchKey
            const isMatched = activeMatchKey === matchKey
            return (
              <span
                key={`${matchKey}-${index}`}
                data-translation-match={matchKey}
                data-highlighted={isMatched ? 'true' : undefined}
                onMouseEnter={() => setHoveredMatchKey(matchKey)}
                onMouseLeave={() => setHoveredMatchKey((prev) => (prev === matchKey ? null : prev))}
                onClick={() => togglePin(matchKey)}
                className={cn(
                  'cursor-pointer rounded-sm px-0.5 underline decoration-dotted decoration-primary/45 underline-offset-2 transition-colors',
                  isMatched && 'bg-primary/15 text-foreground decoration-solid decoration-primary',
                )}
              >
                {segment.text}
              </span>
            )
          })}
        </p>

        {translation.phase === 'recognizing' || translation.phase === 'preparing' ? (
          <div role="status" className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin text-primary" />
            {translation.phase === 'recognizing' ? '正在识别选中文字…' : '正在翻译…'}
          </div>
        ) : translation.phase === 'error' ? (
          <p className="whitespace-pre-line py-1 text-xs leading-relaxed text-destructive">{translation.error || '翻译失败，请重试'}</p>
        ) : (
          <TranslationBody
            text={translation.text}
            isRunning={translation.phase === 'streaming'}
          />
        )}
        {translation.phase === 'enriching' ? (
          <p role="status" className="text-xs text-muted-foreground">正在补充词句解读…</p>
        ) : null}
        {translation.details?.phrases.length ? (
          <section aria-label="关键短语" className="border-t border-border/60 pt-2">
            <h3 className="mb-1.5 text-[11px] font-medium tracking-wide text-muted-foreground">关键短语</h3>
            <dl className="space-y-1 text-xs leading-snug">
              {translation.details.phrases.map((item) => {
                const matchKey = normalizeTranslationMatchKey(item.text)
                const isMatched = activeMatchKey === matchKey
                const itemCopyKey = `phrase:${matchKey}`
                return (
                  <div
                    key={item.text}
                    data-translation-item={matchKey}
                    data-highlighted={isMatched ? 'true' : undefined}
                    onMouseEnter={() => setHoveredMatchKey(matchKey)}
                    onMouseLeave={() => setHoveredMatchKey((prev) => (prev === matchKey ? null : prev))}
                    onClick={() => togglePin(matchKey)}
                    className={cn(
                      'group cursor-pointer rounded-md px-2 py-1.5 transition-colors',
                      isMatched
                        ? 'bg-primary/10 ring-1 ring-primary/30'
                        : 'bg-muted/35 hover:bg-muted/65',
                    )}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <dt className="min-w-0 flex-1 font-medium text-foreground">{item.text}</dt>
                      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="size-5 cursor-pointer text-muted-foreground hover:text-foreground"
                          aria-label={`拷贝 ${item.text}`}
                          title="拷贝原文词条"
                          onClick={(event) => {
                            event.stopPropagation()
                            copyItemText(itemCopyKey, item.text)
                          }}
                        >
                          {copiedItemKey === itemCopyKey ? (
                            <Check className="text-primary" />
                          ) : (
                            <Copy />
                          )}
                        </Button>
                        {onAskAgent ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="size-5 cursor-pointer text-muted-foreground hover:text-foreground"
                            aria-label={`深问 ${item.text}`}
                            title="在右侧 AI 伴读中深问"
                            onClick={(event) => {
                              event.stopPropagation()
                              onAskAgent({ text: item.text, meaning: item.meaning, kind: 'phrase' })
                            }}
                          >
                            <MessageSquarePlus />
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    <dd className="mt-0.5 text-muted-foreground">{item.meaning}</dd>
                  </div>
                )
              })}
            </dl>
          </section>
        ) : null}
        {translation.details?.terms.length ? (
          <section aria-label="专有名词" className="border-t border-border/60 pt-2">
            <h3 className="mb-1.5 text-[11px] font-medium tracking-wide text-muted-foreground">专有名词</h3>
            <div className="flex flex-wrap gap-1.5">
              {translation.details.terms.map((item) => {
                const matchKey = normalizeTranslationMatchKey(item.text)
                const isMatched = activeMatchKey === matchKey
                const itemCopyKey = `term:${matchKey}`
                return (
                  <div
                    key={item.text}
                    data-translation-item={matchKey}
                    data-highlighted={isMatched ? 'true' : undefined}
                    onMouseEnter={() => setHoveredMatchKey(matchKey)}
                    onMouseLeave={() => setHoveredMatchKey((prev) => (prev === matchKey ? null : prev))}
                    onClick={() => togglePin(matchKey)}
                    className={cn(
                      'group inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border px-1.5 py-1 text-xs transition-colors',
                      isMatched
                        ? 'border-primary/40 bg-primary/10'
                        : 'border-border/70 bg-muted/30 hover:bg-muted/60',
                    )}
                  >
                    <span className="shrink-0 rounded border border-border/60 bg-background px-1.5 py-0.5 font-mono text-[11px] font-medium leading-none text-foreground">
                      {item.text}
                    </span>
                    <span className="min-w-0 break-words leading-snug text-muted-foreground">{item.meaning}</span>
                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className="size-5 cursor-pointer text-muted-foreground hover:text-foreground"
                        aria-label={`拷贝 ${item.text}`}
                        title="拷贝原文词条"
                        onClick={(event) => {
                          event.stopPropagation()
                          copyItemText(itemCopyKey, item.text)
                        }}
                      >
                        {copiedItemKey === itemCopyKey ? (
                          <Check className="text-primary" />
                        ) : (
                          <Copy />
                        )}
                      </Button>
                      {onAskAgent ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="size-5 cursor-pointer text-muted-foreground hover:text-foreground"
                          aria-label={`深问 ${item.text}`}
                          title="在右侧 AI 伴读中深问"
                          onClick={(event) => {
                            event.stopPropagation()
                            onAskAgent({ text: item.text, meaning: item.meaning, kind: 'term' })
                          }}
                        >
                          <MessageSquarePlus />
                        </Button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        ) : null}
      </div>
      </ScrollArea>
      {translation.saveError ? <p role="alert" className="shrink-0 border-t border-border/60 px-3 py-2 text-xs text-destructive">{translation.saveError}</p> : null}

      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 border-t border-border/60 px-2 py-1.5">
        {translation.canSave ? (
          <Button type="button" size="xs" variant="ghost" className="mr-auto h-7 gap-1 text-xs"
            disabled={translation.phase !== 'done' || translation.saving || translation.saved || !translation.text.trim()}
            onClick={onSave}>
            {translation.saving ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
              : translation.saved ? <Check className="size-3.5 text-primary" /> : <BookmarkPlus className="size-3.5" />}
            {translation.saved ? '已存批注' : translation.saving ? '保存中…' : '存为批注'}
          </Button>
        ) : null}
        {onAskAgent ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="h-7 gap-1 text-xs"
            disabled={pending || !translation.text.trim()}
            onClick={() => onAskAgent()}
          >
            <MessageSquarePlus className="size-3.5" />
            追问
          </Button>
        ) : null}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="h-7 gap-1 text-xs"
          disabled={!translation.text.trim()}
          onClick={handleCopy}
        >
          {copied ? <Check className="size-3.5 text-primary" /> : <Copy className="size-3.5" />}
          {copied ? '已复制' : '复制'}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="h-7 gap-1 text-xs"
          disabled={pending}
          onClick={onRetry}
        >
          <RefreshCw className="size-3.5" />
          重试
        </Button>
      </div>
    </TranslationSurface>
  )
}
