import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isOk } from '@montree/contracts'
import {
  discoverWebDocToc,
  fetchWebDocPage,
  fetchWebDocImage,
  parseWebDocUrlInput,
  validateWebDocUrl,
} from './web-doc-service'

describe('web document image resources', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('loads a CORP protected image as bounded image data, and coalesces repeat reads', async () => {
    const fetch = vi.fn(async () => new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png', 'cross-origin-resource-policy': 'same-origin' } }))
    vi.stubGlobal('fetch', fetch)
    const payload = { pageUrl: 'https://claude.dev/blog/post/', url: 'https://claude.dev/media/test-corp.png' }
    const [a, b] = await Promise.all([fetchWebDocImage(payload), fetchWebDocImage(payload)])
    expect(a).toEqual(b)
    expect(a).toMatchObject({ ok: true, value: { dataUrl: 'data:image/png;base64,iVBORw==' } })
    await fetchWebDocImage(payload)
    expect(fetch).toHaveBeenCalledOnce()
  })
  it('does not grant local network access from the image URL itself', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    for (const url of ['http://127.0.0.1/image.png', 'http://192.168.1.2/image.png', 'file:///image.png', 'data:image/png;base64,AA==']) {
      expect((await fetchWebDocImage({ pageUrl: 'https://claude.dev/blog/post/', url })).ok).toBe(false)
    }
    expect(fetch).not.toHaveBeenCalled()
  })
  it('inherits explicit local document access only for that origin and validates every redirect', async () => {
    const fetch = vi.fn(async (url: string) => url.includes('redirect')
      ? new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private.png' } })
      : new Response('png', { headers: { 'content-type': 'image/png' } }))
    vi.stubGlobal('fetch', fetch)
    expect((await fetchWebDocImage({ pageUrl: 'http://localhost:47831/page', url: 'http://localhost:47831/image.png' })).ok).toBe(true)
    expect((await fetchWebDocImage({ pageUrl: 'http://localhost:47831/page', url: 'http://localhost:47832/image.png' })).ok).toBe(false)
    expect((await fetchWebDocImage({ pageUrl: 'https://claude.dev/', url: 'https://claude.dev/media/redirect.png' })).ok).toBe(false)
    expect(fetch.mock.calls.map(([url]) => url)).not.toContain('http://127.0.0.1/private.png')
  })
  it('rejects HTML, empty bodies and oversized image streams without trusting content-length', async () => {
    let cancelled = false
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('html')) return new Response('<html>not an image</html>', { headers: { 'content-type': 'text/html' } })
      if (url.includes('empty')) return new Response('', { headers: { 'content-type': 'image/png' } })
      if (url.includes('declared')) return new Response('small', { headers: { 'content-type': 'image/png', 'content-length': String(13 * 1024 * 1024) } })
      let chunks = 0
      return new Response(new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); if (++chunks === 14) controller.close() }, cancel() { cancelled = true } }), { headers: { 'content-type': 'image/png' } })
    }))
    for (const kind of ['html', 'empty', 'declared', 'stream']) {
      expect((await fetchWebDocImage({ pageUrl: 'https://claude.dev/', url: `https://claude.dev/media/${kind}.png` })).ok).toBe(false)
    }
    expect(cancelled).toBe(true)
  })
})

