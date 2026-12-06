import { beforeEach, describe, expect, it, vi } from 'vitest'

interface MockWebContentsInstance {
  id: number
  on: (event: string, listener: (...args: unknown[]) => void) => void
  once: (event: string, listener: (...args: unknown[]) => void) => void
  emit: (event: string, ...args: unknown[]) => boolean
  isDestroyed: () => boolean
  close: ReturnType<typeof vi.fn>
  stop: () => void
  loadURL: (url: string) => Promise<void>
  send: (channel: string, ...args: unknown[]) => void
  setWindowOpenHandler: ReturnType<typeof vi.fn>
  isLoadingMainFrame: () => boolean
  getZoomFactor: () => number
  setZoomFactor: (factor: number) => void
  getURL: () => string
  getTitle: () => string
  canGoBack: () => boolean
  canGoForward: () => boolean
}

const hoisted = vi.hoisted(() => {
  const createdViews: MockWebContentsInstance[] = []
  const createdChromeWcs: MockWebContentsInstance[] = []
  const createdWindows: Array<{ close: () => void }> = []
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
      close: vi.fn((_opts?: unknown) => {
        destroyed = true
      }),
      stop: vi.fn(),
      loadURL: vi.fn().mockResolvedValue(undefined),
      send: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      isLoadingMainFrame: () => false,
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

  const sessionMocks = {
    permissionRequestHandlers: new Map<string, (wc: unknown, perm: string, cb: (ok: boolean) => void, details?: unknown) => void>(),
    permissionCheckHandlers: new Map<string, (wc: unknown, perm: string, origin: string) => boolean>(),
    devicePermissionHandlers: new Map<string, () => boolean>(),
    partitions: new Map<string, Record<string, unknown>>(),
  }

  return { createdViews, createdChromeWcs, createdWindows, makeEmitter, createMockWebContents, sessionMocks }
})

