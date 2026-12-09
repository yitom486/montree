import { describe, expect, it } from 'vitest'
import type { WebDocBrowserSnapshot } from '../../../../contracts/web-doc'
import {
  buildWebDocBrowserSearchUnits,
  detectEmbeddedGoogleAuthBlocked,
  formatWebDocBrowserCurrentText,
  formatWebDocBrowserViewportText,
  isGoogleAccountsUrl,
  isTransientOAuthBounceUrl,
  resolveWebDocBrowserUnitByIndex,
  resolveWebDocBrowserUnits,
} from './web-doc-browser-snapshot'

function makeSnapshot(overrides: Partial<WebDocBrowserSnapshot> = {}): WebDocBrowserSnapshot {
  return {
    url: 'https://chatgpt.com/c/6b18f2a5-d09c-83ca-aaff-a036688298cf',
    title: '介绍RCS工具',
    text: '可以介绍一下rcs这个工具到底是什么呢请问\n\n## 一、RCS 到底解决了什么问题？\n\nRCS 是富通信服务。',
    viewportText: '## 一、RCS 到底解决了什么问题？\n\nRCS 是富通信服务。',
    selectionText: '',
    headings: [
      { label: '第 1 轮 · 用户：可以介绍一下rcs这个工具到底是什么呢请问', level: 1 },
      { label: '第 2 轮 · 助手：一、RCS 到底解决了什么问题？', level: 1 },
    ],
    sections: [
      {
        label: '第 1 轮 · 用户：可以介绍一下rcs这个工具到底是什么呢请问',
        level: 1,
        text: '可以介绍一下rcs这个工具到底是什么呢请问',
      },
      {
        label: '第 2 轮 · 助手：一、RCS 到底解决了什么问题？',
        level: 1,
        text: '## 一、RCS 到底解决了什么问题？\n\nRCS 是富通信服务。',
      },
    ],
    images: [],
    ...overrides,
  }
}

describe('web-doc-browser-snapshot', () => {
  it('formats current text with compact title/url/length/section metadata header', () => {
    const out = formatWebDocBrowserCurrentText(makeSnapshot(), 'https://chatgpt.com/c/fallback')
    expect(out).toContain('[原网页] 标题：介绍RCS工具 | URL：https://chatgpt.com/c/6b18f2a5-d09c-83ca-aaff-a036688298cf')
    expect(out).toContain('分节：2')
    expect(out).toContain('RCS 是富通信服务。')
  })

  it('formats viewport text honestly and bounds preview when viewport is empty', () => {
    const normal = formatWebDocBrowserViewportText(makeSnapshot(), 'https://chatgpt.com/c/fallback')
    expect(normal).toContain('[原网页·当前视口] 标题：介绍RCS工具')
    expect(normal).toContain('视口：')
    expect(normal).toContain('RCS 是富通信服务。')

    const longBody = '正文段落。'.repeat(2_000)
    const emptyVp = formatWebDocBrowserViewportText(
      makeSnapshot({ viewportText: '', text: longBody }),
      'https://chatgpt.com/c/fallback',
    )
    expect(emptyVp).toContain('[原网页·视口未命中可见块，返回正文开头预览]')
    expect(emptyVp).toContain('展示前 4000 字')
    expect(emptyVp.length).toBeLessThan(4_500)
  })

  it('resolves multi-section turns cleanly for toc, chapter read, and search', () => {
    const snap = makeSnapshot()
    const units = resolveWebDocBrowserUnits(snap.sections ?? [], snap.headings, snap.title, snap.url)
    expect(units).toHaveLength(2)
    expect(units[1]?.label).toContain('助手')

    const chapter = resolveWebDocBrowserUnitByIndex(snap, 1, snap.headings, snap.url)
    expect(chapter).not.toBeNull()
    expect(chapter?.flatIndex).toBe(1)
    expect(chapter?.text).toContain('[原网页·第 2/2 节]')
    expect(chapter?.text).toContain('RCS 是富通信服务。')
    expect(chapter?.text).not.toContain('可以介绍一下rcs这个工具到底是什么呢请问')

    const searchUnits = buildWebDocBrowserSearchUnits(snap, snap.url)
    expect(searchUnits).toHaveLength(2)
    expect(searchUnits[0]?.flatIndex).toBe(0)
    expect(searchUnits[1]?.flatIndex).toBe(1)
  })

  it('slices markdown heading sections on single-article pages', () => {
    const snap = makeSnapshot({
      sections: undefined,
      headings: [
        { label: '概览', level: 2, href: '#overview' },
        { label: '细节', level: 2, href: '#details' },
      ],
      text: '## 概览\n\n第一部分内容。\n\n## 细节\n\n第二部分内容。',
    })
    const sec0 = resolveWebDocBrowserUnitByIndex(snap, 0, snap.headings, snap.url)
    expect(sec0?.text).toContain('第一部分内容。')
    expect(sec0?.text).not.toContain('第二部分内容。')
    const sec1 = resolveWebDocBrowserUnitByIndex(snap, 1, snap.headings, snap.url)
    expect(sec1?.text).toContain('第二部分内容。')
    expect(sec1?.text).not.toContain('第一部分内容。')
  })

  it('detects Google embedded-browser sign-in rejection and resolves safe return target', () => {
    const rejectedUrl =
      'https://accounts.google.com/v3/signin/rejected?app_domain=https%3A%2F%2Fauth.openai.com&client_id=799'

    expect(isGoogleAccountsUrl(rejectedUrl)).toBe(true)
    expect(isGoogleAccountsUrl('https://chatgpt.com/c/123')).toBe(false)
    expect(isTransientOAuthBounceUrl('https://auth.openai.com/api/oauth/authorize?connection=google-oauth2')).toBe(true)
    expect(isTransientOAuthBounceUrl('https://auth.openai.com/log-in')).toBe(false)

    // Prefers last non-Google non-OAuth-bounce URL
    const withLast = detectEmbeddedGoogleAuthBlocked(rejectedUrl, 'https://auth.openai.com/log-in')
    expect(withLast).toEqual({
      returnUrl: 'https://auth.openai.com/log-in',
      externalUrl: 'https://auth.openai.com/log-in',
      siteHost: 'auth.openai.com',
    })

    // Skips transient OAuth bounce URL and falls back to app_domain
    const fallbackAppDomain = detectEmbeddedGoogleAuthBlocked(
      rejectedUrl,
      'https://auth.openai.com/api/oauth/authorize?connection=google-oauth2',
    )
    expect(fallbackAppDomain).toEqual({
      returnUrl: 'https://auth.openai.com/',
      externalUrl: 'https://auth.openai.com/',
      siteHost: 'auth.openai.com',
    })

    // Ignores non-rejected Google login pages and non-Google sites
    expect(detectEmbeddedGoogleAuthBlocked('https://accounts.google.com/v3/signin/identifier')).toBeNull()
    expect(detectEmbeddedGoogleAuthBlocked('https://chatgpt.com/c/123')).toBeNull()

    // Rejects unsafe app_domain schemes
    const unsafeScheme = detectEmbeddedGoogleAuthBlocked(
      'https://accounts.google.com/v3/signin/rejected?app_domain=javascript%3Aalert(1)',
      null,
    )
    expect(unsafeScheme?.returnUrl).toBeNull()
    expect(unsafeScheme?.siteHost).toBeNull()
  })
})
