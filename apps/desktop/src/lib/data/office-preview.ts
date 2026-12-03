/** Word / PPT 预览的纯逻辑：缩放、查找，以及 PPT 高保真预览与现有文档模型的 ID 映射。 */

export const OFFICE_PREVIEW_ZOOM_MIN = 50
export const OFFICE_PREVIEW_ZOOM_MAX = 200
export const OFFICE_PREVIEW_ZOOM_STEP = 10

export type SilurusCjkFallback = 'auto' | 'sc' | 'tc' | 'hk' | 'jp' | 'kr'

/** montree 以简体中文为主；silurus 在缺少 locale 时 auto 可能落到 jp。 */
export const SILURUS_CJK_FALLBACK: SilurusCjkFallback = 'sc'

export const SILURUS_LOAD_OPTIONS = {
  cjkFallback: SILURUS_CJK_FALLBACK,
} as const

export function clampOfficePreviewZoom(zoom: number, min = OFFICE_PREVIEW_ZOOM_MIN, max = OFFICE_PREVIEW_ZOOM_MAX): number {
  if (!Number.isFinite(zoom)) return 100
  return Math.min(max, Math.max(min, Math.round(zoom / OFFICE_PREVIEW_ZOOM_STEP) * OFFICE_PREVIEW_ZOOM_STEP))
}

/** Chromium / Electron 的 CSS zoom 会参与布局，滚动高度与缩放一致；transform: scale 不会。 */
export function officePreviewZoomStyle(zoom: number): { zoom?: number } {
  const value = clampOfficePreviewZoom(zoom)
  return value === 100 ? {} : { zoom: value / 100 }
}

export function officePreviewZoomFromWheel(current: number, deltaY: number): number {
  return clampOfficePreviewZoom(current + (deltaY < 0 ? OFFICE_PREVIEW_ZOOM_STEP : -OFFICE_PREVIEW_ZOOM_STEP))
}

export interface HtmlFindMatch {
  index: number
  text: string
}

const FIND_MARK = 'data-office-find-mark'
const FIND_ACTIVE = 'data-office-find-active'

function clearFindMarks(root: HTMLElement): void {
  for (const mark of Array.from(root.querySelectorAll(`mark[${FIND_MARK}]`))) {
    const parent = mark.parentNode
    if (!parent) continue
    parent.replaceChild(document.createTextNode(mark.textContent ?? ''), mark)
    parent.normalize()
  }
}

export function clearHtmlFind(root: HTMLElement | null): void {
  if (root) clearFindMarks(root)
}

/** 在已渲染的 HTML 预览中查找并高亮（用于 docx-preview 等 DOM 引擎）。 */
export function applyHtmlFind(root: HTMLElement | null, query: string): HtmlFindMatch[] {
  if (!root) return []
  clearFindMarks(root)
  const needle = query.trim()
  if (!needle) return []
  const matches: HtmlFindMatch[] = []
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  while (walker.nextNode()) nodes.push(walker.currentNode as Text)
  const lower = needle.toLowerCase()
  for (const node of nodes) {
    const value = node.data
    if (!value) continue
    const haystack = value.toLowerCase()
    let from = 0
    let found = haystack.indexOf(lower, from)
    if (found < 0) continue
    const parts: Array<string | HTMLElement> = []
    let cursor = 0
    while (found >= 0) {
      if (found > cursor) parts.push(value.slice(cursor, found))
      const mark = root.ownerDocument.createElement('mark')
      mark.setAttribute(FIND_MARK, '1')
      mark.className = 'rounded-sm bg-yellow-300/80 text-inherit dark:bg-yellow-500/50'
      mark.textContent = value.slice(found, found + needle.length)
      parts.push(mark)
      matches.push({ index: matches.length, text: mark.textContent ?? '' })
      cursor = found + needle.length
      found = haystack.indexOf(lower, cursor)
    }
    if (cursor < value.length) parts.push(value.slice(cursor))
    const parent = node.parentNode
    if (!parent) continue
    for (const part of parts) parent.insertBefore(typeof part === 'string' ? root.ownerDocument.createTextNode(part) : part, node)
    parent.removeChild(node)
  }
  return matches
}

export function activateHtmlFindMatch(root: HTMLElement | null, index: number): boolean {
  if (!root) return false
  const marks = Array.from(root.querySelectorAll<HTMLElement>(`mark[${FIND_MARK}]`))
  for (const mark of marks) mark.removeAttribute(FIND_ACTIVE)
  const target = marks[index]
  if (!target) return false
  target.setAttribute(FIND_ACTIVE, '1')
  target.classList.add('ring-2', 'ring-primary')
  for (const mark of marks) if (mark !== target) mark.classList.remove('ring-2', 'ring-primary')
  target.scrollIntoView({ block: 'center', behavior: 'smooth' })
  return true
}

export interface SilurusElementRef {
  shapeId?: string
  origin?: string
}

/** 把 silurus 命中的 shapeId 映射到 PresentationDocument 元素 ID（母版/版式继承为 part:id）。 */
export function mapSilurusElementToDocumentId(context: SilurusElementRef | null | undefined, documentIds: readonly string[]): string | null {
  const shapeId = context?.shapeId
  if (!shapeId) return null
  const suffix = `:${shapeId}`
  const candidates = [...new Set(documentIds.filter((id) => {
    if (id === shapeId) return context.origin !== 'layout' && context.origin !== 'master'
    if (!id.endsWith(suffix) || context.origin === 'slide') return false
    const part = id.slice(0, -suffix.length)
    if (context.origin === 'master') return /(?:^|\/)slideMasters\//.test(part)
    if (context.origin === 'layout') return /(?:^|\/)slideLayouts\//.test(part)
    return true
  }))]
  return candidates.length === 1 ? candidates[0] : null
}

export function describeSilurusLoadError(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
  if (code === 'encrypted') return '文件已加密，当前预览不支持输入密码，请在系统 PowerPoint 或 WPS 中打开'
  if (code === 'invalid-password') return '密码不正确'
  if (code === 'unsupported-encryption') return '该加密方式暂不支持预览，请在系统 Office 中打开'
  return error instanceof Error ? error.message : String(error)
}
