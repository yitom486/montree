import type { AppError, Result } from '@montree/contracts'

export type AppZoomDirection = 'in' | 'out' | 'reset'

export const MIN_APP_ZOOM_FACTOR = 0.8
export const MAX_APP_ZOOM_FACTOR = 1.5

export const APP_ZOOM_IPC = {
  adjust: 'app:adjust-zoom',
} as const

export interface AppZoomResult {
  factor: number
}

export interface WindowZoomAPI {
  adjust: (direction: AppZoomDirection) => Promise<Result<AppZoomResult, AppError>>
}
