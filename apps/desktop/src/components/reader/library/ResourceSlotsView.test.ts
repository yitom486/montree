// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResourceDownloadItem, ResourceSlot } from '../../../../contracts/resource-slots'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  slots: [] as ResourceSlot[],
  downloads: [] as ResourceDownloadItem[],
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  open: vi.fn(),
  clearSession: vi.fn(),
  resetSlot: vi.fn(),
  remove: vi.fn(),
  listDownloads: vi.fn(),
  openDownloadedFile: vi.fn(),
  revealDownloadedFile: vi.fn(),
}))

vi.mock('@/api/resource-slots-api', () => ({
  resourceSlotsApi: {
    list: (...args: unknown[]) => mocks.list(...args),
    create: (...args: unknown[]) => mocks.create(...args),
    update: (...args: unknown[]) => mocks.update(...args),
    remove: (...args: unknown[]) => mocks.remove(...args),
    open: (...args: unknown[]) => mocks.open(...args),
    close: vi.fn(),
    clearSession: (...args: unknown[]) => mocks.clearSession(...args),
    resetSlot: (...args: unknown[]) => mocks.resetSlot(...args),
    listDownloads: (...args: unknown[]) => mocks.listDownloads(...args),
    openDownloadedFile: (...args: unknown[]) => mocks.openDownloadedFile(...args),
    revealDownloadedFile: (...args: unknown[]) => mocks.revealDownloadedFile(...args),
    pickDownloadDir: vi.fn(),
    browserGetState: vi.fn(),
    browserCommand: vi.fn(),
    onBrowserState: () => () => undefined,
    onDownloadEvent: () => () => undefined,
    onOpenFileRequest: () => () => undefined,
  },
}))

import { ResourceSlotsView } from './ResourceSlotsView'

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 10))
  })
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('ResourceSlotsView', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    mocks.slots = []
    mocks.downloads = []
    vi.clearAllMocks()
    mocks.list.mockImplementation(async () => ({ ok: true, value: mocks.slots }))
    mocks.listDownloads.mockImplementation(async () => ({ ok: true, value: mocks.downloads }))
    mocks.create.mockImplementation(async (payload: { name: string; entryUrl: string }) => {
      const slot: ResourceSlot = {
        id: 'slot001',
        name: payload.name,
        entryUrl: payload.entryUrl,
        partition: 'persist:resource-slot001',
        rememberLastUrl: true,
        proxyMode: 'system',
        downloadTarget: 'library',
        createdAt: 1,
        updatedAt: 1,
      }
      mocks.slots = [slot]
      return { ok: true, value: slot }
    })
    mocks.update.mockImplementation(async (payload: { id: string; entryUrl?: string; name?: string }) => {
      const prev = mocks.slots[0]!
      const next = { ...prev, ...payload }
      mocks.slots = [next]
      return { ok: true, value: next }
    })
    mocks.open.mockResolvedValue({ ok: true, value: {} })
    mocks.openDownloadedFile.mockResolvedValue({ ok: true, value: undefined })

    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  function renderView(workspaceRoot?: string) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    return act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(ResourceSlotsView, { workspaceRoot, searchQuery: '' }),
        ),
      )
    })
  }

  it('renders empty state and creates a new resource slot', async () => {
    await renderView()
    await flushUi()

    expect(host.textContent).toContain('还没有配置外部资源槽位')

    const createBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('创建第一个资源槽位'),
    )!
    await act(async () => createBtn.click())

    const nameInput = host.querySelector(
      'input[placeholder="例如：我的个人书库 / arXiv"]',
    ) as HTMLInputElement
    const urlInput = host.querySelector('input[placeholder="https://example.org"]') as HTMLInputElement
    act(() => {
      setInputValue(nameInput, '公共书源')
      setInputValue(urlInput, 'https://openlibrary.org')
    })

    const saveBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('保存槽位'),
    )!
    await act(async () => saveBtn.click())
    await flushUi()

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: '公共书源',
        entryUrl: 'https://openlibrary.org',
      }),
    )
    expect(host.textContent).toContain('persist:resource-slot001')
  })

  it('edits slot entryUrl while displaying immutable partition and opens downloads in reader', async () => {
    mocks.slots = [
      {
        id: 'slotabc',
        name: '测试书库',
        entryUrl: 'https://old.example.org',
        partition: 'persist:resource-slotabc',
        rememberLastUrl: true,
        proxyMode: 'system',
        downloadTarget: 'workspace',
        createdAt: 1,
        updatedAt: 1,
      },
    ]
    mocks.downloads = [
      {
        id: 'dl1',
        slotId: 'slotabc',
        slotName: '测试书库',
        fileName: 'Sample.epub',
        savePath: '/tmp/ws/Downloads/Sample.epub',
        url: 'https://old.example.org/book.epub',
        mimeType: 'application/epub+zip',
        receivedBytes: 2048,
        totalBytes: 2048,
        state: 'completed',
        supportedByMontree: true,
        startedAt: 10,
        completedAt: 20,
      },
    ]

    await renderView('/tmp/ws')
    await flushUi()

    expect(host.textContent).toContain('persist:resource-slotabc')

    const openBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('打开浏览'),
    )!
    await act(async () => openBtn.click())
    expect(mocks.open).toHaveBeenCalledWith({ slotId: 'slotabc', workspaceRoot: '/tmp/ws' })

    const editBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('编辑入口'),
    )!
    await act(async () => editBtn.click())
    expect(host.textContent).toContain('固定分区：persist:resource-slotabc')

    const urlInput = host.querySelector('input[placeholder="https://example.org"]') as HTMLInputElement
    act(() => setInputValue(urlInput, 'https://new-mirror.example.net'))

    const saveBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('保存槽位'),
    )!
    await act(async () => saveBtn.click())
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'slotabc',
        entryUrl: 'https://new-mirror.example.net',
      }),
    )

    const readerBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('在阅读器打开'),
    )!
    await act(async () => readerBtn.click())
    expect(mocks.openDownloadedFile).toHaveBeenCalledWith({
      filePath: '/tmp/ws/Downloads/Sample.epub',
      slotId: 'slotabc',
    })
  })
})
