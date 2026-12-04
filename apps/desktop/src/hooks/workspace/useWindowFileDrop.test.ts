// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ok } from '@montree/contracts'
import { toast } from 'sonner'
import { MONTREE_WORKSPACE_PATHS_MIME } from '@/lib/agent/acp-composer'
import { classifyDroppedPath } from '@/api/file-drop-api'
import { isExternalFileDrag, useWindowFileDrop } from './useWindowFileDrop'

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    info: vi.fn(),
  },
}))

vi.mock('@/api/file-drop-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/file-drop-api')>()
  return {
    ...actual,
    classifyDroppedPath: vi.fn(),
  }
})

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function createDragEvent(
  type: string,
  options: { types?: string[]; files?: File[]; defaultPrevented?: boolean } = {},
) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent
  Object.defineProperty(event, 'dataTransfer', {
    value: {
      types: options.types ?? ['Files'],
      files: options.files ?? [],
      dropEffect: 'none',
    },
  })
  Object.defineProperty(event, 'relatedTarget', { value: null })
  if (options.defaultPrevented) {
    event.preventDefault()
  }
  return event
}

function fileWithPath(name: string, path: string): File {
  const file = new File(['demo'], name)
  Object.defineProperty(file, 'path', { value: path })
  return file
}

describe('isExternalFileDrag', () => {
  it('accepts OS file drops and ignores internal workspace drags or plain text', () => {
    expect(isExternalFileDrag({ types: ['Files'] } as unknown as DataTransfer)).toBe(true)
    expect(
      isExternalFileDrag({ types: ['Files', MONTREE_WORKSPACE_PATHS_MIME] } as unknown as DataTransfer),
    ).toBe(false)
    expect(isExternalFileDrag({ types: ['text/plain'] } as unknown as DataTransfer)).toBe(false)
    expect(isExternalFileDrag(null)).toBe(false)
  })
})

describe('useWindowFileDrop', () => {
  let root: Root
  let container: HTMLDivElement
  let onOpenFile: ReturnType<typeof vi.fn<(path: string) => void>>
  let onOpenFolder: ReturnType<typeof vi.fn<(path: string) => void>>
  let dragging = false

  function Harness({ enabled = true }: { enabled?: boolean }) {
    const state = useWindowFileDrop({ enabled, onOpenFile, onOpenFolder })
    dragging = state.isDraggingFiles
    return createElement(
      'div',
      null,
      createElement('div', { 'data-testid': 'main-area' }, 'Main'),
      createElement('div', { 'data-slot': 'agent-composer' }, 'Composer'),
      createElement('div', { role: 'dialog' }, 'Dialog'),
    )
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    dragging = false
    onOpenFile = vi.fn()
    onOpenFolder = vi.fn()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(createElement(Harness))
    })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    delete document.documentElement.dataset.fileDragging
  })

  it('toggles dragging state and opens dropped files directly', async () => {
    vi.mocked(classifyDroppedPath).mockResolvedValueOnce(ok({ path: '/tmp/notes.md', kind: 'file' }))

    await act(async () => {
      window.dispatchEvent(createDragEvent('dragover', { types: ['Files'] }))
    })
    expect(dragging).toBe(true)
    expect(document.documentElement.dataset.fileDragging).toBe('true')

    await act(async () => {
      window.dispatchEvent(
        createDragEvent('drop', {
          types: ['Files'],
          files: [fileWithPath('notes.md', '/tmp/notes.md')],
        }),
      )
      await Promise.resolve()
    })

    expect(dragging).toBe(false)
    expect(document.documentElement.dataset.fileDragging).toBeUndefined()
    expect(onOpenFile).toHaveBeenCalledWith('/tmp/notes.md')
    expect(onOpenFolder).not.toHaveBeenCalled()
  })

  it('opens dropped directory as workspace and notifies when multiple items are dropped', async () => {
    vi.mocked(classifyDroppedPath).mockResolvedValueOnce(ok({ path: '/tmp/book-dir', kind: 'directory' }))

    await act(async () => {
      window.dispatchEvent(
        createDragEvent('drop', {
          types: ['Files'],
          files: [
            fileWithPath('book-dir', '/tmp/book-dir'),
            fileWithPath('second.md', '/tmp/second.md'),
          ],
        }),
      )
      await Promise.resolve()
    })

    expect(onOpenFolder).toHaveBeenCalledWith('/tmp/book-dir')
    expect(onOpenFile).not.toHaveBeenCalled()
    expect(toast.info).toHaveBeenCalledWith('已打开第一个拖入项，其余 1 项未同时打开')
  })

  it('clears window overlay and skips opening when dragging or dropping inside AgentComposer or dialogs', async () => {
    await act(async () => {
      window.dispatchEvent(createDragEvent('dragover', { types: ['Files'] }))
    })
    expect(dragging).toBe(true)

    const composer = container.querySelector('[data-slot="agent-composer"]')!
    await act(async () => {
      composer.dispatchEvent(
        createDragEvent('drop', {
          types: ['Files'],
          files: [fileWithPath('attach.png', '/tmp/attach.png')],
        }),
      )
      await Promise.resolve()
    })

    expect(dragging).toBe(false)
    expect(classifyDroppedPath).not.toHaveBeenCalled()
    expect(onOpenFile).not.toHaveBeenCalled()

    const dialog = container.querySelector('[role="dialog"]')!
    await act(async () => {
      dialog.dispatchEvent(createDragEvent('dragenter', { types: ['Files'] }))
    })
    expect(dragging).toBe(false)
  })
})
