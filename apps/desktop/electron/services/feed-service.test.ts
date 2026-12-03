import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearFeedCache,
  fetchFeed,
  mapLobstersStory,
  parseFeedNextUrl,
  parseFeedTitle,
  parseFeedXml,
} from './feed-service'

function textResponse(body: string): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => body,
  } as unknown as Response
}

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => body,
  } as unknown as Response
}

describe('feed-service', () => {
  beforeEach(() => {
    clearFeedCache()
  })

  it('映射 Lobsters 条目（外链/文本帖/域名）', () => {
    expect(
      mapLobstersStory({
        short_id: 'abc',
        title: 'Death comes for XSLT',
        url: 'https://www.example.com/post',
        score: 76,
        submitter_user: 'nytpu',
        created_at: '2026-11-03T23:19:50.214+08:00',
        comment_count: 65,
        comments_url: 'https://lobste.rs/s/abc/death_comes_for_xslt',
      }),
    ).toMatchObject({
      id: 'abc',
      source: 'lobsters',
      title: 'Death comes for XSLT',
      domain: 'example.com',
      points: 76,
      comments: 65,
      discussionUrl: 'https://lobste.rs/s/abc/death_comes_for_xslt',
    })

    expect(
      mapLobstersStory({ short_id: 'xyz', title: 'Text post', submitter_user: 'alice' }),
    ).toMatchObject({
      url: null,
      discussionUrl: 'https://lobste.rs/s/xyz',
    })
    expect(mapLobstersStory({ short_id: 'no-title' })).toBeNull()
  })

  it('解析 RSS 2.0：相对链接、作者、时间', () => {
    const xml = `<?xml version="1.0"?>
      <rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>
        <item>
          <title>RSS post</title>
          <link>/posts/1</link>
          <guid>post-1</guid>
          <dc:creator>alice</dc:creator>
          <pubDate>Wed, 04 Nov 2026 10:41:10 +0800</pubDate>
        </item>
      </channel></rss>`
    const items = parseFeedXml(xml, 'https://example.com/feed', 10)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: 'post-1',
      source: 'rss',
      title: 'RSS post',
      url: 'https://example.com/posts/1',
      domain: 'example.com',
      author: 'alice',
      comments: 0,
    })
    expect(items[0]!.createdAt).toBeGreaterThan(0)
  })

  it('解析 Atom：alternate link 与 author/name', () => {
    const xml = `<?xml version="1.0"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>Atom post</title>
          <link rel="alternate" href="https://example.com/atom-post" />
          <id>tag:example.com,2026:1</id>
          <author><name>bob</name></author>
          <updated>2026-11-04T10:00:00Z</updated>
        </entry>
      </feed>`
    const items = parseFeedXml(xml, 'https://example.com/feed.xml', 10)
    expect(items[0]).toMatchObject({
      title: 'Atom post',
      url: 'https://example.com/atom-post',
      author: 'bob',
      id: 'tag:example.com,2026:1',
    })
  })

  it('Lobsters 频道缓存 60 分钟，force 强制回源', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse([
        {
          short_id: 'abc',
          title: 'Story',
          url: 'https://example.com/post',
          score: 1,
          submitter_user: 'alice',
          created_at: '2026-11-04T10:00:00Z',
          comment_count: 2,
          comments_url: 'https://lobste.rs/s/abc',
        },
      ]),
    ) as unknown as typeof fetch

    const first = await fetchFeed(
      { source: 'lobsters', channel: 'hottest', limit: 5 },
      { fetchImpl, now: () => 1_000 },
    )
    expect(first.ok && first.value.cached).toBe(false)
    const second = await fetchFeed(
      { source: 'lobsters', channel: 'hottest', limit: 5 },
      { fetchImpl, now: () => 2_000 },
    )
    expect(second.ok && second.value.cached).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    const forced = await fetchFeed(
      { source: 'lobsters', channel: 'hottest', limit: 5, force: true },
      { fetchImpl, now: () => 3_000 },
    )
    expect(forced.ok && forced.value.cached).toBe(false)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('未知频道与网络错误返回明确错误', async () => {
    const bad = await fetchFeed({ source: 'lobsters', channel: 'top' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error.code).toBe('INVALID_ARGUMENT')

    const failing = await fetchFeed(
      { source: 'lobsters', channel: 'newest' },
      {
        fetchImpl: (async () => {
          throw new Error('offline')
        }) as unknown as typeof fetch,
      },
    )
    expect(failing.ok).toBe(false)
    if (!failing.ok) expect(failing.error.code).toBe('NETWORK_ERROR')
  })

  it('Lobsters 分页使用 /page/N.json 路径', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe('https://lobste.rs/newest/page/2.json')
      return jsonResponse([
        {
          short_id: 'page2',
          title: 'Page two',
          url: 'https://example.com/page2',
          score: 1,
          submitter_user: 'alice',
          created_at: '2026-11-04T10:00:00Z',
          comment_count: 0,
          comments_url: 'https://lobste.rs/s/page2',
        },
      ])
    }) as unknown as typeof fetch

    const result = await fetchFeed(
      { source: 'lobsters', channel: 'newest', limit: 30, page: 1 },
      { fetchImpl },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.page).toBe(1)
    expect(result.value.items[0]?.title).toBe('Page two')
  })

  it('RSS 频道按订阅地址抓取并解析', async () => {
    const fetchImpl = vi.fn(async () =>
      textResponse(
        `<rss version="2.0"><channel><item><title>Hello</title><link>https://example.com/hello</link></item></channel></rss>`,
      ),
    ) as unknown as typeof fetch
    const result = await fetchFeed(
      { source: 'rss', channel: 'sspai', limit: 5 },
      { fetchImpl },
    )
    expect(result.ok && result.value.items[0]?.title).toBe('Hello')
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://sspai.com/feed',
      expect.objectContaining({ signal: expect.anything() }),
    )
  })

  it('自定义订阅解码 URL、返回 feedTitle，并拦截内网地址', async () => {
    const feedUrl = 'https://example.com/custom.xml'
    const channel = `custom:${Buffer.from(feedUrl).toString('base64url')}`
    const xml = `<rss version="2.0"><channel><title>My Feed</title><item><title>Post</title><link>https://example.com/post</link></item></channel></rss>`
    const fetchImpl = vi.fn(async (target: string | URL | Request) => {
      expect(String(target)).toBe(feedUrl)
      return textResponse(xml)
    }) as unknown as typeof fetch

    const result = await fetchFeed({ source: 'rss', channel }, { fetchImpl })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.feedTitle).toBe('My Feed')
    expect(result.value.items[0]?.title).toBe('Post')

    const blockedChannel = `custom:${Buffer.from('http://127.0.0.1/feed.xml').toString('base64url')}`
    const blocked = await fetchFeed({ source: 'rss', channel: blockedChannel }, { fetchImpl })
    expect(blocked.ok).toBe(false)
  })

  it('自定义订阅重定向到内网时拒绝继续', async () => {
    const feedUrl = 'https://example.com/custom.xml'
    const channel = `custom:${Buffer.from(feedUrl).toString('base64url')}`
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 302,
      headers: { get: (name: string) => (name === 'location' ? 'http://127.0.0.1/feed.xml' : null) },
      text: async () => '',
    })) as unknown as typeof fetch

    const result = await fetchFeed({ source: 'rss', channel }, { fetchImpl })
    expect(result.ok).toBe(false)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('解析 RSS/Atom 频道标题', () => {
    expect(
      parseFeedTitle(`<rss version="2.0"><channel><title> RSS  Feed </title></channel></rss>`),
    ).toBe('RSS Feed')
    expect(
      parseFeedTitle(
        `<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Feed</title></feed>`,
      ),
    ).toBe('Atom Feed')
    expect(parseFeedTitle('<broken>')).toBeNull()
  })

  it('AI 前沿按频道抓取官方 RSS', async () => {
    const fetchImpl = vi.fn(async (target: string | URL | Request) => {
      expect(String(target)).toBe('https://claude.dev/rss.xml')
      return textResponse(
        `<rss version="2.0"><channel><title>claude.dev Blog</title><item><title>Claude Code review</title><link>https://claude.dev/blog/review/</link><pubDate>Thu, 15 Oct 2026 12:00:00 GMT</pubDate></item></channel></rss>`,
      )
    }) as unknown as typeof fetch

    const result = await fetchFeed(
      { source: 'ai', channel: 'claude', limit: 5 },
      { fetchImpl },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.items[0]).toMatchObject({
      source: 'ai',
      title: 'Claude Code review',
      domain: 'claude.dev',
    })
    expect(result.value.feedTitle).toBe('claude.dev Blog')
  })

  it('解析 RSS/Atom 的 rel=next 游标', () => {
    expect(
      parseFeedNextUrl(
        `<rss><channel><atom:link rel="next" href="/feed?page=2" /></channel></rss>`,
        'https://example.com/feed',
      ),
    ).toBe('https://example.com/feed?page=2')
    expect(
      parseFeedNextUrl(
        `<feed><link href="https://example.com/atom?page=2" rel="next"/></feed>`,
        'https://example.com/feed',
      ),
    ).toBe('https://example.com/atom?page=2')
    expect(parseFeedNextUrl('<rss><channel /></rss>', 'https://example.com/feed')).toBeNull()
  })

  it('通用 rel=next 分页：第 2 页沿用下一页地址', async () => {
    const feedUrl = 'https://example.com/feed.xml'
    const channel = `custom:${Buffer.from(feedUrl).toString('base64url')}`
    const fetchImpl = vi.fn(async (target: string | URL | Request) => {
      const url = String(target)
      if (url === feedUrl) {
        return textResponse(
          `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>Example</title><item><title>First</title><link>https://example.com/first</link></item><atom:link rel="next" href="https://example.com/feed.xml?page=2" /></channel></rss>`,
        )
      }
      if (url === 'https://example.com/feed.xml?page=2') {
        return textResponse(
          `<rss version="2.0"><channel><title>Example</title><item><title>Second</title><link>https://example.com/second</link></item></channel></rss>`,
        )
      }
      throw new Error(`unexpected ${url}`)
    }) as unknown as typeof fetch

    const first = await fetchFeed({ source: 'rss', channel, limit: 30 }, { fetchImpl })
    expect(first.ok && first.value.hasMore).toBe(true)
    const second = await fetchFeed(
      { source: 'rss', channel, limit: 30, page: 1 },
      { fetchImpl },
    )
    expect(second.ok && second.value.items[0]?.title).toBe('Second')
    expect(second.ok && second.value.hasMore).toBe(false)
  })

  it('Substack 归档接口分页：Import AI 第 2 页', async () => {
    const rssItems = Array.from({ length: 20 }, (_, index) => (
      `<item><title>Post ${index}</title><link>https://importai.substack.com/p/${index}</link></item>`
    )).join('')
    const fetchImpl = vi.fn(async (target: string | URL | Request) => {
      const url = String(target)
      if (url === 'https://importai.substack.com/feed') {
        return textResponse(
          `<rss version="2.0"><channel><title>Import AI</title>${rssItems}</channel></rss>`,
        )
      }
      expect(url).toContain('/api/v1/archive?sort=new&offset=20&limit=20')
      return jsonResponse([
        {
          title: 'Archive post',
          canonical_url: 'https://importai.substack.com/p/archive-post',
          post_date: '2026-11-01T10:00:00Z',
          publishedBylines: [{ name: 'Jack Clark' }],
        },
      ])
    }) as unknown as typeof fetch

    const first = await fetchFeed({ source: 'ai', channel: 'import-ai', limit: 30 }, { fetchImpl })
    expect(first.ok && first.value.hasMore).toBe(true)
    const second = await fetchFeed(
      { source: 'ai', channel: 'import-ai', limit: 30, page: 1 },
      { fetchImpl },
    )
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.value.items[0]).toMatchObject({
      title: 'Archive post',
      author: 'Jack Clark',
      source: 'ai',
    })
    expect(second.value.hasMore).toBe(false)
  })

  it('arXiv 分页传递 start 并返回页码', async () => {
    const fetchImpl = vi.fn(async () =>
      textResponse(`<?xml version="1.0"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <entry>
            <title>Page two</title>
            <link rel="alternate" href="http://arxiv.org/abs/2611.00031v1" />
            <id>http://arxiv.org/abs/2611.00031v1</id>
            <published>2026-11-04T08:00:00Z</published>
            <author><name>Bob</name></author>
          </entry>
        </feed>`),
    ) as unknown as typeof fetch

    const result = await fetchFeed(
      { source: 'arxiv', channel: 'cs-ai', limit: 30, page: 1 },
      { fetchImpl },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.page).toBe(1)
    expect(result.value.hasMore).toBe(false)
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('start=30'),
      expect.objectContaining({ signal: expect.anything() }),
    )
  })

  it('arXiv 按分类抓取 Atom 并标记 source', async () => {
    const fetchImpl = vi.fn(async () =>
      textResponse(`<?xml version="1.0"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <entry>
            <title>A  Very
              Long Title</title>
            <link rel="alternate" href="http://arxiv.org/abs/2611.00001v1" />
            <id>http://arxiv.org/abs/2611.00001v1</id>
            <published>2026-11-04T09:00:00Z</published>
            <author><name>Alice</name></author>
          </entry>
        </feed>`),
    ) as unknown as typeof fetch

    const result = await fetchFeed(
      { source: 'arxiv', channel: 'cs-lg', limit: 5 },
      { fetchImpl },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.items[0]).toMatchObject({
      source: 'arxiv',
      title: 'A Very Long Title',
      domain: 'arxiv.org',
      author: 'Alice',
    })
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('search_query=cat:cs.LG'),
      expect.objectContaining({ signal: expect.anything() }),
    )
  })

  it('DeepSeek 频道解析官方中文更新日志并优先指向新闻页或锚点', async () => {
    const html = `<!doctype html><html><body><div class="theme-doc-markdown markdown">
      <h1>更新日志</h1>
      <h2 id="时间-2026-11-13">时间: 2026-11-13<a href="#时间-2026-11-13">​</a></h2>
      <h3 id="发布全家桶应用-api">发布全家桶应用 API<a href="#发布全家桶应用-api">​</a></h3>
      <p>今天，我们把联网搜索与文件输入等能力开放给开发者。</p>
      <p>详情见 <a href="/zh-cn/news/news261113/">新闻</a>。</p>
      <h2 id="时间-2026-10-17">时间: 2026-10-17</h2>
      <h3 id="开放自研搜索-api">开放自研搜索 API</h3>
      <p>开放自研搜索接口。</p>
    </div></body></html>`
    const fetchImpl = vi.fn(async () => textResponse(html)) as unknown as typeof fetch

    const result = await fetchFeed({ source: 'ai', channel: 'deepseek', limit: 10 }, { fetchImpl })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.items).toHaveLength(2)
    expect(result.value.items[0]).toMatchObject({
      source: 'ai',
      title: '发布全家桶应用 API',
      author: 'DeepSeek',
      url: 'https://api-docs.deepseek.com/zh-cn/news/news261113/',
    })
    expect(result.value.items[0]?.text).toContain('联网搜索')
    expect(result.value.items[1]?.url).toContain('https://api-docs.deepseek.com/zh-cn/updates#')
  })

  it('GitHub 工程与 GitHub AI 频道使用官方 RSS 源', async () => {
    const fetchImpl = vi.fn(async () =>
      textResponse(`<?xml version="1.0"?>
        <rss version="2.0"><channel><title>The GitHub Blog</title>
          <item>
            <title>Scaling GitHub Engineering</title>
            <link>https://github.blog/engineering/scaling/</link>
            <pubDate>Tue, 02 Dec 2026 10:00:00 +0000</pubDate>
          </item>
        </channel></rss>`),
    ) as unknown as typeof fetch

    const eng = await fetchFeed({ source: 'rss', channel: 'github-engineering', limit: 5 }, { fetchImpl })
    expect(eng.ok).toBe(true)
    if (eng.ok) expect(eng.value.items[0]?.domain).toBe('github.blog')

    const ai = await fetchFeed({ source: 'ai', channel: 'github-ai', limit: 5 }, { fetchImpl })
    expect(ai.ok).toBe(true)
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://github.blog/engineering/feed/',
      expect.anything(),
    )
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://github.blog/ai-and-ml/feed/',
      expect.anything(),
    )
  })
})
