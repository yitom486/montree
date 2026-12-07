// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { extractDocumentText, extractViewportText, htmlToText } from './extract-dom-text'

describe('htmlToText', () => {
  it('剥离标签保留文本', () => {
    expect(htmlToText('<p>你好 <b>世界</b></p>')).toBe('你好 世界')
  })
})

describe('extractDocumentText', () => {
  it('空文档返回空串', () => {
    expect(extractDocumentText(null)).toBe('')
  })
})

describe('extractViewportText', () => {
  it('空 document 返回空串', () => {
    expect(extractViewportText(null)).toBe('')
  })

  it('无有效布局时退回全文', () => {
    const doc = new DOMParser().parseFromString(
      '<html><body><p>第一段</p><p>第二段</p></body></html>',
      'text/html',
    )
    const text = extractViewportText(doc)
    expect(text).toContain('第一段')
  })

  it('视口内嵌套 li > p 与 blockquote > p 只保留一条文本不重复', () => {
    const doc = new DOMParser().parseFromString(
      '<html><body><ul><li><p>嵌套列表项</p></li></ul><blockquote><p>嵌套引用段</p></blockquote></body></html>',
      'text/html',
    )
    Object.defineProperty(doc.documentElement, 'clientWidth', { value: 1200, configurable: true })
    Object.defineProperty(doc.documentElement, 'clientHeight', { value: 800, configurable: true })
    for (const el of Array.from(doc.body.querySelectorAll('*'))) {
      ;(el as HTMLElement).getBoundingClientRect = () =>
        ({ left: 0, right: 500, top: 20, bottom: 60, width: 500, height: 40, x: 0, y: 20, toJSON: () => ({}) }) as DOMRect
    }
    const text = extractViewportText(doc)
    expect(text.match(/嵌套列表项/g)).toHaveLength(1)
    expect(text.match(/嵌套引用段/g)).toHaveLength(1)
  })
})
