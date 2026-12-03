import { describe, expect, it } from 'vitest'
import {
  isSupportedMontreeDocument,
  normalizeResourceHttpUrl,
  normalizeResourceProxyUrl,
  resourceSlotPartition,
  sanitizeResourceDownloadFilename,
  shouldRememberLastVisitedUrl,
} from '../../contracts/resource-slots'

describe('resource-slots contracts helpers', () => {
  it('builds deterministic persist partition per immutable slot id', () => {
    expect(resourceSlotPartition('abc123')).toBe('persist:resource-abc123')
  })

  it('normalizes valid http(s) URLs and rejects unsafe schemes', () => {
    expect(normalizeResourceHttpUrl('https://arxiv.org/list/cs.AI/recent')).toBe(
      'https://arxiv.org/list/cs.AI/recent',
    )
    expect(normalizeResourceHttpUrl('openlibrary.org')).toBe('https://openlibrary.org/')
    expect(normalizeResourceHttpUrl('http://127.0.0.1:4123/home')).toBe('http://127.0.0.1:4123/home')
    expect(normalizeResourceHttpUrl('')).toBeNull()
    expect(normalizeResourceHttpUrl('javascript:alert(1)')).toBeNull()
    expect(normalizeResourceHttpUrl('file:///etc/passwd')).toBeNull()
    expect(normalizeResourceHttpUrl('data:text/html,hi')).toBeNull()
  })

  it('validates proxy URLs for http(s) and socks4/5 only', () => {
    expect(normalizeResourceProxyUrl('socks5://127.0.0.1:7897')).toBe('socks5://127.0.0.1:7897')
    expect(normalizeResourceProxyUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080')
    expect(normalizeResourceProxyUrl('ftp://proxy.local')).toBeNull()
    expect(normalizeResourceProxyUrl('')).toBeNull()
  })

  it('detects supported Montree document formats case-insensitively', () => {
    expect(isSupportedMontreeDocument('book.EPUB')).toBe(true)
    expect(isSupportedMontreeDocument('paper.pdf')).toBe(true)
    expect(isSupportedMontreeDocument('novel.azw3')).toBe(true)
    expect(isSupportedMontreeDocument('notes.md')).toBe(true)
    expect(isSupportedMontreeDocument('archive.zip')).toBe(false)
    expect(isSupportedMontreeDocument('noext')).toBe(false)
  })

  it('sanitizes downloaded filenames and trims redundant Z-Library suffixes', () => {
    expect(sanitizeResourceDownloadFilename('Demo Book (Z-Library).epub')).toBe('Demo Book.epub')
    expect(sanitizeResourceDownloadFilename('%E4%B8%AD%E6%96%87%E4%B9%A6 (z-lib.org).pdf')).toBe(
      '中文书.pdf',
    )
    expect(sanitizeResourceDownloadFilename('../../evil:name?.md')).toBe('evil name.md')
    expect(sanitizeResourceDownloadFilename('')).toBe('download.bin')
  })

  it('only remembers valid non-error non-challenge URLs', () => {
    expect(shouldRememberLastVisitedUrl('https://example.com/books/1', 200)).toBe(true)
    expect(shouldRememberLastVisitedUrl('https://example.com/books/1', 302)).toBe(true)
    expect(shouldRememberLastVisitedUrl('https://example.com/books/1', 403)).toBe(false)
    expect(shouldRememberLastVisitedUrl('https://example.com/books/1', 502)).toBe(false)
    expect(shouldRememberLastVisitedUrl('chrome-error://chromewebdata/')).toBe(false)
    expect(shouldRememberLastVisitedUrl('https://example.com/cdn-cgi/challenge-platform/h/b', 200)).toBe(false)
    expect(shouldRememberLastVisitedUrl('https://example.com/auth/callback?code=123', 200)).toBe(false)
  })
})
