import type { AppError, Result } from '@montree/contracts'

/**
 * 二进制文档（PDF / EPUB / MOBI / Office）打开体积策略。
 *
 * 网页抓取硬上限 5MB、Typst 源硬上限 4 MiB，二者都是文本解析/LSP 内存边界，
 * 且没有「确认后继续」。PDF / Office 会整包读入主进程再经 IPC 拷到渲染进程，
 * 扫描版 PDF、带图 PPTX 常达数十到一两百兆，不能套用同样的小上限。
 *
 * - 确认阈值 100 MiB：与 Office 保存上限（100 MiB）对齐。超过后先展示体积，
 *   用户可取消或确认再读，避免一声不响占用内存。
 * - 硬上限 512 MiB：主进程缓冲 + IPC 克隆 + 解析器再持有一份，峰值可达体积的
 *   2–3 倍。再高容易在中档机器上 OOM。结构解析另有 200 MiB 上限，互不替代。
 */
export const BINARY_DOCUMENT_CONFIRM_BYTES = 100 * 1024 * 1024
export const BINARY_DOCUMENT_MAX_BYTES = 512 * 1024 * 1024
export const BINARY_DOCUMENT_READ_CHUNK_BYTES = 1024 * 1024

export const BINARY_DOCUMENT_OPEN_IPC = {
  stat: 'file:stat-binary',
  progress: 'file:read-binary-progress',
} as const

export type BinarySizeVerdict = 'ok' | 'confirm' | 'too-large'

export interface BinaryDocumentStat {
  filePath: string
  size: number
  verdict: BinarySizeVerdict
}

export interface BinaryDocumentOpenProgress {
  filePath: string
  bytesRead: number
  totalBytes: number
}

export interface BinaryDocumentOpenAPI {
  stat: (filePath: string) => Promise<Result<BinaryDocumentStat, AppError>>
  onProgress: (callback: (progress: BinaryDocumentOpenProgress) => void) => () => void
}

export function assessBinaryDocumentSize(
  size: number,
  limits: { confirmBytes?: number; maxBytes?: number } = {},
): BinarySizeVerdict {
  const maxBytes = limits.maxBytes ?? BINARY_DOCUMENT_MAX_BYTES
  const confirmBytes = limits.confirmBytes ?? BINARY_DOCUMENT_CONFIRM_BYTES
  if (!Number.isFinite(size) || size < 0) return 'too-large'
  if (size > maxBytes) return 'too-large'
  if (size > confirmBytes) return 'confirm'
  return 'ok'
}

export function formatBinarySize(bytes: number): string {
  const abs = Math.max(0, bytes)
  if (abs < 1024) return `${Math.round(abs)} B`
  if (abs < 1024 * 1024) {
    const kib = abs / 1024
    return `${kib >= 10 ? kib.toFixed(0) : kib.toFixed(1)} KiB`
  }
  const mib = abs / (1024 * 1024)
  if (mib < 1024) return `${mib >= 10 ? mib.toFixed(0) : mib.toFixed(1)} MiB`
  const gib = mib / 1024
  return `${gib >= 10 ? gib.toFixed(0) : gib.toFixed(1)} GiB`
}

export function binaryDocumentTooLargeMessage(
  size: number,
  maxBytes = BINARY_DOCUMENT_MAX_BYTES,
): string {
  return `文件过大（当前 ${formatBinarySize(size)}，上限 ${formatBinarySize(maxBytes)}），无法整包打开`
}

export function binaryDocumentConfirmMessage(size: number): string {
  return `该文件体积为 ${formatBinarySize(size)}。打开时会整包读入内存，可能较慢或占用较多资源。确认继续打开吗？`
}

export function binaryDocumentEmptyMessage(): string {
  return '文件为空，无法打开'
}

export type BinaryDocumentOpenPlan =
  | { kind: 'read'; size: number }
  | { kind: 'confirm'; size: number }
  | { kind: 'error'; error: AppError }

/** 根据 stat 结果决定是直接读、先确认，还是拒绝。确认后再次传入 confirmed 即可放行。 */
export function planBinaryDocumentOpen(
  stat: Result<BinaryDocumentStat, AppError>,
  confirmed = false,
): BinaryDocumentOpenPlan {
  if (!stat.ok) return { kind: 'error', error: stat.error }
  if (stat.value.verdict === 'too-large') {
    return {
      kind: 'error',
      error: { code: 'LIMIT_EXCEEDED', message: binaryDocumentTooLargeMessage(stat.value.size) },
    }
  }
  if (stat.value.verdict === 'confirm' && !confirmed) {
    return { kind: 'confirm', size: stat.value.size }
  }
  return { kind: 'read', size: stat.value.size }
}
