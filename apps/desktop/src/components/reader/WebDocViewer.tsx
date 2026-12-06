import { isReaderBlankClick } from '@/lib/reader/reader-blank-click'
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from 'react'
import { ExternalLink, Globe, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useQueryClient } from '@tanstack/react-query'
import { PaneErrorBoundary } from '@/components/shared/PaneErrorBoundary'
import { AnnotationNoteDialog } from '@/components/reader/AnnotationNoteDialog'
import { EpubMarkTooltip } from '@/components/reader/EpubMarkTooltip'
import { ReaderContentShell } from '@/components/reader/ReaderContentShell'
import { ReaderFooterNav } from '@/components/reader/ReaderFooterNav'
import { ReaderToolbarShell } from '@/components/reader/ReaderToolbarShell'
import { ReaderTypographyControls } from '@/components/reader/ReaderTypographyControls'
import { ReadingMarkPopover } from '@/components/reader/ReadingMarkPopover'
import { SelectionToolbar } from '@/components/reader/SelectionToolbar'
import { TranslationCard } from '@/components/reader/TranslationCard'
import { DeepAnswerDialog } from '@/components/reader/DeepAnswerDialog'
import { useReaderSidePanels } from '@/hooks/reader/useReaderSidePanels'
import { useReaderExportMenu } from '@/hooks/reader/useReaderExportMenu'
import { useReadingMarks } from '@/hooks/reader/useReadingMarks'
import { appApi } from '@/api/app-api'
import { fileApi } from '@/api/file-api'
import { buildWebDocMarkdown, sanitizeExportFileName } from '@/lib/reader/web-doc/web-doc-markdown-export'
import { queryKeys } from '@/api/query-keys'
import { useTtsStore } from '@/stores/tts-store'
import type { MarkdownHeading } from '@/lib/editor/markdown-headings'
import type { EditorOutlineState } from '@/components/layout/main/EditorWorkspaceMain'
import { findWebDocFlatIndex, resolveWebChapter, tocFromWebUnits } from '@montree/reader-core'
import { reportAppError } from '@/lib/workspace/report-error'
import { cn } from '@/lib/utils'
import { isOk } from '@montree/contracts'
import { toast } from 'sonner'
import '@/styles/web-doc-viewer.css'
import type { AppTheme } from '@/stores/editor-ui-store'
import { useWebDocNavigation } from '@/components/reader/web-doc/useWebDocNavigation'
import { useWebDocInteractions } from '@/components/reader/web-doc/useWebDocInteractions'
import { useWebDocSession } from '@/components/reader/web-doc/useWebDocSession'

export interface WebDocViewerHandle {
  selectHeading: (heading: MarkdownHeading) => void
}

interface WebDocViewerProps {
  pageUrl: string
  theme: AppTheme
  onOutlineChange?: (state: EditorOutlineState) => void
  /** 透传给内框 docked 侧栏，供 Agent 会话 cwd */
  workspaceRoot?: string
  /** 切入原网页模式（用于 403 / 人机验证 / 登录墙 / SPA 页面） */
  onSwitchToBrowser?: () => void
}

