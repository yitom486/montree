import { beforeEach, describe, expect, it, vi } from 'vitest'

interface MockWebContentsInstance {
  id: number
  on: (event: string, listener: (...args: unknown[]) => void) => void
  once: (event: string, listener: (...args: unknown[]) => void) => void
  emit: (event: string, ...args: unknown[]) => boolean
  isDestroyed: () => boolean
  close: () => void
  loadURL: (url: string) => Promise<void>
  send: (channel: string, ...args: unknown[]) => void
  setWindowOpenHandler: (fn: unknown) => void
  getZoomFactor: () => number
  setZoomFactor: (factor: number) => void
  getURL: () => string
  getTitle: () => string
  canGoBack: () => boolean
  canGoForward: () => boolean
}

const hoisted = vi.hoisted(() => {
  const createdViews: MockWebContentsInstance[] = []
  let nextWcId = 100

  function makeEmitter() {
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
    return {
      on(event: string, listener: (...args: unknown[]) => void) {
        const list = listeners.get(event) ?? []
        list.push(listener)
        listeners.set(event, list)
      },
      once(event: string, listener: (...args: unknown[]) => void) {
        const wrapper = (...args: unknown[]) => {
          const list = listeners.get(event) ?? []
          listeners.set(
            event,
            list.filter((fn) => fn !== wrapper),
          )
          listener(...args)
        }
        this.on(event, wrapper)
      },
      emit(event: string, ...args: unknown[]) {
        const list = [...(listeners.get(event) ?? [])]
        for (const fn of list) fn(...args)
        return list.length > 0
      },
    }
  }

  function createMockWebContents() {
    const base = makeEmitter()
    let destroyed = false
    let zoomFactor = 1.0
    const wc: MockWebContentsInstance = {
      ...base,
      id: nextWcId++,
      isDestroyed: () => destroyed,
      close: () => {
        destroyed = true
      },
      loadURL: vi.fn().mockResolvedValue(undefined),
      send: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      getZoomFactor: () => zoomFactor,
      setZoomFactor: vi.fn((factor: number) => {
        zoomFactor = factor
      }),
      getURL: () => 'https://example.com/',
      getTitle: () => 'Example',
      canGoBack: () => false,
      canGoForward: () => false,
    }
    return {
      wc,
      markDestroyed: () => {
        destroyed = true
      },
    }
  }

  return { createdViews, makeEmitter, createMockWebContents }
})

vi.mock('electron', () => {
  class MockBrowserWindow {
    private destroyed = false
    private readonly events = hoisted.makeEmitter()
    private readonly wc = hoisted.createMockWebContents()
    contentView = { addChildView: vi.fn() }
    constructor(_opts?: unknown) {}
    on = this.events.on.bind(this.events)
    once = this.events.once.bind(this.events)
    get webContents() {
      if (this.destroyed) {
        throw new TypeError('Object has been destroyed')
      }
      return this.wc.wc
    }
    isDestroyed() {
      return this.destroyed
    }
    isMinimized() {
      return false
    }
    restore = vi.fn()
    focus = vi.fn()
    removeMenu = vi.fn()
    loadURL = vi.fn().mockResolvedValue(undefined)
    loadFile = vi.fn().mockResolvedValue(undefined)
    getContentBounds = () => ({ x: 0, y: 0, width: 1180, height: 820 })
    getContentSize = () => [1180, 820]
    destroy = () => {
      this.destroyed = true
      this.wc.markDestroyed()
      this.events.emit('closed')
    }
    close = () => {
      this.destroy()
    }
  }

  class MockWebContentsView {
    private destroyed = false
    private readonly wc = hoisted.createMockWebContents()
    constructor(_opts?: unknown) {
      hoisted.createdViews.push(this.wc.wc)
    }
    get webContents() {
      if (this.destroyed) {
        throw new TypeError('Object has been destroyed')
      }
      return this.wc.wc
    }
    setBounds = vi.fn()
    setVisible = vi.fn()
  }

  return {
    BrowserWindow: MockBrowserWindow,
    WebContentsView: MockWebContentsView,
    app: {
      isPackaged: true,
    },
    session: {
      fromPartition: () => ({
        setProxy: vi.fn().mockResolvedValue(undefined),
        listenerCount: () => 1,
        on: vi.fn(),
        webRequest: { onBeforeSendHeaders: vi.fn() },
      }),
    },
    shell: {
      openExternal: vi.fn(),
    },
  }
})

vi.mock('../app-paths', () => ({
  resolveAppIconPath: () => null,
}))

vi.mock('../../window/window-session', () => ({
  getWindowSession: () => null,
}))

vi.mock('./resource-slot-store', () => ({
  getResourceSlot: (slotId: string) =>
    slotId === 'slot-1'
      ? {
          id: 'slot-1',
          name: 'Test Slot',
          entryUrl: 'https://example.com/',
          lastVisitedUrl: null,
          rememberLastUrl: true,
          partition: 'persist:resource-slot-1',
          proxyMode: 'system',
          proxyUrl: null,
          downloadTarget: 'workspace',
          customDownloadDir: null,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }
      : null,
  removeResourceSlot: vi.fn(),
  resolveDownloadDir: vi.fn(() => '/tmp/downloads'),
  resolveUniqueSavePath: vi.fn(() => '/tmp/downloads/book.epub'),
  updateResourceSlotLastVisitedUrl: vi.fn(),
  upsertResourceDownload: vi.fn(),
}))

import { disposeAllResourceBrowsers, openSlotBrowser } from './resource-browser-manager'

describe('resource-browser-manager', () => {
  beforeEach(() => {
    hoisted.createdViews.length = 0
    disposeAllResourceBrowsers()
  })

  it('disposes open browser windows without throwing when webContents is destroyed during closed event', async () => {
    const opened = await openSlotBrowser('slot-1', '/tmp/workspace')
    expect(opened.ok).toBe(true)

    expect(() => disposeAllResourceBrowsers()).not.toThrow()
  })

  it('handles Ctrl+= / Ctrl+- / Ctrl+0 zoom on embedded webView within [0.5, 2.0]', async () => {
    const opened = await openSlotBrowser('slot-1', '/tmp/workspace')
    expect(opened.ok).toBe(true)
    const viewWc = hoisted.createdViews[0]!

    const preventDefault = vi.fn()
    for (let i = 0; i < 15; i += 1) {
      viewWc.emit('before-input-event', { preventDefault }, {
        type: 'keyDown',
        control: true,
        meta: false,
        alt: false,
        code: 'Equal',
        key: '=',
      })
    }
    expect(viewWc.getZoomFactor()).toBe(2.0)

    viewWc.emit('before-input-event', { preventDefault }, {
      type: 'keyDown',
      control: true,
      meta: false,
      alt: false,
      code: 'Digit0',
      key: '0',
    })
    expect(viewWc.getZoomFactor()).toBe(1.0)

    for (let i = 0; i < 10; i += 1) {
      viewWc.emit('before-input-event', { preventDefault }, {
        type: 'keyDown',
        control: true,
        meta: false,
        alt: false,
        code: 'Minus',
        key: '-',
      })
    }
    expect(viewWc.getZoomFactor()).toBe(0.5)
    expect(preventDefault).toHaveBeenCalled()
  })
})
