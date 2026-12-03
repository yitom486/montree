/** 与 pdf.js `PasswordResponses` 对齐，避免在分类逻辑中拉起 worker。 */
export const PDF_PASSWORD_NEED = 1
export const PDF_PASSWORD_INCORRECT = 2

export type PdfLoadErrorKind = 'read' | 'parse' | 'password-needed' | 'password-incorrect'

export interface PdfLoadError {
  kind: PdfLoadErrorKind
  message: string
}

export type PdfViewerPhase = 'loading' | 'error' | 'password' | 'ready'

interface PasswordLikeError {
  name?: string
  code?: number
  message?: string
}

function readErrorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message
  if (typeof cause === 'object' && cause !== null && 'message' in cause) {
    const message = (cause as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message
  }
  if (typeof cause === 'string' && cause.trim()) return cause
  return fallback
}

function asPasswordError(cause: unknown): PasswordLikeError | null {
  if (!cause || typeof cause !== 'object') return null
  const error = cause as PasswordLikeError
  if (error.name === 'PasswordException') return error
  if (error.code === PDF_PASSWORD_NEED || error.code === PDF_PASSWORD_INCORRECT) return error
  return null
}

export function classifyPdfReadError(cause: unknown): PdfLoadError {
  return {
    kind: 'read',
    message: readErrorMessage(cause, '无法读取该 PDF 文件'),
  }
}

export function classifyPdfOpenError(
  cause: unknown,
  options?: { hadPassword?: boolean },
): PdfLoadError {
  const passwordError = asPasswordError(cause)
  if (passwordError) {
    const incorrect =
      passwordError.code === PDF_PASSWORD_INCORRECT ||
      (passwordError.code !== PDF_PASSWORD_NEED && Boolean(options?.hadPassword))
    return {
      kind: incorrect ? 'password-incorrect' : 'password-needed',
      message: incorrect ? '密码不正确，请重新输入。' : '请输入密码后打开。',
    }
  }

  const name = cause instanceof Error ? cause.name : undefined
  if (name === 'InvalidPDFException' || name === 'MissingPDFException') {
    return {
      kind: 'parse',
      message: '无法解析该 PDF，文件可能已损坏或不是有效的 PDF。',
    }
  }

  return {
    kind: 'parse',
    message: readErrorMessage(cause, 'PDF 加载失败'),
  }
}

export function isPdfPasswordError(error: PdfLoadError | null | undefined): boolean {
  return error?.kind === 'password-needed' || error?.kind === 'password-incorrect'
}

export function resolvePdfViewerPhase(input: {
  isBinaryLoading: boolean
  hasDocument: boolean
  loadError: PdfLoadError | null
}): PdfViewerPhase {
  if (input.isBinaryLoading) return 'loading'
  if (isPdfPasswordError(input.loadError)) return 'password'
  if (input.loadError) return 'error'
  if (!input.hasDocument) return 'loading'
  return 'ready'
}
