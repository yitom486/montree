import { describe, expect, it, vi } from 'vitest'

const mockOpenDevTools = vi.hoisted(() => vi.fn())
const mockCloseDevTools = vi.hoisted(() => vi.fn())
const mockIsDevToolsOpened = vi.hoisted(() => vi.fn(() => false))
const mockReload = vi.hoisted(() => vi.fn())
const mockReloadIgnoringCache = vi.hoisted(() => vi.fn())
const mockOn = vi.hoisted(() => vi.fn())
const mockInsertCSS = vi.hoisted(() => vi.fn(async () => 'css-key'))
const mockCapturePage = vi.hoisted(() => vi.fn())
const mockGetURL = vi.hoisted(() => vi.fn(() => 'https://example.com/docs'))
const mockLoadURL = vi.hoisted(() => vi.fn(async () => undefined))
const mockSession = vi.hoisted(() => ({
  getUserAgent: vi.fn(() => 'Mozilla/5.0 Chrome/134.0.0.0'),
  setUserAgent: vi.fn(),
  setPermissionRequestHandler: vi.fn(),
  setPermissionCheckHandler: vi.fn(),
  webRequest: {
    onBeforeRequest: vi.fn(),
    onHeadersReceived: vi.fn(),
    onCompleted: vi.fn(),
  },
  on: vi.fn(),
}))

vi.mock('electron', () => ({
  BrowserWindow: class {},
  WebContentsView: class {
    setVisible = vi.fn()
    setBounds = vi.fn()
    webContents = {
      id: 99,
      on: mockOn,
      setWindowOpenHandler: vi.fn(),
      isDestroyed: vi.fn(() => false),
      getURL: mockGetURL,
      getTitle: vi.fn(() => 'Example Docs'),
      isLoading: vi.fn(() => false),
      isLoadingMainFrame: vi.fn(() => false),
      isDevToolsOpened: mockIsDevToolsOpened,
      openDevTools: mockOpenDevTools,
      closeDevTools: mockCloseDevTools,
      canGoBack: vi.fn(() => false),
      canGoForward: vi.fn(() => false),
      loadURL: mockLoadURL,
      reload: mockReload,
      reloadIgnoringCache: mockReloadIgnoringCache,
      insertCSS: mockInsertCSS,
      close: vi.fn(),
      capturePage: mockCapturePage,
    }
  },
  shell: {
    openExternal: vi.fn(),
  },
  app: {
    getPath: vi.fn(() => '/tmp/downloads'),
  },
  session: {
    fromPartition: vi.fn(() => mockSession),
  },
}))

import {
  captureWebDocBrowserBackdrop,
  clampWebDocBrowserZoom,
  closeWebDocBrowser,
  decideWebDocBrowserWindowOpen,
  isAllowedWebDocBrowserNavigation,
  mapConsoleLevel,
  normalizeBrowserBounds,
  openWebDocBrowser,
  pushBoundedEntry,
  readWebDocBrowserDiagnosticsByOwnerWcId,
  runWebDocBrowserCommand,
  scaleBoundsForZoom,
  setWebDocBrowserBounds,
  shouldIgnoreLoadFailure,
  WEB_DOC_BROWSER_DEBUG_HOOK_SCRIPT,
  WEB_DOC_BROWSER_EXTRACT_SCRIPT,
  WEB_DOC_BROWSER_NO_DRAG_CSS,
  WEB_DOC_BROWSER_SNAPSHOT_SCRIPT,
  WEB_DOC_MAIN_FRAME_REVALIDATE_HEADERS,
} from './web-doc-browser-manager'
import { redactDiagnosticsUrl, sanitizeExternalBrowserUserAgent } from './browser-session-security'

