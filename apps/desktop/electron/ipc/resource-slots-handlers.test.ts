import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RESOURCE_SLOTS_IPC } from '../../contracts/resource-slots'

type HandlerFn = (event: unknown, ...args: unknown[]) => unknown

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, HandlerFn>(),
  trustedMain: false,
  trustedChrome: false,
  listSlots: vi.fn(() => []),
  createSlot: vi.fn(),
  updateSlot: vi.fn(),
  listDownloads: vi.fn(() => []),
  syncRuntime: vi.fn(async () => {}),
  openBrowser: vi.fn(async () => ({ ok: true, value: { id: 's1' } })),
  openFile: vi.fn(() => ({ ok: true, value: undefined })),
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    fromWebContents: () => null,
    getFocusedWindow: () => null,
  },
  dialog: {
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
  },
  ipcMain: {
    handle: (channel: string, fn: HandlerFn) => {
      mocks.handlers.set(channel, fn)
    },
  },
}))

vi.mock('../window/window-session', () => ({
  getWindowSessionByWebContents: () => (mocks.trustedMain ? { window: {} } : undefined),
}))

vi.mock('../services/resource-slots/resource-slot-store', () => ({
  listResourceSlots: mocks.listSlots,
  createResourceSlot: mocks.createSlot,
  updateResourceSlot: mocks.updateSlot,
  listResourceDownloads: mocks.listDownloads,
}))

vi.mock('../services/resource-slots/resource-browser-manager', () => ({
  isResourceBrowserWebContents: () => mocks.trustedChrome,
  syncUpdatedSlotRuntime: mocks.syncRuntime,
  openSlotBrowser: mocks.openBrowser,
  closeSlotBrowser: vi.fn(() => ({ ok: true, value: undefined })),
  clearSlotSessionData: vi.fn(async () => ({ ok: true, value: undefined })),
  resetResourceSlot: vi.fn(async () => ({ ok: true, value: { id: 's1' } })),
  removeResourceSlotAndData: vi.fn(async () => ({ ok: true, value: undefined })),
  getSlotBrowserState: vi.fn(() => ({ ok: true, value: {} })),
  executeSlotBrowserCommand: vi.fn(async () => ({ ok: true, value: undefined })),
  openDownloadedFileInMainWindow: mocks.openFile,
  revealDownloadedFileInFolder: vi.fn(() => ({ ok: true, value: undefined })),
}))

import { registerResourceSlotsHandlers } from './resource-slots-handlers'

function fakeEvent(sameFrame = true) {
  const mainFrame = { id: 'main' }
  return {
    sender: { id: 101, isDestroyed: () => false, mainFrame },
    senderFrame: sameFrame ? mainFrame : { id: 'sub' },
  }
}

describe('resource-slots-handlers', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    mocks.trustedMain = false
    mocks.trustedChrome = false
    vi.clearAllMocks()
    registerResourceSlotsHandlers()
  })

  it('rejects untrusted senders and subframes with FORBIDDEN', async () => {
    const list = mocks.handlers.get(RESOURCE_SLOTS_IPC.list)!
    expect(await list(fakeEvent())).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } })

    mocks.trustedMain = true
    expect(await list(fakeEvent(false))).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } })

    expect(await list(fakeEvent(true))).toEqual({ ok: true, value: [] })
  })

  it('allows trusted resource browser chrome window and syncs runtime on update', async () => {
    mocks.trustedChrome = true
    const slot = { id: 's1', name: 'Test', entryUrl: 'https://example.org', partition: 'persist:resource-s1' }
    mocks.updateSlot.mockReturnValue({ ok: true, value: slot })

    const update = mocks.handlers.get(RESOURCE_SLOTS_IPC.update)!
    const res = await update(fakeEvent(), { id: 's1', entryUrl: 'https://example.org' })
    expect(res).toEqual({ ok: true, value: slot })
    expect(mocks.syncRuntime).toHaveBeenCalledWith(slot)

    const openFile = mocks.handlers.get(RESOURCE_SLOTS_IPC.openDownloadedFile)!
    expect(await openFile(fakeEvent(), { filePath: '' })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' },
    })
    expect(await openFile(fakeEvent(), { filePath: '/tmp/book.epub', slotId: 's1' })).toEqual({
      ok: true,
      value: undefined,
    })
    expect(mocks.openFile).toHaveBeenCalledWith({ filePath: '/tmp/book.epub', slotId: 's1' })
  })
})
