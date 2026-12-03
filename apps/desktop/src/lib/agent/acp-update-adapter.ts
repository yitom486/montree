import {
  classifyAcpUpdate as baseClassifyAcpUpdate,
  normalizeUsageUpdate as baseNormalizeUsageUpdate,
  type AcpThreadUsage as BaseAcpThreadUsage,
  type AcpUpdateIntent as BaseAcpUpdateIntent,
} from '@yitom/chat-session'

export type { AcpUpdateIgnoreReason } from '@yitom/chat-session'

export interface AcpThreadUsage extends BaseAcpThreadUsage {
  inputTokens?: number
  outputTokens?: number
  cachedReadTokens?: number
  cachedWriteTokens?: number
}

export type AcpUpdateIntent =
  | Exclude<BaseAcpUpdateIntent, { type: 'usage' }>
  | { type: 'usage'; usage: AcpThreadUsage }

function finiteTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function attachExtendedUsageFields(
  base: BaseAcpThreadUsage,
  update: Record<string, unknown>,
): AcpThreadUsage {
  const meta =
    update._meta && typeof update._meta === 'object' && !Array.isArray(update._meta)
      ? (update._meta as Record<string, unknown>)
      : undefined
  const inputTokens = finiteTokenCount(update.inputTokens) ?? finiteTokenCount(meta?.inputTokens)
  const outputTokens = finiteTokenCount(update.outputTokens) ?? finiteTokenCount(meta?.outputTokens)
  const cachedReadTokens =
    finiteTokenCount(update.cachedReadTokens) ?? finiteTokenCount(meta?.cachedReadTokens)
  const cachedWriteTokens =
    finiteTokenCount(update.cachedWriteTokens) ?? finiteTokenCount(meta?.cachedWriteTokens)
  return {
    ...base,
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedReadTokens !== undefined ? { cachedReadTokens } : {}),
    ...(cachedWriteTokens !== undefined ? { cachedWriteTokens } : {}),
  }
}

export function normalizeUsageUpdate(update: Record<string, unknown>): AcpThreadUsage | undefined {
  const base = baseNormalizeUsageUpdate(update)
  return base ? attachExtendedUsageFields(base, update) : undefined
}

export function classifyAcpUpdate(update: unknown): AcpUpdateIntent {
  const intent = baseClassifyAcpUpdate(update)
  if (intent.type !== 'usage' || !update || typeof update !== 'object' || Array.isArray(update)) {
    return intent
  }
  return {
    type: 'usage',
    usage: attachExtendedUsageFields(intent.usage, update as Record<string, unknown>),
  }
}
