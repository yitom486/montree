import type { ChatCardHostActionMeta, ChatCardToolCallRequest } from '@yitom/chat-core'
import type { ChatCardHostBridge } from '@yitom/chat-ui'
import {
  toChapterKey,
  type MontreeSnapshotArgs,
  type MontreeSnapshotResource,
  type ReadingAnchor,
} from '@montree/contracts'
import { normalizeLoadKey } from '@montree/reader-core'
import { toast } from 'sonner'
import { readingMarksApi } from '@/api/reading-marks-api'
import { acpDevLog } from '@/lib/agent/acp-dev-log'
import {
  getOwnedCardInitialState,
  updateOwnedCardUiContext,
} from '@/lib/agent/chat-session-authority'
import { resolveMontreeSnapshot } from '@/lib/agent/context/virtual-fs-resolver'
import {
  canInsertGenUiToActiveEditor,
  canSaveGenUiAsBookCard,
  insertMarkdownIntoActiveEditor,
} from '@/lib/agent/gen-ui-persist'
import { openChapterForMarkRecovery } from '@/lib/agent/mark-proposal-failure'
import { emitAnchorHighlight } from '@/lib/reader/marks/mark-linkage'
import { useActiveDocumentStore } from '@/stores/active-document-store'
import { useGenUiCanvasStore } from '@/stores/gen-ui-canvas-store'
import { useReaderNavigationStore } from '@/stores/reader-navigation-store'

/** 允许交互卡片经 `cardHostBridge.onCallTool` 调用的只读工具白名单（严禁写入/编辑/终端工具）。 */
export const CARD_READ_ONLY_TOOL_NAMES = [
  'montree_read',
  'inkdown_read',
  'montree_get_selection',
  'inkdown_get_selection',
  'montree_list_marks',
  'inkdown_list_marks',
  'montree_inspect_content',
  'inkdown_inspect_content',
  'montree_focused',
  'montree_get_active_document',
  'montree_text_read',
  'montree_table_read',
  'montree_docx_read',
  'montree_ppt_read',
] as const

const CARD_READ_ONLY_TOOL_SET: ReadonlySet<string> = new Set(CARD_READ_ONLY_TOOL_NAMES)

const ALLOWED_READ_SCOPES = new Set(['toc', 'viewport', 'current', 'chapter', 'search'] as const)
type CardReadScope = 'toc' | 'viewport' | 'current' | 'chapter' | 'search'

/** 单次卡片只读工具调用允许返回的最大字符/字节负载，防止超大文本卡死沙箱 postMessage 或卡片状态。 */
export const CARD_TOOL_MAX_RESULT_BYTES = 48 * 1024
const CARD_TOOL_MAX_CHARS_CEILING = 20_000
const CARD_TOOL_MAX_SEARCH_LIMIT = 50
const CARD_TOOL_MAX_AUDIT_LIMIT = 10

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readOptionalTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function readOptionalInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const truncated = Math.trunc(value)
  if (truncated < min) return min
  if (truncated > max) return max
  return truncated
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

function truncateToUtf8Bytes(text: string, maxBytes: number): string {
  const encoder = new TextEncoder()
  if (encoder.encode(text).byteLength <= maxBytes) return text
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (encoder.encode(text.slice(0, mid)).byteLength <= maxBytes) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  return text.slice(0, low)
}

function tryParseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

function boundToolSnapshot(raw: string): {
  rawText: string
  parsedValue: unknown
  structuredRecord?: Record<string, unknown>
} {
  const totalBytes = utf8ByteLength(raw)
  const truncated = totalBytes > CARD_TOOL_MAX_RESULT_BYTES
  if (!truncated) {
    const parsed = tryParseJson(raw)
    if (parsed.ok) {
      return {
        rawText: raw,
        parsedValue: parsed.value,
        ...(isPlainRecord(parsed.value) ? { structuredRecord: parsed.value } : {}),
      }
    }
    return {
      rawText: raw,
      parsedValue: { text: raw },
    }
  }
  const preview = truncateToUtf8Bytes(raw, CARD_TOOL_MAX_RESULT_BYTES - 512)
  const payload = {
    truncated: true,
    totalBytes,
    maxBytes: CARD_TOOL_MAX_RESULT_BYTES,
    preview,
  }
  return {
    rawText: JSON.stringify(payload),
    parsedValue: payload,
    structuredRecord: payload,
  }
}

