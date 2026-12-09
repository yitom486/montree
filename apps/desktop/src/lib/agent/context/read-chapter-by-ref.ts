import { useReaderNavigationStore } from '@/stores/reader-navigation-store'
import {
  getReaderContentProvider,
  normalizeReaderText,
  type ReaderUnitText,
} from './reader-content-registry'

export interface ReadChapterArgs {
  /** 目录 flatIndex（与 montree_get_toc.entries[].index 一致） */
  flatIndex?: number
  /** 章节标题；可与 flatIndex 二选一，精确匹配优先，其次包含匹配 */
  title?: string
  /** 字符起始偏移量（用于长章节续读） */
  offset?: number
  /** 单次最大字符数 */
  maxChars?: number
}

export interface ReadChapterResult {
  href?: string
  index: number
  label: string
  text: string
  /** 标题解析方式 */
  matchedBy: 'flatIndex' | 'title-exact' | 'title-includes'
}

function resolveUnitIndex(
  units: readonly { label: string }[],
  args: ReadChapterArgs,
): { index: number; matchedBy: ReadChapterResult['matchedBy'] } {
  if (typeof args.flatIndex === 'number' && Number.isFinite(args.flatIndex)) {
    const index = Math.trunc(args.flatIndex)
    if (index < 0 || index >= units.length) {
      throw new Error(`flatIndex 越界：有效范围 0..${Math.max(0, units.length - 1)}，收到 ${index}`)
    }
    return { index, matchedBy: 'flatIndex' }
  }

  const title = args.title?.trim()
  if (!title) {
    throw new Error('请提供 flatIndex 或 title（与目录条目对应）')
  }

  const lower = title.toLowerCase()
  const exact = units.findIndex((unit) => unit.label.trim().toLowerCase() === lower)
  if (exact >= 0) return { index: exact, matchedBy: 'title-exact' }

  const partial = units.findIndex((unit) => unit.label.toLowerCase().includes(lower))
  if (partial >= 0) return { index: partial, matchedBy: 'title-includes' }

  throw new Error(`目录中找不到标题含「${title}」的条目，可先用 montree_read(scope=toc) 核对`)
}

/**
 * 按目录 flatIndex 或标题取某一章/页正文（不跳转阅读位置）。
 * 优先走 provider.getUnitByIndex；否则用 iterateUnits 按 label 匹配。
 */
export async function readChapterByRef(args: ReadChapterArgs): Promise<ReadChapterResult> {
  const provider = getReaderContentProvider()
  if (!provider) {
    throw new Error('当前没有打开的文档，或该格式暂不支持提取正文')
  }

  const reader = useReaderNavigationStore.getState()
  const units =
    (provider.getUnitsAsync ? await provider.getUnitsAsync() : provider.getUnits?.()) ??
    (reader.filePath === provider.filePath && reader.ready ? reader.units : [])
  if (units.length === 0) {
    throw new Error('目录尚未就绪，请稍后再试或先调用 montree_read(scope=toc)')
  }

  const { index, matchedBy } = resolveUnitIndex(units, args)
  const label = units[index]!.label

  let unit: ReaderUnitText | null = null
  if (provider.getUnitByIndex) {
    unit = await provider.getUnitByIndex(index)
  } else if (provider.iterateUnits) {
    for await (const item of provider.iterateUnits()) {
      if (item.label === label || item.label.toLowerCase() === label.toLowerCase()) {
        unit = item
        break
      }
    }
  } else {
    throw new Error('当前文档格式暂不支持按章节读取')
  }

  if (!unit?.text.trim()) {
    const unitHref = units[index]?.href
    if (unitHref && /^https?:\/\//i.test(unitHref)) {
      throw new Error(
        `未能读取「${label}」（index=${index}）的正文：目标网页为 ${unitHref}；请检查页面是否可访问或需要登录，不要将本错误当作章节正文。`,
      )
    }
    throw new Error(`未能读取「${label}」（index=${index}）的正文`)
  }

  const rawHref = (unit.href ?? units[index]?.href)?.trim()
  const compactHref =
    rawHref && (/^https?:\/\//i.test(rawHref) || /^\d+$/.test(rawHref)) ? rawHref : undefined

  return {
    index,
    label: unit.label || label,
    ...(compactHref ? { href: compactHref } : {}),
    text: normalizeReaderText(unit.text, {
      ...(args.maxChars !== undefined ? { maxChars: args.maxChars } : {}),
      offset: args.offset,
      continuationHint: `scope="chapter", flatIndex=${index}`,
    }),
    matchedBy,
  }
}
