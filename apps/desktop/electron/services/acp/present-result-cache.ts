import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PRESENT_MAX_BYTES, parsePresentResult, type MontreePresentResult } from '@yitom/contracts'

const MAX_SPILL_FILE_BYTES = PRESENT_MAX_BYTES + 8192
const MAX_CACHE_ENTRIES = 64
const MAX_PERSISTED_ENTRIES = 128
const MAX_TRACKED_CALLS = 128
const FALLBACK_WINDOW_MS = 120_000
const SAFE_PRESENT_ID_RE = /^present-[A-Za-z0-9._-]{1,160}$/
const ANTIGRAVITY_STEP_OUTPUT_RE = /[/\\]\.system_generated[/\\]steps[/\\]\d+[/\\]output\.txt$/
const TRUNCATION_TEXT_MARKERS = [
  "The tool's output was truncated due to being too long.",
  'The output was large and was saved to:',
  'with the middle of the output truncated:',
] as const

export interface PresentSpillReadOptions {
  allowedRoots?: string[]
  requireAntigravityStepPattern?: boolean
}

interface CachedPresentEntry {
  id: string
  json: string
  title: string
  kind: MontreePresentResult['kind']
  toolCallId?: string
  createdAt: number
  claimed: boolean
}

interface TrackedCallMeta {
  title?: string
  name?: string
  inputTitle?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function extractRawText(node: unknown): string {
  if (!node) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(extractRawText).join('\n\n')
  if (!isRecord(node)) return ''
  if (typeof node.text === 'string') return node.text
  if (node.content !== undefined) return extractRawText(node.content)
  return ''
}

function extractUpdateText(update: Record<string, unknown>): string {
  const display = extractRawText(update.content).trim()
  if (display) return display
  const raw = update.rawOutput
  if (typeof raw === 'string') return raw.trim()
  if (!isRecord(raw)) return ''
  const result = 'result' in raw ? raw.result : raw
  if (typeof result === 'string') return result.trim()
  if (!isRecord(result)) return ''
  if (isRecord(result.structuredContent)) return JSON.stringify(result.structuredContent)
  return extractRawText(result.content).trim()
}

function isSafePresentId(id: string): boolean {
  return SAFE_PRESENT_ID_RE.test(id) && !id.includes('..')
}

function isCompactPresentReceipt(text: string): boolean {
  return /"presented"\s*:\s*true/.test(text) && extractPresentIdHint(text) !== null
}

/**
 * 为大体积 `MontreePresentResult` 生成返回给模型的精简回执，避免源码/DOM/Spec 塞满上下文。
 * `chapter-comparison` 本身仅 ~1–3KB 且含逐条核对状态，保留完整 JSON。
 */
export function buildCompactPresentReceipt(rawJson: string): string | null {
  const extracted = extractPresentJsonEnvelope(rawJson)
  if (!extracted || extracted.parsed.kind === 'chapter-comparison') return null
  return JSON.stringify({
    schemaVersion: 1,
    kind: extracted.parsed.kind,
    id: extracted.parsed.id,
    title: extracted.parsed.title,
    presented: true,
  })
}

function looksTruncatedText(text: string): boolean {
  return TRUNCATION_TEXT_MARKERS.some((marker) => text.includes(marker))
}

function isWithinRoot(realPath: string, rootDir: string): boolean {
  if (!existsSync(rootDir)) return false
  try {
    const realRoot = realpathSync(rootDir)
    const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`
    return realPath.startsWith(prefix)
  } catch {
    return false
  }
}

function isTrustedSpillPath(realPath: string, options?: PresentSpillReadOptions): boolean {
  if (options?.allowedRoots) {
    const matched = options.allowedRoots.some((root) => isWithinRoot(realPath, root))
    if (!matched) return false
    if (options.requireAntigravityStepPattern && !ANTIGRAVITY_STEP_OUTPUT_RE.test(realPath)) {
      return false
    }
    return true
  }

  const home = homedir()
  const antigravityRoots = [
    join(home, '.gemini', 'antigravity-cli', 'brain'),
    join(home, '.gemini', 'antigravity', 'brain'),
  ]
  if (
    antigravityRoots.some((root) => isWithinRoot(realPath, root)) &&
    ANTIGRAVITY_STEP_OUTPUT_RE.test(realPath)
  ) {
    return true
  }

  const generalRoots = [join(home, '.claude'), join(home, '.codex'), tmpdir()]
  return generalRoots.some((root) => isWithinRoot(realPath, root))
}

/**
 * 从可能包含元信息头部的输出文本中提取并校验 `MontreePresentResult` 纯 JSON。
 */
export function extractPresentJsonEnvelope(
  raw: string,
): { json: string; parsed: MontreePresentResult } | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const direct = parsePresentResult(trimmed)
  if (direct) return { json: trimmed, parsed: direct }

  const match = /(?:^|\r?\n)\s*\{/.exec(trimmed)
  if (!match) return null
  const braceIdx = trimmed.indexOf('{', match.index)
  if (braceIdx < 0) return null
  const candidate = trimmed.slice(braceIdx).trim()
  const parsed = parsePresentResult(candidate)
  return parsed ? { json: candidate, parsed } : null
}

/** 从截断预览中提取 `present-...` 结果 ID。 */
export function extractPresentIdHint(text: string): string | null {
  if (!text) return null
  const jsonId = /"id"\s*:\s*"(present-[A-Za-z0-9_.:-]{1,160})"/.exec(text)
  if (jsonId?.[1]) return jsonId[1]
  const loose =
    /\b(present-(?:react-artifact|html-artifact|gen-ui|component-ui|chapter-comparison|mcp-app|diagram|preset)-[A-Za-z0-9_.:-]{1,120})\b/.exec(
      text,
    )
  return loose?.[1] ?? null
}

/** 从 CLI 截断提示中解析本地转存文件路径。 */
export function extractSpilledOutputPath(text: string): string | null {
  if (!text) return null
  const fileUrlMatch = /in a file at (file:\/\/[^\s"'<>]+)/.exec(text)
  if (fileUrlMatch?.[1]) {
    const cleanedUrl = fileUrlMatch[1].replace(/[.,;)\]"']+$/, '')
    try {
      return fileURLToPath(cleanedUrl)
    } catch {
      return null
    }
  }
  const savedMatch = /The output was large and was saved to:\s*([^\r\n]+)/.exec(text)
  if (savedMatch?.[1]) {
    const cleanedPath = savedMatch[1]
      .trim()
      .replace(/^["']+|["']+$/g, '')
      .replace(/\.$/, '')
    return cleanedPath || null
  }
  return null
}

/**
 * 仅从受信运行时临时目录（`agy` steps/output.txt、`.claude`、`.codex`、`tmpdir()`）
 * 安全读取并校验被截断的 `MontreePresentResult`。
 */
export function tryReadTrustedSpilledPresentOutput(
  contentText: string,
  options?: PresentSpillReadOptions,
): { json: string; parsed: MontreePresentResult } | null {
  const candidatePath = extractSpilledOutputPath(contentText)
  if (!candidatePath) return null

  let realPath: string
  try {
    realPath = realpathSync(candidatePath)
  } catch {
    return null
  }

  if (!isTrustedSpillPath(realPath, options)) return null

  let stat: ReturnType<typeof statSync>
  try {
    stat = statSync(realPath)
  } catch {
    return null
  }
  if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SPILL_FILE_BYTES) {
    return null
  }

  let raw: string
  try {
    raw = readFileSync(realPath, 'utf8')
  } catch {
    return null
  }

  const extracted = extractPresentJsonEnvelope(raw)
  if (!extracted) return null

  const expectedId = extractPresentIdHint(contentText)
  if (expectedId && extracted.parsed.id !== expectedId) {
    return null
  }
  return extracted
}

function matchesPresentToolName(raw?: string): 'montree_present' | 'montree_render_ui' | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (/(?:^|[.:_]|\s)(?:montree_render_ui|render_ui)\b/i.test(trimmed)) {
    return 'montree_render_ui'
  }
  if (/(?:^|[.:_]|\s)montree_present\b/i.test(trimmed)) {
    return 'montree_present'
  }
  return null
}

export interface PresentResultCacheOptions {
  persistDir?: string | (() => string | null)
}

/**
 * 主进程按窗口隔离的 `montree_present` / `montree_render_ui` 完整结果缓存。
 * 防止外部 CLI 因工具输出过长截断 JSON（或使用精简回执）后，导致实时流与重连恢复无法渲染卡片。
 */
export class PresentResultCache {
  private byPresentId = new Map<string, CachedPresentEntry>()
  private byToolCallId = new Map<string, string>()
  private trackedCalls = new Map<string, TrackedCallMeta>()
  private readonly persistDirOption?: string | (() => string | null)

  constructor(options?: PresentResultCacheOptions) {
    this.persistDirOption = options?.persistDir
  }

  private resolvePersistDir(): string | null {
    const raw =
      typeof this.persistDirOption === 'function' ? this.persistDirOption() : this.persistDirOption
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    return trimmed || null
  }

  private upsertMemoryEntry(entry: CachedPresentEntry): void {
    const existing = this.byPresentId.get(entry.id)
    if (existing) this.byPresentId.delete(entry.id)
    this.byPresentId.set(entry.id, entry)

    if (entry.toolCallId) {
      this.byToolCallId.set(entry.toolCallId, entry.id)
    }

    while (this.byPresentId.size > MAX_CACHE_ENTRIES) {
      const oldest = this.byPresentId.keys().next().value
      if (!oldest) break
      this.byPresentId.delete(oldest)
      for (const [tcId, pid] of this.byToolCallId) {
        if (pid === oldest) this.byToolCallId.delete(tcId)
      }
    }
  }

  private persistToDisk(id: string, json: string): void {
    const dir = this.resolvePersistDir()
    if (!dir || !isSafePresentId(id)) return
    let tmpPath: string | null = null
    try {
      mkdirSync(dir, { recursive: true })
      const targetPath = join(dir, `${id}.json`)
      tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      writeFileSync(tmpPath, json, 'utf8')
      renameSync(tmpPath, targetPath)
      tmpPath = null

      const files = readdirSync(dir)
        .filter((name) => name.startsWith('present-') && name.endsWith('.json'))
        .map((name) => {
          const filePath = join(dir, name)
          try {
            return { filePath, mtimeMs: statSync(filePath).mtimeMs }
          } catch {
            return null
          }
        })
        .filter((item): item is { filePath: string; mtimeMs: number } => item !== null)
      if (files.length > MAX_PERSISTED_ENTRIES) {
        files.sort((a, b) => a.mtimeMs - b.mtimeMs)
        for (const stale of files.slice(0, files.length - MAX_PERSISTED_ENTRIES)) {
          rmSync(stale.filePath, { force: true })
        }
      }
    } catch {
      if (tmpPath) {
        try {
          rmSync(tmpPath, { force: true })
        } catch {
          // 忽略临时文件清理异常
        }
      }
    }
  }

  private readFromDisk(id: string): CachedPresentEntry | null {
    const dir = this.resolvePersistDir()
    if (!dir || !isSafePresentId(id)) return null
    try {
      const filePath = join(dir, `${id}.json`)
      if (!existsSync(filePath)) return null
      const stat = statSync(filePath)
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SPILL_FILE_BYTES) return null
      const raw = readFileSync(filePath, 'utf8')
      const extracted = extractPresentJsonEnvelope(raw)
      if (!extracted || extracted.parsed.id !== id) return null
      const entry: CachedPresentEntry = {
        id: extracted.parsed.id,
        json: extracted.json,
        title: extracted.parsed.title,
        kind: extracted.parsed.kind,
        createdAt: stat.mtimeMs || Date.now(),
        claimed: false,
      }
      this.upsertMemoryEntry(entry)
      return entry
    } catch {
      return null
    }
  }

  record(rawJson: string, toolCallId?: string): string | null {
    const extracted = extractPresentJsonEnvelope(rawJson)
    if (!extracted) return null
    const { json, parsed } = extracted
    const cleanToolCallId = toolCallId?.trim() || undefined
    const existing = this.byPresentId.get(parsed.id)
    this.upsertMemoryEntry({
      id: parsed.id,
      json,
      title: parsed.title,
      kind: parsed.kind,
      toolCallId: cleanToolCallId ?? existing?.toolCallId,
      createdAt: Date.now(),
      claimed: existing?.claimed ?? false,
    })
    this.persistToDisk(parsed.id, json)
    return parsed.id
  }

  recordAndCompact(rawJson: string, toolCallId?: string): string | null {
    const recordedId = this.record(rawJson, toolCallId)
    if (!recordedId) return null
    return buildCompactPresentReceipt(rawJson)
  }

  getByPresentId(presentId: string): string | null {
    const id = presentId.trim()
    if (!id) return null
    return this.byPresentId.get(id)?.json ?? this.readFromDisk(id)?.json ?? null
  }

  getByToolCallId(toolCallId: string): string | null {
    const pid = this.byToolCallId.get(toolCallId.trim())
    if (!pid) return null
    return this.byPresentId.get(pid)?.json ?? this.readFromDisk(pid)?.json ?? null
  }

  hydrateOutputText(rawText: string, toolCallId?: string, spillOptions?: PresentSpillReadOptions): string {
    if (!rawText) return rawText
    const cleanToolCallId = toolCallId?.trim() || undefined
    const valid = extractPresentJsonEnvelope(rawText)
    if (valid) {
      if (this.byPresentId.has(valid.parsed.id)) {
        this.markClaimed(valid.parsed.id, cleanToolCallId)
      }
      return rawText
    }

    const idHint = extractPresentIdHint(rawText)
    if (idHint) {
      const byId = this.getByPresentId(idHint)
      if (byId) {
        this.markClaimed(idHint, cleanToolCallId)
        return byId
      }
    }

    if (cleanToolCallId) {
      const mappedPid = this.byToolCallId.get(cleanToolCallId)
      if (mappedPid && (!idHint || mappedPid === idHint)) {
        const byCall = this.getByToolCallId(cleanToolCallId)
        if (byCall) return byCall
      }
    }

    const spilled = tryReadTrustedSpilledPresentOutput(rawText, spillOptions)
    if (spilled) {
      this.record(spilled.json, cleanToolCallId)
      this.markClaimed(spilled.parsed.id, cleanToolCallId)
      return spilled.json
    }

    return rawText
  }

  clear(): void {
    this.byPresentId.clear()
    this.byToolCallId.clear()
    this.trackedCalls.clear()
  }

  private trackCall(toolCallId: string, update: Record<string, unknown>): TrackedCallMeta {
    if (!toolCallId) return {}
    const existing = this.trackedCalls.get(toolCallId) ?? {}
    const title = typeof update.title === 'string' && update.title.trim() ? update.title.trim() : existing.title
    const nameRaw = typeof update.toolName === 'string' ? update.toolName : update.name
    const name = typeof nameRaw === 'string' && nameRaw.trim() ? nameRaw.trim() : existing.name
    const rawInput = isRecord(update.rawInput) ? update.rawInput : undefined
    const inputTitle =
      typeof rawInput?.title === 'string' && rawInput.title.trim() ? rawInput.title.trim() : existing.inputTitle
    const next: TrackedCallMeta = { title, name, inputTitle }
    if (this.trackedCalls.has(toolCallId)) this.trackedCalls.delete(toolCallId)
    this.trackedCalls.set(toolCallId, next)
    while (this.trackedCalls.size > MAX_TRACKED_CALLS) {
      const oldest = this.trackedCalls.keys().next().value
      if (!oldest) break
      this.trackedCalls.delete(oldest)
    }
    return next
  }

  private findFallbackUnclaimed(
    toolKind: 'montree_present' | 'montree_render_ui',
    inputTitle?: string,
  ): CachedPresentEntry | null {
    const cutoff = Date.now() - FALLBACK_WINDOW_MS
    let titleMatch: CachedPresentEntry | null = null
    let kindMatch: CachedPresentEntry | null = null
    for (const entry of this.byPresentId.values()) {
      if (entry.claimed || entry.createdAt < cutoff) continue
      const matchesKind = toolKind === 'montree_render_ui' ? entry.kind === 'gen-ui' : entry.kind !== 'gen-ui'
      if (!matchesKind) continue
      if (inputTitle && entry.title === inputTitle && !titleMatch) {
        titleMatch = entry
      }
      if (!kindMatch) {
        kindMatch = entry
      }
    }
    return titleMatch ?? kindMatch
  }

  private markClaimed(presentId: string, toolCallId?: string): void {
    const entry = this.byPresentId.get(presentId)
    if (entry) {
      entry.claimed = true
      if (toolCallId) entry.toolCallId = toolCallId
    }
    if (toolCallId) {
      this.byToolCallId.set(toolCallId, presentId)
    }
  }

  /**
   * 实时水合（补全）经过 ACP `session/update` 传出的 `tool_call` / `tool_call_update`：
   * 若 CLI 截断或丢弃了大体积 `montree_present`/`montree_render_ui` 输出，就地替换为完整 JSON。
   */
  hydrateToolCallUpdate(
    update: Record<string, unknown>,
    spillOptions?: PresentSpillReadOptions,
  ): {
    update: Record<string, unknown>
    hydrated?: { toolCallId: string; presentId: string; source: 'cache' | 'spill'; bytes: number }
  } {
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') {
      return { update }
    }
    const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId.trim() : ''
    const tracked = this.trackCall(toolCallId, update)
    const currentText = extractUpdateText(update)

    if (currentText) {
      const valid = extractPresentJsonEnvelope(currentText)
      if (valid) {
        if (this.byPresentId.has(valid.parsed.id)) {
          this.markClaimed(valid.parsed.id, toolCallId || undefined)
        }
        return { update }
      }
    }

    const status = typeof update.status === 'string' ? update.status : undefined
    if (status === 'failed' || status === 'cancelled') {
      return { update }
    }

    const eligible =
      status === 'completed' ||
      (currentText ? looksTruncatedText(currentText) || isCompactPresentReceipt(currentText) : false)
    if (!eligible) {
      return { update }
    }

    let resolved: { id: string; json: string; source: 'cache' | 'spill' } | null = null
    const idHint = currentText ? extractPresentIdHint(currentText) : null

    if (idHint) {
      const entry = this.byPresentId.get(idHint) ?? this.readFromDisk(idHint)
      if (entry) {
        resolved = { id: entry.id, json: entry.json, source: 'cache' }
      }
    }

    if (!resolved && toolCallId) {
      const byCallPid = this.byToolCallId.get(toolCallId)
      if (byCallPid && (!idHint || byCallPid === idHint)) {
        const byCallEntry = this.byPresentId.get(byCallPid) ?? this.readFromDisk(byCallPid)
        if (byCallEntry) {
          resolved = { id: byCallEntry.id, json: byCallEntry.json, source: 'cache' }
        }
      }
    }

    if (!resolved && currentText) {
      const spilled = tryReadTrustedSpilledPresentOutput(currentText, spillOptions)
      if (spilled) {
        this.record(spilled.json, toolCallId || undefined)
        resolved = { id: spilled.parsed.id, json: spilled.json, source: 'spill' }
      }
    }

    if (!resolved && !idHint) {
      const matchedTool = matchesPresentToolName(tracked.name) ?? matchesPresentToolName(tracked.title)
      if (matchedTool) {
        const entry = this.findFallbackUnclaimed(matchedTool, tracked.inputTitle)
        if (entry) {
          resolved = { id: entry.id, json: entry.json, source: 'cache' }
        }
      }
    }

    if (!resolved) return { update }

    this.markClaimed(resolved.id, toolCallId || undefined)
    const patched: Record<string, unknown> = {
      ...update,
      content: [{ type: 'content', content: { type: 'text', text: resolved.json } }],
    }
    delete patched.rawOutput

    return {
      update: patched,
      hydrated: {
        toolCallId,
        presentId: resolved.id,
        source: resolved.source,
        bytes: Buffer.byteLength(resolved.json, 'utf8'),
      },
    }
  }

  /** 按渲染端上报的候选工具条恢复完整 `MontreePresentResult` JSON（最多 20 条）。 */
  recoverItems(
    items: ReadonlyArray<{ toolCallId: string; contentText?: string; title?: string }>,
    spillOptions?: PresentSpillReadOptions,
  ): Array<{ toolCallId: string; text: string }> {
    const recovered: Array<{ toolCallId: string; text: string }> = []
    for (const item of items.slice(0, 20)) {
      const toolCallId = typeof item?.toolCallId === 'string' ? item.toolCallId.trim() : ''
      if (!toolCallId || toolCallId.length > 160) continue

      const contentText = typeof item.contentText === 'string' ? item.contentText : ''
      const idHint = contentText ? extractPresentIdHint(contentText) : null

      let json = idHint ? this.getByPresentId(idHint) : null
      if (json && idHint) {
        this.markClaimed(idHint, toolCallId)
      }

      if (!json) {
        const mappedPid = this.byToolCallId.get(toolCallId)
        if (mappedPid && (!idHint || mappedPid === idHint)) {
          json = this.getByToolCallId(toolCallId)
        }
      }

      if (!json && contentText) {
        const spilled = tryReadTrustedSpilledPresentOutput(contentText, spillOptions)
        if (spilled) {
          this.record(spilled.json, toolCallId)
          this.markClaimed(spilled.parsed.id, toolCallId)
          json = spilled.json
        }
      }

      if (json) {
        recovered.push({ toolCallId, text: json })
      }
    }
    return recovered
  }
}
