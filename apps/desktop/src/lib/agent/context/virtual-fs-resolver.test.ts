import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerDocumentTools } from './document-tool-registry'
import { registerReaderContent } from './reader-content-registry'
import {
  beginPromptSelectionCycle,
  clearReaderSelection,
  commitReaderSelection,
} from './reader-selection-registry'
import {
  buildFilteredTocEntries,
  buildTocEntries,
  MARK_NOTE_MAX_CHARS,
  MARKS_DEFAULT_LIMIT,
  MARKS_RESPONSE_MAX_BYTES,
  paginateCompactMarks,
  resolveMontreeSnapshot,
  TOC_AUTO_FOLD_THRESHOLD,
} from './virtual-fs-resolver'

function makeMultiLevelToc(chapters = 20, subsPerChapter = 4, leavesPerSub = 4) {
  const units: Array<{ label: string; level: number; href: string }> = []
  for (let c = 1; c <= chapters; c++) {
    units.push({ label: `第 ${c} 章 主题${c}`, level: 0, href: `OEBPS/ch${c}.xhtml` })
    for (let s = 1; s <= subsPerChapter; s++) {
      units.push({ label: `${c}.${s} 小节`, level: 1, href: `OEBPS/ch${c}.xhtml#s${s}` })
      for (let l = 1; l <= leavesPerSub; l++) {
        units.push({
          label: `${c}.${s}.${l} 细分知识点`,
          level: 2,
          href: `OEBPS/ch${c}.xhtml#s${s}_${l}`,
        })
      }
    }
  }
  return units
}

describe('buildFilteredTocEntries & payload compression', () => {
  it('returns small TOC unfiltered and strips noisy internal EPUB paths while preserving PDF page and HTTP hrefs', () => {
    const res = buildFilteredTocEntries([
      { label: 'EPUB 条目', level: 0, href: 'OEBPS/Text/ch1.xhtml#toc_id_12' },
      { label: 'PDF 条目', level: 0, href: '27' },
      { label: '在线文档', level: 0, href: 'https://example.com/docs/intro' },
    ])

    expect(res.folded).toBe(false)
    expect(res.truncated).toBe(false)
    expect(res.entries).toEqual([
      { index: 0, level: 0, label: 'EPUB 条目' },
      { index: 1, level: 0, label: 'PDF 条目', href: '27' },
      { index: 2, level: 0, label: '在线文档', href: 'https://example.com/docs/intro' },
    ])
  })

  it('auto-folds large multi-level TOC (> 80 entries) with accurate childCount and sharp size reduction', () => {
    const units = makeMultiLevelToc(15, 3, 8) // 15 + 45 + 360 = 420 entries
    expect(units.length).toBe(420)

    const folded = buildFilteredTocEntries(units)
    expect(folded.folded).toBe(true)
    expect(folded.truncated).toBe(false)
    expect(folded.maxLevelReturned).toBe(1) // 15 + 45 = 60 <= 80
    expect(folded.entries).toHaveLength(60)
    expect(folded.hint).toContain('420 条')

    // Every chapter (level 0) hides 3*8 = 24 level-2 leaves; level-1 subsections each hide 8 leaves
    expect(folded.entries[0]).toMatchObject({
      index: 0,
      level: 0,
      label: '第 1 章 主题1',
      childCount: 24,
    })
    expect(folded.entries[1]).toMatchObject({
      index: 1,
      level: 1,
      label: '1.1 小节',
      childCount: 8,
    })

    const fullSize = JSON.stringify(buildTocEntries(units)).length
    const foldedSize = JSON.stringify(folded).length
    expect(foldedSize).toBeLessThan(fullSize * 0.35)
  })

  it('supports flatIndex subtree expansion and throws on out-of-range flatIndex', () => {
    const units = makeMultiLevelToc(5, 2, 1) // each ch0 has 1 + 2*(1+1) = 5 entries
    const ch2 = buildFilteredTocEntries(units, { flatIndex: 5 })
    expect(ch2.folded).toBe(false)
    expect(ch2.entries.map((e) => e.index)).toEqual([5, 6, 7, 8, 9])
    expect(ch2.entries[0]?.label).toBe('第 2 章 主题2')

    expect(() => buildFilteredTocEntries(units, { flatIndex: 999 })).toThrow(/越界/)
  })

  it('filters by query with childCount hints, respects maxLevel, and honors full=true', () => {
    const units = makeMultiLevelToc(20, 4, 4) // 20 + 80 + 320 = 420 entries
    const queried = buildFilteredTocEntries(units, { query: '第 10 章' })
    expect(queried.folded).toBe(false)
    expect(queried.matchedCount).toBe(1)
    expect(queried.entries[0]).toMatchObject({
      label: '第 10 章 主题10',
      childCount: 20, // 4 subsections + 16 leaves
    })

    const onlyChapters = buildFilteredTocEntries(units, { maxLevel: 0 })
    expect(onlyChapters.folded).toBe(true)
    expect(onlyChapters.maxLevelReturned).toBe(0)
    expect(onlyChapters.entries).toHaveLength(20)
    expect(onlyChapters.entries[0]?.childCount).toBe(20)

    const full = buildFilteredTocEntries(units, { full: true })
    expect(full.folded).toBe(false)
    expect(full.entries).toHaveLength(420)
  })

  it('caps flat single-level TOC (> 80 entries) at threshold cleanly', () => {
    const flatUnits = Array.from({ length: 120 }, (_, i) => ({
      label: `Page ${i + 1}`,
      level: 0,
      href: String(i + 1),
    }))
    const res = buildFilteredTocEntries(flatUnits)
    expect(res.folded).toBe(true)
    expect(res.truncated).toBe(true)
    expect(res.entries).toHaveLength(TOC_AUTO_FOLD_THRESHOLD)
    expect(res.hint).toContain('平铺无层级')
  })
})

