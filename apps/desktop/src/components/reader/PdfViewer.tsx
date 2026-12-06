import { isReaderBlankClick } from '@/lib/reader/reader-blank-click'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Loader2, ScanText, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PaneErrorBoundary } from '@/components/shared/PaneErrorBoundary'
import { AnnotationNoteDialog } from '@/components/reader/AnnotationNoteDialog'
import { EpubMarkTooltip } from '@/components/reader/EpubMarkTooltip'
import { PdfLoadFallback } from '@/components/reader/PdfLoadFallback'
import { PdfPageView } from '@/components/reader/PdfPageView'
import { ReaderContentShell } from '@/components/reader/ReaderContentShell'
import { ReaderFooterNav } from '@/components/reader/ReaderFooterNav'
import { ReaderToolbarShell } from '@/components/reader/ReaderToolbarShell'
import { ReadingMarkPopover } from '@/components/reader/ReadingMarkPopover'
import { SelectionToolbar } from '@/components/reader/SelectionToolbar'
import { TranslationCard } from '@/components/reader/TranslationCard'
import { DeepAnswerDialog } from '@/components/reader/DeepAnswerDialog'
import { useReaderBinary } from '@/hooks/reader/useReaderBinary'
import { BinaryDocumentOpenStatus } from '@/components/shared/BinaryDocumentOpenStatus'
import { useReadingMarkInspector } from '@/hooks/reader/useReadingMarkInspector'
import { useReadingMarks } from '@/hooks/reader/useReadingMarks'
import { usePdfPageOcr } from '@/hooks/reader/usePdfPageOcr'
import { useReaderExportMenu } from '@/hooks/reader/useReaderExportMenu'
import { useTtsStore } from '@/stores/tts-store'
import { buildReadingFileFingerprint } from '@/lib/reader/adapter/reading-file-fingerprint'
import { resolvePdfChapter } from '@montree/reader-core'
import { shouldRenderPdfPage } from '@/lib/reader/pdf/pdf-render'
import { resolvePdfViewerPhase } from '@/lib/reader/pdf/pdf-load-error'
import { TocDocLifecycle } from '@/lib/reader/pdf-ocr/ocr-toc-op'
import type { OcrTocNotice } from '@/lib/reader/pdf-ocr/ocr-toc-notice'
import { PdfOcrBanner } from '@/components/reader/PdfOcrBanner'
import { PdfOcrTocEditor } from '@/components/reader/PdfOcrTocEditor'
import { PdfBookSearch } from '@/components/reader/PdfBookSearch'
import { PdfZoomControls } from '@/components/reader/PdfZoomControls'
import { BodyWatermarkPreviewDialog } from '@/components/reader/BodyWatermarkPreviewDialog'
import { TocAiPolishControl } from '@/components/reader/TocAiPolishControl'
import { useReaderNavigationStore, useReaderNavTitles } from '@/stores/reader-navigation-store'
import { isOk } from '@montree/contracts'
import { toast } from 'sonner'
import type { AppTheme } from '@/stores/editor-ui-store'
import '@/styles/pdf-viewer.css'

import { usePdfDocumentSession } from '@/components/reader/pdf/usePdfDocumentSession'
import { usePdfOcrTocManager } from '@/components/reader/pdf/usePdfOcrTocManager'
import { usePdfRosettaIndex } from '@/components/reader/pdf/usePdfRosettaIndex'
import { usePdfAgentRegistry } from '@/components/reader/pdf/usePdfAgentRegistry'
import { usePdfInteractions } from '@/components/reader/pdf/usePdfInteractions'
import { loadPersistedOcrPageCaches } from '@/lib/reader/pdf-ocr/pdf-ocr-page-hydrate'
import { listPdfOcrPages, getPdfOcrPage } from '@/api/ocr-api'

interface PdfViewerProps {
  filePath: string
  theme: AppTheme
  /** 透传给内框 docked 侧栏，供 Agent 会话 cwd */
  workspaceRoot?: string
}

