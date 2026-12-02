export type ThemeAppearance = 'light' | 'dark'

export type LightThemePresetId =
  | 'paper-white'
  | 'github-light'
  | 'catppuccin-latte'
  | 'solarized-light'

export type DarkThemePresetId =
  | 'graphite-dark'
  | 'dracula'
  | 'github-dark'
  | 'tokyo-night'
  | 'catppuccin-mocha'
  | 'nord'

export type ThemePresetId = LightThemePresetId | DarkThemePresetId

export interface ThemeReaderPalette {
  bg: string
  text: string
  muted: string
  link: string
  linkHover: string
  border: string
  codeBg: string
}

export interface ThemePreset {
  id: ThemePresetId
  name: string
  description: string
  appearance: ThemeAppearance
  /** 三联预览色点：[背景, 表面, 主强调色] */
  swatches: readonly [string, string, string]
  cssVars: Record<string, string>
  readerPalette: ThemeReaderPalette
}

export const DEFAULT_LIGHT_PRESET: ThemePresetId = 'paper-white'
export const DEFAULT_DARK_PRESET: ThemePresetId = 'graphite-dark'
export const THEME_BOOT_STORAGE_KEY = 'montree-theme-boot'

/** 由 `globals.css` 从 `--theme-*` 派生的语义表面变量，避免内联样式阻塞窗口背景透出。 */
export const DERIVED_SURFACE_CSS_VARS = [
  '--background',
  '--sidebar',
  '--editor',
  '--preview',
  '--card',
  '--secondary',
  '--muted',
  '--color-bg-base',
  '--color-bg-surface',
  '--color-bg-elevated',
] as const

interface PaletteSpec {
  id: ThemePresetId
  name: string
  description: string
  appearance: ThemeAppearance
  bgBase: string
  bgSurface: string
  bgElevated: string
  popover: string
  textPrimary: string
  textSecondary: string
  textMuted: string
  primary: string
  primaryForeground: string
  primaryHover: string
  accentSecondary: string
  destructive: string
  success: string
  warning: string
  info: string
  codeBg: string
}

