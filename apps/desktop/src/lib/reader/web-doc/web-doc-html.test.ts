// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import {
  buildWebDocPageContentFromMarkdown,
  buildWebDocPlaygroundRuntimeScript,
  buildWebDocReaderDocument,
  extractDocumentTitle,
  extractWebDocArticle,
  rewriteRelativeUrls,
  sanitizeWebDocBodyHtml,
} from './web-doc-html'
import { normalizeWebDocImageObjects } from './web-doc-embeds'

describe('web-doc-html', () => {
  it('arXiv SVG object 在插件清洗前转为图片并保留图注', () => {
    const html = `<article><h1>Paper</h1><figure id="S3.F1">
      <object type="image/svg+xml" data="2609.22978v1/arch.svg" width="476" height="291"></object>
      <figcaption>Figure 1: Architecture</figcaption></figure></article>`
    const result = extractWebDocArticle(html, 'https://arxiv.org/html/2609.22978v1')
    expect(result.bodyHtml).toContain('https://arxiv.org/html/2609.22978v1/arch.svg')
    expect(result.bodyHtml).toContain('web-doc-object-image')
    expect(result.bodyHtml).toContain('Figure 1: Architecture')
    expect(result.bodyHtml).not.toContain('<object')
  })

  it('图片 object 只复制显示属性，不保留插件事件或任意协议', () => {
    const root = document.createElement('div')
    root.innerHTML = `<object id="diagram" type="image/svg+xml" data="/plot.svg" width="476"
      onload="alert(1)" style="display:none"></object>
      <object type="image/svg+xml" data="javascript:alert(1)"></object>
      <object type="image/svg+xml" data="file:///private.svg"></object>
      <object type="text/html" data="/active.html"></object>`
    normalizeWebDocImageObjects(root, 'https://example.com/paper')
    const image = root.querySelector('img')!
    expect(image.getAttribute('src')).toBe('https://example.com/plot.svg')
    expect(image.id).toBe('diagram')
    expect(image.getAttribute('width')).toBe('476')
    expect(image.hasAttribute('onload')).toBe(false)
    expect(image.hasAttribute('style')).toBe(false)
    expect(root.querySelectorAll('img')).toHaveLength(1)
    expect(sanitizeWebDocBodyHtml(root.innerHTML)).not.toContain('<object')
  })

  it('论文表格保留合并单元格与对齐类，重复构建不会嵌套滚动容器', () => {
    const content = {
      title: 'Paper', baseUrl: 'https://example.com/paper',
      bodyHtml: `<figure><figcaption>Table 1: Results</figcaption><table><tbody>
        <tr><th rowspan="2">Metric</th><td class="ltx_align_center ltx_border_tt">●◐○</td></tr>
        <tr><td colspan="2">Merged</td></tr></tbody></table></figure>`,
    }
    const first = new DOMParser().parseFromString(buildWebDocReaderDocument(content, 'dark'), 'text/html')
    expect(first.querySelectorAll('.web-doc-table-scroll')).toHaveLength(1)
    expect(first.querySelector('th')?.getAttribute('rowspan')).toBe('2')
    expect(first.querySelector('td[colspan]')?.getAttribute('colspan')).toBe('2')
    expect(first.querySelector('td.ltx_align_center')?.textContent).toBe('●◐○')
    const second = new DOMParser().parseFromString(buildWebDocReaderDocument({
      ...content, bodyHtml: first.body.innerHTML,
    }, 'dark'), 'text/html')
    expect(second.querySelectorAll('.web-doc-table-scroll')).toHaveLength(1)
  })

  it('优先从 article 提取正文并改写相对链接', () => {
    const html = `<!DOCTYPE html><html><head><title>Site</title></head><body>
      <nav>skip</nav>
      <article>
        <h1>Hello React</h1>
        <p>See <a href="/learn">learn</a> and <img src="/icon.png" alt="icon" /></p>
      </article>
    </body></html>`

    const result = extractWebDocArticle(html, 'https://react.dev/learn')
    expect(result.title).toBe('Hello React')
    expect(result.bodyHtml).toContain('https://react.dev/learn')
    expect(result.bodyHtml).toContain('https://react.dev/icon.png')
    expect(result.bodyHtml).not.toContain('<nav')
  })

  it('无 article 时回退 main 或 body', () => {
    const html = `<html><head><title>Fallback</title></head><body><main><p>Body text</p></main></body></html>`
    const result = extractWebDocArticle(html, 'https://example.com/docs')
    expect(extractDocumentTitle(new DOMParser().parseFromString(html, 'text/html'))).toBe('Fallback')
    expect(result.bodyHtml).toContain('Body text')
  })

  it('消毒时移除 script', () => {
    const sanitized = sanitizeWebDocBodyHtml('<p>ok</p><script>alert(1)</script>')
    expect(sanitized).toContain('ok')
    expect(sanitized).not.toContain('script')
  })

  it('剥离表单与插件标签（我方门控逻辑，与 DOM 无关）', () => {
    // 说明：happy-dom 下 DOMPurify 属性级行为失真（连正常 https 链接都会被整标签剥离），
    // 属性级 javascript:/on* 断言只在真实 Chromium（e2e）中有效；此处锁定标签级门控。
    const sanitized = sanitizeWebDocBodyHtml(
      '<form action="https://evil.example/submit"><input type="text" /></form>' +
        '<object data="evil.swf"></object><embed src="evil.swf" /><p>正文</p>',
    )
    expect(sanitized).not.toContain('<form')
    expect(sanitized).not.toContain('<object')
    expect(sanitized).not.toContain('<embed')
    expect(sanitized).toContain('正文')
  })

  it('被安全策略移除的交互式嵌入降级为原文占位卡', () => {
    const pageUrl = 'https://developer.mozilla.org/en-US/docs/Web/API/Document/startViewTransition'
    const html = `<!DOCTYPE html><html><body><main>
      <h1>Demo</h1>
      <div class="code-example">
        <div class="example-header"></div>
        <iframe class="sample-code-frame" title="color change sample" src="about:blank" data-live-id="color_change"></iframe>
      </div>
      <iframe title="CodePen demo" src="https://codepen.io/team/pen/embed/abc"></iframe>
      <iframe title="YouTube video player" src="https://www.youtube.com/embed/abc"></iframe>
      <iframe title="Advertisement" src="https://ads.example.com/ad"></iframe>
      <iframe title="Python Tutor" src="https://pythontutor.com/iframe-embed.html"></iframe>
    </main></body></html>`

    const result = extractWebDocArticle(html, pageUrl)
    expect(result.bodyHtml).toContain('web-doc-embed-placeholder')
    expect(result.bodyHtml).toContain('color change sample')
    expect(result.bodyHtml).toContain('CodePen demo')
    expect(result.bodyHtml).toContain('YouTube video player')
    expect(result.bodyHtml).toContain('在原文中打开')
    expect(result.bodyHtml).toContain(`href="${pageUrl}"`)
    expect(result.bodyHtml).not.toContain('ads.example.com')
    // Python Tutor 是白名单 embed，必须保持原样。
    expect(result.bodyHtml).toContain('pythontutor.com/iframe-embed.html')

    const root = new DOMParser().parseFromString(result.bodyHtml, 'text/html')
    expect(root.querySelectorAll('.web-doc-embed-placeholder')).toHaveLength(3)
    expect(root.querySelectorAll('iframe')).toHaveLength(1)

    const readerDocument = buildWebDocReaderDocument(
      { title: 'Demo', bodyHtml: result.bodyHtml, baseUrl: pageUrl },
      'dark',
    )
    expect(readerDocument).toContain('.web-doc-embed-placeholder')
  })

  it('MDN 客户端渲染的浏览器兼容性表格降级为原文占位卡', () => {
    const pageUrl = 'https://developer.mozilla.org/en-US/docs/Web/API/Document/startViewTransition'
    const html = `<!DOCTYPE html><html><body><main>
      <h1>Document: startViewTransition() method</h1>
      <section aria-labelledby="browser_compatibility">
        <h2 id="browser_compatibility">Browser compatibility</h2>
        <mdn-compat-table-lazy locale="en-US" query="api.Document.startViewTransition">
          <template shadowroot="open" shadowrootmode="open">
            <p><noscript>Enable JavaScript to view this browser compatibility table.</noscript></p>
          </template>
        </mdn-compat-table-lazy>
      </section>
    </main></body></html>`

    const result = extractWebDocArticle(html, pageUrl)
    expect(result.bodyHtml).toContain('web-doc-compat-placeholder')
    expect(result.bodyHtml).toContain('浏览器兼容性表格')
    expect(result.bodyHtml).toContain('动态加载')
    expect(result.bodyHtml).toContain(`href="${pageUrl}#browser_compatibility"`)
    expect(result.bodyHtml).toContain('data-bcd-query="api.Document.startViewTransition"')
    expect(result.bodyHtml).not.toContain('mdn-compat-table')
    expect(result.bodyHtml).not.toContain('Enable JavaScript')
  })

  it('MDN article footer 归一化为文档信息卡，不保留 Shadow DOM 反馈组件', () => {
    const pageUrl = 'https://developer.mozilla.org/en-US/docs/Web/API/Document/startViewTransition'
    const html = `<!DOCTYPE html><html><body><main>
      <h1>Document: startViewTransition() method</h1>
      <section class="content-section article-footer" aria-labelledby="feedback">
        <div class="article-footer__inner">
          <div class="article-footer__svg-container"><svg width="162" height="162"><path d="M1" /></svg></div>
          <h2 id="feedback">Help improve MDN</h2>
          <mdn-content-feedback locale="en-US">
            <template shadowroot="open" shadowrootmode="open">
              <p>Was this page helpful to you?</p>
              <button>Yes</button><button>No</button>
            </template>
          </mdn-content-feedback>
          <a class="article-footer__contribute" href="/en-US/docs/MDN/Community/Getting_started">Learn how to contribute</a>
          <p class="article-footer__last-modified">
            This page was last modified on <time datetime="2026-06-19T17:02:58.000Z">Jun 19, 2026</time>
            by <a href="/en-US/docs/Web/API/Document/startViewTransition/contributors.txt">MDN contributors</a>.
          </p>
          <div class="article-footer__links">
            <a href="https://github.com/mdn/content/blob/main/files/en-us/web/api/document/startviewtransition/index.md">View this page on GitHub</a>
            <a href="https://github.com/mdn/content/issues/new?template=page-report.yml">Report a problem with this content</a>
          </div>
        </div>
      </section>
    </main></body></html>`

    const result = extractWebDocArticle(html, pageUrl)
    expect(result.bodyHtml).toContain('web-doc-doc-meta')
    expect(result.bodyHtml).toContain('Help improve MDN')
    expect(result.bodyHtml).toContain('Learn how to contribute')
    expect(result.bodyHtml).toContain('This page was last modified')
    expect(result.bodyHtml).toContain('View this page on GitHub')
    expect(result.bodyHtml).toContain('Report a problem with this content')
    expect(result.bodyHtml).toContain(`href="${pageUrl}#feedback"`)
    expect(result.bodyHtml).not.toContain('article-footer__svg-container')
    expect(result.bodyHtml).not.toContain('mdn-content-feedback')
    expect(result.bodyHtml).not.toContain('<template')
    expect(result.bodyHtml).not.toContain('Was this page helpful')

    const readerDocument = buildWebDocReaderDocument(
      { title: 'Document', bodyHtml: result.bodyHtml, baseUrl: pageUrl },
      'dark',
    )
    expect(readerDocument).toContain('.web-doc-doc-meta')
    expect(readerDocument).toContain('web-doc-doc-meta-feedback')
  })

  it('rewriteRelativeUrls 保留 hash 链接', () => {
    const root = document.createElement('div')
    root.innerHTML = '<a href="#intro">intro</a>'
    rewriteRelativeUrls(root, 'https://react.dev/learn')
    expect(root.querySelector('a')?.getAttribute('href')).toBe('#intro')
  })

  it('剥离 MkDocs「编辑此页」图标按钮', () => {
    const html = `<!DOCTYPE html><html><body>
      <article class="md-content__inner md-typeset">
        <a href="https://github.com/krahets/hello-algo/tree/main/docs/x.md"
           title="编辑此页" class="md-content__button md-icon">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path d="M1"/></svg>
        </a>
        <h1>14.1 初探动态规划</h1>
        <p>正文段落</p>
        <p><img src="/assets/dp.png" alt="动态规划示意图" /></p>
      </article>
    </body></html>`

    const result = extractWebDocArticle(
      html,
      'https://www.hello-algo.com/chapter_dynamic_programming/intro_to_dynamic_programming/',
      'generic-ssr',
    )
    expect(result.bodyHtml).toContain('14.1 初探动态规划')
    expect(result.bodyHtml).toContain('正文段落')
    expect(result.bodyHtml).toContain('动态规划示意图')
    expect(result.bodyHtml).not.toContain('编辑此页')
    expect(result.bodyHtml).not.toContain('md-content__button')
    expect(result.bodyHtml).not.toContain('viewBox="0 0 512 512"')
  })

  it('react.dev 页头控件会被剥离', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <div class="flex justify-between items-start">
        <div class="flex-1">
          <a href="/learn">Learn React</a>
        </div>
        <button><span>Copy page</span><span>Copy</span></button>
      </div>
      <h1>Quick Start<a aria-label="Link for this heading" href="#quick-start">#</a></h1>
      <p>Body</p>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://react.dev/learn', 'generic-ssr')
    expect(result.bodyHtml).toContain('Quick Start')
    expect(result.bodyHtml).toContain('Body')
    expect(result.bodyHtml).not.toContain('Copy page')
    expect(result.bodyHtml).not.toContain('Learn React')
    expect(result.bodyHtml).not.toContain('aria-label="Link for this heading"')
  })

  it('保留 MDX ResponseField 的字段名与行内代码类型，并剥离 h4 标题锚点', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <h4>Authentication Capabilities<a aria-label="Link for this heading" href="#authentication-capabilities">
        <svg viewBox="0 0 24 24"><path d="M1" /></svg>
      </a></h4>
      <div class="response-field">
        <button>logout</button>
        <code>LogoutCapabilities Object</code>
        <p>The <a href="/protocol/v1/authentication#logging-out"><code>logout</code></a> method is available.</p>
      </div>
      <button aria-label="Copy page">Copy page</button>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://agentclientprotocol.com/protocol/v1/initialization')
    expect(result.bodyHtml).toContain('Authentication Capabilities')
    expect(result.bodyHtml).toContain('logout')
    expect(result.bodyHtml).toContain('<code>LogoutCapabilities Object</code>')
    expect(result.bodyHtml).not.toContain('<button')
    expect(result.bodyHtml).not.toContain('aria-label="Link for this heading"')
    expect(result.bodyHtml).not.toContain('viewBox="0 0 24 24"')
    expect(result.bodyHtml).not.toContain('Copy page')
  })

  it('在线文档阅读器为行内 code 与降级字段名注入独立样式', () => {
    const document = buildWebDocReaderDocument(
      {
        title: 'Initialization',
        bodyHtml:
          '<p><span class="web-doc-semantic-control">logout</span> <code>LogoutCapabilities Object</code></p>',
        baseUrl: 'https://agentclientprotocol.com/protocol/v1/initialization',
      },
      'dark',
    )

    expect(document).toContain('body code')
    expect(document).toContain('background: #27272a')
    expect(document).toContain('.web-doc-semantic-control')
    expect(document).toContain('body pre code')
  })

  it('Mintlify 嵌套卡片把布局和导航提升到外层语义节点', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <div class="card" role="link" tabindex="0" aria-labelledby="learn-more">
        <div class="px-6 py-5" data-component-part="card-content-container">
          <a href="/protocol/v1/elicitation" aria-hidden="true" tabindex="-1" style="display: contents;">
            <div class="absolute"><svg viewBox="0 0 18 18"><path d="M1" /></svg></div>
            <div data-component-part="card-icon"><svg viewBox="0 0 24 24"><path d="M1" /></svg></div>
            <div class="w-full"><div id="learn-more" data-component-part="card-content"><span>Learn more about Elicitation</span></div></div>
          </a>
        </div>
      </div>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://agentclientprotocol.com/protocol/v1/initialization')
    expect(result.bodyHtml).toContain('web-doc-card')
    expect(result.bodyHtml).toContain('web-doc-card-with-container')
    expect(result.bodyHtml).toContain(`data-montree-source-href="/protocol/v1/elicitation"`)
    expect(result.bodyHtml).toContain('web-doc-card-content-wrap')

    const readerDocument = buildWebDocReaderDocument(
      {
        title: 'Initialization',
        bodyHtml: result.bodyHtml,
        baseUrl: 'https://agentclientprotocol.com/protocol/v1/initialization',
      },
      'dark',
    )
    expect(readerDocument).toContain(
      'data-montree-href="https://agentclientprotocol.com/protocol/v1/elicitation"',
    )
    expect(readerDocument).not.toContain('data-montree-source-href')
    expect(readerDocument).toContain('data-component-part="card-content-container"')
    expect(readerDocument).toContain('<main id="montree-web-doc-content" class="web-doc-reader-content">')
    expect(readerDocument).toContain('</main>')

    expect(readerDocument).toContain('tabindex="-1"')
  })

  it('最终生成 srcdoc 时也能修复尚未归一化的旧卡片片段', () => {
    const readerDocument = buildWebDocReaderDocument(
      {
        title: 'Initialization',
        bodyHtml: `<div role="link" tabindex="0">
          <div data-component-part="card-content-container">
            <a href="/protocol/v1/elicitation" aria-hidden="true" style="display: contents;">
              <div class="absolute"><svg viewBox="0 0 18 18"><path d="M1" /></svg></div>
              <div data-component-part="card-icon"><svg viewBox="0 0 24 24"><path d="M1" /></svg></div>
              <div><div data-component-part="card-content"><span>Learn more</span></div></div>
            </a>
          </div>
        </div>`,
        baseUrl: 'https://agentclientprotocol.com/protocol/v1/initialization',
      },
      'dark',
    )

    expect(readerDocument).toContain('web-doc-card-with-container')
    expect(readerDocument).toContain(
      'data-montree-href="https://agentclientprotocol.com/protocol/v1/elicitation"',
    )
    expect(readerDocument).not.toContain('data-montree-source-href')
  })

  it('把原生 hr、Tailwind 边界类与 inline border 归一化为通用分割线类', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <div class="field border-gray-50 border-b"><p>第一组</p></div>
      <div style="border-top: 1px solid #eee"><p>第二组</p></div>
      <div class="divide-y"><div>第三组</div><div>第四组</div></div>
      <hr />
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://example.com/docs')
    expect(result.bodyHtml).toContain('web-doc-divider-after')
    expect(result.bodyHtml).toContain('web-doc-divider-block')
    expect(result.bodyHtml).toContain('web-doc-divider-before')
    expect(result.bodyHtml).toContain('web-doc-divider-group')
    expect(result.bodyHtml).toContain('web-doc-divider')

    const document = buildWebDocReaderDocument(
      { title: 'Divider', bodyHtml: result.bodyHtml, baseUrl: 'https://example.com/docs' },
      'dark',
    )
    expect(document).toContain('.web-doc-divider-after')
    expect(document).toContain('.web-doc-divider-block.web-doc-divider-after')
    expect(document).toContain('.web-doc-divider-group > * + *')
    expect(document).toContain('hr.web-doc-divider')
  })

  it('人民日报电子版仅提取 .article 正文', () => {    const html = `<!DOCTYPE html><html><head><title> 测试标题 </title></head><body>
      <div class="main w1000">
        <div class="paper-box">
          <img usemap="#PagePicMap" src="paper.jpg" />
          <map name="PagePicMap"><area href="content_30178365.html"></map>
        </div>
        <ul class="news-list"><li><a href="content_30178365.html">下一篇</a></li></ul>
        <div class="article">
          <h1><p> 测试标题 </p></h1>
          <div id="ozoom"><p>正文段落</p></div>
        </div>
      </div>
    </body></html>`
    const pageUrl = 'https://paper.people.com.cn/rmrb/pc/content/202609/01/content_30178364.html'
    const result = extractWebDocArticle(html, pageUrl, 'people-daily-paper')

    expect(result.title).toContain('测试标题')
    expect(result.bodyHtml).toContain('正文段落')
    expect(result.bodyHtml).not.toContain('paper-box')
    expect(result.bodyHtml).not.toContain('news-list')
    expect(result.bodyHtml).not.toContain('<area')
  })

  it('导航碎片截胡时密度兜底选中正文块', () => {
    const longParagraph = '正文段落内容。'.repeat(400)
    const html = `<!DOCTYPE html><html><head><title>News</title></head><body>
      <div class="content">登录更多 关于我们联系方式下载App</div>
      <header>站点头部导航链接</header>
      <div class="news_section">
        <h1>文章标题</h1>
        <div class="news-content"><section><p>${longParagraph}</p></section></div>
      </div>
      <div class="comment">请登录后评论</div>
    </body></html>`

    const result = extractWebDocArticle(html, 'https://example.com/news/1', 'generic-ssr')
    expect(result.title).toBe('文章标题')
    expect(result.bodyHtml).toContain('正文段落内容')
    expect(result.bodyHtml).not.toContain('关于我们联系方式')
    expect(result.bodyHtml).not.toContain('请登录后评论')
  })

  it('短页面不受密度兜底影响（保持原赢家）', () => {
    const html = `<!DOCTYPE html><html><head><title>Short</title></head><body>
      <article><h1>短文</h1><p>只有一百来字的内容。</p></article>
    </body></html>`

    const result = extractWebDocArticle(html, 'https://example.com/s', 'generic-ssr')
    expect(result.bodyHtml).toContain('只有一百来字的内容')
  })

  it('无选择器命中时链接农场不敌正文块', () => {
    const farmLinks = Array.from(
      { length: 80 },
      (_, i) => `<a href="/n${i}">推荐阅读标题条目${i}</a>`,
    ).join('')
    const prose = '正经文章段落。'.repeat(200)
    const html = `<!DOCTYPE html><html><head><title>Mix</title></head><body>
      <div class="sidebar">${farmLinks}</div>
      <div class="story"><p>${prose}</p></div>
    </body></html>`

    const result = extractWebDocArticle(html, 'https://example.com/mix', 'generic-ssr')
    expect(result.bodyHtml).toContain('正经文章段落')
    expect(result.bodyHtml).not.toContain('推荐阅读标题条目')
  })

  it('通过 Mozilla Readability 智能自适应提取深层嵌套网页正文', () => {
    const longArticle = '这是深度报道正文。'.repeat(150)
    const html = `<!DOCTYPE html><html><head><title>深度科技文章</title></head><body>
      <nav class="custom-nav"><a href="/">首页</a><a href="/about">关于</a></nav>
      <div class="unusual-wrapper-abc">
        <div class="deep-nested-zone">
          <p>${longArticle}</p>
        </div>
      </div>
      <footer class="custom-footer">Copyright 2026</footer>
    </body></html>`

    const result = extractWebDocArticle(html, 'https://tech.example.com/deep', 'generic-ssr')
    expect(result.bodyHtml).toContain('这是深度报道正文')
    expect(result.bodyHtml).not.toContain('custom-nav')
    expect(result.bodyHtml).not.toContain('custom-footer')
  })

  it('Readability 回落路径不注入 base 标签（避免触发 CSP base-uri），同时正确改写相对链接并保留锚点', () => {
    const longArticle = '这是 Readability 抽取的长正文段落内容，包含相对资源与站内链接。'.repeat(25)
    const html = `<!DOCTYPE html><html><head><title>CMU Learn</title></head><body>
      <div class="unusual-layout">
        <div class="nested-story">
          <p>${longArticle}</p>
          <p><a href="notes/lecture-1.html">课程讲义</a> <a href="#toc">回到顶部</a></p>
          <img src="/assets/diagram.png" srcset="/assets/diagram.png 1x, /assets/diagram@2x.png 2x" alt="图" />
        </div>
      </div>
    </body></html>`

    const createElementSpy = vi.spyOn(Document.prototype, 'createElement')
    try {
      const result = extractWebDocArticle(html, 'https://www.cs.cmu.edu/learn/', 'generic-ssr')
      const createdTags = createElementSpy.mock.calls.map(([tag]) => String(tag).toLowerCase())
      expect(createdTags).not.toContain('base')
      expect(result.bodyHtml).toContain('href="https://www.cs.cmu.edu/learn/notes/lecture-1.html"')
      expect(result.bodyHtml).toContain('href="#toc"')
      expect(result.bodyHtml).toContain('src="https://www.cs.cmu.edu/assets/diagram.png"')
      expect(result.bodyHtml).toContain(
        'srcset="https://www.cs.cmu.edu/assets/diagram.png 1x, https://www.cs.cmu.edu/assets/diagram@2x.png 2x"',
      )
    } finally {
      createElementSpy.mockRestore()
    }
  })

  it('Mintlify 页面剥离底部页脚超大 Logo、打分反馈与翻页噪音', () => {
    const html = `<!DOCTYPE html><html><body><main>
      <h1>Agent Client Protocol</h1>
      <p>Introduction content.</p>
      <div class="feedback-toolbar">
        <span>Was this page helpful?</span>
        <button>Yes</button>
        <button>No</button>
        <input placeholder="Ask a question..." />
      </div>
      <nav id="pagination">
        <a href="/protocol/v1/overview">Next: Protocol Overview</a>
      </nav>
      <footer id="footer">
        <a href="https://mintlify.com/preview">
          Powered by
          <svg width="1274" height="367" viewBox="0 0 1274 367"><path d="M1" /></svg>
        </a>
      </footer>
    </main></body></html>`

    const result = extractWebDocArticle(html, 'https://agentclientprotocol.com/get-started/introduction')
    expect(result.bodyHtml).toContain('Agent Client Protocol')
    expect(result.bodyHtml).toContain('Introduction content.')
    expect(result.bodyHtml).not.toContain('feedback-toolbar')
    expect(result.bodyHtml).not.toContain('Was this page helpful?')
    expect(result.bodyHtml).not.toContain('pagination')
    expect(result.bodyHtml).not.toContain('Next: Protocol Overview')
    expect(result.bodyHtml).not.toContain('footer')
    expect(result.bodyHtml).not.toContain('width="1274"')
    expect(result.bodyHtml).not.toContain('Powered by')
  })

  it('Mintlify Callout 提示卡片标准化并注入主题样式', () => {
    const html = `<!DOCTYPE html><html><body><main>
      <h1>Document</h1>
      <div role="note" class="callout" data-callout-type="info">
        <div data-component-part="callout-icon">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" /></svg>
        </div>
        <div data-component-part="callout-content">
          <p>This is an important info callout.</p>
        </div>
      </div>
    </main></body></html>`

    const result = extractWebDocArticle(html, 'https://agentclientprotocol.com/get-started/introduction')
    expect(result.bodyHtml).toContain('web-doc-callout')
    expect(result.bodyHtml).toContain('web-doc-callout-info')
    expect(result.bodyHtml).toContain('web-doc-callout-with-icon')
    expect(result.bodyHtml).toContain('web-doc-callout-icon')
    expect(result.bodyHtml).toContain('web-doc-callout-content')
    expect(result.bodyHtml).toContain('This is an important info callout.')

    const readerDocument = buildWebDocReaderDocument(
      {
        title: 'Document',
        bodyHtml: result.bodyHtml,
        baseUrl: 'https://agentclientprotocol.com/get-started/introduction',
      },
      'dark',
    )
    expect(readerDocument).toContain('.web-doc-callout')
    expect(readerDocument).toContain('.web-doc-callout-info')
    expect(readerDocument).toContain('border-left-color: #60a5fa')
  })

  it('常见文档站无明确 component-part 的警告框能自适应归集图标与内容', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <h1>Warning Test</h1>
      <div class="custom-block warning" data-callout="warning">
        <svg viewBox="0 0 24 24"><polygon points="12,2 22,22 2,22" /></svg>
        <p>First warning paragraph.</p>
        <p>Second warning paragraph.</p>
      </div>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://example.com/guide')
    expect(result.bodyHtml).toContain('web-doc-callout')
    expect(result.bodyHtml).toContain('web-doc-callout-warning')
    expect(result.bodyHtml).toContain('web-doc-callout-with-icon')
    expect(result.bodyHtml).toContain('web-doc-callout-icon')
    expect(result.bodyHtml).toContain('web-doc-callout-content')
    expect(result.bodyHtml).toContain('First warning paragraph.')
    expect(result.bodyHtml).toContain('Second warning paragraph.')
  })

  it('MDN Baseline 指示器归一化为可展开状态卡片', () => {
    const html = `<!DOCTYPE html><html><body><main>
      <h1>Document: startViewTransition() method</h1>
      <details class="baseline-indicator low" data-glean-toggle-open="baseline_toggle_open">
        <summary>
          <span class="indicator" role="img" aria-label="Baseline Check"></span>
          <div class="status-title">Baseline 2025<?></div>
          <div class="pill">Newly available</div>
          <div class="browsers">
            <span class="engine" title="Supported in Chrome and Edge">
              <span class="browser chrome supported" role="img" aria-label="Chrome check"></span>
              <span class="browser edge supported" role="img" aria-label="Edge check"></span>
            </span>
            <span class="engine" title="Supported in Firefox">
              <span class="browser firefox supported" role="img" aria-label="Firefox check"></span>
            </span>
            <span class="engine" title="Supported in Safari">
              <span class="browser safari supported" role="img" aria-label="Safari check"></span>
            </span>
          </div>
          <span class="icon icon-chevron"></span>
        </summary>
        <div class="extra">
          <p>Since October 2025, this feature works across the latest devices and browser versions.</p>
          <ul>
            <li><a href="#browser_compatibility">See full compatibility</a></li>
            <li><a href="/en-US/docs/Glossary/Baseline/Compatibility">Learn more</a></li>
          </ul>
        </div>
      </details>
    </main></body></html>`

    const result = extractWebDocArticle(
      html,
      'https://developer.mozilla.org/en-US/docs/Web/API/Document/startViewTransition',
    )
    expect(result.bodyHtml).toContain('web-doc-baseline')
    expect(result.bodyHtml).toContain('web-doc-baseline-low')
    expect(result.bodyHtml).not.toContain('<?>')
    expect(result.bodyHtml).not.toContain('baseline_toggle_open')

    const root = new DOMParser().parseFromString(result.bodyHtml, 'text/html')
    const card = root.querySelector<HTMLDetailsElement>('details.web-doc-baseline')!
    expect(card).not.toBeNull()
    expect(card.classList.contains('web-doc-baseline-low')).toBe(true)
    expect(card.querySelector('.web-doc-baseline-title')?.textContent).toBe('Baseline 2025')
    expect(card.querySelector('.web-doc-baseline-pill')?.textContent).toBe('Newly available')
    expect(card.querySelector('.web-doc-baseline-icon')?.textContent).toBe('✓')
    expect(card.querySelector('.web-doc-baseline-chevron')).not.toBeNull()
    expect(card.querySelectorAll('.web-doc-baseline-browser')).toHaveLength(4)
    expect(card.querySelectorAll('.web-doc-baseline-browser-supported')).toHaveLength(4)
    expect(
      [...card.querySelectorAll('.web-doc-baseline-browser-name')].map((node) => node.textContent),
    ).toEqual(['Chrome', 'Edge', 'Firefox', 'Safari'])
    expect(card.querySelector('.web-doc-baseline-extra')?.textContent).toContain('See full compatibility')
    expect(card.querySelector('.web-doc-baseline-extra a')?.getAttribute('href')).toBe('#browser_compatibility')

    const readerDocument = buildWebDocReaderDocument(
      {
        title: 'Document: startViewTransition() method',
        bodyHtml: result.bodyHtml,
        baseUrl: 'https://developer.mozilla.org/en-US/docs/Web/API/Document/startViewTransition',
      },
      'dark',
    )
    expect(readerDocument).toContain('.web-doc-baseline')
    expect(readerDocument).toContain('.web-doc-baseline.web-doc-baseline-low')
    expect(readerDocument).toContain('--web-doc-baseline-accent: #60a5fa')
    expect(readerDocument).toContain('.web-doc-baseline-browser-state')

    // buildWebDocReaderDocument 会再归一化一次（兼容缓存旧片段），不能清空已生成的浏览器标签。
    const readerRoot = new DOMParser().parseFromString(readerDocument, 'text/html')
    expect(readerRoot.querySelectorAll('.web-doc-baseline-browser')).toHaveLength(4)
    expect(readerRoot.querySelector('.web-doc-baseline-title')?.textContent).toBe('Baseline 2025')
  })

  it('Baseline 状态、图标与不支持浏览器映射到卡片修饰类', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <h1>Baseline statuses</h1>
      <details class="baseline-indicator high">
        <summary>
          <span class="indicator"></span>
          <div class="status-title">Baseline</div>
          <div class="pill">Widely available</div>
          <div class="browsers">
            <span class="browser chrome supported"></span>
            <span class="browser firefox"></span>
          </div>
        </summary>
        <div class="extra"><p>High status.</p></div>
      </details>
      <details class="baseline-indicator">
        <summary>
          <span class="indicator"></span>
          <div class="status-title">Baseline</div>
          <div class="browsers"><span class="browser safari supported"></span></div>
        </summary>
        <div class="extra"><p>Limited status.</p></div>
      </details>
      <details class="baseline-indicator removing">
        <summary>
          <span class="indicator"></span>
          <div class="status-title">Baseline</div>
        </summary>
        <div class="extra"><p>Removing status.</p></div>
      </details>
      <details class="baseline-indicator discouraged">
        <summary>
          <span class="indicator"></span>
          <div class="status-title">Baseline</div>
        </summary>
        <div class="extra"><p>Discouraged status.</p></div>
      </details>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://developer.mozilla.org/en-US/docs/Web/API/')
    const root = new DOMParser().parseFromString(result.bodyHtml, 'text/html')
    const cards = [...root.querySelectorAll<HTMLDetailsElement>('details.web-doc-baseline')]

    expect(cards.map((card) => card.className.match(/web-doc-baseline-(\w+)/)?.[1])).toEqual([
      'high',
      'limited',
      'removing',
      'discouraged',
    ])
    expect(cards.map((card) => card.querySelector('.web-doc-baseline-icon')?.textContent)).toEqual([
      '✓',
      '!',
      '×',
      '×',
    ])
    expect(cards.map((card) => card.querySelector('.web-doc-baseline-pill')?.textContent)).toEqual([
      'Widely available',
      'Limited availability',
      'Pending removal',
      'Discouraged',
    ])

    const highBrowsers = [...cards[0].querySelectorAll('.web-doc-baseline-browser')]
    expect(highBrowsers.map((browser) => browser.className)).toEqual([
      'web-doc-baseline-browser web-doc-baseline-browser-supported',
      'web-doc-baseline-browser web-doc-baseline-browser-unsupported',
    ])
    expect(highBrowsers.map((browser) => browser.querySelector('.web-doc-baseline-browser-state')?.textContent)).toEqual([
      '✓',
      '×',
    ])
  })

  it('react.dev 的 Next.js 响应式图片 srcset 与 source 改写为完整绝对路径', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <h1>Sharing data</h1>
      <picture>
        <source srcset="/_next/image?url=%2Fpic.png&w=640 1x, /_next/image?url=%2Fpic.png&w=828 2x" />
        <img src="/_next/image?url=%2Fpic.png&w=828" srcset="/_next/image?url=%2Fpic.png&w=640 1x, /_next/image?url=%2Fpic.png&w=828 2x" alt="Diagram" />
      </picture>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://react.dev/learn')
    expect(result.bodyHtml).toContain('src="https://react.dev/_next/image?url=%2Fpic.png&amp;w=828"')
    expect(result.bodyHtml).toContain('srcset="https://react.dev/_next/image?url=%2Fpic.png&amp;w=640 1x, https://react.dev/_next/image?url=%2Fpic.png&amp;w=828 2x"')
    expect(result.bodyHtml).not.toContain('srcset="/_next/image')
  })

  it('在线文档阅读器在暗色模式下隐藏 .light-image、在浅色模式下隐藏 .dark-image', () => {
    const content = {
      title: 'Sharing data',
      baseUrl: 'https://react.dev/learn',
      bodyHtml: '<div class="dark-image"><img src="https://react.dev/dark.png" /></div><div class="light-image"><img src="https://react.dev/light.png" /></div>',
    }

    const darkDoc = buildWebDocReaderDocument(content, 'dark')
    expect(darkDoc).not.toContain('<base href=')
    expect(darkDoc).toContain('body .light-image')
    expect(darkDoc).toContain('display: none !important')

    const lightDoc = buildWebDocReaderDocument(content, 'light')
    expect(lightDoc).not.toContain('<base href=')
    expect(lightDoc).toContain('body .dark-image')
    expect(lightDoc).toContain('display: none !important')
  })

  it('React 官方文档等多图对照 figure 容器归一化为横向并排 .web-doc-figure-row', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <h2>Sharing data between components</h2>
      <div class="flex flex-col sm:flex-row py-2 sm:p-0 justify-center items-start sm:items-center w-full">
        <figure class="flex flex-col px-0 p-0 sm:p-10 justify-center items-center">
          <img src="/fig1.png" alt="fig1" />
          <figcaption><p>Initially, each MyButton's count state is 0</p></figcaption>
        </figure>
        <figure class="flex flex-col px-0 p-0 sm:p-10 justify-center items-center">
          <img src="/fig2.png" alt="fig2" />
          <figcaption><p>The first MyButton updates its count to 1</p></figcaption>
        </figure>
      </div>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://react.dev/learn')
    expect(result.bodyHtml).toContain('web-doc-figure-row')
    expect(result.bodyHtml).toContain('web-doc-figure-item')

    const doc = buildWebDocReaderDocument({ title: 'Test', bodyHtml: result.bodyHtml, baseUrl: 'https://react.dev/learn' }, 'dark')
    expect(doc).toContain('.web-doc-figure-row')
    expect(doc).toContain('display: flex !important')
  })

  it('Mintlify 透明链单图提升为独立 figure（ACP 架构图形态）', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <h2>Setup</h2>
      <span data-as="p">Each connection can support several concurrent sessions.</span>
      <div class="mdx-content"><span data-ramka-trigger="" class="zoom-image-trigger contents cursor-zoom-in"><span class="contents"><picture class="contents"><img data-path="images/server-client.svg" src="https://mintcdn.com/x/server-client.svg" alt="Server Client setup" class="object-contain" width="579" height="455" /></picture></span></span></div>
      <span data-as="p">ACP makes heavy use of JSON-RPC notifications.</span>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://agentclientprotocol.com/get-started/architecture')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    const img = root.querySelector('img[src*="server-client"]')!
    expect(img).not.toBeNull()
    // 链整体装进 figure，缩放触发器与 picture 原样保留在内
    const figure = img.closest('figure.web-doc-figure')
    expect(figure).not.toBeNull()
    expect(figure!.querySelector('[data-ramka-trigger]')).not.toBeNull()
    expect(figure!.querySelector('picture')).not.toBeNull()
    expect(img.getAttribute('width')).toBe('579')
    expect(img.getAttribute('alt')).toBe('Server Client setup')
    // 前后正文仍在 figure 之外（图不再跟文字缠在一起）
    expect(root.textContent).toContain('several concurrent sessions')
    expect(root.textContent).toContain('JSON-RPC notifications')

    const doc = buildWebDocReaderDocument({ title: 'T', bodyHtml: result.bodyHtml, baseUrl: 'https://agentclientprotocol.com/' }, 'dark')
    expect(doc).toContain('figure.web-doc-figure img')
  })

  it('行内小图不动，已有 figure 不套娃', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <p>点击 <img src="/icon.png" alt="icon" /> 继续阅读下文。</p>
      <figure><img src="/real.png" alt="real" /><figcaption>实图</figcaption></figure>
      <p><img src="/solo.png" alt="solo" /></p>
    </article></body></html>`
    const result = extractWebDocArticle(html, 'https://example.com/a')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    // 行内图标：无 figure 祖先
    expect(root.querySelector('img[src*="icon.png"]')!.closest('figure')).toBeNull()
    // 已有 figure：不嵌套
    const real = root.querySelector('img[src*="real.png"]')!
    expect(real.closest('figure')!.querySelectorAll('figure')).toHaveLength(0)
    expect(real.closest('figure')!.querySelector('figcaption')?.textContent).toBe('实图')
    // p 独占图：p 被替换为 figure（id 保留逻辑见实现）
    const solo = root.querySelector('img[src*="solo.png"]')!
    expect(solo.closest('figure.web-doc-figure')).not.toBeNull()
    expect(root.querySelector('p > figure')).toBeNull()
  })

  it('纯图链接整体装进 figure，追踪像素跳过', () => {    const html = `<!DOCTYPE html><html><body><article>
      <p>下面这张架构图值得细看，它展示了客户端与服务端的关系。</p>
      <p><a href="https://example.com/big"><img src="/big.png" alt="big" /></a></p>
      <p>看完图之后，我们继续讨论剩下的文本内容，保证段落足够长。</p>
      <img src="/px.gif" alt="" width="1" height="1" />
    </article></body></html>`
    const result = extractWebDocArticle(html, 'https://example.com/a')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    const big = root.querySelector('img[src*="big.png"]')!
    const figure = big.closest('figure.web-doc-figure')!
    expect(figure).not.toBeNull()
    // 链接不断：figure 包住整个 a
    expect(figure.querySelector('a[href="https://example.com/big"]')).not.toBeNull()
    expect(root.querySelector('img[src*="px.gif"]')!.closest('figure')).toBeNull()
  })

  it('Mintlify 卡片矩阵归一化为网格卡片（role/tabindex 死交互摘除）', () => {
    const card = (name: string, desc: string) => `
      <div class="card block font-normal group relative my-2 ring-2 ring-transparent rounded-2xl bg-white border overflow-hidden w-full cursor-pointer" aria-labelledby="t-${name}" tabindex="0" role="link">
        <div class="px-6 py-5 relative" data-component-part="card-content-container">
          <div class="size-6" data-component-part="card-icon"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7"></circle></svg></div>
          <div class="w-full"><h2 data-component-part="card-title">${name}</h2>
          <div data-component-part="card-content"><span data-as="p">${desc}</span>
          <span data-as="p"><a href="https://github.com/example/${name}">GitHub</a></span></div></div>
        </div>
      </div>`
    const html = `<!DOCTYPE html><html><body><article>
      <h2>Available Agents</h2>
      <p>下面是两个已经接入的智能体卡片，每张卡片都有标题与较长的描述文字。</p>
      <div class="columns prose grid max-w-none gap-4 card-group" style="--cols:2">${card('Agoragentic', 'Agent marketplace with 174 plus AI capabilities, browse invoke and pay for agent services. Coffee.')} ${card('Amp', 'ACP wrapper for Amp, the frontier coding agent with a long description text here.')}</div>
      <p>看完卡片之后继续阅读正文内容，保证段落文本足够长以便提取器保留。</p>
    </article></body></html>`
    const result = extractWebDocArticle(html, 'https://example.com/registry')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    const grid = root.querySelector('.web-doc-card-grid')!
    expect(grid).not.toBeNull()
    const cards = Array.from(grid.querySelectorAll(':scope > .web-doc-card'))
    expect(cards).toHaveLength(2)
    // 死交互摘除：无 href 的 role=link 与 tabindex=0 不留给读屏
    for (const item of cards) {
      expect(item.getAttribute('role')).toBeNull()
      expect(item.getAttribute('tabindex')).toBeNull()
    }
    // 卡内原有链接照常可点
    expect(grid.querySelector('a[href*="github.com/example/Agoragentic"]')).not.toBeNull()
    expect(grid.textContent).toContain('Agoragentic')

    const doc = buildWebDocReaderDocument({ title: 'T', bodyHtml: result.bodyHtml, baseUrl: 'https://example.com/' }, 'dark')
    expect(doc).toContain('.web-doc-card-grid')
    expect(doc).toContain('grid-template-columns')
  })

  it('通用形态：他站网格类加标题正文分组同样成网格（Docusaurus row 式）', () => {
    // 注：刻意不用 Mintlify 专有类；但完全无布局信号的裸 div 原站本身也是
    // 纵向堆叠，此时不恢复才是保真（见下“纯结构单个不动”用例）。
    const html = `<!DOCTYPE html><html><body><article>
      <h2>Features</h2>
      <p>以下两个特性块没有任何站点专有类名，只靠 row 容器加标题正文结构识别。</p>
      <div class="row"><div class="col col--6"><h3>Fast refresh</h3><p>Edit files and see updates instantly without losing component state or data fetching progress.</p></div><div class="col col--6"><h3>Type safety</h3><p>End to end types from the database layer all the way to the rendered user interface components.</p></div></div>
      <p>特性介绍完毕，后面还有很长很长的正文段落用来保证提取器正常工作。</p>
    </article></body></html>`
    const result = extractWebDocArticle(html, 'https://example.com/features')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    expect(root.querySelector('.web-doc-card-grid')).not.toBeNull()
    expect(root.querySelectorAll('.web-doc-card-grid > .web-doc-card')).toHaveLength(2)
  })

  it('非卡片不误伤：导航菜单、纯结构单块、figure 原样', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <h1>Manual</h1>
      <nav><ul><li><a href="/a">Getting started guide</a></li><li><a href="/b">Installation steps here</a></li></ul></nav>
      <div><h2>第一章</h2><p>这是很长很长的章节正文内容，用来验证纯结构单个区块不会被刷成卡片。</p></div>
      <figure><img src="/kept.png" alt="kept" /><figcaption>原有图注</figcaption></figure>
      <div><div><h3>无信号甲</h3><p>没有任何布局类名的裸分组，原站同样纵向堆叠，此处不恢复才是保真。</p></div><div><h3>无信号乙</h3><p>没有任何布局类名的裸分组，原站同样纵向堆叠，此处不恢复才是保真。</p></div></div>
      <p>尾部还有很长很长的正文段落，保证提取器认为这是一篇值得保留的文章。</p>
    </article></body></html>`
    const result = extractWebDocArticle(html, 'https://example.com/manual')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    expect(root.querySelector('.web-doc-card-grid')).toBeNull()
    expect(root.querySelector('.web-doc-card')).toBeNull()
    // figure 原样（不套卡）
    expect(root.querySelector('figure figcaption')?.textContent).toBe('原有图注')
  })

  it('落单强信号卡（链接 teasers）独立成卡', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <h1>Blog</h1>
      <p>下面是一篇独立的文章推荐卡片，它不在任何网格容器里面但是自身是链接。</p>
      <a href="https://example.com/posts/deep-dive"><h3>Deep dive into rendering pipelines</h3><p>A thorough walkthrough of how documents flow from raw HTML through extraction and normalization.</p></a>
      <p>推荐之后还有很长很长的正文段落，保证整篇文章的结构完整可以被提取。</p>
    </article></body></html>`
    const result = extractWebDocArticle(html, 'https://example.com/blog')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    const card = root.querySelector('a.web-doc-card')!
    expect(card).not.toBeNull()
    expect(card.getAttribute('href')).toBe('https://example.com/posts/deep-dive')
  })

  it('React 官方文档 Sandpack 交互沙箱转换为 web-doc-playground 并提供代码与预览', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <h1>Counters that update together</h1>
      <div class="sandpack sandpack--playground w-full my-8" dir="ltr">
        <div class="sp-wrapper">
          <div class="sp-tabs"><button class="sp-tab-button">App.js</button></div>
          <div class="sp-code-editor">
            <pre class="sp-cm sp-javascript"><code>export default function MyApp() { return &lt;button&gt;Click&lt;/button&gt;; }</code></pre>
          </div>
          <iframe title="Sandbox Preview"></iframe>
        </div>
      </div>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://react.dev/learn')
    expect(result.bodyHtml).toContain('web-doc-playground')
    expect(result.bodyHtml).toContain('web-doc-playground-iframe')
    expect(result.bodyHtml).toContain('export default function MyApp()')

    const doc = buildWebDocReaderDocument({ title: 'Playground Test', bodyHtml: result.bodyHtml, baseUrl: 'https://react.dev/learn' }, 'dark')
    expect(doc).toContain('.web-doc-playground')
    expect(doc).toContain('web-doc-playground-run-btn')
    expect(doc).toContain('loadScript')
    expect(doc).toContain('ReactDOM.createRoot')
  })

  it('Shiki / Astro 风格代码块抽取正文时剥离行号元素，保持代码纯净', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <h1>App Server</h1>
      <pre class="shiki syntax-highlighter" data-language="ts"><code><span aria-hidden="true" class="syntax-highlighter-line-numbers"><span class="syntax-highlighter-line-number">1<!-- -->\n</span><span class="syntax-highlighter-line-number">2<!-- -->\n</span></span><span class="syntax-highlighter-line">import { spawn } from "chatgpt-app-server";</span></code></pre>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://learn.chatgpt.com/docs/app-server')
    expect(result.bodyHtml).not.toContain('syntax-highlighter-line-numbers')
    expect(result.bodyHtml).not.toContain('syntax-highlighter-line-number')
    expect(result.bodyHtml).toContain('import { spawn } from "chatgpt-app-server";')

    const doc = buildWebDocReaderDocument(
      { title: 'App Server', bodyHtml: result.bodyHtml, baseUrl: 'https://learn.chatgpt.com/docs/app-server' },
      'dark',
    )
    expect(new DOMParser().parseFromString(doc, 'text/html').querySelector('pre code')?.textContent).toBe('import { spawn } from "chatgpt-app-server";')
    expect(doc).not.toMatch(/^\s*1\s*2/m)
  })

  it('游乐场外层运行时脚本可解析（曾因三层转义 \\ 漏写致整页 SyntaxError）', () => {
    const output = buildWebDocPlaygroundRuntimeScript()
    const inner = output.replace(/^<script>/, '').replace(/<\/script>$/, '')
    // 只解析不执行：语法错即抛 SyntaxError
    expect(() => new Function(inner)).not.toThrow()
  })

  it('游乐场恶意代码经 \\u003c 转义：runner 文档唯一 </script> 且可解析', () => {
    const hostile = 'const s = "</script><script>alert(1)</script>"; export default function App() {}'
    const output = buildWebDocPlaygroundRuntimeScript()
    const inner = output.replace(/^<script>/, '').replace(/<\/script>$/, '')
    const pg = document.createElement('div')
    pg.className = 'web-doc-playground'
    const source = document.createElement('div')
    source.className = 'web-doc-playground-source'
    source.textContent = hostile
    const frame = document.createElement('iframe')
    frame.className = 'web-doc-playground-iframe'
    const run = document.createElement('button')
    run.className = 'web-doc-playground-run-btn'
    pg.append(source, frame, run)
    document.body.append(pg)
    try {
      new Function(inner)()
      run.click()
      const srcdoc = frame.getAttribute('srcdoc') ?? (frame as HTMLIFrameElement).srcdoc ?? ''
      expect(srcdoc).toContain('u003c/script')
      // runner 自身闭合唯一，恶意载荷不得提前终结脚本块
      expect(srcdoc.split('</script').length - 1).toBe(1)
      const runnerInner = srcdoc.slice(srcdoc.indexOf('<script>') + 8, srcdoc.lastIndexOf('</script>'))
      expect(() => new Function(runnerInner)).not.toThrow()
    } finally {
      pg.remove()
    }
  })

  it('Next flight Card 映射回填整卡跳转（变体 B：裸 div 卡）', () => {
    const html = `<!DOCTYPE html><html><head><title>Registry</title>
      <script>self.__next_f.push([1,"1:_jsxs(Card,{title:\`Alpha\`,href:\`https://alpha.example\`,icon:0}),_jsxs(Card,{title:\`Beta\`,href:\`https://beta.example\`,icon:0})"])</script>
    </head><body><article>
      <h1>Registry</h1>
      <p>下面是两个智能体卡片，每个都有标题与较长的描述文字，保证提取器保留正文。</p>
      <div class="card-group grid gap-4" style="--cols:2">
        <div class="card block group relative my-2 rounded-2xl border overflow-hidden w-full cursor-pointer" aria-labelledby="t-a" tabindex="0" role="link"><div class="px-6 py-5 relative" data-component-part="card-content-container">
          <div class="size-6" data-component-part="card-icon"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7"></circle></svg></div>
          <h2 data-component-part="card-title">Alpha</h2>
          <div data-component-part="card-content"><span data-as="p">Alpha is an agent framework with a long description text for testing.</span><span data-as="p"><a href="https://github.com/example/alpha">GitHub</a></span></div>
        </div></div>
        <div class="card block group relative my-2 rounded-2xl border overflow-hidden w-full cursor-pointer" aria-labelledby="t-b" tabindex="0" role="link"><div class="px-6 py-5 relative" data-component-part="card-content-container">
          <div class="size-6" data-component-part="card-icon"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7"></circle></svg></div>
          <h2 data-component-part="card-title">Beta</h2>
          <div data-component-part="card-content"><span data-as="p">Beta is another agent framework with a long description text for testing.</span><span data-as="p"><a href="https://github.com/example/beta">GitHub</a></span></div>
        </div></div>
      </div>
      <p>卡片之后还有很长很长的正文段落，保证整篇文章的结构完整可以被提取。</p>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://example.com/registry')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    const cards = Array.from(root.querySelectorAll('.web-doc-card'))
    expect(cards).toHaveLength(2)
    // 回填的是 source-href（提升由最终文档的 neutralize 完成）；死的 role 先摘掉
    expect(cards[0].getAttribute('data-montree-source-href')).toBe('https://alpha.example')
    expect(cards[1].getAttribute('data-montree-source-href')).toBe('https://beta.example')
    expect(cards[0].getAttribute('role')).toBeNull()

    const doc = buildWebDocReaderDocument({ title: 'T', bodyHtml: result.bodyHtml, baseUrl: 'https://example.com/' }, 'dark')
    // 整卡可点：官网（URL 规范化补尾斜杠）；卡内图标仍指向各自仓库，两者不混淆
    expect(doc).toContain('data-montree-href="https://alpha.example/"')
    expect(doc).toContain('data-montree-href="https://beta.example/"')
    expect(doc).toContain('data-montree-href="https://github.com/example/alpha"')
    expect(doc).toContain('data-montree-href="https://github.com/example/beta"')
  })

  it('flight 重名标题不回填（拒绝猜测目的地）', () => {
    const html = `<!DOCTYPE html><html><head><title>Dup</title>
      <script>self.__next_f.push([1,"1:_jsxs(Card,{title:\`Alpha\`,href:\`https://a-one.example\`,icon:0}),_jsxs(Card,{title:\`Alpha\`,href:\`https://a-two.example\`,icon:0})"])</script>
    </head><body><article>
      <h1>Dup</h1>
      <p>下面是两个同名卡片，flight 给了两个不同目的地，此时一个都不该回填。</p>
      <div class="card-group grid gap-4">
        <div class="card block my-2 rounded-2xl border" role="link" tabindex="0"><div data-component-part="card-content-container"><h2 data-component-part="card-title">Alpha</h2><div data-component-part="card-content"><span data-as="p">First alpha card with a sufficiently long description text here.</span></div></div></div>
        <div class="card block my-2 rounded-2xl border" role="link" tabindex="0"><div data-component-part="card-content-container"><h2 data-component-part="card-title">Alpha</h2><div data-component-part="card-content"><span data-as="p">Second alpha card with a sufficiently long description text here.</span></div></div></div>
      </div>
      <p>尾部还有很长很长的正文段落，保证整篇文章的结构完整可以被提取。</p>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://example.com/dup')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    const cards = Array.from(root.querySelectorAll('.web-doc-card'))
    expect(cards).toHaveLength(2)
    for (const card of cards) {
      expect(card.getAttribute('data-montree-source-href')).toBeNull()
    }
    // 布局仍在（网格恢复不受影响），只是不可整卡点击
    expect(root.querySelector('.web-doc-card-grid')).not.toBeNull()
  })

  it('flight 非 http(s) 目标不回填', () => {
    const html = `<!DOCTYPE html><html><head><title>X</title>
      <script>self.__next_f.push([1,"1:_jsx(Card,{title:\`Sneaky\`,href:\`javascript:alert(1)\`,icon:0})"])</script>
    </head><body><article>
      <h1>X</h1>
      <p>下面是单张卡片与一个对照组，flight 给了非法目标，必须被拒绝回填。</p>
      <div class="card-group grid gap-4">
        <div class="card block my-2 rounded-2xl border" role="link" tabindex="0"><div data-component-part="card-content-container"><h2 data-component-part="card-title">Sneaky</h2><div data-component-part="card-content"><span data-as="p">Sneaky card with a sufficiently long description text for testing.</span></div></div></div>
        <div class="card block my-2 rounded-2xl border" role="link" tabindex="0"><div data-component-part="card-content-container"><h2 data-component-part="card-title">Plain</h2><div data-component-part="card-content"><span data-as="p">Plain card with a sufficiently long description text for testing.</span></div></div></div>
      </div>
      <p>尾部还有很长很长的正文段落，保证整篇文章的结构完整可以被提取。</p>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://example.com/x')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    expect(root.querySelector('[data-montree-source-href]')).toBeNull()
    const doc = buildWebDocReaderDocument({ title: 'T', bodyHtml: result.bodyHtml, baseUrl: 'https://example.com/' }, 'dark')
    expect(doc).not.toContain('javascript:')
  })

  it('DOM 包裹锚优先于 flight（变体 A 已有明确目标不覆盖）', () => {
    const html = `<!DOCTYPE html><html><head><title>DomFirst</title>
      <script>self.__next_f.push([1,"1:_jsx(Card,{title:\`Alpha\`,href:\`https://flight.example/alpha\`,icon:0})"])</script>
    </head><body><article>
      <h1>DomFirst</h1>
      <p>下面两张卡是整卡被锚包裹的变体，DOM 目标明确，flight 不得覆盖。</p>
      <div class="card-group grid gap-4">
        <div class="card block my-2 rounded-2xl border" role="link" tabindex="0"><div data-component-part="card-content-container"><a href="/docs/alpha-dom" aria-hidden="true" style="display: contents"><div data-component-part="card-content"><h2 data-component-part="card-title">Alpha</h2><span data-as="p">Alpha DOM variant with a sufficiently long description text.</span></div></a></div></div>
        <div class="card block my-2 rounded-2xl border" role="link" tabindex="0"><div data-component-part="card-content-container"><a href="/docs/beta-dom" aria-hidden="true" style="display: contents"><div data-component-part="card-content"><h2 data-component-part="card-title">Beta</h2><span data-as="p">Beta DOM variant with a sufficiently long description text here.</span></div></a></div></div>
      </div>
      <p>尾部还有很长很长的正文段落，保证整篇文章的结构完整可以被提取。</p>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://example.com/dom')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    const alpha = Array.from(root.querySelectorAll('.web-doc-card')).find((el) =>
      el.textContent?.includes('Alpha DOM'),
    )!
    expect(alpha.getAttribute('data-montree-source-href')).toBe('/docs/alpha-dom')
    const doc = buildWebDocReaderDocument({ title: 'T', bodyHtml: result.bodyHtml, baseUrl: 'https://example.com/' }, 'dark')
    expect(doc).toContain('data-montree-href="https://example.com/docs/alpha-dom"')
    expect(doc).not.toContain('flight.example')
  })

  it('短卡成卡且隐藏箭头摘除（Cursor 37 字符形态）', () => {
    const html = `<!DOCTYPE html><html><head><title>Short</title>
      <script>self.__next_f.push([1,"1:_jsx(Card,{title:\`Cursor\`,href:\`https://cursor.com\`,icon:0}),_jsx(Card,{title:\`Kilo\`,href:\`https://kilo.example\`,icon:0})"])</script>
    </head><body><article>
      <h1>Short</h1>
      <p>下面两张都是标题加一句话的短卡，曾经因不足 40 字符整体漏标裸奔。</p>
      <div class="card-group grid gap-4">
        <div class="card block my-2 rounded-2xl border" role="link" tabindex="0"><div class="px-6 py-5 relative" data-component-part="card-content-container"><div class="absolute top-5 right-5 hidden"><svg viewBox="0 0 18 18"><path d="M1 1h16v16"></path></svg></div><div class="size-6" data-component-part="card-icon"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7"></circle></svg></div><h2 data-component-part="card-title">Cursor</h2><div data-component-part="card-content"><span data-as="p">Cursor's coding agent</span><span data-as="p"><strong>2026.10.14</strong></span></div></div></div>
        <div class="card block my-2 rounded-2xl border" role="link" tabindex="0"><div class="px-6 py-5 relative" data-component-part="card-content-container"><div class="absolute top-5 right-5 hidden"><svg viewBox="0 0 18 18"><path d="M1 1h16v16"></path></svg></div><div class="size-6" data-component-part="card-icon"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7"></circle></svg></div><h2 data-component-part="card-title">Kilo</h2><div data-component-part="card-content"><span data-as="p">Kilo is a short card description here.</span></div></div></div>
      </div>
      <p>尾部还有很长很长的正文段落，保证整篇文章的结构完整可以被提取。</p>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://example.com/short')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    const cards = Array.from(root.querySelectorAll('.web-doc-card'))
    expect(cards).toHaveLength(2)
    // 有边框（不再是裸 div）、有回填跳转
    expect(cards[0].getAttribute('data-montree-source-href')).toBe('https://cursor.com')
    // 永久隐藏的悬停箭头已摘除（原站 hidden，阅读模式无 Tailwind 会裸奔）
    expect(root.querySelector('.web-doc-card div.hidden')).toBeNull()
    // 卡图标与标题保留，只死了箭头
    expect(cards[0].querySelector('[data-component-part="card-icon"]')).not.toBeNull()
    expect(cards[0].querySelector('[data-component-part="card-title"]')?.textContent).toBe('Cursor')

    const doc = buildWebDocReaderDocument({ title: 'T', bodyHtml: result.bodyHtml, baseUrl: 'https://example.com/' }, 'dark')
    // data-as 段落按块渲染（不再粘成一行），规则随文档下发
    expect(doc).toContain('span[data-as="p"]')
    expect(doc).toContain('display: block !important')
  })

  it('可见箭头保留（变体 A 无 hidden 不误删）', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <h1>Arr</h1>
      <p>下面两张是整卡被锚包裹的变体，箭头可见，不能被隐藏清理误伤。</p>
      <div class="card-group grid gap-4">
        <div class="card block my-2 rounded-2xl border" role="link"><div data-component-part="card-content-container"><div class="absolute top-5 right-5"><svg viewBox="0 0 18 18"><path d="M1 1h16v16"></path></svg></div><a href="/docs/a1" aria-hidden="true" style="display: contents"><div data-component-part="card-content"><h2 data-component-part="card-title">AlphaOne</h2><span data-as="p">Alpha one variant A card with a long description text here.</span></div></a></div></div>
        <div class="card block my-2 rounded-2xl border" role="link"><div data-component-part="card-content-container"><div class="absolute top-5 right-5"><svg viewBox="0 0 18 18"><path d="M1 1h16v16"></path></svg></div><a href="/docs/a2" aria-hidden="true" style="display: contents"><div data-component-part="card-content"><h2 data-component-part="card-title">AlphaTwo</h2><span data-as="p">Alpha two variant A card with a long description text here.</span></div></a></div></div>
      </div>
      <p>尾部还有很长很长的正文段落，保证整篇文章的结构完整可以被提取。</p>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://example.com/arr')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    const arrows = Array.from(root.querySelectorAll('.web-doc-card .web-doc-card-arrow'))
    expect(arrows).toHaveLength(2)
  })

  it('超短强信号不成卡（标题加几个字，防把按钮刷成卡）', () => {
    const html = `<!DOCTYPE html><html><body><article>
      <h1>Tiny</h1>
      <p>下面两个只是带标题的短链接，内容太少，成卡反而是误伤。</p>
      <div class="card-group grid gap-4">
        <div class="card block my-2 rounded-2xl border"><h3>Go</h3><p>Hi</p></div>
        <div class="card block my-2 rounded-2xl border"><h3>Back</h3><p>Yo</p></div>
      </div>
      <p>尾部还有很长很长的正文段落，保证整篇文章的结构完整可以被提取。</p>
    </article></body></html>`

    const result = extractWebDocArticle(html, 'https://example.com/tiny')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    expect(root.querySelector('.web-doc-card-grid')).toBeNull()
    expect(root.querySelector('.web-doc-card')).toBeNull()
  })

  it('静态 Tab 列表归一化为可读标签，避免按钮文本黏连', () => {
    const html = `<article><h1>Tabs</h1>
      <div role="tablist" aria-label="Agents">
        <button role="tab">Claude Code</button>
        <button role="tab">Grok</button>
        <button role="tab">Build</button>
      </div>
      <p>正文</p>
    </article>`
    const result = extractWebDocArticle(html, 'https://example.com/docs/tabs')
    const root = document.createElement('div')
    root.innerHTML = result.bodyHtml
    expect(root.querySelector('[role="tablist"]')).toBeNull()
    expect(root.querySelector('.web-doc-static-tabs')?.children).toHaveLength(3)
    expect([...root.querySelectorAll('.web-doc-static-tab')].map((node) => node.textContent))
      .toEqual(['Claude Code', 'Grok', 'Build'])
  })

  it('Markdown 源渲染标题、相对链接、表格、代码与图片', () => {
    const content = buildWebDocPageContentFromMarkdown(
      '---\ntitle: Frontmatter\n---\n\n# Agent Skills\n\nSee [Quick Start](./quick-start).\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```ts\nconst x = 1\n```\n\n![shot](./shot.png)',
      'https://example.com/docs/guide',
      'generic-ssr',
    )
    expect(content.title).toBe('Agent Skills')
    const root = document.createElement('div')
    root.innerHTML = content.bodyHtml
    expect(root.textContent).toContain('Agent Skills')
    expect(root.textContent).not.toContain('title: Frontmatter')
    expect(root.querySelector('a')?.getAttribute('href')).toBe('https://example.com/docs/quick-start')
    expect(root.querySelector('table')).not.toBeNull()
    expect(root.querySelector('pre code')?.textContent).toContain('const x = 1')
    expect(root.querySelector('.code-block-lines')).toBeNull()
    expect(root.querySelector('.code-block-line-number')).toBeNull()
    expect(root.querySelector('img')?.getAttribute('src')).toBe('https://example.com/docs/shot.png')
  })

  it('Markdown 源中的 Mermaid 和数学公式经过消毒后仍保留可渲染信息', () => {
    const content = buildWebDocPageContentFromMarkdown(
      '# Math\n\n$E=mc^2$\n\n$$\n\\frac{a}{b}\n$$\n\n```mermaid\nflowchart LR\nA --> B\n```',
      'https://example.com/math', 'generic-ssr',
    )
    const doc = new DOMParser().parseFromString(buildWebDocReaderDocument(content, 'light'), 'text/html')
    expect(doc.querySelectorAll('.katex')).toHaveLength(2)
    expect(doc.querySelector('.katex-display')).not.toBeNull()
    expect(doc.querySelector('.katex-error')).toBeNull()
    expect(doc.querySelector('.mermaid')?.getAttribute('data-mermaid-source')).toContain('A --> B')
    expect(doc.querySelector('details pre')?.textContent).toContain('flowchart LR')
  })

  it('移除 LaTeXML 表格的缩放/固定高度 style，避免压住正文', () => {
    const html = `<article>
      <p>before</p>
      <figure class="ltx_table"><figcaption>Table 1</figcaption>
        <div class="ltx_inline-block ltx_transformed_outer" style="width:397.5pt;height:85.9pt;vertical-align:-41.9pt">
          <span class="ltx_transformed_inner" style="transform:translate(-278.1pt,60.1pt) scale(0.4168,0.4168)">
            <table class="ltx_tabular"><tbody><tr><td>Cell</td></tr></tbody></table>
          </span>
        </div>
      </figure>
      <p>after</p>
    </article>`
    const result = extractWebDocArticle(html, 'https://arxiv.org/html/2611.05377v1')
    expect(result.bodyHtml).not.toContain('height:85.9pt')
    expect(result.bodyHtml).not.toContain('translate(-278.1pt')
    expect(result.bodyHtml).toContain('web-doc-ltx-transformed')
    const doc = new DOMParser().parseFromString(result.bodyHtml, 'text/html')
    expect(doc.querySelector('table td')?.textContent).toBe('Cell')
  })
})
