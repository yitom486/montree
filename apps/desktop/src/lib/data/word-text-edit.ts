import { W, XML } from './word-xml'

const invalidXmlText = (value: string): boolean => /[\u0000-\u0008\u000B-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)
const splitSurrogate = (value: string, index: number): boolean => index > 0 && index < value.length && /[\uD800-\uDBFF]/.test(value[index - 1]) && /[\uDC00-\uDFFF]/.test(value[index])
const FORBIDDEN_ANCESTORS = new Set(['ins', 'del', 'moveFrom', 'moveTo'])
const FORBIDDEN_RUN_CHILDREN = new Set(['fldChar', 'instrText', 'drawing', 'pict', 'object', 'footnoteReference', 'endnoteReference', 'commentReference'])

export const wChildren = (node: Element, name: string): Element[] => Array.from(node.children).filter((item) => item.namespaceURI === W && item.localName === name)
export const wDescendants = (node: Element | Document, name: string): Element[] => Array.from(node.getElementsByTagNameNS(W, name))

function onOff(props: Element | undefined, name: string): boolean | undefined {
  if (!props) return undefined
  const node = Array.from(props.children).find((item) => item.namespaceURI === W && item.localName === name)
  if (!node) return undefined
  const val = node.getAttributeNS(W, 'val') ?? node.getAttribute('val')
  if (val === '0' || val === 'false' || val === 'off') return false
  return true
}

function hasUnderline(props: Element | undefined): boolean | undefined {
  if (!props) return undefined
  const node = Array.from(props.children).find((item) => item.namespaceURI === W && item.localName === 'u')
  if (!node) return undefined
  const val = node.getAttributeNS(W, 'val') ?? node.getAttribute('val')
  if (val === 'none') return false
  return true
}

function ancestorName(node: Element, names: Set<string>): string | undefined {
  let current: Element | null = node
  while (current) {
    if (current.namespaceURI === W && names.has(current.localName)) return current.localName
    current = current.parentElement
  }
  return undefined
}

function create(doc: Document, name: string, template?: Element): Element {
  const prefix = template?.prefix || 'w'
  return doc.createElementNS(W, `${prefix}:${name}`)
}

function setText(node: Element, value: string): void {
  node.textContent = value
  if (/^\s|\s$|\s\s/.test(value)) node.setAttributeNS(XML, 'xml:space', 'preserve')
  else node.removeAttributeNS(XML, 'space')
}

export interface WordRunInfo {
  id: string
  text: string
  kind: 'text' | 'tab' | 'break'
  editable: boolean
  bold?: boolean
  italic?: boolean
  underline?: boolean
}

export interface WordParagraphInfo {
  id: string
  text: string
  runs: WordRunInfo[]
}

export interface WordTextEdit {
  paragraphId: string
  runId?: string
  start?: number
  end?: number
  expectedText: string
  text: string
}

interface Piece {
  kind: 'text' | 'tab' | 'break'
  editable: boolean
  text: string
  run: Element
  node: Element
  reason?: string
}

function runPieces(run: Element): Piece[] {
  const forbidden = Array.from(run.children).find((item) => item.namespaceURI === W && FORBIDDEN_RUN_CHILDREN.has(item.localName))
  const revision = ancestorName(run, FORBIDDEN_ANCESTORS)
  const textNodes = wChildren(run, 't').length
  const blocked = forbidden ? `含 ${forbidden.localName} 的内容暂不支持编辑`
    : revision ? '含修订痕迹的段落暂不支持编辑'
    : !contentOnly(run) ? '文字片段含有不支持的结构'
    : textNodes > 1 || (textNodes === 1 && Array.from(run.children).some((child) => !['rPr', 't'].includes(child.localName)))
      ? '含多个节点的文字片段暂不支持局部编辑' : undefined
  const pieces: Piece[] = []
  for (const child of Array.from(run.children)) {
    if (child.namespaceURI !== W) continue
    if (child.localName === 't') pieces.push({ kind: 'text', editable: !blocked, text: child.textContent ?? '', run, node: child, reason: blocked })
    else if (child.localName === 'tab') pieces.push({ kind: 'tab', editable: false, text: '\t', run, node: child, reason: blocked ?? '包含不可安全编辑的制表符' })
    else if (child.localName === 'br' || child.localName === 'cr') pieces.push({ kind: 'break', editable: false, text: '\n', run, node: child, reason: blocked ?? '包含不可安全编辑的换行' })
  }
  return pieces
}

