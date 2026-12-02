import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import {
  GRID_COL_WIDTH,
  GRID_FALLBACK_VIEWPORT,
  GRID_HEADER_HEIGHT,
  GRID_OVERSCAN_COLS,
  GRID_OVERSCAN_ROWS,
  GRID_ROW_HEIGHT,
  LARGE_SHEET_COL_THRESHOLD,
  LARGE_SHEET_ROW_THRESHOLD,
  computeGridWindow,
  scrollToCell,
  searchSheetCells,
  shouldDefaultToCanvas,
} from './spreadsheet-grid-window'

const range = (r: number, c: number): XLSX.Range => ({ s: { r: 0, c: 0 }, e: { r: r - 1, c: c - 1 } })

describe('表格网格窗口与整表搜索', () => {
  it('只切出可视区域加过扫描窗口，不会一次覆盖 500×100 格', () => {
    const window = computeGridWindow({
      scrollTop: 0,
      scrollLeft: 0,
      viewportWidth: 960,
      viewportHeight: 640,
      rowCount: 2000,
      colCount: 200,
    })
    expect(window.rowStart).toBe(0)
    expect(window.colStart).toBe(0)
    expect(window.rowEnd - window.rowStart).toBeLessThan(80)
    expect(window.colEnd - window.colStart).toBeLessThan(30)
    expect((window.rowEnd - window.rowStart) * (window.colEnd - window.colStart)).toBeLessThan(500 * 100)
    expect(window.padBottom).toBe((2000 - window.rowEnd) * GRID_ROW_HEIGHT)
    expect(window.padRight).toBe((200 - window.colEnd) * GRID_COL_WIDTH)
  })

  it('滚动后窗口跟随，并在可视尺寸为 0 时回退到默认视口', () => {
    const scrolled = computeGridWindow({
      scrollTop: 550 * GRID_ROW_HEIGHT,
      scrollLeft: 105 * GRID_COL_WIDTH,
      viewportWidth: 800,
      viewportHeight: 400,
      rowCount: 800,
      colCount: 150,
    })
    expect(scrolled.rowStart).toBe(550 - GRID_OVERSCAN_ROWS)
    expect(scrolled.colStart).toBe(105 - GRID_OVERSCAN_COLS)
    expect(scrolled.rowStart).toBeLessThanOrEqual(550)
    expect(scrolled.rowEnd).toBeGreaterThan(550)
    expect(scrolled.colStart).toBeLessThanOrEqual(105)
    expect(scrolled.colEnd).toBeGreaterThan(105)

    const fallback = computeGridWindow({
      scrollTop: 0,
      scrollLeft: 0,
      viewportWidth: 0,
      viewportHeight: 0,
      rowCount: 1000,
      colCount: 80,
    })
    const expectedRows = Math.ceil((GRID_FALLBACK_VIEWPORT.height - GRID_HEADER_HEIGHT) / GRID_ROW_HEIGHT) + 1 + GRID_OVERSCAN_ROWS
    expect(fallback.rowEnd).toBe(expectedRows)
    expect(fallback.rowEnd).toBeLessThan(80)
  })

  it('搜索扫描整张工作表，能命中当前 500×100 窗口之外的行列', () => {
    const rows: string[][] = Array.from({ length: 600 }, (_, r) => [`row-${r}`, 'x'])
    rows[549][0] = 'NEEDLE-ROW'
    rows[10] = [...Array.from({ length: 110 }, (_, c) => (c === 105 ? 'NEEDLE-COL' : `c${c}`))]
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Data')

    const byRow = searchSheetCells(workbook, 'Data', 'needle-row')
    expect(byRow?.rowIndices).toEqual([549])
    expect(byRow?.first).toEqual({ r: 549, c: 0 })

    const byCol = searchSheetCells(workbook, 'Data', 'NEEDLE-COL')
    expect(byCol?.rowIndices).toEqual([10])
    expect(byCol?.first).toEqual({ r: 10, c: 105 })

    expect(searchSheetCells(workbook, 'Data', '   ')).toBeNull()
    expect(searchSheetCells(workbook, 'Data', 'missing')?.rowIndices).toEqual([])
  })

  it('大表阈值与跳转滚动位置按单元格尺寸计算', () => {
    expect(shouldDefaultToCanvas(range(200, 20))).toBe(false)
    expect(shouldDefaultToCanvas(range(LARGE_SHEET_ROW_THRESHOLD + 1, 2))).toBe(true)
    expect(shouldDefaultToCanvas(range(10, LARGE_SHEET_COL_THRESHOLD + 1))).toBe(true)
    expect(shouldDefaultToCanvas(range(80, 80))).toBe(true)
    expect(scrollToCell(550, 105)).toEqual({
      scrollTop: 550 * GRID_ROW_HEIGHT,
      scrollLeft: 105 * GRID_COL_WIDTH,
    })
  })
})
