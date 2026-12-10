import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { describe, expect, it, vi } from 'vitest'
import {
  normalizeMontreeMcpDocumentProfile,
  resolveMontreeMcpDocumentProfile,
  type MontreeMcpCodeMode,
  type MontreeMcpDocumentProfile,
} from '../../../../contracts/acp'
import {
  createMontreeCodemodeDefinition,
  createMontreeToolCatalog,
  formatCodemodeParamHint,
  MONTREE_CODEMODE_TOOL_NAME,
  selectCodemodeTools,
} from './codemode-tool'
import { createScopedToolServer } from './montree-mcp-server'
import { DOCUMENT_TOOLS } from './document-tools'
import { adaptMontreeTools } from './montree-mcp-server'
import { INKDOWN_MCP_TOOLS } from './inkdown-mcp-tools'
import { READER_VISUAL_TOOLS } from './reader-visual-tools'
import { McpConnectionHealth } from './connection-health'

const ALL_FULL_TOOLS = [
  ...adaptMontreeTools(INKDOWN_MCP_TOOLS),
  ...READER_VISUAL_TOOLS,
  ...DOCUMENT_TOOLS,
]

async function withCodemodeServer(
  mode: MontreeMcpCodeMode,
  readSnapshot: (resource: string, args?: Record<string, unknown>) => Promise<string>,
  run: (client: Client) => Promise<void>,
  health?: McpConnectionHealth,
  documentProfile: MontreeMcpDocumentProfile = 'all',
) {
  const { factory } = createScopedToolServer(
    'test',
    { readSnapshot },
    'full',
    { getCodeMode: () => mode, getDocumentProfile: () => documentProfile, health },
  )
  const server = factory()
  const client = new Client({ name: 'montree-codemode-test', version: '1' })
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

describe('montree_codemode tool filtering and annotations', () => {
  it('returns null when mode is off', () => {
    expect(selectCodemodeTools(ALL_FULL_TOOLS, 'off')).toEqual([])
    expect(createMontreeCodemodeDefinition(ALL_FULL_TOOLS, 'off')).toBeNull()
  })

  it('read-only mode includes only readOnlyHint tools and excludes UI card and write tools', () => {
    const selected = selectCodemodeTools(ALL_FULL_TOOLS, 'read-only').map((t) => t.name)
    expect(selected).toContain('montree_read')
    expect(selected).toContain('montree_text_read')
    expect(selected).toContain('montree_table_read')
    expect(selected).toContain('montree_ppt_read')
    expect(selected).toContain('montree_list_images')
    expect(selected).toContain('montree_browser_diagnostics')
    // Write tools excluded
    expect(selected).not.toContain('montree_text_edit')
    expect(selected).not.toContain('montree_document_save')
    expect(selected).not.toContain('montree_create_bookmark')
    // Direct UI card / proposal tools excluded
    expect(selected).not.toContain('montree_present')
    expect(selected).not.toContain('montree_render_ui')
    expect(selected).not.toContain('montree_patch_ui')
    expect(selected).not.toContain('montree_generate_diagram')
    expect(selected).not.toContain('montree_propose_mark')
    expect(selected).not.toContain('montree_suggest_chapters')
    expect(selected).not.toContain('montree_text_propose')

    const def = createMontreeCodemodeDefinition(ALL_FULL_TOOLS, 'read-only')
    expect(def?.name).toBe(MONTREE_CODEMODE_TOOL_NAME)
    expect(def?.description).toContain('montree_inspect_content({query, limit?})')
    expect(def?.description).toContain('montree_cross_reference({entityName, maxPerChapter?})')
    expect(def?.description).toContain('montree_list_marks({filter?, limit?, offset?})')
    expect(def?.description).toContain('montree_get_selection()')
    expect(formatCodemodeParamHint({
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'string' }, c: { type: 'string' }, d: { type: 'string' } },
      required: ['c'],
    }, 2)).toBe('({c, a?, ...})')
    expect(def?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    })
  })

  it('full mode includes write tools, keeps UI card tools direct-only, and sets destructive annotations', () => {
    const selected = selectCodemodeTools(ALL_FULL_TOOLS, 'full').map((t) => t.name)
    expect(selected).toContain('montree_read')
    expect(selected).toContain('montree_text_edit')
    expect(selected).toContain('montree_document_save')
    expect(selected).not.toContain('montree_present')
    expect(selected).not.toContain('montree_propose_mark')
    expect(selected).not.toContain('montree_text_propose')

    const def = createMontreeCodemodeDefinition(ALL_FULL_TOOLS, 'full')
    expect(def?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
    })
  })

  it('prunes format-specific write tools by document profile while keeping core read tools top-level', () => {
    expect(resolveMontreeMcpDocumentProfile('docx')).toBe('docx')
    expect(resolveMontreeMcpDocumentProfile('html')).toBe('text')
    expect(resolveMontreeMcpDocumentProfile('pdf')).toBe('reader')
    expect(resolveMontreeMcpDocumentProfile('epub')).toBe('reader')
    expect(resolveMontreeMcpDocumentProfile('mobi')).toBe('reader')
    expect(resolveMontreeMcpDocumentProfile('web')).toBe('reader')
    expect(normalizeMontreeMcpDocumentProfile('docx')).toBe('docx')

    const reader = createMontreeToolCatalog(ALL_FULL_TOOLS, 'read-only', 'reader').tools.map(t => t.name)
    expect(reader).toEqual(expect.arrayContaining([
      'montree_read', 'montree_get_selection', 'montree_capture_viewport', 'montree_present', 'montree_patch_ui', MONTREE_CODEMODE_TOOL_NAME,
    ]))
    expect(reader).not.toContain('montree_render_ui')
    expect(reader).not.toContain('montree_generate_diagram')
    expect(reader).not.toContain('montree_ppt_edit')
    expect(reader).not.toContain('montree_table_edit')
    expect(reader).not.toContain('montree_text_edit')
    expect(reader).not.toContain('montree_docx_edit_text')
    expect(reader).not.toContain('montree_document_save')
    expect(reader).not.toContain('montree_document_undo')
    expect(reader).not.toContain('montree_list_marks')

    const text = createMontreeToolCatalog(ALL_FULL_TOOLS, 'read-only', 'text').tools.map(t => t.name)
    expect(text).toEqual(expect.arrayContaining(['montree_read', 'montree_text_edit', 'montree_text_propose', 'montree_document_save', 'montree_document_undo']))
    expect(text).not.toContain('montree_ppt_edit')
    expect(text).not.toContain('montree_table_edit')
    expect(text).not.toContain('montree_docx_edit_text')

    const table = createMontreeToolCatalog(ALL_FULL_TOOLS, 'read-only', 'table').tools.map(t => t.name)
    expect(table).toEqual(expect.arrayContaining(['montree_read', 'montree_table_edit', 'montree_document_save']))
    expect(table).not.toContain('montree_ppt_edit')
    expect(table).not.toContain('montree_text_edit')
    expect(table).not.toContain('montree_docx_edit_text')

    const pptx = createMontreeToolCatalog(ALL_FULL_TOOLS, 'read-only', 'pptx').tools.map(t => t.name)
    expect(pptx).toEqual(expect.arrayContaining(['montree_read', 'montree_ppt_edit', 'montree_ppt_design_edit', 'montree_document_save']))
    expect(pptx).not.toContain('montree_table_edit')
    expect(pptx).not.toContain('montree_text_edit')
    expect(pptx).not.toContain('montree_docx_edit_text')

    const docx = createMontreeToolCatalog(ALL_FULL_TOOLS, 'read-only', 'docx').tools.map(t => t.name)
    expect(docx).toEqual(expect.arrayContaining(['montree_read', 'montree_docx_edit_text', 'montree_document_save', 'montree_document_undo']))
    expect(docx).not.toContain('montree_ppt_edit')
    expect(docx).not.toContain('montree_table_edit')
    expect(docx).not.toContain('montree_text_edit')
    expect(docx).not.toContain('montree_text_propose')

    const docxFull = createMontreeToolCatalog(ALL_FULL_TOOLS, 'full', 'docx').tools.map(t => t.name)
    expect(docxFull).toContain(MONTREE_CODEMODE_TOOL_NAME)
    expect(docxFull).not.toContain('montree_docx_edit_text')
    expect(docxFull).not.toContain('montree_document_save')
    expect(docxFull).not.toContain('montree_document_undo')
  })
})

  it('keeps Word and HTML write tools deferred for the reader profile under full Code Mode', () => {
    const topLevel = createMontreeToolCatalog(ALL_FULL_TOOLS, 'full', 'reader').tools.map((tool) => tool.name)
    expect(topLevel).toEqual(expect.arrayContaining([
      'montree_read', 'montree_get_selection', 'montree_capture_viewport', 'montree_present', MONTREE_CODEMODE_TOOL_NAME,
    ]))
    expect(topLevel).not.toContain('montree_text_edit')
    expect(topLevel).not.toContain('montree_docx_read')
    expect(topLevel).not.toContain('montree_docx_edit_text')
    expect(topLevel).not.toContain('montree_document_save')
    expect(topLevel).not.toContain('montree_document_undo')
    expect(topLevel).not.toContain('montree_ppt_edit')

    const catalog = selectCodemodeTools(ALL_FULL_TOOLS, 'full').map((tool) => tool.name)
    expect(catalog).toContain('montree_text_edit')
    expect(catalog).toContain('montree_docx_read')
    expect(catalog).toContain('montree_docx_edit_text')
    expect(catalog).toContain('montree_document_save')
    expect(catalog).toContain('montree_document_undo')
    expect(catalog).not.toContain('montree_text_propose')

    const definition = createMontreeCodemodeDefinition(ALL_FULL_TOOLS, 'full')
    expect(definition?.description).toContain('montree_docx_edit_text')
    expect(definition?.description).toContain('montree_text_edit')
  })

