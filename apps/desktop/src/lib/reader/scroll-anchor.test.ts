// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cancelScrollAnchor, preserveScrollAnchor } from './scroll-anchor'

describe('scroll-anchor', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    delete document.documentElement.dataset.panelResizing
  })

  afterEach(() => {
    cancelScrollAnchor()
    vi.restoreAllMocks()
    delete document.documentElement.dataset.panelResizing
  })

  it('skips rAF compensation while panelResizing is true', () => {
    document.documentElement.dataset.panelResizing = 'true'
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame')
    const cb = vi.fn()

    preserveScrollAnchor(cb)

    expect(cb).toHaveBeenCalledTimes(1)
    expect(rafSpy).not.toHaveBeenCalled()
  })

  it('cancels prior active rAF loop when invoked again and settles early after 2 stable frames', () => {
    const callbacks = new Map<number, FrameRequestCallback>()
    let nextId = 1
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((fn) => {
      const id = nextId++
      callbacks.set(id, fn)
      return id
    })
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      callbacks.delete(id)
    })

    const container = document.createElement('div')
    container.id = 'reading-text-canvas'
    const p = document.createElement('p')
    p.getBoundingClientRect = () =>
      ({ top: 100, height: 24, left: 0, right: 100, bottom: 124, width: 100, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect
    container.appendChild(p)
    document.body.appendChild(container)

    preserveScrollAnchor(() => {})
    expect(callbacks.size).toBe(1)

    // Invoke a second time — must cancel frame #1 before scheduling frame #2
    preserveScrollAnchor(() => {})
    expect(cancelSpy).toHaveBeenCalledWith(1)
    expect(callbacks.has(2)).toBe(true)

    // Run 2 settled frames (diff === 0); loop must stop without scheduling a 4th frame
    const frame2 = callbacks.get(2)!
    callbacks.delete(2)
    frame2(16)
    expect(callbacks.has(3)).toBe(true)

    const frame3 = callbacks.get(3)!
    callbacks.delete(3)
    frame3(32)
    expect(callbacks.size).toBe(0)
  })
})
