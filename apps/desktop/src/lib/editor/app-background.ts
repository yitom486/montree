import type { CSSProperties } from 'react'
import type { ThemeAppearance } from './theme-presets'

export type AppBackgroundPresetId =
  | 'none'
  | 'aurora-mist'
  | 'paper-grain'
  | 'blueprint-grid'
  | 'nebula-glow'
  | 'custom'

export type AppBackgroundFit = 'cover' | 'contain' | 'corner' | 'tile'

export interface AppBackgroundSettings {
  preset: AppBackgroundPresetId
  customImageName?: string
  /** 图层不透明度（0.04 ~ 0.45） */
  opacity: number
  /** 高斯模糊半径 px（0 ~ 20） */
  blur: number
  /** 自定义图片铺排方式 */
  fit: AppBackgroundFit
  /** 是否同步透出到阅读器正文表面 */
  applyToReader: boolean
}

export const BACKGROUND_OPACITY_MIN = 0.04
export const BACKGROUND_OPACITY_MAX = 0.45
export const BACKGROUND_BLUR_MIN = 0
export const BACKGROUND_BLUR_MAX = 20

export const DEFAULT_APP_BACKGROUND: AppBackgroundSettings = {
  preset: 'none',
  opacity: 0.16,
  blur: 0,
  fit: 'cover',
  applyToReader: false,
}

export interface BackgroundPresetMeta {
  id: AppBackgroundPresetId
  name: string
  description: string
}

export const BUILTIN_BACKGROUND_PRESETS: readonly BackgroundPresetMeta[] = [
  { id: 'none', name: '无背景', description: '保持纯色主题画布' },
  { id: 'aurora-mist', name: '极光柔雾', description: '随主题主色柔和晕染' },
  { id: 'paper-grain', name: '宣纸肌理', description: '细腻亚麻纹理质感' },
  { id: 'blueprint-grid', name: '微光网格', description: '极细精密坐标暗纹' },
  { id: 'nebula-glow', name: '星云光晕', description: '对角流光氛围渐变' },
  { id: 'custom', name: '自定义图片', description: '本地图片实时预览，免重启生效' },
]

export const BACKGROUND_FIT_OPTIONS: ReadonlyArray<{ value: AppBackgroundFit; label: string }> = [
  { value: 'cover', label: '铺满填充' },
  { value: 'contain', label: '居中适配' },
  { value: 'corner', label: '右下角立绘' },
  { value: 'tile', label: '平铺重复' },
]

const VALID_PRESETS = new Set<AppBackgroundPresetId>(
  BUILTIN_BACKGROUND_PRESETS.map((p) => p.id),
)
const VALID_FITS = new Set<AppBackgroundFit>(['cover', 'contain', 'corner', 'tile'])

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

export function normalizeAppBackground(raw: unknown): AppBackgroundSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_APP_BACKGROUND }
  }
  const obj = raw as Record<string, unknown>
  const preset = VALID_PRESETS.has(obj.preset as AppBackgroundPresetId)
    ? (obj.preset as AppBackgroundPresetId)
    : DEFAULT_APP_BACKGROUND.preset
  const fit = VALID_FITS.has(obj.fit as AppBackgroundFit)
    ? (obj.fit as AppBackgroundFit)
    : DEFAULT_APP_BACKGROUND.fit
  const opacity = Number(
    clamp(
      typeof obj.opacity === 'number' ? obj.opacity : Number(obj.opacity),
      BACKGROUND_OPACITY_MIN,
      BACKGROUND_OPACITY_MAX,
      DEFAULT_APP_BACKGROUND.opacity,
    ).toFixed(2),
  )
  const blur = Math.round(
    clamp(
      typeof obj.blur === 'number' ? obj.blur : Number(obj.blur),
      BACKGROUND_BLUR_MIN,
      BACKGROUND_BLUR_MAX,
      DEFAULT_APP_BACKGROUND.blur,
    ),
  )

  return {
    preset,
    ...(typeof obj.customImageName === 'string' && obj.customImageName.trim()
      ? { customImageName: obj.customImageName.trim() }
      : {}),
    opacity,
    blur,
    fit,
    applyToReader: obj.applyToReader === true,
  }
}

