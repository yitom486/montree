import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { app } from 'electron'
import { err, ok, type AppError, type Result } from '@montree/contracts'
import {
  normalizeResourceHttpUrl,
  normalizeResourceProxyUrl,
  resourceSlotPartition,
  sanitizeResourceDownloadFilename,
  type ResourceDownloadItem,
  type ResourceDownloadTarget,
  type ResourceProxyMode,
  type ResourceSlot,
  type ResourceSlotCreatePayload,
  type ResourceSlotUpdatePayload,
} from '../../../contracts/resource-slots'

const STORE_VERSION = 1
const MAX_DOWNLOAD_HISTORY = 100

interface PersistedResourceSlotStore {
  version: number
  slots: ResourceSlot[]
  downloads: ResourceDownloadItem[]
}

function defaultBaseDir(): string {
  return app.getPath('userData')
}

function storeFilePath(baseDir: string): string {
  return join(baseDir, 'resource-slots', 'slots.json')
}

function readStore(baseDir: string): PersistedResourceSlotStore {
  const filePath = storeFilePath(baseDir)
  if (!existsSync(filePath)) {
    return { version: STORE_VERSION, slots: [], downloads: [] }
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<PersistedResourceSlotStore> | null
    if (!parsed || typeof parsed !== 'object') {
      return { version: STORE_VERSION, slots: [], downloads: [] }
    }
    const slots = Array.isArray(parsed.slots) ? parsed.slots.filter(isValidSlotRecord) : []
    const downloads = Array.isArray(parsed.downloads)
      ? parsed.downloads.filter((item): item is ResourceDownloadItem => Boolean(item && typeof item.id === 'string' && typeof item.savePath === 'string'))
      : []
    return {
      version: STORE_VERSION,
      slots,
      downloads: downloads.slice(0, MAX_DOWNLOAD_HISTORY),
    }
  } catch {
    return { version: STORE_VERSION, slots: [], downloads: [] }
  }
}

function isValidSlotRecord(candidate: unknown): candidate is ResourceSlot {
  if (!candidate || typeof candidate !== 'object') return false
  const rec = candidate as Record<string, unknown>
  return (
    typeof rec.id === 'string' &&
    rec.id.trim().length > 0 &&
    typeof rec.name === 'string' &&
    typeof rec.entryUrl === 'string' &&
    typeof rec.partition === 'string'
  )
}

function writeStore(baseDir: string, data: PersistedResourceSlotStore): void {
  const filePath = storeFilePath(baseDir)
  mkdirSync(join(baseDir, 'resource-slots'), { recursive: true })
  const tmpPath = `${filePath}.tmp`
  writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8')
  renameSync(tmpPath, filePath)
}

function validateProxyConfig(
  proxyMode: ResourceProxyMode,
  proxyUrlRaw?: string,
): Result<string | undefined, AppError> {
  if (proxyMode !== 'custom') {
    const trimmed = proxyUrlRaw?.trim()
    return ok(trimmed ? normalizeResourceProxyUrl(trimmed) ?? undefined : undefined)
  }
  const normalized = normalizeResourceProxyUrl(proxyUrlRaw ?? '')
  if (!normalized) {
    return err({
      code: 'INVALID_ARGUMENT',
      message: '自定义代理地址无效，请使用 http(s):// 或 socks5:// 格式',
    })
  }
  return ok(normalized)
}

function validateDownloadConfig(
  downloadTarget: ResourceDownloadTarget,
  customDownloadDirRaw?: string,
): Result<string | undefined, AppError> {
  const trimmed = customDownloadDirRaw?.trim() || undefined
  if (downloadTarget === 'custom' && !trimmed) {
    return err({
      code: 'INVALID_ARGUMENT',
      message: '选择自定义下载位置时，请先指定保存目录',
    })
  }
  return ok(trimmed)
}

