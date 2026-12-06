// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  applyWebDocThemeToDocument,
  buildWebDocReaderDocument,
  WEB_DOC_THEME_STYLE_ID,
} from './web-doc-html'
import { buildWebDocInlineSvgCss, normalizeWebDocInlineSvgs } from './web-doc-svg'

function parseRoot(html: string): HTMLElement {
  const doc = new DOMParser().parseFromString(`<div id="root">${html}</div>`, 'text/html')
  return doc.getElementById('root')!
}

describe('normalizeWebDocInlineSvgs', () => {
  it('为无样式内联散点/前沿图 SVG 添加主题色兜底并去重响应式重复标签', () => {
    const root = parseRoot(`
      <figure id="mini-coding-performance">
        <div class="panel">
          <div class="chart-heading"><p class="chart-title">DeepSWE v1.1</p></div>
          <div class="chartscatter-frame">
            <p class="chartscatter-mobile-y-label" aria-hidden="true">Tasks resolved (%)</p>
            <svg class="chartscatter-plot" viewBox="0 74 800 586" aria-hidden="true">
              <defs>
                <clipPath id="plot-clip"><rect x="0" y="0" width="800" height="560"></rect></clipPath>
              </defs>
              <rect class="plot-bg" x="0" y="74" width="800" height="586"></rect>
              <g class="chartscatter-grid">
                <line x1="84" y1="570" x2="776" y2="570"></line>
                <line x1="84" y1="410" x2="776" y2="410"></line>
              </g>
              <g class="chartscatter-axes">
                <line x1="84" y1="90" x2="84" y2="570"></line>
              </g>
              <g class="chartscatter-y-ticks">
                <text x="70" y="574">0%</text>
                <text x="70" y="414">20%</text>
              </g>
              <text class="chartscatter-y-label" x="24" y="330">Tasks resolved (%)</text>
              <path
                class="chartscatter-band chartscatter-ours"
                style="--chartscatter-ours: var(--brand-emerald)"
                d="M 84 184.4 L 582.5 184.4 L 737.8 483.5 L 582.5 397.7 L 84 215.6 Z"
              ></path>
              <path
                class="chartscatter-connector chartscatter-connector-dashed"
                d="M 84 215.6 L 283.5 232.4 L 737.8 483.5"
              ></path>
              <path
                class="chartscatter-connector chartscatter-connector-solid"
                style="--chartscatter-neutral-dark: #3d3d3d"
                d="M 84 184.4 L 582.5 184.4 L 737.8 483.5"
              ></path>
              <g class="chartscatter-point">
                <circle class="chartscatter-neutral-light" cx="115.7" cy="215.6" r="8.05"></circle>
                <text class="chartscatter-label-full" x="127.7" y="207.6">Ripple-65B (Preview)</text>
                <text class="chartscatter-label-narrow" x="127.7" y="271.6" aria-hidden="true">Ripple-65B (Preview)</text>
              </g>
              <g class="chartscatter-point">
                <rect class="chartscatter-ours" x="575.14" y="177.04" width="14.72" height="14.72"></rect>
                <text class="chartscatter-label-full" x="594.5" y="174.4">Inkling 2 Mini</text>
              </g>
            </svg>
          </div>
        </div>
      </figure>
    `)

    normalizeWebDocInlineSvgs(root)

    expect(root.querySelector('.chart-title')?.classList.contains('web-doc-svg-hidden')).toBe(false)
    expect(
      root.querySelector('.chartscatter-mobile-y-label')?.classList.contains('web-doc-svg-hidden'),
    ).toBe(true)
    expect(root.querySelector('.chartscatter-label-narrow')?.classList.contains('web-doc-svg-hidden')).toBe(
      true,
    )
    expect(root.querySelector('.chartscatter-label-full')?.classList.contains('web-doc-svg-text')).toBe(
      true,
    )

    expect(root.querySelector('#plot-clip rect')?.getAttribute('class')).toBeNull()
    expect(root.querySelector('.plot-bg')?.classList.contains('web-doc-svg-bg')).toBe(true)
    expect(root.querySelector('.chartscatter-grid line')?.classList.contains('web-doc-svg-line')).toBe(true)
    expect(root.querySelector('.chartscatter-band')?.classList.contains('web-doc-svg-area')).toBe(true)

    const dashed = root.querySelector('.chartscatter-connector-dashed')!
    expect(dashed.classList.contains('web-doc-svg-stroke-path')).toBe(true)
    expect(dashed.classList.contains('web-doc-svg-stroke-dashed')).toBe(true)

    const solid = root.querySelector('.chartscatter-connector-solid')!
    expect(solid.classList.contains('web-doc-svg-stroke-path')).toBe(true)
    expect(solid.classList.contains('web-doc-svg-stroke-dashed')).toBe(false)

    expect(root.querySelector('circle')?.classList.contains('web-doc-svg-mark')).toBe(true)
    expect(root.querySelector('.chartscatter-point rect')?.classList.contains('web-doc-svg-mark')).toBe(true)
  })

  it('不干预自带 fill/stroke、继承组色或行内配色样式的 SVG', () => {
    const root = parseRoot(`
      <svg id="stroke-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
        <path d="M5 12h14"></path>
        <line x1="12" y1="5" x2="12" y2="19"></line>
      </svg>
      <svg id="styled-chart" viewBox="0 0 400 200">
        <g fill="#2563eb">
          <path d="M 10 10 L 100 10"></path>
        </g>
        <text x="10" y="20" fill="#333">A</text>
        <text x="40" y="20" style="fill: #666; stroke: #111">B</text>
        <path d="M 10 50 L 100 50" style="fill: none; stroke: #10b981"></path>
        <rect x="10" y="70" width="20" height="20" fill="#ef4444"></rect>
      </svg>
    `)

    normalizeWebDocInlineSvgs(root)

    root.querySelectorAll('path, line, text, rect').forEach((el) => {
      expect(el.getAttribute('class')).toBeNull()
    })
  })

  it('处理非图表纯色 SVG 与无宽高内联图例色块', () => {
    const root = parseRoot(`
      <div class="hero-logo">
        <svg viewBox="-2273 -2250 4546 4486" width="455" height="449">
          <path d="M -100 -100 L 100 -100 L 100 100 Z"></path>
        </svg>
      </div>
      <span class="legend-item">
        <svg viewBox="-10 -10 20 20"><circle cx="0" cy="0" r="7"></circle></svg>
        <span>1 pass</span>
      </span>
      <span class="sized-icon">
        <svg viewBox="-10 -10 20 20" width="20" height="20"><circle cx="0" cy="0" r="7"></circle></svg>
        <span>Sized</span>
      </span>
    `)

    normalizeWebDocInlineSvgs(root)

    expect(root.querySelector('.hero-logo path')?.classList.contains('web-doc-svg-fill')).toBe(true)

    const legendSvg = root.querySelector('.legend-item svg')!
    expect(legendSvg.classList.contains('web-doc-svg-inline-icon')).toBe(true)
    expect(legendSvg.querySelector('circle')?.classList.contains('web-doc-svg-fill')).toBe(true)

    const sizedSvg = root.querySelector('.sized-icon svg')!
    expect(sizedSvg.classList.contains('web-doc-svg-inline-icon')).toBe(false)
    expect(sizedSvg.querySelector('circle')?.classList.contains('web-doc-svg-fill')).toBe(true)
  })

  it('跳过 Mermaid 与 KaTeX 内部 SVG，并保持重复调用幂等', () => {
    const root = parseRoot(`
      <div class="web-doc-mermaid">
        <div class="mermaid">
          <svg viewBox="0 0 200 120"><line x1="0" y1="0" x2="100" y2="100"></line><text x="10" y="20">A</text><text x="50" y="20">B</text></svg>
        </div>
      </div>
      <span class="katex">
        <svg viewBox="0 0 100 50"><path d="M0 0 L100 50"></path></svg>
      </span>
      <svg id="chart" viewBox="0 0 400 200">
        <line x1="0" y1="150" x2="400" y2="150"></line>
        <text x="10" y="170">X</text>
        <text x="10" y="20">Y</text>
        <path d="M 10 100 L 200 50"></path>
      </svg>
    `)

    normalizeWebDocInlineSvgs(root)
    normalizeWebDocInlineSvgs(root)

    expect(root.querySelector('.web-doc-mermaid line')?.getAttribute('class')).toBeNull()
    expect(root.querySelector('.katex path')?.getAttribute('class')).toBeNull()
    expect(root.querySelector('#chart path')?.getAttribute('class')).toBe('web-doc-svg-stroke-path')
    expect(root.querySelector('#chart text')?.getAttribute('class')).toBe('web-doc-svg-text')
  })

  it('buildWebDocReaderDocument 在浅色和深色主题下都嵌入内联 SVG 兜底样式并归一化正文图表', () => {
    const bodyHtml = `
      <svg class="chartscatter-plot" viewBox="0 0 400 240">
        <line x1="20" y1="200" x2="380" y2="200"></line>
        <text x="20" y="220">50</text>
        <text x="360" y="220">100</text>
        <path d="M 20 180 L 200 80 L 380 40"></path>
      </svg>
    `

    for (const theme of ['light', 'dark'] as const) {
      const html = buildWebDocReaderDocument(
        { title: 'Chart Test', bodyHtml, baseUrl: 'https://example.com/chart' },
        theme,
      )
      expect(html).toContain(buildWebDocInlineSvgCss().trim().slice(0, 40))
      const doc = new DOMParser().parseFromString(html, 'text/html')
      expect(doc.querySelector('.chartscatter-plot path')?.classList.contains('web-doc-svg-stroke-path')).toBe(
        true,
      )
      expect(doc.querySelector('.chartscatter-plot text')?.classList.contains('web-doc-svg-text')).toBe(true)
    }
  })

  it('buildWebDocReaderDocument 同步 color-scheme 并直接替换背景与主题色板', () => {
    const html = buildWebDocReaderDocument(
      { title: 'Surface Test', bodyHtml: '<p>hello <a href="#top">link</a></p>', baseUrl: 'https://example.com' },
      'dark',
      undefined,
      {
        paletteOverride: {
          bg: '#282a36',
          text: '#f8f8f2',
          muted: '#6272a4',
          link: '#bd93f9',
          linkHover: '#ff79c6',
          border: 'rgba(255,255,255,0.12)',
          codeBg: '#21222c',
        },
        transparentBackground: true,
      },
    )

    expect(html).toContain('<meta name="color-scheme" content="dark" />')
    expect(html).toContain('color-scheme: dark;')
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const styles = Array.from(doc.querySelectorAll('head style')).map((s) => s.textContent ?? '')
    const layoutStyle = styles.find((s) => s.includes('scrollbar-gutter')) ?? ''
    expect(layoutStyle).toContain('background-color: transparent;')
    expect(layoutStyle).not.toContain('background-color: #26272b !important;')
    expect(layoutStyle).toContain('color: #f8f8f2 !important;')
    expect(layoutStyle).toContain('color: #bd93f9 !important;')
    expect(styles[styles.length - 1]).not.toContain('background: transparent !important;')
  })

  it('无配对暗色版的 .light.svg 学术插图保留显示并获方案 A 柔光纸底板；配对变体才按主题切换', () => {
    const bodyHtml = `
      <figure><img class="fig" src="https://joyofcryptography.com/otp/naive-enc.light.svg" /></figure>
      <img src="https://example.com/diagram.light.svg" />
      <img src="https://example.com/diagram.dark.svg" />
      <img class="icon" width="16" height="16" src="https://example.com/edit.svg" />
      <img src="https://img.shields.io/badge/build-passing-green.svg" />
      <img src="https://example.com/hero.dark.svg" />
    `
    const darkHtml = buildWebDocReaderDocument(
      { title: 'Crypto OTP', bodyHtml, baseUrl: 'https://joyofcryptography.com/otp/' },
      'dark',
    )
    const doc = new DOMParser().parseFromString(darkHtml, 'text/html')

    const figImg = doc.querySelector('img[src*="naive-enc.light.svg"]')!
    expect(figImg.classList.contains('web-doc-svg-paper')).toBe(true)
    expect(figImg.classList.contains('web-doc-theme-light-only')).toBe(false)

    const pairedLight = doc.querySelector('img[src*="diagram.light.svg"]')!
    const pairedDark = doc.querySelector('img[src*="diagram.dark.svg"]')!
    expect(pairedLight.classList.contains('web-doc-theme-light-only')).toBe(true)
    expect(pairedLight.classList.contains('web-doc-svg-paper')).toBe(false)
    expect(pairedDark.classList.contains('web-doc-theme-dark-only')).toBe(true)
    expect(pairedDark.classList.contains('web-doc-svg-paper')).toBe(false)

    expect(doc.querySelector('img.icon')?.classList.contains('web-doc-svg-paper')).toBe(false)
    expect(doc.querySelector('img[src*="shields.io"]')?.classList.contains('web-doc-svg-paper')).toBe(false)
    expect(doc.querySelector('img[src*="hero.dark.svg"]')?.classList.contains('web-doc-svg-paper')).toBe(false)

    const themeStyle = doc.getElementById(WEB_DOC_THEME_STYLE_ID)?.textContent ?? ''
    expect(themeStyle).toContain('img.web-doc-svg-paper')
    expect(themeStyle).toContain('#f4f4f1')
    expect(themeStyle).not.toContain('img[src*=".light."]')
  })

  it('applyWebDocThemeToDocument 原地热更新主题样式与 color-scheme，不重建正文 DOM 节点', () => {
    const html = buildWebDocReaderDocument(
      {
        title: 'Hot Theme',
        bodyHtml: '<p id="para">Keep identity</p><img class="fig" src="https://example.com/a.svg" />',
        baseUrl: 'https://example.com/',
      },
      'light',
    )
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const paraBefore = doc.getElementById('para')
    const styleBefore = doc.getElementById(WEB_DOC_THEME_STYLE_ID)

    expect(styleBefore?.textContent).not.toContain('#f4f4f1')
    expect(doc.documentElement.getAttribute('data-theme')).toBe('light')

    const updated = applyWebDocThemeToDocument(doc, 'dark', { fontSize: 20, lineHeight: 1.85 })
    expect(updated).toBe(true)
    expect(doc.getElementById('para')).toBe(paraBefore)
    expect(doc.getElementById(WEB_DOC_THEME_STYLE_ID)).toBe(styleBefore)
    expect(doc.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(doc.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('dark')
    expect(styleBefore?.textContent).toContain('#f4f4f1')
    expect(styleBefore?.textContent).toContain('20px')
  })
})
