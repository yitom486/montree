import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { toCodemodeIdentifier } from '@earendil-works/pi-codemode/declarations'
import type {
  CodemodeJsonSchema,
  CodemodeOutputItem,
  CodemodeTool,
} from '@earendil-works/pi-codemode'
import type { MontreeMcpCodeMode } from '../../../../contracts/acp'
import { logAcpDiagnostic } from './diagnostics'
import type { InkdownMcpToolDefinition } from './inkdown-mcp-tools'

export const MONTREE_CODEMODE_TOOL_NAME = 'montree_codemode'

/**
 * Interactive UI card and proposal tools rely on top-level MCP tool identity,
 * `__acpToolCallId`, or `@yitom/chat-core` card parsing, so they remain direct MCP tools.
 */
const DIRECT_ONLY_UI_TOOLS = new Set([
  MONTREE_CODEMODE_TOOL_NAME,
  'montree_present',
  'montree_generate_diagram',
  'montree_propose_mark',
  'montree_suggest_chapters',
  'montree_text_propose',
])

const DEFAULT_TIMEOUT_MS = 30_000
const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 60_000
const DEFAULT_MAX_OUTPUT_CHARS = 32_000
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

export function createMontreeCodemodeDefinition(
  definitions: readonly InkdownMcpToolDefinition[],
  mode: MontreeMcpCodeMode,
): InkdownMcpToolDefinition | null {
  const callable = selectCodemodeTools(definitions, mode)
  if (callable.length === 0) return null

  const modeLabel = mode === 'read-only' ? '只读编排' : '读写编排'
  const toolList = callable.map((tool) => `tools.${toCodemodeIdentifier(tool.name)}`).join(', ')

  return {
    name: MONTREE_CODEMODE_TOOL_NAME,
    description: [
      `在隔离 QuickJS 沙箱中执行一段 JavaScript 异步函数体来编排 Montree 工具（当前模式：${modeLabel}）。支持顶层 await 与 return，无 Node / 文件系统 / 网络 / timer。`,
      '- 调用工具：`await tools.<name>(args)`（支持 `Promise.all` 并发），只返回摘要或结果给对话，减少中间上下文开销；',
      '- 发现签名：`ALL_TOOLS` 列出可用工具名与简述，`await describeTool("<name>")` 获取完整 TypeScript 参数声明；',
      '- 输出：`text(value)`、`image(img)`、`console.log(...)` 与 `return value`；`store(key, value)` / `load(key)` 可在同一连接内持久化 JSON；`exit()` 立即结束；',
      '- 可选首行：`// @options: {"max_output_tokens": 4000, "timeout_ms": 30000}`；',
      '- 注意：交互卡片与修改提议工具（`montree_present`、`montree_generate_diagram`、`montree_propose_mark`、`montree_suggest_chapters`、`montree_text_propose`）需直接调用，不可在脚本内调用；',
      `- 当前可编排工具：${toolList}`,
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
): CallToolResult['content'] {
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
      content.push({ type: 'text', text: raw.slice(0, remaining) })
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
  return content
}

export function createMontreeCodemodeExecutor(options: {
  mode: Exclude<MontreeMcpCodeMode, 'off'>
  definitions: readonly InkdownMcpToolDefinition[]
  invokeValidated: (name: string, args: Record<string, unknown>) => Promise<CallToolResult>
}): (code: string, signal?: AbortSignal) => Promise<CallToolResult> {
  const callable = selectCodemodeTools(options.definitions, options.mode)
  const store: Record<string, unknown> = {}
  let writeTail: Promise<unknown> = Promise.resolve()

  return async (code: string, signal?: AbortSignal): Promise<CallToolResult> => {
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
      return { content: [{ type: 'text', text: message }], isError: true }
    }

    const timeoutMs = clamp(parsed.options.timeoutMs ?? DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)
    const maxOutputChars = clamp(
      parsed.options.maxOutputTokens !== undefined
        ? parsed.options.maxOutputTokens * 4
        : DEFAULT_MAX_OUTPUT_CHARS,
      MIN_MAX_OUTPUT_CHARS,
      MAX_MAX_OUTPUT_CHARS,
    )

    const tools: CodemodeTool[] = callable.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema as CodemodeJsonSchema,
      outputSchema: { type: 'string' },
      execute: async (rawArgs, { signal: toolSignal }) => {
        toolSignal.throwIfAborted()
        if (
          rawArgs !== undefined &&
          (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))
        ) {
          throw new Error(`工具 ${tool.name} 的参数必须是对象`)
        }
        const toolArgs = (rawArgs as Record<string, unknown> | undefined) ?? {}
        const runCall = () => options.invokeValidated(tool.name, toolArgs)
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
        return image ? { text, image } : text
      },
    }))

    const describeToolGlobal: CodemodeTool = {
      name: 'describeTool',
      description: '返回指定可调用工具的说明与 TypeScript 参数签名',
      spread: true,
      signature: '(name: string): Promise<string>',
      execute: async (rawArgs) => {
        const list = Array.isArray(rawArgs) ? rawArgs : [rawArgs]
        const first = list[0]
        const target =
          typeof first === 'string'
            ? first.trim()
            : first && typeof first === 'object' && typeof (first as { name?: unknown }).name === 'string'
              ? ((first as { name: string }).name).trim()
              : ''
        const found = callable.find(
          (tool) => tool.name === target || toCodemodeIdentifier(tool.name) === target,
        )
        if (!found) {
          throw new Error(`未找到可用工具: ${target || '(空)'}`)
        }
        return renderToolSample({
          name: found.name,
          description: found.description,
          inputSchema: found.inputSchema as CodemodeJsonSchema,
          outputSchema: { type: 'string' },
        }).trim()
      },
    }

    const sandbox = new CodemodeSandbox({
      tools,
      globals: [describeToolGlobal],
      timeoutMs,
      memoryLimitBytes: CODEMODE_MEMORY_LIMIT_BYTES,
      wasm: loadQuickJSWasm(resolveAsarSafePath('quickjs-wasi/quickjs.wasm')),
      workerUrl: pathToFileURL(resolveAsarSafePath('@earendil-works/pi-codemode/worker')),
      acquireWorker: acquireCodemodeWorker,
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

      return {
        content: appendBudgetedOutput(result.output, trailingText, maxOutputChars),
        ...(result.ok ? {} : { isError: true }),
      }
    } finally {
      await sandbox.close()
    }
  }
}
