import { afterEach, describe, expect, it, vi } from 'vitest'
import { maybeExportWeavonPdf, normalizeWeavonTextDocument } from './weavon-pdf'

const doc = (blocks: unknown[]) => JSON.stringify({
  'pandoc-api-version': [1, 23, 1, 2],
  meta: { 'pdf-font': { t: 'MetaString', c: 'ignored.ttf' } },
  blocks,
})
const para = (c: unknown) => ({ t: 'Para', c })

describe('Weavon experimental font path', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('does not launch Weavon without an absolute, main-process opt-in', async () => {
    vi.stubEnv('MONTREE_WEAVON_BIN', undefined)
    await expect(maybeExportWeavonPdf('<p>中文</p>')).resolves.toBeUndefined()
    vi.stubEnv('MONTREE_WEAVON_BIN', './weavon')
    await expect(maybeExportWeavonPdf('<p>中文</p>')).resolves.toBeUndefined()
  })

  it('rebuilt text AST retains Chinese but strips metadata and HTML attributes', () => {
    const normalized = normalizeWeavonTextDocument(doc([
      { t: 'Header', c: [1, ['id', ['style'], [['data-x', 'secret']]], [{ t: 'Str', c: '中文' }]] },
    ]))
    expect(JSON.parse(normalized!)).toEqual({
      'pandoc-api-version': [1, 23, 1, 2],
      meta: {},
      blocks: [{ t: 'Header', c: [1, ['', [], []], [{ t: 'Str', c: '中文' }]] }],
    })
  })

  it.each(['Image', 'Link', 'RawInline', 'Math'])('defers %s to Chromium, including when nested', t => {
    const blocks = [para([{ t: 'Str', c: '中文' }, { t: 'Strong', c: [{ t, c: [] }] }])]
    expect(normalizeWeavonTextDocument(doc(blocks))).toBeUndefined()
  })

  it('defers tables, unknown AST versions and non-CJK documents', () => {
    expect(normalizeWeavonTextDocument(doc([{ t: 'Table', c: [] }]))).toBeUndefined()
    expect(normalizeWeavonTextDocument(doc([para([{ t: 'Str', c: 'English' }])]))).toBeUndefined()
    expect(normalizeWeavonTextDocument(doc([para([{ t: 'Str', c: '中文' }])]).replace('1,23,1,2', '2,23,1,2'))).toBeUndefined()
  })
})
