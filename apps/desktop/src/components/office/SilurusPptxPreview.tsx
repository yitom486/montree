import { useCallback, useEffect, useRef, useState } from 'react'
import type { PresentationDocument } from '@/lib/data/presentation-document'
import { SILURUS_LOAD_OPTIONS, describeSilurusLoadError, mapSilurusElementToDocumentId } from '@/lib/data/office-preview'

type PptxEngine = Awaited<ReturnType<typeof import('@silurus/ooxml/pptx').PptxPresentation.load>>

export interface SilurusPptxPreviewProps {
  doc: PresentationDocument
  bytes: Uint8Array
  zoom: number
  single: boolean
  select: (slide: number, id: string, additive: boolean) => void
  onReady?: () => void
  onError?: (message: string) => void
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

function sourceIds(ids: readonly string[]): string[] {
  return [...new Set(ids.map((id) => (id.includes(':') ? id.slice(id.lastIndexOf(':') + 1) : id)))]
}

async function loadPresentation(source: ArrayBuffer): Promise<PptxEngine> {
  const { PptxPresentation } = await import('@silurus/ooxml/pptx')
  try {
    const engine = await PptxPresentation.load(source, { ...SILURUS_LOAD_OPTIONS })
    await engine.waitUntilLayoutComplete()
    return engine
  } catch (error) {
    try {
      const engine = await PptxPresentation.load(source, { ...SILURUS_LOAD_OPTIONS, mode: 'main' })
      await engine.waitUntilLayoutComplete()
      return engine
    } catch {
      throw error
    }
  }
}

function SilurusSlideCanvas({
  engine,
  slide,
  zoom,
  selectedIds,
  documentIds,
  select,
  onFailure,
}: {
  engine: PptxEngine
  slide: number
  zoom: number
  selectedIds: string[]
  documentIds: string[]
  select: SilurusPptxPreviewProps['select']
  onFailure: (reason: unknown) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [rings, setRings] = useState<Array<{ left: string; top: string; width: string; height: string }>>([])

  useEffect(() => {
    const frame = host.current
    const target = canvas.current
    if (!frame || !target) return
    let cancelled = false
    let timer = 0
    const paint = async (): Promise<void> => {
      const cssWidth = frame.clientWidth
      if (cssWidth < 8) return
      await engine.renderSlide(target, slide - 1, { width: cssWidth, dpr: window.devicePixelRatio || 1 })
      if (cancelled) return
      target.style.width = '100%'
      target.style.height = 'auto'
      target.dataset.slidePainted = 'true'
      if (!selectedIds.length) {
        setRings([])
        return
      }
      const bounds = await engine.getElementBoundsByIds(slide - 1, sourceIds(selectedIds))
      if (cancelled) return
      const width = engine.slideWidth || 1
      const height = engine.slideHeight || 1
      setRings(bounds.filter((item) => {
        const id = mapSilurusElementToDocumentId({ shapeId: item.elementId, origin: item.origin }, documentIds)
        return id !== null && selectedIds.includes(id)
      }).map((item) => ({
        left: `${item.bounds.x / width * 100}%`,
        top: `${item.bounds.y / height * 100}%`,
        width: `${item.bounds.width / width * 100}%`,
        height: `${item.bounds.height / height * 100}%`,
      })))
    }
    const paintOrFallback = (): void => {
      void paint().catch((reason) => { if (!cancelled) onFailure(reason) })
    }
    const schedule = (): void => {
      window.clearTimeout(timer)
      timer = window.setTimeout(paintOrFallback, 40)
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(frame)
    paintOrFallback()
    return () => { cancelled = true; window.clearTimeout(timer); observer.disconnect() }
  }, [engine, slide, zoom, selectedIds.join(","), documentIds.join(","), onFailure])

  return (
    <div
      ref={host}
      data-slide-canvas
      className="relative overflow-hidden border bg-white text-black shadow"
      style={{
        aspectRatio: `${engine.slideWidth || 16} / ${engine.slideHeight || 9}`,
        width: `${zoom}%`,
        minWidth: 320,
      }}
    >
      <canvas
        ref={canvas}
        className="block h-auto w-full cursor-pointer"
        onClick={(event) => {
          event.stopPropagation()
          void (async () => {
            const target = canvas.current
            if (!target) return
            const rect = target.getBoundingClientRect()
            if (rect.width <= 0 || rect.height <= 0) return
            const context = await engine.getElementContextAt(slide - 1, {
              x: (event.clientX - rect.left) / rect.width * engine.slideWidth,
              y: (event.clientY - rect.top) / rect.height * engine.slideHeight,
            })
            const id = mapSilurusElementToDocumentId(context, documentIds)
            if (canvas.current === target && id) select(slide, id, event.ctrlKey || event.metaKey)
          })().catch((reason) => { if (canvas.current) onFailure(reason) })
        }}
      />
      {rings.map((ring, index) => (
        <div key={index} className="pointer-events-none absolute ring-2 ring-primary" style={ring} />
      ))}
    </div>
  )
}

export function SilurusPptxPreview({ doc, bytes, zoom, single, select, onReady, onError }: SilurusPptxPreviewProps) {
  const [engine, setEngine] = useState<PptxEngine | null>(null)
  const [error, setError] = useState('')
  const readyRef = useRef(onReady)
  const errorRef = useRef(onError)
  readyRef.current = onReady
  errorRef.current = onError
  const reportFailure = useCallback((reason: unknown) => {
    const message = describeSilurusLoadError(reason)
    setError(message)
    errorRef.current?.(message)
  }, [])

  useEffect(() => {
    let cancelled = false
    let current: PptxEngine | undefined
    setEngine(null)
    setError('')
    void (async () => {
      try {
        current = await loadPresentation(toArrayBuffer(bytes))
        if (cancelled) {
          current.destroy()
          return
        }
        setEngine(current)
        readyRef.current?.()
      } catch (reason) {
        if (cancelled) return
        reportFailure(reason)
      }
    })()
    return () => { cancelled = true; current?.destroy() }
  }, [bytes, doc.revision, reportFailure])

  if (error) return null
  if (!engine) return <p className="p-2 text-xs text-muted-foreground">正在渲染高保真幻灯片…</p>

  const slides = doc.slidePaths.map((_, index) => index + 1).filter((number) => !single || number === doc.activeSlide)
  return (
    <div className="flex flex-col">
      {slides.map((number) => {
        const selected = doc.selection?.slide === number ? doc.selection.elementIds : []
        return (
          <section key={`${number}:${doc.revision}`} data-slide={number} className="mb-5">
            <h3 className="mb-2 text-sm">幻灯片 {number}</h3>
            <SilurusSlideCanvas
              engine={engine}
              slide={number}
              zoom={zoom}
              selectedIds={selected}
              documentIds={doc.allElements(number).map((element) => element.id)}
              select={select}
              onFailure={reportFailure}
            />
          </section>
        )
      })}
    </div>
  )
}
