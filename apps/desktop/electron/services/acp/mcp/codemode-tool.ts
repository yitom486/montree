import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { toCodemodeIdentifier } from '@earendil-works/pi-codemode/declarations'
import type {
  CodemodeJsonSchema,
  CodemodeOutputItem,
  CodemodeTool,
} from '@earendil-works/pi-codemode'
import type { MontreeMcpCodeMode, MontreeMcpDocumentProfile } from '../../../../contracts/acp'
import { logAcpDiagnostic } from './diagnostics'
import type { InkdownMcpToolDefinition } from './inkdown-mcp-tools'
import { currentSnapshotCallOptions, runWithSnapshotCallOptions } from './snapshot-call-context'

export const MONTREE_CODEMODE_TOOL_NAME = 'montree_codemode'

/**
 * Interactive UI card and proposal tools rely on top-level MCP tool identity,
 * `__acpToolCallId`, or `@yitom/chat-core` card parsing, so they remain direct MCP tools.
 */
const DIRECT_ONLY_UI_TOOLS = new Set([
  MONTREE_CODEMODE_TOOL_NAME,
  'montree_present',
  'montree_render_ui',
  'montree_patch_ui',
  'montree_generate_diagram',
  'montree_propose_mark',
  'montree_suggest_chapters',
  'montree_text_propose',
])

/** High-frequency direct read tools kept at top level while remaining callable inside Code Mode. */
const TOP_LEVEL_READ_TOOLS = new Set([
  'montree_read',
  'montree_capture_viewport',
  'montree_get_selection',
])

const PPT_WRITE_TOOLS = new Set([
  'montree_ppt_edit_text',
  'montree_ppt_edit',
  'montree_ppt_delete',
  'montree_ppt_chart_edit',
  'montree_ppt_design_edit',
  'montree_ppt_animation_edit',
])

const TABLE_WRITE_TOOLS = new Set([
  'montree_table_edit',
])

const TEXT_WRITE_TOOLS = new Set([
  'montree_text_edit',
  'montree_text_propose',
])

const DOCUMENT_LIFECYCLE_WRITE_TOOLS = new Set([
  'montree_document_undo',
  'montree_document_save',
])

const DOCX_WRITE_TOOLS = new Set([
  'montree_docx_edit_text',
])

const GENERATIVE_UI_ONLY_TOOLS = new Set(['montree_render_ui', 'montree_patch_ui'])
/**
 * 启用通用生成式 UI 且走分层工具目录时，从顶层 tools/list 隐藏历史/重型重叠工具：
 * - `montree_generate_diagram`：已被正文内联 ```gen-ui Diagram/SvgVisual 与标准 ```mermaid 替代（关闭 GenUI 时的阅读模式仍保留）；
 * - `montree_render_ui`：新建声明式卡片统一走正文内联 ```gen-ui 流式围栏（35 组件目录与黄金范例改由顶层 `montree_patch_ui` 承载）；
 * 两者在后端 `tools/call` 直调路径下始终保持兼容。
 */
