// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runViewTransition } from './view-transition'

describe('view-transition', () => {
  const originalStartViewTransition = (document as { startViewTransition?: unknown }).startViewTransition
  const originalMatchMedia = window.matchMedia

  beforeEach(() => {
    vi.useFakeTimers()
    document.documentElement.className = ''
    delete document.documentElement.dataset.vtKind
    delete document.documentElement.dataset.panelResizing
    delete (document as { startViewTransition?: unknown }).startViewTransition
    window.matchMedia = vi.fn().mockImplementation(() => ({ matches: false })) as unknown as typeof window.matchMedia
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.documentElement.className = ''
    delete document.documentElement.dataset.vtKind
    delete document.documentElement.dataset.panelResizing
    if (originalStartViewTransition === undefined) {
      delete (document as { startViewTransition?: unknown }).startViewTransition
    } else {
      ;(document as { startViewTransition?: unknown }).startViewTransition = originalStartViewTransition
    }
    window.matchMedia = originalMatchMedia
  })

  it('falls back to direct update when document.startViewTransition is unavailable', () => {
    const update = vi.fn()
    runViewTransition('workspace-layout', update)

    expect(update).toHaveBeenCalledTimes(1)
    expect(document.documentElement.dataset.vtKind).toBeUndefined()
  })

  it('skips View Transition when reduced motion, theme transition, or panel resize is active', () => {
    const startSpy = vi.fn()
    document.startViewTransition = startSpy as unknown as typeof document.startViewTransition

    window.matchMedia = vi.fn().mockImplementation(() => ({ matches: true })) as unknown as typeof window.matchMedia
    const updateReduced = vi.fn()
    runViewTransition('library-switch', updateReduced)
    expect(updateReduced).toHaveBeenCalledTimes(1)
    expect(startSpy).not.toHaveBeenCalled()

    window.matchMedia = vi.fn().mockImplementation(() => ({ matches: false })) as unknown as typeof window.matchMedia
    document.documentElement.classList.add('theme-transitioning')
    const updateTheme = vi.fn()
    runViewTransition('library-switch', updateTheme)
    expect(updateTheme).toHaveBeenCalledTimes(1)
    expect(startSpy).not.toHaveBeenCalled()

    document.documentElement.classList.remove('theme-transitioning')
    document.documentElement.dataset.panelResizing = 'true'
    const updateResize = vi.fn()
    runViewTransition('workspace-layout', updateResize)
    expect(updateResize).toHaveBeenCalledTimes(1)
    expect(startSpy).not.toHaveBeenCalled()
  })

  it('sets data-vt-kind during startViewTransition and clears it after finished resolves', async () => {
    let resolveFinished!: () => void
    const finished = new Promise<void>((resolve) => {
      resolveFinished = resolve
    })
    let seenKindDuringUpdate: string | undefined

    document.startViewTransition = vi.fn().mockImplementation((cb: () => void) => {
      cb()
      return { finished }
    }) as unknown as typeof document.startViewTransition

    runViewTransition('library-tab-forward', () => {
      seenKindDuringUpdate = document.documentElement.dataset.vtKind
    })

    expect(seenKindDuringUpdate).toBe('library-tab-forward')
    expect(document.documentElement.dataset.vtKind).toBe('library-tab-forward')

    resolveFinished()
    await finished
    await Promise.resolve()

    expect(document.documentElement.dataset.vtKind).toBeUndefined()
  })

  it('supersedes an in-flight transition cleanly without early clearing the active vtKind', async () => {
    let rejectFirst!: (reason?: unknown) => void
    let resolveSecond!: () => void
    let callCount = 0

    document.startViewTransition = vi.fn().mockImplementation((cb: () => void) => {
      callCount += 1
      cb()
      if (callCount === 1) {
        return {
          finished: new Promise<void>((_res, rej) => {
            rejectFirst = rej
          }),
        }
      }
      return {
        finished: new Promise<void>((res) => {
          resolveSecond = res
        }),
      }
    }) as unknown as typeof document.startViewTransition

    const firstUpdate = vi.fn()
    const secondUpdate = vi.fn()

    runViewTransition('workspace-layout', firstUpdate)
    expect(document.documentElement.dataset.vtKind).toBe('workspace-layout')

    runViewTransition('terminal-toggle', secondUpdate)
    expect(document.documentElement.dataset.vtKind).toBe('terminal-toggle')
    expect(firstUpdate).toHaveBeenCalledTimes(1)
    expect(secondUpdate).toHaveBeenCalledTimes(1)

    rejectFirst(new Error('AbortError'))
    await Promise.resolve()
    await Promise.resolve()
    expect(document.documentElement.dataset.vtKind).toBe('terminal-toggle')

    resolveSecond()
    await Promise.resolve()
    await Promise.resolve()
    expect(document.documentElement.dataset.vtKind).toBeUndefined()
  })

  it('absorbs skipped/aborted ready & updateCallbackDone rejections without leaking unhandled rejections', async () => {
    const readyRejected = Promise.reject(new DOMException('Transition was skipped', 'AbortError'))
    const updateDoneRejected = Promise.reject(new DOMException('Transition was skipped', 'AbortError'))
    let resolveFinished!: () => void
    const finished = new Promise<void>((res) => {
      resolveFinished = res
    })

    document.startViewTransition = vi.fn().mockImplementation((cb: () => void) => {
      cb()
      return {
        ready: readyRejected,
        updateCallbackDone: updateDoneRejected,
        finished,
      }
    }) as unknown as typeof document.startViewTransition

    const unhandled: unknown[] = []
    const onUnhandled = (event: PromiseRejectionEvent) => {
      unhandled.push(event.reason)
    }
    window.addEventListener('unhandledrejection', onUnhandled)

    try {
      const update = vi.fn()
      runViewTransition('library-switch', update)
      expect(update).toHaveBeenCalledTimes(1)
      expect(document.documentElement.dataset.vtKind).toBe('library-switch')

      await Promise.resolve()
      await Promise.resolve()
      expect(unhandled).toHaveLength(0)

      resolveFinished()
      await Promise.resolve()
      await Promise.resolve()
      expect(document.documentElement.dataset.vtKind).toBeUndefined()
    } finally {
      window.removeEventListener('unhandledrejection', onUnhandled)
    }
  })
})
