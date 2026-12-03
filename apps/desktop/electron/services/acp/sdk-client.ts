import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type {
  AgentRequestMethod,
  AgentRequestParamsByMethod,
  AgentRequestResponsesByMethod,
  ClientApp,
  ClientContext,
} from '@agentclientprotocol/sdk'
import type { AgentRpcEndpoint } from '@yitom/acp-client/plugin'
import {
  ACP_PROMPT_IDLE_TIMEOUT_MS,
  ACP_PROMPT_MAX_DURATION_MS,
  ACP_SDK_REQUEST_TIMEOUT_MS,
  SdkRequestTimeoutError,
  connectSdkClient as connect,
  createSdkRequestActivityController,
  createSdkStreamHandle,
  sdkRequest as request,
  sdkRequestWithActivity as requestWithActivity,
  type SdkRequestActivityController,
  type SdkRequestActivityOptions,
  type SdkRequestTimeoutKind,
  type SdkStreamHandle,
} from '@yitom/acp-client/internal'
import { logAcpDiagnostic } from './mcp/diagnostics'

export {
  ACP_PROMPT_IDLE_TIMEOUT_MS,
  ACP_PROMPT_MAX_DURATION_MS,
  ACP_SDK_REQUEST_TIMEOUT_MS,
  SdkRequestTimeoutError,
  createSdkRequestActivityController,
  createSdkStreamHandle,
}
export type {
  SdkRequestActivityController,
  SdkRequestActivityOptions,
  SdkRequestTimeoutKind,
  SdkStreamHandle,
}

/** Transport ownership, client identity and teardown live in the headless SDK. */
export function connectSdkClient(child: ChildProcessWithoutNullStreams, configure: (app: ClientApp) => void, runtimeId?: string) {
  return connect(child, configure, runtimeId)
}

function logRequestFailed(method: string, error: unknown): void {
  const message = error instanceof Error ? error.message : ''
  const code = typeof (error as { code?: unknown })?.code === 'number' ? (error as { code: number }).code : undefined
  logAcpDiagnostic('acp.request.failed', {
    method,
    code,
    timedOut: error instanceof SdkRequestTimeoutError || message.startsWith('请求超时'),
    authRequired: /authentication required/i.test(message),
    pathFailure: /cwd|directory|path|ENOENT/i.test(message),
  })
}

export type AcpAgentHandle = ClientContext | AgentRpcEndpoint

function isAgentRpcEndpoint(agent: AcpAgentHandle): agent is AgentRpcEndpoint {
  return (
    typeof (agent as AgentRpcEndpoint)?.requestWithActivity === 'function' &&
    typeof (agent as AgentRpcEndpoint)?.closeSessions === 'function'
  )
}

export function sdkRequest<Method extends AgentRequestMethod>(agent: AcpAgentHandle, method: Method, params: AgentRequestParamsByMethod[Method], timeoutMs?: number): Promise<AgentRequestResponsesByMethod[Method]>
export function sdkRequest<Response, Params>(agent: AcpAgentHandle, method: string, params: Params, timeoutMs?: number): Promise<Response>
/** Preserve product diagnostics; request timeout and cancellation are owned by the SDK. */
export async function sdkRequest<Response, Params>(agent: AcpAgentHandle, method: string, params: Params, timeoutMs?: number): Promise<Response> {
  try {
    if (isAgentRpcEndpoint(agent)) {
      return await agent.request<Response>(method, params, timeoutMs !== undefined ? { timeoutMs } : undefined)
    }
    return await request<Response, Params>(agent, method, params, timeoutMs)
  } catch (error) {
    logRequestFailed(method, error)
    throw error
  }
}

export function sdkRequestWithActivity<Method extends AgentRequestMethod>(agent: AcpAgentHandle, method: Method, params: AgentRequestParamsByMethod[Method], options?: SdkRequestActivityOptions): Promise<AgentRequestResponsesByMethod[Method]>
export function sdkRequestWithActivity<Response, Params>(agent: AcpAgentHandle, method: string, params: Params, options?: SdkRequestActivityOptions): Promise<Response>
/** Activity-resetting request wrapper for long-running prompt turns with approval pause support. */
export async function sdkRequestWithActivity<Response, Params>(agent: AcpAgentHandle, method: string, params: Params, options?: SdkRequestActivityOptions): Promise<Response> {
  try {
    if (isAgentRpcEndpoint(agent)) {
      return await agent.requestWithActivity<Response>(method, params, options)
    }
    return await requestWithActivity<Response, Params>(agent, method, params, options)
  } catch (error) {
    logRequestFailed(method, error)
    throw error
  }
}
