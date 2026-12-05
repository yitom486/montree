import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WeavonRuntime } from './weavon-runtime'

const hold = 'require("node:fs").writeFileSync("pid", String(process.pid)); setInterval(() => {}, 1000)'

describe('Weavon job lifecycle', () => {
  let root: string

  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'test-weavon-')) })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  function runtime(timeout?: number): WeavonRuntime {
    const model = new WeavonRuntime(timeout)
    model.configure(root)
    return model
  }

  async function runningPid(): Promise<number> {
    return vi.waitFor(async () => {
      const dir = (await readdir(root)).find(name => name.startsWith('job-'))
      if (!dir) throw new Error('job directory not ready')
      const pid = Number(await readFile(join(root, dir, 'pid'), 'utf8'))
      expect(pid).toBeGreaterThan(0)
      return pid
    })
  }

  it('runs at most one child job and does not queue a busy request', async () => {
    const model = runtime()
    const owner = new AbortController()
    const request = model.run(job => job.execute(process.execPath, ['-e', hold]), owner.signal)
    const pid = await runningPid()
    const duplicate = vi.fn()
    await expect(model.run(duplicate)).resolves.toBeUndefined()
    expect(duplicate).not.toHaveBeenCalled()
    owner.abort()
    await expect(request).resolves.toBeUndefined()
    expect(() => process.kill(pid, 0)).toThrow()
    expect(await readdir(root)).toEqual([])
    await expect(model.run(async ({ directory }) => {
      await writeFile(join(directory, 'sample'), 'ok')
      return 'available again'
    })).resolves.toBe('available again')
    expect(await readdir(root)).toEqual([])
  })

  it('terminates a running child on shutdown, drains cleanup, and denies new jobs', async () => {
    const model = runtime()
    const request = model.run(job => job.execute(process.execPath, ['-e', hold]))
    const pid = await runningPid()
    await model.stop()
    await expect(request).resolves.toBeUndefined()
    expect(model.stopping).toBe(true)
    expect(() => process.kill(pid, 0)).toThrow()
    expect(await readdir(root)).toEqual([])
    const later = vi.fn()
    await expect(model.run(later)).resolves.toBeUndefined()
    expect(later).not.toHaveBeenCalled()
  })

  it('enforces the job deadline even when a command has no individual timeout', async () => {
    const model = runtime(250)
    await expect(model.run(job => job.execute(process.execPath, ['-e', hold]))).resolves.toBeUndefined()
    expect(await readdir(root)).toEqual([])
  })

  it('terminates oversized subprocess output and recycles its slot', async () => {
    const model = runtime()
    const command = 'process.stdout.write(Buffer.alloc(5 * 1024 * 1024)); setInterval(() => {}, 1000)'
    await expect(model.run(job => job.execute(process.execPath, ['-e', command]))).resolves.toBeUndefined()
    expect(await readdir(root)).toEqual([])
    await expect(model.run(async () => true)).resolves.toBe(true)
  })

  it('cleans abandoned app-owned jobs lazily without deleting recent or unrelated data', async () => {
    const stale = join(root, 'job-AAAAAA')
    const recent = join(root, 'job-BBBBBB')
    const unrelated = join(root, 'other-service')
    await Promise.all([mkdir(stale), mkdir(recent), mkdir(unrelated)])
    const twoDaysAgo = new Date(Date.now() - 172_800_000)
    await Promise.all([utimes(stale, twoDaysAgo, twoDaysAgo), utimes(unrelated, twoDaysAgo, twoDaysAgo)])
    const model = runtime()
    await expect(model.run(async () => 42)).resolves.toBe(42)
    expect((await readdir(root)).sort()).toEqual(['job-BBBBBB', 'other-service'])
  })
})
