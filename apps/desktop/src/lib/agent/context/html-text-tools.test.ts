import { afterEach, describe, expect, it, vi } from 'vitest'
import { TextDocument } from '@/lib/editor/text-document'
import { getDocumentTools, registerDocumentTools } from './document-tool-registry'
import { registerReaderContent } from './reader-content-registry'
import { resolveMontreeSnapshot } from './virtual-fs-resolver'

const filePath = '/tmp/page.html'
const disk = '<nav hidden>Ignore</nav><h1>Visible Title</h1><p>Hello world</p>'
const unsaved = '<nav hidden>Ignore</nav><h1>Visible Title</h1><p>Unsaved body</p>'

function registerHtml(doc: TextDocument): () => void {
  return registerDocumentTools({
    filePath,
    kind: 'text',
    isDirty: doc.isDirty,
    save: doc.save,
    undo: doc.undo,
    read: doc.read,
    edit: doc.edit,
  })
}

describe('HTML 源码工具与渲染正文分流', () => {
  const disposers: Array<() => void> = []
  afterEach(() => { while (disposers.length) disposers.pop()?.() })

  it('text_read 返回未保存源码，montree_read 仍走渲染可见文本，错误版本/原文被拒绝，保存才落盘', async () => {
    const persist = vi.fn(async () => {})
    const doc = new TextDocument(filePath, unsaved, disk, disk, vi.fn(), vi.fn(), persist)
    disposers.push(registerHtml(doc))
    disposers.push(registerReaderContent({
      filePath,
      getCurrentText: () => 'Visible Title\nUnsaved body',
      getViewportText: () => 'Visible Title\nUnsaved body',
    }))

    const source = JSON.parse(await resolveMontreeSnapshot('text-read', { documentPath: filePath, target: 'document' })) as { text: string; format: string; dirty: boolean; revision: number }
    expect(source.format).toBe('html')
    expect(source.dirty).toBe(true)
    expect(source.text).toBe(unsaved)
    expect(source.text).toContain('<h1>')
    expect(source.text).not.toBe(disk)

    const rendered = await resolveMontreeSnapshot('chapter.txt')
    expect(rendered).toContain('Visible Title')
    expect(rendered).toContain('Unsaved body')
    expect(rendered).not.toContain('<h1>')
    expect(rendered).not.toContain('Ignore')

    const staleRevision = source.revision
    await expect(resolveMontreeSnapshot('text-edit', {
      documentPath: filePath,
      revision: staleRevision,
      expectedCount: 1,
      edits: [{ from: source.text.indexOf('Unsaved'), to: source.text.indexOf('Unsaved') + 7, expectedText: 'wrong', text: 'Edited' }],
    })).rejects.toThrow('expectedText')
    expect(doc.text).toBe(unsaved)

    await expect(resolveMontreeSnapshot('text-edit', {
      documentPath: filePath,
      revision: 99,
      expectedCount: 1,
      edits: [{ from: source.text.indexOf('Unsaved'), to: source.text.indexOf('Unsaved') + 7, expectedText: 'Unsaved', text: 'Edited' }],
    })).rejects.toThrow('版本')
    expect(doc.text).toBe(unsaved)

    const edited = JSON.parse(await resolveMontreeSnapshot('text-edit', {
      documentPath: filePath,
      revision: staleRevision,
      expectedCount: 1,
      edits: [{ from: source.text.indexOf('Unsaved'), to: source.text.indexOf('Unsaved') + 7, expectedText: 'Unsaved', text: 'Edited' }],
    })) as { dirty: boolean; revision: number }
    const after = JSON.parse(await resolveMontreeSnapshot('text-read', { documentPath: filePath, target: 'document' })) as { text: string; dirty: boolean }
    expect(after.text).toContain('Edited body')
    expect(after.dirty).toBe(true)
    expect(persist).not.toHaveBeenCalled()

    await resolveMontreeSnapshot('document-save', { documentPath: filePath, revision: edited.revision })
    expect(persist).toHaveBeenCalledTimes(1)
    expect(doc.isDirty()).toBe(false)
  })
})