function collectRuns(root: Element): Element[] {
  const runs: Element[] = []
  const walk = (node: Element): void => {
    if (node.namespaceURI === W && node.localName === 'r') {
      runs.push(node)
      return
    }
    if (node.namespaceURI === W && node.localName === 'p' && node !== root) return
    for (const child of Array.from(node.children)) walk(child)
  }
  walk(root)
  return runs
}

function runKind(group: Piece[]): WordRunInfo['kind'] {
  if (group.length > 0 && group.every((item) => item.kind === 'tab')) return 'tab'
  if (group.length > 0 && group.every((item) => item.kind === 'break')) return 'break'
  return 'text'
}

export function paragraphModel(paragraph: Element): { text: string; pieces: Piece[]; runs: WordRunInfo[] } {
  const pieces = collectRuns(paragraph).flatMap(runPieces)
  const seen: Element[] = []
  const runs: WordRunInfo[] = []
  for (const piece of pieces) {
    if (seen.includes(piece.run)) continue
    seen.push(piece.run)
    const group = pieces.filter((item) => item.run === piece.run)
    const props = wChildren(piece.run, 'rPr')[0]
    runs.push({
      id: `r${runs.length + 1}`,
      text: group.map((item) => item.text).join(''),
      kind: runKind(group),
      editable: group.every((item) => item.editable && item.kind === 'text'),
      bold: onOff(props, 'b'),
      italic: onOff(props, 'i'),
      underline: hasUnderline(props),
    })
  }
  return { text: pieces.map((item) => item.text).join(''), pieces, runs }
}

export function listBodyParagraphs(documentXml: Document): Element[] {
  const body = wDescendants(documentXml, 'body')[0]
  if (!body) throw new Error('Word 文档缺少正文')
  return wDescendants(body, 'p')
}

export function readWordParagraphs(documentXml: Document): WordParagraphInfo[] {
  return listBodyParagraphs(documentXml).map((paragraph, index) => {
    const model = paragraphModel(paragraph)
    return { id: `p${index + 1}`, text: model.text, runs: model.runs }
  })
}

function integer(value: unknown, name: string, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) throw new Error(`${name} 越界或不是整数`)
  return value as number
}

function keys(args: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(args)) if (!allowed.includes(key)) throw new Error(`不支持的参数：${key}`)
}

function parseId(value: unknown, prefix: string, label: string): number {
  if (typeof value !== 'string' || !new RegExp(`^${prefix}[1-9][0-9]*$`).test(value)) throw new Error(`${label} 无效`)
  return Number(value.slice(prefix.length))
}

function contentOnly(run: Element): boolean {
  return Array.from(run.children).every((item) => item.namespaceURI === W && ['rPr', 't', 'tab', 'br', 'cr'].includes(item.localName))
}

function makeSegment(template: Element, text: string): Element {
  const run = create(template.ownerDocument, 'r', template)
  const props = wChildren(template, 'rPr')[0]
  if (props) run.appendChild(props.cloneNode(true))
  if (text === '\t') run.appendChild(create(template.ownerDocument, 'tab', template))
  else if (text === '\n') run.appendChild(create(template.ownerDocument, 'br', template))
  else {
    const node = create(template.ownerDocument, 't', template)
    setText(node, text)
    run.appendChild(node)
  }
  return run
}

function runsFromText(template: Element, text: string): Element[] {
  if (!text) return []
  const parts = text.split(/(\t|\n)/).filter((part) => part.length > 0)
  return parts.map((part) => makeSegment(template, part))
}

function insertRuns(reference: Element, runs: Element[]): void {
  const parent = reference.parentNode
  if (!parent) throw new Error('Word 段落结构损坏')
  for (const run of runs) parent.insertBefore(run, reference)
}

function removeContentRun(run: Element): void {
  if (!contentOnly(run)) throw new Error('无法安全删除含有其他内容的文字片段')
  run.parentNode?.removeChild(run)
}

interface PlannedEdit {
  paragraph: Element
  start: number
  end: number
  text: string
  model: ReturnType<typeof paragraphModel>
  full: boolean
}

