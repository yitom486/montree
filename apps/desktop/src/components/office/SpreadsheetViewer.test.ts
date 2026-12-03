// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./UniverSheetViewer', () => ({
  UniverSheetViewer: (props: { readOnly?: boolean }) =>
    createElement('div', { 'data-testid': 'univer-stub' }, props.readOnly ? '只读预览画布' : '可编辑画布'),
}))

import { SpreadsheetViewer } from './SpreadsheetViewer'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function csvGrid(rows: number, cols: number, planted: Array<{ r: number; c: number; value: string }> = []): string {
  const table = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => `r${r}c${c}`))
  for (const cell of planted) table[cell.r][cell.c] = cell.value
  return table.map((row) => row.join(',')).join('\n')
}

function cellInputs(host: HTMLElement): HTMLInputElement[] {
  return Array.from(host.querySelectorAll('input[aria-label*="!"]')) as HTMLInputElement[]
}

describe('电子表格网格体验', () => {
  let host: HTMLDivElement
  let root: Root
  let queryClient: QueryClient

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    queryClient = new QueryClient()
  })

  afterEach(() => {
    act(() => root.unmount())
    queryClient.clear()
    host.remove()
  })

  async function render(content: string, filePath = '/tmp/sheet.csv') {
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(SpreadsheetViewer, { filePath, content })))
      await Promise.resolve()
    })
  }

  async function showGrid() {
    const toggle = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === '数据网格')
    if (!toggle) return
    await act(async () => {
      toggle.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
    })
  }

  it('大表默认进入只读画布，切回网格后也不会一次挂满 500×100 个输入框', async () => {
    await render(csvGrid(600, 8))
    expect(host.querySelector('[data-testid="univer-stub"]')).not.toBeNull()
    expect(host.textContent).toContain('只读预览')
    expect(host.textContent).toContain('画布为只读预览')

    await showGrid()
    const grid = host.querySelector('[data-spreadsheet-grid="windowed"]') as HTMLElement | null
    expect(grid).not.toBeNull()
    const rendered = cellInputs(host).length
    expect(rendered).toBeGreaterThan(0)
    expect(rendered).toBeLessThan(80 * 20)
    expect(rendered).toBeLessThan(500 * 8)
    expect(Number(grid!.dataset.rowEnd) - Number(grid!.dataset.rowStart)).toBeLessThan(80)
  })

  it('搜索会扫整表，能找到默认可见窗口之外的单元格', async () => {
    const content = csvGrid(600, 110, [
      { r: 549, c: 2, value: 'NEEDLE-ROW' },
      { r: 12, c: 105, value: 'NEEDLE-COL' },
    ])
    await render(content)
    await showGrid()

    const search = host.querySelector('input[aria-label="搜索表格"]') as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(search, 'NEEDLE-ROW')
      search.dispatchEvent(new Event('input', { bubbles: true }))
      await Promise.resolve()
    })
    expect(cellInputs(host).some((input) => input.value === 'NEEDLE-ROW' || input.getAttribute('aria-label')?.endsWith('C550'))).toBe(true)
    expect(host.textContent).toContain('已匹配 1 行')

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(search, 'NEEDLE-COL')
      search.dispatchEvent(new Event('input', { bubbles: true }))
      await Promise.resolve()
    })
    expect(cellInputs(host).some((input) => input.getAttribute('aria-label')?.endsWith('DB13'))).toBe(true)
  })

  it('小表仍直接进入可编辑网格并保留公式栏', async () => {
    await render('name,value\na,1')
    expect(host.querySelector('[data-testid="univer-stub"]')).toBeNull()
    expect(host.querySelector('input[aria-label="公式栏"]')).not.toBeNull()
    expect(cellInputs(host).length).toBeGreaterThan(0)
  })
})