function resolveValidatedDocReadArgs(
  args: Record<string, unknown>,
  activeFilePath: string | null,
): Record<string, unknown> {
  if (!activeFilePath) {
    throw new Error('当前未打开任何可读取的文档')
  }
  const requestedPath = readOptionalTrimmedString(args.documentPath)
  if (requestedPath && requestedPath !== activeFilePath) {
    throw new Error('交互卡片仅允许读取当前打开的文档')
  }
  const maxChars = readOptionalInt(args.maxChars, 1, CARD_TOOL_MAX_CHARS_CEILING)
  return {
    ...args,
    documentPath: activeFilePath,
    ...(maxChars !== undefined ? { maxChars } : {}),
  }
}

function mapReadOnlyToolToSnapshot(
  toolName: string,
  rawArgs: Record<string, unknown>,
  activeFilePath: string | null,
): { resource: MontreeSnapshotResource; args?: MontreeSnapshotArgs } {
  switch (toolName) {
    case 'montree_read':
    case 'inkdown_read': {
      const scope = readOptionalTrimmedString(rawArgs.scope) as CardReadScope | undefined
      if (!scope || !ALLOWED_READ_SCOPES.has(scope)) {
        throw new Error(
          `montree_read 缺少或包含非法 scope（仅支持 toc / viewport / current / chapter / search）`,
        )
      }
      if (scope === 'toc') {
        const flatIndex = readOptionalInt(rawArgs.flatIndex, 0, 100_000)
        const query = readOptionalTrimmedString(rawArgs.query)
        const maxLevel = readOptionalInt(rawArgs.maxLevel, 0, 20)
        return {
          resource: 'toc.json',
          args: {
            ...(flatIndex !== undefined ? { flatIndex } : {}),
            ...(query ? { query } : {}),
            ...(maxLevel !== undefined ? { maxLevel } : {}),
            ...(rawArgs.full === true ? { full: true } : {}),
          },
        }
      }
      if (scope === 'viewport' || scope === 'current') {
        const offset = readOptionalInt(rawArgs.offset, 0, 10_000_000)
        const maxChars = readOptionalInt(rawArgs.maxChars, 1, CARD_TOOL_MAX_CHARS_CEILING)
        return {
          resource: scope === 'viewport' ? 'viewport.txt' : 'chapter.txt',
          args: {
            ...(offset !== undefined ? { offset } : {}),
            ...(maxChars !== undefined ? { maxChars } : {}),
          },
        }
      }
      if (scope === 'chapter') {
        const flatIndex = readOptionalInt(rawArgs.flatIndex, 0, 100_000)
        const title = readOptionalTrimmedString(rawArgs.title)
        if (flatIndex === undefined && !title) {
          throw new Error('montree_read(scope="chapter") 需提供 flatIndex 或 title')
        }
        const offset = readOptionalInt(rawArgs.offset, 0, 10_000_000)
        const maxChars = readOptionalInt(rawArgs.maxChars, 1, CARD_TOOL_MAX_CHARS_CEILING)
        return {
          resource: 'chapter',
          args: {
            ...(flatIndex !== undefined ? { flatIndex } : {}),
            ...(title ? { title } : {}),
            ...(offset !== undefined ? { offset } : {}),
            ...(maxChars !== undefined ? { maxChars } : {}),
          },
        }
      }
      const query = readOptionalTrimmedString(rawArgs.query)
      if (!query) {
        throw new Error('montree_read(scope="search") 需提供非空 query')
      }
      const limit = readOptionalInt(rawArgs.limit, 1, CARD_TOOL_MAX_SEARCH_LIMIT)
      return {
        resource: 'search',
        args: {
          query,
          ...(limit !== undefined ? { limit } : {}),
        },
      }
    }
    case 'montree_get_selection':
    case 'inkdown_get_selection':
      return { resource: 'selection' }
    case 'montree_list_marks':
    case 'inkdown_list_marks': {
      const filter = readOptionalTrimmedString(rawArgs.filter)
      const validFilter =
        filter === 'all' || filter === 'highlights' || filter === 'bookmarks' ? filter : undefined
      const limit = readOptionalInt(rawArgs.limit, 1, 100)
      const offset = readOptionalInt(rawArgs.offset, 0, 100_000)
      const args: MontreeSnapshotArgs = {
        ...(validFilter ? { filter: validFilter } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(offset !== undefined ? { offset } : {}),
      }
      return {
        resource: 'marks',
        ...(Object.keys(args).length > 0 ? { args } : {}),
      }
    }
    case 'montree_inspect_content':
    case 'inkdown_inspect_content': {
      const query = readOptionalTrimmedString(rawArgs.query)
      if (!query) {
        throw new Error('montree_inspect_content 需提供非空 query')
      }
      const limit = readOptionalInt(rawArgs.limit, 1, CARD_TOOL_MAX_AUDIT_LIMIT)
      return {
        resource: 'content-audit',
        args: {
          query,
          ...(limit !== undefined ? { limit } : {}),
        },
      }
    }
    case 'montree_focused':
    case 'montree_get_active_document':
      return { resource: 'focused.json' }
    case 'montree_text_read':
      return {
        resource: 'text-read',
        args: resolveValidatedDocReadArgs(rawArgs, activeFilePath) as MontreeSnapshotArgs,
      }
    case 'montree_table_read':
      return {
        resource: 'table-read',
        args: resolveValidatedDocReadArgs(rawArgs, activeFilePath) as MontreeSnapshotArgs,
      }
    case 'montree_docx_read':
      return {
        resource: 'docx-read',
        args: resolveValidatedDocReadArgs(rawArgs, activeFilePath) as MontreeSnapshotArgs,
      }
    case 'montree_ppt_read':
      return {
        resource: 'slide-read',
        args: resolveValidatedDocReadArgs(rawArgs, activeFilePath) as MontreeSnapshotArgs,
      }
    default:
      throw new Error(`仅允许交互卡片调用只读文档工具（已拒绝：${toolName}）`)
  }
}

export interface ExecuteCardReadOnlyToolDeps {
  resolveSnapshot?: typeof resolveMontreeSnapshot
  getActiveFilePath?: () => string | null
}

/**
 * 受控只读卡片工具调用执行器（供 `GenUiCard` / `ReactArtifactCard` / `McpAppCard` 共用）。
 * 严格白名单放行内存只读快照工具，拒绝一切写文档/保存/终端/未知调用，并按卡片协议格式化返回体。
 */
export async function executeCardReadOnlyTool(
  req: ChatCardToolCallRequest,
  deps: ExecuteCardReadOnlyToolDeps = {},
): Promise<unknown> {
  const toolName = typeof req.toolName === 'string' ? req.toolName.trim() : ''
  if (!toolName || !CARD_READ_ONLY_TOOL_SET.has(toolName)) {
    throw new Error(`仅允许交互卡片调用只读文档工具（已拒绝：${toolName || '空工具名'}）`)
  }
  const args = isPlainRecord(req.args) ? req.args : {}
  const activeFilePath = (deps.getActiveFilePath ?? (() => useActiveDocumentStore.getState().filePath))()
  const mapped = mapReadOnlyToolToSnapshot(toolName, args, activeFilePath)
  const resolver = deps.resolveSnapshot ?? resolveMontreeSnapshot
  const raw = await resolver(mapped.resource, mapped.args)
  const bounded = boundToolSnapshot(raw)

  if (req.kind === 'mcp-app') {
    return {
      content: [{ type: 'text', text: bounded.rawText }],
      ...(bounded.structuredRecord ? { structuredContent: bounded.structuredRecord } : {}),
    }
  }
  if (req.kind === 'gen-ui') {
    return {
      value: bounded.parsedValue,
      message: '已获取文档数据',
    }
  }
  return bounded.parsedValue
}

/** 在当前阅读器目录单元列表中匹配章节 flatIndex（供 `Evidence` 组件与 `hostAction('locate')` 共用）。 */
export function resolveReaderUnitIndex(
  chapterKey: string,
  chapterLabel: string,
  explicitFlatIndex?: number,
): number {
  const units = useReaderNavigationStore.getState().units
  if (
    typeof explicitFlatIndex === 'number' &&
    Number.isInteger(explicitFlatIndex) &&
    explicitFlatIndex >= 0 &&
    explicitFlatIndex < units.length
  ) {
    return explicitFlatIndex
  }
  if (chapterKey) {
    const normalizedTarget = toChapterKey(normalizeLoadKey(chapterKey))
    const byKey = units.findIndex((unit) => {
      const href = 'href' in unit && typeof unit.href === 'string' ? unit.href : ''
      if (!href) return false
      return toChapterKey(normalizeLoadKey(href)) === normalizedTarget || href === chapterKey
    })
    if (byKey >= 0) return byKey
  }
  if (chapterLabel) {
    const targetLower = chapterLabel.toLowerCase()
    const byLabel = units.findIndex((unit) => unit.label.toLowerCase().includes(targetLower))
    if (byLabel >= 0) return byLabel
  }
  return -1
}

/** 解析当前阅读章节索引/标题/href，供知识卡片归档锚点构建。 */
export function resolveCurrentBookChapter() {
  const navState = useReaderNavigationStore.getState()
  const currentUnit =
    navState.nav.flatIndex >= 0 ? navState.units[navState.nav.flatIndex] : navState.nav.current
  const chapterLabel = currentUnit?.label || navState.nav.current?.label || '当前章节'
  const rawHref =
    (currentUnit && 'href' in currentUnit && currentUnit.href
      ? currentUnit.href
      : navState.nav.current?.href) || ''
  const chapterKey = rawHref ? toChapterKey(normalizeLoadKey(rawHref)) : undefined
  const chapterIndex = navState.nav.flatIndex >= 0 ? navState.nav.flatIndex : 0
  const chapterRef = chapterKey
    ? {
        key: chapterKey,
        label: chapterLabel,
        index: chapterIndex,
      }
    : null
  return { chapterLabel, rawHref, chapterRef }
}

/** 按当前文档路径格式构建最小回落阅读锚点。 */
export function buildFallbackReadingAnchor(
  filePath: string,
  selectedText?: string,
  chapterHref?: string,
): ReadingAnchor {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.pdf')) {
    return { format: 'pdf', page: 1, selectedText }
  }
  if (lower.endsWith('.mobi') || lower.endsWith('.azw3')) {
    return { format: 'mobi', chapterId: chapterHref || '', selectedText }
  }
  if (lower.startsWith('http://') || lower.startsWith('https://')) {
    return { format: 'web', url: filePath, selectedText }
  }
  return { format: 'epub', cfi: '', href: chapterHref || undefined, selectedText }
}

