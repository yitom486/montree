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

describe('montree_render_ui & montree_patch_ui', () => {
  it('montree_render_ui exposes 35-component inline catalog description (33 builtin + 2 host) with state cheat sheet & golden examples, and montree_present exposes chrome/initialHeight', async () => {
    const readSnapshot = vi.fn(async () => '')
    const renderUiTool = DOCUMENT_TOOLS.find((tool) => tool.name === 'montree_render_ui')!
    expect(renderUiTool.description).toContain('```gen-ui')
    expect(renderUiTool.description).not.toContain('75%–85%')
    expect(renderUiTool.description).toContain('可用组件目录（共 35 种）')
    expect(renderUiTool.description).toContain('交互控件 state 值类型速查')
    expect(renderUiTool.description).toContain('黄金范例 1')
    expect(renderUiTool.description).toContain('SvgVisual')
    expect(renderUiTool.description).toContain('ActionChips')
    const presentTool = DOCUMENT_TOOLS.find((tool) => tool.name === 'montree_present')!
    const presentProps = presentTool.inputSchema.properties as Record<string, { enum?: string[]; minimum?: number; maximum?: number }>
    expect(presentProps.kind?.enum).toEqual(['preset', 'chapter-comparison', 'html-artifact', 'react-artifact'])
    expect(presentProps.chrome?.enum).toEqual(['card', 'minimal', 'bare'])
    expect(presentProps.initialHeight?.minimum).toBe(64)
    expect(presentProps.initialHeight?.maximum).toBe(640)
    expect(presentProps.ui).toBeUndefined()
    expect(presentTool.description).not.toContain('component-ui')
    expect(presentTool.description).not.toContain('75%–85%')
    expect(renderUiTool.description).toContain('Callout')
    expect(renderUiTool.description).toContain('FlipCard')
    expect(renderUiTool.description).toContain('Math')
    expect(renderUiTool.description).toContain('Compare')
    expect(renderUiTool.description).toContain('Matrix')
    expect(renderUiTool.description).toContain('Tree')
    expect(renderUiTool.description).toContain('Segmented')
    expect(renderUiTool.description).toContain('Quiz')
    expect(renderUiTool.description).toContain('Evidence')
    expect(renderUiTool.description).toContain('DocPatchPreview')
    expect(renderUiTool.description).toContain('radar')
    expect(renderUiTool.description).toContain('waterfall')
    expect(renderUiTool.description).toContain('treemap')

    const res = await callDocumentTool(
      'montree_render_ui',
      { readSnapshot },
      {
        title: '单根嵌套视图',
        type: 'Stack',
        children: [{ type: 'Text', props: { text: '你好' } }],
      },
    )
    const parsed = JSON.parse(res.content[0].text)
    expect(parsed.kind).toBe('gen-ui')
    expect(parsed.id).toMatch(/^present-gen-ui-/)
    expect(parsed.spec.root).toBe('root')
    expect(Object.keys(parsed.spec.elements).length).toBe(2)
  })

  it('montree_patch_ui uses readOnlyAnnotations, returns gen-ui-patch envelope, and validates targetId/fields', async () => {
    const readSnapshot = vi.fn(async () => '')
    const patchTool = DOCUMENT_TOOLS.find((tool) => tool.name === 'montree_patch_ui')
    expect(patchTool?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    })

    const res = await callDocumentTool(
      'montree_patch_ui',
      { readSnapshot },
      {
        targetId: 'present-gen-ui-demo',
        summary: null,
        state: { threshold: 350 },
        upsertElements: { note: { type: 'Callout', props: { text: '更新说明' } } },
      },
    )
    const parsed = JSON.parse(res.content[0].text)
    expect(parsed).toEqual({
      schemaVersion: 1,
      kind: 'gen-ui-patch',
      targetId: 'present-gen-ui-demo',
      patch: {
        summary: null,
        state: { threshold: 350 },
        upsertElements: { note: { type: 'Callout', props: { text: '更新说明' } } },
      },
    })

    await expect(
      callDocumentTool('montree_patch_ui', { readSnapshot }, { targetId: 'bad id', state: { x: 1 } }),
    ).rejects.toThrow(/targetId/)

    await expect(
      callDocumentTool('montree_patch_ui', { readSnapshot }, { targetId: 'present-gen-ui-demo' }),
    ).rejects.toThrow(/至少需要提供一个更新字段/)
  })
})
