import {
  getDocumentKind,
  type MontreeSnapshotArgs,
  type MontreeSnapshotResource,
  type ReadingMarkCategory,
} from '@montree/contracts'
import type { MarkProposalItem, MarkProposalKind, MarkProposalPayload } from '@montree/annotations'
import { useReaderNavigationStore } from '@/stores/reader-navigation-store'
import { collectActiveDocument, collectReadingState } from './collect-turn-context'
import {
  readCurrentDocumentText,
  readViewportText,
  getReaderContentProvider,
} from './reader-content-registry'
import { readChapterByRef } from './read-chapter-by-ref'
import { buildPresentResult } from './present-result-builder'
import { getReaderViewportRect, readReaderVisualContext } from './reader-visual-context'
import {
  createBookmarkForAgent,
  createNoteForAgent,
  listHighlightsForAgent,
  listMarksForAgent,
  proposeMarkAtForAgentResult,
} from './read-marks-for-agent'
import { suggestChaptersForAgent } from './suggest-chapters-for-agent'
import {
  deleteTocDraftEntry,
  readTocDraft,
  upsertTocDraftEntry,
  writeTocDraft,
} from './toc-draft'
import { readSelectionWithContext } from './read-selection-context'
import { searchReaderContent } from './search-reader-content'
import { inspectIndexedContentForAgent } from './inspect-indexed-content'
import type { MontreeActiveDocument, MontreeReadingState } from './turn-context'
import { requireDocumentTools, getDocumentTools } from './document-tool-registry'
import { currentProposalOrigin, takeAcpToolCallId } from './proposal-origin'

function parseMarkProposalArgs(args?: MontreeSnapshotArgs): MarkProposalPayload {
  const marksRaw = (args as { marks?: unknown } | undefined)?.marks
  const marks = Array.isArray(marksRaw)
    ? marksRaw
        .map((row): MarkProposalItem | null => {
          if (!row || typeof row !== 'object') return null
          const item = row as Record<string, unknown>
          const excerpt = typeof item.excerpt === 'string' ? item.excerpt.trim() : ''
          if (!excerpt) return null
          const kind =
            item.kind === 'highlight' || item.kind === 'note' || item.kind === 'auto'
              ? (item.kind as MarkProposalKind)
              : undefined
          const category =
            typeof item.category === 'string' &&
            ['note', 'concept', 'quote', 'method', 'question', 'diagram'].includes(item.category)
              ? (item.category as ReadingMarkCategory)
              : undefined
          const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim() : undefined
          return {
            excerpt,
            note: typeof item.note === 'string' ? item.note : undefined,
            flatIndex:
              typeof item.flatIndex === 'number' && Number.isFinite(item.flatIndex)
                ? item.flatIndex
                : undefined,
            kind,
            category,
            title,
          }
        })
        .filter((row): row is MarkProposalItem => row !== null)
    : undefined

  const kind =
    args?.kind === 'highlight' || args?.kind === 'note' || args?.kind === 'auto'
      ? args.kind
      : undefined

  const rawArgs = args as Record<string, unknown> | undefined
  const category =
    typeof rawArgs?.category === 'string' &&
    ['note', 'concept', 'quote', 'method', 'question', 'diagram'].includes(rawArgs.category)
      ? (rawArgs.category as ReadingMarkCategory)
      : undefined
  const title = typeof rawArgs?.title === 'string' && rawArgs.title.trim() ? rawArgs.title.trim() : undefined

  return {
    excerpt: args?.excerpt,
    note: args?.note,
    flatIndex: args?.flatIndex,
    kind,
    category,
    title,
    marks: marks?.length ? marks : undefined,
  }
}

/** 目录条目上限：整本书目录再大也不该一次灌满 Agent 上下文 */
export const TOC_ENTRY_LIMIT = 600
/** 目录自动折叠阈值：超过该条数时默认返回粗粒度顶层目录，按需用 flatIndex/query/maxLevel 展开 */
export const TOC_AUTO_FOLD_THRESHOLD = 80

export interface MontreeTocEntry {
  href?: string
  index: number
  level: number
  label: string
  /** 折叠或筛选状态下该条目隐藏的后代条目数（可用 flatIndex 展开） */
  childCount?: number
}

