import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { classifyDroppedPath } from './file-service'

describe('classifyDroppedPath', () => {
  it('distinguishes files and directories and rejects missing paths cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'montree-drop-'))
    const file = join(dir, 'sample.md')
    writeFileSync(file, '# hello\n', 'utf8')
    try {
      expect(await classifyDroppedPath(file)).toEqual({
        ok: true,
        value: { path: file, kind: 'file' },
      })
      expect(await classifyDroppedPath(dir)).toEqual({
        ok: true,
        value: { path: dir, kind: 'directory' },
      })

      const empty = await classifyDroppedPath('   ')
      expect(empty.ok).toBe(false)
      if (!empty.ok) expect(empty.error.code).toBe('INVALID_ARGUMENT')

      const missing = await classifyDroppedPath(join(dir, 'does-not-exist.md'))
      expect(missing.ok).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
