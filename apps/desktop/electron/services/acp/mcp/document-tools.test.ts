import { describe, expect, it, vi } from 'vitest'
import { callDocumentTool, DOCUMENT_TOOLS } from './document-tools'

describe('montree_text_propose', () => {
  it('shares the montree_text_edit input schema', () => {
    const edit = DOCUMENT_TOOLS.find((tool) => tool.name === 'montree_text_edit')!
    const propose = DOCUMENT_TOOLS.find((tool) => tool.name === 'montree_text_propose')!
    expect(propose.inputSchema).toEqual(edit.inputSchema)
    expect(propose.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false })
  })
  it('routes to the text-propose snapshot resource with untouched arguments', async () => {
    const readSnapshot = vi.fn(async () => '{"status":"proposal_created"}')
    const args = { documentPath: '/a.md', revision: 3, expectedCount: 1, edits: [{ from: 0, to: 1, expectedText: 'a', text: 'b' }] }
    const result = await callDocumentTool('montree_text_propose', { readSnapshot }, args)
    expect(readSnapshot).toHaveBeenCalledWith('text-propose', args)
    expect(result.content[0].text).toContain('proposal_created')
  })
})

describe('DOCUMENT_TOOLS read-only annotations', () => {
  it('marks all read-only and presentation tools as closed-world, non-destructive, and idempotent', async () => {
    const readOnlyNames = [
      'montree_markdown_guide',
      'montree_diagram_guide',
      'montree_present_guide',
      'montree_text_read',
      'montree_table_read',
      'montree_ppt_read',
      'montree_docx_read',
      'montree_present',
    ]
    for (const name of readOnlyNames) {
      const tool = DOCUMENT_TOOLS.find((entry) => entry.name === name)
      expect(tool?.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      })
    }
    const readSnapshot = vi.fn(async () => '')
    const guideResult = await callDocumentTool('montree_present_guide', { readSnapshot }, { topic: 'react-artifact' })
    expect(guideResult.content[0].text).toContain('react-artifact')
    for (const name of ['montree_text_edit', 'montree_document_save']) {
      const tool = DOCUMENT_TOOLS.find((entry) => entry.name === name)
      expect(tool?.annotations).toMatchObject({ readOnlyHint: false })
    }
  })
})

describe('montree_docx tools', () => {
  it('routes Word read/edit to docx snapshot resources', async () => {
    const readSnapshot = vi.fn(async (resource: string) => `snap:${resource}`)
    const args = { documentPath: '/a.docx', revision: 1, expectedCount: 1, edits: [{ paragraphId: 'p1', expectedText: 'A', text: 'B' }] }
    expect((await callDocumentTool('montree_docx_read', { readSnapshot }, { documentPath: '/a.docx' })).content[0].text).toBe('snap:docx-read')
    expect(readSnapshot).toHaveBeenCalledWith('docx-read', { documentPath: '/a.docx' })
    expect((await callDocumentTool('montree_docx_edit_text', { readSnapshot }, args)).content[0].text).toBe('snap:docx-edit')
    expect(readSnapshot).toHaveBeenCalledWith('docx-edit', args)
    const edit = DOCUMENT_TOOLS.find((tool) => tool.name === 'montree_docx_edit_text')
    expect(edit?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })
  })
})