const GENUI_ON_SUPERSEDED_TOP_LEVEL_TOOLS = new Set(['montree_generate_diagram', 'montree_render_ui'])
const GENERATIVE_UI_PRESENT_KINDS = new Set(['react-artifact', 'html-artifact'])
const READING_ONLY_PRESENT_DESCRIPTION = '在聊天中呈现阅读专属预设卡片或参数化图解（纯展示、不改文件）。支持：1) kind="preset"：书籍原文对照/导览/测验（chapter-comparison / citation-guide / reading-quiz）及参数化 SVG 图解（preset="diagram"，先按需读 montree_diagram_guide）；2) kind="chapter-comparison"（2–6 个已读章节多维度对比）。成功后可用独立 ```montree-present 围栏仅写返回 id 嵌入正文段落之间（未写围栏也会自动附着到本回合主回答）。'
const SANDBOX_ONLY_PRESENT_DESCRIPTION = '在聊天中呈现离线沙箱小应用（纯展示、不改文件；非流式，工具返回后才挂载）。常规结构化视图、交互控件、图表、Mermaid 图解与静态/参数联动矢量示意图（SvgVisual）一律走正文内联 ```gen-ui 流式围栏，勿用本工具。仅在 35 种声明式 GenUI 组件无法表达时使用（连续动画/物理模拟、拖拽或自由画布、多面板沙盘）：1) kind="react-artifact"：单文件 JSX/TSX 须 export default 组件 ≤96KiB，可选 css ≤16KiB、chrome("bare"|"minimal"|"card"，小微件推荐 "bare" 或 "minimal" 无缝嵌正文) 与 initialHeight(64–640)，内置 react、lucide-react、主题变量 --bg/--fg/--card/--muted/--muted-fg/--border/--primary/--primary-fg/--chart-1..5、编辑风辅助类 .eyebrow/.subtle-card/.stat-bar 与 window.montreeArtifact 桥接；2) kind="html-artifact"：离线单文件 HTML/Canvas 兜底（同支持 chrome/initialHeight）。montree_present_guide 仅作按需详查。成功后可用独立 ```montree-present 围栏（仅写返回 id）嵌入正文段落之间（未写围栏也会自动附着）。'
const SANDBOX_PRESENT_PROPERTY_KEYS = ['title', 'summary', 'source', 'css', 'html', 'chrome', 'initialHeight'] as const

export function isGenerativeUiBlockedCall(name: string, args?: Record<string, unknown>): string | null {
  if (name === 'montree_render_ui' || name === 'montree_patch_ui') {
    return `当前已在 Agent 配置中关闭「生成式 UI」，无法调用 ${name}。请改用纯 Markdown 回答，或使用阅读预设（chapter-comparison / citation-guide / reading-quiz / diagram）与 montree_generate_diagram。`
  }
  if (name === 'montree_present' && typeof args?.kind === 'string' && GENERATIVE_UI_PRESENT_KINDS.has(args.kind)) {
    return '当前已在 Agent 配置中关闭「生成式 UI」，montree_present 当前仅允许阅读预设与图解（kind="preset" / "chapter-comparison"）。请改用纯 Markdown 回答或使用阅读预设。'
  }
  return null
}

function narrowPresentToolForReadingOnly(tool: InkdownMcpToolDefinition): InkdownMcpToolDefinition {
  const rawSchema = tool.inputSchema as { properties?: Record<string, unknown>; [key: string]: unknown }
  const {
    source: _source,
    css: _css,
    html: _html,
    chrome: _chrome,
    initialHeight: _initialHeight,
    ...restProperties
  } = rawSchema.properties ?? {}
  return {
    ...tool,
    title: '呈现阅读预设卡片或图解',
    description: READING_ONLY_PRESENT_DESCRIPTION,
    inputSchema: {
      ...rawSchema,
      properties: {
        ...restProperties,
        kind: { type: 'string', enum: ['preset', 'chapter-comparison'] },
      },
    },
  }
}

function narrowPresentToolForSandboxOnly(tool: InkdownMcpToolDefinition): InkdownMcpToolDefinition {
  const rawSchema = tool.inputSchema as { properties?: Record<string, unknown>; [key: string]: unknown }
  const sourceProps = rawSchema.properties ?? {}
  const sandboxProps: Record<string, unknown> = {
    kind: { type: 'string', enum: ['react-artifact', 'html-artifact'] },
  }
  for (const key of SANDBOX_PRESENT_PROPERTY_KEYS) {
    if (key in sourceProps) sandboxProps[key] = sourceProps[key]
  }
  return {
    ...tool,
    title: '呈现离线交互沙箱小应用',
    description: SANDBOX_ONLY_PRESENT_DESCRIPTION,
    inputSchema: {
      ...rawSchema,
      properties: sandboxProps,
    },
  }
}

export function filterToolsForGenerativeUi(
  definitions: readonly InkdownMcpToolDefinition[],
  generativeUiEnabled: boolean,
): InkdownMcpToolDefinition[] {
  if (generativeUiEnabled) return [...definitions]
  const filtered: InkdownMcpToolDefinition[] = []
  for (const tool of definitions) {
    if (GENERATIVE_UI_ONLY_TOOLS.has(tool.name)) continue
    filtered.push(tool.name === 'montree_present' ? narrowPresentToolForReadingOnly(tool) : tool)
  }
  return filtered
}

