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
export const CODEX_NATIVE_RUNTIME_ID = 'codex-native'
export const CLAUDE_NATIVE_RUNTIME_ID = 'claude-native'

export const ANTIGRAVITY_RUNTIME_INFO: AcpRuntimeInfo = {
  id: ANTIGRAVITY_RUNTIME_ID,
  name: 'Antigravity',
  description: '启动 Google Antigravity CLI 原生 agy acp 服务',
  authHint: '复用 Antigravity CLI 本地登录态；未登录请先在终端运行 agy acp --login 后重试',
  command: 'agy',
  args: ['acp'],
  requiredEnvKeys: [],
}

export const CODEX_NATIVE_RUNTIME_INFO: AcpRuntimeInfo = {
  id: CODEX_NATIVE_RUNTIME_ID,
  name: 'Codex 原生',
  description: '直连本机 OpenAI Codex CLI 的原生 codex app-server 协议（零 bunx / 零桥接包）',
  authHint: '复用本机 ~/.codex 登录（auth.json 或 OPENAI_API_KEY / CODEX_API_KEY）；未登录先跑 codex login',
  command: 'codex',
  args: ['app-server'],
  requiredEnvKeys: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
}

export const CLAUDE_NATIVE_RUNTIME_INFO: AcpRuntimeInfo = {
  id: CLAUDE_NATIVE_RUNTIME_ID,
  name: 'Claude 原生',
  description: '直连本机 Claude Code CLI 原生 stream-json 双向控制协议（零 bunx / 零桥接包）',
  authHint: '复用本机 Claude Code 登录（~/.claude.json / ~/.claude/.credentials.json 或 ANTHROPIC_API_KEY）；未登录先跑 claude login',
  command: 'claude',
  args: [
    '--output-format',
    'stream-json',
    '--input-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-prompt-tool',
    'stdio',
  ],
  requiredEnvKeys: ['ANTHROPIC_API_KEY'],
}

/** 将旧版桥接运行时 ID `'agy'` 透明归一化为原生 `'antigravity-cli'`。 */
export function normalizeAcpRuntimeId(runtimeId: string | null | undefined): string {
  const trimmed = runtimeId?.trim() ?? ''
  return trimmed === 'agy' ? ANTIGRAVITY_RUNTIME_ID : trimmed
}

/** 判断运行时是否属于 Codex 家族（ACP 桥接或原生 `codex app-server`）。 */
export function isCodexRuntimeId(runtimeId: string | null | undefined): boolean {
  const normalized = normalizeAcpRuntimeId(runtimeId)
  return normalized === 'codex-acp' || normalized === CODEX_NATIVE_RUNTIME_ID
}

/**
 * Montree 桌面端内置 ACP 运行时清单（10 项）：
 * 保留既有默认 `codex-acp`，补入原生传输 `codex-native` / `claude-native`，
 * 并以官方原生 Antigravity（`antigravity-cli` → `agy acp`）替换旧版 `agy` 桥接。
 */
export const MONTREE_ACP_RUNTIMES: readonly AcpRuntimeInfo[] = CONTRACT_ACP_RUNTIMES.flatMap(
  (rt): AcpRuntimeInfo[] => {
    if (rt.id === 'agy') return [ANTIGRAVITY_RUNTIME_INFO]
    if (rt.id === 'codex-acp') return [rt, CODEX_NATIVE_RUNTIME_INFO]
    if (rt.id === 'claude') return [rt, CLAUDE_NATIVE_RUNTIME_INFO]
    return [rt]
  },
)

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
