const SKIP_SVG_ANCESTOR_SELECTOR = '.web-doc-mermaid, .katex'
const UI_ICON_WRAPPER_SELECTOR =
  '.web-doc-card-icon, .web-doc-card-arrow, .web-doc-callout-icon, .web-doc-heading-anchor-wrap, .web-doc-field-anchor-wrap'
const NON_RENDERED_SVG_CONTAINERS = new Set([
  'defs',
  'clippath',
  'mask',
  'pattern',
  'marker',
  'symbol',
  'lineargradient',
  'radialgradient',
])

interface SvgBBox {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

interface SvgPathAnalysis extends SvgBBox {
  isClosed: boolean
}

function getSvgClassName(el: Element): string {
  return el.getAttribute('class') ?? ''
}

function isInsideNonRenderedSvgContainer(el: Element, svgRoot: Element): boolean {
  let cur: Element | null = el.parentElement
  while (cur) {
    if (NON_RENDERED_SVG_CONTAINERS.has(cur.localName.toLowerCase())) {
      return true
    }
    if (cur === svgRoot) break
    cur = cur.parentElement
  }
  return false
}

function getExplicitSvgPaint(el: Element, svgRoot: Element, prop: 'fill' | 'stroke'): string | null {
  const styleRegex =
    prop === 'fill' ? /(?:^|;)\s*fill\s*:\s*([^;!]+)/i : /(?:^|;)\s*stroke\s*:\s*([^;!]+)/i
  let cur: Element | null = el
  while (cur) {
    const style = cur.getAttribute('style')
    if (style) {
      const match = styleRegex.exec(style)
      const val = match?.[1]?.trim().toLowerCase()
      if (val) return val
    }
    const attr = cur.getAttribute(prop)?.trim().toLowerCase()
    if (attr) return attr
    if (cur === svgRoot) break
    cur = cur.parentElement
  }
  return null
}

function parseLengthAttr(value: string | null): number | null {
  if (!value) return null
  const trimmed = value.trim().toLowerCase()
  if (!trimmed || trimmed.endsWith('%')) return null
  const cleaned = trimmed.endsWith('px') ? trimmed.slice(0, -2).trim() : trimmed
  const num = Number(cleaned)
  return Number.isFinite(num) && num > 0 ? num : null
}

function parseSvgDimensions(svg: Element): { width: number; height: number } | null {
  const viewBox = svg.getAttribute('viewBox') ?? svg.getAttribute('viewbox')
  if (viewBox) {
    const parts = viewBox
      .trim()
      .split(/[\s,]+/)
      .map(Number)
    if (
      parts.length === 4 &&
      parts.every((n) => Number.isFinite(n)) &&
      parts[2] > 0 &&
      parts[3] > 0
    ) {
      return { width: parts[2], height: parts[3] }
    }
  }
  const width = parseLengthAttr(svg.getAttribute('width'))
  const height = parseLengthAttr(svg.getAttribute('height'))
  if (width !== null && height !== null) {
    return { width, height }
  }
  return null
}

function hasExplicitElementSize(svg: Element): boolean {
  if (svg.hasAttribute('width') || svg.hasAttribute('height')) return true
  const style = svg.getAttribute('style') ?? ''
  return /(?:^|;)\s*(?:width|height)\s*:\s*[^;]+/i.test(style)
}

function hasSiblingText(svg: Element): boolean {
  const parent = svg.parentElement
  if (!parent) return false
  for (const node of Array.from(parent.childNodes)) {
    if (node.nodeType === 3) {
      if ((node.textContent ?? '').trim().length > 0) return true
    } else if (node.nodeType === 1 && node !== svg) {
      const childEl = node as Element
      if (childEl.localName.toLowerCase() !== 'svg' && (childEl.textContent ?? '').trim().length > 0) {
        return true
      }
    }
  }
  return false
}

function isChartLikeSvg(svg: Element, dims: { width: number; height: number } | null): boolean {
  if (svg.closest(UI_ICON_WRAPPER_SELECTOR)) return false
  if (dims && dims.width < 120 && dims.height < 100) return false

  let textCount = 0
  let lineCount = 0
  let shapeCount = 0

  svg.querySelectorAll('text, line, path, circle, rect, polygon, polyline, ellipse').forEach((el) => {
    if (isInsideNonRenderedSvgContainer(el, svg)) return
    const tag = el.localName.toLowerCase()
    if (tag === 'text') {
      textCount += 1
    } else if (tag === 'line') {
      lineCount += 1
    } else {
      shapeCount += 1
    }
  })

  return textCount >= 2 || (lineCount >= 2 && shapeCount >= 1)
}

function analyzeSvgPathData(d: string): SvgPathAnalysis | null {
  if (!d) return null
  const tokenRegex = /([a-zA-Z])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g
  const tokens: Array<{ kind: 'cmd'; value: string } | { kind: 'num'; value: number }> = []
  let match: RegExpExecArray | null
  while ((match = tokenRegex.exec(d)) !== null) {
    if (match[1]) {
      tokens.push({ kind: 'cmd', value: match[1] })
    } else if (match[2]) {
      const num = Number(match[2])
      if (!Number.isFinite(num)) return null
      tokens.push({ kind: 'num', value: num })
    }
  }

  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let pointCount = 0
  let segmentCount = 0
  let hasCloseCommand = false

  const recordPoint = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    pointCount += 1
  }