export function PdfViewer({ filePath, theme, workspaceRoot }: PdfViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const pageAnchorRefs = useRef<Map<number, HTMLDivElement>>(new Map())

  const tocLifecycleRef = useRef<TocDocLifecycle | null>(null)
  if (tocLifecycleRef.current === null) {
    tocLifecycleRef.current = new TocDocLifecycle()
  }

  const binaryOpen = useReaderBinary(filePath)
  const { data, error, isLoading: isBinaryLoading, retry: retryBinary } = binaryOpen
  const fileFingerprint = useMemo(
    () => (data ? buildReadingFileFingerprint(filePath, data.data.byteLength) : ''),
    [data, filePath],
  )

  const [ocrTocNotice, setOcrTocNotice] = useState<OcrTocNotice | null>(null)
  const [tocOpen, setTocOpen] = useState(false)

  // 1. PDF 页面级 OCR
  const pdfDocHolderRef = useRef<any>(null)
  const isImportRunningRef = useRef(false)
  const pdfPageOcr = usePdfPageOcr({
    filePath,
    fileFingerprint,
    pageNum: 1,
    pdfDocRef: pdfDocHolderRef,
    isScannedPdf: false,
    isMixedPdf: false,
    importRunning: false,
    importRunningRef: isImportRunningRef,
    getPageSizePt: useCallback(async (page: number) => {
      const pdf = pdfDocHolderRef.current
      if (!pdf) return null
      try {
        const proxy = await pdf.getPage(page)
        const viewport = proxy.getViewport({ scale: 1 })
        if (!(viewport.width > 0) || !(viewport.height > 0)) return null
        return { width: viewport.width, height: viewport.height }
      } catch {
        return null
      }
    }, []),
  })

  const ocrTocManagerRef = useRef<ReturnType<typeof usePdfOcrTocManager> | null>(null)

  // 2. PDF 文档渲染会话
  const session = usePdfDocumentSession({
    filePath,
    fileFingerprint,
    data,
    readError: error,
    isBinaryLoading,
    containerRef,
    pageAnchorRefs,
    tocLifecycleRef,
    pdfPageOcr,
    setOcrTocNotice,
    onRestoreOcrTocCache: (cache) => ocrTocManagerRef.current?.restoreFromCache(cache),
    isImportRunningRef,
  })

  pdfDocHolderRef.current = session.pdfDoc

  const pdfPhase = resolvePdfViewerPhase({
    isBinaryLoading,
    hasDocument: Boolean(session.pdfDoc),
    loadError: session.loadError,
  })

  const handleRetryPdfLoad = useCallback(() => {
    const shouldRefetchBinary = session.loadError?.kind === 'read' || !data
    session.retryLoad()
    if (shouldRefetchBinary) retryBinary()
  }, [data, retryBinary, session])

  // 3. OCR 目录管理器
  const ocrTocManager = usePdfOcrTocManager({
    filePath,
    fileFingerprint,
    numPages: session.numPages,
    pdfDocRef: session.pdfDocRef,
    outlineUnits: session.outlineUnits,
    outlineSource: session.outlineSource,
    isScannedPdf: session.isScannedPdf,
    isMixedPdf: session.isMixedPdf,
    rosettaImportRunning: isImportRunningRef,
    tocLifecycleRef,
    readPageText: pdfPageOcr.readPageText,
    resetPageOcr: pdfPageOcr.resetPageOcr,
    setOutlineUnits: session.setOutlineUnits,
    setOutlineSource: session.setOutlineSource,
    setOutlineNotice: session.setOutlineNotice,
    setTocOpen,
    ocrTocNotice,
    setOcrTocNotice,
  })
  ocrTocManagerRef.current = ocrTocManager

  // 4. 罗盘索引与更多工具
  const rosetta = usePdfRosettaIndex({
    filePath,
    fileFingerprint,
    numPages: session.numPages,
    pageNum: session.pageNum,
    outlineUnits: session.outlineUnits,
    ocrTocEntries: ocrTocManager.ocrTocEntries,
    tocPageOffset: ocrTocManager.tocPageOffset,
    isScannedPdf: session.isScannedPdf,
    isMixedPdf: session.isMixedPdf,
    outlineSource: session.outlineSource,
    ready: session.ready,
    fitWidth: session.fitWidth,
    setScale: session.setScale,
    handleRecognizePage: pdfPageOcr.handleRecognizePage,
    handleOpenOcrTocEditor: ocrTocManager.handleOpenOcrTocEditor,
    handleClearOcrCache: ocrTocManager.handleClearOcrCache,
    currentPageOcrBusy: pdfPageOcr.currentPageOcrBusy,
    currentPageOcrReady: pdfPageOcr.currentPageOcrReady,
    ocrRecognizedCount: pdfPageOcr.ocrRecognizedCount,
  })
  isImportRunningRef.current = rosetta.rosettaImport.state === 'running'

  // 5. 罗盘导入进度中补水 OCR 页面缓存
  useEffect(() => {
    if (
      !fileFingerprint ||
      rosetta.rosettaImport.state !== 'running' ||
      rosetta.rosettaImport.donePages <= 0
    ) {
      return
    }
    let cancelled = false
    void (async () => {
      const fresh = await loadPersistedOcrPageCaches(fileFingerprint, {
        listPages: async () => {
          const pagesResult = await listPdfOcrPages({ fileFingerprint })
          if (!pagesResult.ok) return []
          return pagesResult.value.filter(
            (page) => !pdfPageOcr.ocrPageCachesRef.current[page]?.words.length,
          )
        },
        getPage: async (pageNumber) => {
          const pageResult = await getPdfOcrPage({ fileFingerprint, page: pageNumber })
          return pageResult.ok ? pageResult.value : null
        },
      })
      if (!cancelled) pdfPageOcr.hydratePageCaches(fresh)
    })()
    return () => {
      cancelled = true
    }
  }, [
    fileFingerprint,
    pdfPageOcr.hydratePageCaches,
    pdfPageOcr.ocrPageCachesRef,
    rosetta.rosettaImport.donePages,
    rosetta.rosettaImport.state,
  ])

  // 6. Agent 侧栏上下文与结构化阅读注册
  usePdfAgentRegistry({
    filePath,
    fileFingerprint,
    numPages: session.numPages,
    pageNumRef: session.pageNumRef,
    pdfDocRef: session.pdfDocRef,
    isScannedPdf: session.isScannedPdf,
    isMixedPdf: session.isMixedPdf,
    data,
    rosettaImport: rosetta.rosettaImport,
    readPageText: pdfPageOcr.readPageText,
  })

  // 4. 阅读标注与批注
  const { marks, createMark, updateMark, deleteMark } = useReadingMarks(filePath)
  const inspector = useReadingMarkInspector(marks)

  const interactions = usePdfInteractions({
    filePath,
    fileFingerprint,
    numPages: session.numPages,
    pageNum: session.pageNum,
    pageNumRef: session.pageNumRef,
    pdfDocRef: session.pdfDocRef,
    pageAnchorRefs,
    marks,
    marksToc: session.marksToc,
    outlineUnits: session.outlineUnits,
    inspector,
    createMark,
    updateMark,
    deleteMark,
    jumpToPage: session.jumpToPage,
    goToFlatIndex: session.goToFlatIndex,
    runPageOcr: pdfPageOcr.runPageOcr,
    ocrPageCachesRef: pdfPageOcr.ocrPageCachesRef,
  })

  const {
    selectionSnapshot,
    selectionToolbarPos,
    noteDialogOpen,
    setNoteDialogOpen,
    editingNoteMark,
    setEditingNoteMark,
    hoveredMark,
    markTooltipPos,
    pointerOriginRef,
    clearTextSelection,
    handlePageMouseUp,
    addPageBookmark,
    handleSaveAnnotation,
    selectionActions,
    handleSelectMark,
    handleDeleteMark,
    handlePdfMarkHoverMove,
    handlePdfMarkHoverLeave,
  } = interactions

  const { currentUnitId } = useReaderNavTitles()
  const nav = useReaderNavigationStore((state) => state.nav)

  const { handleExportNotes, handleExportAnkiCards } = useReaderExportMenu({
    marks,
    filePath,
    getToc: () => session.marksToc,
    getCurrentChapter: () => session.currentPdfChapter,
    resolveChapter: resolvePdfChapter,
  })

  const estimatedPageHeight = Math.max(120, session.scaledPageSize.height)
  const estimatedPageWidth = Math.max(120, session.scaledPageSize.width)

  const [visualScale, setVisualScale] = useState(session.scale)
  const visualScaleRef = useRef(session.scale)
  visualScaleRef.current = visualScale
  const zoomCommitTimerRef = useRef<number | null>(null)

  const clearZoomCommitTimer = useCallback(() => {
    if (zoomCommitTimerRef.current !== null) {
      window.clearTimeout(zoomCommitTimerRef.current)
      zoomCommitTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    if (zoomCommitTimerRef.current === null) {
      setVisualScale(session.scale)
    }
  }, [session.scale])

  useEffect(() => clearZoomCommitTimer, [clearZoomCommitTimer])

  const updatePdfZoom = useCallback(
    (nextOrUpdater: number | ((prev: number) => number), delayMs = 160) => {
      const clampScale = (value: number) => Math.min(3.0, Math.max(0.5, Number(value.toFixed(3))))
      const current = visualScaleRef.current
      const rawNext = typeof nextOrUpdater === 'function' ? nextOrUpdater(current) : nextOrUpdater
      const next = clampScale(rawNext)
      visualScaleRef.current = next
      setVisualScale(next)

      clearZoomCommitTimer()
      if (delayMs <= 0) {
        session.setScale(Number(next.toFixed(2)))
        return
      }
      zoomCommitTimerRef.current = window.setTimeout(() => {
        zoomCommitTimerRef.current = null
        session.setScale(Number(visualScaleRef.current.toFixed(2)))
      }, delayMs)
    },
    [clearZoomCommitTimer, session.setScale],
  )

  const handleFitWidth = useCallback(() => {
    clearZoomCommitTimer()
    session.fitWidth()
  }, [clearZoomCommitTimer, session.fitWidth])

  // 支持 Ctrl + 鼠标滚轮在 PDF 视口内 GPU 平滑缩放 + 防抖重绘
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const factor = Math.min(1.25, Math.max(0.8, Math.exp(-e.deltaY * 0.002)))
      updatePdfZoom((prev) => prev * factor, 160)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', onWheel)
    }
  }, [containerRef, updatePdfZoom])

  // 支持快捷键 (Ctrl + =/-/0，无需 Shift)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((!e.ctrlKey && !e.metaKey) || e.altKey) return
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return

      const code = e.code
      if (code === 'Equal' || code === 'NumpadAdd' || e.key === '=' || e.key === '+') {
        e.preventDefault()
        updatePdfZoom((prev) => prev + 0.15, 160)
      } else if (code === 'Minus' || code === 'NumpadSubtract' || e.key === '-' || e.key === '_') {
        e.preventDefault()
        updatePdfZoom((prev) => prev - 0.15, 160)
      } else if (code === 'Digit0' || code === 'Numpad0' || e.key === '0') {
        e.preventDefault()
        handleFitWidth()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [handleFitWidth, updatePdfZoom])

  return (
    <div className="flex h-full min-h-0 flex-col">
      {ocrTocManager.showOcrBanner ? (
        <PdfOcrBanner
          mode={
            ocrTocManager.ocrRecognizing
              ? 'recognizing'
              : ocrTocManager.ocrTocEditorOpen
                ? 're-recognize-toc'
                : session.isScannedPdf
                  ? 'scanned-no-outline'
                  : 'mixed-no-outline'
          }
          tocPageFrom={ocrTocManager.tocPageFrom}
          tocPageTo={ocrTocManager.tocPageTo}
          tocPageOffset={ocrTocManager.tocPageOffset}
          onTocPageFromChange={ocrTocManager.handleTocPageFromChange}
          onTocPageToChange={ocrTocManager.handleTocPageToChange}
          onTocPageOffsetChange={ocrTocManager.setTocPageOffset}
          onSuggestOffset={() => void ocrTocManager.handleSuggestOffset()}
          suggestingOffset={ocrTocManager.suggestingOffset}
          onDetectTocPages={() => void ocrTocManager.handleDetectTocPages()}
          detectingTocPages={ocrTocManager.tocDetecting}
          busy={ocrTocManager.ocrTocBusy}
          detectFeedback={ocrTocManager.tocDetectFeedback}
          onSelectDetectCandidate={ocrTocManager.handleSelectDetectCandidate}
          onRecognize={() => void ocrTocManager.handleRecognizeToc()}
          onDismiss={() => {
            ocrTocManager.setOcrTocEditorOpen(false)
            ocrTocManager.setOcrBannerDismissed(true)
          }}
          entryCount={session.outlineSource === 'ocr' ? session.outlineUnits.length : undefined}
          extraActions={
            ocrTocManager.placedOcrTocNotice.bannerExtra ? (
              <span className="text-xs text-amber-900/80 dark:text-amber-100/80">
                {ocrTocManager.placedOcrTocNotice.bannerExtra}
              </span>
            ) : undefined
          }
        />
      ) : null}

      {ocrTocManager.placedOcrTocNotice.statusBar ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-950 dark:text-amber-100">
          <ScanText className="size-3.5 shrink-0 opacity-80" aria-hidden />
          <span className="min-w-0 flex-1">{ocrTocManager.placedOcrTocNotice.statusBar.message}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 text-xs"
            onClick={() => ocrTocManager.handleOpenOcrTocEditor()}
          >
            校正目录
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 text-xs"
            disabled={ocrTocManager.ocrTocBusy || rosetta.rosettaImport.state === 'running'}
            onClick={() => void ocrTocManager.handleRecognizeToc()}
          >
            重新识别
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="shrink-0"
            aria-label="关闭提示"
            onClick={() => setOcrTocNotice(null)}
          >
            <X />
          </Button>
        </div>
      ) : null}

      {session.outlineSource === 'embedded' &&
      ocrTocManager.ocrTocAvailable &&
      !ocrTocManager.bookmarkSlimDismissed &&
      !ocrTocManager.showOcrBanner ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-border/50 px-4 py-1.5 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">正在使用 PDF 自带书签，可改为识别印刷目录（保存后以自建目录为准）</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 text-xs"
            disabled={ocrTocManager.ocrTocBusy || rosetta.rosettaImport.state === 'running'}
            onClick={() => ocrTocManager.setOcrTocEditorOpen(true)}
          >
            识别印刷目录
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="shrink-0"
            aria-label="关闭提示"
            onClick={() => ocrTocManager.setBookmarkSlimDismissed(true)}
          >
            <X />
          </Button>
        </div>
      ) : null}

      <ReaderToolbarShell
        ready={session.ready}
        tocDisabled={!session.hasChapterToc}
        menuItems={rosetta.moreMenuItems}
        readAloudDisabled={session.isScannedPdf}
        readAloudDisabledReason="当前文档为图片扫描件，暂不支持语音朗读"
        onTocToggle={() => {
          setTocOpen((value) => !value)
        }}
        onAddBookmark={() => void addPageBookmark()}
        center={
          <div className="flex items-center gap-1.5">
            <div className="flex items-center">
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-7 rounded-md text-muted-foreground hover:text-foreground"
                disabled={session.pageNum <= 1}
                onClick={session.goPrev}
                title="上一页"
                aria-label="上一页"
              >
                <ChevronLeft className="size-4" />
              </Button>
              <span className="min-w-16 text-center font-mono text-xs font-medium tabular-nums text-muted-foreground">
                {session.numPages > 0 ? `${session.pageNum} / ${session.numPages}` : '—'}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-7 rounded-md text-muted-foreground hover:text-foreground"
                disabled={session.pageNum >= session.numPages}
                onClick={session.goNext}
                title="下一页"
                aria-label="下一页"
              >
                <ChevronRight className="size-4" />
              </Button>
            </div>

            <div className="h-3.5 w-px bg-border/40" />

            <PdfZoomControls
              scale={visualScale}
              setScale={updatePdfZoom}
              fitWidth={handleFitWidth}
              disabled={!session.ready}
            />
          </div>
        }
        trailing={
          <>
            {rosetta.rosettaExtraAction}
            {fileFingerprint ? (
              <PdfBookSearch
                fingerprint={fileFingerprint}
                indexed={Boolean(rosetta.rosettaImport.info)}
                onJumpToPage={(page) => session.jumpToPage(page)}
              />
            ) : null}
            {isBinaryLoading ? (
              <Loader2 className="size-4 animate-spin text-muted-foreground" />
            ) : session.isScannedPdf ? (
              <span className="text-xs text-muted-foreground">
                {pdfPageOcr.currentPageOcrBusy
                  ? `识别中… · ${pdfPageOcr.ocrRecognizedCount}/${session.numPages}`
                  : pdfPageOcr.currentPageOcrReady
                    ? `已识别 ${pdfPageOcr.ocrRecognizedCount}/${session.numPages}`
                    : `本页未识别 · ${pdfPageOcr.ocrRecognizedCount}/${session.numPages}`}
              </span>
            ) : null}
          </>
        }
      />

      {/* 内框行：正文与 AI 侧栏 */}
      <div className="flex min-h-0 flex-1">
        <ReaderContentShell
          filePath={filePath}
          readingFraction={session.numPages > 1 ? (session.pageNum - 1) / (session.numPages - 1) : 0}
          footerNav={
            <ReaderFooterNav
              ready={session.ready}
              onPrevious={() => nav.previousIndex >= 0 && session.goToFlatIndex(nav.previousIndex)}
              onNext={() => nav.nextIndex >= 0 && session.goToFlatIndex(nav.nextIndex)}
            />
          }
          marks={marks}
          onSelectMark={handleSelectMark}
          onDeleteMark={(mark) => void handleDeleteMark(mark)}
          onExportNotes={handleExportNotes}
          onExportAnkiCards={handleExportAnkiCards}
          marksToc={session.marksToc}
          marksCurrentChapterKey={session.currentPdfChapter.matchKey ?? session.currentPdfChapter.key}
          marksResolveChapter={resolvePdfChapter}
          tocOpen={tocOpen}
          units={session.outlineUnits}
          currentUnitId={currentUnitId ?? String(session.pageNum)}
          onCloseToc={() => setTocOpen(false)}
          onSelectUnit={(unit) => {
            session.goToUnit(unit)
            setTocOpen(false)
          }}
          onEditToc={session.outlineSource === 'ocr' ? ocrTocManager.handleOpenOcrTocEditor : undefined}
          outlineNotice={session.outlineSource === 'ocr' ? undefined : session.outlineNotice}
          tocAside={
            ocrTocManager.ocrTocEditMode && session.outlineSource === 'ocr' ? (
              <PdfOcrTocEditor
                entries={ocrTocManager.ocrTocEntries}
                pageOffset={ocrTocManager.tocPageOffset}
                saving={ocrTocManager.ocrTocSaving}
                busy={ocrTocManager.ocrTocBusy}
                onToggle={() => setTocOpen(false)}
                onSave={(entries) => void ocrTocManager.handleSaveOcrToc(entries)}
                onCancel={() => ocrTocManager.setOcrTocEditMode(false)}
                aiControl={
                  <TocAiPolishControl
                    getOcrText={ocrTocManager.getTocOcrText}
                    getPageImages={ocrTocManager.getTocPageImages}
                    fileFingerprint={fileFingerprint}
                    baselineEntries={ocrTocManager.ocrTocEntries}
                    pageCount={session.numPages}
                    pageOffset={ocrTocManager.tocPageOffset}
                    onApply={(entries) => ocrTocManager.setOcrTocEntries(entries)}
                  />
                }
              />
            ) : undefined
          }
        >
          <div
            ref={containerRef}
            className="h-full min-h-0 overflow-auto bg-editor"
            data-reader-viewport
            data-reader-surface="true"
            onClick={(event) => {
              if (isReaderBlankClick(event.nativeEvent, event.currentTarget)) selectionActions.dismissTranslation()
            }}
            onMouseMove={handlePdfMarkHoverMove}
            onMouseLeave={handlePdfMarkHoverLeave}
          >
            <PaneErrorBoundary name="PDF 阅读" filePath={filePath}>
              {binaryOpen.status !== 'ready' && binaryOpen.status !== 'idle' ? (
                <BinaryDocumentOpenStatus label=" PDF" open={binaryOpen} />
              ) : pdfPhase !== 'ready' ? (
                <PdfLoadFallback
                  phase={pdfPhase}
                  message={session.loadError?.message}
                  onRetry={handleRetryPdfLoad}
                  onSubmitPassword={session.submitPassword}
                />
              ) : (
                <div
                  className="mx-auto flex w-full max-w-full flex-col items-center gap-4 px-4 py-4"
                  style={
                    session.scale > 0 && Math.abs(visualScale / session.scale - 1) > 0.001
                      ? {
                          transform: `scale(${visualScale / session.scale})`,
                          transformOrigin: 'top center',
                          willChange: 'transform',
                        }
                      : undefined
                  }
                >
                  {session.pageNumbers.map((page) => {
                    const active = shouldRenderPdfPage(page, session.pageNum, session.numPages)
                    return (
                      <div
                        key={page}
                        ref={(node) => {
                          if (node) pageAnchorRefs.current.set(page, node)
                          else pageAnchorRefs.current.delete(page)
                        }}
                        className="w-fit max-w-full"
                        style={{
                          minHeight: estimatedPageHeight,
                          minWidth: estimatedPageWidth,
                        }}
                        data-page={page}
                      >
                        {active ? (
                          <PdfPageView
                            pdf={session.pdfDoc!}
                            pageNumber={page}
                            scale={session.scale}
                            theme={theme}
                            marks={marks}
                            ocrPageCache={pdfPageOcr.ocrPageCaches[page] ?? null}
                            onWordLayerMissing={session.handleWordLayerMissing}
                            transientSelection={
                              selectionSnapshot?.page === page ? selectionSnapshot : null
                            }
                            onMouseUp={handlePageMouseUp}
                            onPointerOrigin={(x, y) => {
                              pointerOriginRef.current = { x, y }
                            }}
                          />
                        ) : (
                          <div
                            className="rounded-sm bg-card/85 shadow-md"
                            style={{
                              width: estimatedPageWidth,
                              height: estimatedPageHeight,
                            }}
                            aria-hidden
                          />
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </PaneErrorBoundary>
          </div>
        </ReaderContentShell>
      </div>

      <EpubMarkTooltip key={filePath} disabled={Boolean(inspector.active)} mark={hoveredMark} x={markTooltipPos?.x ?? 0} y={markTooltipPos?.y ?? 0} />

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
        filePath={filePath}
        fileFingerprint={fileFingerprint}
        aiAssist
        excerpt={editingNoteMark?.excerpt ?? selectionSnapshot?.text}
        initialNote={editingNoteMark?.note ?? ''}
        title={editingNoteMark ? '编辑批注' : '添加批注'}
        onOpenChange={(open) => {
          setNoteDialogOpen(open)
          if (!open) {
            setEditingNoteMark(null)
            if (!editingNoteMark) {
              const selection = window.getSelection()
              if (!selection || selection.isCollapsed || !selection.toString().trim()) {
                clearTextSelection()
              }
            }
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
              else toast.error(result.error.message || '更新批注失败')
            })
            return
          }
          void handleSaveAnnotation(note)
            .then(() => {
              setNoteDialogOpen(false)
            })
            .catch((cause) => {
              toast.error(cause instanceof Error ? cause.message : '保存批注失败')
            })
        }}
      />
      <BodyWatermarkPreviewDialog
        open={rosetta.bodyWatermarkPreviewOpen}
        fingerprint={fileFingerprint}
        onOpenChange={rosetta.setBodyWatermarkPreviewOpen}
      />
    </div>
  )
}
