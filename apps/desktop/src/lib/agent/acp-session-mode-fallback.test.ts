import { describe, expect, it } from 'vitest'
import type { AcpConfigOption } from '@yitom/contracts'
import {
  ACP_FALLBACK_MODE_CONFIG_ID,
  mergeFallbackSessionMode,
} from './acp-session-mode-fallback'

describe('mergeFallbackSessionMode', () => {
  it('synthesizes a Mode config option from sessionModes when no mode configOption exists', () => {
    const configOptions: AcpConfigOption[] = [
      {
        configId: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'gpt-5',
        options: [{ value: 'gpt-5', name: 'GPT-5' }],
      },
    ]

    const merged = mergeFallbackSessionMode(configOptions, {
      currentModeId: 'plan',
      availableModes: [
        { id: 'default', name: 'Default' },
        { id: 'plan', name: 'Plan', description: 'Plan before acting' },
      ],
    })

    expect(merged).toHaveLength(2)
    expect(merged[0]).toEqual({
      configId: ACP_FALLBACK_MODE_CONFIG_ID,
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: 'plan',
      options: [
        { value: 'default', name: 'Default' },
        { value: 'plan', name: 'Plan', description: 'Plan before acting' },
      ],
    })
  })

  it('does not duplicate Mode when configOptions already declares a mode option', () => {
    const configOptions: AcpConfigOption[] = [
      {
        configId: 'mode',
        name: 'Mode',
        category: 'mode',
        type: 'select',
        currentValue: 'auto',
        options: [{ value: 'auto', name: 'Auto' }],
      },
    ]

    const merged = mergeFallbackSessionMode(configOptions, {
      currentModeId: 'plan',
      availableModes: [{ id: 'plan', name: 'Plan' }],
    })

    expect(merged).toEqual(configOptions)
  })
})
