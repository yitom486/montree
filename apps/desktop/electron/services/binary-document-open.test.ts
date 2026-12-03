import { closeSync, ftruncateSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BINARY_DOCUMENT_CONFIRM_BYTES,
  BINARY_DOCUMENT_MAX_BYTES,
  assessBinaryDocumentSize,
  binaryDocumentConfirmMessage,
  binaryDocumentTooLargeMessage,
  formatBinarySize,
  planBinaryDocumentOpen,
} from '../../contracts/binary-document-open'
import { documentHash } from './binary-document-service'
import { readBinaryFileByPath, statBinaryFileByPath } from './binary-document-open'

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'montree-binary-open-'))
}

function writeSized(path: string, size: number, fill = 0x41): void {
  const fd = openSync(path, 'w')
  try {
    ftruncateSync(fd, size)
    if (size > 0 && size <= 8 * 1024 * 1024) {
      writeFileSync(path, Buffer.alloc(size, fill))
    }
  } finally {
    closeSync(fd)
  }
}

describe('assessBinaryDocumentSize / planBinaryDocumentOpen', () => {
  it('keeps ordinary files under the confirm threshold', () => {
    expect(assessBinaryDocumentSize(12 * 1024 * 1024)).toBe('ok')
    expect(assessBinaryDocumentSize(BINARY_DOCUMENT_CONFIRM_BYTES)).toBe('ok')
  })

  it('asks for confirmation above 100 MiB and below the hard limit', () => {
    expect(assessBinaryDocumentSize(BINARY_DOCUMENT_CONFIRM_BYTES + 1)).toBe('confirm')
    expect(assessBinaryDocumentSize(BINARY_DOCUMENT_MAX_BYTES)).toBe('confirm')
  })

  it('rejects sizes above the hard limit', () => {
    expect(assessBinaryDocumentSize(BINARY_DOCUMENT_MAX_BYTES + 1)).toBe('too-large')
    expect(assessBinaryDocumentSize(Number.NaN)).toBe('too-large')
  })

  it('plans confirm, then read after the user confirms, and rejects oversize', () => {
    const confirmStat = {
      ok: true as const,
      value: {
        filePath: '/tmp/large.pdf',
        size: BINARY_DOCUMENT_CONFIRM_BYTES + 1,
        verdict: 'confirm' as const,
      },
    }
    expect(planBinaryDocumentOpen(confirmStat)).toEqual({
      kind: 'confirm',
      size: BINARY_DOCUMENT_CONFIRM_BYTES + 1,
    })
    expect(planBinaryDocumentOpen(confirmStat, true)).toEqual({
      kind: 'read',
      size: BINARY_DOCUMENT_CONFIRM_BYTES + 1,
    })

    const oversize = planBinaryDocumentOpen({
      ok: true,
      value: {
        filePath: '/tmp/huge.pdf',
        size: BINARY_DOCUMENT_MAX_BYTES + 1,
        verdict: 'too-large',
      },
    })
    expect(oversize).toEqual({
      kind: 'error',
      error: {
        code: 'LIMIT_EXCEEDED',
        message: binaryDocumentTooLargeMessage(BINARY_DOCUMENT_MAX_BYTES + 1),
      },
    })
  })

  it('formats sizes in KiB / MiB for prompts', () => {
    expect(formatBinarySize(512 * 1024 * 1024)).toBe('512 MiB')
    expect(binaryDocumentConfirmMessage(150 * 1024 * 1024)).toContain('150 MiB')
  })
})

describe('statBinaryFileByPath / readBinaryFileByPath', () => {
  it('stats a small pdf, reports progress, and returns the full buffer with a hash', async () => {
    const dir = tempDir()
    const file = join(dir, 'paper.pdf')
    const payload = Buffer.alloc(2.5 * 1024 * 1024, 0x25)
    writeFileSync(file, payload)
    try {
      const info = await statBinaryFileByPath(file)
      expect(info).toEqual({
        ok: true,
        value: { filePath: file, size: payload.length, verdict: 'ok' },
      })

      const events: Array<{ bytesRead: number; totalBytes: number }> = []
      const result = await readBinaryFileByPath(file, {
        onProgress: (progress) => events.push({ bytesRead: progress.bytesRead, totalBytes: progress.totalBytes }),
      })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.value.filePath).toBe(file)
      expect(Buffer.from(result.value.data)).toEqual(payload)
      expect(result.value.hash).toBe(documentHash(payload))
      expect(events.length).toBeGreaterThanOrEqual(2)
      expect(events[0]).toEqual({ bytesRead: 0, totalBytes: payload.length })
      expect(events.at(-1)).toEqual({ bytesRead: payload.length, totalBytes: payload.length })
      expect(events.every((event, index) => index === 0 || event.bytesRead >= events[index - 1]!.bytesRead)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)

  it('rejects an oversize sparse file after stat and never reads it', async () => {
    const dir = tempDir()
    const file = join(dir, 'huge.pdf')
    writeSized(file, BINARY_DOCUMENT_MAX_BYTES + 1)
    try {
      const info = await statBinaryFileByPath(file)
      expect(info.ok).toBe(true)
      if (info.ok) expect(info.value.verdict).toBe('too-large')

      const events: number[] = []
      const result = await readBinaryFileByPath(file, {
        onProgress: () => events.push(1),
      })
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.code).toBe('LIMIT_EXCEEDED')
        expect(result.error.message).toContain('512 MiB')
      }
      expect(events).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('marks files just over 100 MiB as needing confirmation but still readable', async () => {
    const dir = tempDir()
    const file = join(dir, 'slides.pptx')
    writeSized(file, BINARY_DOCUMENT_CONFIRM_BYTES + 1)
    try {
      const info = await statBinaryFileByPath(file)
      expect(info.ok).toBe(true)
      if (info.ok) {
        expect(info.value.verdict).toBe('confirm')
        expect(info.value.size).toBe(BINARY_DOCUMENT_CONFIRM_BYTES + 1)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('returns a clear, retryable error for empty, missing and unsupported files', async () => {
    const dir = tempDir()
    const empty = join(dir, 'empty.pdf')
    const missing = join(dir, 'gone.pdf')
    const text = join(dir, 'note.md')
    writeFileSync(empty, '')
    writeFileSync(text, '# hi\n')
    try {
      const emptyResult = await readBinaryFileByPath(empty)
      expect(emptyResult.ok).toBe(false)
      if (!emptyResult.ok) {
        expect(emptyResult.error.code).toBe('FILE_READ_ERROR')
        expect(emptyResult.error.message).toContain('为空')
      }

      const missingResult = await readBinaryFileByPath(missing)
      expect(missingResult.ok).toBe(false)
      if (!missingResult.ok) expect(missingResult.error.code).toBe('FILE_NOT_FOUND')

      const textResult = await statBinaryFileByPath(text)
      expect(textResult.ok).toBe(false)
      if (!textResult.ok) expect(textResult.error.code).toBe('UNSUPPORTED_FORMAT')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('can retry a previously missing file after it appears', async () => {
    const dir = tempDir()
    const file = join(dir, 'late.docx')
    try {
      const first = await readBinaryFileByPath(file)
      expect(first.ok).toBe(false)
      if (!first.ok) expect(first.error.code).toBe('FILE_NOT_FOUND')

      writeFileSync(file, Buffer.from('PK\x03\x04hello-office'))
      const second = await readBinaryFileByPath(file)
      expect(second.ok).toBe(true)
      if (second.ok) expect(Buffer.from(second.value.data).subarray(0, 4).toString('binary')).toBe('PK\x03\x04')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
