import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { describe, expect, it, vi } from 'vitest'
import { createScopedToolServer } from './montree-mcp-server'

async function withTools(scope: 'full' | 'toc', readSnapshot: (resource: string) => Promise<string>, run: (client: Client) => Promise<void>) {
  const { factory } = createScopedToolServer('test', { readSnapshot }, scope)
  const server = factory()
  const client = new Client({ name: 'montree-test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  try {
    await client.connect(clientTransport)
    await run(client)
  } finally {
    await client.close()
    await server.close()
  }
}

describe('SDK tool catalog', () => {
  it('lists canonical names while preserving historical aliases and text results', async () => {
    const readSnapshot = vi.fn(async (target: string) => target)
    await withTools('full', readSnapshot, async client => {
      const { tools } = await client.listTools()
      expect(tools.map(tool => tool.name)).toContain('montree_read')
      expect(tools.map(tool => tool.name)).not.toContain('inkdown_get_viewport')
      expect(await client.callTool({ name: 'montree_read', arguments: { scope: 'toc' } })).toMatchObject({ content: [{ type: 'text', text: 'toc.json' }] })
      await client.callTool({ name: 'inkdown_get_viewport' })
      expect(readSnapshot).toHaveBeenLastCalledWith('viewport.txt')
      await client.callTool({ name: 'montree_list_highlights' })
      expect(readSnapshot).toHaveBeenLastCalledWith('marks', { filter: 'highlights' })
      await client.callTool({ name: 'inkdown_propose_note', arguments: { note: '草稿' } })
      expect(readSnapshot).toHaveBeenLastCalledWith('propose-mark', { note: '草稿' })
    })
  })

  it('validates schemas before invoking tools and reports snapshot failures as tool results', async () => {
    const readSnapshot = vi.fn(async () => { throw new Error('本书尚未导入罗盘索引') })
    await withTools('full', readSnapshot, async client => {
      expect(await client.callTool({ name: 'montree_inspect_content', arguments: { query: '书签', path: 'other' } })).toMatchObject({ isError: true })
      expect(readSnapshot).not.toHaveBeenCalled()
      expect(await client.callTool({ name: 'montree_inspect_content', arguments: { query: '书签' } })).toMatchObject({
        isError: true, content: [{ type: 'text', text: '本书尚未导入罗盘索引' }],
      })
    })
  })

  it('forwards tool-call metadata to proposals and keeps other arguments public', async () => {
    const readSnapshot = vi.fn(async () => 'proposal')
    await withTools('full', readSnapshot, async client => {
      await client.callTool({ name: 'montree_propose_mark', arguments: { excerpt: '书签' }, _meta: { 'claudecode/toolUseId': 'mark-1' } })
      expect(readSnapshot).toHaveBeenLastCalledWith('propose-mark', expect.objectContaining({ toolCallId: 'mark-1' }))
      const args = { documentPath: '/notes.md', revision: 0, expectedCount: 1, edits: [{ from: 0, to: 1, expectedText: 'x', text: 'y' }] }
      await client.callTool({ name: 'montree_text_propose', arguments: args, _meta: { 'codex/toolCallId': 'edit-1' } })
      expect(readSnapshot).toHaveBeenLastCalledWith('text-propose', { ...args, __acpToolCallId: 'edit-1' })
      await client.callTool({ name: 'montree_read', arguments: { scope: 'viewport' }, _meta: { toolCallId: 'read-1' } })
      expect(readSnapshot).toHaveBeenLastCalledWith('viewport.txt')
    })
  })

  it('isolates TOC tools and rejects main-scope calls', async () => {
    const readSnapshot = vi.fn(async () => 'toc')
    await withTools('toc', readSnapshot, async client => {
      expect((await client.listTools()).tools.map(tool => tool.name).sort()).toEqual([
        'toc_delete_entry', 'toc_list_draft', 'toc_replace_all', 'toc_upsert_entry',
      ])
      expect(await client.callTool({ name: 'montree_read', arguments: { scope: 'toc' } })).toMatchObject({ isError: true })
      expect(readSnapshot).not.toHaveBeenCalled()
    })
  })
})
