export const WEB_DOC_OVERLAY_SELECTORS = [
  '[data-slot="dialog-content"]',
  '[data-slot="alert-dialog-content"]',
  '[data-slot="sheet-content"]',
  '[data-slot="dropdown-menu-content"]',
  '[data-slot="dropdown-menu-sub-content"]',
  '[data-slot="popover-content"]',
  '[data-slot="hover-card-content"]',
  '[data-slot="menubar-content"]',
  '[data-slot="menubar-sub-content"]',
  '[data-slot="context-menu-content"]',
  '[data-slot="select-content"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-testid="floating-ai-hud"]',
].join(',')

export interface RectLike {
  left: number
  top: number
  width: number
  height: number
  right?: number
  bottom?: number
}

/**
 * 判断两个屏幕矩形是否存在严格正面积的二维交集（仅贴边相切不算遮挡）。
 */
export function rectsIntersect(a: RectLike, b: RectLike): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) {
    return false
  }
  const aRight = a.right ?? a.left + a.width
  const aBottom = a.bottom ?? a.top + a.height
  const bRight = b.right ?? b.left + b.width
  const bBottom = b.bottom ?? b.top + b.height
  return a.left < bRight && aRight > b.left && a.top < bBottom && aBottom > b.top
}

function isElementVisibleForOverlay(element: HTMLElement): boolean {
  if (element.dataset.state === 'closed') return false
  if (element.hasAttribute('hidden') || element.closest('[hidden]') !== null) return false
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false
    }
  }
  return true
}

/**
 * 检查当前是否存在与原网页宿主容器 `hostElement` 几何重叠的可见 DOM 浮层或全局文件拖放蒙层。
 * 点击旁侧 AI 面板、文件树或顶栏中未覆盖网页区域的菜单/下拉框时返回 `false`，避免无故暂避网页视图。
 */
export function hasOverlappingDomOverlay(hostElement: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false
  if (document.documentElement.dataset.fileDragging === 'true') return true
  if (!hostElement) return false

  const hostRect = hostElement.getBoundingClientRect()
  if (hostRect.width <= 0 || hostRect.height <= 0) return false

  const candidates = document.querySelectorAll<HTMLElement>(WEB_DOC_OVERLAY_SELECTORS)
  for (const candidate of candidates) {
    if (candidate === hostElement || hostElement.contains(candidate)) continue
    if (!isElementVisibleForOverlay(candidate)) continue
    const candidateRect = candidate.getBoundingClientRect()
    if (rectsIntersect(hostRect, candidateRect)) {
      return true
    }
  }
  return false
}
