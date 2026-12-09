import type { ReaderImageReference } from '@montree/contracts'

/** 单次返回给 Agent 的正文上限：兼顾字符与 UTF-8 字节双预算，避免被外层 ACP 运行时中途腰斩 */
export const READER_TEXT_MAX_CHARS = 35_000

/** 视口文本默认上限：由 8_000 提升至 20_000，保障长篇在线文档首屏能读全 */
export const VIEWPORT_TEXT_MAX_CHARS = 20_000

/** 未显式指定 maxChars 时的默认 UTF-8 字节上限（约 9,300～11,500 中英混排字，低于常见 ACP 外层截断线） */
export const READER_TEXT_DEFAULT_MAX_BYTES = 28_000

export interface ReaderTextReadOptions {
  /** 期望返回的最大字符数 */
  maxChars?: number
  /** 期望返回的最大 UTF-8 字节数（省略且未传 maxChars 时默认应用 READER_TEXT_DEFAULT_MAX_BYTES） */
  maxBytes?: number
  /** 字符起始偏移量（用于续读截断内容） */
  offset?: number
  /** 截断提示中的续读参数片段（如 `scope="current"` 或 `scope="chapter", flatIndex=3`） */
  continuationHint?: string
}

export interface ReaderUnitText {
  /** 人类可读定位：章节标题或「第 N 页」 */
  label: string
  text: string
  /** 标题层级；HTML/Markdown 标题可用于目录折叠与顶层摘要。 */
  level?: number
  /** 与 toc.entries[].index 对齐的可跳转目录索引（可用时）。 */
  flatIndex?: number
  /** 1 基页码（PDF / 分页索引可用时）。 */
  page?: number
  /** Original chapter link, when available. */
  href?: string
}

export interface ReaderContentProvider {
  /** Optional document navigation; text documents use their editor/preview unit bridge. */
  navigateToFlatIndex?: (flatIndex: number, excerpt?: string) => Promise<boolean>
  getUnits?: () => Array<{ label: string; level?: number; href?: string }>
  /** 跨进程视图（如原网页 WebContentsView）按需异步拉取目录单元 */
  getUnitsAsync?: () => Promise<Array<{ label: string; level?: number; href?: string }>>
  getCurrentUnitIndex?: () => number
  /** 图片地址只是引用；像素由截图工具按需读取。 */
  getImages?: (scope: 'current' | 'viewport') => ReaderImageReference[] | Promise<ReaderImageReference[]>
  /** 源码/页面绘制列表无法精确筛选视口时，明确返回当前单元范围。 */
  imageScope?: 'current'
  getImageCount?: () => number
  /** provider 所属文件，切档时用于校验，避免返回上一本书的内容 */
  filePath: string
  /**
   * 罗盘指纹（`路径|字节数`，与 PdfViewer 的 fileFingerprint 同源）。
   * 仅已入库链路需要的 Viewer 设置；缺省表示该文档不支持库审计，
   * 快照侧据此拒绝而非编造指纹。
   */
  fileFingerprint?: string
  /**
   * S1 搜索闸门：仅 PDF Viewer 在扫描/混合未入库时赋值；
   * searchReaderContent 见到它直接抛错，不进入 iterateUnits（防整书 OCR）。
   * Foliate / WebDoc 不要设这个字段。
   */
  searchBlockedReason?: string
  /**
   * S2 搜索来源标注：仅 PDF Viewer 设置（有罗盘索引为 index，否则 memory）；
   * Foliate / WebDoc 不要设（缺省即 memory）。只影响 search 结果的 source
   * 字段，不改变任何检索算法。
   */
  searchSource?: 'memory' | 'index'
  /** 当前章节 / 页的纯文本；EPUB/MOBI 取 iframe DOM，PDF 取 textContent，MD 取编辑器内容 */
  getCurrentText: () => Promise<string> | string
  /**
   * 当前窗口可见纯文本（约一屏）。EPUB/MOBI 取视口块；PDF 取当前页。
   * 未实现时 readViewportText 会报错（不要静默退回整章）。
   */
  getViewportText?: () => Promise<string> | string
  /**
   * 全书逐单元正文，供检索使用。惰性产出：命中够了就 break，
   * 不会把整本书一次性读进内存。不实现则该格式不支持检索。
   */
  iterateUnits?: () => AsyncIterable<ReaderUnitText>
  /**
   * 按目录 flatIndex 取某一单元正文（不跳转）。
   * 与 montree_get_toc.entries[].index 对齐；未实现时 readChapterByRef 会退回 iterateUnits。
   */
  getUnitByIndex?: (flatIndex: number) => Promise<ReaderUnitText | null> | ReaderUnitText | null
}

