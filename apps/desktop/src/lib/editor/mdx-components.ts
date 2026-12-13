import type { MarkdownFlavor } from '@montree/contracts'
import { readFrontmatter } from './markdown-frontmatter'

export type MdxPropValue = string | boolean

export interface MdxComponentContext {
  /** 原始组件标签名（如 Callout、Note、Card） */
  name: string
  /** 静态解析的属性表（零 eval，支持字符串、布尔、数字/表达式字面量） */
  props: Record<string, MdxPropValue>
  /** 组件内部原始 Markdown 子文本（自闭合为空串） */
  children: string
  /** 组件完整原始源码（用于兜底或诊断） */
  raw: string
  /** 递归将内部子 Markdown 渲染为 HTML */
  renderMarkdown: (md: string) => string
  /** HTML 转义辅助 */
  escapeHtml: (text: string) => string
  /** 是否处于行内上下文 */
  inline: boolean
}

export interface MdxComponentDefinition {
  /** 规范组件名 */
  name: string
  /** 别名（大小写不敏感匹配） */
  aliases?: readonly string[]
  /** 是否允许行内调用（默认 false，仅块级） */
  inline?: boolean
  /** 返回安全 HTML；返回 null 时回退为原文展示 */
  render: (ctx: MdxComponentContext) => string | null
}

export interface TransformMarkdownDerivativesOptions {
  flavor: MarkdownFlavor
  renderInner: (markdown: string) => string
  /** 递归深度保护（内部使用） */
  depth?: number
}

const MAX_DERIVATIVE_DEPTH = 8

export interface TransformMarkdownDerivativesResult {
  markdown: string
  restore: (renderedHtml: string) => string
}

const ALERT_TYPE_MAP: Record<string, { kind: 'note' | 'tip' | 'important' | 'warning' | 'caution'; title: string }> = {
  note: { kind: 'note', title: 'Note' },
  info: { kind: 'note', title: 'Info' },
  default: { kind: 'note', title: 'Note' },
  tip: { kind: 'tip', title: 'Tip' },
  success: { kind: 'tip', title: 'Tip' },
  check: { kind: 'tip', title: 'Check' },
  important: { kind: 'important', title: 'Important' },
  warning: { kind: 'warning', title: 'Warning' },
  warn: { kind: 'warning', title: 'Warning' },
  caution: { kind: 'caution', title: 'Caution' },
  danger: { kind: 'caution', title: 'Danger' },
  error: { kind: 'caution', title: 'Error' },
}