export interface MontreeTocSnapshot {
  document: MontreeActiveDocument | null
  format: string | null
  unitCount: number
  /** 当前所在条目下标，未知为 -1 */
  currentIndex: number
  truncated: boolean
  folded?: boolean
  maxLevelReturned?: number
  matchedCount?: number
  hint?: string
  entries: MontreeTocEntry[]
}

export interface MontreeFocusedSnapshot {
  activeDocument: MontreeActiveDocument | null
  reading?: MontreeReadingState
}

interface TocSourceUnit {
  href?: string
  label: string
  level?: number
}

function compactTocHref(href?: string): string | undefined {
  const trimmed = href?.trim()
  if (!trimmed) return undefined
  if (/^https?:\/\//i.test(trimmed) || /^\d+$/.test(trimmed)) return trimmed
  return undefined
}

function computeDescendantCounts(units: readonly TocSourceUnit[]): number[] {
  const counts = new Array<number>(units.length).fill(0)
  const stack: number[] = []
  for (let i = units.length - 1; i >= 0; i--) {
    const level = units[i]!.level ?? 0
    while (stack.length > 0 && (units[stack[stack.length - 1]!]!.level ?? 0) > level) {
      stack.pop()
    }
    const nextIdx = stack.length > 0 ? stack[stack.length - 1]! : units.length
    counts[i] = nextIdx - i - 1
    stack.push(i)
  }
  return counts
}

export interface BuildFilteredTocOptions {
  flatIndex?: number
  query?: string
  maxLevel?: number
  full?: boolean
  limit?: number
}

export interface BuildFilteredTocResult {
  entries: MontreeTocEntry[]
  truncated: boolean
  folded?: boolean
  maxLevelReturned?: number
  matchedCount?: number
  hint?: string
}

export function buildFilteredTocEntries(
  units: readonly TocSourceUnit[],
  options: BuildFilteredTocOptions = {},
): BuildFilteredTocResult {
  const limit =
    typeof options.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0
      ? Math.trunc(options.limit)
      : TOC_ENTRY_LIMIT
  const descendants = computeDescendantCounts(units)

  const toEntry = (idx: number, hiddenChildren?: number): MontreeTocEntry => {
    const unit = units[idx]!
    const href = compactTocHref(unit.href)
    return {
      index: idx,
      level: unit.level ?? 0,
      label: unit.label,
      ...(href ? { href } : {}),
      ...(hiddenChildren && hiddenChildren > 0 ? { childCount: hiddenChildren } : {}),
    }
  }

  const maxLevelOpt =
    typeof options.maxLevel === 'number' && Number.isFinite(options.maxLevel) && options.maxLevel >= 0
      ? Math.trunc(options.maxLevel)
      : undefined

  // 1) 指定章节子树展开（flatIndex）
  if (typeof options.flatIndex === 'number' && Number.isFinite(options.flatIndex)) {
    const idx = Math.trunc(options.flatIndex)
    if (idx < 0 || idx >= units.length) {
      throw new Error(`flatIndex 越界：有效范围 0..${Math.max(0, units.length - 1)}，收到 ${idx}`)
    }
    const end = idx + descendants[idx]!
    const subtreeIndices: number[] = []
    for (let k = idx; k <= end; k++) {
      if (maxLevelOpt === undefined || (units[k]!.level ?? 0) <= maxLevelOpt) {
        subtreeIndices.push(k)
      }
    }
    const sliced = subtreeIndices.slice(0, limit)
    const filteredDesc = maxLevelOpt !== undefined ? computeDescendantCounts(sliced.map((i) => units[i]!)) : null
    const entries = sliced.map((origIdx, pos) =>
      toEntry(origIdx, filteredDesc ? Math.max(0, descendants[origIdx]! - filteredDesc[pos]!) : undefined),
    )
    return {
      entries,
      truncated: subtreeIndices.length > limit,
      folded: false,
      ...(maxLevelOpt !== undefined ? { maxLevelReturned: maxLevelOpt } : {}),
    }
  }

  // 2) 关键词过滤（query）
  const query = typeof options.query === 'string' ? options.query.trim().toLowerCase() : ''
  if (query) {
    const matched: number[] = []
    for (let i = 0; i < units.length; i++) {
      const levelOk = maxLevelOpt === undefined || (units[i]!.level ?? 0) <= maxLevelOpt
      if (levelOk && units[i]!.label.toLowerCase().includes(query)) {
        matched.push(i)
      }
    }
    const entries = matched.slice(0, limit).map((i) => toEntry(i, descendants[i]))
    return {
      entries,
      truncated: matched.length > limit,
      matchedCount: matched.length,
      folded: false,
    }
  }

  // 3) 显式最大层级过滤（maxLevel）
  if (maxLevelOpt !== undefined) {
    const matched: number[] = []
    for (let i = 0; i < units.length; i++) {
      if ((units[i]!.level ?? 0) <= maxLevelOpt) matched.push(i)
    }
    const sliced = matched.slice(0, limit)
    const includedDesc = computeDescendantCounts(sliced.map((i) => units[i]!))
    const entries = sliced.map((origIdx, pos) =>
      toEntry(origIdx, Math.max(0, descendants[origIdx]! - includedDesc[pos]!)),
    )
    return {
      entries,
      truncated: matched.length > limit,
      folded: entries.length < units.length,
      maxLevelReturned: maxLevelOpt,
    }
  }

  // 4) 显式 full=true 或小目录（<= 80 条）
  if (options.full === true || units.length <= TOC_AUTO_FOLD_THRESHOLD) {
    const entries = units.slice(0, limit).map((_, i) => toEntry(i))
    return {
      entries,
      truncated: units.length > limit,
      folded: false,
    }
  }

  // 5) 自动分层折叠：找到能把条目数压在 TOC_AUTO_FOLD_THRESHOLD 以内的最深层级
  const levels = Array.from(new Set(units.map((u) => u.level ?? 0))).sort((a, b) => a - b)
  let cutoffLevel: number | undefined
  for (const lv of levels) {
    const count = units.reduce((acc, u) => acc + ((u.level ?? 0) <= lv ? 1 : 0), 0)
    if (count <= TOC_AUTO_FOLD_THRESHOLD) cutoffLevel = lv
    else break
  }

  if (cutoffLevel !== undefined) {
    const matched: number[] = []
    for (let i = 0; i < units.length; i++) {
      if ((units[i]!.level ?? 0) <= cutoffLevel) matched.push(i)
    }
    const includedDesc = computeDescendantCounts(matched.map((i) => units[i]!))
    const entries = matched.map((origIdx, pos) =>
      toEntry(origIdx, Math.max(0, descendants[origIdx]! - includedDesc[pos]!)),
    )
    return {
      entries,
      truncated: false,
      folded: true,
      maxLevelReturned: cutoffLevel,
      hint: `目录共 ${units.length} 条，已折叠至 level<=${cutoffLevel}（${entries.length} 条；childCount 为隐藏子条目数）。传 flatIndex 展开单章子目录、query 按标题筛选、maxLevel 调整深度，或传 full=true / 在 montree_codemode 中全量处理。`,
    }
  }

  // 纯平铺单层超大目录（> 80 条且最低层级本身就超阈值）
  const entries = units.slice(0, TOC_AUTO_FOLD_THRESHOLD).map((_, i) => toEntry(i))
  return {
    entries,
    truncated: true,
    folded: true,
    hint: `目录共 ${units.length} 条（平铺无层级），已截断前 ${TOC_AUTO_FOLD_THRESHOLD} 条。请用 query 按标题筛选，或传 full=true / 在 montree_codemode 中全量处理。`,
  }
}

export function buildTocEntries(
  units: readonly TocSourceUnit[],
  limit = TOC_ENTRY_LIMIT,
): { entries: MontreeTocEntry[]; truncated: boolean } {
  const { entries, truncated } = buildFilteredTocEntries(units, { full: true, limit })
  return { entries, truncated }
}

/** montree_list_marks 分页与单条/整体输出预算，防止长知识卡片或大量批注撑爆上下文 */
export const MARKS_DEFAULT_LIMIT = 40
export const MARKS_MAX_LIMIT = 100
export const MARK_NOTE_MAX_CHARS = 600
export const MARK_EXCERPT_MAX_CHARS = 300
export const MARKS_RESPONSE_MAX_BYTES = 24_000

function compactMarkForAgent(mark: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(mark)) {
    if (value === null || value === undefined || value === '') continue
    if (key === 'kindLabel') continue
    if (key === 'text' && typeof mark.excerpt === 'string' && value === mark.excerpt) continue
    if (key === 'note' && typeof value === 'string' && value.length > MARK_NOTE_MAX_CHARS) {
      out.note = `${value.slice(0, MARK_NOTE_MAX_CHARS)}…[批注共 ${value.length} 字，已截断]`
      out.noteTruncated = true
      continue
    }
    if ((key === 'excerpt' || key === 'text') && typeof value === 'string' && value.length > MARK_EXCERPT_MAX_CHARS) {
      out[key] = `${value.slice(0, MARK_EXCERPT_MAX_CHARS)}…`
      continue
    }
    out[key] = value
  }
  return out
}

