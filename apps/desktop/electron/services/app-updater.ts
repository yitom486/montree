import { createRequire } from 'node:module'
import { BrowserWindow, app } from 'electron'
import { IPC } from '@yitom/contracts'
import type { AppUpdateStatus } from '@yitom/contracts'
import {
  createUpdaterLogger,
  describeLinuxAutoUpdateAvailability,
  formatUpdateDownloadMessage,
  interpretUpdaterLog,
  reduceDownloadMode,
  type UpdateDownloadMode,
} from './app-updater-diagnostics'

const cjsRequire = createRequire(import.meta.url)

type AutoUpdaterInstance = import('electron-updater').AppUpdater

let autoUpdater: AutoUpdaterInstance | null = null
let lastStatus: AppUpdateStatus = { phase: 'idle' }
let downloadMode: UpdateDownloadMode = 'unknown'
let downloadModeLoggerAttached = false

function resetDownloadMode(): void {
  downloadMode = 'unknown'
}

function noteUpdaterLog(message: unknown): void {
  const next = reduceDownloadMode(downloadMode, interpretUpdaterLog(message))
  if (next === downloadMode) return
  downloadMode = next
  if (next === 'differential') {
    console.info('[app-updater] 检测到增量下载开始')
  } else if (next === 'full-fallback') {
    console.warn('[app-updater] 增量下载失败，已回退为整包下载')
  }
}

function attachDownloadModeLogger(updater: AutoUpdaterInstance): void {
  if (downloadModeLoggerAttached) return
  const previous = updater.logger ?? console
  updater.logger = createUpdaterLogger(previous, (_level, message) => {
    noteUpdaterLog(message)
  })
  downloadModeLoggerAttached = true
}

function linuxUpdaterUnavailableStatus(): AppUpdateStatus | null {
  const message = describeLinuxAutoUpdateAvailability()
  if (!message) return null
  return {
    phase: 'not-available',
    currentVersion: app.getVersion(),
    message,
  }
}

function resolveAutoUpdater(): AutoUpdaterInstance | null {
  if (!app.isPackaged) return null
  if (autoUpdater) return autoUpdater

  try {
    autoUpdater = cjsRequire('electron-updater').autoUpdater as AutoUpdaterInstance
    return autoUpdater
  } catch (cause) {
    console.warn('[app-updater] 加载 electron-updater 失败', cause)
    return null
  }
}

function broadcastStatus(status: AppUpdateStatus): void {
  lastStatus = status
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC.APP_UPDATE_STATUS, status)
    }
  }
}

function devOnlyMessage(): AppUpdateStatus {
  return {
    phase: 'error',
    currentVersion: app.getVersion(),
    message: '开发模式不支持自动更新，请下载安装包或使用已打包版本',
  }
}

export function getAppUpdateStatus(): AppUpdateStatus {
  return lastStatus
}

export async function checkAppUpdate(): Promise<AppUpdateStatus> {
  if (!app.isPackaged) {
    const status = devOnlyMessage()
    broadcastStatus(status)
    return status
  }

  const updater = resolveAutoUpdater()
  if (!updater) {
    const status: AppUpdateStatus = {
      phase: 'error',
      currentVersion: app.getVersion(),
      message: '更新模块不可用',
    }
    broadcastStatus(status)
    return status
  }

  broadcastStatus({
    phase: 'checking',
    currentVersion: app.getVersion(),
  })

  const linuxUnavailable = linuxUpdaterUnavailableStatus()
  if (linuxUnavailable && !updater.isUpdaterActive()) {
    broadcastStatus(linuxUnavailable)
    return linuxUnavailable
  }

  try {
    const result = await updater.checkForUpdates()
    if (!result?.updateInfo) {
      const status: AppUpdateStatus = linuxUnavailable ?? {
        phase: 'not-available',
        currentVersion: app.getVersion(),
        message: '当前已是最新版本',
      }
      broadcastStatus(status)
      return status
    }
    return lastStatus
  } catch (cause) {
    const status: AppUpdateStatus = {
      phase: 'error',
      currentVersion: app.getVersion(),
      message: cause instanceof Error ? cause.message : '检查更新失败',
    }
    broadcastStatus(status)
    return status
  }
}

