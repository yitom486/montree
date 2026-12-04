import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { err, ok, type AppError, type Result } from '@montree/contracts'
import {
  RESOURCE_SLOTS_IPC,
  type ResourceBrowserCommand,
  type ResourceSlotCreatePayload,
  type ResourceSlotUpdatePayload,
} from '../../contracts/resource-slots'
import { getWindowSessionByWebContents } from '../window/window-session'
import {
  createResourceSlot,
  listResourceDownloads,
  listResourceSlots,
  updateResourceSlot,
} from '../services/resource-slots/resource-slot-store'
import {
  clearSlotSessionData,
  closeSlotBrowser,
  executeSlotBrowserCommand,
  getSlotBrowserState,
  isResourceBrowserWebContents,
  openDownloadedFileInMainWindow,
  openSlotBrowser,
  removeResourceSlotAndData,
  resetResourceSlot,
  revealDownloadedFileInFolder,
  syncUpdatedSlotRuntime,
} from '../services/resource-slots/resource-browser-manager'

function isTrustedResourceSlotSender(event: IpcMainInvokeEvent): boolean {
  const sender = event.sender
  if (!sender || sender.isDestroyed()) return false
  if (event.senderFrame !== sender.mainFrame) return false
  return Boolean(getWindowSessionByWebContents(sender) || isResourceBrowserWebContents(sender))
}

function rejectUntrusted<T>(): Result<T, AppError> {
  return err({ code: 'FORBIDDEN', message: '仅受信任的 Montree 窗口可执行外部资源操作' })
}

