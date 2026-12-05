// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  hasOverlappingDomOverlay,
  rectsIntersect,
  type RectLike,
} from './web-doc-overlay-overlap'

function mockBoundingRect(element: HTMLElement, rect: RectLike): void {
  const fullRect: DOMRect = {
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.right ?? rect.left + rect.width,
    bottom: rect.bottom ?? rect.top + rect.height,
    toJSON: () => ({}),
  }
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(fullRect)
}

describe('web-doc-overlay-overlap', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    delete document.documentElement.dataset.fileDragging
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    delete document.documentElement.dataset.fileDragging
  })

  it('checks strict AABB intersection and ignores edge-touching or zero-area rects', () => {
    const host: RectLike = { left: 260, top: 80, width: 700, height: 600 }
    expect(rectsIntersect(host, { left: 960, top: 80, width: 220, height: 300 })).toBe(false)
    expect(rectsIntersect(host, { left: 260, top: 20, width: 700, height: 60 })).toBe(false)
    expect(rectsIntersect(host, { left: 300, top: 100, width: 0, height: 100 })).toBe(false)
    expect(rectsIntersect(host, { left: 940, top: 120, width: 200, height: 240 })).toBe(true)
  })

  it('does not trigger for dropdowns/menus in non-overlapping sidebars or top bar', () => {
    const host = document.createElement('div')
    mockBoundingRect(host, { left: 260, top: 84, width: 680, height: 640 })
    document.body.appendChild(host)

    // 右侧 AI 栏展开的下拉菜单
    const rightMenu = document.createElement('div')
    rightMenu.setAttribute('data-slot', 'dropdown-menu-content')
    mockBoundingRect(rightMenu, { left: 960, top: 120, width: 240, height: 280 })
    document.body.appendChild(rightMenu)

    // 顶部栏弹窗在 host 上方之外
    const topPopover = document.createElement('div')
    topPopover.setAttribute('data-slot', 'popover-content')
    mockBoundingRect(topPopover, { left: 300, top: 12, width: 220, height: 70 })
    document.body.appendChild(topPopover)

    expect(hasOverlappingDomOverlay(host)).toBe(false)
  })

  it('triggers when dialog, menu, or floating AI HUD overlaps host rect', () => {
    const host = document.createElement('div')
    mockBoundingRect(host, { left: 260, top: 84, width: 680, height: 640 })
    document.body.appendChild(host)

    const hud = document.createElement('div')
    hud.setAttribute('data-testid', 'floating-ai-hud')
    mockBoundingRect(hud, { left: 820, top: 140, width: 320, height: 420 })
    document.body.appendChild(hud)

    expect(hasOverlappingDomOverlay(host)).toBe(true)
  })

  it('ignores closed, hidden, display-none, and child-of-host overlays', () => {
    const host = document.createElement('div')
    mockBoundingRect(host, { left: 200, top: 80, width: 700, height: 600 })
    document.body.appendChild(host)

    const closedDialog = document.createElement('div')
    closedDialog.setAttribute('role', 'dialog')
    closedDialog.dataset.state = 'closed'
    mockBoundingRect(closedDialog, { left: 300, top: 150, width: 400, height: 300 })
    document.body.appendChild(closedDialog)

    const hiddenMenu = document.createElement('div')
    hiddenMenu.setAttribute('role', 'menu')
    hiddenMenu.style.display = 'none'
    mockBoundingRect(hiddenMenu, { left: 300, top: 150, width: 200, height: 200 })
    document.body.appendChild(hiddenMenu)

    const hiddenAttrPopover = document.createElement('div')
    hiddenAttrPopover.setAttribute('data-slot', 'popover-content')
    hiddenAttrPopover.setAttribute('hidden', '')
    mockBoundingRect(hiddenAttrPopover, { left: 300, top: 150, width: 200, height: 200 })
    document.body.appendChild(hiddenAttrPopover)

    const childListbox = document.createElement('div')
    childListbox.setAttribute('role', 'listbox')
    mockBoundingRect(childListbox, { left: 300, top: 150, width: 200, height: 200 })
    host.appendChild(childListbox)

    expect(hasOverlappingDomOverlay(host)).toBe(false)
  })

  it('always treats global file dragging as overlapping', () => {
    document.documentElement.dataset.fileDragging = 'true'
    expect(hasOverlappingDomOverlay(null)).toBe(true)
  })
})