export function parseWordTextEdits(args: Record<string, unknown>, paragraphs: Element[]): WordTextEdit[] {
  keys(args, ['documentPath', 'revision', 'edits', 'expectedCount', 'workspaceId'])
  if (!Array.isArray(args.edits) || !args.edits.length || args.edits.length > 100 || args.expectedCount !== args.edits.length) {
    throw new Error('expectedCount 必须与 edits 数量完全匹配（1–100）')
  }
  return args.edits.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('edit 必须是对象')
    const row = raw as Record<string, unknown>
    keys(row, ['paragraphId', 'runId', 'start', 'end', 'expectedText', 'text'])
    const paragraphIndex = parseId(row.paragraphId, 'p', '段落编号')
    if (paragraphIndex > paragraphs.length) throw new Error('段落不存在')
    if (typeof row.expectedText !== 'string') throw new Error('expectedText 必须是字符串')
    if (typeof row.text !== 'string') throw new Error('text 必须是字符串')
    if (row.text.length > 50000 || invalidXmlText(row.text)) throw new Error('text 必须为有效文本（最多50000字）')
    if (row.runId !== undefined) parseId(row.runId, 'r', '片段编号')
    if (row.start !== undefined) integer(row.start, 'start', 0, 1_000_000)
    if (row.end !== undefined) integer(row.end, 'end', 0, 1_000_000)
    if ((row.start === undefined) !== (row.end === undefined)) throw new Error('start 与 end 必须成对提供')
    return { paragraphId: row.paragraphId as string, runId: row.runId as string | undefined, start: row.start as number | undefined, end: row.end as number | undefined, expectedText: row.expectedText, text: row.text.replace(/\r\n?/g, '\n') }
  })
}

export function planWordTextEdits(paragraphs: Element[], edits: WordTextEdit[]): PlannedEdit[] {
  const plans = edits.map((edit) => {
    const paragraph = paragraphs[parseId(edit.paragraphId, 'p', '段落编号') - 1]
    if (!paragraph) throw new Error('段落不存在')
    const model = paragraphModel(paragraph)
    let origin = 0
    let scope = model.text
    if (edit.runId) {
      const run = model.runs[parseId(edit.runId, 'r', '片段编号') - 1]
      if (!run) throw new Error('片段不存在')
      const runIndex = parseId(edit.runId, 'r', '片段编号') - 1
      origin = model.runs.slice(0, runIndex).reduce((sum, item) => sum + item.text.length, 0)
      scope = run.text
      if (!run.editable) throw new Error('该片段暂不支持编辑')
    }
    const start = edit.start === undefined ? 0 : edit.start
    const end = edit.end === undefined ? scope.length : edit.end
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > scope.length) throw new Error('字符范围越界')
    if (splitSurrogate(scope, start) || splitSurrogate(scope, end)) throw new Error('字符范围不能拆开 Unicode 代理对')
    if (scope.slice(start, end) !== edit.expectedText) throw new Error('expectedText 与目标原文不匹配')
    const absoluteStart = origin + start
    const absoluteEnd = origin + end
    const full = !edit.runId && absoluteStart === 0 && absoluteEnd === model.text.length
    if (full && (ancestorName(paragraph, FORBIDDEN_ANCESTORS) || collectRuns(paragraph).some((run) =>
      !contentOnly(run) || ancestorName(run, FORBIDDEN_ANCESTORS)))) {
      throw new Error('段落含修订痕迹或不可安全编辑的结构')
    }
    if (!full) {
      let offset = 0
      for (const piece of model.pieces) {
        const next = offset + piece.text.length
        const overlaps = absoluteStart < next && absoluteEnd > offset
        const interior = absoluteStart < next && absoluteEnd > offset && !(absoluteStart <= offset && absoluteEnd >= next)
        if (overlaps && !piece.editable) throw new Error(piece.reason ?? '该范围包含不可安全编辑的内容')
        if (interior && piece.kind !== 'text') throw new Error(piece.reason ?? '该范围包含不可安全编辑的内容')
        offset = next
      }
    }
    return { paragraph, start: absoluteStart, end: absoluteEnd, text: edit.text, model, full }
  })
  const byParagraph = new Map<Element, PlannedEdit[]>()
  for (const plan of plans) {
    const group = byParagraph.get(plan.paragraph)
    if (group) group.push(plan)
    else byParagraph.set(plan.paragraph, [plan])
  }
  for (const group of byParagraph.values()) {
    group.sort((a, b) => a.start - b.start || a.end - b.end)
    for (let i = 1; i < group.length; i++) {
      const prev = group[i - 1], next = group[i]
      if (next.start < prev.end || (next.start === prev.end && (prev.start === prev.end || next.start === next.end))) {
        throw new Error('同批编辑范围重叠或插入位置重复')
      }
    }
  }
  return plans
}

