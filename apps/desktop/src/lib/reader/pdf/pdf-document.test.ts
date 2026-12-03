import { describe, expect, it } from 'vitest'
import {
  buildOpenPdfDocumentParams,
  buildPdfjsDocumentAssetOptions,
  pdfjsAssetBaseUrl,
} from '@/lib/reader/pdf/pdf-document-assets'

describe('pdfjs document assets', () => {
  it('points at the pdfjs/ public asset root with trailing slash', () => {
    const base = pdfjsAssetBaseUrl()
    expect(base.endsWith('pdfjs/')).toBe(true)
  })

  it('includes cMapUrl required for Adobe-GB1 CJK fonts', () => {
    const opts = buildPdfjsDocumentAssetOptions()
    expect(opts.cMapUrl).toMatch(/pdfjs\/cmaps\/$/)
    expect(opts.cMapPacked).toBe(true)
    expect(opts.standardFontDataUrl).toMatch(/pdfjs\/standard_fonts\/$/)
    expect(opts.useSystemFonts).toBe(true)
  })
})

describe('buildOpenPdfDocumentParams', () => {
  const data = new Uint8Array([1, 2, 3])

  it('forwards an explicit password for encrypted PDFs', () => {
    const params = buildOpenPdfDocumentParams({ data, password: 'secret' })
    expect(params.data).toBe(data)
    expect(params.password).toBe('secret')
    expect(params.cMapPacked).toBe(true)
  })

  it('omits password when it is empty or missing', () => {
    expect(buildOpenPdfDocumentParams({ data }).password).toBeUndefined()
    expect(buildOpenPdfDocumentParams({ data, password: '' }).password).toBeUndefined()
  })
})