  let i = 0
  let currentCmd = ''
  while (i < tokens.length) {
    const token = tokens[i]
    if (token.kind === 'cmd') {
      currentCmd = token.value
      i += 1
      if (currentCmd === 'Z' || currentCmd === 'z') {
        hasCloseCommand = true
        cx = sx
        cy = sy
        continue
      }
    } else if (!currentCmd) {
      i += 1
      continue
    }

    const takeNums = (count: number): number[] | null => {
      if (i + count > tokens.length) return null
      const nums: number[] = []
      for (let k = 0; k < count; k += 1) {
        const t = tokens[i + k]
        if (!t || t.kind !== 'num') return null
        nums.push(t.value)
      }
      i += count
      return nums
    }

    switch (currentCmd) {
      case 'M': {
        const nums = takeNums(2)
        if (!nums) {
          i = tokens.length
          break
        }
        cx = nums[0]
        cy = nums[1]
        sx = cx
        sy = cy
        recordPoint(cx, cy)
        currentCmd = 'L'
        break
      }
      case 'm': {
        const nums = takeNums(2)
        if (!nums) {
          i = tokens.length
          break
        }
        cx += nums[0]
        cy += nums[1]
        sx = cx
        sy = cy
        recordPoint(cx, cy)
        currentCmd = 'l'
        break
      }
      case 'L':
      case 'T': {
        const nums = takeNums(2)
        if (!nums) {
          i = tokens.length
          break
        }
        cx = nums[0]
        cy = nums[1]
        recordPoint(cx, cy)
        segmentCount += 1
        break
      }
      case 'l':
      case 't': {
        const nums = takeNums(2)
        if (!nums) {
          i = tokens.length
          break
        }
        cx += nums[0]
        cy += nums[1]
        recordPoint(cx, cy)
        segmentCount += 1
        break
      }
      case 'H': {
        const nums = takeNums(1)
        if (!nums) {
          i = tokens.length
          break
        }
        cx = nums[0]
        recordPoint(cx, cy)
        segmentCount += 1
        break
      }
      case 'h': {
        const nums = takeNums(1)
        if (!nums) {
          i = tokens.length
          break
        }
        cx += nums[0]
        recordPoint(cx, cy)
        segmentCount += 1
        break
      }
      case 'V': {
        const nums = takeNums(1)
        if (!nums) {
          i = tokens.length
          break
        }
        cy = nums[0]
        recordPoint(cx, cy)
        segmentCount += 1
        break
      }
      case 'v': {
        const nums = takeNums(1)
        if (!nums) {
          i = tokens.length
          break
        }
        cy += nums[0]
        recordPoint(cx, cy)
        segmentCount += 1
        break
      }
      case 'C': {
        const nums = takeNums(6)
        if (!nums) {
          i = tokens.length
          break
        }
        recordPoint(nums[0], nums[1])
        recordPoint(nums[2], nums[3])
        cx = nums[4]
        cy = nums[5]
        recordPoint(cx, cy)
        segmentCount += 1
        break
      }
      case 'c': {
        const nums = takeNums(6)
        if (!nums) {
          i = tokens.length
          break
        }
        recordPoint(cx + nums[0], cy + nums[1])
        recordPoint(cx + nums[2], cy + nums[3])
        cx += nums[4]
        cy += nums[5]
        recordPoint(cx, cy)
        segmentCount += 1
        break
      }
      case 'S':
      case 'Q': {
        const nums = takeNums(4)
        if (!nums) {
          i = tokens.length
          break
        }
        recordPoint(nums[0], nums[1])
        cx = nums[2]
        cy = nums[3]
        recordPoint(cx, cy)
        segmentCount += 1
        break
      }
      case 's':
      case 'q': {
        const nums = takeNums(4)
        if (!nums) {
          i = tokens.length
          break
        }
        recordPoint(cx + nums[0], cy + nums[1])
        cx += nums[2]
        cy += nums[3]
        recordPoint(cx, cy)
        segmentCount += 1
        break
      }
      case 'A': {
        const nums = takeNums(7)
        if (!nums) {
          i = tokens.length
          break
        }
        cx = nums[5]
        cy = nums[6]
        recordPoint(cx, cy)
        segmentCount += 1
        break
      }
      case 'a': {
        const nums = takeNums(7)
        if (!nums) {
          i = tokens.length
          break
        }
        cx += nums[5]
        cy += nums[6]
        recordPoint(cx, cy)
        segmentCount += 1
        break
      }
      default: {
        i += 1
        break
      }
    }
  }