export interface LocateDocumentExcerptParams {
  excerpt?: string
  chapterKey?: string
  chapterLabel?: string
  flatIndex?: number
}

/**
 * 统一原文定位执行器：
 * - 若当前主工作区正打开 GenUI 画布，自动收起画布以立刻展示定位后的原文；
 * - 跨章节等待期间复核活跃文档归属，避免文档切换后错误高亮。
 */
export async function locateDocumentExcerpt(
  params: LocateDocumentExcerptParams,
): Promise<{ ok: boolean; message?: string }> {
  const activePath = useActiveDocumentStore.getState().filePath
  if (!activePath) {
    return { ok: false, message: '当前未打开可定位的文档' }
  }
  const excerpt = params.excerpt?.trim() ?? ''
  const chapterKey = params.chapterKey?.trim() ?? ''
  const chapterLabel = params.chapterLabel?.trim() ?? ''
  const targetIndex = resolveReaderUnitIndex(chapterKey, chapterLabel, params.flatIndex)

  if (targetIndex < 0 && !excerpt) {
    return { ok: false, message: '缺少可定位的章节或原文摘录' }
  }

  useGenUiCanvasStore.getState().closeCard()

  if (targetIndex >= 0) {
    const navigated = await openChapterForMarkRecovery(targetIndex, excerpt || undefined)
    if (useActiveDocumentStore.getState().filePath !== activePath) {
      return { ok: false, message: '文档已切换，已取消高亮定位' }
    }
    if (!navigated) {
      return { ok: false, message: '已尝试切换章节，但未能定位到该段原文' }
    }
    if (excerpt) {
      emitAnchorHighlight(excerpt)
    }
    return { ok: true }
  }

  emitAnchorHighlight(excerpt)
  return { ok: true }
}