const ALERT_ICON_SVG: Record<'note' | 'tip' | 'important' | 'warning' | 'caution', string> = {
  note: '<svg class="alert-icon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path></svg>',
  tip: '<svg class="alert-icon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z"></path></svg>',
  important: '<svg class="alert-icon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path></svg>',
  warning: '<svg class="alert-icon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path></svg>',
  caution: '<svg class="alert-icon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path></svg>',
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function readStringProp(props: Record<string, MdxPropValue>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const val = props[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return undefined
}

function readBoolProp(props: Record<string, MdxPropValue>, ...keys: string[]): boolean {
  for (const key of keys) {
    const val = props[key]
    if (val === true) return true
    if (typeof val === 'string' && val.trim().toLowerCase() === 'true') return true
  }
  return false
}

function sanitizeCardHref(href?: string): string | undefined {
  if (!href) return undefined
  const trimmed = href.trim()
  if (!trimmed) return undefined
  if (/^(https?:\/\/|\/|\.\/|\.\.\/|#)/i.test(trimmed)) return trimmed
  return undefined
}

function renderAlertHtml(
  rawType: string,
  titleOverride: string | undefined,
  bodyMarkdown: string,
  renderInner: (md: string) => string,
  componentName: string,
): string {
  const mapped = ALERT_TYPE_MAP[rawType.toLowerCase()] ?? ALERT_TYPE_MAP.note
  const title = titleOverride?.trim() || mapped.title
  const bodyHtml = renderInner(dedentBlock(bodyMarkdown))
  return [
    `<div class="markdown-alert markdown-alert-${mapped.kind}" data-mdx-component="${escapeHtml(componentName)}">`,
    `<p class="markdown-alert-title">${ALERT_ICON_SVG[mapped.kind]}<span>${escapeHtml(title)}</span></p>`,
    bodyHtml,
    '</div>',
  ].join('')
}

function renderRawBlockFallback(label: string, rawSource: string, badgePrefix = '<', badgeSuffix = '>'): string {
  return [
    `<div class="mdx-raw-component" data-mdx-component="${escapeHtml(label)}">`,
    '<div class="mdx-raw-component-header">',
    `<span class="mdx-raw-component-badge">${escapeHtml(`${badgePrefix}${label}${badgeSuffix}`)}</span>`,
    '<span class="mdx-raw-component-hint">未内置组件 · 原文展示</span>',
    '</div>',
    `<pre class="mdx-raw-component-code"><code>${escapeHtml(rawSource.trim())}</code></pre>`,
    '</div>',
  ].join('')
}

function renderRawInlineFallback(label: string, rawSource: string): string {
  return `<code class="mdx-raw-inline" data-mdx-component="${escapeHtml(label)}">${escapeHtml(rawSource)}</code>`
}

function renderEsmBlock(rawSource: string): string {
  const trimmed = rawSource.trim()
  const lineCount = trimmed.split(/\r?\n/).length
  return [
    '<details class="mdx-esm-block" data-mdx-component="ESM">',
    `<summary class="mdx-esm-summary">MDX 模块声明（${lineCount} 行）</summary>`,
    `<pre class="mdx-esm-code"><code>${escapeHtml(trimmed)}</code></pre>`,
    '</details>',
  ].join('')
}

function dedentBlock(text: string): string {
  const lines = text.replace(/^\r?\n/, '').replace(/\r?\n[ \t]*$/, '').split(/\r?\n/)
  let minIndent = Number.POSITIVE_INFINITY
  for (const line of lines) {
    if (!line.trim()) continue
    const indent = line.match(/^[ \t]*/)?.[0].length ?? 0
    if (indent < minIndent) minIndent = indent
  }
  if (!Number.isFinite(minIndent) || minIndent === 0) return lines.join('\n')
  return lines.map((line) => (line.trim() ? line.slice(minIndent) : '')).join('\n')
}

function createCalloutDefinition(name: string, defaultType: string, aliases?: readonly string[]): MdxComponentDefinition {
  return {
    name,
    aliases,
    render: ({ name: rawName, props, children, renderMarkdown }) => {
      const explicitType = readStringProp(props, 'type', 'variant', 'intent', 'kind')
      const title = readStringProp(props, 'title', 'label')
      return renderAlertHtml(explicitType ?? defaultType, title, children, renderMarkdown, rawName)
    },
  }
}

const BUILTIN_MDX_COMPONENTS: readonly MdxComponentDefinition[] = [
  createCalloutDefinition('Callout', 'note', ['Admonition', 'Aside', 'Alert']),
  createCalloutDefinition('Note', 'note'),
  createCalloutDefinition('Info', 'info'),
  createCalloutDefinition('Tip', 'tip', ['Check']),
  createCalloutDefinition('Important', 'important'),
  createCalloutDefinition('Warning', 'warning', ['Warn']),
  createCalloutDefinition('Caution', 'caution'),
  createCalloutDefinition('Danger', 'danger'),
  {
    name: 'Accordion',
    aliases: ['Details', 'Collapse'],
    render: ({ name, props, children, renderMarkdown, escapeHtml: esc }) => {
      const title = readStringProp(props, 'title', 'summary', 'label') ?? '展开详情'
      const isOpen = readBoolProp(props, 'defaultOpen', 'open')
      const bodyHtml = renderMarkdown(dedentBlock(children))
      return [
        `<details class="mdx-accordion" data-mdx-component="${esc(name)}"${isOpen ? ' open' : ''}>`,
        `<summary class="mdx-accordion-summary">${esc(title)}</summary>`,
        `<div class="mdx-accordion-body">${bodyHtml}</div>`,
        '</details>',
      ].join('')
    },
  },
  {
    name: 'AccordionGroup',
    render: ({ name, children, renderMarkdown, escapeHtml: esc }) => {
      const bodyHtml = renderMarkdown(dedentBlock(children))
      return `<div class="mdx-accordion-group" data-mdx-component="${esc(name)}">${bodyHtml}</div>`
    },
  },
  {
    name: 'Card',
    render: ({ name, props, children, renderMarkdown, escapeHtml: esc }) => {
      const title = readStringProp(props, 'title', 'label')
      const description = readStringProp(props, 'description')
      const href = sanitizeCardHref(readStringProp(props, 'href', 'link'))
      const bodyParts: string[] = []
      if (title) {
        bodyParts.push(`<div class="mdx-card-title">${esc(title)}</div>`)
      }
      if (description) {
        bodyParts.push(`<p class="mdx-card-description">${esc(description)}</p>`)
      }
      const trimmedChildren = dedentBlock(children).trim()
      if (trimmedChildren) {
        bodyParts.push(`<div class="mdx-card-body">${renderMarkdown(trimmedChildren)}</div>`)
      }
      if (href) {
        return `<a class="mdx-card mdx-card-link" data-mdx-component="${esc(name)}" href="${esc(href)}">${bodyParts.join('')}</a>`
      }
      return `<div class="mdx-card" data-mdx-component="${esc(name)}">${bodyParts.join('')}</div>`
    },
  },
  {
    name: 'CardGroup',
    aliases: ['Cards'],
    render: ({ name, props, children, renderMarkdown, escapeHtml: esc }) => {
      const rawCols = Number.parseInt(readStringProp(props, 'cols', 'columns') ?? '2', 10)
      const cols = Number.isFinite(rawCols) ? Math.min(4, Math.max(1, rawCols)) : 2
      const bodyHtml = renderMarkdown(dedentBlock(children))
      return `<div class="mdx-card-group" data-mdx-component="${esc(name)}" data-cols="${cols}">${bodyHtml}</div>`
    },
  },
  {
    name: 'Steps',
    render: ({ name, children, renderMarkdown, escapeHtml: esc }) => {
      const bodyHtml = renderMarkdown(dedentBlock(children))
      return `<div class="mdx-steps" data-mdx-component="${esc(name)}">${bodyHtml}</div>`
    },
  },
  {
    name: 'Step',
    render: ({ name, props, children, renderMarkdown, escapeHtml: esc }) => {
      const title = readStringProp(props, 'title', 'label')
      const bodyHtml = renderMarkdown(dedentBlock(children))
      return [
        `<div class="mdx-step" data-mdx-component="${esc(name)}">`,
        title ? `<div class="mdx-step-title">${esc(title)}</div>` : '',
        `<div class="mdx-step-body">${bodyHtml}</div>`,
        '</div>',
      ].join('')
    },
  },
  {
    name: 'Badge',
    aliases: ['Pill'],
    inline: true,
    render: ({ name, props, children, escapeHtml: esc }) => {
      const text = readStringProp(props, 'text', 'label') ?? children.trim()
      if (!text) return null
      const variant = (readStringProp(props, 'variant', 'type', 'color') ?? 'default').toLowerCase()
      const normalizedVariant = ['note', 'info', 'tip', 'success', 'warning', 'caution', 'danger'].includes(variant)
        ? variant
        : 'default'
      return `<span class="mdx-badge mdx-badge-${normalizedVariant}" data-mdx-component="${esc(name)}">${esc(text)}</span>`
    },
  },
  {
    name: 'Kbd',
    inline: true,
    render: ({ name, children, escapeHtml: esc }) => {
      const text = children.trim()
      if (!text) return null
      return `<kbd class="mdx-kbd" data-mdx-component="${esc(name)}">${esc(text)}</kbd>`
    },
  },
]

const mdxComponentRegistry = new Map<string, MdxComponentDefinition>()

function registerDefinitionInMap(def: MdxComponentDefinition): string[] {
  const keys = [def.name.toLowerCase(), ...(def.aliases ?? []).map((a) => a.toLowerCase())]
  for (const key of keys) {
    mdxComponentRegistry.set(key, def)
  }
  return keys
}

for (const def of BUILTIN_MDX_COMPONENTS) {
  registerDefinitionInMap(def)
}

/**
 * 注册自定义 MDX / Markdoc 组件（供后续扩展自定义卡片、图表或领域组件）。
 * 返回卸载函数，便于测试或按需热插拔。
 */
export function registerMdxComponent(def: MdxComponentDefinition): () => void {
  const keys = [def.name.toLowerCase(), ...(def.aliases ?? []).map((a) => a.toLowerCase())]
  const previous = new Map<string, MdxComponentDefinition | undefined>()
  for (const key of keys) {
    previous.set(key, mdxComponentRegistry.get(key))
    mdxComponentRegistry.set(key, def)
  }
  return () => {
    for (const [key, prev] of previous.entries()) {
      if (prev) mdxComponentRegistry.set(key, prev)
      else mdxComponentRegistry.delete(key)
    }
  }
}

export function getMdxComponent(name: string): MdxComponentDefinition | undefined {
  return mdxComponentRegistry.get(name.toLowerCase())
}

export function listRegisteredMdxComponents(): MdxComponentDefinition[] {
  const unique = new Set<MdxComponentDefinition>(mdxComponentRegistry.values())
  return [...unique]
}

/** 解析 JSX / Markdoc 静态属性（零 eval） */
export function parseComponentAttributes(rawAttrs: string): Record<string, MdxPropValue> {
  const props: Record<string, MdxPropValue> = {}
  let i = 0
  const len = rawAttrs.length

  while (i < len) {
    while (i < len && /\s/.test(rawAttrs[i])) i++
    if (i >= len) break

    // 跳过 Markdoc 样式简写 .class 或 #id
    if (rawAttrs[i] === '.' || rawAttrs[i] === '#') {
      const marker = rawAttrs[i]
      i++
      const start = i
      while (i < len && !/[\s}]/.test(rawAttrs[i])) i++
      const token = rawAttrs.slice(start, i)
      if (marker === '.' && token) {
        const existing = typeof props.class === 'string' ? `${props.class} ` : ''
        props.class = `${existing}${token}`
      } else if (marker === '#' && token) {
        props.id = token
      }
      continue
    }

    const nameStart = i
    while (i < len && /[A-Za-z0-9_:-]/.test(rawAttrs[i])) i++
    if (i === nameStart) {
      i++
      continue
    }
    const key = rawAttrs.slice(nameStart, i)

    while (i < len && /\s/.test(rawAttrs[i])) i++
    if (rawAttrs[i] !== '=') {
      props[key] = true
      continue
    }
    i++ // skip '='
    while (i < len && /\s/.test(rawAttrs[i])) i++
    if (i >= len) {
      props[key] = true
      break
    }

    const ch = rawAttrs[i]
    if (ch === '"' || ch === "'") {
      const quote = ch
      i++
      const valStart = i
      while (i < len && rawAttrs[i] !== quote) {
        if (rawAttrs[i] === '\\' && i + 1 < len) i += 2
        else i++
      }
      props[key] = rawAttrs.slice(valStart, i)
      if (i < len) i++
    } else if (ch === '{') {
      i++
      const valStart = i
      let depth = 1
      let inStr: string | null = null
      while (i < len && depth > 0) {
        const c = rawAttrs[i]
        if (inStr) {
          if (c === '\\') i += 2
          else {
            if (c === inStr) inStr = null
            i++
          }
          continue
        }
        if (c === '"' || c === "'" || c === '`') inStr = c
        else if (c === '{') depth++
        else if (c === '}') depth--
        i++
      }
      const expr = rawAttrs.slice(valStart, Math.max(valStart, i - 1)).trim()
      if (expr === 'true') props[key] = true
      else if (expr === 'false') props[key] = false
      else if ((expr.startsWith('"') && expr.endsWith('"')) || (expr.startsWith("'") && expr.endsWith("'"))) {
        props[key] = expr.slice(1, -1)
      } else {
        props[key] = expr
      }
    } else {
      const valStart = i
      while (i < len && !/\s/.test(rawAttrs[i])) i++
      const bare = rawAttrs.slice(valStart, i)
      if (bare === 'true') props[key] = true
      else if (bare === 'false') props[key] = false
      else props[key] = bare
    }
  }

  return props
}

interface ParsedOpeningTag {
  name: string
  rawAttrs: string
  selfClosing: boolean
  endIndex: number
}

/** 从 text[start] === '<' 解析一个 PascalCase JSX 起始标签（支持引号与大括号表达式） */
function parseJsxOpeningTag(text: string, start: number): ParsedOpeningTag | null {
  if (text[start] !== '<') return null
  const nameMatch = /^<([A-Z][A-Za-z0-9._]*)(?=[\s/>]|$)/.exec(text.slice(start))
  if (!nameMatch) return null

  const name = nameMatch[1]
  let i = start + 1 + name.length
  const attrStart = i
  let braceDepth = 0
  let inStr: string | null = null

  while (i < text.length) {
    const ch = text[i]
    if (inStr) {
      if (ch === '\\' && i + 1 < text.length) {
        i += 2
        continue
      }
      if (ch === inStr) inStr = null
      i++
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch
      i++
      continue
    }
    if (ch === '{') {
      braceDepth++
      i++
      continue
    }
    if (ch === '}') {
      if (braceDepth > 0) braceDepth--
      i++
      continue
    }
    if (braceDepth === 0) {
      if (ch === '/' && text[i + 1] === '>') {
        return {
          name,
          rawAttrs: text.slice(attrStart, i).trim(),
          selfClosing: true,
          endIndex: i + 2,
        }
      }
      if (ch === '>') {
        return {
          name,
          rawAttrs: text.slice(attrStart, i).trim(),
          selfClosing: false,
          endIndex: i + 1,
        }
      }
    }
    i++
  }

  return null
}

/** 在 text[from..] 中寻找与 tagName 平衡配对的 </tagName>（跳过围栏代码块与引号/大括号） */
function findMatchingClosingTag(
  text: string,
  tagName: string,
  from: number,
): { closeStart: number; closeEnd: number } | null {
  let depth = 1
  let i = from
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0

  while (i < text.length) {
    // 行首围栏检测，避免代码块里的同名标签干扰匹配
    if (i === from || text[i - 1] === '\n') {
      const lineEnd = text.indexOf('\n', i)
      const line = lineEnd === -1 ? text.slice(i) : text.slice(i, lineEnd)
      if (!fenceChar) {
        const openFence = /^[ \t]*(`{3,}|~{3,})/.exec(line)
        if (openFence) {
          fenceChar = openFence[1][0] as '`' | '~'
          fenceLen = openFence[1].length
          i = lineEnd === -1 ? text.length : lineEnd + 1
          continue
        }
      } else {
        const closeFence = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line)
        if (closeFence && closeFence[1][0] === fenceChar && closeFence[1].length >= fenceLen) {
          fenceChar = null
          fenceLen = 0
        }
        i = lineEnd === -1 ? text.length : lineEnd + 1
        continue
      }
    }

    if (fenceChar) {
      i++
      continue
    }

    // 行内反引号代码跨度跳过
    if (text[i] === '`') {
      let ticks = 1
      while (i + ticks < text.length && text[i + ticks] === '`') ticks++
      const closeTicks = text.indexOf('`'.repeat(ticks), i + ticks)
      if (closeTicks !== -1) {
        i = closeTicks + ticks
        continue
      }
    }

    if (text[i] === '<') {
      if (text[i + 1] === '/') {
        const closeMatch = /^<\/([A-Z][A-Za-z0-9._]*)\s*>/.exec(text.slice(i))
        if (closeMatch && closeMatch[1] === tagName) {
          depth--
          if (depth === 0) {
            return { closeStart: i, closeEnd: i + closeMatch[0].length }
          }
          i += closeMatch[0].length
          continue
        }
      } else {
        const nested = parseJsxOpeningTag(text, i)
        if (nested && nested.name === tagName) {
          if (!nested.selfClosing) depth++
          i = nested.endIndex
          continue
        }
      }
    }
    i++
  }

  return null
}

/** 扫描并折叠块级 ESM import/export 声明 */
function consumeEsmStatement(lines: string[], startIndex: number): number | null {
  const first = lines[startIndex]
  if (!/^(?:import|export)\s+(?:type\s+|default\s+|const\s+|let\s+|var\s+|function\s+|async\s+function\s+|class\s+|\*|\{|[A-Za-z_$]|['"])/.test(first)) {
    return null
  }

  let depth = 0
  let inStr: string | null = null
  let i = startIndex

  while (i < lines.length) {
    const line = lines[i]
    for (let j = 0; j < line.length; j++) {
      const ch = line[j]
      if (inStr) {
        if (ch === '\\') {
          j++
          continue
        }
        if (ch === inStr) inStr = null
        continue
      }
      if (ch === '/' && line[j + 1] === '/') break
      if (ch === '"' || ch === "'" || ch === '`') {
        inStr = ch
        continue
      }
      if (ch === '{' || ch === '(' || ch === '[') depth++
      else if (ch === '}' || ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
    }
    if (depth === 0 && !inStr) {
      // 检查是否是跨行 import { ... } from '...' 的延续
      const trimmed = line.trim()
      const nextLine = lines[i + 1]?.trim() ?? ''
      if (/^import\b/.test(first) && !/\bfrom\s+['"]/.test(trimmed) && !/^import\s+['"]/.test(trimmed) && nextLine && !/^(?:import|export)\b/.test(nextLine)) {
        i++
        continue
      }
      return i + 1
    }
    i++
  }
  return lines.length
}

/** Quarto / R Markdown 代码围栏头规范化：```{r, echo=false} -> ```r */
function normalizeQuartoFenceHeader(line: string): string {
  const match = /^([ \t]*)(`{3,}|~{3,})\{([A-Za-z0-9_+-]+)(?:[,\s][^}]*)?\}[ \t]*$/.exec(line)
  if (!match) return line
  return `${match[1]}${match[2]}${match[3]}`
}

/** 解析 ::: 围栏容器开头（支持 Docusaurus/VitePress 与 Quarto callout/fenced div） */
interface ParsedFencedDivOpen {
  colons: number
  kind: 'callout' | 'details' | 'generic'
  alertType?: string
  title?: string
  open?: boolean
  label: string
}

function parseFencedDivOpen(line: string, allowGenericDiv: boolean): ParsedFencedDivOpen | null {
  const match = /^[ \t]*(:{3,})[ \t]*(.*)$/.exec(line)
  if (!match) return null
  const colons = match[1].length
  const rest = match[2].trim()
  if (!rest) return null

  // Quarto 风格：::: {.callout-note title="提示" collapse="true"} 或 ::: {.panel-tabset}
  if (rest.startsWith('{') && rest.endsWith('}')) {
    const inner = rest.slice(1, -1).trim()
    const attrs = parseComponentAttributes(inner)
    const classes = (typeof attrs.class === 'string' ? attrs.class : '').split(/\s+/).filter(Boolean)
    const calloutClass = classes.find((cls) => cls.startsWith('callout-'))
    if (calloutClass) {
      const alertType = calloutClass.slice('callout-'.length)
      return {
        colons,
        kind: 'callout',
        alertType,
        title: readStringProp(attrs, 'title'),
        open: !readBoolProp(attrs, 'collapse'),
        label: `.${calloutClass}`,
      }
    }
    if (!allowGenericDiv) return null
    const label = classes[0] ? `.${classes[0]}` : inner
    return { colons, kind: 'generic', label }
  }

  // Docusaurus / VitePress 风格：:::tip 标题 / :::warning[标题] / :::details 标题
  const simpleMatch = /^([a-zA-Z]+)(?:\[([^\]]+)\]|[ \t]+(.+))?$/.exec(rest)
  if (!simpleMatch) return null
  const keyword = simpleMatch[1].toLowerCase()
  const title = (simpleMatch[2] ?? simpleMatch[3])?.trim()

  if (keyword === 'details') {
    return { colons, kind: 'details', title, label: 'details' }
  }
  if (keyword in ALERT_TYPE_MAP) {
    return { colons, kind: 'callout', alertType: keyword, title, label: keyword }
  }
  return null
}

function isFencedDivClose(line: string, minColons: number): boolean {
  const match = /^[ \t]*(:{3,})[ \t]*$/.exec(line)
  return Boolean(match && match[1].length >= minColons)
}

/** 扫描并解析 Markdoc 标签 {% tag ... %}...{% /tag %} 或 {% tag ... /%} */
function renderMarkdocBlocks(
  text: string,
  addBlock: (html: string) => string,
  addInline: (html: string) => string,
  renderInner: (md: string) => string,
): string {
  // 保护围栏代码块与行内代码，再处理 Markdoc 标签
  const codeProtected: string[] = []
  let working = text.replace(
    /(^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\2[ \t]*$)|(`+[^`\n]*`+)/gm,
    (match) => {
      const idx = codeProtected.push(match) - 1
      return `\uE010CODE_${idx}\uE011`
    },
  )

  const restoreCode = (s: string) => s.replace(/\uE010CODE_(\d+)\uE011/g, (_m, idx) => codeProtected[Number(idx)] ?? '')

  // 1. 先处理自闭合标签 {% tag ... /%}（属性区间不得跨越 %} 或 {%）
  working = working.replace(/\{%\s*([a-zA-Z][a-zA-Z0-9_-]*)((?:(?!%\}|\{%)[\s\S])*?)\/%\}/g, (raw, tagName: string, rawAttrs: string, offset: number, full: string) => {
    const isStandaloneLine =
      (offset === 0 || full[offset - 1] === '\n') &&
      /^[ \t]*(?:\n|$)/.test(full.slice(offset + raw.length))
    const def = getMdxComponent(tagName)
    const props = parseComponentAttributes(rawAttrs.trim())
    if (def && (isStandaloneLine || def.inline)) {
      const rendered = def.render({
        name: tagName,
        props,
        children: '',
        raw: restoreCode(raw),
        renderMarkdown: renderInner,
        escapeHtml,
        inline: !isStandaloneLine,
      })
      if (rendered !== null) {
        return isStandaloneLine ? addBlock(rendered) : addInline(rendered)
      }
    }
    return isStandaloneLine
      ? addBlock(renderRawBlockFallback(tagName, restoreCode(raw), '{% ', ' %}'))
      : addInline(renderRawInlineFallback(tagName, restoreCode(raw)))
  })

  // 2. 再迭代处理成对标签 {% tag ... %}...{% /tag %}（由内而外支持嵌套，且属性区不跨越 %} 或 {%）
  const pairedRegex = /\{%\s*([a-zA-Z][a-zA-Z0-9_-]*)((?:(?!%\}|\{%)[\s\S])*?)%\}([\s\S]*?)\{%\s*\/\1\s*%\}/g
  for (let pass = 0; pass < 6; pass++) {
    let changed = false
    working = working.replace(pairedRegex, (raw, tagName: string, rawAttrs: string, inner: string, offset: number, full: string) => {
      changed = true
      const isStandalone =
        (offset === 0 || full[offset - 1] === '\n') &&
        /^[ \t]*(?:\n|$)/.test(full.slice(offset + raw.length))
      const def = getMdxComponent(tagName)
      const props = parseComponentAttributes(rawAttrs.trim())
      const restoredInner = restoreCode(inner)
      if (def && (isStandalone || def.inline)) {
        const rendered = def.render({
          name: tagName,
          props,
          children: restoredInner,
          raw: restoreCode(raw),
          renderMarkdown: renderInner,
          escapeHtml,
          inline: !isStandalone,
        })
        if (rendered !== null) {
          return isStandalone ? addBlock(rendered) : addInline(rendered)
        }
      }
      return isStandalone
        ? addBlock(renderRawBlockFallback(tagName, restoreCode(raw), '{% ', ' %}'))
        : addInline(renderRawInlineFallback(tagName, restoreCode(raw)))
    })
    if (!changed) break
  }

  return restoreCode(working)
}

/** 处理单行正文中的行内 JSX 注释与行内 PascalCase 组件（跳过反引号代码跨度） */
function transformInlineMdxLine(
  line: string,
  addInline: (html: string) => string,
  renderInner: (md: string) => string,
): string {
  let out = ''
  let i = 0

  while (i < line.length) {
    // 跳过行内代码跨度
    if (line[i] === '`') {
      let ticks = 1
      while (i + ticks < line.length && line[i + ticks] === '`') ticks++
      const closeIdx = line.indexOf('`'.repeat(ticks), i + ticks)
      if (closeIdx !== -1) {
        out += line.slice(i, closeIdx + ticks)
        i = closeIdx + ticks
        continue
      }
      out += line.slice(i)
      break
    }

    // 剥离行内 JSX 注释 {/* ... */}
    if (line[i] === '{' && line[i + 1] === '/' && line[i + 2] === '*') {
      const endComment = line.indexOf('*/}', i + 3)
      if (endComment !== -1) {
        i = endComment + 3
        continue
      }
    }

    // 检测行内 PascalCase 组件（排除前紧贴标识符的泛型如 Array<T>）
    if (line[i] === '<' && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))) {
      const open = parseJsxOpeningTag(line, i)
      if (open) {
        if (open.selfClosing) {
          const raw = line.slice(i, open.endIndex)
          const def = getMdxComponent(open.name)
          let rendered: string | null = null
          if (def?.inline) {
            rendered = def.render({
              name: open.name,
              props: parseComponentAttributes(open.rawAttrs),
              children: '',
              raw,
              renderMarkdown: renderInner,
              escapeHtml,
              inline: true,
            })
          }
          out += addInline(rendered ?? renderRawInlineFallback(open.name, raw))
          i = open.endIndex
          continue
        }
        const close = findMatchingClosingTag(line, open.name, open.endIndex)
        if (close) {
          const raw = line.slice(i, close.closeEnd)
          const children = line.slice(open.endIndex, close.closeStart)
          const def = getMdxComponent(open.name)
          let rendered: string | null = null
          if (def?.inline) {
            rendered = def.render({
              name: open.name,
              props: parseComponentAttributes(open.rawAttrs),
              children,
              raw,
              renderMarkdown: renderInner,
              escapeHtml,
              inline: true,
            })
          }
          out += addInline(rendered ?? renderRawInlineFallback(open.name, raw))
          i = close.closeEnd
          continue
        }
      }
    }

    out += line[i]
    i++
  }

  return out
}

/**
 * 将 MDX / Markdoc / Quarto / R Markdown 等 Markdown 衍生语法预处理为安全占位符，
 * 并在 markdown-it 渲染后无损回填（零 eval、跳过代码块与 frontmatter、未知组件原文兜底）。
 */
export function transformMarkdownDerivatives(
  source: string,
  options: TransformMarkdownDerivativesOptions,
): TransformMarkdownDerivativesResult {
  const { flavor, renderInner, depth = 0 } = options
  if (flavor === 'text' || !source || depth >= MAX_DERIVATIVE_DEPTH) {
    return { markdown: source, restore: (html) => html }
  }

  const normalizedSource = source.includes('\r\n') ? source.replace(/\r\n/g, '\n') : source
  const blockSlots: string[] = []
  const inlineSlots: string[] = []

  const addBlock = (html: string): string => {
    const id = blockSlots.push(html) - 1
    return `\n\n<div data-mdx-slot="${id}"></div>\n\n`
  }

  const addInline = (html: string): string => {
    const id = inlineSlots.push(html) - 1
    return `<span data-mdx-inline="${id}"></span>`
  }

  // 1. 保留文档首部 YAML frontmatter 原样，留给 markdownItFrontmatter 处理
  let frontmatterPrefix = ''
  let body = normalizedSource
  const fm = readFrontmatter(normalizedSource)
  if (fm) {
    const fmLines = normalizedSource.split('\n')
    frontmatterPrefix = `${fmLines.slice(0, fm.lineCount).join('\n')}\n`
    body = fmLines.slice(fm.lineCount).join('\n')
  }

  // 2. Markdoc 专属标签预处理（仅 .mdoc）
  if (flavor === 'mdoc') {
    body = renderMarkdocBlocks(body, addBlock, addInline, renderInner)
  }

  // 3. 逐行状态机：保护围栏代码块，处理 Quarto 代码头、::: 围栏容器、MDX ESM、块级 JSX 组件与行内 JSX
  const isMdx = flavor === 'mdx'
  const allowGenericDiv = flavor === 'quarto' || flavor === 'mdx'
  const lines = body.split(/\r?\n/)
  const outLines: string[] = []

  let i = 0
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0

  while (i < lines.length) {
    const line = lines[i]

    // 围栏代码块内部：只检测闭合围栏，绝不改写内部代码
    if (fenceChar) {
      outLines.push(line)
      const closeFence = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (closeFence && closeFence[1][0] === fenceChar && closeFence[1].length >= fenceLen) {
        fenceChar = null
        fenceLen = 0
      }
      i++
      continue
    }

    // 围栏代码块开启（同时规范化 Quarto/Rmd ```{lang, opts} 代码头）
    const normalizedFenceLine = normalizeQuartoFenceHeader(line)
    const openFence = /^[ \t]*(`{3,}|~{3,})/.exec(normalizedFenceLine)
    if (openFence) {
      fenceChar = openFence[1][0] as '`' | '~'
      fenceLen = openFence[1].length
      outLines.push(normalizedFenceLine)
      i++
      continue
    }

    // MDX 块级多行注释 {/* ... */}
    if (isMdx && /^[ \t]*\{\/\*/.test(line)) {
      let endIdx = i
      while (endIdx < lines.length && !lines[endIdx].includes('*/}')) {
        endIdx++
      }
      if (endIdx < lines.length) {
        const tail = lines[endIdx].slice(lines[endIdx].indexOf('*/}') + 3).trim()
        if (tail) outLines.push(transformInlineMdxLine(tail, addInline, renderInner))
        i = endIdx + 1
        continue
      }
    }

    // MDX 顶层 import / export 模块声明折叠（连续多条合并为一个折叠区）
    if (isMdx) {
      const esmEnd = consumeEsmStatement(lines, i)
      if (esmEnd !== null) {
        let blockEnd = esmEnd
        while (blockEnd < lines.length) {
          if (!lines[blockEnd].trim()) {
            // 若空行后仍是 import/export，继续合并；否则在此结束
            let probe = blockEnd + 1
            while (probe < lines.length && !lines[probe].trim()) probe++
            if (probe < lines.length && consumeEsmStatement(lines, probe) !== null) {
              blockEnd = probe
              continue
            }
            break
          }
          const nextEnd = consumeEsmStatement(lines, blockEnd)
          if (nextEnd === null) break
          blockEnd = nextEnd
        }
        const rawEsm = lines.slice(i, blockEnd).join('\n')
        outLines.push(addBlock(renderEsmBlock(rawEsm)))
        i = blockEnd
        continue
      }
    }

    // ::: 围栏容器（Docusaurus/VitePress/Quarto Callout 与通用 div）
    const divOpen = parseFencedDivOpen(line, allowGenericDiv)
    if (divOpen) {
      let depth = 1
      let j = i + 1
      let innerFenceChar: '`' | '~' | null = null
      let innerFenceLen = 0
      while (j < lines.length && depth > 0) {
        const cur = lines[j]
        if (innerFenceChar) {
          const cf = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(cur)
          if (cf && cf[1][0] === innerFenceChar && cf[1].length >= innerFenceLen) {
            innerFenceChar = null
            innerFenceLen = 0
          }
        } else {
          const of = /^[ \t]*(`{3,}|~{3,})/.exec(cur)
          if (of) {
            innerFenceChar = of[1][0] as '`' | '~'
            innerFenceLen = of[1].length
          } else if (parseFencedDivOpen(cur, true)) {
            depth++
          } else if (isFencedDivClose(cur, divOpen.colons)) {
            depth--
            if (depth === 0) break
          }
        }
        j++
      }

      if (depth === 0) {
        const innerMd = lines.slice(i + 1, j).join('\n')
        if (divOpen.kind === 'callout') {
          const html = renderAlertHtml(
            divOpen.alertType ?? 'note',
            divOpen.title,
            innerMd,
            renderInner,
            divOpen.label,
          )
          outLines.push(addBlock(html))
        } else if (divOpen.kind === 'details') {
          const title = divOpen.title || '展开详情'
          const html = [
            '<details class="mdx-accordion" data-mdx-component="details">',
            `<summary class="mdx-accordion-summary">${escapeHtml(title)}</summary>`,
            `<div class="mdx-accordion-body">${renderInner(dedentBlock(innerMd))}</div>`,
            '</details>',
          ].join('')
          outLines.push(addBlock(html))
        } else {
          const html = [
            `<div class="mdx-fenced-div" data-mdx-component="${escapeHtml(divOpen.label)}">`,
            `<div class="mdx-fenced-div-label">${escapeHtml(divOpen.label)}</div>`,
            `<div class="mdx-fenced-div-body">${renderInner(dedentBlock(innerMd))}</div>`,
            '</div>',
          ].join('')
          outLines.push(addBlock(html))
        }
        i = j + 1
        continue
      }
    }

    // MDX 块级 PascalCase JSX 组件（含多行属性与嵌套子 Markdown）
    if (isMdx && /^[ \t]*<[A-Z][A-Za-z0-9._]*(?=[\s/>]|$)/.test(line)) {
      const restText = lines.slice(i).join('\n')
      const leadSpaces = line.match(/^[ \t]*/)?.[0].length ?? 0
      const open = parseJsxOpeningTag(restText, leadSpaces)
      if (open) {
        if (open.selfClosing) {
          // 确认闭合标签后该行没有其他正文（否则交给行内处理）
          const afterTagLineEnd = restText.indexOf('\n', open.endIndex)
          const trailing = (
            afterTagLineEnd === -1
              ? restText.slice(open.endIndex)
              : restText.slice(open.endIndex, afterTagLineEnd)
          ).trim()
          if (!trailing) {
            const raw = restText.slice(leadSpaces, open.endIndex)
            const def = getMdxComponent(open.name)
            const rendered = def
              ? def.render({
                  name: open.name,
                  props: parseComponentAttributes(open.rawAttrs),
                  children: '',
                  raw,
                  renderMarkdown: renderInner,
                  escapeHtml,
                  inline: false,
                })
              : null
            outLines.push(addBlock(rendered ?? renderRawBlockFallback(open.name, raw)))
            const consumedLines = restText.slice(0, open.endIndex).split('\n').length
            i += consumedLines
            continue
          }
        } else {
          const close = findMatchingClosingTag(restText, open.name, open.endIndex)
          if (close) {
            const afterCloseLineEnd = restText.indexOf('\n', close.closeEnd)
            const trailing = (
              afterCloseLineEnd === -1
                ? restText.slice(close.closeEnd)
                : restText.slice(close.closeEnd, afterCloseLineEnd)
            ).trim()
            if (!trailing) {
              const raw = restText.slice(leadSpaces, close.closeEnd)
              const children = restText.slice(open.endIndex, close.closeStart)
              const def = getMdxComponent(open.name)
              const rendered = def
                ? def.render({
                    name: open.name,
                    props: parseComponentAttributes(open.rawAttrs),
                    children,
                    raw,
                    renderMarkdown: renderInner,
                    escapeHtml,
                    inline: false,
                  })
                : null
              outLines.push(addBlock(rendered ?? renderRawBlockFallback(open.name, raw)))
              const consumedLines = restText.slice(0, close.closeEnd).split('\n').length
              i += consumedLines
              continue
            }
          } else {
            // 未闭合的块级 JSX 标签：避免被 DOMPurify 静默吞掉，降级为原文展示
            const afterOpenLineEnd = restText.indexOf('\n', open.endIndex)
            const trailing = (
              afterOpenLineEnd === -1
                ? restText.slice(open.endIndex)
                : restText.slice(open.endIndex, afterOpenLineEnd)
            ).trim()
            if (!trailing) {
              const raw = restText.slice(leadSpaces, open.endIndex)
              outLines.push(addBlock(renderRawBlockFallback(open.name, raw)))
              const consumedLines = restText.slice(0, open.endIndex).split('\n').length
              i += consumedLines
              continue
            }
          }
        }
      }
    }

    // 普通正文行：MDX 模式下再处理行内 JSX 组件与行内 JSX 注释
    outLines.push(isMdx ? transformInlineMdxLine(line, addInline, renderInner) : line)
    i++
  }

  const transformedMarkdown = frontmatterPrefix + outLines.join('\n')

  return {
    markdown: transformedMarkdown,
    restore: (renderedHtml: string) => {
      if (blockSlots.length === 0 && inlineSlots.length === 0) return renderedHtml
      return renderedHtml
        .replace(/<div data-mdx-slot="(\d+)"><\/div>/g, (_m, idx) => blockSlots[Number(idx)] ?? '')
        .replace(/<span data-mdx-inline="(\d+)"><\/span>/g, (_m, idx) => inlineSlots[Number(idx)] ?? '')
    },
  }
}
