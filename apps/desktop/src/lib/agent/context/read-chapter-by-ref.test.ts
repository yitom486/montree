import { describe, expect, it, afterEach } from 'vitest'
import { registerReaderContent } from './reader-content-registry'
import { readChapterByRef } from './read-chapter-by-ref'
import { useReaderNavigationStore } from '@/stores/reader-navigation-store'
import { EMPTY_READER_NAV } from '@montree/reader-core'

afterEach(() => {
  useReaderNavigationStore.setState({
    ready: false,
    filePath: null,
    format: null,
    units: [],
    nav: EMPTY_READER_NAV,
    navIntent: null,
  })
})

describe('readChapterByRef', () => {
  it('按 flatIndex 读取', async () => {
    useReaderNavigationStore.setState({
      ready: true,
      filePath: '/a.epub',
      format: 'epub',
      units: [
        { label: '第一章', href: '1', level: 0 },
        { label: '第二章', href: '2', level: 0 },
      ],
    })

    const dispose = registerReaderContent({
      filePath: '/a.epub',
      getCurrentText: () => '当前',
      getUnitByIndex: async (index) => {
        const texts = ['一章正文', '二章正文']
        return { label: ['第一章', '第二章'][index]!, text: texts[index]! }
      },
    })

    const result = await readChapterByRef({ flatIndex: 1 })
    expect(result).toMatchObject({
      index: 1,
      label: '第二章',
      text: '二章正文',
      matchedBy: 'flatIndex',
    })
    dispose()
  })

  it('按标题包含匹配', async () => {
    useReaderNavigationStore.setState({
      ready: true,
      filePath: '/a.epub',
      format: 'epub',
      units: [
        { label: '导言', href: '0', level: 0 },
        { label: '第三章 共天下', href: '3', level: 0 },
      ],
    })

    const dispose = registerReaderContent({
      filePath: '/a.epub',
      getCurrentText: () => '',
      getUnitByIndex: async (index) => {
        if (index !== 1) return null
        return { label: '第三章 共天下', text: '王与马共天下' }
      },
    })

    const result = await readChapterByRef({ title: '共天下' })
    expect(result.matchedBy).toBe('title-includes')
    expect(result.text).toContain('王与马')
    dispose()
  })

  it('越界 flatIndex 报错', async () => {
    useReaderNavigationStore.setState({
      ready: true,
      filePath: '/a.epub',
      format: 'epub',
      units: [{ label: '仅一章', href: '1', level: 0 }],
    })
    const dispose = registerReaderContent({
      filePath: '/a.epub',
      getCurrentText: () => 'x',
      getUnitByIndex: async () => ({ label: '仅一章', text: 'x' }),
    })
    await expect(readChapterByRef({ flatIndex: 9 })).rejects.toThrow('越界')
    dispose()
  })

  it('provider 返回整章时 label 透传（罗盘章粒度）', async () => {
    useReaderNavigationStore.setState({
      ready: true,
      filePath: 'D:/book/a.pdf',
      format: 'pdf',
      units: [
        { label: '第4章', href: '161', level: 1 },
        { label: '4.1', href: '161', level: 2 },
      ],
    })
    const dispose = registerReaderContent({
      filePath: 'D:/book/a.pdf',
      getCurrentText: () => '',
      getUnitByIndex: async () => ({ label: '第4章 指令系统', text: '章正文' }),
    })
    const result = await readChapterByRef({ flatIndex: 0 })
    expect(result).toMatchObject({
      index: 0,
      label: '第4章 指令系统',
      text: '章正文',
      matchedBy: 'flatIndex',
    })
    dispose()
  })

  it('超长整章截断并注记，支持 offset 续读', async () => {
    useReaderNavigationStore.setState({
      ready: true,
      filePath: 'D:/book/a.pdf',
      format: 'pdf',
      units: [{ label: '第4章', href: '161', level: 1 }],
    })
    const dispose = registerReaderContent({
      filePath: 'D:/book/a.pdf',
      getCurrentText: () => '',
      getUnitByIndex: async () => ({ label: '第4章 指令系统', text: '正'.repeat(40000) }),
    })
    const result = await readChapterByRef({ flatIndex: 0 })
    expect(result.label).toBe('第4章 指令系统')
    expect(result.text).toContain('已截断')
    expect(result.text).toContain('montree_read(scope="chapter", flatIndex=0, offset=')
    expect(result.text.length).toBeLessThan(40000)

    const nextResult = await readChapterByRef({ flatIndex: 0, offset: 35000 })
    expect(nextResult.text).toContain('[接续阅读：从第 35000 字开始]')
    dispose()
  })

  it('过滤内部 EPUB 路径 href，仅保留页码或 HTTP 链接', async () => {
    useReaderNavigationStore.setState({
      ready: true,
      filePath: '/a.epub',
      format: 'epub',
      units: [{ label: '第一章', href: 'OEBPS/Text/ch1.xhtml', level: 0 }],
    })
    const dispose = registerReaderContent({
      filePath: '/a.epub',
      getCurrentText: () => '',
      getUnitByIndex: async () => ({
        label: '第一章',
        href: 'OEBPS/Text/ch1.xhtml',
        text: '正文内容',
      }),
    })
    const result = await readChapterByRef({ flatIndex: 0 })
    expect(result.href).toBeUndefined()
    dispose()
  })

  it('空正文抛错', async () => {
    useReaderNavigationStore.setState({
      ready: true,
      filePath: 'D:/book/a.pdf',
      format: 'pdf',
      units: [{ label: '第4章', href: '161', level: 1 }],
    })
    const dispose = registerReaderContent({
      filePath: 'D:/book/a.pdf',
      getCurrentText: () => '',
      getUnitByIndex: async () => ({ label: '空', text: '   ' }),
    })
    await expect(readChapterByRef({ flatIndex: 0 })).rejects.toThrow('未能读取')
    dispose()
  })

  it('S1.2：getUnitByIndex 抛罗盘缺文错误向上传递，不吞成空结果', async () => {
    useReaderNavigationStore.setState({
      ready: true,
      filePath: 'D:/book/a.pdf',
      format: 'pdf',
      units: [{ label: '第4章', href: '161', level: 1 }],
    })
    const dispose = registerReaderContent({
      filePath: 'D:/book/a.pdf',
      getCurrentText: () => '',
      getUnitByIndex: async () => {
        throw new Error('本页罗盘无正文（第 161 页），请重建索引或手动识别本页')
      },
    })
    await expect(readChapterByRef({ flatIndex: 0 })).rejects.toThrow('罗盘无正文')
    dispose()
  })
})
