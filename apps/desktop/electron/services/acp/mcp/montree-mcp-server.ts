import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http'
import { bindAcpContext, currentAcpContext, type AcpContext } from '../acp-context'
import { handleInkdownMcpRpc as handleMontreeMcpRpc, type McpRpcMessage } from './inkdown-mcp-rpc'
import type {
  InkdownMcpToolContext,
  InkdownMcpToolDefinition,
} from './inkdown-mcp-tools'
import { callReaderVisualTool, READER_VISUAL_TOOLS, type ReaderVisualToolContext } from './reader-visual-tools'
import { callDocumentTool, DOCUMENT_TOOLS } from './document-tools'
import type { McpConnectionHealth } from './connection-health'

export type MontreeMcpToolContext = ReaderVisualToolContext
export type MontreeMcpToolDefinition = InkdownMcpToolDefinition
import { callInkdownMcpTool as callMontreeMcpTool, INKDOWN_MCP_TOOLS as MONTREE_MCP_TOOLS } from './inkdown-mcp-tools'
import {
  callInkdownTocTool as callMontreeTocTool,
  INKDOWN_TOC_MCP_TOOLS as MONTREE_TOC_MCP_TOOLS,
} from './inkdown-mcp-toc-tools'

const MCP_ENDPOINT_PATH = '/mcp'
const MAX_BODY_BYTES = 256 * 1024

/**
 * MCP Server 默认使用的冷门本地端口：
 * - 位于 1024-49151 注册端口段，避免与系统动态出站临时端口（49152-65535）碰撞。
 * - 远离 3000、5173、8080 等前端/常见开发端口。
 * - 主服务与 TOC 目录副服务分别使用独立的端口基数。
 */
export const DEFAULT_MONTREE_MCP_PORT = 39281
export const DEFAULT_MONTREE_TOC_MCP_PORT = 39291
const MAX_PORT_ATTEMPTS = 5

export interface MontreeMcpServerHandle {
  url: string
  authToken: string
  close: () => Promise<void>
  health?: McpConnectionHealth
}

interface WindowServers {
  handle: MontreeMcpServerHandle | null
  tocHandle: MontreeMcpServerHandle | null
  pending?: Promise<MontreeMcpServerHandle>
  tocPending?: Promise<MontreeMcpServerHandle>
}
const servers = new WeakMap<AcpContext, WindowServers>()
/** 目录副会话专用端点（只挂目录工具，主会话看不到） */
function currentServers() {
  const context = currentAcpContext()
  let state = servers.get(context)
  if (!state) {
    state = { handle: null, tocHandle: null }
    servers.set(context, state)
  }
  return state
}

function readBody(
  request: NodeJS.ReadableStream & { destroy: () => void },
): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        request.destroy()
        reject(new Error('请求体过大'))
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')))
    request.on('error', reject)
  })
}

/**
 * 获取或持久化稳定的本地 MCP 令牌。
 * 存储于操作系统当前用户的临时目录下，文件仅当前用户有权限。
 * 避免开发热重载或主进程短暂重启后，已有长会话因 token 改变而收到 401 报错。
 */
export function getOrCreateAuthToken(label: string): string {
  try {
    const tokenFile = join(tmpdir(), `montree-mcp-${label}-token.txt`)
    if (existsSync(tokenFile)) {
      const saved = readFileSync(tokenFile, 'utf-8').trim()
      if (saved.length === 48 && /^[0-9a-f]+$/i.test(saved)) {
        return saved
      }
    }
    const token = randomBytes(24).toString('hex')
    writeFileSync(tokenFile, token, { encoding: 'utf-8', mode: 0o600 })
    return token
  } catch {
    return randomBytes(24).toString('hex')
  }
}

/**
 * 监听本地端口：
 * 1. 优先绑定指定的冷门固定端口（或环境变量指定的端口）。
 * 2. 若遇 EADDRINUSE，递增尝试若干备选端口（支持开发多实例或短暂占用）。
 * 3. 若多次尝试均被占用，优雅降级为 0（由操作系统分配空闲端口），确保服务始终可用。
 */