export interface MontreeCardHostBridgeDeps {
  getThreadId: () => string
  onOpenLink: (url: string) => boolean | void | Promise<boolean | void>
  invalidateReadingMarks?: (filePath: string) => void | Promise<void>
  resolveSnapshot?: typeof resolveMontreeSnapshot
}

/** 执行卡片发出的宿主动作（支持剪贴板、外链、提示、原文定位、插入当前文档、存为本书知识卡片）。 */
export async function executeCardHostAction(
  action: string,
  payload: Record<string, unknown> | undefined,
  meta: ChatCardHostActionMeta,
  deps: MontreeCardHostBridgeDeps,
): Promise<void> {
  const normalized = action.trim()

  if (normalized === 'copy') {
    const text =
      readOptionalTrimmedString(payload?.text) ??
      readOptionalTrimmedString(payload?.markdown) ??
      readOptionalTrimmedString(payload?.content)
    if (!text) return
    try {
      await navigator.clipboard?.writeText(text)
      toast.success('已复制')
    } catch {
      toast.error('写入剪贴板失败')
    }
    return
  }

  if (normalized === 'open-link' || normalized === 'openLink') {
    const url = readOptionalTrimmedString(payload?.url)
    if (url) {
      await deps.onOpenLink(url)
    }
    return
  }

  if (normalized === 'notify' || normalized === 'toast') {
    const message = readOptionalTrimmedString(payload?.message)
    if (message) {
      toast.message(message.slice(0, 200))
    }
    return
  }

  if (
    normalized === 'locate' ||
    normalized === 'locate-chapter' ||
    normalized === 'locateChapter' ||
    normalized === 'jump'
  ) {
    const excerpt =
      readOptionalTrimmedString(payload?.excerpt) ??
      readOptionalTrimmedString(payload?.quote) ??
      readOptionalTrimmedString(payload?.text)
    const chapterKey = readOptionalTrimmedString(payload?.chapterKey)
    const chapterLabel =
      readOptionalTrimmedString(payload?.chapterLabel) ??
      readOptionalTrimmedString(payload?.chapter) ??
      readOptionalTrimmedString(payload?.label)
    const rawFlatIndex = payload?.flatIndex
    const flatIndex =
      typeof rawFlatIndex === 'number' && Number.isInteger(rawFlatIndex) ? rawFlatIndex : undefined
    try {
      const outcome = await locateDocumentExcerpt({
        excerpt,
        chapterKey,
        chapterLabel,
        flatIndex,
      })
      if (!outcome.ok && outcome.message) {
        toast.message(outcome.message)
      }
    } catch (error) {
      toast.message(error instanceof Error ? error.message : '原文定位失败，请重试')
    }
    return
  }

  if (
    normalized === 'insert-markdown' ||
    normalized === 'insertMarkdown' ||
    normalized === 'insert-document' ||
    normalized === 'insert'
  ) {
    const activeFilePath = useActiveDocumentStore.getState().filePath
    const markdown =
      readOptionalTrimmedString(payload?.markdown) ??
      readOptionalTrimmedString(payload?.content) ??
      readOptionalTrimmedString(payload?.text)
    if (!activeFilePath || !canInsertGenUiToActiveEditor(activeFilePath)) {
      toast.error('当前未打开支持插入的 Markdown / TXT 文档')
      return
    }
    if (!markdown) {
      toast.error('没有可插入的内容')
      return
    }
    try {
      const outcome = insertMarkdownIntoActiveEditor(activeFilePath, markdown)
      toast.success(
        outcome === 'proposed'
          ? '已生成文档插入建议，请在编辑器中确认'
          : '已插入当前文档末尾',
      )
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '插入当前文档失败')
    }
    return
  }

  if (
    normalized === 'save-card' ||
    normalized === 'saveCard' ||
    normalized === 'save-knowledge-card'
  ) {
    const activeFilePath = useActiveDocumentStore.getState().filePath
    if (!activeFilePath || !canSaveGenUiAsBookCard(activeFilePath)) {
      toast.error('当前未打开可沉淀知识卡片的图书/在线文档')
      return
    }
    const markdown =
      readOptionalTrimmedString(payload?.markdown) ??
      readOptionalTrimmedString(payload?.content) ??
      readOptionalTrimmedString(payload?.note)
    if (!markdown) {
      toast.error('知识卡片内容为空，无法保存')
      return
    }
    const title = readOptionalTrimmedString(payload?.title) ?? (meta.title?.trim() || '交互式知识卡片')
    const summary = readOptionalTrimmedString(payload?.summary)
    const extraTags = Array.isArray(payload?.tags)
      ? payload.tags
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim().slice(0, 32))
          .slice(0, 6)
      : []
    const tags = Array.from(new Set(['知识卡片', '生成式UI', ...extraTags]))
    const { chapterLabel, rawHref, chapterRef } = resolveCurrentBookChapter()
    const excerpt = (summary || markdown.slice(0, 140)).slice(0, 180)
    const res = await readingMarksApi.create({
      filePath: activeFilePath,
      fileFingerprint: activeFilePath,
      kind: 'note',
      category: 'note',
      title,
      aiSummary: summary,
      excerpt,
      chapter: chapterRef,
      anchor: buildFallbackReadingAnchor(activeFilePath, excerpt, rawHref),
      note: markdown,
      tags,
    })
    if (!res.ok) {
      toast.error(`存入知识卡片失败：${res.error.message}`)
      return
    }
    await deps.invalidateReadingMarks?.(activeFilePath)
    toast.success(`已将「${title}」存入本书知识卡片（${chapterLabel}）`)
    return
  }

  acpDevLog('card-host-action-unhandled', { action, cardId: meta.cardId, kind: meta.kind })
}

/** 构造 Montree 统一卡片宿主桥（同时服务于消息列表与主工作区宽画布中的 GenUI / React Artifact / MCP App）。 */
export function createMontreeCardHostBridge(deps: MontreeCardHostBridgeDeps): ChatCardHostBridge {
  return {
    onOpenLink: (url) => deps.onOpenLink(url),
    getInitialCardState: (cardId) => getOwnedCardInitialState(deps.getThreadId(), cardId),
    onUpdateModelContext: (snapshot) => updateOwnedCardUiContext(deps.getThreadId(), snapshot),
    onCallTool: (req) =>
      executeCardReadOnlyTool(req, {
        ...(deps.resolveSnapshot ? { resolveSnapshot: deps.resolveSnapshot } : {}),
      }),
    onHostAction: (action, payload, meta) => executeCardHostAction(action, payload, meta, deps),
  }
}
