// @vitest-environment happy-dom
import DOMPurify from 'dompurify'
import { describe, expect, it } from 'vitest'
import { renderMarkdown } from './markdown'
import { registerMdxComponent } from './mdx-components'
import { PREVIEW_SANITIZE_OPTIONS } from '@/lib/preview/preview-sanitize'

function renderAndSanitize(source: string, flavor: 'markdown' | 'mdx' | 'mdoc' | 'quarto' | 'text' = 'mdx'): string {
  const html = renderMarkdown(source, undefined, { flavor })
  return String(DOMPurify.sanitize(`<div>${html}</div>`, PREVIEW_SANITIZE_OPTIONS))
}

describe('mdx-components & Markdown derivatives', () => {
  it('渲染内置 MDX 文档组件（Callout / Accordion / CardGroup / Steps / Badge / Kbd）并保留内部 Markdown', () => {
    const mdx = `---
title: 示例指南
---

import { Tabs } from 'nextra/components'
export const meta = {
  author: 'Montree',
}

{/* 这是一条 MDX 注释，不应出现在预览中 */}

<Callout type="warning" title="注意迁移">
请先升级到 **v2**，并检查 \`config.ts\`。
</Callout>

<Accordion title="展开查看细节" defaultOpen>
这里是折叠正文，支持公式 $a^2 + b^2 = c^2$。
</Accordion>

<CardGroup cols={2}>
  <Card title="快速上手" href="https://example.com/start">
    五分钟完成初始化。
  </Card>
  <Card title="API 参考" description="核心接口一览" />
</CardGroup>

<Steps>
  <Step title="安装依赖">
    运行 \`bun install\`。
  </Step>
  <Step title="启动预览">
    按下 <Kbd>Ctrl+P</Kbd> 打开预览 <Badge variant="tip">推荐</Badge>。
  </Step>
</Steps>
`

    const html = renderAndSanitize(mdx, 'mdx')

    // Frontmatter 与 JSX 注释被清理
    expect(html).not.toContain('title: 示例指南')
    expect(html).not.toContain('这是一条 MDX 注释')

    // ESM 声明折叠为 details
    expect(html).toContain('class="mdx-esm-block"')
    expect(html).toContain('MDX 模块声明')
    expect(html).toContain("import { Tabs } from 'nextra/components'")

    // Callout 复用 .markdown-alert 样式并渲染内部加粗与行内代码
    expect(html).toContain('markdown-alert-warning')
    expect(html).toContain('注意迁移')
    expect(html).toContain('<strong>v2</strong>')
    expect(html).toContain('<code>config.ts</code>')

    // Accordion -> details[open] + KaTeX
    expect(html).toContain('class="mdx-accordion"')
    expect(html).toContain('open=""')
    expect(html).toContain('展开查看细节')
    expect(html).toContain('katex')

    // CardGroup & Card
    expect(html).toContain('class="mdx-card-group"')
    expect(html).toContain('data-cols="2"')
    expect(html).toContain('href="https://example.com/start"')
    expect(html).toContain('核心接口一览')

    // Steps & inline Kbd / Badge
    expect(html).toContain('class="mdx-steps"')
    expect(html).toContain('安装依赖')
    expect(html).toContain('<kbd class="mdx-kbd" data-mdx-component="Kbd">Ctrl+P</kbd>')
    expect(html).toContain('<span class="mdx-badge mdx-badge-tip" data-mdx-component="Badge">推荐</span>')
  })

  it('未内置的块级、行内及未闭合 JSX 组件经 DOMPurify 消毒后仍完整保留原文', () => {
    const mdx = [
      '<InteractiveChart data={[1, 2, 3]} theme="dark" />',
      '',
      '<Tabs defaultValue="ts">',
      '  <TabItem value="ts">',
      '    console.log("hello")',
      '  </TabItem>',
      '</Tabs>',
      '',
      '查看状态 <StatusPill live={true} /> 与 <CustomRef id="sec-1">引用</CustomRef> 文本。',
      '',
      '<UnclosedWidget mode="preview">',
    ].join('\n')

    const html = renderAndSanitize(mdx, 'mdx')

    // 块级自闭合未知组件
    expect(html).toContain('data-mdx-component="InteractiveChart"')
    expect(html).toContain('&lt;InteractiveChart data={[1, 2, 3]} theme="dark" /&gt;')
    expect(html).toContain('未内置组件 · 原文展示')

    // 块级成对未知组件（保留内部完整源码含子标签）
    expect(html).toContain('data-mdx-component="Tabs"')
    expect(html).toContain('&lt;TabItem value="ts"&gt;')
    expect(html).toContain('&lt;/Tabs&gt;')

    // 行内未知组件（自闭合 + 成对）
    expect(html).toContain('class="mdx-raw-inline"')
    expect(html).toContain('&lt;StatusPill live={true} /&gt;')
    expect(html).toContain('&lt;CustomRef id="sec-1"&gt;引用&lt;/CustomRef&gt;')

    // 未闭合块级未知组件也不会被 DOMPurify 静默吞掉
    expect(html).toContain('data-mdx-component="UnclosedWidget"')
    expect(html).toContain('&lt;UnclosedWidget mode="preview"&gt;')
  })

  it('支持 Markdoc (.mdoc) 内置标签渲染与未知标签原文兜底', () => {
    const mdoc = [
      '{% callout type="tip" title="Markdoc 提示" %}',
      '支持 **Markdown** 正文。',
      '{% /callout %}',
      '',
      '{% customWidget id="hero" /%}',
      '',
      '{% customBlock kind="demo" %}',
      '原始块内容',
      '{% /customBlock %}',
    ].join('\n')

    const html = renderAndSanitize(mdoc, 'mdoc')

    expect(html).toContain('markdown-alert-tip')
    expect(html).toContain('Markdoc 提示')
    expect(html).toContain('<strong>Markdown</strong>')
    expect(html).toContain('data-mdx-component="customWidget"')
    expect(html).toContain('{% customWidget id="hero" /%}')
    expect(html).toContain('data-mdx-component="customBlock"')
    expect(html).toContain('{% /customBlock %}')
  })

  it('支持 Quarto (.qmd) 与 R Markdown (.rmd) 代码块头规范化与围栏容器', () => {
    const qmd = [
      '```{r, echo=false, fig.cap="回归曲线"}',
      'summary(cars)',
      '```',
      '',
      '```{python}',
      'print(42)',
      '```',
      '',
      '::: {.callout-warning title="统计前提"}',
      '样本需满足**独立同分布**。',
      ':::',
      '',
      '::: {.panel-tabset}',
      '### 方案 A',
      '内容段落',
      ':::',
    ].join('\n')

    const html = renderAndSanitize(qmd, 'quarto')

    expect(html).toContain('<span class="code-block-lang">r</span>')
    expect(html).toContain('<span class="code-block-lang">python</span>')
    expect(html).toContain('markdown-alert-warning')
    expect(html).toContain('统计前提')
    expect(html).toContain('<strong>独立同分布</strong>')
    expect(html).toContain('class="mdx-fenced-div"')
    expect(html).toContain('.panel-tabset')
    expect(html).toContain('<h3 id="方案-a">方案 A</h3>')
  })

  it('普通 .md 文件支持 :::tip / :::details 围栏容器，同时绝不破坏围栏代码与泛型写法', () => {
    const md = [
      ':::tip 实用技巧',
      '支持 *斜体* 内容。',
      ':::',
      '',
      ':::details 点击展开',
      '隐藏说明',
      ':::',
      '',
      '正文中提及 `Array<User>` 与 `<UnknownComp />` 代码示例，以及裸写法 Promise<Result>。',
      '',
      '```tsx',
      'import React from "react"',
      'export const Demo = () => <Callout>code</Callout>',
      '```',
    ].join('\n')

    const html = renderAndSanitize(md, 'markdown')

    expect(html).toContain('markdown-alert-tip')
    expect(html).toContain('实用技巧')
    expect(html).toContain('<em>斜体</em>')
    expect(html).toContain('class="mdx-accordion"')
    expect(html).toContain('点击展开')
    expect(html).not.toContain('mdx-esm-block')
    expect(html).not.toContain('mdx-raw-component')
    expect(html).toContain('Promise')
    expect(html).toContain('code-block-lang">tsx</span>')
  })

  it('支持通过 registerMdxComponent 扩展自定义组件并在注销后自动恢复原文兜底', () => {
    const sample = '<MetricCard label="可用性" value="99.95%" />'

    // 注册前走原文兜底
    const before = renderAndSanitize(sample, 'mdx')
    expect(before).toContain('class="mdx-raw-component"')

    // 注册后按自定义组件渲染
    const dispose = registerMdxComponent({
      name: 'MetricCard',
      render: ({ props, escapeHtml }) =>
        `<div class="custom-metric" data-mdx-component="MetricCard"><strong>${escapeHtml(String(props.label ?? ''))}</strong>: ${escapeHtml(String(props.value ?? ''))}</div>`,
    })

    try {
      const registered = renderAndSanitize(sample, 'mdx')
      expect(registered).toContain('class="custom-metric"')
      expect(registered).toContain('<strong>可用性</strong>: 99.95%')
      expect(registered).not.toContain('mdx-raw-component')
    } finally {
      dispose()
    }

    // 注销后恢复原文兜底
    const after = renderAndSanitize(sample, 'mdx')
    expect(after).toContain('class="mdx-raw-component"')
  })

  it('strictSafe 模式不启用 MDX 衍生 HTML 注入', () => {
    const html = renderMarkdown('<Callout>hello</Callout>', undefined, {
      strictSafe: true,
      flavor: 'mdx',
    })
    expect(html).not.toContain('markdown-alert')
    expect(html).toContain('&lt;Callout&gt;')
  })
})
