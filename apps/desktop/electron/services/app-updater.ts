import { spawn } from 'node:child_process'
import { accessSync, constants as fsConstants, existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, isAbsolute, join } from 'node:path'
import { BrowserWindow, app } from 'electron'
import { IPC } from '@montree/contracts'
import type { AppUpdateStatus } from '@montree/contracts'
import {
  buildLinuxDebInstallCommand,
  classifyLinuxDebInstallOutcome,
  createUpdaterLogger,
  describeLinuxAutoUpdateAvailability,
  formatAppUpdateError,
  formatUpdateDownloadMessage,
  interpretUpdaterLog,
  normalizeLinuxPackageType,
  parseLinuxNoNewPrivs,
  reduceDownloadMode,
  type LinuxPackageType,
  type UpdateDownloadMode,
} from './app-updater-diagnostics'

const cjsRequire = createRequire(import.meta.url)

type AutoUpdaterInstance = import('electron-updater').AppUpdater

let autoUpdater: AutoUpdaterInstance | null = null
let lastStatus: AppUpdateStatus = { phase: 'idle' }
let downloadMode: UpdateDownloadMode = 'unknown'
let downloadModeLoggerAttached = false
let downloadedFilePath: string | null = null
let linuxDebInstalling = false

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

function readLinuxPackageType(): LinuxPackageType | null {
  if (process.platform !== 'linux' || process.env.APPIMAGE || process.env.SNAP) return null
  try {
    return normalizeLinuxPackageType(readFileSync(join(process.resourcesPath, 'package-type'), 'utf8'))
  } catch {
    return null
  }
}

function isLinuxDebInstall(): boolean {
  return readLinuxPackageType() === 'deb'
}

function hasLinuxNoNewPrivs(): boolean {
  if (process.platform !== 'linux') return false
  try {
    return parseLinuxNoNewPrivs(readFileSync('/proc/self/status', 'utf8'))
  } catch {
    return false
  }
}

function findExecutable(name: string, preferredPaths: readonly string[] = []): string | null {
  const candidates = [
    ...preferredPaths,
    ...(process.env.PATH?.split(delimiter) ?? [])
      .filter((dir) => isAbsolute(dir))
      .map((dir) => join(dir, name)),
  ]
  for (const candidate of candidates) {
    try {
      accessSync(candidate, fsConstants.X_OK)
      return candidate
    } catch {
      // ignore missing/non-executable candidate
    }
  }
  return null
}