describe('web-doc-browser-manager pure helpers', () => {
  it('clamps browser zoom within 0.5..2.0', () => {
    expect(clampWebDocBrowserZoom(0.1)).toBe(0.5)
    expect(clampWebDocBrowserZoom(1.15)).toBe(1.15)
    expect(clampWebDocBrowserZoom(3.5)).toBe(2)
  })

  it('normalizes and clamps browser bounds safely', () => {
    expect(normalizeBrowserBounds(null)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
    expect(
      normalizeBrowserBounds({ x: -12.4, y: 48.6, width: 920.2, height: 25_000 }),
    ).toEqual({ x: 0, y: 49, width: 920, height: 10_000 })
    expect(
      normalizeBrowserBounds({ x: Number.NaN, y: Number.POSITIVE_INFINITY, width: 100, height: 200 }),
    ).toEqual({ x: 0, y: 0, width: 100, height: 200 })
  })

  it('ignores Chromium ERR_ABORTED (-3) while reporting real load errors', () => {
    expect(shouldIgnoreLoadFailure(-3)).toBe(true)
    expect(shouldIgnoreLoadFailure(-105)).toBe(false)
    expect(shouldIgnoreLoadFailure(-106)).toBe(false)
  })

  it('ships valid self-contained read-only extract, snapshot & debug hook scripts', () => {
    expect(() => new Function(`return ${WEB_DOC_BROWSER_EXTRACT_SCRIPT}`)).not.toThrow()
    expect(() => new Function(`return ${WEB_DOC_BROWSER_SNAPSHOT_SCRIPT}`)).not.toThrow()
    expect(() => new Function(`return ${WEB_DOC_BROWSER_DEBUG_HOOK_SCRIPT}`)).not.toThrow()

    // 在隔离 window 桩上执行调试钩子脚本：支持函数 getter（如 TanStack Query）与循环引用保护
    const fakeWindow: Record<string, unknown> = {
      __MONTREE_DEBUG__: {
        tanstackQuery: () => [{ key: ['articles'], status: 'success' }],
        circular: (() => {
          const obj: Record<string, unknown> = { name: 'root' }
          obj.self = obj
          return obj
        })(),
      },
    }
    const result = new Function('window', `return ${WEB_DOC_BROWSER_DEBUG_HOOK_SCRIPT}`)(fakeWindow) as {
      present: boolean
      truncated: boolean
      data: { tanstackQuery: Array<{ key: string[]; status: string }>; circular: { name: string; self: string } }
    }
    expect(result.present).toBe(true)
    expect(result.truncated).toBe(false)
    expect(result.data.tanstackQuery).toEqual([{ key: ['articles'], status: 'success' }])
    expect(result.data.circular).toEqual({ name: 'root', self: '[Circular]' })
  })

  it('snapshot script deduplicates nested blocks, strips nav/footer chrome, and drops data URLs & tiny icons', async () => {
    const { Window } = await import('happy-dom')
    const win = new Window({ url: 'https://example.com/guide' })
    const doc = win.document
    doc.title = 'Guide Page'
    doc.body.innerHTML = `
      <header><nav><h1>Site Nav</h1><p>Sign in Pricing Docs</p></nav></header>
      <div class="content">
        <h1>Real Heading</h1>
        <ul><li><p>Nested list paragraph</p></li></ul>
        <blockquote><p>Nested quote text</p></blockquote>
        <img src="data:image/png;base64,AAA" alt="inline" />
        <img src="https://example.com/tiny.png" alt="icon" />
        <img src="https://example.com/diagram.png" alt="Diagram" />
      </div>
      <footer><p>Copyright 2026 Acme Corp Footer Menu</p></footer>
    `
    Object.defineProperty(win, 'innerWidth', { value: 1200, configurable: true })
    Object.defineProperty(win, 'innerHeight', { value: 800, configurable: true })
    for (const el of Array.from(doc.querySelectorAll('*'))) {
      const rect = el.getAttribute('src') === 'https://example.com/tiny.png'
        ? { width: 16, height: 16, top: 10, bottom: 26, left: 10, right: 26 }
        : { width: 600, height: 40, top: 20, bottom: 60, left: 0, right: 600 }
      el.getBoundingClientRect = () => rect as never
    }
    const snap = new Function('window', 'document', 'location', `return ${WEB_DOC_BROWSER_SNAPSHOT_SCRIPT}`)(
      win,
      doc,
      win.location,
    ) as {
      text: string
      viewportText: string
      headings: Array<{ label: string }>
      images: Array<{ src: string }>
    }

    expect(snap.text).not.toContain('Site Nav')
    expect(snap.text).not.toContain('Copyright 2026')
    expect(snap.text).toContain('Real Heading')
    expect(snap.viewportText.match(/Nested list paragraph/g)).toHaveLength(1)
    expect(snap.viewportText.match(/Nested quote text/g)).toHaveLength(1)
    expect(snap.headings.map((h) => h.label)).toEqual(['Real Heading'])
    expect(snap.images.map((i) => i.src)).toEqual(['https://example.com/diagram.png'])
  })

  it('ignores hidden SPA keep-alive main containers, preserves Markdown tables, strips UI noise, and segments multi-article turns', async () => {
    const { Window } = await import('happy-dom')
    const win = new Window({ url: 'https://chatgpt.com/c/6b18f2a5-d09c-83ca-aaff-a036688298cf' })
    const doc = win.document
    doc.title = '介绍RCS工具'
    doc.body.innerHTML = `
      <nav><a href="/c/old">解释SICP历久弥新</a><a href="/c/new">介绍RCS工具</a></nav>
      <main id="cached-old-thread" style="display: none">
        <article data-message-author-role="user"><div>请详细介绍 SICP 计算机程序的构造和解释</div></article>
        <article data-message-author-role="assistant"><p>${'SICP 历史旧对话正文。'.repeat(200)}</p></article>
      </main>
      <main id="active-rcs-thread">
        <article id="turn-1" data-message-author-role="user">
          <div>可以介绍一下rcs这个工具到底是什么呢请问</div>
        </article>
        <article id="turn-2" data-message-author-role="assistant">
          <h2>一、RCS 到底解决了什么问题？</h2>
          <p>RCS（Rich Communication Services，富通信服务）是一套现代通信协议标准。</p>
          <button type="button">复制代码</button>
          <table>
            <thead>
              <tr><th>功能</th><th>SMS 短信</th><th>MMS 彩信</th><th>RCS</th></tr>
            </thead>
            <tbody>
              <tr><td>文本消息</td><td>支持</td><td>支持</td><td>支持</td></tr>
              <tr><td>高清图片</td><td>不支持</td><td>有限</td><td>支持</td></tr>
            </tbody>
          </table>
          <form><div contenteditable="true">Ask ChatGPT</div></form>
        </article>
      </main>
    `
    Object.defineProperty(win, 'innerWidth', { value: 1200, configurable: true })
    Object.defineProperty(win, 'innerHeight', { value: 800, configurable: true })
    const hiddenMain = doc.getElementById('cached-old-thread')!
    const turn1 = doc.getElementById('turn-1')!
    for (const el of Array.from(doc.querySelectorAll('*'))) {
      if (el === hiddenMain || hiddenMain.contains(el)) {
        el.getBoundingClientRect = () => ({ width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0 } as never)
      } else if (el === turn1 || turn1.contains(el)) {
        // 第 1 轮已滚动到视口上方，不在当前屏幕内
        el.getBoundingClientRect = () => ({ width: 700, height: 40, top: -200, bottom: -160, left: 260, right: 960 } as never)
      } else {
        el.getBoundingClientRect = () => ({ width: 700, height: 400, top: 60, bottom: 460, left: 260, right: 960 } as never)
      }
    }

    const snap = new Function('window', 'document', 'location', `return ${WEB_DOC_BROWSER_SNAPSHOT_SCRIPT}`)(
      win,
      doc,
      win.location,
    ) as {
      title: string
      text: string
      viewportText: string
      headings: Array<{ label: string; level: number; href?: string }>
      sections?: Array<{ label: string; level: number; href?: string; text: string }>
    }

    expect(snap.title).toBe('介绍RCS工具')
    expect(snap.text).not.toContain('SICP')
    expect(snap.text).not.toContain('复制代码')
    expect(snap.text).not.toContain('Ask ChatGPT')
    expect(snap.text).toContain('可以介绍一下rcs这个工具到底是什么呢请问')
    expect(snap.text).toContain('| 功能 | SMS 短信 | MMS 彩信 | RCS |')
    expect(snap.text).toContain('| 高清图片 | 不支持 | 有限 | 支持 |')

    // 视口只含当前屏可见的第 2 轮，不混入已滚出屏的第 1 轮，更不混入隐藏旧对话
    expect(snap.viewportText).toContain('RCS（Rich Communication Services')
    expect(snap.viewportText).toContain('| 功能 | SMS 短信 | MMS 彩信 | RCS |')
    expect(snap.viewportText).not.toContain('可以介绍一下rcs这个工具到底是什么呢请问')
    expect(snap.viewportText).not.toContain('SICP')

    // 多 article 流自动输出对齐的 sections 与 headings 目录
    expect(snap.sections).toHaveLength(2)
    expect(snap.sections?.[0]?.label).toContain('第 1 轮 · 用户：')
    expect(snap.sections?.[1]?.label).toContain('第 2 轮 · 助手：')
    expect(snap.headings.map((h) => h.label)).toEqual(snap.sections?.map((s) => s.label))
  })

  it('aggregates all visible sibling articles without a main wrapper and returns empty viewportText when all blocks are offscreen', async () => {
    const { Window } = await import('happy-dom')
    const win = new Window({ url: 'https://forum.example.com/topic/1' })
    const doc = win.document
    doc.title = 'Forum Thread'
    doc.body.innerHTML = `
      <div id="feed">
        <article hidden><p>Hidden draft article</p></article>
        <article><h2>First Post</h2><p>Alpha post content.</p></article>
        <article><h2>Second Post</h2><p>Beta post content.</p></article>
      </div>
    `
    Object.defineProperty(win, 'innerWidth', { value: 1200, configurable: true })
    Object.defineProperty(win, 'innerHeight', { value: 800, configurable: true })
    for (const el of Array.from(doc.querySelectorAll('*'))) {
      if (el.tagName === 'BODY' || el.id === 'feed') {
        el.getBoundingClientRect = () => ({ width: 1000, height: 800, top: 0, bottom: 800, left: 0, right: 1000 } as never)
      } else {
        el.getBoundingClientRect = () => ({ width: 800, height: 100, top: -900, bottom: -800, left: 100, right: 900 } as never)
      }
    }

    const snap = new Function('window', 'document', 'location', `return ${WEB_DOC_BROWSER_SNAPSHOT_SCRIPT}`)(
      win,
      doc,
      win.location,
    ) as { text: string; viewportText: string; sections?: Array<{ label: string; text: string }> }

    expect(snap.text).not.toContain('Hidden draft article')
    expect(snap.text).toContain('Alpha post content.')
    expect(snap.text).toContain('Beta post content.')
    expect(snap.sections).toHaveLength(2)
    expect(snap.viewportText).toBe('')
  })

  it('injects no-drag CSS on dom-ready to prevent external web apps from hijacking clicks', async () => {
    mockInsertCSS.mockClear()
    mockOn.mockClear()
    const fakeOwner = {
      id: 781,
      isDestroyed: vi.fn(() => false),
      once: vi.fn(),
      removeListener: vi.fn(),
      getContentSize: vi.fn(() => [1280, 860]),
      contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
      webContents: { id: 782, isDestroyed: vi.fn(() => false), getZoomFactor: vi.fn(() => 1), send: vi.fn() },
    } as unknown as Electron.BrowserWindow

    const opened = await openWebDocBrowser(fakeOwner, {
      url: 'https://chatgpt.com/c/123',
      bounds: { x: 48, y: 108, width: 900, height: 700 },
      visible: true,
    })
    expect(opened.ok).toBe(true)
    const domReadyCall = mockOn.mock.calls.find(([eventName]) => eventName === 'dom-ready')
    expect(domReadyCall).toBeDefined()
    const handler = domReadyCall?.[1] as (() => void) | undefined
    handler?.()
    expect(mockInsertCSS).toHaveBeenCalledWith(WEB_DOC_BROWSER_NO_DRAG_CSS)
    closeWebDocBrowser(fakeOwner)
  })

  it('normalizes console levels, bounds ring buffers, cleans UA tokens, and redacts sensitive URL params', () => {
    expect(mapConsoleLevel(3)).toBe('error')
    expect(mapConsoleLevel('warning')).toBe('warning')
    expect(mapConsoleLevel('info')).toBe('info')
    expect(mapConsoleLevel(0)).toBe('verbose')

    const ring: number[] = []
    for (let i = 1; i <= 5; i++) pushBoundedEntry(ring, i, 3)
    expect(ring).toEqual([3, 4, 5])

    expect(
      sanitizeExternalBrowserUserAgent(
        'Mozilla/5.0 Chrome/134.0.0.0 Montree/0.5.3 Electron/35.0.0 Safari/537.36',
      ),
    ).toBe('Mozilla/5.0 Chrome/134.0.0.0 Safari/537.36')

    const redacted = redactDiagnosticsUrl('http://user:pass@localhost:5173/api/data?token=abc&page=2&api_key=xyz')
    expect(redacted).not.toContain('user:pass')
    expect(redacted).not.toContain('abc')
    expect(redacted).not.toContain('xyz')
    expect(redacted).toContain('page=2')
  })

  it('scales CSS pixel bounds by owner zoomFactor and clamps to window content size', () => {
    // 主窗口缩小至 0.913x 时，CSS 像素坐标更大，需乘 zoomFactor 回到窗口 DIP 并不得压出边界
    expect(
      scaleBoundsForZoom({ x: 220, y: 78, width: 880, height: 760 }, 0.913, [1280, 860]),
    ).toEqual({ x: 201, y: 71, width: 803, height: 694 })

    // 主窗口放大至 1.25x
    expect(
      scaleBoundsForZoom({ x: 160, y: 60, width: 640, height: 500 }, 1.25, [1280, 860]),
    ).toEqual({ x: 200, y: 75, width: 800, height: 625 })

    // 1.0x 原样保留并夹紧超界宽高
    expect(
      scaleBoundsForZoom({ x: 300, y: 100, width: 1200, height: 900 }, 1.0, [1280, 860]),
    ).toEqual({ x: 300, y: 100, width: 980, height: 760 })
  })

  it('enforces SSRF and loopback origin boundaries on browser navigation', () => {
    expect(isAllowedWebDocBrowserNavigation('https://chatgpt.com/c/123')).toBe(true)
    expect(isAllowedWebDocBrowserNavigation('http://169.254.169.254/latest/meta-data')).toBe(false)
    expect(isAllowedWebDocBrowserNavigation('http://192.168.1.1/admin')).toBe(false)
    expect(isAllowedWebDocBrowserNavigation('http://127.0.0.1:8080/')).toBe(false)
    expect(isAllowedWebDocBrowserNavigation('file:///etc/passwd')).toBe(false)
    expect(isAllowedWebDocBrowserNavigation('javascript:alert(1)')).toBe(false)

    // 显式打开本地调试文档 origin 时放行同源页面，但拦截跨端口或其它本机服务
    expect(
      isAllowedWebDocBrowserNavigation('http://localhost:54321/docs', 'http://localhost:54321'),
    ).toBe(true)
    expect(
      isAllowedWebDocBrowserNavigation('http://localhost:8080/secret', 'http://localhost:54321'),
    ).toBe(false)
  })

  it('routes target=_blank and local dev links in-view while letting Ctrl+Click open externally and OAuth popups stay isolated', () => {
    // 普通 target=_blank（foreground-tab）在原网页内加载，不跳出外部浏览器
    expect(
      decideWebDocBrowserWindowOpen({
        url: 'https://docs.example.com/guide',
        disposition: 'foreground-tab',
      }),
    ).toBe('in-view')

    // 本地网站 target=_blank / new-window（无弹窗尺寸特征）同样留在原网页视图内
    expect(
      decideWebDocBrowserWindowOpen({
        url: 'http://localhost:5173/about',
        disposition: 'new-window',
        allowedLocalOrigin: 'http://localhost:5173',
      }),
    ).toBe('in-view')

    // Ctrl+Click / Cmd+Click / 中键（background-tab）交外部系统浏览器
    expect(
      decideWebDocBrowserWindowOpen({
        url: 'https://docs.example.com/guide',
        disposition: 'background-tab',
      }),
    ).toBe('external')
    expect(
      decideWebDocBrowserWindowOpen({
        url: 'http://localhost:5173/about',
        disposition: 'background-tab',
        allowedLocalOrigin: 'http://localhost:5173',
      }),
    ).toBe('external')

    // 带弹窗尺寸特征的公网 HTTPS 登录弹窗保留沙盒弹窗
    expect(
      decideWebDocBrowserWindowOpen({
        url: 'https://accounts.google.com/o/oauth2/auth',
        disposition: 'new-window',
        features: 'width=500,height=600',
      }),
    ).toBe('popup')

    // 私网与跨端口本地探测一律拒绝
    expect(
      decideWebDocBrowserWindowOpen({
        url: 'http://localhost:8080/secret',
        disposition: 'background-tab',
        allowedLocalOrigin: 'http://localhost:5173',
      }),
    ).toBe('deny')
    expect(
      decideWebDocBrowserWindowOpen({
        url: 'http://192.168.1.1/admin',
        disposition: 'foreground-tab',
      }),
    ).toBe('deny')
  })

  it('captures JPEG backdrop only when managed browser view is active and visible', async () => {
    const fakeOwner = {
      id: 777,
      isDestroyed: vi.fn(() => false),
      once: vi.fn(),
      getContentSize: vi.fn(() => [1280, 860]),
      contentView: {
        addChildView: vi.fn(),
        removeChildView: vi.fn(),
      },
      webContents: {
        id: 778,
        isDestroyed: vi.fn(() => false),
        getZoomFactor: vi.fn(() => 1),
        send: vi.fn(),
      },
    } as unknown as Electron.BrowserWindow

    // 未打开原网页视图时返回 ok(null)
    expect(await captureWebDocBrowserBackdrop(fakeOwner)).toEqual({ ok: true, value: null })

    mockCapturePage.mockResolvedValueOnce({
      isEmpty: () => false,
      toJPEG: () => Buffer.from('jpeg-bytes'),
      toDataURL: () => 'data:image/png;base64,fallback',
    })

    const opened = await openWebDocBrowser(fakeOwner, {
      url: 'https://example.com/docs',
      bounds: { x: 240, y: 80, width: 800, height: 600 },
      visible: true,
    })
    expect(opened.ok).toBe(true)

    const captured = await captureWebDocBrowserBackdrop(fakeOwner)
    expect(captured).toEqual({
      ok: true,
      value: `data:image/jpeg;base64,${Buffer.from('jpeg-bytes').toString('base64')}`,
    })

    // 视图已隐藏时不重复截帧，直接返回 ok(null)
    setWebDocBrowserBounds(fakeOwner, {
      bounds: { x: 240, y: 80, width: 800, height: 600 },
      visible: false,
    })
    expect(await captureWebDocBrowserBackdrop(fakeOwner)).toEqual({ ok: true, value: null })

    closeWebDocBrowser(fakeOwner)
  })

  it('preserves #hash fragments on openWebDocBrowser and cleans up owner closed listener on close', async () => {
    mockLoadURL.mockClear()
    mockGetURL.mockReturnValue('https://example.com/docs#section-2')
    const onceMock = vi.fn()
    const removeListenerMock = vi.fn()
    const fakeOwner = {
      id: 779,
      isDestroyed: vi.fn(() => false),
      once: onceMock,
      removeListener: removeListenerMock,
      getContentSize: vi.fn(() => [1280, 860]),
      contentView: {
        addChildView: vi.fn(),
        removeChildView: vi.fn(),
      },
      webContents: {
        id: 780,
        isDestroyed: vi.fn(() => false),
        getZoomFactor: vi.fn(() => 1),
        send: vi.fn(),
      },
    } as unknown as Electron.BrowserWindow

    const opened = await openWebDocBrowser(fakeOwner, {
      url: 'https://example.com/docs#section-2',
      bounds: { x: 240, y: 80, width: 800, height: 600 },
      visible: true,
    })
    expect(opened.ok).toBe(true)
    if (opened.ok) {
      expect(opened.value.url).toBe('https://example.com/docs#section-2')
    }
    expect(mockLoadURL).not.toHaveBeenCalled()

    closeWebDocBrowser(fakeOwner)
    expect(onceMock).toHaveBeenCalledTimes(1)
    expect(removeListenerMock).toHaveBeenCalledWith('closed', onceMock.mock.calls[0]![1])
    mockGetURL.mockReturnValue('https://example.com/docs')
  })

  it('allows manual toggle-devtools on public HTTPS pages while keeping MCP diagnostics restricted to loopback', async () => {
    mockOpenDevTools.mockClear()
    mockCloseDevTools.mockClear()
    mockIsDevToolsOpened.mockReturnValue(false)
    mockGetURL.mockReturnValue('https://chatgpt.com/')

    const fakeOwner = {
      id: 781,
      isDestroyed: vi.fn(() => false),
      once: vi.fn(),
      removeListener: vi.fn(),
      getContentSize: vi.fn(() => [1280, 860]),
      contentView: {
        addChildView: vi.fn(),
        removeChildView: vi.fn(),
      },
      webContents: {
        id: 782,
        isDestroyed: vi.fn(() => false),
        getZoomFactor: vi.fn(() => 1),
        send: vi.fn(),
      },
    } as unknown as Electron.BrowserWindow

    const opened = await openWebDocBrowser(fakeOwner, {
      url: 'https://chatgpt.com/',
      bounds: { x: 240, y: 80, width: 800, height: 600 },
      visible: true,
    })
    expect(opened.ok).toBe(true)

    const toggledOpen = runWebDocBrowserCommand(fakeOwner, 'toggle-devtools')
    expect(toggledOpen.ok).toBe(true)
    expect(mockOpenDevTools).toHaveBeenCalledWith({ mode: 'detach' })

    mockIsDevToolsOpened.mockReturnValue(true)
    const toggledClose = runWebDocBrowserCommand(fakeOwner, 'toggle-devtools')
    expect(toggledClose.ok).toBe(true)
    expect(mockCloseDevTools).toHaveBeenCalledTimes(1)

    // MCP/Agent 只读诊断边界不变：对公网站点仍明确拒绝
    const diag = await readWebDocBrowserDiagnosticsByOwnerWcId(782)
    expect(diag.ok).toBe(false)
    if (!diag.ok) {
      expect(diag.error.code).toBe('INVALID_ARGUMENT')
    }

    closeWebDocBrowser(fakeOwner)
    mockIsDevToolsOpened.mockReturnValue(false)
    mockGetURL.mockReturnValue('https://example.com/docs')
  })

  it('revalidates main-frame HTML on open and uses reloadIgnoringCache on manual reload without clearing cookies', async () => {
    mockLoadURL.mockClear()
    mockReload.mockClear()
    mockReloadIgnoringCache.mockClear()
    mockGetURL.mockReturnValue('https://other.example.com/')

    const fakeOwner = {
      id: 783,
      isDestroyed: vi.fn(() => false),
      once: vi.fn(),
      removeListener: vi.fn(),
      getContentSize: vi.fn(() => [1280, 860]),
      contentView: {
        addChildView: vi.fn(),
        removeChildView: vi.fn(),
      },
      webContents: {
        id: 784,
        isDestroyed: vi.fn(() => false),
        getZoomFactor: vi.fn(() => 1),
        send: vi.fn(),
      },
    } as unknown as Electron.BrowserWindow

    const opened = await openWebDocBrowser(fakeOwner, {
      url: 'https://chatgpt.com/',
      bounds: { x: 240, y: 80, width: 800, height: 600 },
      visible: true,
    })
    expect(opened.ok).toBe(true)
    expect(mockLoadURL).toHaveBeenCalledWith('https://chatgpt.com/', {
      extraHeaders: WEB_DOC_MAIN_FRAME_REVALIDATE_HEADERS,
    })

    mockGetURL.mockReturnValue('https://chatgpt.com/')
    const reloaded = runWebDocBrowserCommand(fakeOwner, 'reload')
    expect(reloaded.ok).toBe(true)
    expect(mockReloadIgnoringCache).toHaveBeenCalledTimes(1)
    expect(mockReload).not.toHaveBeenCalled()

    closeWebDocBrowser(fakeOwner)
    mockGetURL.mockReturnValue('https://example.com/docs')
  })
})
