import { getDocumentKind, isReaderDocumentKind } from '@montree/contracts'
import { getDocumentTools } from './context/document-tool-registry'

/**
 * 判断路径是否为支持 Markdown 内容插入的文本编辑器文档（`.md` / `.markdown` / `.mdx` / `.txt`）。
 */
export function isEditableMarkdownOrTextPath(filePath: string | null | undefined): boolean {
  if (!filePath || typeof filePath !== 'string') return false
  if (getDocumentKind(filePath) === 'markdown') return true
  return /\.mdx$/i.test(filePath.trim())
}

/**
 * 当前激活文件是否具备可用的文本编辑器工具槽，且格式适合追加 Markdown 内容。
 */
export function canInsertGenUiToActiveEditor(filePath: string | null | undefined): boolean {
  if (!filePath || !isEditableMarkdownOrTextPath(filePath)) return false
  const provider = getDocumentTools(filePath)
  return provider?.kind === 'text'
}

/**
 * 当前激活文件是否为适合沉淀「图书知识卡片」的阅读类文档（PDF / EPUB / MOBI / AZW / Web 文档）。
 */
export function canSaveGenUiAsBookCard(filePath: string | null | undefined): boolean {
  if (!filePath || typeof filePath !== 'string') return false
  const kind = getDocumentKind(filePath)
  return isReaderDocumentKind(kind) || kind === 'web'
}

export type InsertMarkdownResult = 'inserted' | 'proposed'

/**
 * 将 Markdown 文本追加到当前打开的文本编辑器末尾（自动处理分隔空行，尊重审阅模式）。
 */
export function insertMarkdownIntoActiveEditor(
  filePath: string,
  markdown: string,
): InsertMarkdownResult {
  const clean = markdown.trim()
  if (!clean) {
    throw new Error('没有可插入的内容')
  }
  const provider = getDocumentTools(filePath)
  if (!provider || provider.kind !== 'text') {
    throw new Error('当前文本编辑器未就绪，请先切换到 Markdown 或 TXT 文档')
  }

  const meta = provider.read({ documentPath: filePath, target: 'metadata' }) as {
    revision?: unknown
    length?: unknown
  }
  if (typeof meta?.revision !== 'number' || typeof meta?.length !== 'number') {
    throw new Error('无法读取当前文档状态')
  }

  const docLength = meta.length
  let prefix = ''
  if (docLength > 0) {
    const tailFrom = Math.max(0, docLength - 2)
    const tailRange = provider.read({
      documentPath: filePath,
      target: 'range',
      from: tailFrom,
      to: docLength,
    }) as { text?: unknown }
    const tail = typeof tailRange?.text === 'string' ? tailRange.text : ''
    if (tail.endsWith('\n\n')) prefix = ''
    else if (tail.endsWith('\n')) prefix = '\n'
    else prefix = '\n\n'
  }

  const outcome = provider.edit(
    {
      documentPath: filePath,
      revision: meta.revision,
      expectedCount: 1,
      edits: [
        {
          from: docLength,
          to: docLength,
          expectedText: '',
          text: `${prefix}${clean}\n`,
        },
      ],
    },
    { source: 'text-edit' },
  ) as { status?: unknown } | undefined

  return outcome?.status === 'proposal_created' ? 'proposed' : 'inserted'
}
