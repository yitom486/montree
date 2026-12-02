import { AsyncLocalStorage } from 'node:async_hooks'

export interface MontreeSnapshotProgress {
  progress: number
  total?: number
  message?: string
}

export interface MontreeSnapshotCallOptions {
  signal?: AbortSignal
  onProgress?: (update: MontreeSnapshotProgress) => void
}

const snapshotCallStorage = new AsyncLocalStorage<MontreeSnapshotCallOptions>()

export function runWithSnapshotCallOptions<T>(options: MontreeSnapshotCallOptions, fn: () => T): T {
  return snapshotCallStorage.run(options, fn)
}

export function currentSnapshotCallOptions(): MontreeSnapshotCallOptions | undefined {
  return snapshotCallStorage.getStore()
}
