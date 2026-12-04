import {
  BUILTIN_ACP_RUNTIMES as CONTRACT_ACP_RUNTIMES,
  type AcpRuntimeInfo,
} from '@yitom/contracts'
import type {
  AcpRuntimeAvailability,
  AcpRuntimeDiscoveryEntry,
  AcpRuntimeDiscoverySnapshot,
  AcpRuntimeLaunchKind,
} from '../../../contracts/acp'

export type AcpSupportTier = 'tier1-verified' | 'tier2-contract' | 'experimental'

export type MontreeAcpRuntimeView = AcpRuntimeInfo & {
  supportTier?: AcpSupportTier
  verifiedVersions?: readonly string[]
  launchKind?: AcpRuntimeLaunchKind
  availability?: AcpRuntimeAvailability
  installed?: boolean
  commandPath?: string
  sdkInstalled?: boolean
  looksLoggedIn?: boolean
  blocker?: string
}

export const CODEX_ACP_RUNTIME_ID = 'codex-acp'
export const ANTIGRAVITY_RUNTIME_ID = 'antigravity-cli'
export const CODEX_NATIVE_RUNTIME_ID = 'codex-native'
export const CLAUDE_SDK_RUNTIME_ID = 'claude-sdk'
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
  name: 'ChatGPT 原生',
  description: '直连本机 OpenAI Codex CLI 原生 codex app-server 协议（零 bunx / 零桥接包）',
  authHint: '复用本机 ~/.codex 登录（auth.json 或 OPENAI_API_KEY / CODEX_API_KEY）；未登录先跑 codex login',
  command: 'codex',
  args: ['app-server'],
  requiredEnvKeys: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
}