vi.mock('electron', () => {
  class MockBrowserWindow {
    static getAllWindows() {
      return []
    }
    private destroyed = false
    private readonly events = hoisted.makeEmitter()
    private readonly wc = hoisted.createMockWebContents()
    contentView = { addChildView: vi.fn() }
    constructor(_opts?: unknown) {
      hoisted.createdChromeWcs.push(this.wc.wc)
      hoisted.createdWindows.push(this)
    }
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
      fromPartition: (partition: string) => {
        let ses = hoisted.sessionMocks.partitions.get(partition)
        if (!ses) {
          ses = {
            setProxy: vi.fn().mockResolvedValue(undefined),
            getUserAgent: vi.fn(() => 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Montree/1.0.0 Chrome/134.0.0.0 Electron/35.0.0 Safari/537.36'),
            setUserAgent: vi.fn(),
            listenerCount: () => 1,
            on: vi.fn(),
            webRequest: { onBeforeSendHeaders: vi.fn() },
            setPermissionRequestHandler: vi.fn((fn) => {
              if (fn) hoisted.sessionMocks.permissionRequestHandlers.set(partition, fn as never)
            }),
            setPermissionCheckHandler: vi.fn((fn) => {
              if (fn) hoisted.sessionMocks.permissionCheckHandlers.set(partition, fn as never)
            }),
            setDevicePermissionHandler: vi.fn((fn) => {
              if (fn) hoisted.sessionMocks.devicePermissionHandlers.set(partition, fn as never)
            }),
          }
          hoisted.sessionMocks.partitions.set(partition, ses)
        }
        return ses
      },
    },
    shell: {
      openExternal: vi.fn().mockResolvedValue(undefined),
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

import {
  disposeAllResourceBrowsers,
  executeSlotBrowserCommand,
  getSlotBrowserState,
  openSlotBrowser,
  sanitizeExternalBrowserUserAgent,
} from './resource-browser-manager'

describe('resource-browser-manager', () => {
  beforeEach(() => {
    hoisted.createdViews.length = 0
    hoisted.createdChromeWcs.length = 0
    hoisted.createdWindows.length = 0
    disposeAllResourceBrowsers()
  })

  it('disposes open browser windows without throwing when webContents is destroyed during closed event', async () => {
    const opened = await openSlotBrowser('slot-1', '/tmp/workspace')
    expect(opened.ok).toBe(true)

    expect(() => disposeAllResourceBrowsers()).not.toThrow()
  })

  it('hardens slot session permissions by denying media/clipboard-read/notifications/geolocation/openExternal', async () => {
    const opened = await openSlotBrowser('slot-1', '/tmp/workspace')
    expect(opened.ok).toBe(true)

    const reqHandler = hoisted.sessionMocks.permissionRequestHandlers.get('persist:resource-slot-1')
    const checkHandler = hoisted.sessionMocks.permissionCheckHandlers.get('persist:resource-slot-1')
    const deviceHandler = hoisted.sessionMocks.devicePermissionHandlers.get('persist:resource-slot-1')
    expect(typeof reqHandler).toBe('function')
    expect(typeof checkHandler).toBe('function')
    expect(typeof deviceHandler).toBe('function')

    const cb = vi.fn()
    for (const denied of ['media', 'clipboard-read', 'notifications', 'geolocation', 'openExternal']) {
      reqHandler!({}, denied, cb, { requestingUrl: 'https://example.com/' })
      expect(cb).toHaveBeenLastCalledWith(false)
      expect(checkHandler!({}, denied, 'https://example.com')).toBe(false)
    }
    for (const allowed of ['clipboard-sanitized-write', 'fullscreen']) {
      reqHandler!({}, allowed, cb, { requestingUrl: 'https://example.com/' })
      expect(cb).toHaveBeenLastCalledWith(true)
      expect(checkHandler!({}, allowed, 'https://example.com')).toBe(true)
    }
    expect(deviceHandler!()).toBe(false)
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

  it('sanitizes Electron and Montree tokens from external browser User-Agent', () => {
    const cleaned = sanitizeExternalBrowserUserAgent(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Montree/1.0.2 Chrome/134.0.0.0 Electron/35.1.0 Safari/537.36',
    )
    expect(cleaned).toBe(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    )
    expect(cleaned).not.toMatch(/Electron|Montree/)
  })

  it('cancels in-flight load and updates pending currentUrl immediately on home, navigate, and redirect', async () => {
    const opened = await openSlotBrowser('slot-1', '/tmp/workspace')
    expect(opened.ok).toBe(true)
    const viewWc = hoisted.createdViews[0]!

    const ses = hoisted.sessionMocks.partitions.get('persist:resource-slot-1') as {
      setUserAgent: ReturnType<typeof vi.fn>
    }
    expect(ses.setUserAgent).toHaveBeenCalledWith(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    )

    const navRes = await executeSlotBrowserCommand('slot-1', {
      type: 'navigate',
      url: 'https://z-lib.sk/',
    })
    expect(navRes.ok).toBe(true)
    expect(viewWc.stop).toHaveBeenCalledTimes(1)
    expect(viewWc.loadURL).toHaveBeenLastCalledWith('https://z-lib.sk/')

    const pendingState = getSlotBrowserState('slot-1')
    expect(pendingState.ok).toBe(true)
    if (pendingState.ok) {
      expect(pendingState.value.currentUrl).toBe('https://z-lib.sk/')
    }

    viewWc.emit('did-redirect-navigation', {}, 'https://1lib.sk/login', false, true)
    const redirectedState = getSlotBrowserState('slot-1')
    expect(redirectedState.ok).toBe(true)
    if (redirectedState.ok) {
      expect(redirectedState.value.currentUrl).toBe('https://1lib.sk/login')
    }

    const homeRes = await executeSlotBrowserCommand('slot-1', { type: 'home' })
    expect(homeRes.ok).toBe(true)
    expect(viewWc.stop).toHaveBeenCalledTimes(2)
    const homePending = getSlotBrowserState('slot-1')
    expect(homePending.ok).toBe(true)
    if (homePending.ok) {
      expect(homePending.value.currentUrl).toBe('https://example.com/')
    }
  })

  it('blocks non-http(s) main-frame redirects on embedded webView and guards chromeWindow navigation', async () => {
    const opened = await openSlotBrowser('slot-1', '/tmp/workspace')
    expect(opened.ok).toBe(true)
    const viewWc = hoisted.createdViews[0]!
    const chromeWc = hoisted.createdChromeWcs[0]!

    // webView will-redirect: blocks file:// and custom schemes on main frame, allows https:// and sub-frame redirects
    const preventFileRedirect = vi.fn()
    viewWc.emit('will-redirect', { isMainFrame: true, url: 'file:///etc/passwd', preventDefault: preventFileRedirect })
    expect(preventFileRedirect).toHaveBeenCalledTimes(1)

    const preventHttpsRedirect = vi.fn()
    viewWc.emit('will-redirect', { isMainFrame: true, url: 'https://cdn.example.com/auth', preventDefault: preventHttpsRedirect })
    expect(preventHttpsRedirect).not.toHaveBeenCalled()

    const preventSubframeRedirect = vi.fn()
    viewWc.emit('will-redirect', { isMainFrame: false, url: 'about:blank', preventDefault: preventSubframeRedirect })
    expect(preventSubframeRedirect).not.toHaveBeenCalled()

    // chromeWindow will-navigate / will-redirect / setWindowOpenHandler: block external & file:// navigations
    const preventChromeFileNav = vi.fn()
    chromeWc.emit('will-navigate', { preventDefault: preventChromeFileNav }, 'file:///etc/passwd')
    expect(preventChromeFileNav).toHaveBeenCalledTimes(1)

    const preventChromeExtRedirect = vi.fn()
    chromeWc.emit('will-redirect', { isMainFrame: true, url: 'https://evil.example.com/', preventDefault: preventChromeExtRedirect })
    expect(preventChromeExtRedirect).toHaveBeenCalledTimes(1)

    const openHandler = chromeWc.setWindowOpenHandler.mock.calls[0]?.[0] as ((details: { url: string }) => { action: string }) | undefined
    expect(typeof openHandler).toBe('function')
    expect(openHandler!({ url: 'https://example.com/popup' })).toEqual({ action: 'deny' })

    // Closing chromeWindow disposes embedded webView with waitForBeforeUnload: false
    hoisted.createdWindows[0]!.close()
    expect(viewWc.close).toHaveBeenCalledWith({ waitForBeforeUnload: false })
  })
})
