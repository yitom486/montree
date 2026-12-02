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

export const BACKGROUND_OPACITY_MIN = 0.05
export const BACKGROUND_OPACITY_MAX = 0.7
export const BACKGROUND_BLUR_MIN = 0
export const BACKGROUND_BLUR_MAX = 20

export const DEFAULT_APP_BACKGROUND: AppBackgroundSettings = {
  preset: 'none',
  opacity: 0.28,
  blur: 0,
  fit: 'cover',
  applyToReader: true,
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
    applyToReader:
      typeof obj.applyToReader === 'boolean'
        ? obj.applyToReader
        : DEFAULT_APP_BACKGROUND.applyToReader,
  }
}

function paperGrainSvgDataUrl(appearance: ThemeAppearance): string {
  const stroke = appearance === 'dark' ? 'rgba(255,255,255,0.28)' : 'rgba(30,27,24,0.22)'
  const dot = appearance === 'dark' ? 'rgba(255,255,255,0.68)' : 'rgba(30,27,24,0.52)'
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'><path d='M0 8h32M0 24h32M8 0v32M24 0v32' stroke='${stroke}' stroke-width='0.6' fill='none'/><circle cx='5' cy='6' r='1.1' fill='${dot}'/><circle cx='21' cy='12' r='1' fill='${dot}'/><circle cx='11' cy='22' r='1.2' fill='${dot}'/><circle cx='27' cy='27' r='0.9' fill='${dot}'/></svg>`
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
        appearance === 'dark' ? 'rgba(99, 102, 241, 0.85)' : 'rgba(56, 189, 248, 0.78)'
      const tertiary =
        appearance === 'dark' ? 'rgba(236, 72, 153, 0.72)' : 'rgba(16, 185, 129, 0.72)'
      return {
        ...base,
        backgroundImage: [
          'radial-gradient(65% 60% at 14% 16%, color-mix(in srgb, var(--primary) 95%, transparent), transparent 72%)',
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
        backgroundSize: '32px 32px',
      }

    case 'blueprint-grid': {
      const minor =
        appearance === 'dark' ? 'rgba(255, 255, 255, 0.38)' : 'rgba(15, 23, 42, 0.34)'
      const major =
        appearance === 'dark' ? 'rgba(255, 255, 255, 0.72)' : 'rgba(15, 23, 42, 0.62)'
      return {
        ...base,
        backgroundImage: [
          `linear-gradient(to right, ${major} 1px, transparent 1px)`,
          `linear-gradient(to bottom, ${major} 1px, transparent 1px)`,
          `linear-gradient(to right, ${minor} 1px, transparent 1px)`,
          `linear-gradient(to bottom, ${minor} 1px, transparent 1px)`,
        ].join(', '),
        backgroundSize: '120px 120px, 120px 120px, 24px 24px, 24px 24px',
        backgroundRepeat: 'repeat',
      }
    }

    case 'nebula-glow': {
      const glowA =
        appearance === 'dark' ? 'rgba(168, 85, 247, 0.92)' : 'rgba(139, 92, 246, 0.82)'
      const glowMid =
        appearance === 'dark' ? 'rgba(59, 130, 246, 0.55)' : 'rgba(59, 130, 246, 0.48)'
      const glowB =
        appearance === 'dark' ? 'rgba(45, 212, 191, 0.88)' : 'rgba(14, 165, 233, 0.78)'
      return {
        ...base,
        backgroundImage: [
          `linear-gradient(128deg, ${glowA} 0%, ${glowMid} 48%, ${glowB} 100%)`,
          'radial-gradient(50% 50% at 80% 80%, color-mix(in srgb, var(--primary) 85%, transparent), transparent 70%)',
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