function buildCssVars(spec: PaletteSpec): Record<string, string> {
  const isDark = spec.appearance === 'dark'
  const borderSubtle = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.08)'
  const borderHover = isDark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(0, 0, 0, 0.16)'
  const borderStrong = isDark ? 'rgba(255, 255, 255, 0.24)' : 'rgba(0, 0, 0, 0.24)'
  const hudBg = `color-mix(in srgb, ${spec.bgSurface} 96%, transparent)`
  const accentSubtle = `color-mix(in srgb, ${spec.primary} ${isDark ? 18 : 10}%, transparent)`

  const lightMarks = {
    '--color-mark-yellow': '#fbe89b',
    '--color-mark-yellow-text': '#1f1e1b',
    '--color-mark-green': '#d8ebd9',
    '--color-mark-green-text': '#234932',
    '--color-mark-blue': '#d9e7f2',
    '--color-mark-blue-text': '#224560',
    '--color-mark-purple': '#eddff2',
    '--color-mark-purple-text': '#593266',
    '--card-concept-bg': '#ebf2f7',
    '--card-concept-text': '#2e5166',
    '--card-quote-bg': '#fdf3eb',
    '--card-quote-text': '#7d4a2b',
    '--card-method-bg': '#eff6f1',
    '--card-method-text': '#2b583b',
    '--card-diagram-bg': '#f5f2f7',
    '--card-diagram-text': '#524060',
    '--card-question-bg': '#fef8eb',
    '--card-question-text': '#8c5a2b',
  }

  const darkMarks = {
    '--color-mark-yellow': 'rgba(251, 232, 155, 0.26)',
    '--color-mark-yellow-text': '#fbe89b',
    '--color-mark-green': 'rgba(134, 186, 152, 0.24)',
    '--color-mark-green-text': '#a8e0be',
    '--color-mark-blue': 'rgba(110, 155, 195, 0.24)',
    '--color-mark-blue-text': '#b6dbfa',
    '--color-mark-purple': 'rgba(180, 135, 195, 0.24)',
    '--color-mark-purple-text': '#e6c5f2',
    '--card-concept-bg': 'rgba(56, 189, 248, 0.12)',
    '--card-concept-text': '#89b4d4',
    '--card-quote-bg': 'rgba(251, 146, 60, 0.12)',
    '--card-quote-text': '#e2a67f',
    '--card-method-bg': 'rgba(52, 211, 153, 0.12)',
    '--card-method-text': '#82c496',
    '--card-diagram-bg': 'rgba(192, 132, 252, 0.12)',
    '--card-diagram-text': '#c5a6db',
    '--card-question-bg': 'rgba(250, 204, 21, 0.12)',
    '--card-question-text': '#e3b277',
  }

  return {
    '--theme-background': spec.bgBase,
    '--theme-sidebar': spec.bgElevated,
    '--theme-editor': spec.bgSurface,
    '--theme-preview': spec.bgSurface,
    '--theme-card': spec.bgSurface,
    '--theme-popover': spec.popover,

    '--color-hud-bg': hudBg,
    '--color-hud-border': borderSubtle,
    '--color-border-subtle': borderSubtle,
    '--color-border-hover': borderHover,
    '--color-border-strong': borderStrong,

    '--color-text-primary': spec.textPrimary,
    '--color-text-secondary': spec.textSecondary,
    '--color-text-muted': spec.textMuted,

    '--color-accent-primary': spec.primary,
    '--color-accent-subtle': accentSubtle,
    '--color-accent-hover': spec.primaryHover,
    '--color-accent-secondary': spec.accentSecondary,

    ...(isDark ? darkMarks : lightMarks),

    '--foreground': spec.textPrimary,
    '--card-foreground': spec.textPrimary,
    '--popover': spec.popover,
    '--popover-foreground': spec.textPrimary,
    '--primary': spec.primary,
    '--primary-foreground': spec.primaryForeground,
    '--secondary-foreground': spec.textPrimary,
    '--muted-foreground': spec.textMuted,
    '--accent': accentSubtle,
    '--accent-foreground': isDark ? spec.textPrimary : spec.primary,
    '--destructive': spec.destructive,
    '--success': spec.success,
    '--warning': spec.warning,
    '--info': spec.info,
    '--border': borderSubtle,
    '--input': isDark ? 'rgba(255, 255, 255, 0.13)' : 'rgba(0, 0, 0, 0.10)',
    '--ring': spec.primary,
  }
}

function makePreset(spec: PaletteSpec): ThemePreset {
  return {
    id: spec.id,
    name: spec.name,
    description: spec.description,
    appearance: spec.appearance,
    swatches: [spec.bgBase, spec.bgSurface, spec.primary],
    cssVars: buildCssVars(spec),
    readerPalette: {
      bg: spec.bgSurface,
      text: spec.textPrimary,
      muted: spec.textMuted,
      link: spec.primary,
      linkHover: spec.primaryHover,
      border: spec.appearance === 'dark' ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.10)',
      codeBg: spec.codeBg,
    },
  }
}