function linuxUpdaterUnavailableStatus(): AppUpdateStatus | null {
  const message = describeLinuxAutoUpdateAvailability(process, readLinuxPackageType())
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

function installLinuxDebUpdate(debPath: string, version: string | undefined): void {
  if (linuxDebInstalling) return

  if (!isAbsolute(debPath) || !debPath.endsWith('.deb') || !existsSync(debPath)) {
    broadcastStatus({
      phase: 'error',
      currentVersion: app.getVersion(),
      version,
      message: `未找到已下载的 .deb 安装包：${debPath}`,
    })
    return
  }

  const dpkgPath = findExecutable('dpkg', ['/usr/bin/dpkg', '/bin/dpkg'])
  if (!dpkgPath) {
    broadcastStatus({
      phase: 'error',
      currentVersion: app.getVersion(),
      version,
      message: '系统未找到 dpkg，无法自动安装 .deb 更新',
    })
    return
  }

  const isRoot = process.getuid?.() === 0
  const pkexecPath = findExecutable('pkexec', ['/usr/bin/pkexec'])
  if (!isRoot && !pkexecPath) {
    broadcastStatus({
      phase: 'error',
      currentVersion: app.getVersion(),
      version,
      message: `未找到系统图形提权工具 pkexec，请在终端手动安装：sudo dpkg -i "${debPath}"（或改用 AppImage）`,
    })
    return
  }

  const hasNoNewPrivs = hasLinuxNoNewPrivs()
  const hasSystemdRun = Boolean(findExecutable('systemd-run', ['/usr/bin/systemd-run', '/bin/systemd-run']))
  const cmd = buildLinuxDebInstallCommand({
    debPath,
    isRoot,
    hasNoNewPrivs,
    hasSystemdRun,
    dpkgPath,
    pkexecPath: pkexecPath ?? '/usr/bin/pkexec',
  })

  linuxDebInstalling = true
  broadcastStatus({
    phase: 'installing',
    currentVersion: app.getVersion(),
    version,
    percent: 100,
    message: cmd.requiresPasswordPrompt
      ? '正在请求系统管理员授权，请在弹出的系统密码框中输入密码…'
      : '正在安装 .deb 更新包，即将重启…',
  })

  let stderr = ''
  let settled = false
  const finish = (handler: () => void) => {
    if (settled) return
    settled = true
    linuxDebInstalling = false
    handler()
  }

  try {
    const child = spawn(cmd.command, cmd.args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr = (stderr + chunk.toString()).slice(-4096)
    })

    child.on('error', (error) => {
      finish(() => {
        broadcastStatus({
          phase: 'error',
          currentVersion: app.getVersion(),
          version,
          message: formatAppUpdateError(error.message, debPath),
        })
      })
    })

    child.on('close', (code) => {
      finish(() => {
        const outcome = classifyLinuxDebInstallOutcome(code, stderr, debPath)
        if (outcome.outcome === 'installed') {
          broadcastStatus({
            phase: 'installing',
            currentVersion: app.getVersion(),
            version,
            percent: 100,
            message: '更新已安装完成，正在重启应用…',
          })
          for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) {
              win.removeAllListeners('close')
            }
          }
          app.relaunch()
          app.exit(0)
          return
        }

        if (outcome.outcome === 'cancelled') {
          broadcastStatus({
            phase: 'downloaded',
            currentVersion: app.getVersion(),
            version,
            percent: 100,
            message: outcome.message,
          })
          return
        }

        broadcastStatus({
          phase: 'error',
          currentVersion: app.getVersion(),
          version,
          message: outcome.message,
        })
      })
    })
  } catch (cause) {
    finish(() => {
      broadcastStatus({
        phase: 'error',
        currentVersion: app.getVersion(),
        version,
        message: formatAppUpdateError(cause instanceof Error ? cause.message : String(cause), debPath),
      })
    })
  }
}

export function installAppUpdate(): void {
  if (!app.isPackaged) return
  if (lastStatus.phase !== 'downloaded') return

  if (isLinuxDebInstall() && downloadedFilePath) {
    installLinuxDebUpdate(downloadedFilePath, lastStatus.version)
    return
  }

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
  // Linux .deb 由 installLinuxDebUpdate 走 systemd-run --user + pkexec 异步提权，关闭退出时自动执行破坏性的同步 pkexec
  updater.autoInstallOnAppQuit = !isLinuxDebInstall()
  // 默认即为 false；显式写出，确保 Linux AppImage / Windows / macOS 会先尝试差分。
  updater.disableDifferentialDownload = false
  attachDownloadModeLogger(updater)

  updater.on('checking-for-update', () => {
    resetDownloadMode()
    downloadedFilePath = null
    broadcastStatus({
      phase: 'checking',
      currentVersion: app.getVersion(),
    })
  })

  updater.on('update-available', (info) => {
    resetDownloadMode()
    downloadedFilePath = null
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
    downloadedFilePath = typeof info.downloadedFile === 'string' && info.downloadedFile ? info.downloadedFile : null
    const baseMessage = formatUpdateDownloadMessage('downloaded', downloadMode, info.version)
    broadcastStatus({
      phase: 'downloaded',
      currentVersion: app.getVersion(),
      version: info.version,
      percent: 100,
      transferred: lastStatus.total,
      total: lastStatus.total,
      message: isLinuxDebInstall()
        ? `${baseMessage}（安装时将弹出系统密码框以获取管理员权限）`
        : baseMessage,
    })
  })

  updater.on('error', (error) => {
    broadcastStatus({
      phase: 'error',
      currentVersion: app.getVersion(),
      message: formatAppUpdateError(error.message, downloadedFilePath),
    })
  })

  setTimeout(() => {
    void checkAppUpdate().catch(() => {
      // 错误已由 error 事件广播
    })
  }, 5_000)
}
