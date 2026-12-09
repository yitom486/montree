// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import {
  CARD_TOOL_MAX_RESULT_BYTES,
  executeCardHostAction,
  executeCardReadOnlyTool,
} from './card-host-bridge'
import { useActiveDocumentStore } from '@/stores/active-document-store'
import { useGenUiCanvasStore } from '@/stores/gen-ui-canvas-store'
import { useReaderNavigationStore } from '@/stores/reader-navigation-store'

const mockOpenChapter = vi.fn(async (..._args: unknown[]) => true)
const mockEmitHighlight = vi.fn((..._args: unknown[]) => {})
const mockInsertMarkdown = vi.fn((..._args: unknown[]) => 'inserted' as 'inserted' | 'proposed')
const mockCanInsert = vi.fn((..._args: unknown[]) => true)
const mockCanSaveBookCard = vi.fn((..._args: unknown[]) => true)
const mockCreateReadingMark = vi.fn(async (..._args: unknown[]) => ({
  ok: true as const,
  value: { id: 'mark-1' },
}))

vi.mock('@/lib/agent/mark-proposal-failure', () => ({
  openChapterForMarkRecovery: (...args: unknown[]) => mockOpenChapter(...args),
}))

vi.mock('@/lib/reader/marks/mark-linkage', () => ({
  emitAnchorHighlight: (...args: unknown[]) => mockEmitHighlight(...args),
}))

vi.mock('@/lib/agent/gen-ui-persist', () => ({
  canInsertGenUiToActiveEditor: (...args: unknown[]) => mockCanInsert(...args),
  canSaveGenUiAsBookCard: (...args: unknown[]) => mockCanSaveBookCard(...args),
  insertMarkdownIntoActiveEditor: (...args: unknown[]) => mockInsertMarkdown(...args),
}))

vi.mock('@/api/reading-marks-api', () => ({
  readingMarksApi: {
    create: (...args: unknown[]) => mockCreateReadingMark(...args),
  },
}))

