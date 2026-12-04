import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { getDocumentKind, isOfficeDocumentKind } from '@montree/contracts'
import { err, ok, toAppError, type AppError, type ReadBinaryResult, type Result } from '@montree/contracts'
import {
  BINARY_DOCUMENT_MAX_BYTES,
  BINARY_DOCUMENT_READ_CHUNK_BYTES,
  assessBinaryDocumentSize,
  binaryDocumentEmptyMessage,
  binaryDocumentTooLargeMessage,
  type BinaryDocumentOpenProgress,
  type BinaryDocumentStat,
} from '../../contracts/binary-document-open'
import { documentHash } from './binary-document-service'

const PROGRESS_THROTTLE_MS = 50

function toReadError(error: unknown): AppError {
  const code = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined
  if (code === 'ENOENT') {
    return { code: 'FILE_NOT_FOUND', message: '文件不存在' }
  }
  return toAppError(error, '读取文件失败')
}


export type ReadBinaryFileOptions = {
  onProgress?: (progress: BinaryDocumentOpenProgress) => void
}

function isSupportedBinaryDocument(filePath: string): boolean {
  const kind = getDocumentKind(filePath)
  return kind === 'pdf' || kind === 'epub' || kind === 'mobi' || isOfficeDocumentKind(kind)
}

function unsupportedError(): AppError {
  return {
    code: 'UNSUPPORTED_FORMAT',
    message: '该文件不是支持的二进制文档格式（PDF / EPUB / MOBI / Office）',
  }
}

export async function statBinaryFileByPath(
  filePath: string,
): Promise<Result<BinaryDocumentStat, AppError>> {
  try {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      return err({ code: 'INVALID_ARGUMENT', message: '文件路径不能为空' })
    }
    if (!isSupportedBinaryDocument(filePath)) {
      return err(unsupportedError())
    }
    const info = await stat(filePath)
    if (!info.isFile()) {
      return err({ code: 'FILE_READ_ERROR', message: '该路径不是可打开的文件' })
    }
    if (info.size === 0) {
      return err({ code: 'FILE_READ_ERROR', message: binaryDocumentEmptyMessage() })
    }
    return ok({
      filePath,
      size: info.size,
      verdict: assessBinaryDocumentSize(info.size),
    })
  } catch (error) {
    return err(toReadError(error))
  }
}

export async function readBinaryFileByPath(
  filePath: string,
  options: ReadBinaryFileOptions = {},
): Promise<Result<ReadBinaryResult, AppError>> {
  try {
    const info = await statBinaryFileByPath(filePath)
    if (!info.ok) return info
    if (info.value.verdict === 'too-large') {
      return err({
        code: 'LIMIT_EXCEEDED',
        message: binaryDocumentTooLargeMessage(info.value.size),
      })
    }

    const totalBytes = info.value.size
    if (totalBytes > BINARY_DOCUMENT_MAX_BYTES) {
      return err({
        code: 'LIMIT_EXCEEDED',
        message: binaryDocumentTooLargeMessage(totalBytes),
      })
    }

    const buffer = Buffer.alloc(totalBytes)
    let bytesRead = 0
    let lastEmit = 0

    const emit = (force = false) => {
      const now = Date.now()
      if (!force && now - lastEmit < PROGRESS_THROTTLE_MS) return
      lastEmit = now
      options.onProgress?.({ filePath, bytesRead, totalBytes })
    }

    emit(true)

    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(filePath, { highWaterMark: BINARY_DOCUMENT_READ_CHUNK_BYTES })
      stream.on('data', (chunk: string | Buffer) => {
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        if (bytesRead + bytes.length > totalBytes) {
          stream.destroy()
          reject(new Error('读取过程中文件体积发生变化，请重试'))
          return
        }
        bytes.copy(buffer, bytesRead)
        bytesRead += bytes.length
        emit()
      })
      stream.on('end', () => {
        if (bytesRead !== totalBytes) {
          reject(new Error('读取过程中文件体积发生变化，请重试'))
          return
        }
        resolve()
      })
      stream.on('error', reject)
    })

    emit(true)
    return ok({ filePath, data: new Uint8Array(buffer), hash: documentHash(buffer) })
  } catch (error) {
    return err(toReadError(error))
  }
}
