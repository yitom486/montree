import { describe, expect, it } from 'vitest'
import {
  applySlashCommand,
  filterAvailableCommands,
  matchSlashCommandQuery,
} from './acp-slash-commands'

describe('acp-slash-commands', () => {
  it('matches slash command query only at start before whitespace', () => {
    expect(matchSlashCommandQuery('/')).toBe('')
    expect(matchSlashCommandQuery('/comp')).toBe('comp')
    expect(matchSlashCommandQuery('/compact ')).toBeNull()
    expect(matchSlashCommandQuery('hello /compact')).toBeNull()
    expect(matchSlashCommandQuery('/a\nb')).toBeNull()
  })

  it('filters commands with prefix matches prioritized over substring matches', () => {
    const commands = [
      { name: 'fix-compact', description: 'Fix compact layout' },
      { name: 'compact', description: 'Compress context' },
      { name: 'review', description: 'Code review' },
    ]
    expect(filterAvailableCommands(commands, 'comp').map((c) => c.name)).toEqual([
      'compact',
      'fix-compact',
    ])
    expect(filterAvailableCommands(commands, 'context').map((c) => c.name)).toEqual(['compact'])
    expect(applySlashCommand(commands[1]!)).toBe('/compact ')
  })
})
