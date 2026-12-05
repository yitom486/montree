import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const JOB_TIMEOUT_MS = 10_000
const JOB_OUTPUT_LIMIT = 4 * 1024 * 1024
const ABANDONED_AGE_MS = 24 * 60 * 60 * 1000

type Job = {
  directory: string
  signal: AbortSignal
  execute: (program: string, args: string[], timeoutMs?: number) => Promise<{ stdout: string; stderr: string }>
}

async function execute(
  program: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  timeoutMs: number | undefined,
): Promise<{ stdout: string; stderr: string }> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let bytes = 0
    let failure: Error | undefined
    const stop = (error: Error) => {
      if (failure) return
      failure = error
      child.kill('SIGKILL')
    }
    const abort = () => stop(new Error('Weavon job canceled'))
    const timer = timeoutMs === undefined ? undefined
      : setTimeout(() => stop(new Error('Weavon step timed out')), timeoutMs)

    const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
      if (failure) return
      bytes += chunk.length
      if (bytes > JOB_OUTPUT_LIMIT) stop(new Error('Weavon output exceeded the size limit'))
      else chunks.push(chunk)
    }
    child.stdout.on('data', collect(stdout))
    child.stderr.on('data', collect(stderr))
    child.on('error', (error) => { failure ??= error })
    child.once('close', (code) => {
      if (timer) clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      // Do not let the job delete its workspace until the child and pipes close.
      if (failure || code !== 0) return reject(failure ?? new Error('Weavon command failed'))
      resolve({ stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') })
    })
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
}

/** One slot shared by future Weavon operations; there is no permanent worker or queue. */
export class WeavonRuntime {
  private root?: string
  private swept = false
  private active?: { controller: AbortController; done: Promise<unknown> }
  private closing = false

  constructor(private readonly timeoutMs = JOB_TIMEOUT_MS) {}

  configure(root: string): void {
    if (this.active || this.closing || this.root) return
    this.root = root
  }

  get stopping(): boolean {
    return this.closing
  }

  run<T>(work: (job: Job) => Promise<T>, owner?: AbortSignal): Promise<T | undefined> {
    if (this.closing || this.active || owner?.aborted) return Promise.resolve(undefined)
    const controller = new AbortController()
    const stop = () => controller.abort(owner?.reason)
    owner?.addEventListener('abort', stop, { once: true })
    const deadline = setTimeout(() => controller.abort(), this.timeoutMs)
    const job = this.perform(work, controller.signal)
      .then(result => controller.signal.aborted ? undefined : result)
      .finally(() => {
        clearTimeout(deadline)
        owner?.removeEventListener('abort', stop)
        this.active = undefined
      })
    this.active = { controller, done: job }
    return job
  }

  stop(): Promise<void> | undefined {
    this.closing = true
    const active = this.active
    if (!active) return
    active.controller.abort()
    return active.done.then(() => {}, () => {})
  }

  private async perform<T>(work: (job: Job) => Promise<T>, signal: AbortSignal): Promise<T | undefined> {
    let directory: string | undefined
    try {
      const root = this.root
      if (root) {
        await mkdir(root, { recursive: true, mode: 0o700 })
        if (!this.swept) {
          this.swept = true
          await this.sweep(root)
        }
      }
      signal.throwIfAborted()
      const cwd = await mkdtemp(root ? join(root, 'job-') : join(tmpdir(), 'montree-weavon-'))
      directory = cwd
      signal.throwIfAborted()
      const out = await work({
        directory: cwd,
        signal,
        execute: (program, args, timeoutMs) => execute(program, args, cwd, signal, timeoutMs),
      })
      if (!signal.aborted) return out
    } catch {
      // Callers retain their existing fallback after a failed or timed-out job.
    } finally {
      if (directory) {
        await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 75 }).catch(() => {})
      }
    }
  }

  private async sweep(root: string): Promise<void> {
    const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
    for (const entry of entries.filter(item => item.isDirectory() && /^job-[a-zA-Z0-9]{6}$/.test(item.name)).slice(0, 40)) {
      const path = join(root, entry.name)
      const info = await stat(path).catch(() => undefined)
      if (info && Date.now() - info.mtimeMs >= ABANDONED_AGE_MS) {
        await rm(path, { recursive: true, force: true }).catch(() => {})
      }
    }
  }
}

export const weavonRuntime = new WeavonRuntime()
