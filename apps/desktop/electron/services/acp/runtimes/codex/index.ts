import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CodexAuthPreflight } from '@yitom/contracts'
import {
  emptyAcpAuthPreflight as sdkEmptyAcpAuthPreflight,
  type AcpAuthPreflight,
} from '@yitom/acp-client'
import {
  buildCustomProviderConfigToml,
  buildCustomProviderSpawnEnv,
  isCodexPreflightRuntime,
  resolveCodexHome,
} from '@yitom/acp-client/internal'
import { getRuntimePlugin } from '@yitom/acp-client/plugin'
import { mergeCodexConfigToml } from '../../native-binding'
import {
  getAcpProviderCodexHome,
  readStoredAcpProvider,
  type StoredAcpProvider,
} from './codex-provider'

export { isCodexPreflightRuntime, resolveCodexHome }
export * from './codex-provider'

function toLegacyPreflight(p: AcpAuthPreflight): CodexAuthPreflight {
  return {
    codexHome: p.homeDir,
    hasCodexHome: p.hasHomeDir,
    hasAuthFile: p.hasAuthFile,
    hasApiKeyEnv: p.hasApiKeyEnv,
    looksLoggedIn: p.looksLoggedIn,
  }
}

export function emptyAcpAuthPreflight(): CodexAuthPreflight {
  return toLegacyPreflight(sdkEmptyAcpAuthPreflight())
}

export function probeCodexAuth(): CodexAuthPreflight {
  return toLegacyPreflight(getRuntimePlugin('codex-acp').auth?.probeAuth?.() ?? sdkEmptyAcpAuthPreflight())
}

export async function provisionCustomProviderCodexHome(
  provider: StoredAcpProvider,
  codexHome: string,
): Promise<boolean> {
  try {
    await mkdir(codexHome, { recursive: true })
    // 手术式合并而非整文件覆写：隔离目录里可能已有用户规则
    // （如 developer_instructions），只替换本应用管理的供应商键。
    let existing: string | null = null
    try {
      existing = await readFile(join(codexHome, 'config.toml'), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    await writeFile(
      join(codexHome, 'config.toml'),
      mergeCodexConfigToml(existing, buildCustomProviderConfigToml(provider)),
      'utf8',
    )
    return true
  } catch (error) {
    console.error('[acp] 自定义供应商 config.toml 写入失败，回落本机登录', error)
    return false
  }
}

export interface CodexRuntimeAdapter {
  id: 'codex-acp'
  probeAuth: () => CodexAuthPreflight
  getCustomProvider: () => Promise<{
    provider: StoredAcpProvider | null
    customEnv: NodeJS.ProcessEnv
    isCustom: boolean
  }>
}

export const codexAdapter: CodexRuntimeAdapter = {
  id: 'codex-acp',
  probeAuth: () => {
    return probeCodexAuth()
  },
  getCustomProvider: async () => {
    const provider = await readStoredAcpProvider()
    const codexHome = getAcpProviderCodexHome()
    const isCustom =
      provider !== null && (await provisionCustomProviderCodexHome(provider, codexHome))

    const customEnv =
      isCustom && provider
        ? buildCustomProviderSpawnEnv(provider, provider.apiKey, codexHome)
        : {}

    return {
      provider,
      customEnv,
      isCustom,
    }
  },
}
