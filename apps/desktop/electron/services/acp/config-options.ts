import {
  findModelConfigOption,
  mergeTopLevelModelsIntoConfigOptions,
  parseAcpConfigOptions,
  type AcpConfigOption,
  type AcpModelChoice,
} from '@yitom/acp-client'
import type { RuntimeDialectCapability } from '@yitom/acp-client/plugin'
import { acpState } from './acp-state'

export const VIRTUAL_MODEL_EFFORT_CONFIG_ID = '__montree_variant_effort__'

/**
 * ACP `SessionConfigOption.options` has two legal shapes:
 * - flat: `{ value, name }[]`
 * - grouped: `{ group, name, options: { value, name }[] }[]`
 *
 * `@yitom/acp-client` 0.1.12 only parses the flat shape, so grouped model
 * choices (DSH) disappear while the flat `reasoning_effort` option survives.
 * Flatten before handing the payload to the SDK parser; the group label is
 * prefixed to keep provider names distinguishable.
 */
export function flattenGroupedConfigOptions(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw
  return raw.map((item) => {
    if (!item || typeof item !== 'object') return item
    const row = item as Record<string, unknown>
    if (!Array.isArray(row.options)) return item

    const flat: unknown[] = []
    const collect = (entries: unknown[], group?: string): void => {
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue
        const option = entry as Record<string, unknown>
        const hasValue = option.value !== undefined || option.id !== undefined
        if (hasValue) {
          const name = typeof option.name === 'string' ? option.name : undefined
          flat.push(group && name ? { ...option, name: `${group} · ${name}` } : option)
          continue
        }
        if (!Array.isArray(option.options)) continue
        const label =
          typeof option.group === 'string'
            ? option.group
            : typeof option.name === 'string'
              ? option.name
              : group
        collect(option.options, label)
      }
    }
    collect(row.options)
    return flat.length > 0 ? { ...row, options: flat } : item
  })
}

function hasExplicitEffortOption(options: readonly AcpConfigOption[]): boolean {
  return options.some(
    (o) =>
      o.category === 'thought_level' ||
      /thought|reason|effort/i.test(`${o.configId} ${o.name}`),
  )
}

/**
 * 统一解析会话 configOptions：
 * 1. 先扁平化 grouped options 并合并顶层 `models` 方言（若有）；
 * 2. 再按运行时 `dialect.modelVariantFamilies` 将 flat `<family>:<level>` 模型变体折叠为
 *    `model` 家族选项 + 虚拟 `thought_level` 选项（仅当实际折叠发生且不存在原生思考档位时激活）。
 */
