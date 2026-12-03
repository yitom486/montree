// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'

const { createUniver } = vi.hoisted(() => ({ createUniver: vi.fn() }))

vi.mock('@univerjs/presets', () => ({
  LocaleType: { ZH_CN: 'zhCN', EN_US: 'enUS' },
  createUniver,
}))
vi.mock('@univerjs/preset-sheets-core', () => ({
  UniverSheetsCorePreset: () => ({}),
}))
vi.mock('@univerjs/preset-sheets-core/locales/zh-CN', () => ({ default: {} }))
vi.mock('@univerjs/preset-sheets-core/locales/en-US', () => ({ default: {} }))
vi.mock('@univerjs/preset-sheets-core/lib/index.css', () => ({}))

import { UniverSheetViewer } from './UniverSheetViewer'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function workbook(): XLSX.WorkBook {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['a', 'b'], ['1', '2']]), 'Sheet1')
  return book
}

function okUniver() {
  return {
    univer: { dispose: vi.fn() },
    univerAPI: {
      createWorkbook: () => ({ setEditable: vi.fn() }),
      addEvent: vi.fn(),
      Event: { SelectionChanged: 'SelectionChanged' },
    },
  }
}

describe('Univer 画布预览', () => {
  let host: HTMLDivElement
  let root: Root
  let queryClient: QueryClient

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    queryClient = new QueryClient()
    createUniver.mockReset()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    act(() => root.unmount())
    queryClient.clear()
    host.remove()
    vi.restoreAllMocks()
  })

  async function render(props: Record<string, unknown> = {}) {
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(UniverSheetViewer, { workbook: workbook(), filePath: '/tmp/a.xlsx', readOnly: true, ...props })))
      await Promise.resolve()
    })
  }

  it('只读预览会标明无法在画布里改数据', async () => {
    createUniver.mockReturnValue(okUniver())
    await render({ readOnly: true })
    expect(host.textContent).toContain('只读预览')
    expect(host.textContent).toContain('UNIVER EXCEL 画布')
  })

  it('引擎失败时重试只重新初始化画布，不刷新整个窗口', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload })
    createUniver.mockImplementation(() => { throw new Error('引擎启动失败') })
    await render()
    expect(host.textContent).toContain('引擎启动失败')
    const retry = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('重试'))
    expect(retry).toBeTruthy()

    createUniver.mockImplementation(() => okUniver())
    await act(async () => {
      retry!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
    })

    expect(reload).not.toHaveBeenCalled()
    expect(createUniver).toHaveBeenCalledTimes(2)
    expect(host.textContent).not.toContain('引擎启动失败')
  })
})