describe('resolveMontreeSnapshot Batch 1 slimming', () => {
  const cleanups: Array<() => void> = []

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.()
    clearReaderSelection()
  })

  it('omits duplicate excerpt when !expanded and preserves excerpt when expanded', async () => {
    const longText = '这是一段超过三十个字的选中内容，用来验证未扩展时不会重复输出 excerpt 字段'
    commitReaderSelection('/books/demo.epub', longText)
    beginPromptSelectionCycle()
    const disposeReader = registerReaderContent({
      filePath: '/books/demo.epub',
      getCurrentText: () => `前文信息。${longText}。后文信息。`,
    })
    cleanups.push(disposeReader)

    const longJson = JSON.parse(await resolveMontreeSnapshot('selection')) as Record<string, unknown>
    expect(longJson.expanded).toBe(false)
    expect(longJson.selection).toBe(longText)
    expect('excerpt' in longJson).toBe(false)

    clearReaderSelection()
    commitReaderSelection('/books/demo.epub', '核心概念')
    beginPromptSelectionCycle()
    disposeReader()
    cleanups.push(
      registerReaderContent({
        filePath: '/books/demo.epub',
        getCurrentText: () => '这段话里包含了需要前后补全的核心概念以及后续解释文字。',
      }),
    )
    const shortJson = JSON.parse(await resolveMontreeSnapshot('selection')) as Record<string, unknown>
    expect(shortJson.expanded).toBe(true)
    expect(shortJson.selection).toBe('核心概念')
    expect(shortJson.excerpt).toContain('核心概念')
  })

  it('text-read skips empty image arrays and skips withTextImages on lines/range targets', async () => {
    const filePath = '/notes/demo.md'
    cleanups.push(
      registerDocumentTools({
        filePath,
        kind: 'text',
        isDirty: () => false,
        save: async () => {},
        undo: () => {},
        read: (args) => ({ target: args.target ?? 'metadata', revision: 1, text: 'line' }),
        edit: vi.fn(),
      }),
    )
    const disposeEmpty = registerReaderContent({
      filePath,
      getCurrentText: () => '',
      getImages: () => [],
    })
    cleanups.push(disposeEmpty)

    const metaNoImg = JSON.parse(
      await resolveMontreeSnapshot('text-read', { documentPath: filePath }),
    ) as Record<string, unknown>
    expect('images' in metaNoImg).toBe(false)
    expect('imageCount' in metaNoImg).toBe(false)

    disposeEmpty()
    cleanups.push(
      registerReaderContent({
        filePath,
        getCurrentText: () => '',
        getImages: () => [{ id: 'image-1', kind: 'image', src: 'https://example.com/a.png', alt: '图1' }],
      }),
    )
    const linesRes = JSON.parse(
      await resolveMontreeSnapshot('text-read', { documentPath: filePath, target: 'lines', startLine: 1, endLine: 1 }),
    ) as Record<string, unknown>
    expect('images' in linesRes).toBe(false)

    const metaWithImg = JSON.parse(
      await resolveMontreeSnapshot('text-read', { documentPath: filePath, target: 'metadata' }),
    ) as Record<string, unknown>
    expect(metaWithImg.imageCount).toBe(1)
    expect(metaWithImg.images).toEqual([{ id: 'image-1', alt: '图1', src: 'https://example.com/a.png' }])
  })

  it('document-save and document-undo return compact receipt without full metadata dump', async () => {
    const filePath = '/notes/demo.md'
    let revision = 3
    let dirty = true
    cleanups.push(
      registerDocumentTools({
        filePath,
        kind: 'text',
        isDirty: () => dirty,
        save: async () => {
          dirty = false
        },
        undo: () => {
          revision = 2
          dirty = false
        },
        read: () => ({
          target: 'metadata',
          revision,
          text: 'HUGE_FULL_TEXT_SHOULD_NOT_BE_RETURNED',
          outline: [{ level: 1, title: 'Ch1' }],
        }),
        edit: vi.fn(),
      }),
    )

    const saveRes = JSON.parse(
      await resolveMontreeSnapshot('document-save', { documentPath: filePath, revision: 3 }),
    ) as Record<string, unknown>
    expect(saveRes).toEqual({
      ok: true,
      op: 'save',
      documentPath: filePath,
      revision: 3,
      dirty: false,
    })

    const undoRes = JSON.parse(
      await resolveMontreeSnapshot('document-undo', { documentPath: filePath, revision: 3 }),
    ) as Record<string, unknown>
    expect(undoRes).toEqual({
      ok: true,
      op: 'undo',
      documentPath: filePath,
      revision: 2,
      dirty: false,
    })
  })

  it('paginateCompactMarks 按默认上限分页、截断超长批注并遵守 24KB 总预算', () => {
    const many = Array.from({ length: 65 }, (_, i) => ({
      id: `m-${i}`,
      kind: 'note',
      excerpt: `摘录 ${i}`,
      note: i === 0 ? '长'.repeat(MARK_NOTE_MAX_CHARS + 200) : `短批注 ${i}`,
    }))
    const page1 = paginateCompactMarks(many)
    expect(page1.total).toBe(65)
    expect(page1.marks).toHaveLength(MARKS_DEFAULT_LIMIT)
    expect(page1.truncated).toBe(true)
    expect(page1.nextOffset).toBe(MARKS_DEFAULT_LIMIT)
    expect(page1.hint).toContain(`montree_list_marks(offset=${MARKS_DEFAULT_LIMIT})`)
    expect(page1.marks[0]?.noteTruncated).toBe(true)
    expect(String(page1.marks[0]?.note)).toContain('已截断')

    const page2 = paginateCompactMarks(many, { offset: page1.nextOffset })
    expect(page2.marks).toHaveLength(25)
    expect(page2.truncated).toBe(false)
    expect(page2.hint).toBeUndefined()

    // 单批总字节受 24KB 预算保护
    const heavy = Array.from({ length: 50 }, (_, i) => ({
      id: `h-${i}`,
      kind: 'note',
      excerpt: '原'.repeat(280),
      note: '注'.repeat(580),
    }))
    const budgeted = paginateCompactMarks(heavy, { limit: 100 })
    expect(budgeted.truncated).toBe(true)
    expect(budgeted.marks.length).toBeGreaterThan(0)
    expect(budgeted.marks.length).toBeLessThan(50)
    expect(Buffer.byteLength(JSON.stringify(budgeted.marks), 'utf8')).toBeLessThanOrEqual(
      MARKS_RESPONSE_MAX_BYTES + 256,
    )
  })
})
