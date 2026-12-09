import { describe, expect, it } from 'vitest'
import {
  READER_TEXT_DEFAULT_MAX_BYTES,
  READER_TEXT_MAX_CHARS,
  normalizeReaderText,
  readCurrentDocumentText,
  readViewportText,
  registerReaderContent,
} from './reader-content-registry'

describe('normalizeReaderText', () => {
  it('折叠多余空行与行尾空格', () => {
    expect(normalizeReaderText('  第一段  \n\n\n\n第二段\t\n')).toBe('第一段\n\n第二段')
  })

  it('超长时截断并标注引导下文', () => {
    const text = normalizeReaderText('字'.repeat(READER_TEXT_MAX_CHARS + 1000))
    expect(text).toContain('已截断')
    expect(text).toContain('montree_read(offset=')
    expect(text.length).toBeLessThan(READER_TEXT_MAX_CHARS + 1000)
  })

  it('支持传入 offset 接续阅读下文', () => {
    const raw = '零一二三四五六七八九'
    const result = normalizeReaderText(raw, { offset: 5, maxChars: 5 })
    expect(result).toContain('五六七八九')
    expect(result).toContain('[接续阅读：从第 5 字开始]')
  })

  it('未显式指定 maxChars 时按 UTF-8 字节默认预算在段落边界截断中文长文，避免触发外层截断', () => {
    const paragraph = '中文长段落测试内容。'.repeat(20) // 200 字 ≈ 600 字节
    const raw = Array.from({ length: 85 }, () => paragraph).join('\n\n') // 约 17,000 字 ≈ 51 KB
    const result = normalizeReaderText(raw)
    expect(result).toContain('已截断')
    expect(result).toContain('montree_read(offset=')
    const bodyBeforeNotice = result.split('\n\n…[已截断')[0] ?? ''
    expect(Buffer.byteLength(bodyBeforeNotice, 'utf8')).toBeLessThanOrEqual(READER_TEXT_DEFAULT_MAX_BYTES)
    // 显式传入更大 maxChars 时允许放大读取
    const expanded = normalizeReaderText(raw, { maxChars: 20_000 })
    expect(expanded).not.toContain('已截断')
  })
})

describe('readCurrentDocumentText', () => {
  it('没有 provider 时报错而不是返回空串', async () => {
    await expect(readCurrentDocumentText()).rejects.toThrow('没有打开的文档')
  })

  it('返回注册方提供的正文，注销后失效', async () => {
    const dispose = registerReaderContent({
      filePath: '/tmp/a.epub',
      getCurrentText: () => '  正文  ',
    })
    await expect(readCurrentDocumentText()).resolves.toBe('正文')
    dispose()
    await expect(readCurrentDocumentText()).rejects.toThrow('没有打开的文档')
  })

  it('文件已切换时拒绝返回上一本书的内容', async () => {
    const dispose = registerReaderContent({
      filePath: '/tmp/a.epub',
      getCurrentText: () => 'A',
    })
    await expect(readCurrentDocumentText('/tmp/b.epub')).rejects.toThrow('文档刚刚切换')
    dispose()
  })
})

describe('readViewportText', () => {
  it('未实现 getViewportText 时明确报错', async () => {
    const dispose = registerReaderContent({
      filePath: '/tmp/a.epub',
      getCurrentText: () => '整章',
    })
    await expect(readViewportText()).rejects.toThrow('不支持视口')
    dispose()
  })

  it('返回视口文本并截断，且续读提示携带精确 scope', async () => {
    const dispose = registerReaderContent({
      filePath: '/tmp/a.epub',
      getCurrentText: () => '整章'.repeat(15_000),
      getViewportText: () => '视口'.repeat(15_000),
    })
    const current = await readCurrentDocumentText()
    expect(current).toContain('montree_read(scope="current", offset=')
    const viewport = await readViewportText()
    expect(viewport).toContain('montree_read(scope="viewport", offset=')
    dispose()
  })

  it('S1.2：getCurrentText 抛罗盘缺文错误向上传递，不吞成空串', async () => {
    const dispose = registerReaderContent({
      filePath: '/tmp/a.pdf',
      getCurrentText: () => {
        throw new Error('本页罗盘无正文（第 36 页），请重建索引或手动识别本页')
      },
    })
    await expect(readCurrentDocumentText()).rejects.toThrow('罗盘无正文')
    dispose()
  })
})
