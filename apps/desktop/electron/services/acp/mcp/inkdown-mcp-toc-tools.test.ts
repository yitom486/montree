import { describe, expect, it, vi } from 'vitest'
import {
  callInkdownTocTool,
} from './inkdown-mcp-toc-tools'
import type { InkdownMcpToolContext } from './inkdown-mcp-tools'

function stubContext(reply: string): InkdownMcpToolContext {
  return {
    readSnapshot: async () => reply,
  }
}

describe('toc mcp tools', () => {
  it('写工具缺指纹直接失败，不碰快照', async () => {
    let snapshotCalls = 0
    const result = await callInkdownTocTool(
      'toc_replace_all',
      { readSnapshot: async () => { snapshotCalls += 1; return '' } },
      { entries: [] },
    )
    expect(result.isError).toBe(true)
    expect(snapshotCalls).toBe(0)
  })

  it('replace 转发 op 并回传后端确认', async () => {
    let seenResource = ''
    const result = await callInkdownTocTool(
      'toc_replace_all',
      {
        readSnapshot: async (resource) => {
          seenResource = resource
          return '{"ok":true,"op":"replace","count":12,"dropped":1}'
        },
      },
      { fingerprint: 'fp-1', entries: [{ title: '第1章', printedPage: 1, level: 1 }] },
    )
    expect(result.isError).toBeFalsy()
    expect(seenResource).toBe('toc-draft-write')
    expect(result.content[0]?.text).toContain('"count":12')
  })

  it('未知工具名报错', async () => {
    const result = await callInkdownTocTool('toc_nope', stubContext(''), {})
    expect(result.isError).toBe(true)
  })

  it('诊断日志只带指纹尾，不带完整路径', async () => {
    const lines: string[] = []
    const spy = vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '))
    })
    try {
      await callInkdownTocTool('toc_list_draft', stubContext('{}'), {
        fingerprint: 'D:\\book\\secret-dir\\wangdao.pdf|208761996',
      })
    } finally {
      spy.mockRestore()
    }
    const logged = lines.filter((line) => line.includes('[toc-mcp]'))
    expect(logged.length).toBeGreaterThan(0)
    for (const line of logged) {
      expect(line).not.toContain('secret-dir')
      expect(line).not.toContain('D:\\book')
    }
    expect(logged.some((line) => line.includes('wangdao.pdf|208761996'))).toBe(true)
    expect(logged.some((line) => /elapsedMs=\d+/.test(line))).toBe(true)
  })
})