describe('web-doc-service', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input.includes('fail.example')) {
          return new Response('nope', { status: 500, headers: { 'content-type': 'text/html' } })
        }
        const html = `<!DOCTYPE html><html><head><title>Docs</title></head><body>
          <article><h1>Page</h1><p>text</p></article>
          <a href="/learn/installation">Install</a>
          <a href="https://other.example/x">External</a>
        </body></html>`
        return new Response(html, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('拒绝非 http(s) URL', () => {
    const result = validateWebDocUrl('file:///etc/passwd')
    expect(result.ok).toBe(false)
  })

  it('规范化 URL 并去掉 hash', () => {
    const result = validateWebDocUrl('https://react.dev/learn#setup')
    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return
    expect(result.value).toBe('https://react.dev/learn')
  })

  it('fetch 返回 HTML', async () => {
    const result = await fetchWebDocPage({ url: 'https://react.dev/learn' })
    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return
    expect(result.value.html).toContain('<article>')
  })

  it('preferMarkdown 读取 rel=alternate Markdown 源，失败时仍保留 HTML', async () => {
    const fetch = vi.fn(async (input: string) => {
      if (input === 'https://docs.example/page') {
        return new Response(
          '<!DOCTYPE html><html><head><link rel="alternate" type="text/markdown" href="/page.md"></head><body><article><h1>Page</h1><p>HTML</p></article></body></html>',
          { headers: { 'content-type': 'text/html' } },
        )
      }
      if (input === 'https://docs.example/page.md') {
        return new Response('# Page\n\nMarkdown body', { headers: { 'content-type': 'text/markdown' } })
      }
      return new Response('', { status: 404 })
    })
    vi.stubGlobal('fetch', fetch)

    const result = await fetchWebDocPage({ url: 'https://docs.example/page', preferMarkdown: true })
    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return
    expect(result.value.html).toContain('HTML')
    expect(result.value.markdown).toEqual({
      url: 'https://docs.example/page.md',
      text: '# Page\n\nMarkdown body',
    })

    fetch.mockImplementation(async (input: string) => input === 'https://docs.example/page'
      ? new Response('<!DOCTYPE html><html><head><link rel="alternate" type="text/markdown" href="/page.md"></head><body><article><h1>Page</h1><p>HTML</p></article></body></html>', { headers: { 'content-type': 'text/html' } })
      : new Response('', { status: 404 }))
    const fallback = await fetchWebDocPage({ url: 'https://docs.example/page', preferMarkdown: true })
    expect(isOk(fallback)).toBe(true)
    if (!isOk(fallback)) return
    expect(fallback.value.markdown).toBeUndefined()
    expect(fallback.value.html).toContain('HTML')
  })

  it('HTTP 错误返回 FILE_READ_ERROR', async () => {
    const result = await fetchWebDocPage({ url: 'https://fail.example/docs' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('FILE_READ_ERROR')
  })

  it('discoverToc 仅保留同站链接', async () => {
    const result = await discoverWebDocToc({ url: 'https://react.dev/learn' })
    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return
    expect(result.value.siteId).toBe('generic-ssr')
    expect(result.value.entries.some((e) => e.href.includes('/learn/installation'))).toBe(true)
    expect(result.value.entries.every((e) => e.href.startsWith('https://react.dev'))).toBe(true)
  })

  it('parseWebDocUrlInput 校验空字符串', () => {
    expect(parseWebDocUrlInput('  ').ok).toBe(false)
  })

  it('文档入口可打开本机，外部链接入口默认保持拦截', async () => {
    expect(parseWebDocUrlInput('http://localhost:3000/').ok).toBe(false)
    expect(parseWebDocUrlInput('http://localhost:3000/', true).ok).toBe(true)
    expect((await fetchWebDocPage({ url: 'http://localhost:3000/' })).ok).toBe(true)
  })

  it('本机允许同源重定向，禁止换端口和公网重定向到本机', async () => {
    const fetch = vi.fn(async (url: string) => url.endsWith('/start')
      ? new Response('', { status: 302, headers: { location: '/chapter' } })
      : new Response('<article>Local</article>', { headers: { 'content-type': 'text/html' } }))
    vi.stubGlobal('fetch', fetch)
    expect((await fetchWebDocPage({ url: 'http://localhost:3000/start' })).ok).toBe(true)
    expect(fetch).toHaveBeenLastCalledWith('http://localhost:3000/chapter', expect.anything())
    for (const entry of ['http://localhost:3000/', 'https://public.example/']) {
      fetch.mockClear()
      fetch.mockImplementation(async () => new Response('', { status: 302, headers: { location: 'http://localhost:4000/private' } }))
      expect((await fetchWebDocPage({ url: entry })).ok).toBe(false)
      expect(fetch).toHaveBeenCalledTimes(1)
    }
  })

  it('公网目录索引不能借 llms.txt 获取本机访问权限', async () => {
    const fetch = vi.fn(async (_url: string) => new Response('<link rel="alternate" type="text/markdown" href="http://localhost:3000/llms.txt"><article>Docs</article>', { headers: { 'content-type': 'text/html' } }))
    vi.stubGlobal('fetch', fetch)
    await discoverWebDocToc({ url: 'https://docs.example/' })
    expect(fetch.mock.calls.every(([url]) => !String(url).includes('localhost'))).toBe(true)
  })

  it('同时存在局部侧栏与站点 llms.txt 时支持双轨且优先局部侧栏', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const u = String(input)
        if (u === 'https://dual.example/docs') {
          const html = `<!DOCTYPE html><html><head>
            <link rel="alternate" type="text/markdown" href="/llms.txt">
          </head><body>
            <nav class="sidebar">
              <a href="/docs/intro">Intro</a>
              <a href="/docs/guide">Guide</a>
            </nav>
            <article><h1>Doc</h1></article>
          </body></html>`
          return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } })
        }
        if (u === 'https://dual.example/llms.txt') {
          const txt = `# Site\n- [All Docs](https://dual.example/all)\n- [Full 1](https://dual.example/1)\n- [Full 2](https://dual.example/2)\n- [Full 3](https://dual.example/3)`
          return new Response(txt, { status: 200, headers: { 'content-type': 'text/plain' } })
        }
        return new Response('', { status: 404 })
      }),
    )

    const result = await discoverWebDocToc({ url: 'https://dual.example/docs' })
    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return
    // 优先局部侧栏
    expect(result.value.entries.length).toBe(2)
    expect(result.value.entries[0]?.label).toBe('Intro')
    // 附带双轨数据
    expect(result.value.sectionEntries?.length).toBe(2)
    expect(result.value.siteEntries?.length).toBe(4)
  })

  it('站点原生 llms 目录包含当前页时优先派生当前板块', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const u = String(input)
        if (u === 'https://docs.example/tutorials/basic-chat') {
          return new Response(`<!DOCTYPE html><html><head>
            <link rel="alternate" type="text/markdown" href="/tutorials/basic-chat.md">
            <a href="/llms.txt">llms</a>
          </head><body>
            <nav><ul>
              <li><a href="/">Home</a></li>
              <li><a href="/docs/getting-started">Get Started</a></li>
              <li><a href="/tutorials/basic-chat">Tutorial</a></li>
              <li><a href="/guides/streaming">Guides</a></li>
            </ul></nav>
            <article><h1>Basic Chat</h1></article>
          </body></html>`, { status: 200, headers: { 'content-type': 'text/html' } })
        }
        if (u === 'https://docs.example/llms.txt') {
          return new Response(`# Site
## Tutorials
- [Basic Chat](https://docs.example/tutorials/basic-chat.md)
- [Generate Image](https://docs.example/tutorials/generate-image.md)
## Guides
- [Streaming](https://docs.example/guides/streaming.md)
`, { status: 200, headers: { 'content-type': 'text/plain' } })
        }
        return new Response('', { status: 404 })
      }),
    )

    const result = await discoverWebDocToc({ url: 'https://docs.example/tutorials/basic-chat' })
    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return
    expect(result.value.sectionEntries?.map((e) => `${e.level}:${e.label}`)).toEqual([
      '0:Tutorials',
      '1:Basic Chat',
      '1:Generate Image',
    ])
    expect(result.value.siteEntries?.map((e) => e.label)).toEqual([
      'Tutorials',
      'Basic Chat',
      'Generate Image',
      'Guides',
      'Streaming',
    ])
    expect(result.value.entries[0]?.label).toBe('Tutorials')
  })

  it('当独立子页面自身无侧栏时回退到根路径发现通用目录', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const u = String(input)
        if (u === 'https://react.dev/docs/isolated-page') {
          // 独立页面，只有正文，没有 nav 或侧栏
          return new Response(
            `<!DOCTYPE html><html><body><article><h1>Isolated</h1><p>content</p></article></body></html>`,
            { status: 200, headers: { 'content-type': 'text/html' } },
          )
        }
        if (u === 'https://react.dev/docs/') {
          // 站点根目录，有完整的 nav 侧栏
          return new Response(
            `<!DOCTYPE html><html><body>
              <nav class="sidebar">
                <a href="/docs/intro">Intro</a>
                <a href="/docs/installation">Install</a>
              </nav>
            </body></html>`,
            { status: 200, headers: { 'content-type': 'text/html' } },
          )
        }
        return new Response('', { status: 404 })
      }),
    )

    const result = await discoverWebDocToc({ url: 'https://react.dev/docs/isolated-page' })
    expect(isOk(result)).toBe(true)
    if (!isOk(result)) return
    expect(result.value.entries.length).toBe(2)
    expect(result.value.entries[0]?.label).toBe('Intro')
  })

  describe('重定向链 SSRF 防护', () => {
    beforeEach(() => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string) => {
          const u = String(input)
          if (u === 'https://start.example/go') {
            return new Response('', { status: 302, headers: { location: 'https://final.example/page' } })
          }
          if (u === 'https://final.example/page') {
            return new Response('<article><h1>Final</h1></article>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            })
          }
          if (u === 'https://start.example/evil') {
            return new Response('', { status: 302, headers: { location: 'http://127.0.0.1/secret' } })
          }
          if (u === 'https://loop.example/') {
            return new Response('', { status: 302, headers: { location: 'https://loop.example/' } })
          }
          return new Response('not found', { status: 404 })
        }),
      )
    })

    it('跟随站外 302 并返回终点 HTML', async () => {
      const result = await fetchWebDocPage({ url: 'https://start.example/go' })
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value.html).toContain('Final')
    })

    it('302 跳内网地址被拦截', async () => {
      const result = await fetchWebDocPage({ url: 'https://start.example/evil' })
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.error.message).toContain('内网')
    })

    it('重定向循环超过上限后失败', async () => {
      const result = await fetchWebDocPage({ url: 'https://loop.example/' })
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.error.message).toContain('重定向')
    })
  })
})


