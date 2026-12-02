export interface StoredCustomBackground {
  dataUrl: string
  name: string
}

export const MAX_CUSTOM_BACKGROUND_BYTES = 12 * 1024 * 1024
const DB_NAME = 'montree-ui-assets'
const STORE_NAME = 'backgrounds'
const RECORD_KEY = 'custom-bg'

let cachedRecord: StoredCustomBackground | null = null
const listeners = new Set<() => void>()

function emitChange(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function getCachedCustomBackground(): StoredCustomBackground | null {
  return cachedRecord
}

export function subscribeCustomBackground(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME)
        }
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

export async function loadCustomBackgroundImage(): Promise<StoredCustomBackground | null> {
  if (cachedRecord) return cachedRecord
  const db = await openDb()
  if (!db) return cachedRecord

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(RECORD_KEY)
      req.onsuccess = () => {
        const val = req.result as StoredCustomBackground | undefined
        if (val && typeof val.dataUrl === 'string' && val.dataUrl) {
          cachedRecord = val
          emitChange()
          resolve(val)
        } else {
          resolve(null)
        }
      }
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result) {
        resolve(reader.result)
      } else {
        reject(new Error('读取图片内容失败'))
      }
    }
    reader.onerror = () => reject(new Error('读取图片文件失败'))
    reader.readAsDataURL(file)
  })
}

export async function saveCustomBackgroundImage(file: File): Promise<StoredCustomBackground> {
  if (file.type && !file.type.startsWith('image/')) {
    throw new Error('请选择有效的图片文件（PNG / JPG / WebP / GIF / AVIF）')
  }
  if (file.size > MAX_CUSTOM_BACKGROUND_BYTES) {
    throw new Error('背景图片大小不能超过 12 MB')
  }

  const dataUrl = await readFileAsDataUrl(file)
  const record: StoredCustomBackground = {
    dataUrl,
    name: file.name || '自定义背景',
  }
  cachedRecord = record
  emitChange()

  const db = await openDb()
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        tx.objectStore(STORE_NAME).put(record, RECORD_KEY)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      } catch {
        resolve()
      }
    })
  }

  return record
}

export async function clearCustomBackgroundImage(): Promise<void> {
  cachedRecord = null
  emitChange()

  const db = await openDb()
  if (!db) return

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).delete(RECORD_KEY)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}
