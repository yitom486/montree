import type { AppError, Result } from '@montree/contracts'

export const FILE_DROP_IPC = {
  classifyPath: 'file-drop:classify-path',
} as const

export type DroppedPathKind = 'file' | 'directory'

export interface ClassifiedDroppedPath {
  path: string
  kind: DroppedPathKind
}

export interface FileDropAPI {
  getPathForFile: (file: File) => string
  classifyPath: (targetPath: string) => Promise<Result<ClassifiedDroppedPath, AppError>>
}
