import {
  McpConnectionHealth as BaseMcpConnectionHealth,
  McpDiscoveryTimeoutError,
} from '@yitom/acp-client'

export { McpDiscoveryTimeoutError }

/** 继承 SDK 健康监视器并保留宿主本地化发现超时文案。 */
export class McpConnectionHealth extends BaseMcpConnectionHealth {
  override waitForDiscovery(after: number, signal: AbortSignal, timeoutMs = 10_000): Promise<void> {
    return super.waitForDiscovery(after, signal, timeoutMs).catch((error) => {
      if (error instanceof McpDiscoveryTimeoutError) {
        throw new McpDiscoveryTimeoutError('未收到 Agent 重新发现 Montree 工具的请求，请重新连接 Agent')
      }
      throw error
    })
  }
}