function isTopLevelToolVisibleForProfile(name: string, profile: MontreeMcpDocumentProfile): boolean {
  if (profile === 'all') return true
  if (PPT_WRITE_TOOLS.has(name)) return profile === 'pptx'
  if (TABLE_WRITE_TOOLS.has(name)) return profile === 'table'
  if (TEXT_WRITE_TOOLS.has(name)) return profile === 'text'
  if (DOCX_WRITE_TOOLS.has(name)) return profile === 'docx'
  if (DOCUMENT_LIFECYCLE_WRITE_TOOLS.has(name)) {
    return profile === 'text' || profile === 'table' || profile === 'pptx' || profile === 'docx'
  }
  return true
}

const DEFAULT_TIMEOUT_MS = 30_000
const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 60_000
const DEFAULT_MAX_OUTPUT_CHARS = 12_000
const DEFAULT_SEARCH_HITS = 8
const MIN_MAX_OUTPUT_CHARS = 1_000
const MAX_MAX_OUTPUT_CHARS = 64_000
const CODEMODE_MEMORY_LIMIT_BYTES = 128 * 1024 * 1024
const MAX_CODEMODE_WORKERS = 2

let activeCodemodeWorkers = 0

function resolveAsarSafePath(specifier: string): string {
  const resolvedUrl = import.meta.resolve(specifier)
  const resolved = resolvedUrl.startsWith('file:') ? fileURLToPath(resolvedUrl) : resolvedUrl
  const unpacked = resolved.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
  return existsSync(unpacked) ? unpacked : resolved
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function acquireCodemodeWorker(): () => void {
  if (activeCodemodeWorkers >= MAX_CODEMODE_WORKERS) {
    throw new Error('Code mode 并发沙箱已满，请稍后重试')
  }
  activeCodemodeWorkers += 1
  let released = false
  return () => {
    if (released) return
    released = true
    activeCodemodeWorkers = Math.max(0, activeCodemodeWorkers - 1)
  }
}

export function selectCodemodeTools(
  definitions: readonly InkdownMcpToolDefinition[],
  mode: MontreeMcpCodeMode,
): InkdownMcpToolDefinition[] {
  if (mode === 'off') return []
  return definitions.filter((tool) => {
    if (DIRECT_ONLY_UI_TOOLS.has(tool.name)) return false
    if (mode === 'read-only') return tool.annotations?.readOnlyHint === true
    return true
  })
}

export function formatCodemodeParamHint(
  inputSchema: Record<string, unknown> | undefined,
  maxKeys = 5,
): string {
  const properties =
    inputSchema && typeof inputSchema.properties === 'object' && inputSchema.properties && !Array.isArray(inputSchema.properties)
      ? (inputSchema.properties as Record<string, unknown>)
      : null
  const propKeys = properties ? Object.keys(properties) : []
  if (propKeys.length === 0) return '()'

  const requiredSet = new Set(
    Array.isArray(inputSchema?.required)
      ? inputSchema.required.filter((key): key is string => typeof key === 'string')
      : [],
  )
  const requiredKeys = propKeys.filter((key) => requiredSet.has(key))
  const optionalKeys = propKeys.filter((key) => !requiredSet.has(key))
  const ordered = [
    ...requiredKeys,
    ...optionalKeys.map((key) => `${key}?`),
  ]
  const limit = Math.max(maxKeys, requiredKeys.length)
  const shown = ordered.slice(0, limit)
  if (ordered.length > limit) shown.push('...')
  return `({${shown.join(', ')}})`
}

function formatCodemodeToolSignature(tool: InkdownMcpToolDefinition): string {
  return `${tool.name}${formatCodemodeParamHint(tool.inputSchema)}`
}

export function createMontreeCodemodeDefinition(
  definitions: readonly InkdownMcpToolDefinition[],
  mode: MontreeMcpCodeMode,
): InkdownMcpToolDefinition | null {
  const callable = selectCodemodeTools(definitions, mode)
  if (callable.length === 0) return null

  const modeLabel = mode === 'read-only' ? '只读编排' : '读写编排'
  const readOnlyTools = callable.filter(tool => tool.annotations?.readOnlyHint === true)
  const writeTools = callable.filter(tool => tool.annotations?.readOnlyHint !== true)
  const indexLines = [
    `- 只读工具（${readOnlyTools.length}）：${readOnlyTools.map(formatCodemodeToolSignature).join('、')}`,
    ...(writeTools.length > 0 ? [`- 写入工具（${writeTools.length}）：${writeTools.map(formatCodemodeToolSignature).join('、')}`] : []),
  ]
  return {
    name: MONTREE_CODEMODE_TOOL_NAME,
    title: 'Montree Code Mode 编排沙箱',
    description: [
      `在隔离 QuickJS 沙箱中执行一段 JavaScript 异步函数体来编排 Montree 工具（当前模式：${modeLabel}）。支持顶层 await 与 return，无 Node / 文件系统 / 网络 / timer。`,
      ...indexLines,
      '- 发现与资源：`await searchTools(keyword?)` 搜索工具摘要；`ALL_TOOLS.map(tool => tool.name)` 列出名称；`await describeTool(name | names[])` 查完整枚举与字段说明（必填/可选参数已列于上方签名，必须按对象 `{...}` 传参）；`await readResource("montree://guides/..." | "montree://document/...")` 直读 MCP 2.0 规范与文档状态资源；',
      '- 调用工具：`await tools.<name>(args)`（支持 `Promise.all` 并发），专治长目录/大结果截断（如 `montree_read(scope="toc" | "search")` 在沙箱内 `JSON.parse(...)` 筛选后只 `return` 精简条目，替代本地 bash/python 解析临时文件）；沙箱内调用 `montree_read({ scope: "toc" })` 默认拉取未折叠全量目录便于脚本过滤；声明了 `outputSchema` 的工具在沙箱内直接返回结构化对象，可直接读取字段；',
      `- 输出与限制：文本输出默认上限 ${DEFAULT_MAX_OUTPUT_CHARS} 字符（可用首行 // @options: {"max_output_tokens": 4000, "timeout_ms": 30000} 调整）；montree_read(scope=search) 默认返回 ${DEFAULT_SEARCH_HITS} 条命中（可传 limit）；提供 text()/image()/console.log()/store()/load()/exit()（跨次脚本请用 store(k, v)/load(k) 缓存已读长文，避免重复抓取）；`,
      '- 注意：`montree_read`、`montree_get_selection`、`montree_capture_viewport` 及交互卡片/提议工具始终保留在顶层供单步直调（多步批读、长结果 JS 过滤、跨章筛选与低频工具检索请用本沙箱，勿退回本地 shell/python）；写入工具按当前打开文档类型动态挂载；',
    ].join('\n'),
    inputSchema: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          minLength: 1,
          maxLength: 65536,
          description:
            '要在 QuickJS 沙箱中执行的 JavaScript 异步函数体（支持顶层 await 与 return，无 Node/fs/fetch/timer）。可选首行 // @options: {"max_output_tokens": 4000, "timeout_ms": 30000}',
        },
      },
      required: ['code'],
      additionalProperties: false,
    },
    annotations:
      mode === 'read-only'
        ? { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
        : { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }
}