export function paginateCompactMarks(
  rawMarks: readonly Record<string, unknown>[],
  options?: { limit?: unknown; offset?: unknown },
): {
  marks: Record<string, unknown>[]
  total: number
  offset: number
  truncated: boolean
  nextOffset?: number
  hint?: string
} {
  const total = rawMarks.length
  const offset =
    typeof options?.offset === 'number' && Number.isFinite(options.offset) && options.offset > 0
      ? Math.min(Math.trunc(options.offset), total)
      : 0
  const limit =
    typeof options?.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0
      ? Math.min(Math.trunc(options.limit), MARKS_MAX_LIMIT)
      : MARKS_DEFAULT_LIMIT

  const encoder = new TextEncoder()
  const marks: Record<string, unknown>[] = []
  let bytes = 0
  const end = Math.min(total, offset + limit)
  for (let i = offset; i < end; i++) {
    const compacted = compactMarkForAgent(rawMarks[i]!)
    const itemBytes = encoder.encode(JSON.stringify(compacted)).byteLength + 2
    if (marks.length > 0 && bytes + itemBytes > MARKS_RESPONSE_MAX_BYTES) {
      break
    }
    marks.push(compacted)
    bytes += itemBytes
  }
  const nextOffset = offset + marks.length
  const truncated = nextOffset < total
  return {
    marks,
    total,
    offset,
    truncated,
    ...(truncated
      ? {
          nextOffset,
          hint: `共 ${total} 条标记，当前返回第 ${offset + 1}–${nextOffset} 条；如需续读，请调用 montree_list_marks(offset=${nextOffset})。`,
        }
      : {}),
  }
}

