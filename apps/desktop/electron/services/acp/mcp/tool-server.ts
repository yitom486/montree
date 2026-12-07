import { ProtocolError, ProtocolErrorCode, Server, fromJsonSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/server'
import { bindAcpContext } from '../acp-context'
import type { MontreeMcpCodeMode, MontreeMcpDocumentProfile } from '../../../../contracts/acp'
import {
  createMontreeCodemodeExecutor,
  createMontreeToolCatalog,
  formatCodemodeParamHint,
  isGenerativeUiBlockedCall,
  MONTREE_CODEMODE_TOOL_NAME,
} from './codemode-tool'
import { logAcpDiagnostic } from './diagnostics'
import type { InkdownMcpToolDefinition } from './inkdown-mcp-tools'
import type { McpConnectionHealth } from './connection-health'
import type {
  MontreeMcpPromptDefinition,
  MontreeMcpResourceDefinition,
  MontreeMcpResourceTemplateDefinition,
} from './present-guide'
import { runWithSnapshotCallOptions, type MontreeSnapshotCallOptions } from './snapshot-call-context'

export const ACP_TOOL_CALL_ID_ARG = '__acpToolCallId'
const TOOL_CALL_ID_META_KEYS = ['toolCallId', 'acp/toolCallId', 'claudecode/toolUseId', 'codex/toolCallId'] as const

type InvokeTool = (name: string, args?: Record<string, unknown>) => Promise<CallToolResult>

export interface MontreeToolServerFactory {
  (): Server
  notifyToolListChanged: () => Promise<number>
}

function attachStructuredContent(result: CallToolResult, hasOutputSchema: boolean): CallToolResult {
  if (!hasOutputSchema || result.isError || result.structuredContent !== undefined || result.content.length !== 1) return result
  const first = result.content[0]
  if (!first || first.type !== 'text') return result
  const trimmed = first.text.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return result
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ...result, structuredContent: parsed as Record<string, unknown> }
    }
  } catch {
    // 非 JSON 文本原样保留
  }
  return result
}

function extractMetaToolCallId(meta: Record<string, unknown> | undefined): string | undefined {
  for (const key of TOOL_CALL_ID_META_KEYS) {
    const id = meta?.[key]
    if (typeof id === 'string' && id.trim()) return id.trim()
  }
  return undefined
}

function withToolCallId(name: string, args: Record<string, unknown>, meta: Record<string, unknown> | undefined) {
  const { [ACP_TOOL_CALL_ID_ARG]: _untrusted, ...publicArgs } = args
  if (!/(propose_mark|text_propose|text_edit)$/.test(name)) return publicArgs
  const id = extractMetaToolCallId(meta)
  return id ? { ...publicArgs, [ACP_TOOL_CALL_ID_ARG]: id } : publicArgs
}

