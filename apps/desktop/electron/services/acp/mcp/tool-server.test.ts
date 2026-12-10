import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { describe, expect, it, vi } from 'vitest'
import type { MontreeMcpCodeMode, MontreeMcpDocumentProfile } from '../../../../contracts/acp'
import { PresentResultCache } from '../present-result-cache'
import { createScopedToolServer } from './montree-mcp-server'
import { currentSnapshotCallOptions } from './snapshot-call-context'

async function withTools(
  scope: 'full' | 'toc',
  readSnapshot: (resource: string) => Promise<string>,
  run: (client: Client, extra: {
    setMode: (mode: MontreeMcpCodeMode) => void
    setProfile: (profile: MontreeMcpDocumentProfile) => void
    setGenerativeUi: (enabled: boolean) => void
    notify: () => Promise<number>
  }) => Promise<void>,
  initialMode?: MontreeMcpCodeMode,
  initialGenerativeUiEnabled?: boolean,
) {
  let mode: MontreeMcpCodeMode = initialMode ?? 'off'
  let profile: MontreeMcpDocumentProfile = 'all'
  let generativeUiEnabled = initialGenerativeUiEnabled ?? true
  const { factory, notifyToolListChanged } = createScopedToolServer(
    'test',
    { readSnapshot },
    scope,
    initialMode || initialGenerativeUiEnabled !== undefined
      ? { getCodeMode: () => mode, getDocumentProfile: () => profile, getGenerativeUiEnabled: () => generativeUiEnabled }
      : undefined,
  )
  const server = factory()
  const client = new Client({ name: 'montree-test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  try {
    await client.connect(clientTransport)
    await run(client, {
      setMode: (next) => { mode = next },
      setProfile: (next) => { profile = next },
      setGenerativeUi: (next) => { generativeUiEnabled = next },
      notify: notifyToolListChanged,
    })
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
      const invalidRes = await client.callTool({ name: 'montree_inspect_content', arguments: { query: '书签', path: 'other' } })
      expect(invalidRes).toMatchObject({ isError: true })
      expect((invalidRes.content[0] as { text: string }).text).toContain('工具参数无效（montree_inspect_content）')
      expect((invalidRes.content[0] as { text: string }).text).toContain('montree_inspect_content({query, limit?})')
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

  it('exposes guide specs, live document resources, templates, prompts, structuredContent, and hot listChanged in full scope', async () => {
    const readSnapshot = vi.fn(async (resource: string) => {
      if (resource === 'toc.json') return JSON.stringify({ chapterCount: 2, toc: [{ label: '序章' }] })
      return 'ok'
    })
    await withTools('full', readSnapshot, async (client, { setMode, setProfile, notify }) => {
      const { resources } = await client.listResources()
      expect(resources.map(resource => resource.uri)).toEqual([
        'montree://guides/present',
        'montree://guides/markdown',
        'montree://guides/diagram',
        'montree://document/toc',
        'montree://document/viewport',
        'montree://document/selection',
        'montree://document/marks',
      ])
      const present = await client.readResource({ uri: 'montree://guides/present' })
      expect(present.contents[0]).toMatchObject({
        uri: 'montree://guides/present',
        mimeType: 'text/markdown',
        text: expect.stringContaining('react-artifact'),
      })

      const { resourceTemplates } = await client.listResourceTemplates()
      expect(resourceTemplates.map(item => item.uriTemplate)).toEqual([
        'montree://guides/diagram/{diagramType}',
        'montree://guides/present/{topic}',
      ])
      const templated = await client.readResource({ uri: 'montree://guides/diagram/sequence' })
      expect(templated.contents[0]).toMatchObject({
        uri: 'montree://guides/diagram/sequence',
        text: expect.stringContaining('montree_present'),
      })

      const liveToc = await client.readResource({ uri: 'montree://document/toc' })
      expect(liveToc.contents[0]).toMatchObject({
        uri: 'montree://document/toc',
        mimeType: 'application/json',
        text: expect.stringContaining('序章'),
      })
      await expect(client.readResource({ uri: 'montree://guides/missing' })).rejects.toThrow('未知资源 URI')

      const { prompts } = await client.listPrompts()
      expect(prompts.map(item => item.name)).toContain('montree_compare_chapters')
      const promptResult = await client.getPrompt({ name: 'montree_cross_reference', arguments: { entity: 'Raft' } })
      expect(promptResult.messages[0]?.content).toMatchObject({ type: 'text', text: expect.stringContaining('Raft') })
      await expect(client.getPrompt({ name: 'montree_cross_reference', arguments: {} })).rejects.toThrow('缺少必填参数')

      const toolRes = await client.callTool({ name: 'montree_read', arguments: { scope: 'toc' } })
      expect(toolRes.structuredContent).toBeUndefined()
      expect(JSON.parse((toolRes.content[0] as { text: string }).text)).toEqual({
        chapterCount: 2,
        toc: [{ label: '序章' }],
      })

      const listChanged = new Promise<void>(resolve => {
        client.setNotificationHandler('notifications/tools/list_changed', () => {
          resolve()
        })
      })
      expect((await client.listTools()).tools.map(t => t.name)).toContain('montree_text_edit')
      setMode('full')
      expect(await notify()).toBe(1)
      await listChanged
      const updatedTools = (await client.listTools()).tools.map(t => t.name)
      expect(updatedTools).not.toContain('montree_text_edit')
      expect(updatedTools).toContain('montree_codemode')
      expect(updatedTools).toContain('montree_read')
      expect(updatedTools).toContain('montree_get_selection')

      // Switching back to read-only with docx profile exposes Word edit/save while pruning PPT/table/text write tools
      const docxProfileChanged = new Promise<void>(resolve => {
        client.setNotificationHandler('notifications/tools/list_changed', () => resolve())
      })
      setMode('read-only')
      setProfile('docx')
      expect(await notify()).toBe(1)
      await docxProfileChanged
      const docxTools = (await client.listTools()).tools.map(t => t.name)
      expect(docxTools).toEqual(expect.arrayContaining(['montree_read', 'montree_docx_edit_text', 'montree_document_save', 'montree_document_undo']))
      expect(docxTools).not.toContain('montree_ppt_edit')
      expect(docxTools).not.toContain('montree_text_edit')

      // Switching to reader profile prunes PPT/table/text/Word write tools via list_changed
      const profileChanged = new Promise<void>(resolve => {
        client.setNotificationHandler('notifications/tools/list_changed', () => resolve())
      })
      setProfile('reader')
      expect(await notify()).toBe(1)
      await profileChanged
      const readerTools = (await client.listTools()).tools.map(t => t.name)
      expect(readerTools).toContain('montree_read')
      expect(readerTools).not.toContain('montree_ppt_edit')
      expect(readerTools).not.toContain('montree_table_edit')
      expect(readerTools).not.toContain('montree_text_edit')
      expect(readerTools).not.toContain('montree_docx_edit_text')
      expect(readerTools).not.toContain('montree_document_save')
    }, 'read-only')
  })

  it('exposes outputSchema for single-shape tools, forwards progressToken updates, and propagates AbortSignal', async () => {
    let seenSignal: AbortSignal | undefined
    let startSearch!: () => void
    const searchStarted = new Promise<void>(resolve => { startSearch = resolve })
    const readSnapshot = vi.fn(async (resource: string) => {
      const opts = currentSnapshotCallOptions()
      seenSignal = opts?.signal
      if (resource === 'toc.json') return JSON.stringify({ toc: [] })
      if (resource === 'selection') {
        return JSON.stringify({ selection: '词条', excerpt: '前后 词条 后文', expanded: true, selectionLength: 2 })
      }
      if (resource === 'search') {
        opts?.onProgress?.({ progress: 1, total: 3, message: '第 1 章' })
        startSearch()
        await new Promise<void>((resolve, reject) => {
          if (opts?.signal?.aborted) { reject(new Error('cancelled')); return }
          opts?.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
        })
      }
      return 'ok'
    })

    await withTools('full', readSnapshot, async (client) => {
      const { tools } = await client.listTools()
      const selectionTool = tools.find(tool => tool.name === 'montree_get_selection')
      const inspectTool = tools.find(tool => tool.name === 'montree_inspect_content')
      expect(selectionTool?.outputSchema).toMatchObject({ type: 'object', required: expect.arrayContaining(['selection']) })
      expect(inspectTool?.outputSchema).toMatchObject({ type: 'object', required: expect.arrayContaining(['query', 'hits']) })

      const sel = await client.callTool({ name: 'montree_get_selection' })
      expect(sel.structuredContent).toEqual({
        selection: '词条',
        excerpt: '前后 词条 后文',
        expanded: true,
        selectionLength: 2,
      })

      const progressEvents: unknown[] = []
      const abortController = new AbortController()
      const callPromise = client.callTool(
        { name: 'montree_read', arguments: { scope: 'search', query: '词条' } },
        {
          signal: abortController.signal,
          onprogress: (p) => progressEvents.push(p),
        },
      )
      await searchStarted
      await expect.poll(() => progressEvents.length).toBe(1)
      expect(progressEvents[0]).toMatchObject({ progress: 1, total: 3, message: '第 1 章' })
      abortController.abort()
      await expect(callPromise).rejects.toThrow()
      expect(seenSignal?.aborted).toBe(true)
    }, 'off')
  })

  it('hot-toggles generative UI catalog, blocks general UI calls when OFF, and preserves reading presets + diagrams', async () => {
    const readSnapshot = vi.fn(async (resource: string) => JSON.stringify({ resource, ok: true }))
    await withTools('full', readSnapshot, async (client, { setGenerativeUi, notify }) => {
      const offTools = (await client.listTools()).tools.map((t) => t.name)
      expect(offTools).not.toContain('montree_render_ui')
      expect(offTools).not.toContain('montree_patch_ui')
      expect(offTools).toContain('montree_present')
      expect(offTools).toContain('montree_generate_diagram')

      const blockedRender = await client.callTool({
        name: 'montree_render_ui',
        arguments: { title: 'x', root: 'r', elements: { r: { type: 'Text', props: { content: 'hi' } } } },
      })
      expect(blockedRender.isError).toBe(true)

      const blockedPatch = await client.callTool({
        name: 'montree_patch_ui',
        arguments: { targetId: 'present-gen-ui-demo', state: { qps: 200 } },
      })
      expect(blockedPatch.isError).toBe(true)

      const blockedReact = await client.callTool({
        name: 'montree_present',
        arguments: { kind: 'react-artifact', title: 'widget', source: 'export default () => null' },
      })
      expect(blockedReact.isError).toBe(true)
      expect(readSnapshot).not.toHaveBeenCalled()

      const allowedQuiz = await client.callTool({
        name: 'montree_present',
        arguments: {
          kind: 'preset',
          preset: 'reading-quiz',
          title: '随堂测验',
          questions: [{ question: '核心观点？', options: ['A', 'B'] }],
        },
      })
      expect(allowedQuiz.isError).toBeUndefined()
      expect(readSnapshot).toHaveBeenCalledWith('present', expect.objectContaining({ kind: 'preset', preset: 'reading-quiz' }))

      const allowedDiagram = await client.callTool({
        name: 'montree_generate_diagram',
        arguments: {
          title: '流程',
          diagramType: 'flowchart',
          mermaidCode: 'flowchart LR\nA-->B',
          summary: '简单流程',
        },
      })
      expect(allowedDiagram.isError).toBeUndefined()
      expect((allowedDiagram.content as Array<{ text?: string }>)[0]?.text).toContain('流程')

      const listChanged = new Promise<void>((resolve) => {
        client.setNotificationHandler('notifications/tools/list_changed', () => resolve())
      })
      setGenerativeUi(true)
      expect(await notify()).toBe(1)
      await listChanged

      const onTools = (await client.listTools()).tools.map((t) => t.name)
      expect(onTools).not.toContain('montree_render_ui')
      expect(onTools).not.toContain('montree_generate_diagram')
      expect(onTools).toContain('montree_patch_ui')
      expect(onTools).toContain('montree_present')

      const rejectedLegacyComponentUi = await client.callTool({
        name: 'montree_present',
        arguments: { kind: 'component-ui', title: 'legacy', ui: { root: { component: 'Text', props: { text: 'hi' } } } },
      })
      expect(rejectedLegacyComponentUi.isError).toBe(true)

      const forgivingRender = await client.callTool({
        name: 'montree_render_ui',
        arguments: {
          title: '嵌套宽容解析',
          type: 'Stack',
          children: [{ type: 'Text', props: { text: '正文' } }],
        },
      })
      expect(forgivingRender.isError).toBeUndefined()
      const rendered = JSON.parse((forgivingRender.content as Array<{ text: string }>)[0]!.text)
      expect(rendered.id).toMatch(/^present-gen-ui-/)

      const patched = await client.callTool({
        name: 'montree_patch_ui',
        arguments: {
          targetId: rendered.id,
          summary: null,
          state: { qps: 300 },
          upsertElements: { badge: { type: 'Badge', props: { label: '已更新' } } },
        },
      })
      expect(patched.isError).toBeUndefined()
      expect(JSON.parse((patched.content as Array<{ text: string }>)[0]!.text)).toMatchObject({
        kind: 'gen-ui-patch',
        targetId: rendered.id,
        patch: {
          summary: null,
          state: { qps: 300 },
        },
      })
    }, 'read-only', false)
  })

  it('dynamically narrows montree_present schema when switching between text and reader document profiles', async () => {
    const readSnapshot = vi.fn(async (resource: string) => JSON.stringify({ resource, ok: true }))
    await withTools('full', readSnapshot, async (client, { setProfile, notify }) => {
      setProfile('text')
      const textPresent = (await client.listTools()).tools.find((t) => t.name === 'montree_present')
      const textProps = textPresent?.inputSchema?.properties as Record<string, { enum?: string[] }>
      expect(textProps.kind?.enum).toEqual(['react-artifact', 'html-artifact'])
      expect(textProps.preset).toBeUndefined()

      // 即使在 text 模式下，后端直调阅读 preset 依然保持兼容
      const directPreset = await client.callTool({
        name: 'montree_present',
        arguments: {
          kind: 'preset',
          preset: 'reading-quiz',
          title: '直调兼容',
          questions: [{ question: '问题？', options: ['甲', '乙'] }],
        },
      })
      expect(directPreset.isError).toBeUndefined()

      const listChanged = new Promise<void>((resolve) => {
        client.setNotificationHandler('notifications/tools/list_changed', () => resolve())
      })
      setProfile('reader')
      expect(await notify()).toBe(1)
      await listChanged

      const readerPresent = (await client.listTools()).tools.find((t) => t.name === 'montree_present')
      const readerProps = readerPresent?.inputSchema?.properties as Record<string, { enum?: string[] }>
      expect(readerProps.kind?.enum).toEqual(['preset', 'chapter-comparison', 'html-artifact', 'react-artifact'])
      expect(readerProps.preset).toBeDefined()
      expect(readerProps.citations).toBeDefined()
    }, 'read-only', true)
  })

  it('returns compact receipt for heavy montree_present / montree_render_ui when onPresentResult caches full result, and keeps chapter-comparison full', async () => {
    const cache = new PresentResultCache()
    const readSnapshot = vi.fn(async (resource: string, args?: Record<string, unknown>) => {
      if (resource === 'present' && args?.kind === 'chapter-comparison') {
        return JSON.stringify({
          schemaVersion: 1,
          kind: 'chapter-comparison',
          id: 'present-chapter-comparison-test1',
          title: '对比卡',
          documentFingerprint: 'fp-test-1',
          chapters: [
            { key: 'c1', label: '第一章' },
            { key: 'c2', label: '第二章' },
          ],
          items: [{ id: 'i1', dimension: '论点', chapterKey: 'c1', excerpt: '原文', verified: true }],
        })
      }
      return '{}'
    })

    const { factory } = createScopedToolServer(
      'test-compact-present',
      { readSnapshot },
      'full',
      {
        onPresentResult: (json, toolCallId) => cache.recordAndCompact(json, toolCallId),
      },
    )
    const server = factory()
    const client = new Client({ name: 'montree-test-compact', version: '1' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    try {
      await client.connect(clientTransport)
      const uiRes = await client.callTool({
        name: 'montree_render_ui',
        arguments: {
          title: '精简回归卡片',
          root: 'root',
          elements: {
            root: { type: 'Text', props: { content: '很长的正文内容' } },
          },
        },
        _meta: { toolCallId: 'call-compact-1' },
      })
      expect(uiRes.isError).toBeUndefined()
      expect(uiRes.structuredContent).toBeUndefined()
      const receipt = JSON.parse((uiRes.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown>
      expect(receipt).toMatchObject({
        schemaVersion: 1,
        kind: 'gen-ui',
        title: '精简回归卡片',
        presented: true,
      })
      expect('spec' in receipt).toBe(false)
      expect(JSON.parse(cache.getByToolCallId('call-compact-1')!).spec).toBeTruthy()

      const cmpRes = await client.callTool({
        name: 'montree_present',
        arguments: {
          kind: 'chapter-comparison',
          title: '对比卡',
          chapters: [{ key: 'c1', label: '第一章' }],
          items: [{ dimension: '论点', chapterKey: 'c1', excerpt: '原文' }],
        },
      })
      expect(cmpRes.isError).toBeUndefined()
      const cmpJson = JSON.parse((cmpRes.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown>
      expect(cmpJson.kind).toBe('chapter-comparison')
      expect(Array.isArray(cmpJson.items)).toBe(true)
    } finally {
      await client.close()
      await server.close()
    }
  })
})
