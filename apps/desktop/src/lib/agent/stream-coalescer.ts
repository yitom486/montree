/** 流式正文合并缓冲：多个小 chunk 合并为一次 store 更新。 */
export const STREAM_FLUSH_MS = 32

export function isCoalescableAgentChunk(update: Record<string, unknown>): string | null {
  const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
  if (kind !== 'agent_message_chunk' && kind !== 'agent_thought_chunk') return null
  const c = update.content as unknown
  if (typeof c === 'string') return c || null
  if (Array.isArray(c)) {
    if (!c.every(block => block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')) return null
    const text = c.map(block => block.text).join('')
    return text || null
  }
  if (typeof c === 'object' && c !== null) {
    const b = c as { type?: unknown; text?: unknown }
    return b.type === 'text' && typeof b.text === 'string' ? (b.text as string) || null : null
  }
  return null
}

export class StreamCoalescer {
  private buf = ''
  get pending(): string {
    return this.buf
  }
  push(text: string): void {
    this.buf += text
  }
  flush(): string {
    const out = this.buf
    this.buf = ''
    return out
  }
  get size(): number {
    return this.buf.length
  }
}