function paperGrainSvgDataUrl(appearance: ThemeAppearance): string {
  const dot = appearance === 'dark' ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.16)'
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='28' height='28' viewBox='0 0 28 28'><circle cx='4' cy='5' r='1' fill='${dot}'/><circle cx='18' cy='11' r='0.9' fill='${dot}'/><circle cx='9' cy='21' r='1.1' fill='${dot}'/><circle cx='24' cy='24' r='0.8' fill='${dot}'/></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

/**
 * 解析当前背景设置对应的实时内联 CSS（无网络请求，修改任意参数立即生效）。
 * 未启用或自定义图片未就绪时返回 `null`。
 */
export function resolveBackgroundLayerStyle(
  settings: AppBackgroundSettings,
  appearance: ThemeAppearance,
  customImageUrl: string | null,
): CSSProperties | null {
  if (settings.preset === 'none') return null

  const base: CSSProperties = {
    opacity: settings.opacity,
    ...(settings.blur > 0
      ? {
          filter: `blur(${settings.blur}px)`,
          transform: 'scale(1.04)',
        }
      : {}),
  }

  switch (settings.preset) {
    case 'aurora-mist': {
      const secondary =
        appearance === 'dark' ? 'rgba(99, 102, 241, 0.34)' : 'rgba(56, 189, 248, 0.24)'
      const tertiary =
        appearance === 'dark' ? 'rgba(236, 72, 153, 0.22)' : 'rgba(16, 185, 129, 0.22)'
      return {
        ...base,
        backgroundImage: [
          'radial-gradient(65% 60% at 14% 16%, color-mix(in srgb, var(--primary) 55%, transparent), transparent 72%)',
          `radial-gradient(58% 54% at 86% 22%, ${secondary}, transparent 70%)`,
          `radial-gradient(62% 58% at 62% 88%, ${tertiary}, transparent 72%)`,
        ].join(', '),
      }
    }

    case 'paper-grain':
      return {
        ...base,
        backgroundImage: paperGrainSvgDataUrl(appearance),
        backgroundRepeat: 'repeat',
        backgroundSize: '28px 28px',
      }

    case 'blueprint-grid': {
      const line =
        appearance === 'dark' ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.12)'
      return {
        ...base,
        backgroundImage: [
          `linear-gradient(to right, ${line} 1px, transparent 1px)`,
          `linear-gradient(to bottom, ${line} 1px, transparent 1px)`,
        ].join(', '),
        backgroundSize: '32px 32px',
        backgroundRepeat: 'repeat',
      }
    }

    case 'nebula-glow': {
      const glowA =
        appearance === 'dark' ? 'rgba(168, 85, 247, 0.38)' : 'rgba(139, 92, 246, 0.24)'
      const glowB =
        appearance === 'dark' ? 'rgba(45, 212, 191, 0.28)' : 'rgba(14, 165, 233, 0.22)'
      return {
        ...base,
        backgroundImage: [
          `linear-gradient(128deg, ${glowA} 0%, transparent 48%, ${glowB} 100%)`,
          'radial-gradient(50% 50% at 80% 80%, color-mix(in srgb, var(--primary) 42%, transparent), transparent 70%)',
        ].join(', '),
      }
    }

    case 'custom': {
      if (!customImageUrl) return null
      const safeUrl = customImageUrl.replace(/"/g, '\\"')
      const fitMap: Record<AppBackgroundFit, Pick<CSSProperties, 'backgroundSize' | 'backgroundPosition' | 'backgroundRepeat'>> = {
        cover: {
          backgroundSize: 'cover',
          backgroundPosition: 'center center',
          backgroundRepeat: 'no-repeat',
        },
        contain: {
          backgroundSize: 'contain',
          backgroundPosition: 'center center',
          backgroundRepeat: 'no-repeat',
        },
        corner: {
          backgroundSize: 'auto min(56vh, 460px)',
          backgroundPosition: 'right 24px bottom 24px',
          backgroundRepeat: 'no-repeat',
        },
        tile: {
          backgroundSize: 'auto',
          backgroundPosition: 'top left',
          backgroundRepeat: 'repeat',
        },
      }
      return {
        ...base,
        backgroundImage: `url("${safeUrl}")`,
        ...fitMap[settings.fit],
      }
    }
  }
}
