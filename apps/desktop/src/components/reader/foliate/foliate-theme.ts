import {
  READER_PALETTE,
  applyEpubReadingLayout,
  getEpubThemeRules,
  type ReaderTypography,
} from '@montree/reader-core'
import {
  DEFAULT_DARK_PRESET,
  DEFAULT_LIGHT_PRESET,
  getThemePreset,
  type ThemePresetId,
} from '@/lib/editor/theme-presets'
import type { AppTheme } from '@/stores/editor-ui-store'

export const READING_PROGRESS_SAVE_MS = 400
export const FOLIATE_READER_STYLE_ID = 'foliate-reader-theme'
export const FOLIATE_HOST_SCROLLBAR_STYLE_ID = 'montree-foliate-scrollbar'
export const FOLIATE_SCROLLBAR_THUMB_VAR = '--montree-foliate-scrollbar-thumb'
export const FOLIATE_SCROLLBAR_THUMB_HOVER_VAR = '--montree-foliate-scrollbar-thumb-hover'
export const EPUB_MARK_FLAGS_PER_DOC_CAP = 40

/** 同步 `<foliate-paginator>` 与外层 `<foliate-view>` 的 `color-scheme` 及可穿透 closed Shadow DOM 的主题滚动条令牌（零 `!important`）。 */
export function applyFoliateHostTheme(
  renderer: unknown,
  theme: AppTheme,
  themePreset?: ThemePresetId,
  viewElement?: unknown,
): void {
  const syncViewColorScheme = () => {
    if (!viewElement || typeof viewElement !== 'object') return
    const viewStyle = (viewElement as { style?: { colorScheme?: string } }).style
    if (viewStyle) viewStyle.colorScheme = theme
  }
  syncViewColorScheme()

  if (!renderer || typeof renderer !== 'object') return
  const host = renderer as {
    shadowRoot?: ShadowRoot | null
    style?: {
      colorScheme?: string
      setProperty?: (name: string, value: string | null) => void
    }
  }
  try {
    const palette = themePreset ? getThemePreset(themePreset).readerPalette : null
    const muted = palette?.muted ?? (theme === 'dark' ? '#a1a1aa' : '#71717a')
    const thumb = `color-mix(in srgb, ${muted} 30%, transparent)`
    const thumbHover = `color-mix(in srgb, ${muted} 52%, transparent)`

    if (host.style) {
      host.style.colorScheme = theme
      host.style.setProperty?.(FOLIATE_SCROLLBAR_THUMB_VAR, thumb)
      host.style.setProperty?.(FOLIATE_SCROLLBAR_THUMB_HOVER_VAR, thumbHover)
    }

    const shadow = host.shadowRoot
    if (!shadow) return

    let style = shadow.getElementById(FOLIATE_HOST_SCROLLBAR_STYLE_ID) as HTMLStyleElement | null
    if (!style) {
      style = shadow.ownerDocument.createElement('style')
      style.id = FOLIATE_HOST_SCROLLBAR_STYLE_ID
      shadow.appendChild(style)
    }
    style.textContent = [
      `:host { color-scheme: ${theme}; }`,
      '#container::-webkit-scrollbar { width: 6px; height: 6px; }',
      '#container::-webkit-scrollbar-track, #container::-webkit-scrollbar-corner { background: transparent; }',
      '#container::-webkit-scrollbar-thumb {',
      `  background: ${thumb};`,
      '  border-radius: 9999px;',
      '}',
      '#container::-webkit-scrollbar-thumb:hover {',
      `  background: ${thumbHover};`,
      '}',
    ].join('\n')
  } catch {
    // 宿主样式或 Shadow Root 不可写时静默忽略
  }
}

/** 触发 `<foliate-paginator>` 在下一帧重采章节文档底色并更新 closed Shadow DOM `#background` 层。 */
export function syncFoliateRendererBackground(renderer: unknown): void {
  if (!renderer || typeof renderer !== 'object') return
  try {
    ;(renderer as { setStyles?: (styles: string) => void }).setStyles?.('')
  } catch {
    // 宿主渲染器未挂载或不可写时静默忽略
  }
}

