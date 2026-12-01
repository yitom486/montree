import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { acpReadTextFile, acpWriteTextFile, assertPathInsideWorkspace } from './acp-fs'

describe('assertPathInsideWorkspace', () => {
  it('allows paths under workspace', () => {
    const root = process.platform === 'win32' ? 'D:\\book' : '/tmp/book'
    const child = process.platform === 'win32' ? 'D:\\book\\a.md' : '/tmp/book/a.md'
    expect(assertPathInsideWorkspace(child, root)).toContain('a.md')
  })

  it('rejects paths outside workspace', () => {
    const root = process.platform === 'win32' ? 'D:\\book' : '/tmp/book'
    const outside = process.platform === 'win32' ? 'D:\\other\\x.md' : '/tmp/other/x.md'
    expect(() => assertPathInsideWorkspace(outside, root)).toThrow(/工作区/)
  })
})

describe('ACP workspace file I/O', () => {
  let fixture: string
  let workspaceRoot: string
  let outside: string

  beforeEach(async () => {
    fixture = await mkdtemp(join(tmpdir(), 'montree-acp-fs-'))
    workspaceRoot = join(fixture, 'workspace')
    outside = join(fixture, 'outside')
    await Promise.all([mkdir(workspaceRoot), mkdir(outside)])
  })

  afterEach(async () => {
    await rm(fixture, { recursive: true, force: true })
  })

  it('rejects external directory links for reads and existing or new writes', async () => {
    const link = join(workspaceRoot, 'link')
    await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    const path = join(link, 'notes.md')
    await writeFile(join(outside, 'notes.md'), 'private')
    await expect(acpReadTextFile({ workspaceRoot, path })).rejects.toThrow(/工作区边界/)
    await expect(acpWriteTextFile({ workspaceRoot, path, content: 'overwrite' })).rejects.toThrow(/工作区边界/)
    await expect(acpWriteTextFile({
      workspaceRoot, path: join(link, 'new', 'notes.md'), content: 'new',
    })).rejects.toThrow(/工作区边界/)
    expect(await readFile(join(outside, 'notes.md'), 'utf8')).toBe('private')
  })

  it('rejects a dangling directory link on writes', async () => {
    const link = join(workspaceRoot, 'dangling')
    await symlink(join(outside, 'missing'), link, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(acpWriteTextFile({
      workspaceRoot, path: join(link, 'notes.md'), content: 'new',
    })).rejects.toThrow(/悬空符号链接/)
  })

  it.each(['.epub', '.mobi', '.azw', '.azw3', '.PDF'])('blocks text reads of %s with Montree guidance', async (extension) => {
    const path = join(workspaceRoot, `book${extension}`)
    await expect(acpReadTextFile({ workspaceRoot, path })).rejects.toThrow(/Montree 拒绝按文本读取电子书\/PDF/)
  })

  it.skipIf(process.platform === 'win32')('blocks a text alias to a binary document', async () => {
    const book = join(workspaceRoot, 'book.epub')
    const path = join(workspaceRoot, 'notes.md')
    await writeFile(book, 'fixture')
    await symlink(book, path)
    await expect(acpReadTextFile({ workspaceRoot, path })).rejects.toThrow(/Montree 拒绝按文本读取电子书\/PDF/)
  })

  it('writes nested text files and reads line ranges', async () => {
    const path = join(workspaceRoot, 'new', 'notes.md')
    await expect(acpWriteTextFile({ workspaceRoot, path, content: 'a\n中文\nc' })).resolves.toEqual({})
    await expect(acpReadTextFile({ workspaceRoot, path, line: 2, limit: 1 })).resolves.toEqual({ content: '中文' })
  })

  it('truncates large files at a complete UTF-8 character', async () => {
    const path = join(workspaceRoot, 'large.md')
    const prefix = 'a'.repeat(2 * 1024 * 1024 - 1)
    await writeFile(path, prefix + '中')
    const { content } = await acpReadTextFile({ workspaceRoot, path })
    expect(content.slice(prefix.length)).toBe('\n\n…[截断：文件过大]…')
  })
})
