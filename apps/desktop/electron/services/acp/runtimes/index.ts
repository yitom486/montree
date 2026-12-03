/**
 * ACP 运行时适配器矩阵（Montree 宿主适配层）。
 *
 * 底层运行时插件由 `@yitom/acp-client` v0.2+ 六边形插件体系提供；
 * 本文件将 `AcpRuntimePlugin` 桥接为 Montree 桌面端既有接口（适配 `@yitom/contracts` 的
 * `CodexAuthPreflight` 契约，并保留本地 DeepSeek 覆盖）。
 */
import type { AcpAuthMethod, AcpProxySettings, CodexAuthPreflight } from '@yitom/contracts'
import {
  emptyAcpAuthPreflight,
  type AcpAgentCapabilities,
  type AcpAgentQuota,
  type AcpAuthPreflight,
  type AcpRuntimePlugin,
  type AppResourcePrep,
} from '@yitom/acp-client'
import {
  getRuntimePlugin,
  type AgentTransportPort,
  type RuntimeDialectCapability,
  type RuntimeQuotaProbeOptions,
} from '@yitom/acp-client/plugin'
import { codexAdapter as localCodexAdapter } from './codex'
import { resolveAgySpawnCommand } from './agy'
import { deepseekAdapter as localDeepseekAdapter } from './deepseek'

export interface GenericRuntimeAdapter {
  id: string
  beforeSpawn?: () => Promise<void>
  onColdStart?: () => Promise<void>
  probeAuth: () => CodexAuthPreflight
  probeQuota?: (options?: RuntimeQuotaProbeOptions) => Promise<AcpAgentQuota | null>
  capabilities?: Partial<AcpAgentCapabilities>
  resolveSpawnCommand?: () => { command: string; args: string[] } | null
  resolveSpawnBlocker?: () => string | null | undefined
  getSpawnEnv?: (proxySettings?: Partial<AcpProxySettings>) => {
    env: NodeJS.ProcessEnv
    envRemove: string[]
  }
  prepareAppResources?: (input: {
    directory: string
    workspaceRoot: string
    command?: string
    env?: NodeJS.ProcessEnv
  }) => Promise<AppResourcePrep>
  appResourceSessionMeta?: (directory: string) => Record<string, unknown> | undefined
  supportedBridgeVersions?: string[]
  orderAuthMethods?: (methods: AcpAuthMethod[]) => AcpAuthMethod[]
  canSkipInteractiveAuth?: (methodId: string, force?: boolean) => boolean
  tryDirectSessionFirst?: boolean
  dialect?: RuntimeDialectCapability
  transport?: AgentTransportPort
}

export type AcpRuntimeAdapter = GenericRuntimeAdapter & {
  getCustomProvider?: AcpRuntimePlugin['getCustomProvider']
}

function toLegacyPreflight(preflight: AcpAuthPreflight): CodexAuthPreflight {
  return {
    codexHome: preflight.homeDir,
    hasCodexHome: preflight.hasHomeDir,
    hasAuthFile: preflight.hasAuthFile,
    hasApiKeyEnv: preflight.hasApiKeyEnv,
    looksLoggedIn: preflight.looksLoggedIn,
  }
}

function fromRuntimePlugin(plugin: AcpRuntimePlugin): AcpRuntimeAdapter {
  return {
    id: plugin.id,
    beforeSpawn: plugin.spawn?.beforeSpawn,
    onColdStart: plugin.spawn?.onColdStart,
    probeAuth: () => toLegacyPreflight(plugin.auth?.probeAuth?.() ?? emptyAcpAuthPreflight()),
    probeQuota: plugin.quota ? (opts) => plugin.quota!.probeQuota(opts) : undefined,
    capabilities: plugin.capabilities,
    resolveSpawnCommand: plugin.spawn?.resolveCommand,
    resolveSpawnBlocker: plugin.spawn?.resolveBlocker,
    getSpawnEnv: plugin.spawn?.getSpawnEnv
      ? (proxy) => {
          const out = plugin.spawn!.getSpawnEnv!(proxy)
          return { env: out.env as NodeJS.ProcessEnv, envRemove: out.envRemove }
        }
      : undefined,
    prepareAppResources: plugin.resources?.prepareOverlay
      ? (input) => plugin.resources!.prepareOverlay!(input)
      : undefined,
    appResourceSessionMeta: plugin.resources?.sessionMeta,
    supportedBridgeVersions: plugin.resources?.supportedBridgeVersions
      ? [...plugin.resources.supportedBridgeVersions]
      : undefined,
    orderAuthMethods: plugin.auth?.orderAuthMethods,
    canSkipInteractiveAuth: plugin.auth?.canSkipInteractiveAuth,
    tryDirectSessionFirst: plugin.auth?.tryDirectSessionFirst,
    dialect: plugin.dialect,
    transport: plugin.transport,
    getCustomProvider: plugin.getCustomProvider,
  }
}

function withCodexCustomProvider(plugin: AcpRuntimePlugin): AcpRuntimeAdapter {
  return {
    ...fromRuntimePlugin(plugin),
    async getCustomProvider() {
      const local = await localCodexAdapter.getCustomProvider()
      return local.provider ? local : await plugin.getCustomProvider?.() ?? local
    },
  }
}

const codexAdapter: AcpRuntimeAdapter = withCodexCustomProvider(getRuntimePlugin('codex-acp'))
const codexNativeAdapter: AcpRuntimeAdapter = withCodexCustomProvider(getRuntimePlugin('codex-native'))

const antigravityCliAdapter: AcpRuntimeAdapter = {
  ...fromRuntimePlugin(getRuntimePlugin('antigravity-cli')),
  resolveSpawnCommand: () => resolveAgySpawnCommand(),
}

const baseDeepseekAdapter: AcpRuntimeAdapter = fromRuntimePlugin(getRuntimePlugin('deepseek'))

/** DeepSeek: merge host credential-aware overrides over the SDK baseline. */
const deepseekAdapter: AcpRuntimeAdapter = {
  ...baseDeepseekAdapter,
  ...localDeepseekAdapter,
}

/** Resolve host-owned overrides (Codex and DeepSeek credentials, Antigravity CLI path probing); all other ids delegate to the SDK plugin registry. */
export function getAcpRuntimeAdapter(runtimeId: string): AcpRuntimeAdapter {
  const normalized = runtimeId?.trim() ?? ''
  if (normalized === 'codex-acp') return codexAdapter
  if (normalized === 'codex-native') return codexNativeAdapter
  if (normalized === 'deepseek') return deepseekAdapter
  if (normalized === 'antigravity-cli' || normalized === 'agy') return antigravityCliAdapter
  return fromRuntimePlugin(getRuntimePlugin(normalized))
}

export {
  buildDeepseekMissingKeyMessage,
  hasDeepseekHarnessCredentials,
  resolveDeepseekHarnessHome,
  resolveDeepseekSpawnBlocker,
  resolveDeepseekSpawnCommand,
} from './deepseek'

export * from './codex'
export * from './agy'
