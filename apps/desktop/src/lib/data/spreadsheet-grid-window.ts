import * as XLSX from 'xlsx'

export const GRID_ROW_HEIGHT = 32
export const GRID_COL_WIDTH = 144
export const GRID_HEADER_HEIGHT = 32
export const GRID_ROW_LABEL_WIDTH = 48
export const GRID_OVERSCAN_ROWS = 8
export const GRID_OVERSCAN_COLS = 4
export const GRID_FALLBACK_VIEWPORT = { width: 960, height: 640 }
export const LARGE_SHEET_ROW_THRESHOLD = 200
export const LARGE_SHEET_COL_THRESHOLD = 40
export const LARGE_SHEET_CELL_THRESHOLD = 4000

const CELL_ADDRESS = /^[A-Z]+[1-9]\d*$/

export interface GridWindow {
  rowStart: number
  rowEnd: number
  colStart: number
  colEnd: number
  padTop: number
  padLeft: number
  padBottom: number
  padRight: number
}

export interface SheetSearchHits {
  rowIndices: number[]
  first: { r: number; c: number }
}

export function computeGridWindow(args: {
  scrollTop: number
  scrollLeft: number
  viewportWidth: number
  viewportHeight: number
  rowCount: number
  colCount: number
  overscanRows?: number
  overscanCols?: number
}): GridWindow {
  const viewportWidth = args.viewportWidth > 0 ? args.viewportWidth : GRID_FALLBACK_VIEWPORT.width
  const viewportHeight = args.viewportHeight > 0 ? args.viewportHeight : GRID_FALLBACK_VIEWPORT.height
  const overscanRows = args.overscanRows ?? GRID_OVERSCAN_ROWS
  const overscanCols = args.overscanCols ?? GRID_OVERSCAN_COLS
  const bodyHeight = Math.max(0, viewportHeight - GRID_HEADER_HEIGHT)
  const bodyWidth = Math.max(0, viewportWidth - GRID_ROW_LABEL_WIDTH)
  const firstVisibleRow = Math.max(0, Math.floor(Math.max(0, args.scrollTop) / GRID_ROW_HEIGHT))
  const firstVisibleCol = Math.max(0, Math.floor(Math.max(0, args.scrollLeft) / GRID_COL_WIDTH))
  const visibleRows = Math.ceil(bodyHeight / GRID_ROW_HEIGHT) + 1
  const visibleCols = Math.ceil(bodyWidth / GRID_COL_WIDTH) + 1
  const rowStart = Math.max(0, firstVisibleRow - overscanRows)
  const colStart = Math.max(0, firstVisibleCol - overscanCols)
  const rowEnd = Math.min(args.rowCount, firstVisibleRow + visibleRows + overscanRows)
  const colEnd = Math.min(args.colCount, firstVisibleCol + visibleCols + overscanCols)
  return {
    rowStart,
    rowEnd,
    colStart,
    colEnd,
    padTop: rowStart * GRID_ROW_HEIGHT,
    padLeft: colStart * GRID_COL_WIDTH,
    padBottom: Math.max(0, (args.rowCount - rowEnd) * GRID_ROW_HEIGHT),
    padRight: Math.max(0, (args.colCount - colEnd) * GRID_COL_WIDTH),
  }
}

export function shouldDefaultToCanvas(bounds: XLSX.Range): boolean {
  const rows = bounds.e.r + 1
  const cols = bounds.e.c + 1
  return rows > LARGE_SHEET_ROW_THRESHOLD || cols > LARGE_SHEET_COL_THRESHOLD || rows * cols > LARGE_SHEET_CELL_THRESHOLD
}

export function scrollToCell(row: number, col: number): { scrollTop: number; scrollLeft: number } {
  return { scrollTop: Math.max(0, row) * GRID_ROW_HEIGHT, scrollLeft: Math.max(0, col) * GRID_COL_WIDTH }
}

export function cellSearchText(cell: XLSX.CellObject | undefined): string {
  if (!cell) return ''
  const formatted = XLSX.utils.format_cell(cell)
  const display = formatted || (cell.v !== null && cell.v !== undefined ? String(cell.v) : '')
  const formula = cell.f ? `=${cell.f}` : ''
  return `${display}\n${formula}`
}

export function searchSheetCells(workbook: XLSX.WorkBook, sheet: string, query: string): SheetSearchHits | null {
  const needle = query.trim().toLowerCase()
  if (!needle) return null
  const ws = workbook.Sheets[sheet]
  if (!ws) return { rowIndices: [], first: { r: 0, c: 0 } }
  const rows = new Set<number>()
  let first: { r: number; c: number } | undefined
  for (const address of Object.keys(ws)) {
    if (!CELL_ADDRESS.test(address)) continue
    if (!cellSearchText(ws[address] as XLSX.CellObject).toLowerCase().includes(needle)) continue
    const pos = XLSX.utils.decode_cell(address)
    rows.add(pos.r)
    if (!first || pos.r < first.r || (pos.r === first.r && pos.c < first.c)) first = pos
  }
  const rowIndices = [...rows].sort((a, b) => a - b)
  return { rowIndices, first: first ?? { r: 0, c: 0 } }
}
