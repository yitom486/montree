import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ userDataDir: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: () => mocks.userDataDir,
  },
}))

import {
  createResourceSlot,
  getResourceSlot,
  listResourceDownloads,
  listResourceSlots,
  removeResourceSlot,
  resolveDownloadDir,
  resolveUniqueSavePath,
  updateResourceSlot,
  updateResourceSlotLastVisitedUrl,
  upsertResourceDownload,
} from './resource-slot-store'

let baseDir = ''

beforeEach(() => {
  baseDir = mkdtempSync(join(tmpdir(), 'montree-resource-slot-store-'))
  mocks.userDataDir = baseDir
})

afterEach(() => {
  rmSync(baseDir, { recursive: true, force: true })
})

describe('resource-slot-store', () => {
  it('creates slots with immutable id and partition, and keeps them invariant when updating entryUrl', () => {
    const created = createResourceSlot(
      {
        name: '我的书源',
        entryUrl: 'example.org/books',
      },
      baseDir,
    )
    expect(created.ok).toBe(true)
    if (!created.ok) return

    const originalId = created.value.id
    const originalPartition = created.value.partition
    expect(originalPartition).toBe(`persist:resource-${originalId}`)
    expect(created.value.entryUrl).toBe('https://example.org/books')

    const updated = updateResourceSlot(
      {
        id: originalId,
        name: '新域名书源',
        entryUrl: 'https://mirror.example.net/search',
        proxyMode: 'custom',
        proxyUrl: 'socks5://127.0.0.1:7897',
      },
      baseDir,
    )
    expect(updated.ok).toBe(true)
    if (!updated.ok) return

    expect(updated.value.id).toBe(originalId)
    expect(updated.value.partition).toBe(originalPartition)
    expect(updated.value.name).toBe('新域名书源')
    expect(updated.value.entryUrl).toBe('https://mirror.example.net/search')
    expect(updated.value.proxyMode).toBe('custom')
    expect(updated.value.proxyUrl).toBe('socks5://127.0.0.1:7897')

    expect(getResourceSlot(originalId, baseDir)?.entryUrl).toBe('https://mirror.example.net/search')
  })

  it('rejects invalid URLs, empty names, and incomplete custom proxy or download directory', () => {
    expect(createResourceSlot({ name: '  ', entryUrl: 'https://arxiv.org' }, baseDir).ok).toBe(false)
    expect(createResourceSlot({ name: 'bad', entryUrl: 'javascript:alert(1)' }, baseDir).ok).toBe(false)
    expect(
      createResourceSlot(
        { name: 'bad-proxy', entryUrl: 'https://arxiv.org', proxyMode: 'custom', proxyUrl: 'ftp://x' },
        baseDir,
      ).ok,
    ).toBe(false)
    expect(
      createResourceSlot(
        { name: 'bad-dir', entryUrl: 'https://arxiv.org', downloadTarget: 'custom', customDownloadDir: '   ' },
        baseDir,
      ).ok,
    ).toBe(false)
  })

  it('persists and clears lastVisitedUrl and caps download history to 100 items', () => {
    const created = createResourceSlot({ name: 'arXiv', entryUrl: 'https://arxiv.org' }, baseDir)
    expect(created.ok).toBe(true)
    if (!created.ok) return

    const updatedUrl = updateResourceSlotLastVisitedUrl(created.value.id, 'https://arxiv.org/list/cs.AI/recent', baseDir)
    expect(updatedUrl?.lastVisitedUrl).toBe('https://arxiv.org/list/cs.AI/recent')

    const cleared = updateResourceSlot({ id: created.value.id, clearLastVisitedUrl: true }, baseDir)
    expect(cleared.ok).toBe(true)
    if (cleared.ok) expect(cleared.value.lastVisitedUrl).toBeUndefined()

    for (let i = 0; i < 105; i += 1) {
      upsertResourceDownload(
        {
          id: `dl-${i}`,
          slotId: created.value.id,
          slotName: 'arXiv',
          fileName: `paper-${i}.pdf`,
          savePath: join(baseDir, `paper-${i}.pdf`),
          url: `https://arxiv.org/pdf/${i}.pdf`,
          mimeType: 'application/pdf',
          receivedBytes: 100,
          totalBytes: 100,
          state: 'completed',
          supportedByMontree: true,
          startedAt: 1000 + i,
          completedAt: 2000 + i,
        },
        baseDir,
      )
    }

    const downloads = listResourceDownloads(baseDir)
    expect(downloads).toHaveLength(100)
    expect(downloads[0]?.id).toBe('dl-104')

    expect(removeResourceSlot(created.value.id, baseDir)?.id).toBe(created.value.id)
    expect(listResourceSlots(baseDir)).toHaveLength(0)
    expect(listResourceDownloads(baseDir)).toHaveLength(0)
  })

  it('resolves download directories and deduplicates colliding filenames cleanly', () => {
    const created = createResourceSlot(
      { name: 'Book', entryUrl: 'https://example.com', downloadTarget: 'workspace' },
      baseDir,
    )
    expect(created.ok).toBe(true)
    if (!created.ok) return

    expect(resolveDownloadDir(created.value, '/tmp/ws', baseDir)).toBe('/tmp/ws/Downloads')
    expect(resolveDownloadDir(created.value, null, baseDir)).toBe(join(baseDir, 'resource-downloads'))

    const dlDir = join(baseDir, 'dl')
    const p1 = resolveUniqueSavePath(dlDir, 'My Book (Z-Library).epub')
    expect(p1).toBe(join(dlDir, 'My Book.epub'))
    writeFileSync(p1, 'test', 'utf8')
    const p2 = resolveUniqueSavePath(dlDir, 'My Book (Z-Library).epub')
    expect(p2).toBe(join(dlDir, 'My Book (1).epub'))
    expect(existsSync(dlDir)).toBe(true)
  })
})
