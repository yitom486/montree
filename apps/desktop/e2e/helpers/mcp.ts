import { CLIENT_CAPABILITIES_META_KEY, PROTOCOL_VERSION_META_KEY } from '@modelcontextprotocol/client'

const revision = '2026-07-28'

export function postMcp(
  endpoint: { url: string; authToken: string },
  method: string,
  params: Record<string, unknown> = {},
) {
  const headers = new Headers({
    Authorization: `Bearer ${endpoint.authToken}`,
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
    'MCP-Protocol-Version': revision,
    'Mcp-Method': method,
  })
  if (method === 'tools/call' && typeof params.name === 'string') headers.set('Mcp-Name', params.name)
  return fetch(endpoint.url, {
    method: 'POST', headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {
      ...params, _meta: { ...(params._meta as object | undefined), [PROTOCOL_VERSION_META_KEY]: revision, [CLIENT_CAPABILITIES_META_KEY]: {} },
    } }),
  })
}
