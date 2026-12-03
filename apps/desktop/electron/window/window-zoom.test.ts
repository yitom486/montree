import { describe, expect, it, vi } from 'vitest'
import {
  MAX_APP_ZOOM_FACTOR,
  MIN_APP_ZOOM_FACTOR,
  applyWindowZoom,
  clampAppZoomFactor,
  computeNextAppZoomFactor,
} from './window-zoom'

describe('window-zoom', () => {
  it('clamps zoom factor strictly within [0.8, 1.5]', () => {
    expect(clampAppZoomFactor(0.3)).toBe(MIN_APP_ZOOM_FACTOR)
    expect(clampAppZoomFactor(2.5)).toBe(MAX_APP_ZOOM_FACTOR)
    expect(clampAppZoomFactor(Number.NaN)).toBe(1.0)
    expect(clampAppZoomFactor(1.154)).toBe(1.15)
  })

  it('computes next zoom factor and stops at bounds', () => {
    expect(computeNextAppZoomFactor(1.0, 'in')).toBe(1.1)
    expect(computeNextAppZoomFactor(1.45, 'in')).toBe(1.5)
    expect(computeNextAppZoomFactor(1.5, 'in')).toBe(1.5)
    expect(computeNextAppZoomFactor(1.0, 'out')).toBe(0.9)
    expect(computeNextAppZoomFactor(0.85, 'out')).toBe(0.8)
    expect(computeNextAppZoomFactor(0.8, 'out')).toBe(0.8)
    expect(computeNextAppZoomFactor(1.3, 'reset')).toBe(1.0)
  })

  it('applies computed zoom factor to webContents and ignores destroyed webContents', () => {
    let factor = 1.0
    const wc = {
      isDestroyed: () => false,
      getZoomFactor: () => factor,
      setZoomFactor: vi.fn((next: number) => {
        factor = next
      }),
    }

    expect(applyWindowZoom(wc, 'in')).toBe(1.1)
    expect(wc.setZoomFactor).toHaveBeenCalledWith(1.1)
    expect(applyWindowZoom(wc, 'reset')).toBe(1.0)

    const destroyedWc = {
      isDestroyed: () => true,
      getZoomFactor: () => 1.2,
      setZoomFactor: vi.fn(),
    }
    expect(applyWindowZoom(destroyedWc, 'in')).toBe(1.0)
    expect(destroyedWc.setZoomFactor).not.toHaveBeenCalled()
  })
})
