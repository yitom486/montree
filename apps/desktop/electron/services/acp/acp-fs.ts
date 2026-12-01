import { basename, extname } from 'node:path'
import { acpReadTextFile as sdkReadTextFile } from '@yitom/acp-client/internal'

export { assertPathInsideWorkspace, acpWriteTextFile } from '@yitom/acp-client/internal'

/** 电子书是压缩包/二进制：按文本读只会得到乱码并烧掉大量 token */
const BINARY_DOCUMENT_EXTENSIONS = new Set(['.epub', '.mobi', '.azw', '.azw3', '.pdf'])

export function isBinaryDocumentPath(filePath: string): boolean {
  const extension = extname(filePath) || basename(filePath)
  return BINARY_DOCUMENT_EXTENSIONS.has(extension.toLowerCase())
}

export async function acpReadTextFile(params: {
  path: string
  workspaceRoot: string
  line?: number
  limit?: number
}): Promise<{ content: string }> {
  const binaryDocumentError = () => new Error(
    `Montree 拒绝按文本读取电子书/PDF：${params.path}。` +
      '该格式已由客户端解析，请改为向用户索取所需的章节、目录或视口文本。',
  )
  if (isBinaryDocumentPath(params.path)) throw binaryDocumentError()

  try {
    // SDK realpath 校验也会拦截指向电子书/PDF 的工作区内别名。
    return await sdkReadTextFile({ ...params, blockedExtensions: BINARY_DOCUMENT_EXTENSIONS })
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('拒绝按文本读取受限扩展名文件：')) {
      throw binaryDocumentError()
    }
    throw error
  }
}
