import { createServer, type Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unlinkSync } from 'node:fs'
import { isJSONRPCResultResponse, type JSONRPCMessage } from '@modelcontextprotocol/server'
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { bindAcpContext, currentAcpContext, type AcpContext } from '../acp-context'
import { acpState } from '../acp-state'
import { createScopedToolServer, stopMontreeMcpServer, type MontreeMcpServerHandle, type MontreeMcpToolContext } from './montree-mcp-server'
import { logAcpDiagnostic } from './diagnostics'
import { McpConnectionHealth } from './connection-health'

const states = new WeakMap<AcpContext, Map<string, Promise<MontreeMcpServerHandle>>>()
const MAX_AUTH_BYTES = 1024
const MAX_MCP_BYTES = 256 * 1024

interface CatalogToolEntry {
  name: string
  readOnly: boolean
}

class WindowStdioTransport extends StdioServerTransport {
  constructor(private socket: Socket, private onCatalogSent: (entries: CatalogToolEntry[], bytes: number) => void) {
    super(socket, socket, { maxBufferSize: MAX_MCP_BYTES })
  }

  override async send(message: JSONRPCMessage): Promise<void> {
    await super.send(message)
    if (!this.socket.destroyed && isJSONRPCResultResponse(message) && Array.isArray(message.result.tools)) {
      const entries: CatalogToolEntry[] = message.result.tools.map((tool: { name: string; annotations?: { readOnlyHint?: boolean } }) => ({
        name: tool.name,
        readOnly: tool.annotations?.readOnlyHint === true,
      }))
      this.onCatalogSent(entries, Buffer.byteLength(JSON.stringify(message.result)))
    }
  }

  override async close(): Promise<void> {
    await super.close()
    this.socket.destroy()
  }
}

export function startWindowMcpServer(context: MontreeMcpToolContext, scope: 'full' | 'toc' = 'full'): Promise<MontreeMcpServerHandle> {
  const owner = currentAcpContext()
  if (owner.closed) return Promise.reject(new Error('Agent 所属窗口已关闭'))
  let state = states.get(owner)
  if (!state) { state = new Map(); states.set(owner, state) }
  const existing = state.get(scope)
  if (existing) return existing
  const pending = serve(context, scope)
  state.set(scope, pending)
  void pending.catch(() => {
    logAcpDiagnostic('mcp.server.start.failed', { server: scope === 'toc' ? 'montree-toc' : 'montree' })
    if (state.get(scope) === pending) state.delete(scope)
  })
  return pending
}

async function serve(context: MontreeMcpToolContext, scope: 'full' | 'toc'): Promise<MontreeMcpServerHandle> {
  const owner = currentAcpContext()
  const label = scope === 'toc' ? 'montree-toc' : 'montree'
  const nonce = randomBytes(16).toString('hex')
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\montree-${nonce}` : join(tmpdir(), `montree-${nonce}.sock`)
  const token = randomBytes(24).toString('hex')
  const health = new McpConnectionHealth()
  const { factory, toolCount, notifyToolListChanged } = createScopedToolServer(
    label,
    context,
    owner.purpose === 'translation' ? 'translation' : scope,
    {
      getCodeMode: () => acpState.mcpCodeMode,
      getDocumentProfile: () => acpState.mcpDocumentProfile,
      getGenerativeUiEnabled: () => acpState.generativeUiEnabled,
      health,
      onPresentResult: scope === 'full'
        ? (json, toolCallId) => acpState.presentResultCache.recordAndCompact(json, toolCallId)
        : undefined,
    },
  )
  const sockets = new Set<Socket>()
  const server = createServer(bindAcpContext((socket) => {
    sockets.add(socket)
    let authenticated = false
    let credentials = Buffer.alloc(0)
    socket.setTimeout(5000, () => socket.destroy())
    socket.on('error', bindAcpContext(() => logAcpDiagnostic('mcp.pipe.error', { server: label })))
    socket.once('close', bindAcpContext(() => {
      sockets.delete(socket)
      health.closed(socket)
      logAcpDiagnostic('mcp.client.closed', { server: label, authenticated })
    }))
    const authenticate = bindAcpContext((chunk: Buffer) => {
      const newline = chunk.indexOf(0x0a)
      const bytes = newline === -1 ? chunk : chunk.subarray(0, newline)
      if (owner.closed || credentials.length + bytes.length > MAX_AUTH_BYTES) { socket.destroy(); return }
      credentials = Buffer.concat([credentials, bytes])
      if (newline === -1) return
      try {
        if (JSON.parse(credentials.toString('utf8'))?.token !== token) {
          logAcpDiagnostic('mcp.auth.rejected', { server: label })
          socket.destroy()
          return
        }
        authenticated = true
        credentials = Buffer.alloc(0)
        socket.pause()
        socket.off('data', authenticate)
        socket.setTimeout(0)
        socket.write('{"ready":true}\n')
        // The first MCP request may arrive in the same chunk as the pipe credentials.
        if (newline + 1 < chunk.length) socket.unshift(chunk.subarray(newline + 1))
        serveStdio(factory, {
          transport: new WindowStdioTransport(socket, bindAcpContext((entries, bytes) => {
            health.discovered(socket)
            health.recordCatalog(entries, bytes)
            logAcpDiagnostic('mcp.request', { server: label, method: 'tools/list', toolCount: entries.length, catalogBytes: bytes, failed: false })
          })),
          onerror: bindAcpContext(() => logAcpDiagnostic('mcp.pipe.error', { server: label })),
        })
        logAcpDiagnostic('mcp.client.connected', { server: label, transport: 'stdio' })
        socket.resume()
      } catch { socket.destroy() }
    })
    socket.on('data', authenticate)
  }))
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(endpoint, () => { server.off('error', reject); resolve() }) })
  server.on('error', bindAcpContext(() => logAcpDiagnostic('mcp.server.error', { server: label })))
  logAcpDiagnostic('mcp.server.started', { server: label, transport: 'stdio', toolCount })
  let closed = false
  const handle: MontreeMcpServerHandle = {
    health,
    notifyToolListChanged,
    url: endpoint,
    authToken: token,
    close: async () => {
      if (closed) return
      closed = true
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      if (process.platform !== 'win32') { try { unlinkSync(endpoint) } catch { /* net already removed it */ } }
      logAcpDiagnostic('mcp.server.closed', { server: label })
    },
  }
  if (owner.closed) { await handle.close(); throw new Error('Agent 所属窗口已关闭') }
  return handle
}

export async function stopWindowMcpServers(): Promise<void> {
  await stopMontreeMcpServer() // Legacy HTTP endpoints are only used by diagnostic/E2E hooks.
  const state = states.get(currentAcpContext())
  if (!state) return
  const results = await Promise.allSettled(state.values())
  await Promise.all(results.map((result) => result.status === 'fulfilled' ? result.value.close() : undefined))
  states.delete(currentAcpContext())
}