  if (pointCount === 0) return null
  const isClosed = hasCloseCommand || (segmentCount >= 3 && Math.hypot(cx - sx, cy - sy) < 1e-3)
  return { isClosed, minX, minY, maxX, maxY }
}

function analyzePolygonPoints(points: string): SvgBBox | null {
  if (!points) return null
  const nums = points.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)?.map(Number)
  if (!nums || nums.length < 2) return null

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let validPairs = 0

  for (let i = 0; i + 1 < nums.length; i += 2) {
    const x = nums[i]
    const y = nums[i + 1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    validPairs += 1
  }

  return validPairs > 0 ? { minX, minY, maxX, maxY } : null
}

function isLargeChartArea(
  el: Element,
  bbox: SvgBBox | null,
  dims: { width: number; height: number } | null,
): boolean {
  if (/(?:^|[\s_-])(?:band|area|ribbon|shade|shaded|confidence)(?:$|[\s_-])/i.test(getSvgClassName(el))) {
    return true
  }
  if (bbox && dims && dims.width > 0 && dims.height > 0) {
    const wRatio = (bbox.maxX - bbox.minX) / dims.width
    const hRatio = (bbox.maxY - bbox.minY) / dims.height
    return wRatio >= 0.25 && hRatio >= 0.08
  }
  return false
}

function parseRectRatio(raw: string | null, total: number | null): number | null {
  if (!raw) return null
  const trimmed = raw.trim().toLowerCase()
  if (trimmed === '100%') return 1
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1).trim())
    return Number.isFinite(pct) && pct > 0 ? pct / 100 : null
  }
  if (!total || total <= 0) return null
  const val = parseLengthAttr(trimmed)
  return val !== null ? val / total : null
}

function isFullCanvasRect(el: Element, dims: { width: number; height: number } | null): boolean {
  const wRatio = parseRectRatio(el.getAttribute('width'), dims?.width ?? null)
  const hRatio = parseRectRatio(el.getAttribute('height'), dims?.height ?? null)
  return wRatio !== null && hRatio !== null && wRatio >= 0.8 && hRatio >= 0.8
}

