import { describe, expect, it } from 'vitest'
import type { AcpChatMessage } from '@/stores/acp-ui-store'
import {
  formatDisplayChatMessages,
  formatLocalFileLinksOutsideCode,
} from './format-local-file-links'

describe('formatLocalFileLinksOutsideCode', () => {
  it('把代码外的 file:// 引用格式化为行内代码并保留行号范围', () => {
    const input = [
      '更新了 [api-reference.md](file:///home/tty123/docs/api-reference.md)、',
      '[session.ts](file:///home/tty123/src/session.ts#L41-L78)、',
      '[`router.ts`](file:///home/tty123/src/router.ts#L12) 与',
      '[详细说明](file:///home/tty123/src/client.ts#L9)。',
    ].join('')

    const out = formatLocalFileLinksOutsideCode(input)
    expect(out).toContain('`api-reference.md`')
    expect(out).toContain('`session.ts:41-78`')
    expect(out).toContain('`router.ts:12`')
    expect(out).toContain('详细说明 (`client.ts:9`)')
    expect(out).not.toContain('file://')
  })

  it('保留 http(s) 链接、图片语法、行内代码与代码围栏原样不变', () => {
    const input = [
      '外链 [GitHub](https://github.com/yitom486/montree) 与 `行内 [a.ts](file:///tmp/a.ts)`',
      '![示例](file:///tmp/demo.png)',
      '```md',
      '[fence.ts](file:///tmp/fence.ts#L1)',
      '```',
    ].join('\n')

    expect(formatLocalFileLinksOutsideCode(input)).toBe(input)
  })
})

describe('formatDisplayChatMessages', () => {
  it('无 file:// 时原样返回原数组引用，有则仅克隆变更的助手消息', () => {
    const userMsg: AcpChatMessage = {
      id: 'u1',
      role: 'user',
      text: '看看 [a.ts](file:///tmp/a.ts)',
      createdAt: 1,
    }
    const plainAssistant: AcpChatMessage = {
      id: 'a1',
      role: 'agent',
      text: '普通回复',
      createdAt: 2,
    }
    const untouched = [userMsg, plainAssistant]
    expect(formatDisplayChatMessages(untouched)).toBe(untouched)

    const citedAssistant: AcpChatMessage = {
      id: 'a2',
      role: 'agent',
      text: '已修改 [main.ts](file:///repo/src/main.ts#L10-L20)',
      createdAt: 3,
    }
    const citedThought: AcpChatMessage = {
      id: 't1',
      role: 'thought',
      text: '检查 [index.ts](file:///repo/src/index.ts#L5)',
      createdAt: 4,
    }
    const result = formatDisplayChatMessages([userMsg, plainAssistant, citedAssistant, citedThought])
    expect(result[0]).toBe(userMsg)
    expect(result[1]).toBe(plainAssistant)
    expect(result[2]?.text).toBe('已修改 `main.ts:10-20`')
    expect(result[3]?.text).toBe('检查 `index.ts:5`')
    // 原对象未被原地修改
    expect(citedAssistant.text).toContain('file://')
  })
})
