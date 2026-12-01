import {
  McpConnectionHealth as BaseMcpConnectionHealth,
  McpDiscoveryTimeoutError,
} from '@yitom/acp-client'
import type { McpToolUsage } from '../../../../contracts/agent-inspection'

export { McpDiscoveryTimeoutError }

/** 继承 SDK 健康监视器并保留宿主本地化发现超时文案。 */
export class McpConnectionHealth extends BaseMcpConnectionHealth {
  #toolUsage = new Map<string, McpToolUsage>()
  #listedTools = new Set<string>()
  #listedReadOnlyTools = new Set<string>()
  lastCatalogBytes: number | null = null

  recordCatalog(
    entries: readonly (string | { name: string; readOnly?: boolean })[],
    bytes: number,
  ): void {
    const listed = new Set<string>()
    const readOnly = new Set<string>()
    for (const entry of entries) {
      if (typeof entry === 'string') {
        listed.add(entry)
      } else if (entry && typeof entry.name === 'string') {
        listed.add(entry.name)
        if (entry.readOnly === true) readOnly.add(entry.name)
      }
    }
    this.#listedTools = listed
    this.#listedReadOnlyTools = readOnly
    this.lastCatalogBytes = bytes
  }

  hasListedTool(name: string): boolean {
    return this.hasDiscoveredClient && this.#listedTools.has(name)
  }

  hasListedReadOnlyTool(name: string): boolean {
    return this.hasDiscoveredClient && this.#listedReadOnlyTools.has(name)
  }

  recordToolCall(call: { tool?: string; origin: 'direct' | 'script'; durationMs: number; failed: boolean; outputTextBytes: number; outputLimited?: boolean }): void {
    const name = call.tool ?? '其他调用'
    const usage = this.#toolUsage.get(name) ?? {
      name, directCalls: 0, scriptCalls: 0, failures: 0, durationMs: 0, returnedTextBytes: 0, outputLimits: 0,
    }
    if (call.origin === 'script') usage.scriptCalls += 1
    else {
      usage.directCalls += 1
      usage.returnedTextBytes += call.outputTextBytes
    }
    usage.failures += Number(call.failed)
    usage.durationMs += call.durationMs
    usage.outputLimits += Number(call.outputLimited === true)
    this.#toolUsage.set(name, usage)
  }

  getToolUsage(): McpToolUsage[] {
    return [...this.#toolUsage.values()]
      .sort((a, b) => (b.directCalls + b.scriptCalls) - (a.directCalls + a.scriptCalls) || a.name.localeCompare(b.name))
      .map(usage => ({ ...usage }))
  }

  override waitForDiscovery(after: number, signal: AbortSignal, timeoutMs = 10_000): Promise<void> {
    return super.waitForDiscovery(after, signal, timeoutMs).catch((error) => {
      if (error instanceof McpDiscoveryTimeoutError) {
        throw new McpDiscoveryTimeoutError('未收到 Agent 重新发现 Montree 工具的请求，请重新连接 Agent')
      }
      throw error
    })
  }
}
