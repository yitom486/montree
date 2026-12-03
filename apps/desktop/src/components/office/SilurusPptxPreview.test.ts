// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { PresentationDocument } from '@/lib/data/presentation-document'
import { SilurusPptxPreview } from './SilurusPptxPreview'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const engine = vi.hoisted(() => ({
  renderSlide: vi.fn(async () => { throw new Error('page renderer failed') }),
  waitUntilLayoutComplete: vi.fn(async () => {}),
  destroy: vi.fn(),
  slideWidth: 960,
  slideHeight: 540,
}))

vi.mock('@silurus/ooxml/pptx', () => ({
  PptxPresentation: { load: vi.fn(async () => engine) },
}))

it('页绘制失败时，即使高保真引擎已就绪，也通知外层回退', async () => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(960)
  const onReady = vi.fn()
  const onError = vi.fn()
  const doc = { activeSlide: 1, revision: 0, slidePaths: ['slide1'], allElements: () => [] } as unknown as PresentationDocument

  try {
    await act(async () => {
      root.render(createElement(SilurusPptxPreview, {
        doc, bytes: new Uint8Array([1]), zoom: 100, single: true, select: vi.fn(), onReady, onError,
      }))
    })
    await act(async () => {
      await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('page renderer failed'))
    })
    expect(onReady).toHaveBeenCalledOnce()
    expect(engine.renderSlide).toHaveBeenCalled()
  } finally {
    act(() => root.unmount())
    width.mockRestore()
    host.remove()
  }
})
