/**
 * 解析 electron-updater 日志与 Linux 安装环境：
 * 区分增量下载、整包回退，识别 NoNewPrivs 提权受限并组装管理员安装命令与错误提示。
 */

export type UpdateDownloadMode = 'unknown' | 'differential' | 'full-fallback'

export type UpdaterLogLevel = 'info' | 'warn' | 'error' | 'debug'

export type LinuxPackageType = 'deb' | 'rpm' | 'pacman'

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

export interface LinuxDebInstallCommand {
  command: string
  args: string[]
  requiresPasswordPrompt: boolean
}

export type LinuxDebInstallOutcome =
  | { outcome: 'installed' }
  | { outcome: 'cancelled'; message: string }
  | { outcome: 'error'; message: string }

/** electron-updater 在差分计划开始拉取数据块时打印的 info 前缀（GitHub 源关闭了 multi-range，会走到该日志）。 */
export const DIFFERENTIAL_DOWNLOAD_LOG = 'Differential download:'

/** 差分失败后回退整包时，NsisUpdater / MacUpdater / AppImageUpdater 共用的 error 前缀。 */
export const FULL_DOWNLOAD_FALLBACK_LOG = 'Cannot download differentially, fallback to full download'

export function normalizeLinuxPackageType(raw: string | null | undefined): LinuxPackageType | null {
  const normalized = raw?.trim().toLowerCase()
  if (normalized === 'deb' || normalized === 'rpm' || normalized === 'pacman') return normalized
  return null
}

export function parseLinuxNoNewPrivs(procStatus: string | null | undefined): boolean {
  return Boolean(procStatus && /^NoNewPrivs:\s*1\b/m.test(procStatus))
}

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
 * 判断当前 Linux 安装包形态是否支持应用内更新：
 * - AppImage 原地替换（免提权、支持增量）
 * - .deb 通过系统密码框提权安装（需在主进程侧绕开 NoNewPrivs）
 * - Snap 及其他未知形态返回明确人工引导文案
 */
export function describeLinuxAutoUpdateAvailability(
  processLike: ProcessEnvLike = process,
  packageType?: LinuxPackageType | null,
): string | null {
  if (processLike.platform !== 'linux') return null
  if (processLike.env.SNAP) {
    return '当前为 Snap 安装，应用内自动更新不可用。请到 GitHub Release 下载 AppImage 或 .deb。'
  }
  if (processLike.env.APPIMAGE) return null
  if (packageType === 'deb') return null
  return '当前不是 AppImage 安装（例如 .deb），应用内自动更新不可用。请到 GitHub Release 下载新版本，或改用 AppImage 以获得增量更新。'
}

export function buildLinuxDebInstallCommand(options: {
  debPath: string
  isRoot: boolean
  hasNoNewPrivs: boolean
  hasSystemdRun: boolean
  dpkgPath?: string
  pkexecPath?: string
}): LinuxDebInstallCommand {
  const dpkgPath = options.dpkgPath ?? '/usr/bin/dpkg'
  const pkexecPath = options.pkexecPath ?? '/usr/bin/pkexec'
  if (options.isRoot) {
    return {
      command: dpkgPath,
      args: ['-i', options.debPath],
      requiresPasswordPrompt: false,
    }
  }
  if (options.hasNoNewPrivs && options.hasSystemdRun) {
    return {
      command: 'systemd-run',
      args: [
        '--user',
        '--wait',
        '--collect',
        '--quiet',
        '--description=Montree 软件更新安装',
        pkexecPath,
        '--disable-internal-agent',
        dpkgPath,
        '-i',
        options.debPath,
      ],
      requiresPasswordPrompt: true,
    }
  }
  return {
    command: pkexecPath,
    args: ['--disable-internal-agent', dpkgPath, '-i', options.debPath],
    requiresPasswordPrompt: true,
  }
}

export function classifyLinuxDebInstallOutcome(
  exitCode: number | null,
  stderr: string,
  debPath: string,
): LinuxDebInstallOutcome {
  if (exitCode === 0) {
    return { outcome: 'installed' }
  }
  if (exitCode === 126) {
    return {
      outcome: 'cancelled',
      message: '已取消管理员授权，可随时点击下方按钮重新安装',
    }
  }
  if (
    exitCode === 127 ||
    /pkexec must be setuid root|No authentication agent found|Not authorized/i.test(stderr)
  ) {
    return {
      outcome: 'error',
      message: `无法唤起系统管理员密码弹窗或认证未通过，可在终端手动安装：sudo dpkg -i "${debPath}"（或改用 AppImage 以获得免提权增量更新）`,
    }
  }
  const detail =
    stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1)
      ?.slice(0, 180) ?? ''
  return {
    outcome: 'error',
    message: `安装 .deb 更新失败（退出码 ${exitCode ?? '未知'}）${detail ? `：${detail}` : ''}。可在终端执行：sudo dpkg -i "${debPath}" && sudo apt-get install -f`,
  }
}

export function formatAppUpdateError(
  rawMessage: string | undefined,
  downloadedFile?: string | null,
): string {
  const text = rawMessage?.trim() ?? ''
  if (/pkexec.*exited with code 126/i.test(text)) {
    return '已取消管理员授权，可重试安装'
  }
  if (/pkexec.*exited with code 127/i.test(text)) {
    return downloadedFile
      ? `无法唤起系统管理员密码弹窗或认证未通过，可在终端手动安装：sudo dpkg -i "${downloadedFile}"（或改用 AppImage）`
      : '无法唤起系统管理员密码弹窗或认证未通过，请改用终端安装 .deb 或使用 AppImage 版本'
  }
  return text || '更新失败'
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
