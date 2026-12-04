import { err, type AppError, type Result } from '@montree/contracts'
import type { BinaryDocumentOpenProgress, BinaryDocumentStat } from '../../contracts/binary-document-open'

function requireApi(): Result<NonNullable<Window['montreeBinaryDocumentOpen']>, AppError> {
  if (!window.montreeBinaryDocumentOpen) {
    return err({
      code: 'API_UNAVAILABLE',
      message: '二进制文档打开 API 不可用，请重启应用后重试',
    })
  }
  return { ok: true, value: window.montreeBinaryDocumentOpen }
}

export const binaryDocumentApi = {
  async stat(filePath: string): Promise<Result<BinaryDocumentStat, AppError>> {
    const api = requireApi()
    if (!api.ok) return api
    return api.value.stat(filePath)
  },

  onProgress(callback: (progress: BinaryDocumentOpenProgress) => void): () => void {
    const api = window.montreeBinaryDocumentOpen
    if (!api) return () => {}
    return api.onProgress(callback)
  },
}
