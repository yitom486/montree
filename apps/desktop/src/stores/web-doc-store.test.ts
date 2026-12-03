// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { useWebDocStore } from './web-doc-store'

describe('useWebDocStore', () => {
  beforeEach(() => {
    useWebDocStore.setState({ pageUrl: null, viewMode: 'reader', recentUrls: [] })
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
})
