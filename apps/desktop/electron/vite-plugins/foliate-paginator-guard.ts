import type { Plugin } from 'vite'

const PAGINATOR_SCROLLBAR_CSS = `        #container::-webkit-scrollbar {
            width: 6px;
            height: 6px;
        }
        #container::-webkit-scrollbar-track,
        #container::-webkit-scrollbar-corner {
            background: transparent;
        }
        #container::-webkit-scrollbar-thumb {
            background: var(--montree-foliate-scrollbar-thumb, color-mix(in srgb, var(--muted-foreground, #88847c) 30%, transparent));
            border-radius: 9999px;
        }
        #container::-webkit-scrollbar-thumb:hover {
            background: var(--montree-foliate-scrollbar-thumb-hover, color-mix(in srgb, var(--muted-foreground, #88847c) 52%, transparent));
        }`

const FIXED_LAYOUT_SCROLLBAR_CSS = `        :host::-webkit-scrollbar {
            width: 6px;
            height: 6px;
        }
        :host::-webkit-scrollbar-track,
        :host::-webkit-scrollbar-corner {
            background: transparent;
        }
        :host::-webkit-scrollbar-thumb {
            background: var(--montree-foliate-scrollbar-thumb, color-mix(in srgb, var(--muted-foreground, #88847c) 30%, transparent));
            border-radius: 9999px;
        }
        :host::-webkit-scrollbar-thumb:hover {
            background: var(--montree-foliate-scrollbar-thumb-hover, color-mix(in srgb, var(--muted-foreground, #88847c) 52%, transparent));
        }`

const FIXED_LAYOUT_STYLE_ANCHOR = /(sheet\.replaceSync\(`:host\s*\{[\s\S]*?\})(`\))/

/** 为 third-party/foliate-js 的 closed Shadow DOM 渲染器注入空指针守卫与主题化细滚动条样式。 */
export function transformFoliateRendererSource(code: string, id: string): string | null {
  if (id.includes('paginator.js')) {
    if (!code.includes('</style>')) {
      throw new Error(`foliate-paginator-guard: missing </style> anchor in ${id}`)
    }
    return code
      .replace(
        /const setStylesImportant = \(el, styles\) => \{/,
        'const setStylesImportant = (el, styles) => {\n        if (!el?.style) return',
      )
      .replace(
        /render\(\)\s*\{([\s\S]*?)if \(!this\.#view\) return/,
        'render() {$1if (!this.#view || !this.#view.document?.documentElement) return',
      )
      .replace(
        /scrolled\(\{ gap, columnWidth \}\)\s*\{([\s\S]*?)const doc = this\.document/,
        'scrolled({ gap, columnWidth }) {$1const doc = this.document\n        if (!doc?.documentElement || !doc?.body) return',
      )
      .replace(
        /columnize\(\{ width, height, gap, columnWidth \}\)\s*\{([\s\S]*?)const doc = this\.document/,
        'columnize({ width, height, gap, columnWidth }) {$1const doc = this.document\n        if (!doc?.documentElement || !doc?.body) return',
      )
      .replace(
        /#observer = new ResizeObserver\(\(\) => this\.render\(\)\)/,
        '#observer = new ResizeObserver(() => requestAnimationFrame(() => this.render()))',
      )
      .replace('</style>', `${PAGINATOR_SCROLLBAR_CSS}\n        </style>`)
  }

  if (id.includes('fixed-layout.js')) {
    if (!FIXED_LAYOUT_STYLE_ANCHOR.test(code)) {
      throw new Error(`foliate-paginator-guard: missing sheet.replaceSync anchor in ${id}`)
    }
    return code.replace(FIXED_LAYOUT_STYLE_ANCHOR, `$1\n${FIXED_LAYOUT_SCROLLBAR_CSS}$2`)
  }

  return null
}

/** 修复 foliate-js paginator 在 iframe 尚未加载完成即触发 ResizeObserver 时读取 null.documentElement 报错，并注入闭域滚动条样式。 */
export function foliatePaginatorGuardPlugin(): Plugin {
  return {
    name: 'foliate-paginator-guard',
    transform(code, id) {
      return transformFoliateRendererSource(code, id)
    },
  }
}