export async function downloadAppUpdate(): Promise<AppUpdateStatus> {
  if (!app.isPackaged) {
    const status = devOnlyMessage()
    broadcastStatus(status)
    return status
  }

  const updater = resolveAutoUpdater()
  if (!updater) {
    const status: AppUpdateStatus = {
      phase: 'error',
      message: '更新模块不可用',
    }
    broadcastStatus(status)
    return status
  }

  if (lastStatus.phase !== 'available' && lastStatus.phase !== 'downloading') {
    const status: AppUpdateStatus = {
      phase: 'error',
      message: '请先检查更新并确认有新版本',
    }
    broadcastStatus(status)
    return status
  }

  try {
    await updater.downloadUpdate()
    return lastStatus
  } catch (cause) {
    const status: AppUpdateStatus = {
      phase: 'error',
      currentVersion: app.getVersion(),
      message: cause instanceof Error ? cause.message : '下载更新失败',
    }
    broadcastStatus(status)
    return status
  }
}

export function installAppUpdate(): void {
  if (!app.isPackaged) return
  if (lastStatus.phase !== 'downloaded') return

  const updater = resolveAutoUpdater()
  if (!updater) return

  broadcastStatus({
    phase: 'installing',
    currentVersion: app.getVersion(),
    version: lastStatus.version,
    percent: 100,
    message: '正在准备静默安装，即将重启启动新版本…',
  })

  // 释放所有窗口的 close 监听，确保应用退出流程不被阻塞
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.removeAllListeners('close')
    }
  }

  // isSilent = true (完全后台静默，使用已有路径，绝不弹窗)
  // isForceRunAfter = true (安装完成后自动重启拉起新版本)
  updater.quitAndInstall(true, true)
}

export function initAppUpdater(): void {
  if (!app.isPackaged) return

  const updater = resolveAutoUpdater()
  if (!updater) return

  updater.autoDownload = true
  updater.autoInstallOnAppQuit = true
  // 默认即为 false；显式写出，确保 Linux AppImage / Windows / macOS 会先尝试差分。
  updater.disableDifferentialDownload = false
  attachDownloadModeLogger(updater)

  updater.on('checking-for-update', () => {
    resetDownloadMode()
    broadcastStatus({
      phase: 'checking',
      currentVersion: app.getVersion(),
    })
  })

  updater.on('update-available', (info) => {
    resetDownloadMode()
    broadcastStatus({
      phase: 'available',
      currentVersion: app.getVersion(),
      version: info.version,
      releaseNotes:
        typeof info.releaseNotes === 'string'
          ? info.releaseNotes
          : Array.isArray(info.releaseNotes)
            ? info.releaseNotes.map((item) => item.note).filter(Boolean).join('\n\n')
            : undefined,
      message: `发现新版本 v${info.version}`,
    })
  })

  updater.on('update-not-available', () => {
    broadcastStatus({
      phase: 'not-available',
      currentVersion: app.getVersion(),
      message: '当前已是最新版本',
    })
  })

  updater.on('download-progress', (progress) => {
    broadcastStatus({
      phase: 'downloading',
      currentVersion: app.getVersion(),
      version: lastStatus.version,
      percent: Math.round(progress.percent),
      transferred: progress.transferred,
      total: progress.total,
      bytesPerSecond: progress.bytesPerSecond,
      message: formatUpdateDownloadMessage('downloading', downloadMode),
    })
  })

  updater.on('update-downloaded', (info) => {
    broadcastStatus({
      phase: 'downloaded',
      currentVersion: app.getVersion(),
      version: info.version,
      percent: 100,
      transferred: lastStatus.total,
      total: lastStatus.total,
      message: formatUpdateDownloadMessage('downloaded', downloadMode, info.version),
    })
  })

  updater.on('error', (error) => {
    broadcastStatus({
      phase: 'error',
      currentVersion: app.getVersion(),
      message: error.message || '更新失败',
    })
  })

  setTimeout(() => {
    void checkAppUpdate().catch(() => {
      // 错误已由 error 事件广播
    })
  }, 5_000)
}
