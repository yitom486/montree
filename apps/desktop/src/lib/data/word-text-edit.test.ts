// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest'
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate'
import { installXmlTestDom } from './xml-test-dom'
import { WordDocument } from './word-document'

beforeAll(installXmlTestDom)

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

function fixture(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/_rels/document.xml.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>'),
    'word/styles.xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>'),
    'word/header1.xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>HEADER TEXT</w:t></w:r></w:p></w:hdr>'),
    'word/comments.xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0"><w:p><w:r><w:t>COMMENT TEXT</w:t></w:r></w:p></w:comment></w:comments>'),
    'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p>
      <w:r><w:rPr><w:b/></w:rPr><w:t>Title</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t xml:space="preserve">Keep </w:t></w:r>
      <w:r><w:rPr><w:i/><w:u w:val="single"/></w:rPr><w:t>old 😀 words</w:t></w:r>
      <w:r><w:t xml:space="preserve"> tail</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Cell text</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p>
      <w:r><w:t>Plain end</w:t></w:r>
    </w:p>
    <w:sectPr>
      <w:headerReference w:type="default" r:id="rId2"/>
    </w:sectPr>
  </w:body>
</w:document>`),
  }, { level: 0, mtime: new Date('2000-01-01T00:00:00Z') })
}

function paragraphs(doc: WordDocument) {
  const state = doc.read({ target: 'document' })
  if (state.target !== 'document') throw new Error('expected document snapshot')
  return state.paragraphs
}
const apply = (doc: WordDocument, edits: unknown[], extra: Record<string, unknown> = {}) =>
  doc.edit({ revision: doc.revision, expectedCount: edits.length, edits, ...extra })

describe('Word 正文局部文字编辑', () => {
  it('读取正文段落和片段编号，页眉批注只读且不进入可编辑段落', () => {
    const doc = new WordDocument('/a.docx', fixture())
    const state = doc.read({ target: 'document' })
    if (state.target !== 'document') throw new Error('expected document snapshot')
    expect(state.format).toBe('docx')
    expect(state.paragraphs.map((item) => item.id)).toEqual(['p1', 'p2', 'p3', 'p4'])
    expect(state.paragraphs[1]).toMatchObject({
      text: 'Keep old 😀 words tail',
      runs: [
        { id: 'r1', text: 'Keep ', editable: true },
        { id: 'r2', text: 'old 😀 words', italic: true, underline: true, editable: true },
        { id: 'r3', text: ' tail', editable: true },
      ],
    })
    expect(state.paragraphs[2].text).toBe('Cell text')
    expect(state.readOnlyParts.headers[0]).toMatchObject({ text: 'HEADER TEXT', editable: false })
    expect(state.readOnlyParts.comments[0]).toMatchObject({ text: 'COMMENT TEXT', editable: false })
    expect(state.paragraphs.some((item) => item.text.includes('HEADER') || item.text.includes('COMMENT'))).toBe(false)
  })

  it('只替换一个混排片段，保留相邻 run 样式和其他 ZIP 部件，保存重开一致', () => {
    const original = fixture()
    const doc = new WordDocument('/a.docx', original)
    const before = paragraphs(doc)
    const result = apply(doc, [{ paragraphId: 'p2', runId: 'r2', expectedText: 'old 😀 words', text: 'new words' }])
    expect(result.changedCount).toBe(1)
    expect(doc.dirty).toBe(true)
    expect(paragraphs(doc)[0]).toEqual(before[0])
    expect(paragraphs(doc)[2]).toEqual(before[2])
    expect(paragraphs(doc)[3]).toEqual(before[3])
    expect(paragraphs(doc)[1]).toMatchObject({
      text: 'Keep new words tail',
      runs: [
        { id: 'r1', text: 'Keep ' },
        { id: 'r2', text: 'new words', italic: true, underline: true },
        { id: 'r3', text: ' tail' },
      ],
    })
    const files = unzipSync(doc.serialize())
    const originalFiles = unzipSync(original)
    expect(files['word/styles.xml']).toEqual(originalFiles['word/styles.xml'])
    expect(files['word/header1.xml']).toEqual(originalFiles['word/header1.xml'])
    expect(files['word/comments.xml']).toEqual(originalFiles['word/comments.xml'])
    expect(files['word/_rels/document.xml.rels']).toEqual(originalFiles['word/_rels/document.xml.rels'])
    expect(strFromU8(files['word/header1.xml'])).toContain('HEADER TEXT')
    expect(paragraphs(new WordDocument('/a.docx', doc.serialize()))).toEqual(paragraphs(doc))
  })

  it('拒绝会丢失同一个 run 中其他文本节点的局部替换', () => {
    const files = unzipSync(fixture())
    files['word/document.xml'] = strToU8(strFromU8(files['word/document.xml']).replace(
      '<w:t>Title</w:t>', '<w:t>Title</w:t><w:t> second node</w:t>',
    ))
    const doc = new WordDocument('/a.docx', zipSync(files))
    expect(paragraphs(doc)[0].text).toBe('Title second node')
    const before = doc.serialize()
    expect(() => apply(doc, [{ paragraphId: 'p1', start: 0, end: 5, expectedText: 'Title', text: 'New' }])).toThrow('多个节点')
    expect(doc.serialize()).toEqual(before)
  })

  it('整段替换也不得删除有修订痕迹的文字', () => {
    const files = unzipSync(fixture())
    files['word/document.xml'] = strToU8(strFromU8(files['word/document.xml']).replace(
      '<w:r><w:rPr><w:b/></w:rPr><w:t>Title</w:t></w:r>',
      '<w:ins w:id="1"><w:r><w:t>Title</w:t></w:r></w:ins>',
    ))
    const doc = new WordDocument('/a.docx', zipSync(files))
    expect(() => apply(doc, [{ paragraphId: 'p1', expectedText: 'Title', text: 'New' }])).toThrow('修订痕迹')
    expect(doc.revision).toBe(0)
  })

  it('版本过期或 expectedText 不匹配时整批拒绝且不改动包', () => {
    const doc = new WordDocument('/a.docx', fixture())
    const before = doc.serialize()
    expect(() => apply(doc, [{ paragraphId: 'p2', runId: 'r2', expectedText: 'old 😀 words', text: 'new' }], { revision: 99 })).toThrow('版本')
    expect(doc.serialize()).toEqual(before)
    expect(doc.revision).toBe(0)
    expect(() => apply(doc, [{ paragraphId: 'p2', runId: 'r2', expectedText: 'wrong', text: 'new' }])).toThrow('expectedText')
    expect(doc.serialize()).toEqual(before)
    expect(doc.revision).toBe(0)
    expect(() => doc.undo()).toThrow('没有可撤销')
  })

  it('撤销恢复混排正文，保存才写出修改后的包', async () => {
    const original = fixture()
    const doc = new WordDocument('/a.docx', original)
    apply(doc, [{ paragraphId: 'p4', expectedText: 'Plain end', text: 'Saved later' }])
    expect(paragraphs(doc)[3].text).toBe('Saved later')
    doc.undo()
    expect(paragraphs(doc)[3].text).toBe('Plain end')
    expect(doc.dirty).toBe(false)
    apply(doc, [{ paragraphId: 'p4', expectedText: 'Plain end', text: 'Saved later' }])
    const edited = doc.serialize()
    expect(unzipSync(original)['word/header1.xml']).toEqual(unzipSync(edited)['word/header1.xml'])
    expect(strFromU8(unzipSync(edited)['word/document.xml'])).toContain('Saved later')
    expect(strFromU8(unzipSync(edited)['word/document.xml'])).not.toContain('Plain end')
    doc.markSaved(edited)
    expect(doc.dirty).toBe(false)
  })

  it('同段重叠不会被夹在排序中间的另一段编辑掩盖', () => {
    const doc = new WordDocument('/a.docx', fixture())
    const before = doc.serialize()
    expect(() => apply(doc, [
      { paragraphId: 'p4', start: 0, end: 4, expectedText: 'Plai', text: 'ABCD' },
      { paragraphId: 'p1', start: 1, end: 2, expectedText: 'i', text: 'I' },
      { paragraphId: 'p4', start: 2, end: 5, expectedText: 'ain', text: 'DEF' },
    ])).toThrow('重叠')
    expect(doc.revision).toBe(0)
    expect(doc.serialize()).toEqual(before)
  })

  it('同批互不重叠替换按原坐标生效，数量或重叠则整批拒绝', () => {
    const doc = new WordDocument('/a.docx', fixture())
    const before = doc.serialize()
    expect(() => apply(doc, [{ paragraphId: 'p2', runId: 'r2', expectedText: 'old 😀 words', text: 'x' }], { expectedCount: 2 })).toThrow('expectedCount')
    expect(doc.serialize()).toEqual(before)
    expect(() => apply(doc, [
      { paragraphId: 'p2', runId: 'r2', start: 0, end: 3, expectedText: 'old', text: 'NEW' },
      { paragraphId: 'p2', runId: 'r2', start: 0, end: 3, expectedText: 'old', text: 'DUP' },
    ])).toThrow('重叠')
    expect(doc.serialize()).toEqual(before)
    apply(doc, [
      { paragraphId: 'p2', runId: 'r2', start: 0, end: 3, expectedText: 'old', text: 'NEW' },
      { paragraphId: 'p2', runId: 'r2', start: 7, end: 12, expectedText: 'words', text: 'text' },
    ])
    expect(paragraphs(doc)[1].text).toBe('Keep NEW 😀 text tail')
    expect(paragraphs(doc)[1].runs.some((run) => run.italic && run.text.includes('NEW'))).toBe(true)
  })

  it('read(paragraph/metadata/document) 与 edit 均瘦身返回，大文档按 35000 字分页', () => {
    const doc = new WordDocument('/a.docx', fixture())
    const single = doc.read({ target: 'paragraph', paragraphId: 'p2' }) as Record<string, unknown>
    expect(single.target).toBe('paragraph')
    expect('paragraphs' in single).toBe(false)
    expect('readOnlyParts' in single).toBe(false)
    expect((single.paragraph as { id: string }).id).toBe('p2')

    const meta = doc.read({ target: 'metadata', start: 1, limit: 2 }) as {
      target: string
      units: Array<{ id: string; preview: string }>
      truncated: boolean
      nextStart?: number
      readOnlySummary: { headers: number; comments: number }
    }
    expect(meta.target).toBe('metadata')
    expect(meta.units.map((u) => u.id)).toEqual(['p2', 'p3'])
    expect(meta.truncated).toBe(true)
    expect(meta.nextStart).toBe(3)
    expect(meta.readOnlySummary).toEqual({ headers: 1, comments: 1, footers: 0 })

    const edited = apply(doc, [{ paragraphId: 'p1', expectedText: 'Title', text: 'New Title' }]) as Record<string, unknown>
    expect(edited.changedCount).toBe(1)
    expect(edited.dirty).toBe(true)
    expect('paragraphs' in edited).toBe(false)

    // 大文档分页测试
    const longParagraph = 'A'.repeat(20_000)
    const bigFiles = unzipSync(fixture())
    bigFiles['word/document.xml'] = strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}"><w:body>` +
        `<w:p><w:r><w:t>${longParagraph}</w:t></w:r></w:p>` +
        `<w:p><w:r><w:t>${longParagraph}</w:t></w:r></w:p>` +
        `</w:body></w:document>`,
    )
    const bigDoc = new WordDocument('/big.docx', zipSync(bigFiles))
    const page1 = bigDoc.read({ target: 'document' }) as { paragraphs: unknown[]; truncated: boolean; nextStart?: number }
    expect(page1.paragraphs).toHaveLength(1)
    expect(page1.truncated).toBe(true)
    expect(page1.nextStart).toBe(1)
    const page2 = bigDoc.read({ target: 'document', start: 1 }) as { paragraphs: unknown[]; truncated: boolean }
    expect(page2.paragraphs).toHaveLength(1)
    expect(page2.truncated).toBe(false)
  })
})
