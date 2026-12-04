import { randomUUID } from 'node:crypto'
import { shell } from 'electron'
import { RequestError, type CreateElicitationRequest } from '@agentclientprotocol/sdk'
import { err, ok, type AppError, type Result } from '@montree/contracts'
import {
  validateElicitationContent,
  validateElicitationSchema,
  validateElicitationUrl,
  type ElicitationEvent,
  type ElicitationReply,
  type ElicitationRequest,
  type ElicitationResponse,
  type ElicitationSchema,
} from '../../../contracts/acp-elicitation'
import { currentAcpContext, type AcpContext } from './acp-context'

interface Pending { request: ElicitationRequest; finish: (response: ElicitationResponse) => void }
interface State { emit?: (event: ElicitationEvent) => void; pending: Map<string, Pending> }
const states = new WeakMap<AcpContext, State>()
function state(): State {
  const context = currentAcpContext()
  let value = states.get(context)
  if (!value) { value = { pending: new Map() }; states.set(context, value) }
  return value
}
export function setElicitationBridge(emit: (event: ElicitationEvent) => void): void { state().emit = emit }
export function cancelElicitations(sessionId?: string): void {
  for (const pending of state().pending.values()) {
    if (!sessionId || pending.request.sessionId === sessionId) pending.finish({ action: 'cancel' })
  }
}

export async function requestElicitation(params: CreateElicitationRequest, signal: AbortSignal): Promise<ElicitationResponse> {
  if (params.mode !== 'form' && params.mode !== 'url') {
    throw RequestError.invalidParams(undefined, 'Montree 仅支持 form 或 url elicitation')
  }
  const scopeFields = {
    ...('sessionId' in params && typeof params.sessionId === 'string' ? { sessionId: params.sessionId } : {}),
    ...('toolCallId' in params && typeof params.toolCallId === 'string' ? { toolCallId: params.toolCallId } : {}),
    ...('requestId' in params ? { parentRequestId: params.requestId as string | number } : {}),
  }

  let request: ElicitationRequest
  if (params.mode === 'url') {
    const elicitationId = typeof params.elicitationId === 'string' ? params.elicitationId.trim() : ''
    if (!elicitationId || elicitationId.length > 256) {
      throw RequestError.invalidParams(undefined, 'URL elicitation 缺少有效的 elicitationId')
    }
    const url = typeof params.url === 'string' ? params.url : ''
    const invalidUrl = validateElicitationUrl(url)
    if (invalidUrl) {
      throw RequestError.invalidParams(undefined, invalidUrl)
    }
    request = {
      id: randomUUID(),
      mode: 'url',
      elicitationId,
      url,
      message: params.message,
      ...scopeFields,
    }
  } else {
    const rawParams = params as { requestedSchema?: unknown }
    const schema = rawParams.requestedSchema as ElicitationSchema
    let invalid: string | undefined
    try { invalid = validateElicitationSchema(schema) } catch { invalid = '表单结构无效' }
    if (invalid) throw RequestError.invalidParams(undefined, invalid)
    request = {
      id: randomUUID(),
      mode: 'form',
      message: params.message,
      schema,
      ...scopeFields,
    }
  }

  const owner = state()
  if (!owner.emit || signal.aborted || currentAcpContext().closed) return { action: 'cancel' }
  if (owner.pending.size >= 20) throw new RequestError(-32000, '待回答的提问过多')

  return new Promise(resolve => {
    const abort = () => finish({ action: 'cancel' })
    const finish = (response: ElicitationResponse) => {
      if (!owner.pending.delete(request.id)) return
      signal.removeEventListener('abort', abort)
      try { owner.emit?.({ kind: 'closed', id: request.id }) } catch { /* Renderer already closed. */ }
      resolve(response)
    }
    owner.pending.set(request.id, { request, finish })
    signal.addEventListener('abort', abort, { once: true })
    try { owner.emit!({ kind: 'request', request }) } catch { finish({ action: 'cancel' }) }
  })
}

export function respondElicitation(reply: ElicitationReply): Result<void, AppError> {
  const pending = typeof reply?.id === 'string' ? state().pending.get(reply.id) : undefined
  if (!pending) return err({ code: 'CANCELLED', message: '该提问已结束' })
  const response = reply.response
  if (!response || !['accept', 'decline', 'cancel'].includes(response.action)) return err({ code: 'ACP_PROTOCOL_ERROR', message: '提问响应无效' })
  if (pending.request.mode === 'url') {
    pending.finish(response.action === 'accept' ? { action: 'accept' } : response)
    return ok(undefined)
  }
  if (response.action === 'accept') {
    let invalid: string | undefined
    try { invalid = validateElicitationContent(pending.request.schema, response.content) } catch { invalid = '答案格式无效' }
    if (invalid) return err({ code: 'ACP_PROTOCOL_ERROR', message: invalid })
  }
  pending.finish(response)
  return ok(undefined)
}

export function completeElicitation(elicitationId: string): boolean {
  const id = typeof elicitationId === 'string' ? elicitationId.trim() : ''
  if (!id) return false
  const owner = state()
  let settled = false
  for (const pending of owner.pending.values()) {
    if (pending.request.mode === 'url' && pending.request.elicitationId === id) {
      pending.finish({ action: 'accept' })
      settled = true
    }
  }
  try {
    owner.emit?.({ kind: 'completed', elicitationId: id })
  } catch {
    // Renderer already closed.
  }
  return settled
}

export async function openElicitationUrl(id: string): Promise<Result<void, AppError>> {
  const pending = typeof id === 'string' ? state().pending.get(id) : undefined
  if (!pending || pending.request.mode !== 'url') {
    return err({ code: 'CANCELLED', message: '该链接请求已结束或无效' })
  }
  const invalidUrl = validateElicitationUrl(pending.request.url)
  if (invalidUrl) {
    return err({ code: 'ACP_PROTOCOL_ERROR', message: invalidUrl })
  }
  try {
    await shell.openExternal(pending.request.url)
    return ok(undefined)
  } catch (error) {
    return err({
      code: 'UNKNOWN',
      message: error instanceof Error ? error.message : '无法在系统浏览器中打开链接',
    })
  }
}
