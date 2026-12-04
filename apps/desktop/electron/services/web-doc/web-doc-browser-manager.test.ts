import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: class {},
  WebContentsView: class {},
  app: {
    getPath: vi.fn(() => '/tmp/downloads'),
  },
  session: {
    fromPartition: vi.fn(),
  },
}))

import {
  clampWebDocBrowserZoom,
  isAllowedWebDocBrowserNavigation,
  normalizeBrowserBounds,
  scaleBoundsForZoom,
  shouldIgnoreLoadFailure,
  WEB_DOC_BROWSER_EXTRACT_SCRIPT,
  WEB_DOC_BROWSER_SNAPSHOT_SCRIPT,
} from './web-doc-browser-manager'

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

  it('ships valid self-contained read-only extract & snapshot scripts', () => {
    expect(() => new Function(`return ${WEB_DOC_BROWSER_EXTRACT_SCRIPT}`)).not.toThrow()
    expect(() => new Function(`return ${WEB_DOC_BROWSER_SNAPSHOT_SCRIPT}`)).not.toThrow()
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
})
