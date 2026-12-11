import {
  classifyAcpUpdate as baseClassifyAcpUpdate,
  normalizeUsageUpdate as baseNormalizeUsageUpdate,
  type AcpThreadUsage as BaseAcpThreadUsage,
  type AcpUpdateIntent as BaseAcpUpdateIntent,
} from '@yitom/chat-session'

export type { AcpUpdateIgnoreReason } from '@yitom/chat-session'

export interface AcpThreadUsage extends BaseAcpThreadUsage {
  turnTotalTokens?: number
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
  const turnTotalTokens =
    finiteTokenCount(update.turnTotalTokens) ?? finiteTokenCount(meta?.turnTotalTokens)
  const inputTokens = finiteTokenCount(update.inputTokens) ?? finiteTokenCount(meta?.inputTokens)
  const outputTokens = finiteTokenCount(update.outputTokens) ?? finiteTokenCount(meta?.outputTokens)
  const cachedReadTokens =
    finiteTokenCount(update.cachedReadTokens) ?? finiteTokenCount(meta?.cachedReadTokens)
  const cachedWriteTokens =
    finiteTokenCount(update.cachedWriteTokens) ?? finiteTokenCount(meta?.cachedWriteTokens)
  return {
    ...base,
    ...(turnTotalTokens !== undefined ? { turnTotalTokens } : {}),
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

function asNonEmptyStr(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out = value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
  return out.length > 0 ? out : undefined
}

function attachPlanMetaFields(
  intent: Extract<BaseAcpUpdateIntent, { type: 'plan' }>,
  update: Record<string, unknown>,
): Extract<BaseAcpUpdateIntent, { type: 'plan' }> {
  const nestedPlan =
    update.plan && typeof update.plan === 'object' && !Array.isArray(update.plan)
      ? (update.plan as Record<string, unknown>)
      : null
  const planMeta =
    (nestedPlan?._meta && typeof nestedPlan._meta === 'object' && !Array.isArray(nestedPlan._meta)
      ? (nestedPlan._meta as Record<string, unknown>)
      : undefined) ??
    (update._meta && typeof update._meta === 'object' && !Array.isArray(update._meta)
      ? (update._meta as Record<string, unknown>)
      : undefined)
  const title = intent.title ?? asNonEmptyStr(planMeta?.title)
  const rawEntries = Array.isArray(nestedPlan?.entries)
    ? nestedPlan.entries
    : Array.isArray(update.entries)
      ? update.entries
      : null
  const entries = rawEntries
    ? intent.entries.map((entry, idx) => {
        const raw = rawEntries[idx]
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return entry
        const meta = (raw as Record<string, unknown>)._meta
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return entry
        const m = meta as Record<string, unknown>
        const id = entry.id ?? asNonEmptyStr(m.id ?? m.stepId)
        const toolCallIds = entry.toolCallIds ?? asStringArray(m.toolCallIds ?? m.tool_call_ids)
        const dependsOn = entry.dependsOn ?? asStringArray(m.dependsOn ?? m.depends_on)
        const presentResultIds =
          entry.presentResultIds ?? asStringArray(m.presentResultIds ?? m.present_result_ids)
        const detail = entry.detail ?? asNonEmptyStr(m.detail ?? m.summary)
        const rawStatus = asNonEmptyStr(m.status)
        const status =
          rawStatus === 'failed' || rawStatus === 'blocked' || rawStatus === 'skipped'
            ? rawStatus
            : entry.status
        return {
          ...entry,
          status,
          ...(id ? { id } : {}),
          ...(toolCallIds ? { toolCallIds } : {}),
          ...(dependsOn ? { dependsOn } : {}),
          ...(presentResultIds ? { presentResultIds } : {}),
          ...(detail ? { detail } : {}),
        }
      })
    : intent.entries
  return {
    ...intent,
    ...(title ? { title } : {}),
    entries,
  }
}

export function classifyAcpUpdate(update: unknown): AcpUpdateIntent {
  const intent = baseClassifyAcpUpdate(update)
  if (!update || typeof update !== 'object' || Array.isArray(update)) {
    return intent
  }
  if (intent.type === 'usage') {
    return {
      type: 'usage',
      usage: attachExtendedUsageFields(intent.usage, update as Record<string, unknown>),
    }
  }
  if (intent.type === 'plan') {
    return attachPlanMetaFields(intent, update as Record<string, unknown>)
  }
  return intent
}
