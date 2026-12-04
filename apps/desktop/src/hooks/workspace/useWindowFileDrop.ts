import { useEffect, useRef, useState } from 'react'
import { isOk } from '@montree/contracts'
import { toast } from 'sonner'
import { classifyDroppedPath, getDroppedFilePath } from '@/api/file-drop-api'
import { MONTREE_WORKSPACE_PATHS_MIME } from '@/lib/agent/acp-composer'
import { reportAppError } from '@/lib/workspace/report-error'

const LOCAL_DROP_ZONE_SELECTOR = '[data-drop-zone="local"], [data-slot="agent-composer"], [role="dialog"]'

export function isExternalFileDrag(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false
  const types = Array.from(dataTransfer.types ?? [])
  return types.includes('Files') && !types.includes(MONTREE_WORKSPACE_PATHS_MIME)
}

export function isLocalDropZoneTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(LOCAL_DROP_ZONE_SELECTOR) !== null
}

export interface UseWindowFileDropOptions {
  enabled?: boolean
  onOpenFile: (filePath: string) => void | Promise<void>
  onOpenFolder: (folderPath: string) => void | Promise<void>
}

/**
 * 窗口级外部文件 / 文件夹拖放打开：
 * - 空窗/新窗与已有工作区均可直接拖入打开；
 * - 拖入文件夹打开为工作区，拖入文件直接打开而不覆盖现有工作区；
 * - 自动避让右侧 Agent 聊天附件区、文件树内部拖拽与模态弹窗。
 */
export function useWindowFileDrop({
  enabled = true,
  onOpenFile,
  onOpenFolder,
}: UseWindowFileDropOptions): { isDraggingFiles: boolean } {
  const [isDraggingFiles, setIsDraggingFiles] = useState(false)
  const handlersRef = useRef({ onOpenFile, onOpenFolder })
  handlersRef.current = { onOpenFile, onOpenFolder }

  useEffect(() => {
    if (!enabled) {
      setIsDraggingFiles(false)
      return
    }

    const onDragEnterCapture = (event: DragEvent) => {
      if (!isExternalFileDrag(event.dataTransfer)) return
      if (isLocalDropZoneTarget(event.target)) {
        setIsDraggingFiles(false)
      }
    }

    const onDragEnterOrOver = (event: DragEvent) => {
      if (!isExternalFileDrag(event.dataTransfer)) return
      if (isLocalDropZoneTarget(event.target)) {
        setIsDraggingFiles(false)
        return
      }
      event.preventDefault()
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy'
      }
      setIsDraggingFiles(true)
    }

    const onDragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null || isLocalDropZoneTarget(event.relatedTarget)) {
        setIsDraggingFiles(false)
      }
    }

    const clearDragState = () => {
      setIsDraggingFiles(false)
    }

    const onDrop = (event: DragEvent) => {
      setIsDraggingFiles(false)
      if (event.defaultPrevented || !isExternalFileDrag(event.dataTransfer) || isLocalDropZoneTarget(event.target)) {
        return
      }
      event.preventDefault()

      const uniquePaths: string[] = []
      for (const file of Array.from(event.dataTransfer?.files ?? [])) {
        const resolved = getDroppedFilePath(file)
        if (resolved && !uniquePaths.includes(resolved)) {
          uniquePaths.push(resolved)
        }
      }
      if (uniquePaths.length === 0) {
        toast.error('无法读取拖入项目的本地路径')
        return
      }

      const targetPath = uniquePaths[0]!
      const extraCount = uniquePaths.length - 1
      void (async () => {
        const classified = await classifyDroppedPath(targetPath)
        if (!isOk(classified)) {
          reportAppError(classified.error)
          return
        }
        if (classified.value.kind === 'directory') {
          await handlersRef.current.onOpenFolder(classified.value.path)
        } else {
          await handlersRef.current.onOpenFile(classified.value.path)
        }
        if (extraCount > 0) {
          toast.info(`已打开第一个拖入项，其余 ${extraCount} 项未同时打开`)
        }
      })()
    }

    window.addEventListener('dragenter', onDragEnterCapture, { capture: true })
    window.addEventListener('dragenter', onDragEnterOrOver)
    window.addEventListener('dragover', onDragEnterOrOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', clearDragState, { capture: true })
    window.addEventListener('drop', onDrop)
    window.addEventListener('dragend', clearDragState)
    window.addEventListener('blur', clearDragState)

    return () => {
      window.removeEventListener('dragenter', onDragEnterCapture, { capture: true })
      window.removeEventListener('dragenter', onDragEnterOrOver)
      window.removeEventListener('dragover', onDragEnterOrOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', clearDragState, { capture: true })
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('dragend', clearDragState)
      window.removeEventListener('blur', clearDragState)
    }
  }, [enabled])

  useEffect(() => {
    const root = document.documentElement
    if (isDraggingFiles) {
      root.dataset.fileDragging = 'true'
    } else {
      delete root.dataset.fileDragging
    }
    return () => {
      delete root.dataset.fileDragging
    }
  }, [isDraggingFiles])

  return { isDraggingFiles }
}