async function buildTocSnapshot(args?: MontreeSnapshotArgs): Promise<MontreeTocSnapshot> {
  const document = collectActiveDocument()
  const filterOpts: BuildFilteredTocOptions = {
    ...(typeof args?.flatIndex === 'number' ? { flatIndex: args.flatIndex } : {}),
    ...(typeof args?.query === 'string' ? { query: args.query } : {}),
    ...(typeof args?.maxLevel === 'number' ? { maxLevel: args.maxLevel } : {}),
    ...(args?.full === true ? { full: true } : {}),
  }
  const provider = getReaderContentProvider()
  if (provider && document && provider.filePath === document.path && (provider.getUnitsAsync || provider.getUnits)) {
    const units = provider.getUnitsAsync ? await provider.getUnitsAsync() : provider.getUnits!()
    const res = buildFilteredTocEntries(units, filterOpts)
    return {
      document,
      format: document?.kind ?? null,
      unitCount: units.length,
      currentIndex: provider.getCurrentUnitIndex?.() ?? 0,
      truncated: res.truncated,
      ...(res.folded ? { folded: true } : {}),
      ...(res.maxLevelReturned !== undefined ? { maxLevelReturned: res.maxLevelReturned } : {}),
      ...(res.matchedCount !== undefined ? { matchedCount: res.matchedCount } : {}),
      ...(res.hint ? { hint: res.hint } : {}),
      entries: res.entries,
    }
  }
  const reader = useReaderNavigationStore.getState()
  const sameFile = Boolean(document) && reader.filePath === document?.path

  if (!sameFile || !reader.ready) {
    return {
      document,
      format: null,
      unitCount: 0,
      currentIndex: -1,
      truncated: false,
      entries: [],
    }
  }

  const res = buildFilteredTocEntries(reader.units, filterOpts)
  return {
    document,
    format: reader.format,
    unitCount: reader.units.length,
    currentIndex: reader.nav.flatIndex,
    truncated: res.truncated,
    ...(res.folded ? { folded: true } : {}),
    ...(res.maxLevelReturned !== undefined ? { maxLevelReturned: res.maxLevelReturned } : {}),
    ...(res.matchedCount !== undefined ? { matchedCount: res.matchedCount } : {}),
    ...(res.hint ? { hint: res.hint } : {}),
    entries: res.entries,
  }
}