export type FoliateTypography = ReaderTypography

export interface ApplyDocThemeOptions {
  themePreset?: ThemePresetId
  transparentBg?: boolean
}

/** epub.js themes 规则（selector→props）转可注入 CSS 文本 */
export function themeRulesToCss(rules: Record<string, Record<string, string>>): string {
  return Object.entries(rules)
    .map(([selector, props]) => {
      const body = Object.entries(props)
        .map(([prop, value]) => `${prop}:${value};`)
        .join('')
      return `${selector}{${body}}`
    })
    .join('\n')
}

/** 对 Foliate 渲染节文档注入主题排版、预设色板与隐藏滚动条样式 */
export function applyDocTheme(
  doc: Document,
  theme: AppTheme,
  typography: FoliateTypography,
  options?: ApplyDocThemeOptions,
): void {
  try {
    const colorScheme = theme === 'dark' ? 'dark' : 'light'
    doc.documentElement.style.colorScheme = colorScheme
    if (doc.head) {
      let schemeMeta = doc.head.querySelector('meta[name="color-scheme"]')
      if (!schemeMeta) {
        schemeMeta = doc.createElement('meta')
        schemeMeta.setAttribute('name', 'color-scheme')
        doc.head.appendChild(schemeMeta)
      }
      schemeMeta.setAttribute('content', colorScheme)
    }

    applyEpubReadingLayout(doc, theme, typography)

    const basePalette = READER_PALETTE[theme]
    const presetId = options?.themePreset
    const presetPalette =
      presetId && presetId !== DEFAULT_LIGHT_PRESET && presetId !== DEFAULT_DARK_PRESET
        ? getThemePreset(presetId).readerPalette
        : null
    const targetBg = options?.transparentBg
      ? 'transparent'
      : (presetPalette?.bg ?? basePalette.pageBackground)

    const layoutStyle = doc.getElementById('reader-layout-styles')
    if (layoutStyle?.textContent) {
      layoutStyle.textContent = layoutStyle.textContent.replaceAll(
        `background-color: ${basePalette.pageBackground} !important;`,
        `background-color: ${targetBg};`,
      )
    }

    doc.documentElement.style.setProperty('background-color', targetBg, 'important')
    doc.body?.style.setProperty('background-color', targetBg, 'important')
    if (options?.transparentBg) {
      doc.documentElement.style.setProperty('background-image', 'none', 'important')
      doc.body?.style.setProperty('background-image', 'none', 'important')
    } else {
      doc.documentElement.style.removeProperty('background-image')
      doc.body?.style.removeProperty('background-image')
    }

    const rules = getEpubThemeRules(theme, typography)
    if (rules.html) rules.html.background = targetBg
    if (rules.body) rules.body.background = targetBg
    const css = themeRulesToCss(rules)

    let style = doc.getElementById(FOLIATE_READER_STYLE_ID) as HTMLStyleElement | null
    if (!style && doc.head) {
      style = doc.createElement('style')
      style.id = FOLIATE_READER_STYLE_ID
      doc.head.appendChild(style)
    }
    const extra: string[] = [
      `html,body{background-color:${targetBg} !important;background-image:none !important;}`,
      'html,body{scrollbar-width:none;}',
      'html::-webkit-scrollbar,body::-webkit-scrollbar{width:0 !important;height:0 !important;display:none !important;}',
    ]
    if (presetPalette) {
      extra.push(
        `html,body{color:${presetPalette.text} !important;}`,
        `a,a:visited{color:${presetPalette.link} !important;}`,
        `a:hover{color:${presetPalette.linkHover} !important;}`,
        `pre,code{background-color:${presetPalette.codeBg} !important;}`,
      )
    }
    if (style) {
      style.textContent = `${css}\n${extra.join('\n')}`
    }
  } catch {
    // 章节文档不可写时忽略
  }
}
