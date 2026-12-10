// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { resolveDefaultWebDocViewMode } from '../../contracts/web-doc'
import { useAppSettingsStore } from './app-settings-store'
import { openWebUrlInAppBrowser, useWebDocStore } from './web-doc-store'

describe('useWebDocStore', () => {
  beforeEach(() => {
    useWebDocStore.setState({ pageUrl: null, viewMode: 'reader', recentUrls: [] })
    useAppSettingsStore.setState({ webDocDefaultViewMode: 'auto' })
  })

  it('defaults to reader mode and supports switching to browser mode', () => {
    const opened = useWebDocStore.getState().openPage('https://example.com/post')
    expect(opened).toBe('https://example.com/post')
    expect(useWebDocStore.getState().viewMode).toBe('reader')

    useWebDocStore.getState().setViewMode('browser')
    expect(useWebDocStore.getState().viewMode).toBe('browser')
  })

  it('preserves browser mode when navigating with preserveViewMode or syncBrowserUrl', () => {
    useWebDocStore.getState().openPage('https://example.com/a')
    useWebDocStore.getState().setViewMode('browser')

    useWebDocStore.getState().syncBrowserUrl('https://example.com/b')
    expect(useWebDocStore.getState().pageUrl).toBe('https://example.com/b')
    expect(useWebDocStore.getState().viewMode).toBe('browser')

    useWebDocStore.getState().openPage('https://example.com/c', { preserveViewMode: true })
    expect(useWebDocStore.getState().pageUrl).toBe('https://example.com/c')
    expect(useWebDocStore.getState().viewMode).toBe('browser')

    // 默认新打开文章回到精读模式
    useWebDocStore.getState().openPage('https://example.com/d')
    expect(useWebDocStore.getState().viewMode).toBe('reader')
  })

  it('resets viewMode to reader when closing web doc page', () => {
    useWebDocStore.getState().openPage('https://example.com/a')
    useWebDocStore.getState().setViewMode('browser')
    useWebDocStore.getState().closePage()
    expect(useWebDocStore.getState().pageUrl).toBeNull()
    expect(useWebDocStore.getState().viewMode).toBe('reader')
  })

  it('excludes OAuth/challenge URLs from recentUrls and strips sensitive query params', () => {
    useWebDocStore.getState().openPage('https://chatgpt.com/')
    useWebDocStore.getState().setViewMode('browser')

    useWebDocStore.getState().syncBrowserUrl('https://accounts.google.co.jp/accounts/SetSID?ssdc=1')
    useWebDocStore.getState().syncBrowserUrl('https://accounts.google.com/v3/signin/challenge/dp?TL=abc')
    useWebDocStore.getState().syncBrowserUrl('https://chatgpt.com/auth/login')
    useWebDocStore.getState().syncBrowserUrl('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b')

    expect(useWebDocStore.getState().pageUrl).toBe('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b')
    expect(useWebDocStore.getState().recentUrls).toEqual(['https://chatgpt.com/'])

    useWebDocStore.getState().syncBrowserUrl('https://chatgpt.com/c/8b1112e2-8c84?code=secret123&state=xyz&model=gpt5')
    expect(useWebDocStore.getState().recentUrls[0]).toBe('https://chatgpt.com/c/8b1112e2-8c84?model=gpt5')

    useWebDocStore.getState().openPage('https://news.ycombinator.com/item?id=12345')
    expect(useWebDocStore.getState().recentUrls[0]).toBe('https://news.ycombinator.com/item?id=12345')
  })

  it('cleans legacy dirty OAuth entries when rehydrating persisted state', async () => {
    localStorage.setItem(
      'montree-web-doc',
      JSON.stringify({
        state: {
          recentUrls: [
            'https://accounts.google.co.jp/accounts/SetSID?foo=1',
            'https://accounts.google.com/v3/signin/challenge/pwd',
            'https://chatgpt.com/c/8b1112e2?token=leak&tab=1',
            'https://chatgpt.com/c/8b1112e2?tab=1',
          ],
        },
        version: 0,
      }),
    )
    await useWebDocStore.persist.rehydrate()
    expect(useWebDocStore.getState().recentUrls).toEqual([
      'https://chatgpt.com/c/8b1112e2?tab=1',
    ])
  })

  it('opens http(s) links directly in browser mode via openWebUrlInAppBrowser and rejects non-http protocols', () => {
    expect(openWebUrlInAppBrowser('file:///etc/hosts')).toBe(false)
    expect(openWebUrlInAppBrowser('javascript:alert(1)')).toBe(false)
    expect(useWebDocStore.getState().pageUrl).toBeNull()

    expect(openWebUrlInAppBrowser('http://localhost:5173/docs')).toBe(true)
    expect(useWebDocStore.getState().pageUrl).toBe('http://localhost:5173/docs')
    expect(useWebDocStore.getState().viewMode).toBe('browser')
  })

  it('routes interactive web apps and bare root homepages to browser mode by default while keeping article subpaths in reader mode', () => {
    expect(resolveDefaultWebDocViewMode('https://chatgpt.com/')).toBe('browser')
    expect(resolveDefaultWebDocViewMode('https://chatgpt.com/c/6b1a6d23')).toBe('browser')
    expect(resolveDefaultWebDocViewMode('https://claude.ai/chat/123')).toBe('browser')
    expect(resolveDefaultWebDocViewMode('https://gemini.google.com/app')).toBe('browser')
    expect(resolveDefaultWebDocViewMode('https://www.youtube.com/watch?v=abc')).toBe('browser')
    expect(resolveDefaultWebDocViewMode('http://localhost:5173/')).toBe('browser')
    expect(resolveDefaultWebDocViewMode('https://news.ycombinator.com/')).toBe('browser')

    // 文章、文档与带路径的本地调试页面继续默认纯净阅读模式
    expect(resolveDefaultWebDocViewMode('http://localhost:5173/protected')).toBe('reader')
    expect(resolveDefaultWebDocViewMode('https://react.dev/learn/describing-the-ui')).toBe('reader')
    expect(resolveDefaultWebDocViewMode('https://news.ycombinator.com/item?id=12345')).toBe('reader')
    expect(resolveDefaultWebDocViewMode('https://supabase.com/docs/guides/auth')).toBe('reader')

    useWebDocStore.getState().openPage('https://chatgpt.com/c/demo')
    expect(useWebDocStore.getState().viewMode).toBe('browser')

    useWebDocStore.getState().openPage('https://example.com/article')
    expect(useWebDocStore.getState().viewMode).toBe('reader')

    // 显式 initialViewMode 优先于自动路由
    useWebDocStore.getState().openPage('https://chatgpt.com/c/demo', { initialViewMode: 'reader' })
    expect(useWebDocStore.getState().viewMode).toBe('reader')

    // 用户偏好可覆盖自动策略
    useAppSettingsStore.getState().setWebDocDefaultViewMode('browser')
    useWebDocStore.getState().openPage('https://example.com/article')
    expect(useWebDocStore.getState().viewMode).toBe('browser')

    useAppSettingsStore.getState().setWebDocDefaultViewMode('reader')
    useWebDocStore.getState().openPage('https://chatgpt.com/')
    expect(useWebDocStore.getState().viewMode).toBe('reader')
  })
})
