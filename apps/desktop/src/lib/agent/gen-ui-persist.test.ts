import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerDocumentTools } from './context/document-tool-registry'
import {
  canInsertGenUiToActiveEditor,
  canSaveGenUiAsBookCard,
  insertMarkdownIntoActiveEditor,
  isEditableMarkdownOrTextPath,
} from './gen-ui-persist'

describe('gen-ui-persist', () => {
  const cleanups: Array<() => void> = []

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.()
  })

  it('classifies markdown/text paths and reader paths accurately', () => {
    expect(isEditableMarkdownOrTextPath('/notes/summary.md')).toBe(true)
    expect(isEditableMarkdownOrTextPath('/notes/draft.txt')).toBe(true)
    expect(isEditableMarkdownOrTextPath('/notes/doc.mdx')).toBe(true)
    expect(isEditableMarkdownOrTextPath('/books/demo.pdf')).toBe(false)
    expect(isEditableMarkdownOrTextPath(null)).toBe(false)

    expect(canSaveGenUiAsBookCard('/books/demo.pdf')).toBe(true)
    expect(canSaveGenUiAsBookCard('/books/novel.epub')).toBe(true)
    expect(canSaveGenUiAsBookCard('/books/old.azw3')).toBe(true)
    expect(canSaveGenUiAsBookCard('https://example.com/article')).toBe(true)
    expect(canSaveGenUiAsBookCard('/notes/summary.md')).toBe(false)
  })

  it('inserts markdown at the end of an active text document with clean spacing', () => {
    const filePath = '/notes/study.md'
    let docText = '# 现有笔记'
    let revision = 3
    const editSpy = vi.fn((args: Record<string, unknown>) => {
      const edits = args.edits as Array<{ from: number; to: number; text: string }>
      docText = docText.slice(0, edits[0]!.from) + edits[0]!.text + docText.slice(edits[0]!.to)
      revision += 1
      return { revision, editedCount: 1 }
    })

    cleanups.push(
      registerDocumentTools({
        filePath,
        kind: 'text',
        isDirty: () => true,
        save: async () => {},
        undo: () => {},
        read: (args) => {
          if (args.target === 'metadata') return { revision, length: docText.length }
          if (args.target === 'range') {
            return {
              text: docText.slice(Number(args.from ?? 0), Number(args.to ?? docText.length)),
            }
          }
          return {}
        },
        edit: editSpy,
      }),
    )

    expect(canInsertGenUiToActiveEditor(filePath)).toBe(true)
    expect(canInsertGenUiToActiveEditor('/notes/other.md')).toBe(false)

    const status = insertMarkdownIntoActiveEditor(filePath, '## 新增卡片\n\n- 要点一')
    expect(status).toBe('inserted')
    expect(editSpy).toHaveBeenCalledTimes(1)
    expect(docText).toBe('# 现有笔记\n\n## 新增卡片\n\n- 要点一\n')
  })

  it('reports proposed when editor edit returns proposal_created (review mode)', () => {
    const filePath = '/notes/review.md'
    cleanups.push(
      registerDocumentTools({
        filePath,
        kind: 'text',
        isDirty: () => false,
        save: async () => {},
        undo: () => {},
        read: (args) => {
          if (args.target === 'metadata') return { revision: 1, length: 0 }
          return { text: '' }
        },
        edit: () => ({ status: 'proposal_created' }),
      }),
    )

    expect(insertMarkdownIntoActiveEditor(filePath, '## 建议段落')).toBe('proposed')
  })
})