describe('montree_codemode QuickJS sandbox integration', () => {
  it('does not expose montree_codemode when mode is off', async () => {
    const readSnapshot = vi.fn(async () => 'ok')
    await withCodemodeServer('off', readSnapshot, async (client) => {
      const { tools } = await client.listTools()
      expect(tools.map(tool => tool.name)).toEqual(ALL_FULL_TOOLS.map(tool => tool.name))
    })
  })

  it('full Code Mode + reader profile keeps write tools in the catalog, not tools/list', async () => {
    const readSnapshot = vi.fn(async (resource: string) => `snap:${resource}`)
    await withCodemodeServer('full', readSnapshot, async (client) => {
      const { tools } = await client.listTools()
      const names = tools.map((tool) => tool.name)
      expect(names).toEqual(expect.arrayContaining([MONTREE_CODEMODE_TOOL_NAME, 'montree_read']))
      expect(names).not.toContain('montree_text_edit')
      expect(names).not.toContain('montree_docx_read')
      expect(names).not.toContain('montree_docx_edit_text')
      expect(names).not.toContain('montree_document_save')

      const res = await client.callTool({
        name: MONTREE_CODEMODE_TOOL_NAME,
        arguments: {
          code: `
            const names = ALL_TOOLS.map(tool => tool.name);
            const sig = await describeTool('montree_docx_edit_text');
            const edited = await tools.montree_docx_edit_text({ documentPath: '/a.docx', revision: 1, expectedCount: 1, edits: [{ paragraphId: 'p1', expectedText: 'A', text: 'B' }] });
            return { names, hasSig: sig.includes('expectedText'), edited };
          `,
        },
      })
      expect(res.isError).toBeUndefined()
      const payload = JSON.parse(res.content.filter((block) => block.type === 'text').at(-1)!.text)
      expect(payload.names).toEqual(expect.arrayContaining(['montree_docx_read', 'montree_docx_edit_text']))
      expect(payload.hasSig).toBe(true)
      expect(payload.edited).toBe('snap:docx-edit')
      expect(readSnapshot).toHaveBeenCalledWith('docx-edit', expect.objectContaining({ documentPath: '/a.docx' }))
    }, undefined, 'reader')
  }, 20_000)

  it('executes parallel read-only calls, describeTool, and persistent store in read-only mode', async () => {
    const readSnapshot = vi.fn(async (resource: string) => `snap:${resource}`)
    await withCodemodeServer('read-only', readSnapshot, async (client) => {
      const { tools } = await client.listTools()
      const names = tools.map(tool => tool.name)
      expect(names).toEqual(expect.arrayContaining([
        MONTREE_CODEMODE_TOOL_NAME, 'montree_read', 'montree_get_selection', 'montree_text_edit',
        'montree_text_propose', 'montree_present', 'montree_capture_viewport',
      ]))
      expect(names).not.toContain('montree_list_marks')
      expect(names).not.toContain('montree_inspect_content')
      expect(JSON.stringify(tools).length).toBeLessThan(JSON.stringify(ALL_FULL_TOOLS).length)

      const res1 = await client.callTool({
        name: MONTREE_CODEMODE_TOOL_NAME,
        arguments: {
          code: `
            const [toc, vp] = await Promise.all([
              tools.montree_read({ scope: 'toc' }),
              tools.montree_read({ scope: 'viewport' }),
            ]);
            const sig = await describeTool('montree_read');
            store('lastToc', toc);
            text(toc + '|' + vp);
            return {
              hasSig: sig.includes('montree_read'),
              listedInSandbox: ALL_TOOLS.some(tool => tool.name === 'montree_read'),
              hasWriteTool: 'montree_text_edit' in tools
            };
          `,
        },
      })
      expect(res1.isError).toBeUndefined()
      const texts1 = res1.content.filter((b) => b.type === 'text').map((b) => b.text)
      expect(texts1[0]).toBe('snap:toc.json|snap:viewport.txt')
      expect(JSON.parse(texts1[1]!)).toEqual({ hasSig: true, listedInSandbox: true, hasWriteTool: false })

      const res2 = await client.callTool({
        name: MONTREE_CODEMODE_TOOL_NAME,
        arguments: { code: `return load('lastToc');` },
      })
      expect(res2.isError).toBeUndefined()
      expect(res2.content).toEqual([{ type: 'text', text: 'snap:toc.json' }])

      // An already-running Agent may still have an older direct schema cached.
      expect(await client.callTool({ name: 'montree_read', arguments: { scope: 'toc' } }))
        .toMatchObject({ content: [{ type: 'text', text: 'snap:toc.json' }] })
    })
  }, 20_000)

  it('validates nested tool arguments before invoking readSnapshot', async () => {
    const readSnapshot = vi.fn(async () => 'ok')
    await withCodemodeServer('read-only', readSnapshot, async (client) => {
      const res = await client.callTool({
        name: MONTREE_CODEMODE_TOOL_NAME,
        arguments: {
          code: `
            try {
              await tools.montree_read({ scope: 'invalid-scope' });
              return 'unexpected';
            } catch (err) {
              return err.message;
            }
          `,
        },
      })
      expect(res.isError).toBeUndefined()
      expect(readSnapshot).not.toHaveBeenCalled()
      expect((res.content[0] as { text: string }).text).toContain('工具参数无效（montree_read）')

      const crossRefErr = await client.callTool({
        name: MONTREE_CODEMODE_TOOL_NAME,
        arguments: {
          code: `
            try {
              await tools.montree_cross_reference({ query: '支部建在连上' });
              return 'unexpected';
            } catch (err) {
              return err.message;
            }
          `,
        },
      })
      expect(crossRefErr.isError).toBeUndefined()
      expect(readSnapshot).not.toHaveBeenCalled()
      const errText = (crossRefErr.content[0] as { text: string }).text
      expect(errText).toContain('工具参数无效（montree_cross_reference）')
      expect(errText).toContain('montree_cross_reference({entityName, maxPerChapter?})')
    })
  }, 20_000)

  it('enforces @options validation and output token truncation', async () => {
    const readSnapshot = vi.fn(async () => 'x'.repeat(2500))
    const health = new McpConnectionHealth()
    await withCodemodeServer('read-only', readSnapshot, async (client) => {
      const badOptions = await client.callTool({
        name: MONTREE_CODEMODE_TOOL_NAME,
        arguments: {
          code: `// @options: {"unknown": true}\nreturn 1;`,
        },
      })
      expect(badOptions.isError).toBe(true)

      const truncated = await client.callTool({
        name: MONTREE_CODEMODE_TOOL_NAME,
        arguments: {
          code: `// @options: {"max_output_tokens": 250}\nconst data = await tools.montree_read({ scope: 'viewport' });\ntext(data);`,
        },
      })
      expect(truncated.isError).toBeUndefined()
      const joined = truncated.content.filter((b) => b.type === 'text').map((b) => b.text).join('')
      expect(joined).toContain('截断')
      expect((truncated.content[0] as { text: string }).text.length).toBe(1000)
    }, health)
    expect(health.getToolUsage()).toMatchObject([
      { name: MONTREE_CODEMODE_TOOL_NAME, directCalls: 2, failures: 1, outputLimits: 1 },
      { name: 'montree_read', scriptCalls: 1, returnedTextBytes: 0 },
    ])
  }, 20_000)

  it('bounds default output and search hits, with a caller override for search', async () => {
    const readSnapshot = vi.fn(async () => 'x')
    await withCodemodeServer('read-only', readSnapshot, async (client) => {
      const argumentsFor = (code: string) => ({ name: MONTREE_CODEMODE_TOOL_NAME, arguments: { code } })
      const result = await client.callTool(argumentsFor("return 'x'.repeat(11999) + '😀'"))
      expect(result.content).toEqual([
        { type: 'text', text: 'x'.repeat(11999) },
        { type: 'text', text: expect.stringContaining('12000 字符截断') },
      ])
      await client.callTool(argumentsFor("return await tools.montree_read({ scope: 'search', query: '关键词' })"))
      expect(readSnapshot).toHaveBeenLastCalledWith('search', { query: '关键词', limit: 8 })
      await client.callTool(argumentsFor("return await tools.montree_read({ scope: 'search', query: '关键词', limit: 20 })"))
      expect(readSnapshot).toHaveBeenLastCalledWith('search', { query: '关键词', limit: 20 })
      await client.callTool(argumentsFor("return await tools.montree_read({ scope: 'toc' })"))
      expect(readSnapshot).toHaveBeenLastCalledWith('toc.json', { full: true })
      await client.callTool(argumentsFor("return await tools.montree_read({ scope: 'toc', flatIndex: 10 })"))
      expect(readSnapshot).toHaveBeenLastCalledWith('toc.json', { flatIndex: 10 })
    })
  }, 20_000)

  it('allows chaining read and edit tools in full mode', async () => {
    const readSnapshot = vi.fn(async (resource: string) => {
      if (resource === 'text-read') return JSON.stringify({ revision: 2 })
      return JSON.stringify({ applied: true, resource })
    })
    await withCodemodeServer('full', readSnapshot, async (client) => {
      const { tools } = await client.listTools()
      const names = tools.map((tool) => tool.name)
      expect(names.sort()).toEqual([
        'montree_capture_viewport',
        MONTREE_CODEMODE_TOOL_NAME,
        'montree_get_selection',
        'montree_patch_ui',
        'montree_present',
        'montree_propose_mark',
        'montree_read',
        'montree_suggest_chapters',
        'montree_text_propose',
      ])
      expect(names).not.toContain('montree_render_ui')
      expect(names).not.toContain('montree_generate_diagram')
      expect(names).not.toContain('montree_text_edit')
      expect(names).not.toContain('montree_ppt_edit')
      expect(names).not.toContain('montree_table_edit')

      const res = await client.callTool({
        name: MONTREE_CODEMODE_TOOL_NAME,
        arguments: {
          code: `
            const meta = JSON.parse(await tools.montree_text_read({ documentPath: '/a.md' }));
            const edit = await tools.montree_text_edit({
              documentPath: '/a.md',
              revision: meta.revision,
              expectedCount: 1,
              edits: [{ from: 0, to: 1, expectedText: 'a', text: 'b' }],
            });
            return edit;
          `,
        },
      })
      expect(res.isError).toBeUndefined()
      expect((res.content[0] as { text: string }).text).toContain('"applied":true')
      expect(readSnapshot).toHaveBeenCalledWith('text-read', expect.objectContaining({ documentPath: '/a.md' }))
      expect(readSnapshot).toHaveBeenCalledWith('text-edit', expect.objectContaining({ documentPath: '/a.md', revision: 2 }))
    })
  }, 20_000)

  it('supports searchTools, batch describeTool, and readResource in QuickJS sandbox', async () => {
    const readSnapshot = vi.fn(async (resource: string) => {
      if (resource === 'selection') {
        return JSON.stringify({
          selection: '选中段落',
          excerpt: '前后句上下文 选中段落',
          expanded: true,
          selectionLength: 4,
        })
      }
      return JSON.stringify({ toc: [{ label: 'Ch1' }] })
    })
    await withCodemodeServer('read-only', readSnapshot, async (client) => {
      const res = await client.callTool({
        name: MONTREE_CODEMODE_TOOL_NAME,
        arguments: {
          code: `
            const found = JSON.parse(await searchTools('read'));
            const docs = await describeTool(['montree_read', 'montree_get_selection']);
            const selObj = await tools.montree_get_selection();
            const [guide, toc] = await Promise.all([
              readResource('montree://guides/present/react-artifact'),
              readResource('montree://document/toc'),
            ]);
            return {
              foundRead: found.some(item => item.name === 'montree_read' && typeof item.params === 'string' && item.params.includes('scope')),
              hasBothDocs: docs.includes('montree_read') && docs.includes('montree_get_selection'),
              hasTypedOutput: docs.includes('selectionLength'),
              structuredSelection: selObj.selection,
              hasGuide: guide.includes('react-artifact'),
              hasToc: toc.includes('Ch1'),
            };
          `,
        },
      })
      expect(res.isError).toBeUndefined()
      expect(JSON.parse((res.content[0] as { text: string }).text)).toEqual({
        foundRead: true,
        hasBothDocs: true,
        hasTypedOutput: true,
        structuredSelection: '选中段落',
        hasGuide: true,
        hasToc: true,
      })
    })
  }, 20_000)

  it('hides montree_render_ui from top-level tools/list, exposes inline catalog on montree_patch_ui, and keeps direct montree_render_ui calls compatible', async () => {
    const readSnapshot = vi.fn(async () => {
      throw new Error('should not call readSnapshot')
    })
    await withCodemodeServer('read-only', readSnapshot, async (client) => {
      const listed = await client.listTools()
      expect(listed.tools.find((t) => t.name === 'montree_render_ui')).toBeUndefined()
      const patchUiTool = listed.tools.find((t) => t.name === 'montree_patch_ui')
      expect(patchUiTool).toBeTruthy()
      expect(patchUiTool?.description).toContain('```gen-ui')
      expect(patchUiTool?.description).toContain('children')
      expect(patchUiTool?.description).toContain('Stepper')
      expect(patchUiTool?.description).toContain('SvgVisual')

      const ok = await client.callTool({
        name: 'montree_render_ui',
        arguments: {
          title: '性能趋势',
          root: 'root',
          elements: {
            root: { type: 'Stack', children: ['c1'] },
            c1: {
              type: 'Chart',
              props: {
                chartType: 'bar',
                xKey: 'label',
                data: [{ label: 'v1', ms: 120 }, { label: 'v2', ms: 18 }],
              },
            },
          },
        },
      })
      expect(ok.isError).toBeUndefined()
      expect(readSnapshot).not.toHaveBeenCalled()
      const parsed = JSON.parse((ok.content[0] as { text: string }).text)
      expect(parsed.schemaVersion).toBe(1)
      expect(parsed.kind).toBe('gen-ui')
      expect(parsed.id).toMatch(/^present-gen-ui-/)
      expect(parsed.spec.root).toBe('root')

      const invalid = await client.callTool({
        name: 'montree_render_ui',
        arguments: {
          title: '缺少根节点',
          root: 'missing',
          elements: { other: { type: 'Text', props: { content: 'hi' } } },
        },
      })
      expect(invalid.isError).toBe(true)
      expect((invalid.content[0] as { text: string }).text).toContain('missing')
      expect((invalid.content[0] as { text: string }).text).toContain('修正提示')
    })
  })

  it('filters montree_render_ui and narrows montree_present when generativeUiEnabled is false across read-only and off modes', () => {
    for (const mode of ['read-only', 'off'] as const) {
      const { tools, codemode } = createMontreeToolCatalog(ALL_FULL_TOOLS, mode, 'all', false)
      const names = tools.map((t) => t.name)
      expect(names).not.toContain('montree_render_ui')
      expect(names).not.toContain('montree_patch_ui')
      expect(names).toContain('montree_generate_diagram')
      if (mode === 'off') {
        expect(names).toContain('montree_diagram_guide')
        expect(names).toContain('montree_present_guide')
      } else {
        expect(codemode?.description).toContain('montree_diagram_guide')
        expect(codemode?.description).not.toContain('montree_render_ui')
        expect(codemode?.description).not.toContain('montree_patch_ui')
      }
      const presentTool = tools.find((t) => t.name === 'montree_present')
      expect(presentTool).toBeTruthy()
      const props = presentTool?.inputSchema?.properties as Record<string, { enum?: string[] }>
      expect(props.kind?.enum).toEqual(['preset', 'chapter-comparison'])
      expect(props.source).toBeUndefined()
      expect(props.css).toBeUndefined()
      expect(props.html).toBeUndefined()
      expect(props.chrome).toBeUndefined()
      expect(props.initialHeight).toBeUndefined()
      expect(props.ui).toBeUndefined()
    }
    // Original DOCUMENT_TOOLS remains untouched
    const originalPresent = DOCUMENT_TOOLS.find((t) => t.name === 'montree_present')!
    const origProps = originalPresent.inputSchema.properties as Record<string, { enum?: string[] }>
    expect(origProps.kind?.enum).toContain('react-artifact')
    expect(origProps.source).toBeDefined()
  })

  it('narrows montree_present schema to sandbox-only for non-reader profiles when GenUI is ON, and keeps reading presets for reader/all profiles', () => {
    for (const profile of ['text', 'table', 'pptx', 'docx'] as const) {
      const { tools } = createMontreeToolCatalog(ALL_FULL_TOOLS, 'read-only', profile, true)
      const presentTool = tools.find((t) => t.name === 'montree_present')
      expect(presentTool).toBeTruthy()
      const props = presentTool?.inputSchema?.properties as Record<string, { enum?: string[] }>
      expect(props.kind?.enum).toEqual(['react-artifact', 'html-artifact'])
      expect(Object.keys(props).sort()).toEqual([
        'chrome',
        'css',
        'html',
        'initialHeight',
        'kind',
        'source',
        'summary',
        'title',
      ])
      expect(props.preset).toBeUndefined()
      expect(props.chapters).toBeUndefined()
      expect(props.citations).toBeUndefined()
      expect(props.questions).toBeUndefined()
      expect(props.diagramType).toBeUndefined()
    }

    for (const profile of ['reader', 'all'] as const) {
      const { tools } = createMontreeToolCatalog(ALL_FULL_TOOLS, 'read-only', profile, true)
      const presentTool = tools.find((t) => t.name === 'montree_present')
      const props = presentTool?.inputSchema?.properties as Record<string, { enum?: string[] }>
      expect(props.kind?.enum).toEqual(['preset', 'chapter-comparison', 'html-artifact', 'react-artifact'])
      expect(props.preset).toBeDefined()
      expect(props.chapters).toBeDefined()
      expect(props.source).toBeDefined()
      expect(props.chrome).toBeDefined()
    }
  })
})
