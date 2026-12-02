import type { AcpConfigOption } from '@yitom/contracts'
import type { AcpSessionModesState } from '../../../contracts/acp'

export const ACP_FALLBACK_MODE_CONFIG_ID = '__acp_session_mode__'

/**
 * 若 Agent 未下发 `category === 'mode'`（或 configId === 'mode'）的配置项，
 * 但连接阶段携带了协议 `modes`（session/new|load|resume 的 availableModes），
 * 则合成为一个标准的 select 配置项以便复用底栏 Mode 下拉与 `session/set_mode`。
 */
export function mergeFallbackSessionMode(
  configOptions: readonly AcpConfigOption[],
  sessionModes: AcpSessionModesState | null | undefined,
): AcpConfigOption[] {
  const hasExplicitMode = configOptions.some(
    (opt) => opt.category === 'mode' || opt.configId.toLowerCase() === 'mode',
  )
  const availableModes = sessionModes?.availableModes ?? []
  if (hasExplicitMode || availableModes.length === 0) {
    return [...configOptions]
  }

  const currentModeId =
    sessionModes?.currentModeId &&
    availableModes.some((mode) => mode.id === sessionModes.currentModeId)
      ? sessionModes.currentModeId
      : availableModes[0]!.id

  const fallbackOption: AcpConfigOption = {
    configId: ACP_FALLBACK_MODE_CONFIG_ID,
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: currentModeId,
    options: availableModes.map((mode) => ({
      value: mode.id,
      name: mode.name,
      ...(mode.description ? { description: mode.description } : {}),
    })),
  }

  return [fallbackOption, ...configOptions]
}
