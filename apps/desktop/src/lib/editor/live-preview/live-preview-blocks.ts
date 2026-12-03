import { Facet, StateEffect, StateField, type EditorState } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { Table, parser as markdownLezerParser } from '@lezer/markdown'
import { parser as htmlParser } from '@lezer/html'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { LivePreviewBlock } from '@/components/markdown/LivePreviewBlock'
import { Button } from '@/components/ui/button'
import { markdownParser } from '@/lib/editor/markdown'
import type { PreviewRenderEnv } from '@/lib/preview/render-preview'
type Token = ReturnType<typeof markdownParser.parse>[number]
type FootnoteMeta = { id: number; subId?: number; label?: string }
function footnoteMeta(token: Token): FootnoteMeta { return token.meta as FootnoteMeta }

export const livePreviewConfig = Facet.define<{ filePath?: string }, { filePath?: string }>({
  combine: (values) => values[0] ?? {},
})

export interface PreviewBlock {
  from: number; to: number; source: string; kind: string
  env?: PreviewRenderEnv; referenceKey?: string; renderedHtml?: string; footnoteTargets?: string[]
}
export const showBlockPreview = StateEffect.define<number>()
/** frontmatter 等首屏块：显式进入源码编辑，不跟随光标自动展开 */
export const showBlockSource = StateEffect.define<number>()

function blockEnd(tokens: Token[], index: number): number {
  let depth = tokens[index].nesting
  let end = index + 1
  while (depth > 0 && end < tokens.length) depth += tokens[end++].nesting
  return end
}

function footnoteRefs(tokens: Token[]): Token[] {
  return tokens.flatMap((token) => token.type === 'footnote_ref' ? [token] : footnoteRefs(token.children ?? []))
}

function footnoteId(token: Token, env: PreviewRenderEnv): string {
  return markdownParser.renderer.rules.footnote_anchor_name!([token], 0, markdownParser.options, env, markdownParser.renderer)
}

function referenceId(token: Token, env: PreviewRenderEnv): string {
  const subId = footnoteMeta(token).subId ?? 0
  return `fnref${footnoteId(token, env)}${subId > 0 ? `:${subId}` : ''}`
}

/** HTML grammar matches containers across Markdown blank lines; fences stay masked. */
function detailsTokenRanges(state: EditorState, tokens: Token[]): Map<number, number> {
  const htmlTokens = tokens.flatMap((token, index) => {
    if (token.type !== 'html_block' || token.level !== 0 || !token.map) return []
    return [{ index, from: state.doc.line(token.map[0] + 1).from,
      to: state.doc.line(Math.min(token.map[1], state.doc.lines)).to }]
  })
  if (!htmlTokens.length) return new Map()
  const source = state.doc.toString()
  const chunks: string[] = []
  let offset = 0
  for (const token of htmlTokens) {
    chunks.push(source.slice(offset, token.from).replace(/[^\r\n]/g, ' '), source.slice(token.from, token.to))
    offset = token.to
  }
  chunks.push(source.slice(offset).replace(/[^\r\n]/g, ' '))
  const htmlSource = chunks.join('')
  const ranges = new Map<number, number>()
  htmlParser.parse(htmlSource).iterate({ enter(node) {
    if (node.name !== 'Element') return
    const tag = node.node.getChild('OpenTag')?.getChild('TagName')
    const close = node.node.getChild('CloseTag')
    if (!tag || htmlSource.slice(tag.from, tag.to).toLowerCase() !== 'details' || !close) return
    const first = htmlTokens.find((token) => token.from <= node.from && token.to > node.from)
    const last = htmlTokens.find((token) => token.from <= close.from && token.to >= close.to)
    if (first && last) {
      ranges.set(first.index, Math.max(ranges.get(first.index) ?? 0, last.index + 1))
      return false
    }
  } })
  return ranges
}