function touches(offset: number, next: number, start: number, end: number): boolean {
  if (start < end) return start < next && end > offset
  if (start === 0) return offset === 0
  return start > offset && start <= next
}

function appendToParagraph(paragraph: Element, runs: Element[]): void {
  const pPr = wChildren(paragraph, 'pPr')[0]
  if (!pPr) {
    for (const run of runs) paragraph.appendChild(run)
    return
  }
  for (const run of runs) paragraph.appendChild(run)
}

function applyPlan(plan: PlannedEdit): void {
  const { paragraph, start, end, text } = plan
  const model = paragraphModel(paragraph)
  const full = plan.full && start === 0 && end === model.text.length
  let templateOffset = 0
  let template = model.pieces[0]?.run
  for (const piece of model.pieces) {
    const next = templateOffset + piece.text.length
    if (touches(templateOffset, next, start, end) && piece.kind === 'text') {
      template = piece.run
      break
    }
    templateOffset = next
  }
  template = template ?? collectRuns(paragraph)[0] ?? create(paragraph.ownerDocument, 'r')
  const created = runsFromText(template, text)
  if (full || (!model.pieces.length && start === 0 && end === 0)) {
    const first = model.pieces[0]?.run
    if (first) insertRuns(first, created)
    else appendToParagraph(paragraph, created)
    const seen = new Set<Element>()
    for (const piece of model.pieces) {
      if (seen.has(piece.run)) continue
      seen.add(piece.run)
      removeContentRun(piece.run)
    }
    return
  }
  let offset = 0
  let inserted = false
  const removed = new Set<Element>()
  for (const piece of model.pieces) {
    const next = offset + piece.text.length
    if (!touches(offset, next, start, end)) {
      offset = next
      continue
    }
    const from = Math.max(0, start - offset)
    const to = Math.min(piece.text.length, Math.max(from, end - offset))
    if (piece.kind !== 'text' || !piece.editable) throw new Error(piece.reason ?? '该范围包含不可安全编辑的内容')
    const current = piece.text
    const parent = piece.run.parentNode
    if (!parent) throw new Error('Word 段落结构损坏')
    const reference = piece.run.nextSibling
    if (from > 0) {
      setText(piece.node, current.slice(0, from))
      if (!inserted) {
        for (const run of created) parent.insertBefore(run, reference)
        inserted = true
      }
      const suffix = current.slice(to)
      if (suffix) parent.insertBefore(makeSegment(piece.run, suffix), reference)
    } else {
      if (!inserted) {
        insertRuns(piece.run, created)
        inserted = true
      }
      const suffix = current.slice(to)
      if (suffix) setText(piece.node, suffix)
      else removed.add(piece.run)
    }
    offset = next
  }
  for (const run of removed) if (run.parentNode) removeContentRun(run)
  if (!inserted) {
    const last = model.pieces.at(-1)?.run
    if (last) {
      const parent = last.parentNode
      if (!parent) throw new Error('Word 段落结构损坏')
      for (const run of created) parent.insertBefore(run, last.nextSibling)
    } else appendToParagraph(paragraph, created)
  }
}

export function applyWordTextEdits(documentXml: Document, edits: WordTextEdit[]): number {
  const paragraphs = listBodyParagraphs(documentXml)
  const plans = planWordTextEdits(paragraphs, edits)
  const unique = new Map<Element, PlannedEdit[]>()
  for (const plan of plans) {
    const list = unique.get(plan.paragraph) ?? []
    list.push(plan)
    unique.set(plan.paragraph, list)
  }
  for (const group of unique.values()) {
    group.sort((a, b) => b.start - a.start)
    for (const plan of group) applyPlan(plan)
  }
  return plans.length
}
