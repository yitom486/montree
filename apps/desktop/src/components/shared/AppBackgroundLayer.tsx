import { useEffect, useState } from 'react'
import { useEditorUiStore } from '@/stores/editor-ui-store'
import { resolveBackgroundLayerStyle } from '@/lib/editor/app-background'
import {
  getCachedCustomBackground,
  loadCustomBackgroundImage,
  subscribeCustomBackground,
} from '@/lib/editor/background-image-store'

/**
 * 全局窗口背景渲染层（固定底层，不阻塞任何鼠标或键盘事件）。
 * 配合 `globals.css` 中的 `data-has-background` 与 `color-mix()`，实现零重启、逐帧生效。
 */
export function AppBackgroundLayer() {
  const theme = useEditorUiStore((s) => s.theme)
  const background = useEditorUiStore((s) => s.background)
  const [customUrl, setCustomUrl] = useState<string | null>(
    () => getCachedCustomBackground()?.dataUrl ?? null,
  )

  useEffect(() => {
    let active = true
    void loadCustomBackgroundImage().then((rec) => {
      if (active) setCustomUrl(rec?.dataUrl ?? null)
    })
    const unsubscribe = subscribeCustomBackground(() => {
      setCustomUrl(getCachedCustomBackground()?.dataUrl ?? null)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const layerStyle = resolveBackgroundLayerStyle(background, theme, customUrl)
  const active = Boolean(layerStyle)

  useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    if (active) {
      root.dataset.hasBackground = 'true'
      if (background.applyToReader) {
        root.dataset.bgReader = 'true'
      } else {
        delete root.dataset.bgReader
      }
    } else {
      delete root.dataset.hasBackground
      delete root.dataset.bgReader
    }
    return () => {
      delete root.dataset.hasBackground
      delete root.dataset.bgReader
    }
  }, [active, background.applyToReader])

  if (!layerStyle) return null

  return (
    <div
      aria-hidden="true"
      data-slot="app-background-layer"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      style={{ contain: 'strict', transform: 'translateZ(0)', willChange: 'transform' }}
    >
      <div
        className="h-full w-full transition-[opacity,filter] duration-100 motion-reduce:transition-none"
        style={layerStyle}
      />
    </div>
  )
}