export const CLAUDE_SDK_RUNTIME_INFO: AcpRuntimeInfo = {
  id: CLAUDE_SDK_RUNTIME_ID,
  name: 'Claude',
  description: '通过官方 Claude Agent SDK 驱动本机 Claude Code CLI（零 npx / 零 ACP 桥接）',
  authHint: '复用本机 Claude Code 登录（~/.claude.json / ~/.claude/.credentials.json 或 ANTHROPIC_API_KEY）；未登录先跑 claude login',
  command: 'claude',
  args: [],
  requiredEnvKeys: ['ANTHROPIC_API_KEY'],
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

/**
 * 将历史或旧版运行时 ID 透明归一化为当前主目录标准 ID：
 * - `'agy'` → `'antigravity-cli'`
 * - `'claude'` / `'claude-native'` → `'claude-sdk'`
 */
export function normalizeAcpRuntimeId(runtimeId: string | null | undefined): string {
  const trimmed = runtimeId?.trim() ?? ''
  if (trimmed === 'agy') return ANTIGRAVITY_RUNTIME_ID
  if (trimmed === 'claude' || trimmed === CLAUDE_NATIVE_RUNTIME_ID) return CLAUDE_SDK_RUNTIME_ID
  return trimmed
}

/** 判断运行时是否属于 Codex 家族（ACP 桥接或原生 `codex app-server`）。 */
export function isCodexRuntimeId(runtimeId: string | null | undefined): boolean {
  const normalized = normalizeAcpRuntimeId(runtimeId)
  return normalized === CODEX_ACP_RUNTIME_ID || normalized === CODEX_NATIVE_RUNTIME_ID
}

/**
 * Montree 桌面端内置 ACP 运行时策展清单（9 项）：
 * - Codex 家族含 `'codex-native'`（ChatGPT 原生）与 `'codex-acp'`（ChatGPT 桥接，兜底与兼容）；
 * - Claude 统一收敛到 `'claude-sdk'`（官方 Claude Agent SDK + 本机 claude CLI）；
 * - Antigravity 使用官方原生 `'antigravity-cli'`（`agy acp`）。
 */
export const MONTREE_ACP_RUNTIMES: readonly AcpRuntimeInfo[] = CONTRACT_ACP_RUNTIMES.flatMap(
  (rt): AcpRuntimeInfo[] => {
    if (rt.id === 'agy') return [ANTIGRAVITY_RUNTIME_INFO]
    if (rt.id === CODEX_ACP_RUNTIME_ID) return [CODEX_NATIVE_RUNTIME_INFO, rt]
    if (rt.id === 'claude') return [CLAUDE_SDK_RUNTIME_INFO]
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

/** 按规范化 ID 把 SDK 返回的 supportTier / verifiedVersions 合入桌面端策展运行时。 */
export function mergeAcpRuntimeMetadata(
  baseRuntimes: readonly AcpRuntimeInfo[],
  liveRuntimes?: readonly AcpRuntimeInfo[] | null,
): MontreeAcpRuntimeView[] {
  const metadataById = new Map<string, { supportTier?: AcpSupportTier; verifiedVersions?: readonly string[] }>()
  for (const item of liveRuntimes ?? []) {
    const raw = item as MontreeAcpRuntimeView & { id?: string }
    const normalizedId = normalizeAcpRuntimeId(raw.id)
    if (!normalizedId) continue
    // 优先保留原生/SDK 主条目，不被旧 ID 覆盖
    if (
      metadataById.has(normalizedId) &&
      (raw.id === 'agy' || raw.id === 'claude' || raw.id === CLAUDE_NATIVE_RUNTIME_ID)
    ) {
      continue
    }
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

export interface MontreeRuntimeCatalog {
  all: MontreeAcpRuntimeView[]
  available: MontreeAcpRuntimeView[]
  more: MontreeAcpRuntimeView[]
  preferredChatGptRuntimeId: string
  codexNativeAvailable: boolean
  discoveryReady: boolean
}

const AVAILABILITY_AVAILABLE_ORDER: Record<string, number> = {
  ready: 0,
  needs_auth: 1,
}

const AVAILABILITY_MORE_ORDER: Record<string, number> = {
  bridge_fallback: 0,
  not_installed: 1,
  blocked: 2,
}

/**
 * 结合实时探测快照与兼容偏好构建桌面端运行时分组目录：
 * - `codex-native` 就绪且未开启兼容模式时优先展示「ChatGPT 原生」，隐藏冗余 `codex-acp`；
 * - 未检测到本机 `codex` CLI 或开启兼容模式时展示「ChatGPT」（`codex-acp`）；
 * - `available` 收录本机可直接使用的原生/SDK/CLI 运行时（`ready` / `needs_auth`）；
 * - `more` 收录桥接兜底、未安装或缺少凭证的运行时。
 */
export function buildMontreeRuntimeCatalog(options: {
  liveRuntimes?: readonly AcpRuntimeInfo[] | null
  discovery?: AcpRuntimeDiscoverySnapshot | null
  selectedRuntimeId?: string | null
  preferCodexAcpBridge?: boolean
}): MontreeRuntimeCatalog {
  const merged = mergeAcpRuntimeMetadata(MONTREE_ACP_RUNTIMES, options.liveRuntimes)
  const discoveryEntries = options.discovery?.runtimes ?? []
  const discoveryReady = discoveryEntries.length > 0
  const entryById = new Map<string, AcpRuntimeDiscoveryEntry>(
    discoveryEntries.map((entry) => [entry.id, entry]),
  )

  const enriched: MontreeAcpRuntimeView[] = merged.map((runtime) => {
    const entry = entryById.get(runtime.id)
    if (!entry) return runtime
    return {
      ...runtime,
      ...(entry.supportTier ? { supportTier: entry.supportTier } : {}),
      ...(entry.verifiedVersions?.length ? { verifiedVersions: entry.verifiedVersions } : {}),
      launchKind: entry.launchKind,
      availability: entry.availability,
      installed: entry.installed,
      ...(entry.commandPath ? { commandPath: entry.commandPath } : {}),
      ...(entry.sdkInstalled !== undefined ? { sdkInstalled: entry.sdkInstalled } : {}),
      looksLoggedIn: entry.looksLoggedIn,
      ...(entry.blocker ? { blocker: entry.blocker } : {}),
    }
  })

  const codexNativeEntry = entryById.get(CODEX_NATIVE_RUNTIME_ID)
  const codexNativeAvailable =
    codexNativeEntry?.availability === 'ready' || codexNativeEntry?.availability === 'needs_auth'

  const normalizedSelected = normalizeAcpRuntimeId(options.selectedRuntimeId)
  const preferredChatGptRuntimeId = options.preferCodexAcpBridge
    ? CODEX_ACP_RUNTIME_ID
    : discoveryReady
      ? (codexNativeAvailable ? CODEX_NATIVE_RUNTIME_ID : CODEX_ACP_RUNTIME_ID)
      : (normalizedSelected === CODEX_NATIVE_RUNTIME_ID ? CODEX_NATIVE_RUNTIME_ID : CODEX_ACP_RUNTIME_ID)

  const visible = enriched.filter((runtime) => {
    if (runtime.id !== CODEX_NATIVE_RUNTIME_ID && runtime.id !== CODEX_ACP_RUNTIME_ID) {
      return true
    }
    return runtime.id === preferredChatGptRuntimeId || runtime.id === normalizedSelected
  })

  if (!discoveryReady) {
    return {
      all: visible,
      available: visible,
      more: [],
      preferredChatGptRuntimeId,
      codexNativeAvailable,
      discoveryReady: false,
    }
  }

  const indexById = new Map(visible.map((item, idx) => [item.id, idx]))
  const available: MontreeAcpRuntimeView[] = []
  const more: MontreeAcpRuntimeView[] = []

  for (const runtime of visible) {
    if (runtime.availability === 'ready' || runtime.availability === 'needs_auth') {
      available.push(runtime)
    } else {
      more.push(runtime)
    }
  }

  available.sort((a, b) => {
    const rankDiff =
      (AVAILABILITY_AVAILABLE_ORDER[a.availability ?? 'needs_auth'] ?? 9) -
      (AVAILABILITY_AVAILABLE_ORDER[b.availability ?? 'needs_auth'] ?? 9)
    if (rankDiff !== 0) return rankDiff
    return (indexById.get(a.id) ?? 0) - (indexById.get(b.id) ?? 0)
  })

  more.sort((a, b) => {
    const rankDiff =
      (AVAILABILITY_MORE_ORDER[a.availability ?? 'not_installed'] ?? 9) -
      (AVAILABILITY_MORE_ORDER[b.availability ?? 'not_installed'] ?? 9)
    if (rankDiff !== 0) return rankDiff
    return (indexById.get(a.id) ?? 0) - (indexById.get(b.id) ?? 0)
  })

  return {
    all: [...available, ...more],
    available,
    more,
    preferredChatGptRuntimeId,
    codexNativeAvailable,
    discoveryReady: true,
  }
}

export function formatAcpAvailabilityBadge(
  runtime: Pick<MontreeAcpRuntimeView, 'availability' | 'supportTier'>,
): { label: string; tone: 'ready' | 'warn' | 'muted' } | null {
  switch (runtime.availability) {
    case 'ready':
      return { label: '就绪', tone: 'ready' }
    case 'needs_auth':
      return { label: '需登录', tone: 'warn' }
    case 'bridge_fallback':
      return { label: '桥接', tone: 'muted' }
    case 'not_installed':
      return { label: '未安装', tone: 'muted' }
    case 'blocked':
      return { label: '缺凭证', tone: 'warn' }
    default: {
      const legacy = formatAcpSupportTierLabel(runtime.supportTier)
      return legacy ? { label: legacy, tone: 'muted' } : null
    }
  }
}

export function formatAcpSupportTierLabel(tier?: AcpSupportTier): string | null {
  if (tier === 'tier1-verified') return '已验证'
  if (tier === 'experimental') return '实验'
  return null
}

export function formatAcpRuntimeTitle(runtime: MontreeAcpRuntimeView): string {
  const parts = [runtime.description]
  if (runtime.commandPath) {
    parts.push(`路径：${runtime.commandPath}`)
  }
  if (runtime.blocker) {
    parts.push(`提示：${runtime.blocker}`)
  }
  const versions = runtime.verifiedVersions?.filter(Boolean) ?? []
  if (versions.length > 0) {
    parts.push(`已验证版本：${versions.join(', ')}`)
  }
  return parts.join('\n')
}