const providers: ReaderContentProvider[] = []

/**
 * 各 Viewer 在 mount 时入栈，unmount 时出栈。
 * 当阅读馆等覆盖层在隐藏文档之上打开时，栈顶自动切换为前台视图，关闭后无缝恢复底层文档。
 */
export function registerReaderContent(provider: ReaderContentProvider): () => void {
  providers.push(provider)
  return () => {
    const index = providers.lastIndexOf(provider)
    if (index >= 0) providers.splice(index, 1)
  }
}

export function getReaderContentProvider(): ReaderContentProvider | null {
  return providers.length > 0 ? providers[providers.length - 1]! : null
}

function utf8ByteLengthOfCodePoint(codePoint: number): number {
  if (codePoint <= 0x7f) return 1
  if (codePoint <= 0x7ff) return 2
  if (codePoint <= 0xffff) return 3
  return 4
}

function sliceWithinBudget(
  text: string,
  offset: number,
  maxChars: number,
  maxBytes?: number,
): string {
  const charEnd = Math.min(text.length, offset + maxChars)
  let end = charEnd
  if (maxBytes !== undefined && maxBytes > 0) {
    let cursor = offset
    let bytes = 0
    while (cursor < charEnd) {
      const cp = text.codePointAt(cursor)!
      const step = cp > 0xffff ? 2 : 1
      const cpBytes = utf8ByteLengthOfCodePoint(cp)
      if (bytes + cpBytes > maxBytes && cursor > offset) break
      bytes += cpBytes
      cursor += step
    }
    end = cursor
  }
  // 截断时优先回退到段落/换行边界，避免把句子或 Markdown 表格行从中间腰斩
  if (end < text.length && end - offset > 400) {
    const minCut = offset + Math.floor((end - offset) * 0.8)
    const paraBreak = text.lastIndexOf('\n\n', end)
    if (paraBreak >= minCut) {
      end = paraBreak
    } else {
      const lineBreak = text.lastIndexOf('\n', end)
      if (lineBreak >= minCut) {
        end = lineBreak
      }
    }
  }
  return text.slice(offset, end)
}

/** 折叠空白并截断，避免把整本书塞进一次工具返回；支持 offset 续读、UTF-8 字节预算与段落边界切分 */
export function normalizeReaderText(
  raw: string,
  options?: number | ReaderTextReadOptions,
): string {
  const text = raw.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  const opts: ReaderTextReadOptions =
    typeof options === 'number' ? { maxChars: options } : (options ?? {})

  const totalChars = text.length
  const offset = Math.max(0, Math.trunc(opts.offset ?? 0))
  const explicitMaxChars = typeof opts.maxChars === 'number' && Number.isFinite(opts.maxChars)
  const limit = Math.max(100, Math.min(opts.maxChars ?? READER_TEXT_MAX_CHARS, 60_000))
  const byteBudget =
    typeof opts.maxBytes === 'number' && Number.isFinite(opts.maxBytes)
      ? Math.max(400, Math.trunc(opts.maxBytes))
      : explicitMaxChars
        ? undefined
        : READER_TEXT_DEFAULT_MAX_BYTES

  const slice = sliceWithinBudget(text, offset, limit, byteBudget)
  const remaining = Math.max(0, totalChars - (offset + slice.length))

  if (remaining === 0 && offset === 0) {
    return slice
  }

  let result = slice
  if (offset > 0) {
    result = `[接续阅读：从第 ${offset} 字开始]\n\n${result}`
  }
  if (remaining > 0) {
    const nextOffset = offset + slice.length
    const continueCall = opts.continuationHint
      ? `montree_read(${opts.continuationHint}, offset=${nextOffset})`
      : `montree_read(offset=${nextOffset})`
    result += `\n\n…[已截断：当前返回前 ${slice.length} 字（第 ${offset} ~ ${nextOffset} 字），全文共 ${totalChars} 字，还剩 ${remaining} 字。如需继续阅读后续内容，请调用 ${continueCall}]`
  }
  return result
}

