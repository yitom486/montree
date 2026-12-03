/** 解析 electron-updater 日志，区分增量下载、整包回退，以及 Linux 非 AppImage 无法自动更新。 */

export type UpdateDownloadMode = 'unknown' | 'differential' | 'full-fallback'

export type UpdaterLogLevel = 'info' | 'warn' | 'error' | 'debug'

export interface UpdaterLoggerLike {
  info(message?: unknown): void
  warn(message?: unknown): void
  error(message?: unknown): void
  debug?(message?: string): void
}

export interface ProcessEnvLike {
  platform: NodeJS.Platform | string
  env: Record<string, string | undefined>
}

/** electron-updater 在差分计划开始拉取数据块时打印的 info 前缀（GitHub 源关闭了 multi-range，会走到该日志）。 */
export const DIFFERENTIAL_DOWNLOAD_LOG = 'Differential download:'

/** 差分失败后回退整包时，NsisUpdater / MacUpdater / AppImageUpdater 共用的 error 前缀。 */
export const FULL_DOWNLOAD_FALLBACK_LOG = 'Cannot download differentially, fallback to full download'

export function interpretUpdaterLog(message: unknown): Exclude<UpdateDownloadMode, 'unknown'> | null {
  const text = typeof message === 'string' ? message : message == null ? '' : String(message)
  if (text.includes(FULL_DOWNLOAD_FALLBACK_LOG)) return 'full-fallback'
  if (text.includes(DIFFERENTIAL_DOWNLOAD_LOG)) return 'differential'
  return null
}

/** 同一次下载中，整包回退优先于先前的增量开始日志，且回退后不再改回增量。 */
export function reduceDownloadMode(
  current: UpdateDownloadMode,
  event: Exclude<UpdateDownloadMode, 'unknown'> | null,
): UpdateDownloadMode {
  if (event == null) return current
  if (current === 'full-fallback') return current
  return event
}

export function formatUpdateDownloadMessage(
  phase: 'downloading' | 'downloaded',
  mode: UpdateDownloadMode,
  version?: string,
): string {
  if (phase === 'downloading') {
    if (mode === 'differential') return '正在增量下载更新…'
    if (mode === 'full-fallback') return '增量下载失败，已改为整包下载…'
    return '正在下载更新…'
  }

  const label = version ? `v${version} ` : ''
  if (mode === 'differential') return `${label}已通过增量下载就绪，重启后即可启动新版本`
  if (mode === 'full-fallback') return `${label}已整包下载就绪（增量下载已回退），重启后即可启动新版本`
  return `${label}安装包已就绪，重启后即可启动新版本`
}

/**
 * Linux 上 electron-updater 只为 AppImage 做应用内更新。
 * .deb / Snap 等安装方式会让 checkForUpdates() 直接返回 null，不能当成「已是最新版本」。
 */
export function describeLinuxAutoUpdateAvailability(processLike: ProcessEnvLike = process): string | null {
  if (processLike.platform !== 'linux') return null
  if (processLike.env.SNAP) {
    return '当前为 Snap 安装，应用内自动更新不可用。请到 GitHub Release 下载 AppImage 或 .deb。'
  }
  if (!processLike.env.APPIMAGE) {
    return '当前不是 AppImage 安装（例如 .deb），应用内自动更新不可用。请到 GitHub Release 下载新版本，或改用 AppImage 以获得增量更新。'
  }
  return null
}

export function createUpdaterLogger(
  previous: UpdaterLoggerLike,
  onMessage: (level: UpdaterLogLevel, message: unknown) => void,
): UpdaterLoggerLike {
  return {
    info: (message?: unknown) => {
      onMessage('info', message)
      previous.info(message)
    },
    warn: (message?: unknown) => {
      onMessage('warn', message)
      previous.warn(message)
    },
    error: (message?: unknown) => {
      onMessage('error', message)
      previous.error(message)
    },
    debug: (message?: string) => {
      onMessage('debug', message)
      previous.debug?.(message)
    },
  }
}
