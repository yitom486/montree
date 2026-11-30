import {
  BUILTIN_ACP_RUNTIMES as CONTRACT_ACP_RUNTIMES,
  type AcpRuntimeInfo,
} from '@yitom/contracts'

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
