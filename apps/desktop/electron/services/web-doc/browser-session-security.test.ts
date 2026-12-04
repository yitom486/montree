import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import {
  ALLOWED_EXTERNAL_WEB_PERMISSIONS,
  attachExternalPopupGuards,
  hardenExternalWebSession,
  isAllowedExternalWebPermission,
  sanitizeWebDocDownloadFilename,
  type ExternalSessionLike,
} from './browser-session-security'

function makeEmitter() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  return {
    on(event: string, fn: (...args: unknown[]) => void) {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
    },
    emit(event: string, ...args: unknown[]) {
      for (const fn of listeners.get(event) ?? []) {
        fn(...args)
      }
    },
  }
}

describe('browser-session-security', () => {
  it('allows only fullscreen and clipboard-sanitized-write for http(s) origins', () => {
    expect([...ALLOWED_EXTERNAL_WEB_PERMISSIONS].sort()).toEqual([
      'clipboard-sanitized-write',
      'fullscreen',
    ])

    expect(isAllowedExternalWebPermission('fullscreen', 'https://chatgpt.com/')).toBe(true)
    expect(isAllowedExternalWebPermission('clipboard-sanitized-write', 'http://localhost:3000/')).toBe(true)
    expect(isAllowedExternalWebPermission('fullscreen', '')).toBe(true)

    expect(isAllowedExternalWebPermission('fullscreen', 'file:///etc/passwd')).toBe(false)
    expect(isAllowedExternalWebPermission('clipboard-sanitized-write', 'javascript:alert(1)')).toBe(false)

    const denied = [
      'media',
      'geolocation',
      'notifications',
      'clipboard-read',
      'deprecated-sync-clipboard-read',
      'display-capture',
      'openExternal',
      'midi',
      'midiSysex',
      'hid',
      'serial',
      'usb',
      'idle-detection',
      'pointerLock',
      'keyboardLock',
      'speaker-selection',
      'window-management',
      'fileSystem',
      'storage-access',
      'top-level-storage-access',
      'unknown',
    ]
    for (const perm of denied) {
      expect(isAllowedExternalWebPermission(perm, 'https://chatgpt.com/')).toBe(false)
    }
  })

  it('hardens session handlers idempotently and denies dangerous permissions/devices', () => {
    let reqHandler: ((wc: unknown, perm: string, cb: (ok: boolean) => void, details?: unknown) => void) | null = null
    let checkHandler: ((wc: unknown, perm: string, origin: string) => boolean) | null = null
    let deviceHandler: (() => boolean) | null = null
    let displayHandler: ((req: unknown, cb: (streams: Record<string, unknown>) => void) => void) | null = null
    let btHandler: ((details: unknown, cb: (res: { confirmed: boolean }) => void) => void) | null = null

    const ses: ExternalSessionLike = {
      setPermissionRequestHandler: vi.fn((fn) => {
        reqHandler = fn as typeof reqHandler
      }),
      setPermissionCheckHandler: vi.fn((fn) => {
        checkHandler = fn as typeof checkHandler
      }),
      setDevicePermissionHandler: vi.fn((fn) => {
        deviceHandler = fn as typeof deviceHandler
      }),
      setDisplayMediaRequestHandler: vi.fn((fn) => {
        displayHandler = fn as typeof displayHandler
      }),
      setBluetoothPairingHandler: vi.fn((fn) => {
        btHandler = fn as typeof btHandler
      }),
    }

    hardenExternalWebSession(ses)
    hardenExternalWebSession(ses)

    expect(ses.setPermissionRequestHandler).toHaveBeenCalledTimes(1)
    expect(ses.setPermissionCheckHandler).toHaveBeenCalledTimes(1)
    expect(ses.setDevicePermissionHandler).toHaveBeenCalledTimes(1)
    expect(ses.setDisplayMediaRequestHandler).toHaveBeenCalledTimes(1)
    expect(ses.setBluetoothPairingHandler).toHaveBeenCalledTimes(1)

    const cb = vi.fn()
    reqHandler!({}, 'media', cb, { requestingUrl: 'https://evil.example/' })
    expect(cb).toHaveBeenLastCalledWith(false)
    reqHandler!({}, 'clipboard-read', cb, { requestingUrl: 'https://evil.example/' })
    expect(cb).toHaveBeenLastCalledWith(false)
    reqHandler!({}, 'fullscreen', cb, { requestingUrl: 'https://chatgpt.com/' })
    expect(cb).toHaveBeenLastCalledWith(true)

    expect(checkHandler!({}, 'geolocation', 'https://chatgpt.com')).toBe(false)
    expect(checkHandler!({}, 'clipboard-sanitized-write', 'https://chatgpt.com')).toBe(true)
    expect(deviceHandler!()).toBe(false)

    const displayCb = vi.fn()
    displayHandler!({}, displayCb)
    expect(displayCb).toHaveBeenCalledWith({})

    const btCb = vi.fn()
    btHandler!({}, btCb)
    expect(btCb).toHaveBeenCalledWith({ confirmed: false })
  })

  it('guards popup windows against bad navigation, redirects, and excessive nesting', () => {
    const makeWindow = () => {
      const emitter = makeEmitter()
      let openHandler: ((details: { url: string; disposition: string }) => unknown) | null = null
      const win = {
        isDestroyed: () => false,
        removeMenu: vi.fn(),
        webContents: {
          isDestroyed: () => false,
          on: emitter.on.bind(emitter),
          loadURL: vi.fn().mockResolvedValue(undefined),
          setWindowOpenHandler: vi.fn((fn) => {
            openHandler = fn
          }),
        },
        emitter,
        getOpenHandler: () => openHandler!,
      }
      return win
    }

    const child = makeWindow()
    attachExternalPopupGuards(child as unknown as BrowserWindow, {
      partition: 'persist:web-doc-browser',
      isAllowedNavigation: (url) => url.startsWith('https://'),
      maxDepth: 2,
    })

    expect(child.removeMenu).toHaveBeenCalledTimes(1)

    const navBlocked = { preventDefault: vi.fn() }
    child.emitter.emit('will-navigate', navBlocked, 'http://127.0.0.1:8080/')
    expect(navBlocked.preventDefault).toHaveBeenCalledTimes(1)

    const navAllowed = { preventDefault: vi.fn() }
    child.emitter.emit('will-navigate', navAllowed, 'https://accounts.google.com/o/oauth2')
    expect(navAllowed.preventDefault).not.toHaveBeenCalled()

    const subRedirect = { isMainFrame: false, url: 'http://169.254.169.254/', preventDefault: vi.fn() }
    child.emitter.emit('will-redirect', subRedirect)
    expect(subRedirect.preventDefault).not.toHaveBeenCalled()

    const mainRedirectBlocked = { isMainFrame: true, url: 'file:///etc/passwd', preventDefault: vi.fn() }
    child.emitter.emit('will-redirect', mainRedirectBlocked)
    expect(mainRedirectBlocked.preventDefault).toHaveBeenCalledTimes(1)

    const popup1 = child.getOpenHandler()({ url: 'https://accounts.google.com/popup', disposition: 'new-window' })
    expect(popup1).toMatchObject({
      action: 'allow',
      overrideBrowserWindowOptions: {
        webPreferences: {
          partition: 'persist:web-doc-browser',
          sandbox: true,
          nodeIntegration: false,
          contextIsolation: true,
          webSecurity: true,
        },
      },
    })

    // 嵌套达到 maxDepth=2 后禁止继续弹新窗
    const nested = makeWindow()
    child.emitter.emit('did-create-window', nested)
    const popup2 = nested.getOpenHandler()({ url: 'https://accounts.google.com/deep', disposition: 'new-window' })
    expect(popup2).toEqual({ action: 'deny' })
  })

  it('sanitizes download filenames safely', () => {
    expect(sanitizeWebDocDownloadFilename('../../etc/passwd')).toBe('passwd')
    expect(sanitizeWebDocDownloadFilename('..')).toBe('download.bin')
    expect(sanitizeWebDocDownloadFilename('.hidden')).toBe('hidden')
    expect(sanitizeWebDocDownloadFilename('...')).toBe('download.bin')
    expect(sanitizeWebDocDownloadFilename('report%202026%3Afinal.pdf')).toBe('report 2026 final.pdf')
  })
})