function normalizeLabelText(text: string | null): string {
  return (text ?? '').replace(/\s+/g, ' ').trim()
}

function deduplicateChartLabels(svg: Element, root: HTMLElement): void {
  const textsByParent = new Map<Element, Element[]>()
  svg.querySelectorAll('text').forEach((el) => {
    if (isInsideNonRenderedSvgContainer(el, svg)) return
    const parent = el.parentElement
    if (!parent) return
    const list = textsByParent.get(parent)
    if (list) {
      list.push(el)
    } else {
      textsByParent.set(parent, [el])
    }
  })

  for (const group of textsByParent.values()) {
    const visibleTexts = new Set<string>()
    for (const el of group) {
      if (el.getAttribute('aria-hidden') === 'true') continue
      const normalized = normalizeLabelText(el.textContent)
      if (normalized) visibleTexts.add(normalized)
    }
    for (const el of group) {
      if (el.getAttribute('aria-hidden') !== 'true') continue
      const normalized = normalizeLabelText(el.textContent)
      if (normalized && visibleTexts.has(normalized)) {
        el.classList.add('web-doc-svg-hidden')
      }
    }
  }

  const visibleSvgTexts = new Set<string>()
  svg.querySelectorAll('text').forEach((el) => {
    if (isInsideNonRenderedSvgContainer(el, svg)) return
    if (el.classList.contains('web-doc-svg-hidden')) return
    const normalized = normalizeLabelText(el.textContent)
    if (normalized) visibleSvgTexts.add(normalized)
  })

  const parent = svg.parentElement
  if (!parent || parent === root || visibleSvgTexts.size === 0) return

  for (const child of Array.from(parent.children)) {
    if (child.localName.toLowerCase() === 'svg') continue
    if (child.getAttribute('aria-hidden') !== 'true') continue
    if (child.querySelector('svg, img, table')) continue
    const normalized = normalizeLabelText(child.textContent)
    if (normalized && visibleSvgTexts.has(normalized)) {
      child.classList.add('web-doc-svg-hidden')
    }
  }
}

function applyStrokePathFallback(el: Element): void {
  el.classList.add('web-doc-svg-stroke-path')
  if (/dash/i.test(getSvgClassName(el))) {
    el.classList.add('web-doc-svg-stroke-dashed')
  }
}

/**
 * 为缺乏显式 fill/stroke 的内联 SVG 提供零侵入主题色兜底，并清理响应式重复标签。
 * 自带配色、Mermaid、KaTeX 与装饰型图标 SVG 保持原样不干预。
 */