/** markdown-it's source maps determine block boundaries; never serialize rendered HTML back. */
export function parsePreviewBlocks(state: EditorState): PreviewBlock[] {
  const blocks: PreviewBlock[] = []
  const env: PreviewRenderEnv = {}
  const tokens = markdownParser.parse(state.doc.toString(), env)
  const detailsRanges = detailsTokenRanges(state, tokens)
  const referenceKey = JSON.stringify(env.references ?? {})
  const blockEnv: PreviewRenderEnv = { references: env.references }
  const notes = tokens.flatMap((token, index) => token.type === 'footnote_open' ? [tokens.slice(index, blockEnd(tokens, index))] : [])
  const noteHtml = (parts: Token[][]) => {
    if (!parts.length) return ''
    return markdownParser.renderer.render([
      tokens.find((token) => token.type === 'footnote_block_open')!,
      ...parts.flat(), tokens.find((token) => token.type === 'footnote_block_close')!,
    ], markdownParser.options, env)
  }
  const lastDefinitions = new Map(env.footnoteDefinitions?.map((definition) => [definition.label, definition]))
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (token.level !== 0 || !token.map) continue
    const detailsEnd = detailsRanges.get(index)
    const blockTokens = tokens.slice(index, detailsEnd ?? blockEnd(tokens, index))
    const refs = footnoteRefs(blockTokens)
    let kind = token.type
    // Nested fences need their list indentation and numbering when rendered independently.
    const codeList = ['bullet_list_open', 'ordered_list_open'].includes(kind) && blockTokens.some((part) => ['fence', 'code_block'].includes(part.type))
    if (kind === 'paragraph_open') {
      const children = tokens[index + 1]?.children ?? []
      if (!refs.length && !children.some((child) => ['image', 'html_inline', 'math_inline', 'math_inline_double'].includes(child.type))) continue
      kind = 'rich-paragraph'
    } else if (!refs.length && !codeList && !['table_open', 'fence', 'code_block', 'html_block', 'montree_artifact', 'math_block', 'blockquote_open', 'alert_open', 'frontmatter'].includes(kind)) continue
    let [start, end] = token.map
    // The plugin maps alert_open to its body; alert_title maps the marker line.
    if (kind === 'alert_open') start = tokens[index + 1]?.map?.[0] ?? start
    if (detailsEnd) {
      kind = 'details'
      end = tokens[detailsEnd - 1].map![1]
    }
    if (start >= state.doc.lines || end <= start) continue
    const from = state.doc.line(start + 1).from
    const to = state.doc.line(Math.min(end, state.doc.lines)).to
    if ((blocks.at(-1)?.to ?? -1) > from) continue
    const source = state.sliceDoc(from, to)
    if (kind === 'html_block' && /^\s*<!--/.test(source)) {
      // Incomplete or mixed HTML stays editable; a standalone comment gets a discoverable summary.
      if (!/^\s*<!--(?:(?!-->)[\s\S])*-->\s*$/.test(source)) continue
      kind = 'html-comment'
    }
    const attachedNotes = notes.filter((part) => {
      const note = part[0]
      const meta = footnoteMeta(note)
      if (!meta.label) return refs.some((ref) => footnoteMeta(ref).id === meta.id)
      const definition = lastDefinitions.get(meta.label)
      return definition && definition.map[0] >= start && definition.map[1] <= end
    })
    const renderedHtml = refs.length || detailsEnd ? markdownParser.renderer.render(blockTokens, markdownParser.options, env) + noteHtml(attachedNotes) : undefined
    const footnoteTargets = refs.map((ref) => referenceId(ref, env))
    footnoteTargets.push(...attachedNotes.map((part) => `fn${footnoteId(part[0], env)}`))
    blocks.push({ from, to, source, kind, env: blockEnv, referenceKey, renderedHtml, footnoteTargets })
  }
  for (const definition of env.footnoteDefinitions ?? []) {
    const from = state.doc.line(definition.map[0] + 1).from
    const to = state.doc.line(Math.min(definition.map[1], state.doc.lines)).to
    if (blocks.some((block) => from < block.to && to > block.from)) continue
    const parts = lastDefinitions.get(definition.label) === definition ? notes.filter((part) => footnoteMeta(part[0]).label === definition.label) : []
    blocks.push({ from, to, source: state.sliceDoc(from, to), kind: 'footnote-definition', env: blockEnv,
      referenceKey, renderedHtml: noteHtml(parts), footnoteTargets: [
        ...parts.map((part) => `fn${footnoteId(part[0], env)}`), ...footnoteRefs(parts.flat()).map((ref) => referenceId(ref, env)),
      ] })
  }
  // Definitions have no rendered body, but retain an explicit route back to their source.
  for (const node of tableParser.parse(state.doc.toString()).topNode.getChildren('LinkReference')) {
    const from = state.doc.lineAt(node.from).from
    const to = state.doc.lineAt(node.to).to
    if (blocks.some((block) => from < block.to && to > block.from)) continue
    const source = state.sliceDoc(from, to)
    const definitionEnv: PreviewRenderEnv = {}
    markdownParser.parse(source, definitionEnv)
    if (!Object.keys(definitionEnv.references ?? {}).length) continue
    blocks.push({ from, to, source, kind: 'reference-definition', env: blockEnv, referenceKey })
  }
  return blocks.sort((a, b) => a.from - b.from)
}