export const THEME_PRESETS: readonly ThemePreset[] = [
  makePreset({
    id: 'paper-white',
    name: '纸质白',
    description: '浅燕麦纸底与沉稳墨绿（默认）',
    appearance: 'light',
    bgBase: '#f6f4ee',
    bgSurface: '#ffffff',
    bgElevated: '#edeae2',
    popover: '#edeae2',
    textPrimary: '#1f1e1b',
    textSecondary: '#524f48',
    textMuted: '#88847c',
    primary: '#244638',
    primaryForeground: '#ffffff',
    primaryHover: '#1c382d',
    accentSecondary: '#8c5a3c',
    destructive: '#b91c1c',
    success: '#234932',
    warning: '#8c5a2b',
    info: '#224560',
    codeBg: '#f3f1eb',
  }),
  makePreset({
    id: 'github-light',
    name: 'GitHub 浅色',
    description: '清爽明快的技术文档白与高对比蓝',
    appearance: 'light',
    bgBase: '#f6f8fa',
    bgSurface: '#ffffff',
    bgElevated: '#eef1f4',
    popover: '#ffffff',
    textPrimary: '#1f2328',
    textSecondary: '#4b5563',
    textMuted: '#656d76',
    primary: '#0969da',
    primaryForeground: '#ffffff',
    primaryHover: '#0550ae',
    accentSecondary: '#8250df',
    destructive: '#cf222e',
    success: '#1a7f37',
    warning: '#9a6700',
    info: '#0969da',
    codeBg: '#f6f8fa',
  }),
  makePreset({
    id: 'catppuccin-latte',
    name: 'Catppuccin 拿铁',
    description: '柔和粉彩冷灰底与清透蓝紫点缀',
    appearance: 'light',
    bgBase: '#e6e9ef',
    bgSurface: '#eff1f5',
    bgElevated: '#dce0e8',
    popover: '#eff1f5',
    textPrimary: '#4c4f69',
    textSecondary: '#5c5f77',
    textMuted: '#7c7f93',
    primary: '#1e66f5',
    primaryForeground: '#ffffff',
    primaryHover: '#1750c7',
    accentSecondary: '#8839ef',
    destructive: '#d20f39',
    success: '#40a02b',
    warning: '#df8e1d',
    info: '#04a5e5',
    codeBg: '#e6e9ef',
  }),
  makePreset({
    id: 'solarized-light',
    name: 'Solarized 柔光',
    description: '经久耐看的科学护眼柔和米白',
    appearance: 'light',
    bgBase: '#eee8d5',
    bgSurface: '#fdf6e3',
    bgElevated: '#e6dfc9',
    popover: '#fdf6e3',
    textPrimary: '#2c3d42',
    textSecondary: '#586e75',
    textMuted: '#7b8d91',
    primary: '#268bd2',
    primaryForeground: '#ffffff',
    primaryHover: '#1e71ad',
    accentSecondary: '#2aa198',
    destructive: '#dc322f',
    success: '#859900',
    warning: '#b58900',
    info: '#268bd2',
    codeBg: '#eee8d5',
  }),
  makePreset({
    id: 'graphite-dark',
    name: '石墨黑',
    description: '哑光岩灰底与护眼青苔绿（默认深色）',
    appearance: 'dark',
    bgBase: '#1e1f22',
    bgSurface: '#26272b',
    bgElevated: '#2e3035',
    popover: '#2e3035',
    textPrimary: '#ece9e2',
    textSecondary: '#b4b2aa',
    textMuted: '#8b8980',
    primary: '#528c74',
    primaryForeground: '#1e1f22',
    primaryHover: '#63a388',
    accentSecondary: '#c99363',
    destructive: '#ef4444',
    success: '#82c496',
    warning: '#dfa872',
    info: '#89b4d4',
    codeBg: '#1b1c20',
  }),
  makePreset({
    id: 'dracula',
    name: 'Dracula',
    description: '经典暗夜紫灰与霓虹薰衣草高光',
    appearance: 'dark',
    bgBase: '#21222c',
    bgSurface: '#282a36',
    bgElevated: '#313444',
    popover: '#313444',
    textPrimary: '#f8f8f2',
    textSecondary: '#cfcfe6',
    textMuted: '#8f9ac0',
    primary: '#bd93f9',
    primaryForeground: '#1e1f29',
    primaryHover: '#cca8ff',
    accentSecondary: '#ff79c6',
    destructive: '#ff5555',
    success: '#50fa7b',
    warning: '#f1fa8c',
    info: '#8be9fd',
    codeBg: '#1f202a',
  }),
  makePreset({
    id: 'github-dark',
    name: 'GitHub 深色',
    description: '深邃海蓝黑底与清亮科技蓝',
    appearance: 'dark',
    bgBase: '#0d1117',
    bgSurface: '#161b22',
    bgElevated: '#1f242c',
    popover: '#1f242c',
    textPrimary: '#e6edf3',
    textSecondary: '#b3bdc7',
    textMuted: '#8b949e',
    primary: '#58a6ff',
    primaryForeground: '#0d1117',
    primaryHover: '#79b8ff',
    accentSecondary: '#bc8cff',
    destructive: '#f85149',
    success: '#3fb950',
    warning: '#d29922',
    info: '#58a6ff',
    codeBg: '#0d1117',
  }),
  makePreset({
    id: 'tokyo-night',
    name: 'Tokyo Night',
    description: '东京深夜霓虹靛蓝与冷冽冰蓝',
    appearance: 'dark',
    bgBase: '#16161e',
    bgSurface: '#1a1b26',
    bgElevated: '#24283b',
    popover: '#24283b',
    textPrimary: '#c0caf5',
    textSecondary: '#a9b1d6',
    textMuted: '#787c99',
    primary: '#7aa2f7',
    primaryForeground: '#16161e',
    primaryHover: '#89b4fa',
    accentSecondary: '#bb9af7',
    destructive: '#f7768e',
    success: '#9ece6a',
    warning: '#e0af68',
    info: '#7dcfff',
    codeBg: '#15161f',
  }),
  makePreset({
    id: 'catppuccin-mocha',
    name: 'Catppuccin 摩卡',
    description: '丝绒深空可可紫与温和丁香蓝',
    appearance: 'dark',
    bgBase: '#181825',
    bgSurface: '#1e1e2e',
    bgElevated: '#262637',
    popover: '#262637',
    textPrimary: '#cdd6f4',
    textSecondary: '#bac2de',
    textMuted: '#8b92b2',
    primary: '#cba6f7',
    primaryForeground: '#181825',
    primaryHover: '#d7b9fa',
    accentSecondary: '#89b4fa',
    destructive: '#f38ba8',
    success: '#a6e3a1',
    warning: '#f9e2af',
    info: '#89dceb',
    codeBg: '#171724',
  }),
  makePreset({
    id: 'nord',
    name: 'Nord 北欧极光',
    description: '冷静极地蓝灰与冰川极光青',
    appearance: 'dark',
    bgBase: '#242933',
    bgSurface: '#2e3440',
    bgElevated: '#3b4252',
    popover: '#3b4252',
    textPrimary: '#eceff4',
    textSecondary: '#d8dee9',
    textMuted: '#9aa4b8',
    primary: '#88c0d0',
    primaryForeground: '#242933',
    primaryHover: '#9bd0de',
    accentSecondary: '#81a1c1',
    destructive: '#bf616a',
    success: '#a3be8c',
    warning: '#ebcb8b',
    info: '#81a1c1',
    codeBg: '#272c36',
  }),
]