export function normalizeWebDocInlineSvgs(root: HTMLElement): void {
  root.querySelectorAll('svg').forEach((svg) => {
    if (svg.closest(SKIP_SVG_ANCESTOR_SELECTOR) || svg.parentElement?.closest('svg')) {
      return
    }

    const dims = parseSvgDimensions(svg)
    const chartLike = isChartLikeSvg(svg, dims)

    if (
      !chartLike &&
      !svg.closest(UI_ICON_WRAPPER_SELECTOR) &&
      !hasExplicitElementSize(svg) &&
      dims &&
      dims.width <= 32 &&
      dims.height <= 32 &&
      hasSiblingText(svg)
    ) {
      svg.classList.add('web-doc-svg-inline-icon')
    }

    if (chartLike) {
      deduplicateChartLabels(svg, root)
    }

    svg
      .querySelectorAll('text, tspan, line, polyline, path, polygon, circle, ellipse, rect')
      .forEach((el) => {
        if (isInsideNonRenderedSvgContainer(el, svg)) return
        if (el.classList.contains('web-doc-svg-hidden')) return

        const tag = el.localName.toLowerCase()
        const fill = getExplicitSvgPaint(el, svg, 'fill')
        const stroke = getExplicitSvgPaint(el, svg, 'stroke')

        switch (tag) {
          case 'text':
          case 'tspan': {
            if (!fill) el.classList.add('web-doc-svg-text')
            break
          }
          case 'line': {
            if (!stroke) el.classList.add('web-doc-svg-line')
            break
          }
          case 'polyline': {
            if (!stroke && (!fill || fill === 'none')) {
              applyStrokePathFallback(el)
            }
            break
          }
          case 'path': {
            if (chartLike) {
              const pathInfo = analyzeSvgPathData(el.getAttribute('d') ?? '')
              if (!fill && !stroke) {
                if (pathInfo && !pathInfo.isClosed) {
                  applyStrokePathFallback(el)
                } else if (isLargeChartArea(el, pathInfo, dims)) {
                  el.classList.add('web-doc-svg-area')
                } else {
                  el.classList.add('web-doc-svg-mark')
                }
              } else if (fill === 'none' && !stroke && pathInfo && !pathInfo.isClosed && !el.hasAttribute('pointer-events')) {
                applyStrokePathFallback(el)
              }
            } else if (!fill && !stroke) {
              el.classList.add('web-doc-svg-fill')
            }
            break
          }
          case 'polygon': {
            if (!fill && !stroke) {
              if (chartLike) {
                const polyBBox = analyzePolygonPoints(el.getAttribute('points') ?? '')
                el.classList.add(
                  isLargeChartArea(el, polyBBox, dims) ? 'web-doc-svg-area' : 'web-doc-svg-mark',
                )
              } else {
                el.classList.add('web-doc-svg-fill')
              }
            }
            break
          }
          case 'rect': {
            if (!fill && !stroke) {
              if (chartLike) {
                el.classList.add(isFullCanvasRect(el, dims) ? 'web-doc-svg-bg' : 'web-doc-svg-mark')
              } else {
                el.classList.add('web-doc-svg-fill')
              }
            }
            break
          }
          case 'circle':
          case 'ellipse': {
            if (!fill && !stroke) {
              el.classList.add(chartLike ? 'web-doc-svg-mark' : 'web-doc-svg-fill')
            }
            break
          }
        }
      })
  })
}

export function buildWebDocInlineSvgCss(): string {
  return `
    body .web-doc-reader-content .web-doc-svg-hidden { display: none !important; }
    body .web-doc-reader-content svg.web-doc-svg-inline-icon {
      display: inline-block;
      width: 1em;
      height: 1em;
      max-width: 1em;
      max-height: 1em;
      vertical-align: -0.15em;
      margin-inline-end: 0.25em;
    }
    body .web-doc-reader-content svg .web-doc-svg-text { fill: currentColor; }
    body .web-doc-reader-content svg .web-doc-svg-line {
      fill: none;
      stroke: color-mix(in srgb, currentColor 26%, transparent);
      stroke-width: 1px;
      vector-effect: non-scaling-stroke;
    }
    body .web-doc-reader-content svg .web-doc-svg-stroke-path {
      fill: none;
      stroke: color-mix(in srgb, currentColor 76%, transparent);
      stroke-width: 1.75px;
      stroke-linecap: round;
      stroke-linejoin: round;
      vector-effect: non-scaling-stroke;
    }
    body .web-doc-reader-content svg .web-doc-svg-stroke-dashed { stroke-dasharray: 5 4; }
    body .web-doc-reader-content svg .web-doc-svg-area {
      fill: color-mix(in srgb, currentColor 14%, transparent);
      stroke: color-mix(in srgb, currentColor 34%, transparent);
      stroke-width: 1px;
      vector-effect: non-scaling-stroke;
    }
    body .web-doc-reader-content svg .web-doc-svg-mark { fill: color-mix(in srgb, currentColor 80%, transparent); }
    body .web-doc-reader-content svg .web-doc-svg-fill { fill: currentColor; }
    body .web-doc-reader-content svg .web-doc-svg-bg { fill: none; }
  `
}
