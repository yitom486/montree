import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: class {},
  WebContentsView: class {},
  session: {
    fromPartition: vi.fn(),
  },
}))

import {
  clampWebDocBrowserZoom,
  normalizeBrowserBounds,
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
})