export function listResourceSlots(baseDir = defaultBaseDir()): ResourceSlot[] {
  return readStore(baseDir).slots
}

export function getResourceSlot(id: string, baseDir = defaultBaseDir()): ResourceSlot | null {
  return readStore(baseDir).slots.find((slot) => slot.id === id) ?? null
}

export function createResourceSlot(
  payload: ResourceSlotCreatePayload,
  baseDir = defaultBaseDir(),
): Result<ResourceSlot, AppError> {
  const name = payload.name.trim()
  if (!name) {
    return err({ code: 'INVALID_ARGUMENT', message: '请输入资源名称' })
  }
  const entryUrl = normalizeResourceHttpUrl(payload.entryUrl)
  if (!entryUrl) {
    return err({ code: 'INVALID_ARGUMENT', message: '入口地址无效，请输入有效的 http(s) 网址' })
  }

  const proxyMode: ResourceProxyMode = payload.proxyMode ?? 'system'
  const proxyResult = validateProxyConfig(proxyMode, payload.proxyUrl)
  if (!proxyResult.ok) return proxyResult

  const downloadTarget: ResourceDownloadTarget = payload.downloadTarget ?? 'workspace'
  const downloadDirResult = validateDownloadConfig(downloadTarget, payload.customDownloadDir)
  if (!downloadDirResult.ok) return downloadDirResult

  const id = randomUUID().replace(/-/g, '').slice(0, 12)
  const now = Date.now()
  const slot: ResourceSlot = {
    id,
    name,
    entryUrl,
    partition: resourceSlotPartition(id),
    rememberLastUrl: payload.rememberLastUrl ?? true,
    proxyMode,
    ...(proxyResult.value ? { proxyUrl: proxyResult.value } : {}),
    downloadTarget,
    ...(downloadDirResult.value ? { customDownloadDir: downloadDirResult.value } : {}),
    createdAt: now,
    updatedAt: now,
  }

  const data = readStore(baseDir)
  data.slots.unshift(slot)
  writeStore(baseDir, data)
  return ok(slot)
}

/**
 * 更新槽位配置：严格锁定 `id` 与 `partition` 永不变更，只允许改动入口地址、名称、代理和下载偏好。
 */
export function updateResourceSlot(
  payload: ResourceSlotUpdatePayload,
  baseDir = defaultBaseDir(),
): Result<ResourceSlot, AppError> {
  const data = readStore(baseDir)
  const index = data.slots.findIndex((slot) => slot.id === payload.id)
  if (index < 0) {
    return err({ code: 'FILE_NOT_FOUND', message: '未找到指定外部资源槽位' })
  }

  const prev = data.slots[index]!
  const nextName = payload.name !== undefined ? payload.name.trim() : prev.name
  if (!nextName) {
    return err({ code: 'INVALID_ARGUMENT', message: '资源名称不能为空' })
  }

  let nextEntryUrl = prev.entryUrl
  if (payload.entryUrl !== undefined) {
    const normalized = normalizeResourceHttpUrl(payload.entryUrl)
    if (!normalized) {
      return err({ code: 'INVALID_ARGUMENT', message: '入口地址无效，请输入有效的 http(s) 网址' })
    }
    nextEntryUrl = normalized
  }

  const nextProxyMode = payload.proxyMode ?? prev.proxyMode
  const rawProxyUrl = payload.proxyUrl !== undefined ? payload.proxyUrl : prev.proxyUrl
  const proxyResult = validateProxyConfig(nextProxyMode, rawProxyUrl)
  if (!proxyResult.ok) return proxyResult

  const nextDownloadTarget = payload.downloadTarget ?? prev.downloadTarget
  const rawCustomDir =
    payload.customDownloadDir !== undefined ? payload.customDownloadDir : prev.customDownloadDir
  const downloadDirResult = validateDownloadConfig(nextDownloadTarget, rawCustomDir)
  if (!downloadDirResult.ok) return downloadDirResult

  const next: ResourceSlot = {
    id: prev.id,
    partition: prev.partition,
    createdAt: prev.createdAt,
    name: nextName,
    entryUrl: nextEntryUrl,
    rememberLastUrl: payload.rememberLastUrl ?? prev.rememberLastUrl,
    proxyMode: nextProxyMode,
    ...(proxyResult.value ? { proxyUrl: proxyResult.value } : {}),
    downloadTarget: nextDownloadTarget,
    ...(downloadDirResult.value ? { customDownloadDir: downloadDirResult.value } : {}),
    ...(!payload.clearLastVisitedUrl && prev.lastVisitedUrl
      ? { lastVisitedUrl: prev.lastVisitedUrl }
      : {}),
    updatedAt: Date.now(),
  }

  data.slots[index] = next
  writeStore(baseDir, data)
  return ok(next)
}

