import { applyEpubReadingLayout, getEpubThemeRules, type ReaderTypography } from '@yitom/reader-core'
import {
  DEFAULT_DARK_PRESET,
  DEFAULT_LIGHT_PRESET,
  getThemePreset,
  type ThemePresetId,
} from '@/lib/editor/theme-presets'
import type { AppTheme } from '@/stores/editor-ui-store'

export const READING_PROGRESS_SAVE_MS = 400
export const FOLIATE_READER_STYLE_ID = 'foliate-reader-theme'
export const EPUB_MARK_FLAGS_PER_DOC_CAP = 40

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
    applyEpubReadingLayout(doc, theme, typography)
    const css = themeRulesToCss(getEpubThemeRules(theme, typography))
    let style = doc.getElementById(FOLIATE_READER_STYLE_ID) as HTMLStyleElement | null
    if (!style) {
      style = doc.createElement('style')
      style.id = FOLIATE_READER_STYLE_ID
      doc.head.appendChild(style)
    }
    const extra: string[] = [
      'html,body{scrollbar-width:none;}',
      'html::-webkit-scrollbar,body::-webkit-scrollbar{width:0 !important;height:0 !important;display:none !important;}',
    ]
    const presetId = options?.themePreset
    if (presetId && presetId !== DEFAULT_LIGHT_PRESET && presetId !== DEFAULT_DARK_PRESET) {
      const p = getThemePreset(presetId).readerPalette
      extra.push(
        `html,body{background-color:${p.bg} !important;color:${p.text} !important;}`,
        `a,a:visited{color:${p.link} !important;}`,
        `a:hover{color:${p.linkHover} !important;}`,
        `pre,code{background-color:${p.codeBg} !important;}`,
      )
    }
    if (options?.transparentBg) {
      extra.push('html,body{background-color:transparent !important;}')
    }
    style.textContent = `${css}\n${extra.join('\n')}`
  } catch {
    // 章节文档不可写时忽略
  }
}