export function createMontreeToolCatalog(
  definitions: readonly InkdownMcpToolDefinition[],
  mode: MontreeMcpCodeMode,
  documentProfile: MontreeMcpDocumentProfile = 'all',
  generativeUiEnabled = true,
) {
  const activeDefs = filterToolsForGenerativeUi(definitions, generativeUiEnabled)
  const codemode = createMontreeCodemodeDefinition(activeDefs, mode)
  if (!codemode) return { tools: activeDefs, codemode }

  const deferred = new Set(selectCodemodeTools(activeDefs, mode).map(tool => tool.name))
  // Keep ultra-high-frequency read, selection, and viewport tools directly accessible at top level
  // while remaining callable inside Code Mode for multi-step batching and filtering.
  for (const name of TOP_LEVEL_READ_TOOLS) {
    deferred.delete(name)
  }
  const narrowPresentToSandbox =
    generativeUiEnabled && documentProfile !== 'reader' && documentProfile !== 'all'
  return {
    tools: [
      ...activeDefs
        .filter(
          tool =>
            !deferred.has(tool.name) &&
            !(generativeUiEnabled && GENUI_ON_SUPERSEDED_TOP_LEVEL_TOOLS.has(tool.name)) &&
            isTopLevelToolVisibleForProfile(tool.name, documentProfile),
        )
        .map(tool => (narrowPresentToSandbox && tool.name === 'montree_present' ? narrowPresentToolForSandboxOnly(tool) : tool)),
      codemode,
    ],
    codemode,
  }
}

