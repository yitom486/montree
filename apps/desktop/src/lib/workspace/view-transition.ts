import { flushSync } from 'react-dom'

export type WorkspaceViewTransitionKind =
  | 'workspace-layout'
  | 'library-switch'
  | 'library-tab-forward'
  | 'library-tab-backward'
  | 'companion-tab'
  | 'terminal-toggle'
  | 'zen-switch'

let transitionSeq = 0

function shouldSkipViewTransition(): boolean {
  if (typeof document === 'undefined') return true
  if (typeof document.startViewTransition !== 'function') return true
  const root = document.documentElement
  if (root.classList.contains('theme-transitioning')) return true
  if (root.dataset.panelResizing === 'true') return true
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return true
  }
  return false
}

/**
 * 编排工作区离散结构切换的 GPU View Transitions：
 * - 主题切换中、侧栏拖拽期、开启减弱动态效果或环境不支持时自动降级为同步更新；
 * - 通过 html[data-vt-kind] 作用域仅在过渡期内绑定 view-transition-name，稳态零合成层开销。
 */
export function runViewTransition(
  kind: WorkspaceViewTransitionKind,
  update: () => void,
): void {
  if (shouldSkipViewTransition()) {
    update()
    return
  }

  const root = document.documentElement
  const seq = ++transitionSeq
  let cleaned = false
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    cleanup()
  }, 450)

  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    if (fallbackTimer !== undefined) {
      clearTimeout(fallbackTimer)
      fallbackTimer = undefined
    }
    if (seq === transitionSeq) {
      delete root.dataset.vtKind
    }
  }

  root.dataset.vtKind = kind

  try {
    const transition = document.startViewTransition(() => {
      try {
        flushSync(update)
      } catch {
        update()
      }
    })

    // Chromium 跳过或打断动画时会同时 reject ready / updateCallbackDone / finished
    if (transition.updateCallbackDone) {
      void Promise.resolve(transition.updateCallbackDone).catch(() => {})
    }
    if (transition.ready) {
      void Promise.resolve(transition.ready).catch(() => {})
    }
    void Promise.resolve(transition.finished)
      .catch(() => {
        // 连续触发或跳过动画时忽略 AbortError
      })
      .finally(cleanup)
  } catch {
    cleanup()
    update()
  }
}