export function parseSessionConfigOptions(
  rawConfigOptions: unknown,
  options?: {
    sessionId?: string
    response?: Record<string, unknown>
    dialect?: RuntimeDialectCapability | null
  },
): AcpConfigOption[] {
  const flattened = flattenGroupedConfigOptions(rawConfigOptions)
  const merged = mergeTopLevelModelsIntoConfigOptions(flattened, options?.response)
  const parsed = parseAcpConfigOptions(merged)
  const families = options?.dialect?.modelVariantFamilies
  const sessionId = options?.sessionId?.trim()

  if (!families || !sessionId) return parsed

  try {
    const modelOptIndex = parsed.findIndex((o) => findModelConfigOption([o]) !== undefined)
    if (modelOptIndex < 0) {
      acpState.rawModelVariantsBySession.delete(sessionId)
      return parsed
    }
    const modelOpt = parsed[modelOptIndex]!
    if (!modelOpt.options || modelOpt.options.length === 0 || hasExplicitEffortOption(parsed)) {
      acpState.rawModelVariantsBySession.delete(sessionId)
      return parsed
    }

    const rawModels: AcpModelChoice[] = modelOpt.options.map((o) => ({
      id: o.value,
      label: o.name,
      ...(o.description ? { description: o.description } : {}),
    }))
    const collapsed = families.collapseChoices(rawModels)
    if (collapsed.length >= rawModels.length) {
      acpState.rawModelVariantsBySession.delete(sessionId)
      return parsed
    }

    const currentRawModel =
      typeof modelOpt.currentValue === 'string' && modelOpt.currentValue.trim()
        ? modelOpt.currentValue
        : undefined
    acpState.rawModelVariantsBySession.set(sessionId, {
      modelConfigId: modelOpt.configId,
      rawModels,
      ...(currentRawModel ? { currentRawModel } : {}),
    })

    const split = currentRawModel ? families.splitCurrent(currentRawModel, rawModels) : null
    const activeFamily = split?.model ?? currentRawModel
    const nextModelOpt: AcpConfigOption = {
      ...modelOpt,
      ...(activeFamily !== undefined ? { currentValue: activeFamily } : {}),
      options: collapsed.map((choice) => ({
        value: choice.id,
        name: choice.label,
        ...(choice.description ? { description: choice.description } : {}),
      })),
    }

    const result = [...parsed]
    result[modelOptIndex] = nextModelOpt

    if (activeFamily) {
      const advertised = families.efforts(activeFamily, rawModels)
      if (advertised && advertised.efforts.length > 0) {
        const effortOpt: AcpConfigOption = {
          configId: VIRTUAL_MODEL_EFFORT_CONFIG_ID,
          name: '思考档位',
          category: 'thought_level',
          type: 'select',
          currentValue:
            split?.effort ?? advertised.defaultEffort ?? advertised.efforts[0]?.value,
          options: advertised.efforts.map((effort) => ({
            value: effort.value,
            name: effort.label,
          })),
        }
        result.splice(modelOptIndex + 1, 0, effortOpt)
      }
    }

    return result
  } catch (error) {
    console.warn('[acp] modelVariantFamilies collapse 失败，回落原始 configOptions', error)
    return parsed
  }
}

/** 将 UI 选择的家族模型或虚拟思考档位还原为运行时线上的真实 configId/value。 */
export function resolveDialectConfigOptionWrite(
  payload: { sessionId: string; configId: string; value: string | boolean | number },
  dialect?: RuntimeDialectCapability | null,
): { configId: string; value: string | boolean | number } {
  const families = dialect?.modelVariantFamilies
  const sessionId = payload.sessionId.trim()
  if (!families || !sessionId) return { configId: payload.configId, value: payload.value }

  const tracked = acpState.rawModelVariantsBySession.get(sessionId)
  if (!tracked) return { configId: payload.configId, value: payload.value }

  try {
    const split = tracked.currentRawModel
      ? families.splitCurrent(tracked.currentRawModel, tracked.rawModels)
      : null

    if (payload.configId === VIRTUAL_MODEL_EFFORT_CONFIG_ID) {
      const family = split?.model ?? tracked.currentRawModel
      if (!family) return { configId: payload.configId, value: payload.value }
      const resolved = families.resolveModelId(
        family,
        String(payload.value),
        tracked.rawModels,
        tracked.currentRawModel,
      )
      return resolved
        ? { configId: tracked.modelConfigId, value: resolved }
        : { configId: payload.configId, value: payload.value }
    }

    if (payload.configId === tracked.modelConfigId) {
      const valueStr = String(payload.value)
      if (tracked.rawModels.some((m) => m.id === valueStr)) {
        return { configId: tracked.modelConfigId, value: valueStr }
      }
      const resolved = families.resolveModelId(
        valueStr,
        split?.effort,
        tracked.rawModels,
        tracked.currentRawModel,
      )
      return resolved
        ? { configId: tracked.modelConfigId, value: resolved }
        : { configId: payload.configId, value: payload.value }
    }
  } catch (error) {
    console.warn('[acp] resolveDialectConfigOptionWrite 异常，透传原始值', error)
  }

  return { configId: payload.configId, value: payload.value }
}

/** 当 `session/set_config_option` 未回传完整 `configOptions` 时，仅同步本地已记录的当前模型变体。 */
export function updateTrackedModelVariantSelection(
  sessionId: string,
  wireConfigId: string,
  wireValue: string,
): void {
  const tracked = acpState.rawModelVariantsBySession.get(sessionId.trim())
  if (!tracked || tracked.modelConfigId !== wireConfigId) return
  if (tracked.rawModels.some((m) => m.id === wireValue)) {
    tracked.currentRawModel = wireValue
  }
}