function buildFocusedSnapshot(): MontreeFocusedSnapshot {
  const activeDocument = collectActiveDocument()
  return { activeDocument, reading: collectReadingState(activeDocument) }
}

export interface SnapshotResolveOptions {
  signal?: AbortSignal
  onProgress?: (update: { progress: number; total?: number; message?: string }) => void
}

function usesTextToolsForReader(provider = getDocumentTools()): boolean {
  return provider?.kind === 'text' && getDocumentKind(provider.filePath) !== 'html'
}

/**
 * 把快照资源序列化成 Agent 能直接读的文本。
 * 全部取自渲染进程内存，不重新解析文件、不落盘。
 */
export async function resolveMontreeSnapshot(
  resource: MontreeSnapshotResource,
  args?: MontreeSnapshotArgs,
  options?: SnapshotResolveOptions,
): Promise<string> {
  options?.signal?.throwIfAborted()
  switch (resource) {
    case 'document-save':
    case 'document-undo': {
      const provider = getDocumentTools()
      if (!provider) throw new Error('当前文档不支持此操作')
      const values = (args ?? {}) as Record<string, unknown>
      requireDocumentTools(provider.kind, values)
      const state = provider.read({}) as { revision: number }
      if (values.revision !== state.revision) throw new Error('文档版本已变化，请重新读取')
      if (resource === 'document-save') await provider.save()
      else provider.undo()
      const nextState = await provider.read({})
      const revision =
        nextState && typeof nextState === 'object' && typeof (nextState as Record<string, unknown>).revision === 'number'
          ? ((nextState as Record<string, unknown>).revision as number)
          : undefined
      return JSON.stringify({
        ok: true,
        op: resource === 'document-save' ? 'save' : 'undo',
        documentPath: provider.filePath,
        ...(revision !== undefined ? { revision } : {}),
        dirty: provider.isDirty(),
      })
    }
    case 'text-propose': {
      const values = (args ?? {}) as Record<string, unknown>
      const provider = requireDocumentTools('text', values)
      if (!provider.propose) throw new Error('当前文档不支持修改建议')
      return JSON.stringify(provider.propose(values, currentProposalOrigin('montree_text_propose', takeAcpToolCallId(values))))
    }
    case 'table-read':
    case 'table-edit':
    case 'text-read':
    case 'text-edit':
    case 'slide-read':
    case 'slide-edit':
    case 'docx-read':
    case 'docx-edit': {
      const values = (args ?? {}) as Record<string, unknown>
      const acpToolCallId = takeAcpToolCallId(values)
      const kind = resource.startsWith('text') ? 'text' : resource.startsWith('table') ? 'table' : resource.startsWith('docx') ? 'docx' : 'slide'
      const provider = requireDocumentTools(kind, values)
      const result = resource.endsWith('read') ? provider.read(values)
        : resource === 'text-edit' ? provider.edit(values, currentProposalOrigin('montree_text_edit', acpToolCallId)) : provider.edit(values)
      const attachImages =
        resource === 'text-read' &&
        (values.target === undefined || values.target === 'metadata' || values.target === 'document')
      return JSON.stringify(attachImages ? await withTextImages(result) : result)
    }
    case 'visual-context':
      return JSON.stringify(await readReaderVisualContext(args?.scope === 'viewport' ? 'viewport' : 'current'))
    case 'viewport-image': {
      const provider = getReaderContentProvider()
      if (!provider) throw new Error('当前没有可截图的文档')
      return JSON.stringify({ documentPath: provider.filePath, viewport: getReaderViewportRect() })
    }
    case 'toc.json':
      return JSON.stringify(await buildTocSnapshot(args))
    case 'focused.json':
      return JSON.stringify(buildFocusedSnapshot())
    case 'chapter.txt': {
      const readOpts = args as { maxChars?: number; offset?: number } | undefined
      if (usesTextToolsForReader()) {
        const text = JSON.stringify(await withTextImages(getDocumentTools()!.read({ target: 'document', ...readOpts })))
        options?.signal?.throwIfAborted()
        return text
      }
      const text = await readCurrentDocumentText(undefined, readOpts)
      options?.signal?.throwIfAborted()
      return text
    }
    case 'viewport.txt': {
      const readOpts = args as { maxChars?: number; offset?: number } | undefined
      if (usesTextToolsForReader()) {
        const text = JSON.stringify(getDocumentTools()!.read({ target: 'viewport', maxChars: readOpts?.maxChars ?? 20000, ...readOpts }))
        options?.signal?.throwIfAborted()
        return text
      }
      const text = await readViewportText(undefined, readOpts)
      options?.signal?.throwIfAborted()
      return text
    }
    case 'search':
      return JSON.stringify(await searchReaderContent(args?.query ?? '', args?.limit, options))
    case 'content-audit': {
      const audited = await inspectIndexedContentForAgent(args?.query ?? '', args?.limit)
      options?.signal?.throwIfAborted()
      return audited
    }
    case 'selection': {
      const sel = await readSelectionWithContext()
      if (!sel.expanded && sel.excerpt === sel.selection) {
        const { excerpt: _dup, ...rest } = sel
        return JSON.stringify(rest)
      }
      return JSON.stringify(sel)
    }
    case 'chapter': {
      const chapterArgs = args as { flatIndex?: number; title?: string; offset?: number; maxChars?: number } | undefined
      if (usesTextToolsForReader()) {
        const text = JSON.stringify(getDocumentTools()!.read({ target: 'section', ...(chapterArgs?.flatIndex !== undefined ? { flatIndex: chapterArgs.flatIndex } : {}), ...(chapterArgs?.title !== undefined ? { title: chapterArgs.title } : {}), ...(chapterArgs ?? {}) }))
        options?.signal?.throwIfAborted()
        return text
      }
      const chapterText = JSON.stringify(
        await readChapterByRef({
          flatIndex: chapterArgs?.flatIndex,
          title: chapterArgs?.title,
          offset: chapterArgs?.offset,
          maxChars: chapterArgs?.maxChars,
        }),
      )
      options?.signal?.throwIfAborted()
      return chapterText
    }
    case 'marks': {
      const listed = await listMarksForAgent({
        filter:
          args?.filter === 'highlights' ||
          args?.filter === 'bookmarks' ||
          args?.filter === 'all'
            ? args.filter
            : undefined,
      })
      const paged = paginateCompactMarks(listed.marks as Record<string, unknown>[], {
        limit: args?.limit,
        offset: args?.offset,
      })
      return JSON.stringify({
        documentPath: listed.documentPath,
        filter: listed.filter,
        count: paged.marks.length,
        total: paged.total,
        ...(paged.offset > 0 ? { offset: paged.offset } : {}),
        ...(paged.truncated
          ? { truncated: true, nextOffset: paged.nextOffset, hint: paged.hint }
          : {}),
        marks: paged.marks,
      })
    }
    case 'highlights': {
      const res = await listHighlightsForAgent()
      const paged = paginateCompactMarks(res.highlights as unknown as Record<string, unknown>[], {
        limit: args?.limit,
        offset: args?.offset,
      })
      return JSON.stringify({
        ...res,
        count: paged.marks.length,
        total: paged.total,
        ...(paged.offset > 0 ? { offset: paged.offset } : {}),
        ...(paged.truncated
          ? { truncated: true, nextOffset: paged.nextOffset, hint: paged.hint }
          : {}),
        highlights: paged.marks,
      })
    }
    case 'create-bookmark':
      return JSON.stringify(await createBookmarkForAgent())
    case 'create-note':
    case 'propose-note':
      return JSON.stringify(await createNoteForAgent(args?.note ?? ''))
    case 'propose-mark': {
      const result = await proposeMarkAtForAgentResult(parseMarkProposalArgs(args))
      // 宿主从 MCP `_meta` 拿到的 ACP toolCallId 回显在结果里，聊天侧据此把提议卡挂到对应工具消息
      const toolCallId = typeof args?.toolCallId === 'string' && args.toolCallId ? args.toolCallId : null
      return JSON.stringify(toolCallId && result && typeof result === 'object' ? { ...result, toolCallId } : result)
    }
    case 'suggest-chapters': {
      const chapters = Array.isArray(args?.chapters)
        ? args.chapters
            .map((row) => {
              if (!row || typeof row !== 'object') return null
              const item = row as Record<string, unknown>
              const flatIndex = item.flatIndex
              const title = typeof item.title === 'string' ? item.title : ''
              const reason = typeof item.reason === 'string' ? item.reason : ''
              if (typeof flatIndex !== 'number' || !Number.isFinite(flatIndex) || !title.trim()) {
                return null
              }
              return { flatIndex, title: title.trim(), reason: reason.trim() }
            })
            .filter((row): row is { flatIndex: number; title: string; reason: string } => row !== null)
        : []
      return JSON.stringify(await suggestChaptersForAgent(chapters))
    }
    case 'toc-draft-read': {
      return JSON.stringify(readTocDraft() ?? { fingerprint: '', entries: [] })
    }
    case 'present': {
      return buildPresentResult((args ?? {}) as Record<string, unknown>)
    }
    case 'toc-draft-write': {
      return JSON.stringify(applyTocDraftWrite(args))
    }
    default: {
      const _exhaustive: never = resource
      throw new Error(`未知的快照资源: ${String(_exhaustive)}`)
    }
  }
}