describe('card-host-bridge', () => {
  beforeEach(() => {
    mockOpenChapter.mockClear()
    mockEmitHighlight.mockClear()
    mockInsertMarkdown.mockClear()
    mockCanInsert.mockReset().mockReturnValue(true)
    mockCanSaveBookCard.mockReset().mockReturnValue(true)
    mockCreateReadingMark.mockClear()
    useActiveDocumentStore.setState({ filePath: '/books/sicp.epub' })
    useReaderNavigationStore.setState({
      units: [
        { label: '第一章 构造过程抽象', href: 'ch1.xhtml' },
        { label: '第二章 构造数据抽象', href: 'ch2.xhtml' },
      ] as never,
      nav: { flatIndex: 1, current: { label: '第二章 构造数据抽象', href: 'ch2.xhtml' } } as never,
    })
    useGenUiCanvasStore.getState().closeCard()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    useGenUiCanvasStore.getState().closeCard()
  })

  describe('executeCardReadOnlyTool', () => {
    it('放行只读 montree_read 并按卡片协议格式化返回体（gen-ui / react-artifact / mcp-app）', async () => {
      const resolveSnapshot = vi.fn(async () => JSON.stringify({ unitCount: 2, entries: [{ index: 0, label: '第一章' }] }))

      const genUiRes = await executeCardReadOnlyTool(
        {
          cardId: 'c1',
          kind: 'gen-ui',
          toolName: 'montree_read',
          args: { scope: 'toc', maxLevel: 1 },
          threadId: 't1',
        },
        { resolveSnapshot },
      )
      expect(resolveSnapshot).toHaveBeenCalledWith('toc.json', { maxLevel: 1 })
      expect(genUiRes).toEqual({
        value: { unitCount: 2, entries: [{ index: 0, label: '第一章' }] },
        message: '已获取文档数据',
      })

      const artifactRes = await executeCardReadOnlyTool(
        {
          cardId: 'c2',
          kind: 'react-artifact',
          toolName: 'montree_read',
          args: { scope: 'toc' },
          threadId: 't1',
        },
        { resolveSnapshot },
      )
      expect(artifactRes).toEqual({ unitCount: 2, entries: [{ index: 0, label: '第一章' }] })

      const mcpRes = await executeCardReadOnlyTool(
        {
          cardId: 'c3',
          kind: 'mcp-app',
          toolName: 'montree_read',
          args: { scope: 'toc' },
          threadId: 't1',
        },
        { resolveSnapshot },
      )
      expect(mcpRes).toEqual({
        content: [{ type: 'text', text: JSON.stringify({ unitCount: 2, entries: [{ index: 0, label: '第一章' }] }) }],
        structuredContent: { unitCount: 2, entries: [{ index: 0, label: '第一章' }] },
      })
    })

    it('纯文本快照（viewport）在 react-artifact 下包装为 { text }', async () => {
      const resolveSnapshot = vi.fn(async () => '当前屏幕正文片段')
      const res = await executeCardReadOnlyTool(
        {
          cardId: 'c1',
          kind: 'react-artifact',
          toolName: 'montree_read',
          args: { scope: 'viewport', maxChars: 999999 },
          threadId: 't1',
        },
        { resolveSnapshot },
      )
      expect(resolveSnapshot).toHaveBeenCalledWith('viewport.txt', { maxChars: 20_000 })
      expect(res).toEqual({ text: '当前屏幕正文片段' })
    })

    it('严格拒绝写入、保存、提议、代码沙箱与未知工具', async () => {
      const resolveSnapshot = vi.fn(async () => '{}')
      for (const forbidden of [
        'montree_text_edit',
        'montree_document_save',
        'montree_document_undo',
        'montree_propose_mark',
        'montree_codemode',
        'bash',
        'fs_write',
        '',
      ]) {
        await expect(
          executeCardReadOnlyTool(
            {
              cardId: 'c1',
              kind: 'react-artifact',
              toolName: forbidden,
              args: {},
              threadId: 't1',
            },
            { resolveSnapshot },
          ),
        ).rejects.toThrow('仅允许交互卡片调用只读文档工具')
      }
      expect(resolveSnapshot).not.toHaveBeenCalled()
    })

    it('montree_text_read 自动补全当前活跃文档路径，并拒绝越权跨路径读取', async () => {
      const resolveSnapshot = vi.fn(async () => JSON.stringify({ revision: 3, text: '# Hello' }))
      const res = await executeCardReadOnlyTool(
        {
          cardId: 'c1',
          kind: 'react-artifact',
          toolName: 'montree_text_read',
          args: { target: 'metadata' },
          threadId: 't1',
        },
        { resolveSnapshot, getActiveFilePath: () => '/notes/design.md' },
      )
      expect(resolveSnapshot).toHaveBeenCalledWith('text-read', {
        target: 'metadata',
        documentPath: '/notes/design.md',
      })
      expect(res).toEqual({ revision: 3, text: '# Hello' })

      await expect(
        executeCardReadOnlyTool(
          {
            cardId: 'c1',
            kind: 'react-artifact',
            toolName: 'montree_text_read',
            args: { documentPath: '/etc/passwd' },
            threadId: 't1',
          },
          { resolveSnapshot, getActiveFilePath: () => '/notes/design.md' },
        ),
      ).rejects.toThrow('仅允许读取当前打开的文档')
    })

    it('校验 montree_read 必填参数（非法 scope / 缺 query / 缺章节定位）', async () => {
      const resolveSnapshot = vi.fn(async () => '{}')
      await expect(
        executeCardReadOnlyTool(
          { cardId: 'c1', kind: 'gen-ui', toolName: 'montree_read', args: { scope: 'delete' }, threadId: 't1' },
          { resolveSnapshot },
        ),
      ).rejects.toThrow('非法 scope')
      await expect(
        executeCardReadOnlyTool(
          { cardId: 'c1', kind: 'gen-ui', toolName: 'montree_read', args: { scope: 'search', query: '  ' }, threadId: 't1' },
          { resolveSnapshot },
        ),
      ).rejects.toThrow('非空 query')
      await expect(
        executeCardReadOnlyTool(
          { cardId: 'c1', kind: 'gen-ui', toolName: 'montree_read', args: { scope: 'chapter' }, threadId: 't1' },
          { resolveSnapshot },
        ),
      ).rejects.toThrow('flatIndex 或 title')
    })

    it('超过 48KiB 的快照自动安全截断返回 preview', async () => {
      const huge = 'a'.repeat(CARD_TOOL_MAX_RESULT_BYTES + 4096)
      const resolveSnapshot = vi.fn(async () => huge)
      const res = (await executeCardReadOnlyTool(
        { cardId: 'c1', kind: 'react-artifact', toolName: 'montree_read', args: { scope: 'current' }, threadId: 't1' },
        { resolveSnapshot },
      )) as Record<string, unknown>
      expect(res.truncated).toBe(true)
      expect(res.totalBytes).toBe(huge.length)
      expect(typeof res.preview).toBe('string')
      expect((res.preview as string).length).toBeLessThan(CARD_TOOL_MAX_RESULT_BYTES)
    })
  })

  describe('executeCardHostAction', () => {
    const meta = { cardId: 'card-1', kind: 'react-artifact' as const, title: 'SICP 分析', threadId: 't1' }
    const deps = {
      getThreadId: () => 't1',
      onOpenLink: vi.fn(),
      invalidateReadingMarks: vi.fn(),
    }

    it('locate 动作关闭宽画布、跳转对应章节并高亮原文', async () => {
      useGenUiCanvasStore.getState().openCard({
        cardId: 'card-1',
        threadId: 't1',
        result: {
          schemaVersion: 1,
          kind: 'gen-ui',
          id: 'card-1',
          title: '画布',
          spec: { root: 'r', elements: { r: { type: 'Text', props: { text: 'ok' } } } },
        },
      })
      expect(useGenUiCanvasStore.getState().activeCard).not.toBeNull()

      await executeCardHostAction(
        'locate',
        { chapterLabel: '第一章', excerpt: '过程抽象是核心' },
        meta,
        deps,
      )
      expect(useGenUiCanvasStore.getState().activeCard).toBeNull()
      expect(mockOpenChapter).toHaveBeenCalledWith(0, '过程抽象是核心')
      expect(mockEmitHighlight).toHaveBeenCalledWith('过程抽象是核心')
    })

    it('insert-markdown 调用编辑器插入并按审阅态给出对应提示', async () => {
      useActiveDocumentStore.setState({ filePath: '/notes/a.md' })
      mockInsertMarkdown.mockReturnValueOnce('proposed')
      const toastSpy = vi.spyOn(toast, 'success')

      await executeCardHostAction('insert-markdown', { markdown: '## 结论\n- 要点 1' }, meta, deps)
      expect(mockInsertMarkdown).toHaveBeenCalledWith('/notes/a.md', '## 结论\n- 要点 1')
      expect(toastSpy).toHaveBeenCalledWith('已生成文档插入建议，请在编辑器中确认')
    })

    it('save-card 写入阅读知识卡片并失效 Query 缓存', async () => {
      deps.invalidateReadingMarks.mockClear()
      const toastSpy = vi.spyOn(toast, 'success')

      await executeCardHostAction(
        'save-card',
        { title: '抽象屏障', summary: '接口与实现分离', markdown: '核心要点正文', tags: ['SICP'] },
        meta,
        deps,
      )
      expect(mockCreateReadingMark).toHaveBeenCalledWith(
        expect.objectContaining({
          filePath: '/books/sicp.epub',
          title: '抽象屏障',
          note: '核心要点正文',
          tags: ['知识卡片', '生成式UI', 'SICP'],
        }),
      )
      expect(deps.invalidateReadingMarks).toHaveBeenCalledWith('/books/sicp.epub')
      expect(toastSpy).toHaveBeenCalledWith(expect.stringContaining('抽象屏障'))
    })
  })
})