function extractResultText(result: CallToolResult): string {
  const texts: string[] = []
  for (const block of result.content) {
    if (block.type === 'text') texts.push(block.text)
  }
  return texts.join('\n')
}

function extractResultImage(result: CallToolResult): { type: 'image'; data: string; mimeType: string } | null {
  for (const block of result.content) {
    if (block.type === 'image') {
      return { type: 'image', data: block.data, mimeType: block.mimeType }
    }
  }
  return null
}

function appendBudgetedOutput(
  items: CodemodeOutputItem[],
  trailingText: string | undefined,
  maxChars: number,
) {
  const content: CallToolResult['content'] = []
  let remaining = maxChars
  let truncated = false

  const pushText = (raw: string) => {
    if (!raw) return
    if (remaining <= 0) {
      truncated = true
      return
    }
    if (raw.length > remaining) {
      const text = raw.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, '')
      content.push({ type: 'text', text })
      remaining = 0
      truncated = true
      return
    }
    content.push({ type: 'text', text: raw })
    remaining -= raw.length
  }

  for (const item of items) {
    if (item.type === 'text') {
      pushText(item.console ? `[console] ${item.text}` : item.text)
    } else {
      content.push({ type: 'image', data: item.data, mimeType: item.mimeType })
    }
  }
  if (trailingText !== undefined) pushText(trailingText)
  if (truncated) {
    content.push({ type: 'text', text: `\n[输出已按上限 ${maxChars} 字符截断]` })
  }
  if (content.length === 0) {
    content.push({ type: 'text', text: '' })
  }
  return { content, truncated }
}

