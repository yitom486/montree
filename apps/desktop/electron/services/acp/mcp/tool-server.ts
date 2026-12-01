import { Server, fromJsonSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/server'
import { bindAcpContext } from '../acp-context'
import type { MontreeMcpCodeMode } from '../../../../contracts/acp'
import {
  createMontreeCodemodeDefinition,
  createMontreeCodemodeExecutor,
  MONTREE_CODEMODE_TOOL_NAME,
} from './codemode-tool'
import { logAcpDiagnostic } from './diagnostics'
import type { InkdownMcpToolDefinition } from './inkdown-mcp-tools'

export const ACP_TOOL_CALL_ID_ARG = '__acpToolCallId'
const TOOL_CALL_ID_META_KEYS = ['toolCallId', 'acp/toolCallId', 'claudecode/toolUseId', 'codex/toolCallId'] as const

type InvokeTool = (name: string, args?: Record<string, unknown>) => Promise<CallToolResult>

function withToolCallId(name: string, args: Record<string, unknown>, meta: Record<string, unknown> | undefined) {
  const { [ACP_TOOL_CALL_ID_ARG]: _untrusted, ...publicArgs } = args
  if (!/(propose_mark|text_propose|text_edit)$/.test(name)) return publicArgs
  for (const key of TOOL_CALL_ID_META_KEYS) {
    const id = meta?.[key]
    if (typeof id === 'string' && id.trim()) return { ...publicArgs, [ACP_TOOL_CALL_ID_ARG]: id.trim() }
  }
  return publicArgs
}

function toolError(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

export function createToolServerFactory(
  label: string,
  definitions: readonly InkdownMcpToolDefinition[],
  invoke: InvokeTool,
  options?: { getCodeMode?: () => MontreeMcpCodeMode },
): () => Server {
  const tools: Tool[] = definitions.map(tool => ({ ...tool, inputSchema: tool.inputSchema as Tool['inputSchema'] }))
  const runtimeTools = new Map(definitions.map(tool => [
    tool.name, fromJsonSchema<Record<string, unknown>>(tool.inputSchema as Parameters<typeof fromJsonSchema>[0]),
  ]))

  const invokeValidated = async (
    name: string,
    rawArgs: Record<string, unknown>,
    meta: Record<string, unknown> | undefined,
  ): Promise<CallToolResult> => {
    const started = Date.now()
    const validator = runtimeTools.get(name)?.['~standard']
    const validated = validator ? await validator.validate(rawArgs) : { value: rawArgs }
    let result: CallToolResult
    if (validated.issues) {
      result = toolError(`工具参数无效：${validated.issues.map(issue => issue.message).join('；')}`)
    } else {
      try {
        result = await invoke(name, withToolCallId(name, validated.value, meta))
      } catch (error) {
        result = toolError(error instanceof Error ? error.message : '工具执行失败')
      }
    }
    logAcpDiagnostic('mcp.request', {
      server: label, method: 'tools/call', tool: validator ? name : undefined,
      durationMs: Date.now() - started, failed: Boolean(result.isError),
    })
    return result
  }

  return bindAcpContext(() => {
    const server = new Server({ name: 'inkdown', version: '1' }, { capabilities: { tools: { listChanged: false } } })
    const codeMode = options?.getCodeMode?.() ?? 'off'
    const codemodeDef = codeMode !== 'off' ? createMontreeCodemodeDefinition(definitions, codeMode) : null
    const codemodeValidator = codemodeDef
      ? fromJsonSchema<Record<string, unknown>>(codemodeDef.inputSchema as Parameters<typeof fromJsonSchema>[0])['~standard']
      : null
    const executeCodemode = codeMode !== 'off' && codemodeDef
      ? createMontreeCodemodeExecutor({
          mode: codeMode,
          definitions,
          invokeValidated: (toolName, toolArgs) => invokeValidated(toolName, toolArgs, undefined),
        })
      : null
    const listedTools: Tool[] = codemodeDef
      ? [...tools, { ...codemodeDef, inputSchema: codemodeDef.inputSchema as Tool['inputSchema'] }]
      : tools

    server.setRequestHandler('tools/list', () => ({ tools: listedTools }))

    // Keep the existing order of document operations within each stdio connection.
    let tail: Promise<unknown> = Promise.resolve()
    server.setRequestHandler('tools/call', bindAcpContext((request, ctx) => {
      const { name, arguments: args = {} } = request.params
      const pending = tail.then(async () => {
        ctx.mcpReq.signal.throwIfAborted()
        let result: CallToolResult
        if (name === MONTREE_CODEMODE_TOOL_NAME && codemodeDef && codemodeValidator && executeCodemode) {
          const started = Date.now()
          const validated = await codemodeValidator.validate(args)
          if (validated.issues) {
            result = toolError(`工具参数无效：${validated.issues.map(issue => issue.message).join('；')}`)
          } else {
            try {
              result = await executeCodemode(String(validated.value.code), ctx.mcpReq.signal)
            } catch (error) {
              result = toolError(error instanceof Error ? error.message : 'Code mode 执行失败')
            }
          }
          logAcpDiagnostic('mcp.request', {
            server: label, method: 'tools/call', tool: MONTREE_CODEMODE_TOOL_NAME,
            durationMs: Date.now() - started, failed: Boolean(result.isError),
          })
        } else {
          result = await invokeValidated(name, args, ctx.mcpReq._meta)
        }
        return server.projectCallToolResult(result, undefined)
      })
      tail = pending.catch(() => undefined)
      return pending
    }))
    return server
  })
}
