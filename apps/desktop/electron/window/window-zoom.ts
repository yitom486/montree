import { MAX_APP_ZOOM_FACTOR, MIN_APP_ZOOM_FACTOR, type AppZoomDirection } from '../../contracts/window-zoom'

export { MAX_APP_ZOOM_FACTOR, MIN_APP_ZOOM_FACTOR, type AppZoomDirection }
export const APP_ZOOM_STEP = 0.1

export function clampAppZoomFactor(factor: number): number {
  if (!Number.isFinite(factor)) return 1.0
  return Math.min(MAX_APP_ZOOM_FACTOR, Math.max(MIN_APP_ZOOM_FACTOR, Number(factor.toFixed(2))))
}

export function computeNextAppZoomFactor(current: number, direction: AppZoomDirection): number {
  if (direction === 'reset') return 1.0
  const base = Number.isFinite(current) ? current : 1.0
  const delta = direction === 'in' ? APP_ZOOM_STEP : -APP_ZOOM_STEP
  return clampAppZoomFactor(base + delta)
}

export interface ZoomableWebContents {
  isDestroyed?: () => boolean
  getZoomFactor: () => number
  setZoomFactor: (factor: number) => void
}

export function applyWindowZoom(webContents: ZoomableWebContents, direction: AppZoomDirection): number {
  if (webContents.isDestroyed?.()) return 1.0
  const next = computeNextAppZoomFactor(webContents.getZoomFactor(), direction)
  webContents.setZoomFactor(next)
  return next
}