export function createMontreeCodemodeExecutor(options: {
  mode: Exclude<MontreeMcpCodeMode, 'off'>
  definitions: readonly InkdownMcpToolDefinition[]
  invokeValidated: (name: string, args: Record<string, unknown>) => Promise<CallToolResult>
  readResource?: (uri: string) => Promise<string>
}) {
  const callable = selectCodemodeTools(options.definitions, options.mode)
  const store: Record<string, unknown> = {}
  let writeTail: Promise<unknown> = Promise.resolve()

  return async (code: string, signal?: AbortSignal): Promise<{ result: CallToolResult; outputLimited: boolean }> => {
    const startedAt = Date.now()
    const [
      { CodemodeSandbox, loadQuickJSWasm },
      { renderToolSample },
      { parseCodemodeSource, CodemodeSourceError },
    ] = await Promise.all([
      import('@earendil-works/pi-codemode'),
      import('@earendil-works/pi-codemode/declarations'),
      import('@earendil-works/pi-codemode/source'),
    ])

    let parsed: ReturnType<typeof parseCodemodeSource>
    try {
      parsed = parseCodemodeSource(code)
    } catch (error) {
      const message =
        error instanceof CodemodeSourceError || error instanceof Error
          ? error.message
          : 'Code mode 脚本格式无效'
      logAcpDiagnostic('mcp.codemode.executed', {
        mode: options.mode,
        ok: false,
        callCount: 0,
        durationMs: Date.now() - startedAt,
        errorKind: 'script',
      })
      return { result: { content: [{ type: 'text', text: message }], isError: true }, outputLimited: false }
    }

    const timeoutMs = clamp(parsed.options.timeoutMs ?? DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)
    const maxOutputChars = clamp(
      parsed.options.maxOutputTokens !== undefined
        ? parsed.options.maxOutputTokens * 4
        : DEFAULT_MAX_OUTPUT_CHARS,
      MIN_MAX_OUTPUT_CHARS,
      MAX_MAX_OUTPUT_CHARS,
    )

    const parentCallOptions = currentSnapshotCallOptions()
    const tools: CodemodeTool[] = callable.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema as CodemodeJsonSchema,
      outputSchema: (tool.outputSchema as CodemodeJsonSchema | undefined) ?? { type: 'string' },
      execute: async (rawArgs, { signal: toolSignal }) => {
        toolSignal.throwIfAborted()
        if (
          rawArgs !== undefined &&
          (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))
        ) {
          throw new Error(`工具 ${tool.name} 的参数必须是对象`)
        }
        const toolArgs = (rawArgs as Record<string, unknown> | undefined) ?? {}
        if (tool.name === 'montree_read' && toolArgs.scope === 'search' && toolArgs.limit === undefined) {
          toolArgs.limit = DEFAULT_SEARCH_HITS
        }
        if (
          tool.name === 'montree_read' &&
          toolArgs.scope === 'current' &&
          toolArgs.maxChars === undefined &&
          toolArgs.offset === undefined
        ) {
          toolArgs.maxChars = 50_000
        }
        if (
          tool.name === 'montree_read' &&
          toolArgs.scope === 'toc' &&
          toolArgs.flatIndex === undefined &&
          toolArgs.query === undefined &&
          toolArgs.maxLevel === undefined &&
          toolArgs.full === undefined
        ) {
          toolArgs.full = true
        }
        const runCall = () => runWithSnapshotCallOptions(
          {
            signal: toolSignal,
            ...(parentCallOptions?.onProgress ? { onProgress: parentCallOptions.onProgress } : {}),
          },
          () => options.invokeValidated(tool.name, toolArgs),
        )
        const result =
          tool.annotations?.readOnlyHint === true
            ? await runCall()
            : await (() => {
                const queued = writeTail.then(runCall)
                writeTail = queued.catch(() => undefined)
                return queued
              })()
        const text = extractResultText(result)
        if (result.isError) {
          throw new Error(text || `工具 ${tool.name} 执行失败`)
        }
        const image = extractResultImage(result)
        if (!image && tool.outputSchema) {
          if (result.structuredContent !== undefined) return result.structuredContent
          const trimmed = text.trim()
          if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
            try {
              const parsedJson: unknown = JSON.parse(trimmed)
              if (parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson)) {
                return parsedJson
              }
            } catch {
              // 保留原始文本
            }
          }
        }
        return image ? { text, image } : text
      },
    }))

    const findTool = (target: string) => callable.find(
      (tool) => tool.name === target || toCodemodeIdentifier(tool.name) === target,
    )

    const describeToolGlobal: CodemodeTool = {
      name: 'describeTool',
      description: '批量或单个返回指定可调用工具的说明与 TypeScript 参数签名',
      spread: true,
      signature: '(name: string | string[]): Promise<string>',
      execute: async (rawArgs) => {
        const list = Array.isArray(rawArgs) ? rawArgs : [rawArgs]
        const first = list[0]
        const targets: string[] = Array.isArray(first)
          ? first.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(Boolean)
          : list.length > 1 && list.every((item): item is string => typeof item === 'string')
            ? list.map(item => item.trim()).filter(Boolean)
            : (() => {
                const single =
                  typeof first === 'string'
                    ? first.trim()
                    : first && typeof first === 'object' && typeof (first as { name?: unknown }).name === 'string'
                      ? ((first as { name: string }).name).trim()
                      : ''
                return single ? [single] : []
              })()

        if (targets.length === 0) {
          throw new Error('未找到可用工具: (空)')
        }

        return targets
          .map((target) => {
            const found = findTool(target)
            if (!found) throw new Error(`未找到可用工具: ${target}`)
            return renderToolSample({
              name: found.name,
              description: found.description,
              inputSchema: found.inputSchema as CodemodeJsonSchema,
              outputSchema: (found.outputSchema as CodemodeJsonSchema | undefined) ?? { type: 'string' },
            }).trim()
          })
          .join('\n\n')
      },
    }

    const searchToolsGlobal: CodemodeTool = {
      name: 'searchTools',
      description: '按关键字过滤可调用工具，返回名称、标题与简短摘要的 JSON 字符串',
      spread: true,
      signature: '(keyword?: string): Promise<string>',
      execute: (rawArgs) => {
        const list = Array.isArray(rawArgs) ? rawArgs : [rawArgs]
        const keyword = typeof list[0] === 'string' ? list[0].trim().toLowerCase() : ''
        const hits = callable
          .filter((tool) => {
            if (!keyword) return true
            return (
              tool.name.toLowerCase().includes(keyword) ||
              (tool.title ?? '').toLowerCase().includes(keyword) ||
              tool.description.toLowerCase().includes(keyword)
            )
          })
          .map((tool) => ({
            name: tool.name,
            params: formatCodemodeParamHint(tool.inputSchema, 8),
            ...(tool.title ? { title: tool.title } : {}),
            readOnly: tool.annotations?.readOnlyHint === true,
            summary: tool.description.length > 90 ? `${tool.description.slice(0, 90)}…` : tool.description,
          }))
        return JSON.stringify(hits)
      },
    }

    const globals: CodemodeTool[] = [describeToolGlobal, searchToolsGlobal]
    if (options.readResource) {
      const readResourceFn = options.readResource
      globals.push({
        name: 'readResource',
        description: '读取 Montree MCP 2.0 资源（如 montree://guides/present/react-artifact 或 montree://document/toc）',
        spread: true,
        signature: '(uri: string): Promise<string>',
        execute: async (rawArgs) => {
          const list = Array.isArray(rawArgs) ? rawArgs : [rawArgs]
          const uri = typeof list[0] === 'string' ? list[0].trim() : ''
          if (!uri) throw new Error('readResource 需要有效的资源 URI')
          return await readResourceFn(uri)
        },
      })
    }

    const workerExits: Promise<void>[] = []
    const sandbox = new CodemodeSandbox({
      tools,
      globals,
      timeoutMs,
      memoryLimitBytes: CODEMODE_MEMORY_LIMIT_BYTES,
      wasm: loadQuickJSWasm(resolveAsarSafePath('quickjs-wasi/quickjs.wasm')),
      workerUrl: pathToFileURL(resolveAsarSafePath('@earendil-works/pi-codemode/worker')),
      acquireWorker: acquireCodemodeWorker,
      onWorkerStarted: (exited) => {
        workerExits.push(exited)
      },
    })

    try {
      const result = await sandbox.execute(parsed.code, { signal, store })
      if (result.ok) {
        for (const key of result.storeWrites.delete) {
          delete store[key]
        }
        Object.assign(store, result.storeWrites.set)
      }
      logAcpDiagnostic('mcp.codemode.executed', {
        mode: options.mode,
        ok: result.ok,
        callCount: result.calls.length,
        durationMs: Date.now() - startedAt,
        errorKind: result.ok ? undefined : result.error.kind,
      })

      let trailingText: string | undefined
      if (result.ok && result.value !== undefined) {
        trailingText =
          typeof result.value === 'string' ? result.value : JSON.stringify(result.value)
      } else if (!result.ok) {
        trailingText = `脚本执行失败（${result.error.kind}）：${result.error.stack ?? result.error.message}`
      }

      const { content, truncated } = appendBudgetedOutput(result.output, trailingText, maxOutputChars)
      return { result: { content, ...(result.ok ? {} : { isError: true }) }, outputLimited: truncated }
    } finally {
      await sandbox.close()
      // pi-codemode 的 stop() 异步 terminate worker，不等待 exit；短暂等待正常退出的 worker 释放槽位，
      // 避免连续调用误触发并发上限，同时卡死在 wasm 的异常 worker 仍占槽位保留安全边界。
      if (workerExits.length > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
            Promise.allSettled(workerExits),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, 500)
              timer.unref?.()
            }),
          ])
        } finally {
          if (timer !== undefined) clearTimeout(timer)
        }
      }
    }
  }
}