const tableParser = markdownLezerParser.configure([Table])

/** Lezer provides exact cell offsets, including escaped pipes and inline code. */
export function tableCellRange(block: PreviewBlock, row: number, column: number): { from: number; to: number } | undefined {
  const tree = tableParser.parse(block.source)
  const table = tree.topNode.getChild('Table')
  const rows = table?.getChildren('TableHeader').concat(table.getChildren('TableRow')) ?? []
  const cell = rows[row]?.getChildren('TableCell')[column]
  return cell ? { from: block.from + cell.from, to: block.from + cell.to } : undefined
}

/**
 * 已渲染块的高度缓存（按 kind + 源码）：重建 widget 时以 estimatedHeight 预留高度，
 * 异步内容（Mermaid、图片、公式）出图前编辑器布局不塌陷、不跳动。
 */
const blockHeights = new Map<string, number>()
const HEIGHT_CACHE_LIMIT = 256
function heightKey(block: PreviewBlock): string { return `${block.kind}\u0000${block.source}` }

class PreviewBlockWidget extends WidgetType {
  private root?: Root
  private observer?: ResizeObserver
  private measureFrameId: number | null = null
  private alive = true

  constructor(readonly block: PreviewBlock, readonly filePath: string | undefined) { super() }
  // 与位置无关：上方输入只平移块，不应销毁重建（重建会重新异步渲染 Mermaid 并跳高度）。
  // 点击编辑时用 posAtDOM 取当前位置。
  eq(other: PreviewBlockWidget): boolean {
    return this.block.kind === other.block.kind && this.block.source === other.block.source && this.block.referenceKey === other.block.referenceKey && this.block.renderedHtml === other.block.renderedHtml && this.filePath === other.filePath
  }
  get estimatedHeight(): number { return blockHeights.get(heightKey(this.block)) ?? -1 }
  toDOM(view: EditorView): HTMLElement {
    this.alive = true
    const dom = document.createElement('div')
    dom.className = 'cm-live-block markdown-preview'
    dom.dataset.previewKind = this.block.kind
    dom.contentEditable = 'false'
    const reserved = blockHeights.get(heightKey(this.block))
    if (reserved) dom.style.minHeight = `${reserved}px`
    const currentFrom = () => { try { return view.posAtDOM(dom) } catch { return this.block.from } }
    const edit = (relative?: { from: number; to: number }) => {
      if (!this.alive) return
      const base = currentFrom()
      const range = relative ? { from: base + relative.from - this.block.from, to: base + relative.to - this.block.from } : { from: base, to: base }
      if (this.block.kind === 'frontmatter' || this.block.kind === 'html-comment') {
        // 属性和备注不会因初始光标位置而铺开；保留独立的查看与编辑操作。
        view.dispatch({
          selection: this.block.kind === 'frontmatter' ? { anchor: base, head: base + this.block.source.length } : { anchor: base + this.block.source.indexOf('<!--') + 4 },
          effects: [showBlockSource.of(base), EditorView.scrollIntoView(base, { y: 'nearest' })],
        })
        view.focus()
        return
      }
      view.dispatch({ selection: { anchor: range.from, head: range.to }, effects: EditorView.scrollIntoView(range.from, { y: 'nearest' }) })
      view.focus()
    }
    this.root = createRoot(dom)
    this.root.render(createElement(LivePreviewBlock, {
      source: this.block.source, filePath: this.filePath, env: this.block.env,
      kind: this.block.kind,
      renderedHtml: this.block.renderedHtml,
      editLabel: this.block.kind === 'reference-definition' ? '编辑引用定义' : this.block.kind === 'footnote-definition' ? '编辑脚注' : this.block.kind === 'frontmatter' ? '编辑属性源码' : '编辑源码',
      onFootnoteJump: (id) => {
        const target = view.state.field(livePreviewBlocks).blocks.find((block) => block.footnoteTargets?.includes(id))
        if (!target) return
        view.dispatch({ effects: [showBlockPreview.of(target.from), EditorView.scrollIntoView(target.from, { y: 'center' })] })
      },
      onEdit: () => edit(),
      onCell: (row, column) => edit(tableCellRange(this.block, row, column)),
    }))
    const key = heightKey(this.block)
    this.observer = new ResizeObserver(() => {
      if (!this.alive || this.measureFrameId !== null) return
      const flushMeasure = () => {
        this.measureFrameId = null
        if (!this.alive) return
        const height = dom.getBoundingClientRect().height
        // 内容出图后释放预留，记录真实高度供下次重建
        if (height > 0 && dom.firstElementChild && !dom.querySelector('.animate-spin')) {
          dom.style.minHeight = ''
          blockHeights.delete(key); blockHeights.set(key, dom.getBoundingClientRect().height)
          while (blockHeights.size > HEIGHT_CACHE_LIMIT) blockHeights.delete(blockHeights.keys().next().value as string)
        }
        view.requestMeasure()
      }
      if (typeof requestAnimationFrame === 'function') {
        this.measureFrameId = requestAnimationFrame(flushMeasure)
      } else {
        flushMeasure()
      }
    })
    this.observer.observe(dom)
    return dom
  }
  ignoreEvent(): boolean { return true }
  destroy(): void {
    this.alive = false
    if (this.measureFrameId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.measureFrameId)
      this.measureFrameId = null
    }
    this.observer?.disconnect()
    const root = this.root
    this.root = undefined
    // The owning React editor may itself be unmounting during this call.
    queueMicrotask(() => root?.unmount())
  }
}