export const LIGHT_THEME_PRESETS = THEME_PRESETS.filter((p) => p.appearance === 'light')
export const DARK_THEME_PRESETS = THEME_PRESETS.filter((p) => p.appearance === 'dark')

const PRESET_MAP = new Map<ThemePresetId, ThemePreset>(
  THEME_PRESETS.map((preset) => [preset.id, preset]),
)

export function isThemePresetId(value: unknown): value is ThemePresetId {
  return typeof value === 'string' && PRESET_MAP.has(value as ThemePresetId)
}

export function getThemePreset(id: ThemePresetId | string | undefined): ThemePreset {
  if (isThemePresetId(id)) {
    return PRESET_MAP.get(id)!
  }
  return PRESET_MAP.get(DEFAULT_LIGHT_PRESET)!
}

/**
 * 归一化持久化主题与预设（平滑迁移旧版 `'sepia'` → `'paper-white'`）。
 */
export function normalizeThemePreset(
  rawPreset: unknown,
  rawLegacyTheme?: unknown,
): ThemePresetId {
  if (isThemePresetId(rawPreset)) {
    return rawPreset
  }
  if (rawLegacyTheme === 'dark') {
    return DEFAULT_DARK_PRESET
  }
  return DEFAULT_LIGHT_PRESET
}

/**
 * 将主题色板变量与明暗类实时写入根节点，并同步防闪烁启动缓存。
 */
export function applyThemePresetToRoot(
  presetId: ThemePresetId,
  root: HTMLElement | null = typeof document !== 'undefined' ? document.documentElement : null,
): ThemePreset {
  const preset = getThemePreset(presetId)
  if (!root) return preset

  root.classList.remove('light', 'sepia', 'dark')
  root.classList.add(preset.appearance)
  root.dataset.themePreset = preset.id
  root.style.colorScheme = preset.appearance

  for (const prop of DERIVED_SURFACE_CSS_VARS) {
    root.style.removeProperty(prop)
  }

  for (const [prop, value] of Object.entries(preset.cssVars)) {
    root.style.setProperty(prop, value)
  }

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(
        THEME_BOOT_STORAGE_KEY,
        JSON.stringify({
          id: preset.id,
          appearance: preset.appearance,
          vars: preset.cssVars,
        }),
      )
    }
  } catch {
    // 无 localStorage 或沙箱写满时静默忽略
  }

  return preset
}