describe('mdBook static TOC discovery', () => {
  afterEach(() => vi.unstubAllGlobals())
  const page = '<!-- Book generated using mdBook --><nav id="mdbook-sidebar"><mdbook-sidebar-scrollbox></mdbook-sidebar-scrollbox><noscript><iframe src="../toc.html"></iframe></noscript></nav><main><a href="../mut.html">mut</a></main>'
  const toc = '<ol class="chapter"><li class="chapter-item"><a href="primitives.html">Primitives</a><ol class="section"><li class="chapter-item"><a href="primitives/literals.html">Literals</a></li></ol></li></ol>'
  it('fetches toc.html before considering body links, with nested links based on the index directory', async () => {
    const fetch = vi.fn(async (url: string) => new Response(url.endsWith('toc.html') ? toc : page, { headers: { 'content-type': 'text/html' } }))
    vi.stubGlobal('fetch', fetch)
    const result = await discoverWebDocToc({ url: 'https://book.example/rust/primitives/literals.html' })
    expect(result.ok && result.value.entries).toEqual([
      { label: 'Primitives', level: 0, href: 'https://book.example/rust/primitives.html' },
      { label: 'Literals', level: 1, href: 'https://book.example/rust/primitives/literals.html' },
    ])
    expect(fetch.mock.calls.map(c => c[0])).toEqual(['https://book.example/rust/primitives/literals.html', 'https://book.example/rust/toc.html'])
  })
  it('surfaces failed index loading instead of presenting See also as chapter navigation', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(url.endsWith('toc.html') ? 'not found' : page, { status: url.endsWith('toc.html') ? 404 : 200, headers: { 'content-type': 'text/html' } })))
    const result = await discoverWebDocToc({ url: 'https://book.example/rust/primitives/literals.html' })
    expect(result.ok).toBe(false)
  })
  it('uses older inline chapter trees without making a second request', async () => {
    const fetch = vi.fn(async () => new Response(toc, { headers: { 'content-type': 'text/html' } }))
    vi.stubGlobal('fetch', fetch)
    const result = await discoverWebDocToc({ url: 'https://book.example/rust/primitives.html' })
    expect(result.ok && result.value.entries.length).toBe(2)
    expect(fetch).toHaveBeenCalledOnce()
  })
  it('keeps redirect URL protection on index requests', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('toc.html') ? new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/toc.html' } }) : new Response(page, { headers: { 'content-type': 'text/html' } })))
    const result = await discoverWebDocToc({ url: 'https://book.example/rust/primitives/literals.html' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.message).toContain('内网')
  })
})
