import type { AcpAvailableCommandItem } from '../../../contracts/acp'

/**
 * 匹配输入框当前是否处于「开头 `/` 命令」补全上下文（未输入空格或换行前）。
 * 返回 `/` 之后的查询串；不匹配返回 `null`。
 */
export function matchSlashCommandQuery(draft: string): string | null {
  const match = draft.match(/^\/([^\s]*)$/)
  return match ? match[1]! : null
}

/**
 * 按前缀优先、子串（name / description）次之过滤可用斜杠命令。
 */
export function filterAvailableCommands(
  commands: readonly AcpAvailableCommandItem[],
  query: string,
): AcpAvailableCommandItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...commands]
  const prefixMatches: AcpAvailableCommandItem[] = []
  const substringMatches: AcpAvailableCommandItem[] = []
  for (const cmd of commands) {
    const nameLower = cmd.name.toLowerCase()
    if (nameLower.startsWith(q)) {
      prefixMatches.push(cmd)
    } else if (
      nameLower.includes(q) ||
      cmd.description.toLowerCase().includes(q)
    ) {
      substringMatches.push(cmd)
    }
  }
  return [...prefixMatches, ...substringMatches]
}

export function applySlashCommand(command: AcpAvailableCommandItem): string {
  return `/${command.name} `
}
