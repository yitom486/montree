import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { QueryClientContext } from '@tanstack/react-query'
import { ArrowLeft, LayoutGrid } from 'lucide-react'
import { ChatUiProvider, GenUiCardLazy, type ChatUiContextValue } from '@yitom/chat-ui'
import { appApi } from '@/api/app-api'
import { queryKeys } from '@/api/query-keys'
import { MermaidBlock } from '@/components/markdown/MermaidBlock'
import { Button } from '@/components/ui/button'
import { createMontreeCardHostBridge } from '@/lib/agent/card-host-bridge'
import { getOwnedCardInitialState } from '@/lib/agent/chat-session-authority'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import { useGenUiCanvasStore } from '@/stores/gen-ui-canvas-store'
import { openWebUrlInAppBrowser } from '@/stores/web-doc-store'
import { GenUiPersistActions } from './GenUiPersistActions'
import { MONTREE_GEN_UI_HOST_CATALOG } from './montree-gen-ui-catalog'

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

/**
 * 主工作区宽画布面板（覆盖主文档区，保留右侧 Agent 聊天栏并排实时协作）：
 * - 复用同一 `createMontreeCardHostBridge`（只读 `onCallTool`、宿主动作、`ui-context` 双向状态同步）；
 * - 右侧收到 `montree_patch_ui` 时由 `useGenUiCanvasStore.syncCardResult` 实时原地刷新；
 * - 触发原文定位（`Evidence` / `locate`）或切线程/按 Esc 时自动收起，底层文档保持挂载不丢进度。
 */
export function GenUiCanvasPane() {
  const activeCard = useGenUiCanvasStore((s) => s.activeCard)
  const closeCard = useGenUiCanvasStore((s) => s.closeCard)
  const activeThreadId = useAcpUiStore((s) => s.activeThreadId)
  const prompting = useAcpUiStore((s) => s.prompting)
  const queryClient = useContext(QueryClientContext)

  const [liveState, setLiveState] = useState<Record<string, unknown> | undefined>(() =>
    activeCard ? getOwnedCardInitialState(activeCard.threadId, activeCard.cardId) : undefined,
  )

  const cardId = activeCard?.cardId
  const cardThreadId = activeCard?.threadId ?? ''
  const threadIdRef = useRef(cardThreadId)
  threadIdRef.current = cardThreadId

  useEffect(() => {
    if (!cardId) {
      setLiveState(undefined)
      return
    }
    setLiveState(getOwnedCardInitialState(cardThreadId, cardId))
  }, [cardId, cardThreadId])

  // 切换对话线程时自动收起旧线程的画布，避免跨线程误操作
  useEffect(() => {
    if (!activeCard) return
    if (activeCard.threadId && activeThreadId && activeCard.threadId !== activeThreadId) {
      closeCard()
    }
  }, [activeCard, activeThreadId, closeCard])

  // Esc 收起画布（聚焦输入框或存在更上层 Dialog 时不抢占）
  useEffect(() => {
    if (!activeCard) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (isEditableElement(event.target)) return
      if (document.querySelector('[role="dialog"]')) return
      event.preventDefault()
      closeCard()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeCard, closeCard])

  const handleOpenLink = useCallback((url: string): boolean => {
    if (/^mailto:/i.test(url)) {
      void appApi.openExternal(url)
      return true
    }
    if (/^https?:\/\//i.test(url)) {
      if (openWebUrlInAppBrowser(url)) {
        closeCard()
      } else {
        void appApi.openExternal(url)
      }
      return true
    }
    return false
  }, [closeCard])

  const chatUiValue = useMemo<ChatUiContextValue>(
    () => ({
      onLinkClick: handleOpenLink,
      renderMermaid: (source) => (
        <MermaidBlock
          source={source}
          showToolbar={false}
          className="my-0 rounded-none border-0 bg-transparent shadow-none"
        />
      ),
      genUiCatalog: MONTREE_GEN_UI_HOST_CATALOG,
      cardHostBridge: createMontreeCardHostBridge({
        getThreadId: () => threadIdRef.current,
        onOpenLink: handleOpenLink,
        invalidateReadingMarks: (filePath) =>
          queryClient?.invalidateQueries({ queryKey: queryKeys.readingMarks(filePath) }),
      }),
    }),
    [handleOpenLink, queryClient],
  )

  if (!activeCard) return null

  return (
    <section
      aria-label={`交互画布：${activeCard.result.title}`}
      data-testid="gen-ui-canvas-pane"
      data-canvas-card-id={activeCard.cardId}
      className="absolute inset-0 z-30 flex min-h-0 flex-col bg-background animate-in fade-in duration-150 motion-reduce:animate-none"
    >
      <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border/60 bg-background/95 px-4 backdrop-blur-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <LayoutGrid className="size-3.5" />
          </div>
          <h2 className="truncate text-sm font-semibold tracking-tight text-foreground">
            {activeCard.result.title}
          </h2>
          {activeCard.result.summary ? (
            <span className="hidden truncate text-xs text-muted-foreground md:inline">
              · {activeCard.result.summary}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <GenUiPersistActions result={activeCard.result} state={liveState} />
          <div className="h-4 w-px bg-border/60" aria-hidden="true" />
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={closeCard}
            data-testid="gen-ui-canvas-close"
            className="h-7 cursor-pointer gap-1 px-2.5 text-xs"
            title="返回文档 (Esc)"
          >
            <ArrowLeft className="size-3.5" />
            <span>返回文档</span>
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto w-full max-w-5xl min-w-0">
          <ChatUiProvider value={chatUiValue}>
            <GenUiCardLazy
              strictComputed
              key={activeCard.cardId}
              result={activeCard.result}
              threadId={activeCard.threadId}
              prompting={prompting}
              chrome="bare"
              zoomable={false}
              catalog={MONTREE_GEN_UI_HOST_CATALOG}
              renderMermaid={(source) => (
                <MermaidBlock
                  source={source}
                  showToolbar={false}
                  className="my-0 rounded-none border-0 bg-transparent shadow-none"
                />
              )}
              onSubmit={activeCard.onSubmit}
              onStateChange={(nextState) => setLiveState(nextState)}
            />
          </ChatUiProvider>
        </div>
      </div>
    </section>
  )
}
