import { err, type AppError, type Result } from '@montree/contracts'
import type {
  ResourceBrowserCommand,
  ResourceBrowserState,
  ResourceDownloadItem,
  ResourceOpenFileRequest,
  ResourceSlot,
  ResourceSlotCreatePayload,
  ResourceSlotUpdatePayload,
} from '../../contracts/resource-slots'

function missingBridge<T>(): Result<T, AppError> {
  return err({ code: 'API_UNAVAILABLE', message: '请在 Electron 桌面端中管理外部资源槽位' })
}

function getBridge() {
  return typeof window !== 'undefined' ? window.montreeResourceSlots : undefined
}

export const resourceSlotsApi = {
  async list(): Promise<Result<ResourceSlot[], AppError>> {
    const api = getBridge()
    if (!api) return missingBridge()
    return api.list()
  },

  async create(payload: ResourceSlotCreatePayload): Promise<Result<ResourceSlot, AppError>> {
    const api = getBridge()
    if (!api) return missingBridge()
    return api.create(payload)
  },

  async update(payload: ResourceSlotUpdatePayload): Promise<Result<ResourceSlot, AppError>> {
    const api = getBridge()
    if (!api) return missingBridge()
    return api.update(payload)
  },

  async remove(slotId: string): Promise<Result<void, AppError>> {
    const api = getBridge()
    if (!api) return missingBridge()
    return api.remove(slotId)
  },

  async open(payload: { slotId: string; workspaceRoot?: string }): Promise<Result<ResourceSlot, AppError>> {
    const api = getBridge()
    if (!api) return missingBridge()
    return api.open(payload)
  },

  async close(slotId: string): Promise<Result<void, AppError>> {
    const api = getBridge()
    if (!api) return missingBridge()
    return api.close(slotId)
  },

  async clearSession(slotId: string): Promise<Result<void, AppError>> {
    const api = getBridge()
    if (!api) return missingBridge()
    return api.clearSession(slotId)
  },

  async resetSlot(slotId: string): Promise<Result<ResourceSlot, AppError>> {
    const api = getBridge()
    if (!api) return missingBridge()
    return api.resetSlot(slotId)
  },

  async listDownloads(): Promise<Result<ResourceDownloadItem[], AppError>> {
    const api = getBridge()
    if (!api) return missingBridge()
    return api.listDownloads()
  },

  async openDownloadedFile(payload: { filePath: string; slotId?: string }): Promise<Result<void, AppError>> {
    const api = getBridge()
    if (!api) return missingBridge()
    return api.openDownloadedFile(payload)
  },

  async revealDownloadedFile(filePath: string): Promise<Result<void, AppError>> {
    const api = getBridge()
    if (!api) return missingBridge()
    return api.revealDownloadedFile(filePath)
  },

  async pickDownloadDir(): Promise<Result<string, AppError>> {
    const api = getBridge()
    if (!api) return missingBridge()
    return api.pickDownloadDir()
  },

  async browserGetState(slotId: string): Promise<Result<ResourceBrowserState, AppError>> {
    const api = getBridge()
    if (!api) return missingBridge()
    return api.browserGetState(slotId)
  },

  async browserCommand(slotId: string, command: ResourceBrowserCommand): Promise<Result<void, AppError>> {
    const api = getBridge()
    if (!api) return missingBridge()
    return api.browserCommand(slotId, command)
  },

  onBrowserState(callback: (state: ResourceBrowserState) => void): () => void {
    const api = getBridge()
    if (!api) return () => undefined
    return api.onBrowserState(callback)
  },

  onDownloadEvent(callback: (item: ResourceDownloadItem) => void): () => void {
    const api = getBridge()
    if (!api) return () => undefined
    return api.onDownloadEvent(callback)
  },

  onOpenFileRequest(callback: (request: ResourceOpenFileRequest) => void): () => void {
    const api = getBridge()
    if (!api) return () => undefined
    return api.onOpenFileRequest(callback)
  },
}