async function withTextImages(result: unknown) {
  const provider = getReaderContentProvider()
  const references = await provider?.getImages?.('current') ?? []
  if (references.length === 0) return result
  const compact = references.slice(0, 8).map((image) => ({
    id: image.id,
    ...(image.kind !== 'image' ? { kind: image.kind } : {}),
    ...(typeof image.alt === 'string' && image.alt ? { alt: image.alt.slice(0, 120) } : {}),
    ...(typeof image.src === 'string' && /^(?:https?|file):\/\//i.test(image.src) && image.src.length <= 400
      ? { src: image.src }
      : {}),
  }))
  return {
    ...(result as Record<string, unknown>),
    images: compact,
    imageCount: references.length,
    ...(references.length > 8 ? { imagesTruncated: true } : {}),
    imageScope: 'document',
  }
}

/**
 * 目录 Agent 草稿写回（toc_* MCP 工具经快照回路到这里）。
 * 返回可直接回给模型的确认 JSON。
 */
function applyTocDraftWrite(args?: {
  op?: unknown
  fingerprint?: unknown
  entries?: unknown
  entry?: unknown
  title?: unknown
  index?: unknown
}): Record<string, unknown> {
  const fingerprint = typeof args?.fingerprint === 'string' ? args.fingerprint.trim() : ''
  if (!fingerprint) {
    return { ok: false, error: '缺少 fingerprint（取自任务提示）' }
  }
  const op = args?.op
  if (op === 'replace') {
    const { count, dropped } = writeTocDraft(fingerprint, args?.entries)
    return { ok: true, op, count, dropped }
  }
  if (op === 'upsert') {
    const result = upsertTocDraftEntry(fingerprint, args?.entry)
    if ('error' in result) return { ok: false, error: result.error }
    return { ok: true, op, ...result }
  }
  if (op === 'delete') {
    const result = deleteTocDraftEntry(fingerprint, {
      index: args?.index,
      title: args?.title,
    })
    return { ok: true, op, ...result }
  }
  return { ok: false, error: `未知 op（replace | upsert | delete）：${String(op)}` }
}