export function listenWithFallback(server: Server, preferredPort?: number): Promise<number> {
  return new Promise((resolve, reject) => {
    if (!preferredPort) {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (address && typeof address === 'object') resolve(address.port)
        else reject(new Error('MCP server 未获得端口'))
      })
      return
    }

    let currentPort = preferredPort
    let attempts = 0

    const tryListen = () => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.removeListener('listening', onListening)
        if (err.code === 'EADDRINUSE' && attempts < MAX_PORT_ATTEMPTS) {
          attempts++
          currentPort++
          console.warn(`[acp-mcp] 端口 ${currentPort - 1} 被占用，尝试备选端口 ${currentPort}`)
          tryListen()
          return
        }
        if (err.code === 'EADDRINUSE') {
          console.warn(`[acp-mcp] 冷门固定端口段均被占用，回退至系统动态端口 0`)
          server.once('error', reject)
          server.listen(0, '127.0.0.1', () => {
            const address = server.address()
            if (address && typeof address === 'object') resolve(address.port)
            else reject(new Error('MCP server 未获得端口'))
          })
          return
        }
        reject(err)
      }

      const onListening = () => {
        server.removeListener('error', onError)
        const address = server.address()
        if (address && typeof address === 'object') resolve(address.port)
        else reject(new Error('MCP server 未获得端口'))
      }

      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(currentPort, '127.0.0.1')
    }

    tryListen()
  })
}

/**
 * 将底层 @yitom/acp-client 的 inkdown_* 工具转译为标准的 montree_* 工具暴露给 Agent。
 */
export function adaptMontreeTools(
  tools: readonly MontreeMcpToolDefinition[],
): MontreeMcpToolDefinition[] {
  return tools.map((tool) => {
    let toolDef = tool
    if (tool.name.startsWith('inkdown_')) {
      toolDef = {
        ...tool,
        name: tool.name.replace(/^inkdown_/, 'montree_'),
        description: tool.description.replaceAll('inkdown_', 'montree_'),
      }
    }
    if (toolDef.name === 'montree_read') {
      const origProperties = (toolDef.inputSchema?.properties as Record<string, unknown>) ?? {}
      const isSimpleMock = tool.description === '使用 inkdown_read 读取正文，另见 inkdown_get_selection。'
      toolDef = {
        ...toolDef,
        description: isSimpleMock
          ? '使用 montree_read 读取正文，另见 montree_get_selection。'
          : '读取当前打开文档的内容（支持视口文本、全章/特定章节、目录或关键词检索）。' +
            '本地 HTML 返回脚本执行后的可见纯文本和标题目录，不返回 HTML 源码或标签；请勿用原生文件读取或 montree_text_read 解析已打开的 HTML。' +
            '单次返回上限默认 20,000 字（视口默认 20,000 字，章节默认 35,000 字）。' +
            '若文本过长发生截断，可通过指定 offset 参数（如 offset=20000）继续无缝读取后续内容。' +
            '在线文档与本地书籍使用同一接口：先 scope=toc 取得 index/label/href，再用 scope=chapter 与 flatIndex 或 title 后台读取目标文章，无需用户跳转或手动提供 URL。网页锚点返回对应小节；读取失败明确返回目标 URL 与原因，不是正文。只有当前实际工具列表提供 Web Fetch/Search 时才可用其降级，不能编造未读取的原文。',
        inputSchema: {
          ...toolDef.inputSchema,
          properties: {
            ...origProperties,
            offset: {
              type: 'integer',
              description: '字符起始偏移量（默认为 0）。当上一次调用返回截断提示时，传入截断点 offset 即可接续读取后续正文。',
            },
            maxChars: {
              type: 'integer',
              description: '期望单次返回的最大字符数（默认 20,000，上限 50,000）。',
            },
          },
        },
      }
    }
    if (toolDef.name === 'montree_propose_mark') {
      const origProperties = (toolDef.inputSchema?.properties as Record<string, unknown>) ?? {}
      const origMarks = (origProperties.marks as Record<string, unknown>) ?? {}
      const origItems = (origMarks.items as Record<string, unknown>) ?? {}
      const origItemProperties = (origItems.properties as Record<string, unknown>) ?? {}

      const categorySchema = {
        type: 'string',
        enum: ['note', 'concept', 'quote', 'method', 'question', 'diagram'],
        description: '卡片分类：note=批注心得；concept=关键概念；quote=金句引用；method=方法操作；question=疑问探讨；diagram=关系图谱',
      }
      const titleSchema = {
        type: 'string',
        description: '卡片标题（简明概括，生成结构化知识卡片时推荐提供）',
      }

      toolDef = {
        ...toolDef,
        description:
          '唯一标记与知识卡片提议工具（高亮 / 批注 / 结构化卡片，不入库；用户「采用」后才写入）。' +
          '单条：excerpt（原句）+ 可选 note（批注正文）+ 可选 category（卡片分类：note/concept/quote/method/question/diagram）+ 可选 title（卡片标题）。' +
          '批量：marks 数组（每项支持 excerpt, note, category, title 等，单批≤10）。' +
          '仅在用户明确要求保存高亮/批注或制作知识卡片时调用。',
        inputSchema: {
          ...toolDef.inputSchema,
          properties: {
            ...origProperties,
            category: categorySchema,
            title: titleSchema,
            marks: {
              ...origMarks,
              items: {
                ...origItems,
                properties: {
                  ...origItemProperties,
                  category: categorySchema,
                  title: titleSchema,
                },
              },
            },
          },
        },
      }
    }
    return toolDef
  })
}