export function registerResourceSlotsHandlers(): void {
  ipcMain.handle(RESOURCE_SLOTS_IPC.list, (event) => {
    if (!isTrustedResourceSlotSender(event)) return rejectUntrusted()
    return ok(listResourceSlots())
  })

  ipcMain.handle(RESOURCE_SLOTS_IPC.create, (event, payload: ResourceSlotCreatePayload) => {
    if (!isTrustedResourceSlotSender(event)) return rejectUntrusted()
    if (!payload || typeof payload !== 'object') {
      return err({ code: 'INVALID_ARGUMENT', message: '无效的资源槽位配置' })
    }
    return createResourceSlot(payload)
  })

  ipcMain.handle(RESOURCE_SLOTS_IPC.update, async (event, payload: ResourceSlotUpdatePayload) => {
    if (!isTrustedResourceSlotSender(event)) return rejectUntrusted()
    if (!payload || typeof payload.id !== 'string' || !payload.id.trim()) {
      return err({ code: 'INVALID_ARGUMENT', message: '缺少资源槽位 ID' })
    }
    const updated = updateResourceSlot(payload)
    if (updated.ok) {
      await syncUpdatedSlotRuntime(updated.value)
    }
    return updated
  })

  ipcMain.handle(RESOURCE_SLOTS_IPC.remove, async (event, slotId: string) => {
    if (!isTrustedResourceSlotSender(event)) return rejectUntrusted()
    if (typeof slotId !== 'string' || !slotId.trim()) {
      return err({ code: 'INVALID_ARGUMENT', message: '缺少资源槽位 ID' })
    }
    return removeResourceSlotAndData(slotId.trim())
  })

  ipcMain.handle(
    RESOURCE_SLOTS_IPC.open,
    async (event, payload: { slotId: string; workspaceRoot?: string }) => {
      if (!isTrustedResourceSlotSender(event)) return rejectUntrusted()
      const slotId = typeof payload?.slotId === 'string' ? payload.slotId.trim() : ''
      if (!slotId) {
        return err({ code: 'INVALID_ARGUMENT', message: '缺少资源槽位 ID' })
      }
      return openSlotBrowser(slotId, payload.workspaceRoot)
    },
  )

  ipcMain.handle(RESOURCE_SLOTS_IPC.close, (event, slotId: string) => {
    if (!isTrustedResourceSlotSender(event)) return rejectUntrusted()
    if (typeof slotId !== 'string' || !slotId.trim()) {
      return err({ code: 'INVALID_ARGUMENT', message: '缺少资源槽位 ID' })
    }
    return closeSlotBrowser(slotId.trim())
  })

  ipcMain.handle(RESOURCE_SLOTS_IPC.clearSession, async (event, slotId: string) => {
    if (!isTrustedResourceSlotSender(event)) return rejectUntrusted()
    if (typeof slotId !== 'string' || !slotId.trim()) {
      return err({ code: 'INVALID_ARGUMENT', message: '缺少资源槽位 ID' })
    }
    return clearSlotSessionData(slotId.trim())
  })

  ipcMain.handle(RESOURCE_SLOTS_IPC.resetSlot, async (event, slotId: string) => {
    if (!isTrustedResourceSlotSender(event)) return rejectUntrusted()
    if (typeof slotId !== 'string' || !slotId.trim()) {
      return err({ code: 'INVALID_ARGUMENT', message: '缺少资源槽位 ID' })
    }
    return resetResourceSlot(slotId.trim())
  })

  ipcMain.handle(RESOURCE_SLOTS_IPC.listDownloads, (event) => {
    if (!isTrustedResourceSlotSender(event)) return rejectUntrusted()
    return ok(listResourceDownloads())
  })

  ipcMain.handle(
    RESOURCE_SLOTS_IPC.openDownloadedFile,
    (event, payload: { filePath: string; slotId?: string }) => {
      if (!isTrustedResourceSlotSender(event)) return rejectUntrusted()
      if (!payload || typeof payload.filePath !== 'string' || !payload.filePath.trim()) {
        return err({ code: 'INVALID_ARGUMENT', message: '缺少下载文件路径' })
      }
      return openDownloadedFileInMainWindow(payload)
    },
  )

  ipcMain.handle(RESOURCE_SLOTS_IPC.revealDownloadedFile, (event, filePath: string) => {
    if (!isTrustedResourceSlotSender(event)) return rejectUntrusted()
    if (typeof filePath !== 'string' || !filePath.trim()) {
      return err({ code: 'INVALID_ARGUMENT', message: '缺少文件路径' })
    }
    return revealDownloadedFileInFolder(filePath)
  })

  ipcMain.handle(RESOURCE_SLOTS_IPC.pickDownloadDir, async (event) => {
    if (!isTrustedResourceSlotSender(event)) return rejectUntrusted()
    const win = BrowserWindow.fromWebContents(event.sender)
    const result = await dialog.showOpenDialog(win ?? BrowserWindow.getFocusedWindow() ?? undefined!, {
      properties: ['openDirectory', 'createDirectory'],
      title: '选择资源下载保存目录',
    })
    if (result.canceled || result.filePaths.length === 0) {
      return err({ code: 'CANCELLED', message: '用户取消选择目录' })
    }
    return ok(result.filePaths[0]!)
  })

  ipcMain.handle(RESOURCE_SLOTS_IPC.browserGetState, (event, slotId: string) => {
    if (!isTrustedResourceSlotSender(event)) return rejectUntrusted()
    if (typeof slotId !== 'string' || !slotId.trim()) {
      return err({ code: 'INVALID_ARGUMENT', message: '缺少资源槽位 ID' })
    }
    return getSlotBrowserState(slotId.trim())
  })

  ipcMain.handle(
    RESOURCE_SLOTS_IPC.browserCommand,
    async (event, slotId: string, command: ResourceBrowserCommand) => {
      if (!isTrustedResourceSlotSender(event)) return rejectUntrusted()
      if (typeof slotId !== 'string' || !slotId.trim() || !command || typeof command.type !== 'string') {
        return err({ code: 'INVALID_ARGUMENT', message: '无效的浏览器控制指令' })
      }
      return executeSlotBrowserCommand(slotId.trim(), command)
    },
  )
}