function toolError(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

function formatToolValidationError(
  name: string,
  inputSchema: Record<string, unknown> | undefined,
  issues: ReadonlyArray<{ message: string }>,
): string {
  return `工具参数无效（${name}）：${issues.map(issue => issue.message).join('；')}；参数签名：${name}${formatCodemodeParamHint(inputSchema, 10)}`
}

export function createToolServerFactory(
  label: string,
  definitions: readonly InkdownMcpToolDefinition[],
  invoke: InvokeTool,
  options?: {
    getCodeMode?: () => MontreeMcpCodeMode
    getDocumentProfile?: () => MontreeMcpDocumentProfile
    getGenerativeUiEnabled?: () => boolean
    health?: McpConnectionHealth
    resources?: readonly MontreeMcpResourceDefinition[]
    resourceTemplates?: readonly MontreeMcpResourceTemplateDefinition[]
    prompts?: readonly MontreeMcpPromptDefinition[]
    onPresentResult?: (json: string, toolCallId?: string) => string | null | void
  },
): MontreeToolServerFactory {
  const toolDefsByName = new Map(definitions.map(tool => [tool.name, tool]))
  const runtimeTools = new Map(definitions.map(tool => [
    tool.name, fromJsonSchema<Record<string, unknown>>(tool.inputSchema as Parameters<typeof fromJsonSchema>[0]),
  ]))
  const resourceList = options?.resources ?? []
  const resourceMap = new Map(resourceList.map(resource => [resource.uri, resource]))
  const templateList = options?.resourceTemplates ?? []
  const promptList = options?.prompts ?? []
  const promptMap = new Map(promptList.map(prompt => [prompt.name, prompt]))
  const activeServers = new Set<Server>()

  const resolveResource = async (uri: string): Promise<{ uri: string; mimeType: string; text: string }> => {
    const entry = resourceMap.get(uri)
    if (entry) {
      return { uri: entry.uri, mimeType: entry.mimeType, text: await entry.read() }
    }
    for (const template of templateList) {
      const matched = template.match(uri)
      if (matched) {
        return { uri, mimeType: template.mimeType, text: await template.read(matched) }
      }
    }
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, `未知资源 URI：${uri}`)
  }

  const recordCall = (tool: string | undefined, origin: 'direct' | 'script', started: number, result: CallToolResult, outputLimited = false) => {
    const outputTextBytes = result.content.reduce((bytes, block) =>
      block.type === 'text' ? bytes + Buffer.byteLength(block.text) : bytes, 0)
    const call = { tool, origin, durationMs: Math.round(performance.now() - started), failed: Boolean(result.isError), outputTextBytes, outputLimited }
    options?.health?.recordToolCall(call)
    logAcpDiagnostic('mcp.request', { server: label, method: 'tools/call', ...call })
  }

  const invokeValidated = async (
    name: string,
    rawArgs: Record<string, unknown>,
    meta: Record<string, unknown> | undefined,
    origin: 'direct' | 'script' = 'direct',
  ): Promise<CallToolResult> => {
    const started = performance.now()
    const generativeUiEnabled = options?.getGenerativeUiEnabled?.() ?? true
    if (!generativeUiEnabled) {
      const blocked = isGenerativeUiBlockedCall(name, rawArgs)
      if (blocked) {
        const result = toolError(blocked)
        recordCall(name, origin, started, result)
        return result
      }
    }
    const validator = runtimeTools.get(name)?.['~standard']
    const validated = validator ? await validator.validate(rawArgs) : { value: rawArgs }
    let result: CallToolResult
    if (validated.issues) {
      result = toolError(formatToolValidationError(name, toolDefsByName.get(name)?.inputSchema, validated.issues))
    } else {
      try {
        const hasOutputSchema = Boolean(toolDefsByName.get(name)?.outputSchema)
        result = attachStructuredContent(await invoke(name, withToolCallId(name, validated.value, meta)), hasOutputSchema)
        if (!result.isError && (name === 'montree_present' || name === 'montree_render_ui') && options?.onPresentResult) {
          const first = result.content[0]
          if (first?.type === 'text' && first.text) {
            const receipt = options.onPresentResult(first.text, extractMetaToolCallId(meta))
            if (typeof receipt === 'string' && receipt.length > 0) {
              result = { content: [{ type: 'text', text: receipt }] }
            }
          }
        }
      } catch (error) {
        result = toolError(error instanceof Error ? error.message : '工具执行失败')
      }
    }
    recordCall(validator ? name : undefined, origin, started, result)
    return result
  }

  const hasResources = resourceList.length > 0 || templateList.length > 0
  const hasPrompts = promptList.length > 0

  const createServer = bindAcpContext(() => {
    const server = new Server(
      { name: 'inkdown', version: '1' },
      {
        capabilities: {
          tools: { listChanged: Boolean(options?.getCodeMode || options?.getDocumentProfile || options?.getGenerativeUiEnabled) },
          ...(hasResources ? { resources: { listChanged: false } } : {}),
          ...(hasPrompts ? { prompts: { listChanged: false } } : {}),
        },
      },
    )
    activeServers.add(server)
    server.onclose = () => {
      activeServers.delete(server)
    }

    let cachedKey: string | null = null
    let cachedCodemodeDef: InkdownMcpToolDefinition | null = null
    let cachedCodemodeValidator: ReturnType<typeof fromJsonSchema<Record<string, unknown>>>['~standard'] | null = null
    let cachedExecuteCodemode: ReturnType<typeof createMontreeCodemodeExecutor> | null = null
    let cachedListedTools: Tool[] = []

    const ensureCatalog = () => {
      const codeMode = options?.getCodeMode?.() ?? 'off'
      const documentProfile = options?.getDocumentProfile?.() ?? 'all'
      const generativeUiEnabled = options?.getGenerativeUiEnabled?.() ?? true
      const key = `${codeMode}:${documentProfile}:${generativeUiEnabled ? '1' : '0'}`
      if (cachedKey === key) {
        return {
          listedTools: cachedListedTools,
          codemodeDef: cachedCodemodeDef,
          codemodeValidator: cachedCodemodeValidator,
          executeCodemode: cachedExecuteCodemode,
        }
      }
      cachedKey = key
      const { tools, codemode: codemodeDef } = createMontreeToolCatalog(definitions, codeMode, documentProfile, generativeUiEnabled)
      cachedCodemodeDef = codemodeDef
      cachedCodemodeValidator = codemodeDef
        ? fromJsonSchema<Record<string, unknown>>(codemodeDef.inputSchema as Parameters<typeof fromJsonSchema>[0])['~standard']
        : null
      cachedExecuteCodemode = codeMode !== 'off' && codemodeDef
        ? createMontreeCodemodeExecutor({
            mode: codeMode,
            definitions,
            invokeValidated: (toolName, toolArgs) => invokeValidated(toolName, toolArgs, undefined, 'script'),
            ...(hasResources ? { readResource: (uri: string) => resolveResource(uri).then(item => item.text) } : {}),
          })
        : null
      cachedListedTools = tools.map(tool => ({
        ...tool,
        ...(tool.title ? { title: tool.title } : {}),
        inputSchema: tool.inputSchema as Tool['inputSchema'],
        ...(tool.outputSchema ? { outputSchema: tool.outputSchema as Tool['outputSchema'] } : {}),
        ...(tool._meta ? { _meta: tool._meta } : {}),
      }))
      return {
        listedTools: cachedListedTools,
        codemodeDef: cachedCodemodeDef,
        codemodeValidator: cachedCodemodeValidator,
        executeCodemode: cachedExecuteCodemode,
      }
    }

    ensureCatalog()
    server.setRequestHandler('tools/list', bindAcpContext(() => ({ tools: ensureCatalog().listedTools })))

    if (hasResources) {
      server.setRequestHandler('resources/list', () => ({
        resources: resourceList.map(({ uri, name, title, description, mimeType }) => ({
          uri,
          name,
          title,
          description,
          mimeType,
        })),
      }))
      if (templateList.length > 0) {
        server.setRequestHandler('resources/templates/list', () => ({
          resourceTemplates: templateList.map(({ uriTemplate, name, title, description, mimeType }) => ({
            uriTemplate,
            name,
            title,
            description,
            mimeType,
          })),
        }))
      }
      server.setRequestHandler('resources/read', bindAcpContext(async (request) => {
        const resolved = await resolveResource(request.params.uri)
        return { contents: [resolved] }
      }))
    }

    if (hasPrompts) {
      server.setRequestHandler('prompts/list', () => ({
        prompts: promptList.map(({ name, title, description, arguments: promptArgs }) => ({
          name,
          title,
          description,
          ...(promptArgs ? { arguments: promptArgs } : {}),
        })),
      }))
      server.setRequestHandler('prompts/get', (request) => {
        const prompt = promptMap.get(request.params.name)
        if (!prompt) {
          throw new ProtocolError(ProtocolErrorCode.InvalidParams, `未知提示词：${request.params.name}`)
        }
        const args = request.params.arguments ?? {}
        for (const spec of prompt.arguments ?? []) {
          if (spec.required && (!args[spec.name] || !String(args[spec.name]).trim())) {
            throw new ProtocolError(ProtocolErrorCode.InvalidParams, `提示词 ${prompt.name} 缺少必填参数：${spec.name}`)
          }
        }
        return {
          description: prompt.description,
          messages: prompt.buildMessages(args),
        }
      })
    }

    // Keep the existing order of document operations within each stdio connection.
    let tail: Promise<unknown> = Promise.resolve()
    server.setRequestHandler('tools/call', bindAcpContext((request, ctx) => {
      const { name, arguments: args = {} } = request.params
      const pending = tail.then(async () => {
        ctx.mcpReq.signal.throwIfAborted()
        const rawProgressToken = ctx.mcpReq._meta?.progressToken
        const progressToken =
          typeof rawProgressToken === 'string' || typeof rawProgressToken === 'number'
            ? rawProgressToken
            : undefined
        const callOptions: MontreeSnapshotCallOptions = {
          signal: ctx.mcpReq.signal,
          ...(progressToken !== undefined
            ? {
                onProgress: ({ progress, total, message }) => {
                  if (ctx.mcpReq.signal.aborted) return
                  void ctx.mcpReq.notify({
                    method: 'notifications/progress',
                    params: {
                      progressToken,
                      progress,
                      ...(total !== undefined ? { total } : {}),
                      ...(message ? { message } : {}),
                    },
                  }).catch(() => undefined)
                },
              }
            : {}),
        }
        const { codemodeDef, codemodeValidator, executeCodemode } = ensureCatalog()
        let result: CallToolResult
        if (name === MONTREE_CODEMODE_TOOL_NAME && codemodeDef && codemodeValidator && executeCodemode) {
          const started = performance.now()
          let outputLimited = false
          const validated = await codemodeValidator.validate(args)
          if (validated.issues) {
            result = toolError(
              formatToolValidationError(MONTREE_CODEMODE_TOOL_NAME, cachedCodemodeDef?.inputSchema, validated.issues),
            )
          } else {
            try {
              const execution = await runWithSnapshotCallOptions(
                callOptions,
                () => executeCodemode(String(validated.value.code), ctx.mcpReq.signal),
              )
              result = execution.result
              outputLimited = execution.outputLimited
            } catch (error) {
              result = toolError(error instanceof Error ? error.message : 'Code mode 执行失败')
            }
          }
          recordCall(MONTREE_CODEMODE_TOOL_NAME, 'direct', started, result, outputLimited)
        } else {
          // Older Agent sessions can still hold direct schemas for deferred reads.
          result = await runWithSnapshotCallOptions(
            callOptions,
            () => invokeValidated(name, args, ctx.mcpReq._meta),
          )
        }
        return server.projectCallToolResult(result, undefined)
      })
      tail = pending.catch(() => undefined)
      return pending
    }))
    return server
  })

  return Object.assign(createServer, {
    notifyToolListChanged: async (): Promise<number> => {
      if (activeServers.size === 0) return 0
      const targets = Array.from(activeServers)
      const results = await Promise.allSettled(targets.map(server => server.sendToolListChanged()))
      return results.filter(item => item.status === 'fulfilled').length
    },
  })
}
