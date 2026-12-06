import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** Persistent user-owned resources; separate from readonly packaged templates. */
export function montreeAgentResourceDir(homeDirectory = homedir()): string {
  return join(homeDirectory, '.montree')
}

const syncLocks = new Map<string, Promise<void>>()

function withDirLock(directory: string, task: () => Promise<void>): Promise<void> {
  const lockKey = process.platform === 'win32' ? directory.toLowerCase() : directory
  const previous = syncLocks.get(lockKey) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(task)
  const settled = next.finally(() => {
    if (syncLocks.get(lockKey) === settled) syncLocks.delete(lockKey)
  })
  syncLocks.set(lockKey, settled)
  return next
}

async function writeFileAtomically(target: string, bytes: Buffer): Promise<void> {
  const tempPath = join(dirname(target), `.${randomUUID()}.tmp`)
  try {
    await writeFile(tempPath, bytes)
    try {
      await rename(tempPath, target)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
        await writeFile(target, bytes)
      } else {
        throw error
      }
    }
  } finally {
    await rm(tempPath, { force: true }).catch(() => undefined)
  }
}

/**
 * Sync Montree-managed default rules (`AGENTS.md`) and built-in skills while preserving
 * user-added custom skills and refusing symlinks. Missing installed templates are ignored.
 */
export async function initializeAgentResources(templateDir: string, homeDirectory = homedir()): Promise<string> {
  const directory = montreeAgentResourceDir(homeDirectory)
  await withDirLock(directory, async () => {
    await mkdir(directory, { recursive: true })

    const syncManaged = async (source: string, target: string): Promise<void> => {
      let sourceStat
      try {
        sourceStat = await lstat(source)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
      if (sourceStat.isSymbolicLink()) throw new Error('Agent resource templates must not contain symlinks')

      let existing
      try {
        existing = await lstat(target)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      if (existing?.isSymbolicLink()) return

      if (sourceStat.isDirectory()) {
        if (existing && !existing.isDirectory()) return
        await mkdir(target, { recursive: true })
        for (const entry of await readdir(source)) {
          await syncManaged(join(source, entry), join(target, entry))
        }
        return
      }

      if (sourceStat.isFile()) {
        if (existing?.isDirectory()) return
        const sourceBytes = await readFile(source)
        if (existing) {
          const currentBytes = await readFile(target)
          if (currentBytes.equals(sourceBytes)) return
        }
        await writeFileAtomically(target, sourceBytes)
      }
    }

    await syncManaged(join(templateDir, 'AGENTS.md'), join(directory, 'AGENTS.md'))
    const skills = join(directory, 'skills')
    await mkdir(skills, { recursive: true })
    await syncManaged(join(templateDir, 'skills'), skills)
  })
  return directory
}
