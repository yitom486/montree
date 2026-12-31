// @vitest-environment happy-dom
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GenUiCard } from '@yitom/chat-ui/gen-ui'
import type { PresentGenUi } from '@yitom/contracts'
import { MONTREE_GEN_UI_HOST_CATALOG } from './montree-gen-ui-catalog'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const mockOpenChapter = vi.fn(async (..._args: unknown[]) => true)
const mockEmitHighlight = vi.fn((..._args: unknown[]) => {})
const mockInsertMarkdown = vi.fn((..._args: unknown[]) => 'inserted' as const)
const mockCanInsert = vi.fn((..._args: unknown[]) => true)

vi.mock('@/lib/agent/mark-proposal-failure', () => ({
  openChapterForMarkRecovery: (...args: unknown[]) => mockOpenChapter(...args),
}))

vi.mock('@/lib/reader/marks/mark-linkage', () => ({
  emitAnchorHighlight: (...args: unknown[]) => mockEmitHighlight(...args),
}))

vi.mock('@/lib/agent/gen-ui-persist', () => ({
  canInsertGenUiToActiveEditor: (...args: unknown[]) => mockCanInsert(...args),
  insertMarkdownIntoActiveEditor: (...args: unknown[]) => mockInsertMarkdown(...args),
}))

vi.mock('@/stores/active-document-store', () => ({
  useActiveDocumentStore: Object.assign(
    (selector: (s: { filePath: string | null }) => unknown) => selector({ filePath: '/tmp/book.md' }),
    { getState: () => ({ filePath: '/tmp/book.md' }) },
  ),
}))

vi.mock('@/stores/reader-navigation-store', () => ({
  useReaderNavigationStore: {
    getState: () => ({
      units: [{ label: '第一章 导论', href: 'ch1.xhtml' }],
    }),
  },
}))

describe('MONTREE_GEN_UI_HOST_CATALOG', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    mockOpenChapter.mockClear()
    mockEmitHighlight.mockClear()
    mockInsertMarkdown.mockClear()
    mockCanInsert.mockReturnValue(true)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it('renders old aliases and native expressions while isolating an invalid extension', () => {
    const result: PresentGenUi = {
      schemaVersion: 1, kind: 'gen-ui', id: 'compat', title: '兼容扩展',
      spec: {
        root: 'group', state: { quote: '兼容摘录', chapter: 2, draft: '修改稿' },
        elements: {
          group: { type: 'Stack', children: ['ev', 'patch', 'bad'] },
          ev: { type: 'Evidence', props: { quote: '{{quote}}', chapter: '第 {{chapter}} 章' } },
          patch: { type: 'DocPatchPreview', props: { original: '原稿', content: '{{draft}}' } },
          bad: { type: 'DocPatchPreview', props: { after: ['invalid'] } },
        },
      },
    }
    act(() => root.render(createElement(GenUiCard, { result, catalog: MONTREE_GEN_UI_HOST_CATALOG })))
    expect(container.textContent).toContain('兼容摘录')
    expect(container.textContent).toContain('第 2 章')
    expect(container.textContent).toContain('原稿')
    expect(container.textContent).toContain('修改稿')
    expect(container.textContent).toContain('DocPatchPreview 参数不完整或类型不匹配')
  })

  it('renders Evidence and DocPatchPreview via host catalog and invokes locate / insert handlers', async () => {
    const res: PresentGenUi = {
      schemaVersion: 1,
      kind: 'gen-ui',
      id: 'present-gen-ui-host-1',
      title: '宿主扩展卡',
      spec: {
        root: 'root',
        elements: {
          root: { type: 'Stack', children: ['ev', 'patch'] },
          ev: {
            type: 'Evidence',
            props: {
              chapterLabel: '第一章 导论',
              excerpt: '结构决定功能。',
              note: '关键命题',
            },
          },
          patch: {
            type: 'DocPatchPreview',
            props: {
              title: '结论段改写',
              before: '旧表述',
              after: '新表述：结构决定功能与演化路径。',
            },
          },
        },
      },
    }

    act(() => {
      root.render(createElement(GenUiCard, { result: res, catalog: MONTREE_GEN_UI_HOST_CATALOG }))
    })

    const evidenceEl = container.querySelector('[data-testid="gen-ui-evidence"]')
    expect(evidenceEl?.textContent).toContain('结构决定功能。')
    const locateBtn = Array.from(evidenceEl!.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('定位原文'),
    )
    await act(async () => {
      locateBtn?.click()
      await Promise.resolve()
    })
    expect(mockOpenChapter).toHaveBeenCalledWith(0, '结构决定功能。')
    expect(mockEmitHighlight).toHaveBeenCalledWith('结构决定功能。')

    const patchEl = container.querySelector('[data-testid="gen-ui-doc-patch"]')
    expect(patchEl?.textContent).toContain('新表述：结构决定功能与演化路径。')
    const insertBtn = Array.from(patchEl!.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('插入文档'),
    )
    act(() => {
      insertBtn?.click()
    })
    expect(mockInsertMarkdown).toHaveBeenCalledWith('/tmp/book.md', '新表述：结构决定功能与演化路径。')
  })
})
