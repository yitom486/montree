import { err, type AppError, type Result } from '@montree/contracts'
import type { ClassifiedDroppedPath } from '../../contracts/file-drop'

/**
 * Electron 32+ 已移除 `File.path`，必须经 preload 的 `webUtils.getPathForFile` 解析本地路径；
 * 测试或非 Electron 环境回退 `file.path`。
 */
export function getDroppedFilePath(file: File): string | undefined {
  const bridged = window.montreeFileDrop?.getPathForFile(file)?.trim()
  if (bridged) return bridged
  const withPath = file as File & { path?: string }
  return typeof withPath.path === 'string' && withPath.path.trim() ? withPath.path.trim() : undefined
}

export async function classifyDroppedPath(
  targetPath: string,
): Promise<Result<ClassifiedDroppedPath, AppError>> {
  const api = window.montreeFileDrop
  if (!api || typeof api.classifyPath !== 'function') {
    return err({ code: 'API_UNAVAILABLE', message: '文件拖放接口未就绪，请重启应用后重试' })
  }
  return api.classifyPath(targetPath)
}
