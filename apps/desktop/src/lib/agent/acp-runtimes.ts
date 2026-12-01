import {
  BUILTIN_ACP_RUNTIMES as CONTRACT_ACP_RUNTIMES,
  type AcpRuntimeInfo,
} from '@yitom/contracts'

export type AcpSupportTier = 'tier1-verified' | 'tier2-contract' | 'experimental'

export type MontreeAcpRuntimeView = AcpRuntimeInfo & {
  supportTier?: AcpSupportTier
  verifiedVersions?: readonly string[]
}

export const ANTIGRAVITY_RUNTIME_ID = 'antigravity-cli'

export const ANTIGRAVITY_RUNTIME_INFO: AcpRuntimeInfo = {
  id: ANTIGRAVITY_RUNTIME_ID,
  name: 'Antigravity',
  description: '启动 Google Antigravity CLI 原生 agy acp 服务',
  authHint: '复用 Antigravity CLI 本地登录态；未登录请先在终端运行 agy acp --login 后重试',
  command: 'agy',
  args: ['acp'],
  requiredEnvKeys: [],
}

/** 将旧版桥接运行时 ID `'agy'` 透明归一化为原生 `'antigravity-cli'`。 */
export function normalizeAcpRuntimeId(runtimeId: string | null | undefined): string {
  const trimmed = runtimeId?.trim() ?? ''
  return trimmed === 'agy' ? ANTIGRAVITY_RUNTIME_ID : trimmed
}

/**
 * Montree 桌面端内置 ACP 运行时清单（8 项）：
 * 使用官方原生 Antigravity（`antigravity-cli` → `agy acp`）替换旧版 `agy` 桥接。
 */
export const MONTREE_ACP_RUNTIMES: readonly AcpRuntimeInfo[] = [
  ...CONTRACT_ACP_RUNTIMES.filter((rt) => rt.id !== 'agy'),
  ANTIGRAVITY_RUNTIME_INFO,
]

export function findMontreeAcpRuntime(runtimeId: string): AcpRuntimeInfo | undefined {
  const normalized = normalizeAcpRuntimeId(runtimeId)
  return MONTREE_ACP_RUNTIMES.find((rt) => rt.id === normalized)
}

function isSupportTier(value: unknown): value is AcpSupportTier {
  return value === 'tier1-verified' || value === 'tier2-contract' || value === 'experimental'
}

/** 仅按规范化 ID 把 SDK 返回的 supportTier / verifiedVersions 合入桌面端的 8 个内置运行时。 */
export function mergeAcpRuntimeMetadata(
  baseRuntimes: readonly AcpRuntimeInfo[],
  liveRuntimes?: readonly AcpRuntimeInfo[] | null,
): MontreeAcpRuntimeView[] {
  const metadataById = new Map<string, { supportTier?: AcpSupportTier; verifiedVersions?: readonly string[] }>()
  for (const item of liveRuntimes ?? []) {
    const raw = item as MontreeAcpRuntimeView & { id?: string }
    const normalizedId = normalizeAcpRuntimeId(raw.id)
    if (!normalizedId) continue
    // Preserve native antigravity-cli entry over legacy 'agy' bridge if both are present.
    if (metadataById.has(normalizedId) && raw.id === 'agy') continue
    const supportTier = isSupportTier(raw.supportTier) ? raw.supportTier : undefined
    const verifiedVersions = Array.isArray(raw.verifiedVersions)
      ? raw.verifiedVersions.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : undefined
    metadataById.set(normalizedId, {
      ...(supportTier ? { supportTier } : {}),
      ...(verifiedVersions && verifiedVersions.length > 0 ? { verifiedVersions } : {}),
    })
  }
  return baseRuntimes.map((runtime) => {
    const meta = metadataById.get(normalizeAcpRuntimeId(runtime.id))
    return meta ? { ...runtime, ...meta } : { ...runtime }
  })
}

export function formatAcpSupportTierLabel(tier?: AcpSupportTier): string | null {
  if (tier === 'tier1-verified') return '已验证'
  if (tier === 'experimental') return '实验'
  return null
}

export function formatAcpRuntimeTitle(runtime: MontreeAcpRuntimeView): string {
  const versions = runtime.verifiedVersions?.filter(Boolean) ?? []
  if (versions.length === 0) return runtime.description
  return `${runtime.description}（已验证版本：${versions.join(', ')}）`
}