export const WebDocViewer = forwardRef<WebDocViewerHandle, WebDocViewerProps>(
  function WebDocViewer({ pageUrl, theme, onOutlineChange, workspaceRoot, onSwitchToBrowser }, ref) {
    const iframeRef = useRef<HTMLIFrameElement>(null)
    const queryClient = useQueryClient()

    // 1. 导航与大纲能力
    const nav = useWebDocNavigation({
      pageUrl,
      iframeRef,
      onOutlineChange,
    })

    const {
      data,
      isLoading,
      isFetching,
      error,
      refetch,
      documentId,
      documentUrl,
      normalizedPageUrl,
      fileFingerprint,
      units,
      unitsRef,
      displayTitle,
      selectHeading,
      navigateToUrl,
      scrollToWebDocFragment,
      handleWebDocLink,
      goPrevious,
      goNext,
      persistScrollProgress,
      restoreScrollProgress,
      syncActiveHeadingFromScroll,
      tocViews,
      activeTocView,
      onSelectTocView,
    } = nav

    useImperativeHandle(ref, () => ({ selectHeading }), [selectHeading])

    // 2. 阅读标记数据库响应
    const { marks, createMark, updateMark, deleteMark } = useReadingMarks(documentId)
    const marksRef = useRef(marks)
    marksRef.current = marks

    const syncWebMarkOverlaysRef = useRef<(doc: Document, url: string) => void>(() => {})

    // 3. 划选交互与批注弹窗
    const interactions = useWebDocInteractions({
      documentId,
      pageUrl,
      normalizedPageUrl,
      fileFingerprint,
      theme,
      iframeRef,
      marks,
      marksRef,
      units,
      unitsRef,
      createMark,
      updateMark,
      deleteMark,
      syncWebMarkOverlays: (doc, url) => syncWebMarkOverlaysRef.current(doc, url),
      navigateToUrl,
    })

    const {
      selectionSnapshot,
      selectionSnapshotRef,
      setSelectionSnapshot,
      selectionToolbarPos,
      setSelectionToolbarPos,
      noteDialogOpen,
      setNoteDialogOpen,
      editingNoteMark,
      setEditingNoteMark,
      hoveredMark,
      setHoveredMark,
      markTooltipPos,
      setMarkTooltipPos,
      hoveredMarkIdRef,
      pointerOriginRef,
      inspector,
      inspectorRef,
      clearTextSelection,
      dimTextSelection,
      addPageBookmark,
      handleSaveAnnotation,
      handleCreateMarkAt,
      handleDeleteMark,
      selectionActions,
    } = interactions

    // 4. iframe 会话生命周期与系统级注册
    const session = useWebDocSession({
      pageUrl,
      documentId,
      documentUrl,
      normalizedPageUrl,
      fileFingerprint,
      theme,
      data,
      units,
      unitsRef,
      iframeRef,
      marks,
      marksRef,
      inspector,
      inspectorRef,
      noteDialogOpen,
      editingNoteMark,
      selectionSnapshotRef,
      pointerOriginRef,
      hoveredMarkIdRef,
      setSelectionSnapshot,
      setSelectionToolbarPos,
      setHoveredMark,
      setMarkTooltipPos,
      dimTextSelection,
      navigateToUrl,
      scrollToWebDocFragment,
      handleWebDocLink,
      syncActiveHeadingFromScroll,
      persistScrollProgress,
      restoreScrollProgress,
      addPageBookmark,
      handleSaveAnnotation,
      handleCreateMarkAt,
      onDismissTranslation: selectionActions.dismissTranslation,
    })

    syncWebMarkOverlaysRef.current = session.syncWebMarkOverlays

    const { ready, readerDocument, handleSelectMark } = session
    const { tocOpen, toggleToc, closeToc } = useReaderSidePanels()

    useEffect(() => {
      if (error) {
        reportAppError(error)
      }
    }, [error])

    const handleReload = () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.webDocPage(documentUrl) })
      void refetch()
    }

    const handleOpenInBrowser = () => {
      void appApi.openExternal(pageUrl)
    }

    const handleExportMarkdown = async () => {
      if (!data?.content) return
      try {
        const title = data.content.title || displayTitle
        const markdown = buildWebDocMarkdown({
          title,
          baseUrl: pageUrl,
          bodyHtml: data.content.bodyHtml,
        })
        const suggestedName = `${sanitizeExportFileName(title)}.md`
        const result = await fileApi.exportMarkdown({
          content: markdown,
          suggestedName,
          title: '导出在线文档为 Markdown',
        })
        if (isOk(result)) {
          toast.success('已导出为 Markdown 文件', {
            description: result.value.filePath,
          })
        }
      } catch (err: unknown) {
        toast.error(`导出失败: ${err instanceof Error ? err.message : '未知错误'}`)
      }
    }

    const { handleExportNotes, handleExportAnkiCards } = useReaderExportMenu({
      marks,
      filePath: documentId,
      getToc: () => tocFromWebUnits(units),
      getCurrentChapter: (toc) => {
        const currentHits = toc.filter((item) => item.matchKey === normalizedPageUrl)
        return currentHits.reduce(
          (best, item) => ((item.level ?? 0) >= (best.level ?? 0) ? item : best),
          currentHits[0] ?? null,
        )
      },
      resolveChapter: resolveWebChapter,
    })

    const currentUnitId = useMemo(() => {
      const flatIndex = findWebDocFlatIndex(units, pageUrl)
      if (flatIndex >= 0) return units[flatIndex]?.href
      return pageUrl
    }, [pageUrl, units])

    const readerHost = (
      <PaneErrorBoundary name="在线文档" filePath={pageUrl}>
        <div
          className={cn('web-doc-viewer-host relative h-full min-h-0 bg-editor', `theme-${theme}`)}
          data-reader-viewport
          data-reader-surface="true"
          onClick={(event) => {
            if (isReaderBlankClick(event.nativeEvent, event.currentTarget)) selectionActions.dismissTranslation()
          }}
          data-theme={theme}
        >
          {isLoading && !data ? (
            <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              正在加载页面…
            </div>
          ) : null}
          {error && !data ? (
            <div className="absolute inset-0 flex items-center justify-center px-6">
              <div className="flex max-w-md flex-col items-center gap-3 text-center">
                <p className="text-sm font-medium text-foreground">{error.message}</p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  若目标站点开启了人机验证、需要登录或依赖动态脚本渲染，可先切换到原网页模式完成浏览或验证，再一键提取到阅读器。
                </p>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                  {onSwitchToBrowser ? (
                    <Button type="button" size="sm" className="gap-1.5" onClick={onSwitchToBrowser}>
                      <Globe className="size-3.5" />
                      切换到原网页
                    </Button>
                  ) : null}
                  <Button type="button" size="sm" variant="secondary" className="gap-1.5" onClick={handleReload}>
                    <RefreshCw className="size-3.5" />
                    重试
                  </Button>
                  <Button type="button" size="sm" variant="ghost" className="gap-1.5" onClick={handleOpenInBrowser}>
                    <ExternalLink className="size-3.5" />
                    系统浏览器打开
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
          <iframe
            ref={iframeRef}
            title={displayTitle}
            className={cn('h-full w-full', !readerDocument && 'hidden')}
            style={{ colorScheme: theme }}
            sandbox="allow-same-origin allow-scripts"
          />
        </div>
      </PaneErrorBoundary>
    )

    return (
      <div className="flex h-full min-h-0 flex-col">
        <ReaderToolbarShell
          ready={ready}
          tocDisabled={units.length === 0}
          onTocToggle={toggleToc}
          onAddBookmark={() => void addPageBookmark()}
          menuItems={[
            { key: 'reload', label: '重新加载', disabled: isLoading || isFetching, onSelect: handleReload },
            ...(onSwitchToBrowser
              ? [{ key: 'switch-browser', label: '切换到原网页模式', onSelect: onSwitchToBrowser }]
              : []),
            { key: 'open-browser', label: '在浏览器中打开', onSelect: handleOpenInBrowser },
            { key: 'export-markdown', label: '导出为 Markdown', disabled: !ready || !data, onSelect: () => void handleExportMarkdown() },
          ]}
          trailing={
            <>
              <ReaderTypographyControls disabled={!ready} />
              {(isLoading || isFetching) && !data ? (
                <Loader2 className="size-4 animate-spin text-muted-foreground" />
              ) : null}
            </>
          }
        />

        {/* 内框行：正文与目录留在工作区，卡片统一展示在外壳辅助区 */}
        <div className="flex min-h-0 flex-1">
          <ReaderContentShell
            bookTitle={displayTitle}
            footerNav={
              <ReaderFooterNav ready={ready && units.length > 0} onPrevious={goPrevious} onNext={goNext} />
            }
            marks={marks}
            onSelectMark={handleSelectMark}
            onDeleteMark={(mark) => void handleDeleteMark(mark)}
            onExportNotes={handleExportNotes}
            onExportAnkiCards={handleExportAnkiCards}
            marksToc={tocFromWebUnits(units)}
            marksCurrentChapterKey={normalizedPageUrl}
            marksResolveChapter={resolveWebChapter}
            tocOpen={tocOpen}
            units={units}
            currentUnitId={currentUnitId}
            onCloseToc={closeToc}
            onSelectUnit={(unit) => navigateToUrl(unit.href)}
            tocViews={tocViews}
            activeTocView={activeTocView}
            onSelectTocView={onSelectTocView}
          >
            {readerHost}
          </ReaderContentShell>
        </div>

        <EpubMarkTooltip key={pageUrl} disabled={Boolean(inspector.active)} mark={hoveredMark} x={markTooltipPos?.x ?? 0} y={markTooltipPos?.y ?? 0} />

        {inspector.pos && inspector.active ? (
          <ReadingMarkPopover
            mark={inspector.active}
            stack={inspector.stack}
            x={inspector.pos.x}
            y={inspector.pos.y}
            onSelect={inspector.select}
            onDismiss={inspector.close}
            onChangeColor={(color) => {
              void updateMark({ id: inspector.active!.id, color })
            }}
            onEditNote={() => {
              setEditingNoteMark(inspector.active)
              setNoteDialogOpen(true)
              inspector.close()
            }}
            onDelete={() => {
              void handleDeleteMark(inspector.active!).then(() => inspector.close())
            }}
          />
        ) : null}

        {selectionToolbarPos && selectionSnapshot ? (
          <SelectionToolbar
            x={selectionToolbarPos.x}
            y={selectionToolbarPos.y}
            onCopy={selectionActions.handleCopy}
            hasSelectionForCopy={Boolean(selectionSnapshot?.text?.trim())}
            keyEventDocs={iframeRef.current?.contentDocument ? [iframeRef.current.contentDocument] : []}
            onTranslate={selectionActions.translate}
            onAnnotate={selectionActions.handleAnnotate}
            onReadAloud={() => {
              if (selectionSnapshot?.text) {
                void useTtsStore.getState().playFromSnippet(selectionSnapshot.text)
                selectionActions.handleDismiss()
              }
            }}
            onHighlight={selectionActions.handleHighlight}
            onAskAgent={selectionActions.handleAskAgent}
            onAskDeepAnswer={selectionActions.askDeepAnswer}
            deepAnswerPending={selectionActions.deepAnswerPending}
            onGenerateCardPreset={selectionActions.generateAiCard}
            cardPresetPending={selectionActions.aiCardPending}
            onDismiss={selectionActions.handleDismiss}
          />
        ) : null}

        {selectionActions.translation ? (
          <TranslationCard
            translation={selectionActions.translation}
            onClose={selectionActions.dismissTranslation}
          onMove={selectionActions.moveTranslation}
            onRetry={() => void selectionActions.retryTranslation()}
            onCopy={selectionActions.copyTranslation}
            onSave={() => void selectionActions.saveTranslationNote()}
            onAskAgent={selectionActions.askTranslationInAgent}
          />
        ) : null}

        <DeepAnswerDialog
          data={selectionActions.deepAnswer}
          pending={selectionActions.deepAnswerPending}
          onClose={selectionActions.dismissDeepAnswer}
          onRetry={selectionActions.retryDeepAnswer}
          onSaveAsNote={selectionActions.saveDeepAnswerAsNote}
        />

        <AnnotationNoteDialog
          open={noteDialogOpen}
          filePath={documentId}
          fileFingerprint={fileFingerprint}
          aiAssist
          excerpt={editingNoteMark?.excerpt ?? selectionSnapshot?.text}
          initialNote={editingNoteMark?.note ?? ''}
          title={editingNoteMark ? '编辑批注' : '添加批注'}
          onOpenChange={(open) => {
            setNoteDialogOpen(open)
            if (!open) {
              const wasEditing = Boolean(editingNoteMark)
              setEditingNoteMark(null)
              if (!wasEditing) clearTextSelection()
            }
          }}
          onSave={(note) => {
            if (editingNoteMark) {
              void updateMark({
                id: editingNoteMark.id,
                note,
                kind: editingNoteMark.kind === 'highlight' ? 'highlight' : 'note',
              }).then((result) => {
                if (isOk(result)) toast.success(note.trim() ? '已保存批注' : '已清除批注')
              })
              return
            }
            void handleSaveAnnotation(note)
          }}
        />
      </div>
    )
  },
)