/**
 * 工具调用适配器：兼容 Agent 调用 montree_xxx 或历史 inkdown_xxx，统一映射到底层 SDK。
 */
/** 宿主内部参数名：把 MCP 请求 `_meta` 里的 ACP toolCallId 带进提议工具（不出现在工具 schema 中）。 */
export const ACP_TOOL_CALL_ID_ARG = '__acpToolCallId'
const TOOL_CALL_ID_META_KEYS = ['toolCallId', 'acp/toolCallId', 'claudecode/toolUseId', 'codex/toolCallId'] as const

/** 从 MCP tools/call 的 `params._meta` 读取 Agent 侧 toolCallId（各 Agent 键名不同）。 */
export function readMcpToolCallId(params: unknown): string | null {
  const meta = params && typeof params === 'object' ? (params as { _meta?: unknown })._meta : undefined
  if (!meta || typeof meta !== 'object') return null
  for (const key of TOOL_CALL_ID_META_KEYS) {
    const value = (meta as Record<string, unknown>)[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

/** 提议类工具（批注提议、文本修改建议/审阅模式下的直接编辑）：把 `_meta` toolCallId 注入参数，让提议卡按 toolCallId 精确挂到对应工具消息。 */
export function withAcpToolCallId(message: McpRpcMessage): McpRpcMessage {
  if (message.method !== 'tools/call') return message
  const name = typeof message.params?.name === 'string' ? message.params.name : ''
  if (!/(propose_mark|text_propose|text_edit)$/.test(name)) return message
  const toolCallId = readMcpToolCallId(message.params)
  if (!toolCallId) return message
  const rawArgs = message.params?.arguments
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs as Record<string, unknown> : {}
  return { ...message, params: { ...message.params, arguments: { ...args, [ACP_TOOL_CALL_ID_ARG]: toolCallId } } }
}

export async function callAdaptedMontreeTool(
  name: string,
  context: InkdownMcpToolContext,
  args?: Record<string, unknown>,
) {
  const sdkName = name.startsWith('montree_')
    ? name.replace(/^montree_/, 'inkdown_')
    : name

  if (sdkName === 'inkdown_read') {
    const hasOffset = typeof args?.offset === 'number' && Number.isFinite(args.offset)
    const hasMaxChars = typeof args?.maxChars === 'number' && Number.isFinite(args.maxChars)

    if (hasOffset || hasMaxChars) {
      const scope = (typeof args?.scope === 'string' ? args.scope : 'viewport')
      const passArgs = { ...(args ?? {}) }
      if (scope === 'viewport') {
        const text = await context.readSnapshot('viewport.txt', passArgs)
        return { content: [{ type: 'text' as const, text }] }
      }
      if (scope === 'chapter') {
        if (typeof args?.flatIndex === 'number' || typeof args?.title === 'string') {
          const text = await context.readSnapshot('chapter', passArgs)
          return { content: [{ type: 'text' as const, text }] }
        }
        const text = await context.readSnapshot('chapter.txt', passArgs)
        return { content: [{ type: 'text' as const, text }] }
      }
    }
  }

  if (sdkName === 'inkdown_propose_mark') {
    const acpToolCallId = typeof args?.[ACP_TOOL_CALL_ID_ARG] === 'string' ? args[ACP_TOOL_CALL_ID_ARG] as string : undefined
    const marks = args?.marks
    const excerpt = args?.excerpt
    const note = typeof args?.note === 'string' ? args.note : ''
    const noteOnly = typeof args?.note === 'string' && args.note.trim()
    if ((!Array.isArray(marks) || marks.length === 0) && (typeof excerpt !== 'string' || !excerpt.trim()) && !noteOnly) {
      return {
        content: [
          {
            type: 'text' as const,
            text: 'montree_propose_mark 需要 excerpt、marks 之一，或有选区时仅传 note',
          },
        ],
        isError: true,
      }
    }
    const text = await context.readSnapshot('propose-mark', {
      ...(typeof excerpt === 'string' ? { excerpt } : {}),
      note,
      kind: args?.kind === 'highlight' || args?.kind === 'note' || args?.kind === 'auto' ? args.kind : undefined,
      ...(typeof args?.flatIndex === 'number' && Number.isFinite(args.flatIndex) ? { flatIndex: args.flatIndex } : {}),
      ...(typeof args?.category === 'string' ? { category: args.category } : {}),
      ...(typeof args?.title === 'string' ? { title: args.title } : {}),
      ...(Array.isArray(marks) ? { marks } : {}),
      ...(acpToolCallId ? { toolCallId: acpToolCallId } : {}),
    } as any)
    return { content: [{ type: 'text' as const, text }] }
  }

  return await callMontreeMcpTool(sdkName, context, args)
}

/**
 * 进程内 MCP server（Streamable HTTP 的最小子集）。
 * 每个窗口独立端点，工具调用最终落到该窗口的渲染进程内存快照。
 */
export async function startMontreeMcpServer(
  context: MontreeMcpToolContext,
): Promise<MontreeMcpServerHandle> {
  const state = currentServers()
  if (currentAcpContext().closed) throw new Error('Agent 所属窗口已关闭')
  if (state.handle) return state.handle
  if (state.pending) return state.pending
  const tools = adaptMontreeTools(MONTREE_MCP_TOOLS)
  const envPort = process.env.MONTREE_MCP_PORT ? Number(process.env.MONTREE_MCP_PORT) : undefined
  const preferredPort = Number.isInteger(envPort) && (envPort ?? 0) > 0 ? envPort : DEFAULT_MONTREE_MCP_PORT
  state.pending = serveMcpServer(context, [...tools, ...READER_VISUAL_TOOLS, ...DOCUMENT_TOOLS], callAdaptedMontreeTool, 'montree', preferredPort)
  try { return state.handle = await state.pending }
  finally { state.pending = undefined }
}

/**
 * 目录副会话专用端点：同一份传输/鉴权逻辑，只挂目录工具表。
 * 主会话的表一个字不动，目录 agent 也看不到主表。
 */
export async function startTocMcpServer(
  context: MontreeMcpToolContext,
): Promise<MontreeMcpServerHandle> {
  const state = currentServers()
  if (currentAcpContext().closed) throw new Error('Agent 所属窗口已关闭')
  if (state.tocHandle) return state.tocHandle
  if (state.tocPending) return state.tocPending
  const envPort = process.env.MONTREE_TOC_MCP_PORT ? Number(process.env.MONTREE_TOC_MCP_PORT) : undefined
  const preferredPort = Number.isInteger(envPort) && (envPort ?? 0) > 0 ? envPort : DEFAULT_MONTREE_TOC_MCP_PORT
  state.tocPending = serveMcpServer(context, MONTREE_TOC_MCP_TOOLS, callMontreeTocTool, 'montree-toc', preferredPort)
  try { return state.tocHandle = await state.tocPending }
  finally { state.tocPending = undefined }
}

async function serveMcpServer(
  context: MontreeMcpToolContext,
  tools: readonly MontreeMcpToolDefinition[],
  call: typeof callMontreeMcpTool,
  label: string,
  preferredPort?: number,
): Promise<MontreeMcpServerHandle> {
  const scope = currentAcpContext()
  const authToken = scope.id === 'default' ? getOrCreateAuthToken(label) : randomBytes(24).toString('hex')

  const server = createServer(bindAcpContext((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      if (scope.closed) { response.writeHead(410).end(); return }
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' }).end()
        return
      }
      if ((request.url ?? '').split('?')[0] !== MCP_ENDPOINT_PATH) {
        response.writeHead(404).end()
        return
      }
      if (request.headers.authorization !== `Bearer ${authToken}`) {
        response.writeHead(401).end()
        return
      }

      let message: McpRpcMessage
      try {
        message = JSON.parse(await readBody(request)) as McpRpcMessage
      } catch {
        response
          .writeHead(400, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: '解析失败' } }))
        return
      }

      try {
        // 外部包的工具结果类型目前只含 text；视觉工具在宿主层按 MCP image 格式返回。
        const visualName = message.method === 'tools/call' && typeof message.params?.name === 'string'
          ? message.params.name : ''
        const isVisual = tools.some((tool) => tool.name === visualName) && [...READER_VISUAL_TOOLS, ...DOCUMENT_TOOLS].some((tool) => tool.name === visualName)
        let rpcResponse: Record<string, unknown> | null
        if (isVisual && message.id != null) {
          try {
            const rawArgs = withAcpToolCallId(message).params?.arguments
            const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs as Record<string, unknown> : undefined
            const invoke = DOCUMENT_TOOLS.some((tool) => tool.name === visualName) ? callDocumentTool : callReaderVisualTool
            rpcResponse = { jsonrpc: '2.0', id: message.id, result: await invoke(visualName, context, args) }
          } catch (error) {
            rpcResponse = { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: error instanceof Error ? error.message : '视觉工具失败' }], isError: true } }
          }
        } else {
          rpcResponse = await handleMontreeMcpRpc(withAcpToolCallId(message), context, tools, call)
        }
        if (!rpcResponse) {
          response.writeHead(202).end()
          return
        }
        console.info('[acp-mcp] handled', {
          server: label,
          method: message.method,
          tool: typeof message.params?.name === 'string' ? message.params.name : undefined,
        })
        response
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify(rpcResponse))
      } catch (error) {
        console.error('[acp-mcp] 处理失败', error)
        response.writeHead(500, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id ?? null,
            error: { code: -32603, message: '内部错误' },
          }),
        )
      }
    })()
  }))

  const port = await listenWithFallback(server, preferredPort)
  if (scope.closed) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    throw new Error('Agent 所属窗口已关闭')
  }
  console.info('[acp-mcp] server 已启动', { server: label, port })

  return {
    url: `http://127.0.0.1:${port}${MCP_ENDPOINT_PATH}`,
    authToken,
    close: () =>
      new Promise<void>((resolve) => {
        // 必须先断开 keep-alive 连接：只调 close() 会一直等连接排空，
        // 而 MCP 客户端通常保持长连接，会把 disconnectAcp 卡死。
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

export async function stopMontreeMcpServer(): Promise<void> {
  const state = currentServers()
  await Promise.allSettled([state.pending, state.tocPending])
  await state.handle?.close()
  state.handle = null
  await state.tocHandle?.close()
  state.tocHandle = null
}