export async function readCurrentDocumentText(
  expectedFilePath?: string,
  options?: ReaderTextReadOptions,
): Promise<string> {
  const provider = getReaderContentProvider()
  if (!provider) {
    throw new Error('当前没有打开的文档，或该格式暂不支持提取正文')
  }
  if (expectedFilePath && provider.filePath !== expectedFilePath) {
    throw new Error('文档刚刚切换，请重新获取当前文档信息后再试')
  }
  const hasExplicitMax = typeof options?.maxChars === 'number' && Number.isFinite(options.maxChars)
  const maxChars = options?.maxChars ?? READER_TEXT_MAX_CHARS
  const maxBytes = options?.maxBytes ?? (hasExplicitMax ? undefined : READER_TEXT_DEFAULT_MAX_BYTES)
  const text = normalizeReaderText(await provider.getCurrentText(), {
    continuationHint: 'scope="current"',
    ...options,
    maxChars,
    maxBytes,
  })
  return appendImageReferences(text, provider, 'current')
}

/** 当前窗口可见文本；未注册 getViewportText 时明确报错，避免误返回整章 */
export async function readViewportText(
  expectedFilePath?: string,
  options?: ReaderTextReadOptions,
): Promise<string> {
  const provider = getReaderContentProvider()
  if (!provider) {
    throw new Error('当前没有打开的文档，或该格式暂不支持提取正文')
  }
  if (expectedFilePath && provider.filePath !== expectedFilePath) {
    throw new Error('文档刚刚切换，请重新获取当前文档信息后再试')
  }
  if (!provider.getViewportText) {
    throw new Error('当前文档不支持视口文本（Markdown 请直接读文件；阅读器用 montree_read(scope=viewport)）')
  }
  const hasExplicitMax = typeof options?.maxChars === 'number' && Number.isFinite(options.maxChars)
  const maxChars = options?.maxChars ?? VIEWPORT_TEXT_MAX_CHARS
  const maxBytes = options?.maxBytes ?? (hasExplicitMax ? undefined : READER_TEXT_DEFAULT_MAX_BYTES)
  const text = normalizeReaderText(await provider.getViewportText(), {
    continuationHint: 'scope="viewport"',
    ...options,
    maxChars,
    maxBytes,
  })
  return appendImageReferences(text, provider, 'viewport')
}

function compactInlineImage(image: ReaderImageReference) {
  const src =
    typeof image.src === 'string' &&
    /^(?:https?|file):\/\//i.test(image.src) &&
    image.src.length <= 200
      ? image.src
      : undefined
  const alt = typeof image.alt === 'string' && image.alt ? image.alt.slice(0, 80) : undefined
  const caption =
    typeof image.caption === 'string' && image.caption ? image.caption.slice(0, 80) : undefined
  return {
    id: image.id,
    ...(image.kind !== 'image' ? { kind: image.kind } : {}),
    ...(alt ? { alt } : {}),
    ...(caption ? { caption } : {}),
    ...(src ? { src } : {}),
  }
}

async function appendImageReferences(text: string, provider: ReaderContentProvider, scope: 'current' | 'viewport'): Promise<string> {
  let images: ReaderImageReference[]
  try {
    images = await provider.getImages?.(scope) ?? []
  } catch {
    if (getReaderContentProvider() !== provider) throw new Error('文档刚刚切换，请重新读取')
    return `${text}\n\n[图片信息暂不可用；可用 montree_capture_viewport 查看当前阅读区。]`
  }
  if (getReaderContentProvider() !== provider) throw new Error('文档刚刚切换，请重新读取')
  if (images.length === 0) return text
  const shown = images.slice(0, 4).map(compactInlineImage)
  while (shown.length > 1 && JSON.stringify(shown).length > 1200) shown.pop()
  const summary = JSON.stringify({ total: images.length, truncated: shown.length < images.length, images: shown })
  return `${text}\n\n[文档图片：${images.length} 项；以下是图片引用，尚未提供图片像素。可调用 montree_list_images 查看列表，montree_capture_viewport 查看当前阅读区。]\n${summary}`
}