class SourceToolbarWidget extends WidgetType {
  private root?: Root
  constructor(readonly from: number) { super() }
  eq(other: SourceToolbarWidget): boolean { return this.from === other.from }
  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement('div')
    dom.className = 'cm-live-block-actions cm-live-source-toolbar'
    dom.contentEditable = 'false'
    this.root = createRoot(dom)
    this.root.render(createElement(Button, {
      size: 'xs', variant: 'ghost', onClick: () => {
        view.dispatch({ effects: showBlockPreview.of(this.from) })
        view.contentDOM.blur()
      },
    }, '完成编辑并预览'))
    return dom
  }
  ignoreEvent(): boolean { return true }
  destroy(): void { const root = this.root; this.root = undefined; queueMicrotask(() => root?.unmount()) }
}

function decorations(state: EditorState, blocks: PreviewBlock[], previewAt?: number, sourceAt?: number): DecorationSet {
  const config = state.facet(livePreviewConfig)
  return Decoration.set(blocks.flatMap((block) => {
    const active = block.kind === 'frontmatter' || block.kind === 'html-comment'
      ? sourceAt === block.from
      : state.selection.ranges.some((range) => range.from <= block.to && range.to >= block.from) && block.from !== previewAt
    if (active) {
      const lines = [Decoration.widget({ block: true, side: -1, widget: new SourceToolbarWidget(block.from) }).range(block.from)]
      for (let line = state.doc.lineAt(block.from).number; line <= state.doc.lineAt(block.to).number; line++) {
        lines.push(Decoration.line({ class: 'cm-live-source-block' }).range(state.doc.line(line).from))
      }
      return lines
    }
    return [Decoration.replace({ block: true, widget: new PreviewBlockWidget(block, config.filePath) }).range(block.from, block.to)]
  }), true)
}

/** Direct state decorations are required for replacements spanning line breaks (CM6 API). */
export const livePreviewBlocks = StateField.define<{ blocks: PreviewBlock[]; decorations: DecorationSet; previewAt?: number; sourceAt?: number }>({
  create(state) {
    const blocks = parsePreviewBlocks(state)
    return { blocks, decorations: decorations(state, blocks) }
  },
  update(value, transaction) {
    const blocks = transaction.docChanged ? parsePreviewBlocks(transaction.state) : value.blocks
    let previewAt = transaction.docChanged || transaction.selection ? undefined : value.previewAt
    let sourceAt = value.sourceAt === undefined ? undefined : transaction.changes.mapPos(value.sourceAt)
    for (const effect of transaction.effects) {
      if (effect.is(showBlockPreview)) {
        previewAt = effect.value
        sourceAt = undefined
      }
      if (effect.is(showBlockSource)) {
        sourceAt = effect.value
        previewAt = undefined
      }
    }
    // 光标离开属性或备注时收起；在块内打字时保留源码编辑。
    if (sourceAt !== undefined && transaction.selection) {
      const sourceBlock = blocks.find((block) => (block.kind === 'frontmatter' || block.kind === 'html-comment') && block.from === sourceAt)
      if (sourceBlock && !transaction.state.selection.ranges.some((range) => range.from <= sourceBlock.to && range.to >= sourceBlock.from)) {
        sourceAt = undefined
      }
    }
    if (transaction.docChanged || transaction.selection || transaction.reconfigured || previewAt !== value.previewAt || sourceAt !== value.sourceAt) {
      return { blocks, decorations: decorations(transaction.state, blocks, previewAt, sourceAt), previewAt, sourceAt }
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
})
