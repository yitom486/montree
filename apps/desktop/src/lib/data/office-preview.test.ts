// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest'
import pptxFixtureData from './fixtures/office-preview/cjk-master-chart.pptx?url&inline'
import { installXmlTestDom } from './xml-test-dom'
beforeAll(installXmlTestDom)
import { PresentationDocument } from './presentation-document'
import {
  SILURUS_CJK_FALLBACK,
  SILURUS_LOAD_OPTIONS,
  activateHtmlFindMatch,
  applyHtmlFind,
  clampOfficePreviewZoom,
  clearHtmlFind,
  describeSilurusLoadError,
  mapSilurusElementToDocumentId,
  officePreviewZoomFromWheel,
  officePreviewZoomStyle,
} from './office-preview'

const pptxFixture = 'cjk-master-chart.pptx'

describe('Office 预览缩放与查找', () => {
  it('缩放步进夹紧，100% 不写 zoom 样式', () => {
    expect(clampOfficePreviewZoom(97)).toBe(100)
    expect(clampOfficePreviewZoom(44)).toBe(50)
    expect(clampOfficePreviewZoom(999)).toBe(200)
    expect(officePreviewZoomStyle(100)).toEqual({})
    expect(officePreviewZoomStyle(150)).toEqual({ zoom: 1.5 })
    expect(officePreviewZoomFromWheel(100, -1)).toBe(110)
    expect(officePreviewZoomFromWheel(50, 1)).toBe(50)
  })

  it('在 HTML 预览中查找、激活和高亮清理', () => {
    const root = document.createElement('div')
    root.innerHTML = '<p>页眉页脚应出现在每一页</p><p>另一段不含关键词</p>'
    document.body.append(root)
    const matches = applyHtmlFind(root, '页眉')
    expect(matches).toHaveLength(1)
    expect(root.querySelectorAll('mark[data-office-find-mark]')).toHaveLength(1)
    expect(activateHtmlFindMatch(root, 0)).toBe(true)
    expect(root.querySelector('mark[data-office-find-active]')?.textContent).toBe('页眉')
    clearHtmlFind(root)
    expect(root.querySelectorAll('mark')).toHaveLength(0)
    expect(root.textContent).toContain('页眉页脚应出现在每一页')
    root.remove()
  })
})

describe('silurus 预览边界', () => {
  it('默认使用简体中文回退，不依赖 auto', () => {
    expect(SILURUS_CJK_FALLBACK).toBe('sc')
    expect(SILURUS_LOAD_OPTIONS.cjkFallback).toBe('sc')
  })

  it('把幻灯片 shapeId 和母版继承 ID 映射到现有文档模型', () => {
    expect(mapSilurusElementToDocumentId({ shapeId: '4' }, ['2', '4', '5'])).toBe('4')
    expect(mapSilurusElementToDocumentId({ shapeId: '10', origin: 'master' }, ['ppt/slideMasters/slideMaster1.xml:10', '4'])).toBe('ppt/slideMasters/slideMaster1.xml:10')
    expect(mapSilurusElementToDocumentId({ shapeId: '99' }, ['4'])).toBeNull()
    expect(mapSilurusElementToDocumentId({}, ['4'])).toBeNull()
  })

  it('相同 shapeId 按正文、母版、版式来源映射，来源不明时不猜', () => {
    const master = 'ppt/slideMasters/slideMaster1.xml:4'
    const layout = 'ppt/slideLayouts/slideLayout1.xml:4'
    const ids = [master, layout, '4']
    expect(mapSilurusElementToDocumentId({ shapeId: '4', origin: 'slide' }, ids)).toBe('4')
    expect(mapSilurusElementToDocumentId({ shapeId: '4', origin: 'master' }, ids)).toBe(master)
    expect(mapSilurusElementToDocumentId({ shapeId: '4', origin: 'layout' }, ids)).toBe(layout)
    expect(mapSilurusElementToDocumentId({ shapeId: '4', origin: 'unknown' }, ids)).toBeNull()
    expect(mapSilurusElementToDocumentId({ shapeId: '4', origin: 'master' }, ['4', layout])).toBeNull()
  })

  it('对照夹具中的表格与非常规形状在自研预览里仍是缺口，选择映射应继续可用', () => {
    const bytes = Uint8Array.from(atob(pptxFixtureData.split(',')[1]), (char) => char.charCodeAt(0))
    const doc = new PresentationDocument(pptxFixture, bytes)
    expect(doc.slidePaths).toHaveLength(4)
    const table = doc.elements(2).find((element) => element.type === 'graphicFrame' && element.name.includes('Table'))
    const arrow = doc.elements(4).find((element) => element.appearance.geometry === 'rightArrow')
    const chevron = doc.elements(4).find((element) => element.appearance.geometry === 'chevron')
    expect(table?.id).toBeTruthy()
    expect(arrow?.id).toBeTruthy()
    expect(chevron?.id).toBeTruthy()
    const ids = doc.allElements(4).map((element) => element.id)
    expect(mapSilurusElementToDocumentId({ shapeId: arrow!.id }, ids)).toBe(arrow!.id)
  })

  it('解释 silurus 的加密错误码', () => {
    expect(describeSilurusLoadError({ code: 'encrypted' })).toMatch(/加密/)
    expect(describeSilurusLoadError(new Error('wasm failed'))).toBe('wasm failed')
  })
})