export function updateResourceSlotLastVisitedUrl(
  id: string,
  lastVisitedUrl: string | undefined,
  baseDir = defaultBaseDir(),
): ResourceSlot | null {
  const data = readStore(baseDir)
  const index = data.slots.findIndex((slot) => slot.id === id)
  if (index < 0) return null
  const prev = data.slots[index]!
  if (prev.lastVisitedUrl === lastVisitedUrl) return prev

  const next: ResourceSlot = {
    ...prev,
    ...(lastVisitedUrl ? { lastVisitedUrl } : {}),
    updatedAt: Date.now(),
  }
  if (!lastVisitedUrl) {
    delete next.lastVisitedUrl
  }
  data.slots[index] = next
  writeStore(baseDir, data)
  return next
}

export function removeResourceSlot(id: string, baseDir = defaultBaseDir()): ResourceSlot | null {
  const data = readStore(baseDir)
  const index = data.slots.findIndex((slot) => slot.id === id)
  if (index < 0) return null
  const [removed] = data.slots.splice(index, 1)
  data.downloads = data.downloads.filter((item) => item.slotId !== id)
  writeStore(baseDir, data)
  return removed ?? null
}

export function listResourceDownloads(baseDir = defaultBaseDir()): ResourceDownloadItem[] {
  return readStore(baseDir).downloads
}

export function upsertResourceDownload(
  item: ResourceDownloadItem,
  baseDir = defaultBaseDir(),
): ResourceDownloadItem[] {
  const data = readStore(baseDir)
  const rest = data.downloads.filter((entry) => entry.id !== item.id)
  const merged = [item, ...rest]
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, MAX_DOWNLOAD_HISTORY)
  data.downloads = merged
  writeStore(baseDir, data)
  return merged
}

export function findResourceDownloadByPath(
  filePath: string,
  baseDir = defaultBaseDir(),
): ResourceDownloadItem | null {
  return readStore(baseDir).downloads.find((entry) => entry.savePath === filePath) ?? null
}

export function resolveDownloadDir(
  slot: ResourceSlot,
  activeWorkspaceRoot?: string | null,
  baseDir = defaultBaseDir(),
): string {
  if (slot.downloadTarget === 'workspace' && activeWorkspaceRoot?.trim()) {
    return join(activeWorkspaceRoot.trim(), 'Downloads')
  }
  if (slot.downloadTarget === 'custom' && slot.customDownloadDir?.trim()) {
    return slot.customDownloadDir.trim()
  }
  return join(baseDir, 'resource-downloads')
}

export function resolveUniqueSavePath(dir: string, rawFileName: string): string {
  mkdirSync(dir, { recursive: true })
  const sanitized = sanitizeResourceDownloadFilename(rawFileName)
  const ext = extname(sanitized)
  const stem = basename(sanitized, ext) || 'download'

  let candidate = join(dir, `${stem}${ext}`)
  let counter = 1
  while (existsSync(candidate)) {
    candidate = join(dir, `${stem} (${counter})${ext}`)
    counter += 1
  }
  return candidate
}
