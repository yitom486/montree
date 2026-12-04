import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { promisify } from 'node:util'
import { err, ok, type Result } from '@montree/contracts'
import type { AppError } from '@montree/contracts'
import type { BunRuntimeStatus } from '@montree/contracts'

export interface BunPathOverrides {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  home?: string
  existsSync?: (path: string) => boolean
  extraDirs?: readonly string[]
}

function isExistingFile(targetPath: string, overrides?: BunPathOverrides): boolean {
  if (overrides?.existsSync) {
    try {
      return overrides.existsSync(targetPath)
    } catch {
      return false
    }
  }
  try {
    return statSync(targetPath).isFile()
  } catch {
    return false
  }
}

function isExistingDir(targetPath: string, overrides?: BunPathOverrides): boolean {
  if (overrides?.existsSync) {
    try {
      return overrides.existsSync(targetPath)
    } catch {
      return false
    }
  }
  try {
    return statSync(targetPath).isDirectory()
  } catch {
    return false
  }
}

function resolvePlatformHome(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  explicitHome?: string,
): string {
  if (explicitHome?.trim()) return explicitHome.trim()
  if (platform === 'win32') {
    return env.USERPROFILE?.trim() || env.HOME?.trim() || homedir()
  }
  return env.HOME?.trim() || env.USERPROFILE?.trim() || homedir()
}

function resolvePathKey(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    const matched = Object.keys(env).find((key) => key.toLowerCase() === 'path')
    if (matched) return matched
  }
  return 'PATH'
}

function normalizePathSegment(segment: string, platform: NodeJS.Platform): string {
  const trimmed = segment.trim().replace(/^"|"$/g, '')
  if (!trimmed) return ''
  const normalized =
    trimmed.length > 1 && !/^[A-Za-z]:[\\/]?$/.test(trimmed)
      ? trimmed.replace(/[\\/]+$/, '')
      : trimmed
  return platform === 'win32' ? normalized.toLowerCase() : normalized
}

/**
 * 常见用户级运行时工具链目录（GUI 桌面启动器通常不加载 ~/.zshrc / ~/.bashrc）。
 * 仅返回目录候选列表，调用方需再校验目录是否存在。
 */
export function getUserToolchainBinDirs(overrides?: BunPathOverrides): string[] {
  const platform = overrides?.platform ?? process.platform
  const env = overrides?.env ?? process.env
  const home = resolvePlatformHome(platform, env, overrides?.home)
  const pathLib = platform === 'win32' ? win32 : posix
  const candidates: string[] = []

  const bunInstall = env.BUN_INSTALL?.trim()
  if (bunInstall) {
    candidates.push(pathLib.join(bunInstall, 'bin'))
  }

  if (platform === 'win32') {
    if (home) {
      candidates.push(pathLib.join(home, '.bun', 'bin'))
    }
    const localAppData = env.LOCALAPPDATA?.trim() || (home ? pathLib.join(home, 'AppData', 'Local') : '')
    if (localAppData) {
      candidates.push(pathLib.join(localAppData, 'bun', 'bin'))
      candidates.push(pathLib.join(localAppData, 'Volta', 'bin'))
    }
    if (home) {
      candidates.push(pathLib.join(home, '.local', 'bin'))
      candidates.push(pathLib.join(home, 'scoop', 'shims'))
    }
    const nvmSymlink = env.NVM_SYMLINK?.trim()
    if (nvmSymlink) {
      candidates.push(nvmSymlink)
    }
    const appData = env.APPDATA?.trim()
    if (appData) {
      candidates.push(pathLib.join(appData, 'npm'))
    }
  } else {
    if (home) {
      candidates.push(pathLib.join(home, '.bun', 'bin'))
      candidates.push(pathLib.join(home, '.opencode', 'bin'))
      candidates.push(pathLib.join(home, '.local', 'bin'))
      candidates.push(pathLib.join(home, 'bin'))
      candidates.push(pathLib.join(home, '.volta', 'bin'))
      candidates.push(pathLib.join(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin'))
      if (platform === 'darwin') {
        candidates.push(pathLib.join(home, 'Library', 'Application Support', 'fnm', 'aliases', 'default', 'bin'))
      }
      candidates.push(pathLib.join(home, '.nvm', 'current', 'bin'))
      candidates.push(pathLib.join(home, '.npm-global', 'bin'))
    }
    if (platform === 'darwin') {
      candidates.push('/opt/homebrew/bin')
    }
    candidates.push('/usr/local/bin')
    if (platform === 'linux') {
      candidates.push('/home/linuxbrew/.linuxbrew/bin')
    }
  }

  for (const extra of overrides?.extraDirs ?? []) {
    if (extra?.trim()) candidates.push(extra.trim())
  }

  const seen = new Set<string>()
  const unique: string[] = []
  for (const dir of candidates) {
    const key = normalizePathSegment(dir, platform)
    if (!key || seen.has(key)) continue
    seen.add(key)
    unique.push(dir)
  }
  return unique
}

/**
 * 为环境变量补齐存在但缺失的用户级工具目录（保留原有 PATH 顺序与优先级，仅在末尾追加缺失目录）。
 */
export function augmentEnvWithUserBinDirs(
  env: NodeJS.ProcessEnv,
  overrides?: BunPathOverrides,
): NodeJS.ProcessEnv {
  const platform = overrides?.platform ?? process.platform
  const sep = platform === 'win32' ? ';' : ':'
  const pathKey = resolvePathKey(env, platform)
  const rawPath = env[pathKey] ?? ''
  const existingSegments = rawPath.split(sep).map((segment) => segment.trim()).filter(Boolean)
  const existingKeys = new Set(
    existingSegments.map((segment) => normalizePathSegment(segment, platform)).filter(Boolean),
  )

  const additions: string[] = []
  for (const dir of getUserToolchainBinDirs({ ...overrides, platform, env })) {
    const key = normalizePathSegment(dir, platform)
    if (!key || existingKeys.has(key)) continue
    if (!isExistingDir(dir, overrides)) continue
    existingKeys.add(key)
    additions.push(dir)
  }

  if (additions.length === 0) return env
  return {
    ...env,
    [pathKey]: [...existingSegments, ...additions].join(sep),
  }
}

/** 同步将存在但缺失的用户级工具目录补齐到当前主进程 PATH（供桌面端启动/安装后调用）。 */
export function syncUserToolchainProcessPath(): void {
  const updated = augmentEnvWithUserBinDirs(process.env)
  const pathKey = resolvePathKey(updated, process.platform)
  if (updated[pathKey] !== undefined && updated[pathKey] !== process.env[pathKey]) {
    process.env[pathKey] = updated[pathKey]
  }
}

/**
 * 解析本机 Bun / bunx 可执行文件完整路径：
 * 1. 先按现有 PATH 查找；
 * 2. 再按常见安装目录（$BUN_INSTALL/bin、~/.bun/bin、~/.local/bin、Homebrew 等）兜底查找。
 */
export function resolveBunBin(
  target: 'bun' | 'bunx' = 'bun',
  overrides?: BunPathOverrides,
): string | null {
  const platform = overrides?.platform ?? process.platform
  const env = overrides?.env ?? process.env
  const pathLib = platform === 'win32' ? win32 : posix
  const sep = platform === 'win32' ? ';' : ':'
  const binaryNames = platform === 'win32' ? [`${target}.exe`, `${target}.cmd`, target] : [target]

  const rawPath = env[resolvePathKey(env, platform)] ?? ''
  for (const dir of rawPath.split(sep)) {
    const trimmed = dir.trim().replace(/^"|"$/g, '')
    if (!trimmed) continue
    for (const binName of binaryNames) {
      const candidate = pathLib.join(trimmed, binName)
      if (isExistingFile(candidate, overrides)) return candidate
    }
  }

  for (const dir of getUserToolchainBinDirs({ ...overrides, platform, env })) {
    for (const binName of binaryNames) {
      const candidate = pathLib.join(dir, binName)
      if (isExistingFile(candidate, overrides)) return candidate
    }
  }

  return null
}

/** Agent 通过 bunx 启动时，是否像「未安装 Bun」导致的错误 */
export function isLikelyBunMissingMessage(message: string): boolean {
  const lower = message.toLowerCase()
  if (!lower.includes('bun')) return false
  return (
    lower.includes('enoent') ||
    lower.includes('not found') ||
    lower.includes('not recognized') ||
    lower.includes('不是内部或外部命令') ||
    lower.includes('无法将') ||
    lower.includes('command not found') ||
    (lower.includes('spawn') && lower.includes('bun'))
  )
}

export function bunNotInstalledMessage(): string {
  return '未检测到 Bun。部分 Agent 运行时需通过 bunx 启动，请先安装 Bun（安装后若仍未生效请完全退出并重新打开 Montree）。'
}

const execFileAsync = promisify(execFile)

export type { BunRuntimeStatus }

export function runtimeCommandNeedsBun(command: string): boolean {
  const base = command.trim().split(/[/\\]/).pop()?.toLowerCase() ?? ''
  return (
    base === 'bunx' ||
    base === 'bun' ||
    base === 'bunx.exe' ||
    base === 'bun.exe' ||
    base === 'bunx.cmd' ||
    base === 'bun.cmd'
  )
}

async function runBunVersionCheck(): Promise<string | null> {
  const bunBin = resolveBunBin('bun')
  if (bunBin) {
    try {
      const pathLib = process.platform === 'win32' ? win32 : posix
      const isBatch = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(bunBin)
      const { stdout } = await execFileAsync(bunBin, ['--version'], {
        timeout: 12_000,
        windowsHide: true,
        shell: isBatch,
        env: augmentEnvWithUserBinDirs(process.env, { extraDirs: [pathLib.dirname(bunBin)] }),
      })
      const version = stdout.trim()
      if (version) return version
    } catch {
      // 候选路径执行失败时继续走登录 shell 兜底探测
    }
  }

  try {
    const { stdout } = await execFileAsync(
      process.platform === 'win32' ? 'cmd.exe' : 'sh',
      process.platform === 'win32' ? ['/d', '/s', '/c', 'bun --version'] : ['-lc', 'bun --version'],
      { timeout: 12_000, windowsHide: true },
    )
    const version = stdout.trim()
    return version || null
  } catch {
    return null
  }
}

export async function probeBunRuntime(): Promise<BunRuntimeStatus> {
  const version = await runBunVersionCheck()
  if (!version) {
    return { installed: false }
  }
  return { installed: true, version }
}

export async function ensureBunForCommand(command: string): Promise<Result<void, AppError>> {
  if (!runtimeCommandNeedsBun(command)) {
    return ok(undefined)
  }
  const status = await probeBunRuntime()
  if (status.installed) {
    syncUserToolchainProcessPath()
    return ok(undefined)
  }
  return err({
    code: 'BUN_NOT_INSTALLED',
    message: bunNotInstalledMessage(),
  })
}

export async function installBunRuntime(): Promise<Result<void, AppError>> {
  try {
    if (process.platform === 'win32') {
      await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          'irm bun.sh/install.ps1 | iex',
        ],
        { timeout: 300_000, windowsHide: false },
      )
    } else {
      await execFileAsync('bash', ['-lc', 'curl -fsSL https://bun.sh/install | bash'], {
        timeout: 300_000,
      })
    }
  } catch (cause) {
    const rawMessage =
      cause instanceof Error
        ? cause.message
        : 'Bun 安装脚本执行失败，请访问 https://bun.sh 手动安装'
    const message =
      process.platform === 'linux' && /unzip/i.test(rawMessage) && !rawMessage.includes('apt')
        ? `${rawMessage}\n（提示：Ubuntu 需先安装 unzip：sudo apt install -y unzip）`
        : rawMessage
    return err({ code: 'BUN_NOT_INSTALLED', message })
  }

  const status = await probeBunRuntime()
  if (!status.installed) {
    return err({
      code: 'BUN_NOT_INSTALLED',
      message:
        '安装脚本已执行。若仍无法连接，请完全退出 Montree 后重试（或注销/重启以使 PATH 生效）。',
    })
  }

  syncUserToolchainProcessPath()
  return ok(undefined)
}

export function mapSpawnErrorToAppError(error: unknown, fallback: string): AppError {
  if (error instanceof Error) {
    const message = error.message
    if (isLikelyBunMissingMessage(message)) {
      return { code: 'BUN_NOT_INSTALLED', message: bunNotInstalledMessage() }
    }
    const enoentMatch = /^spawn\s+(.+?)\s+ENOENT\b/i.exec(message.trim())
    if (enoentMatch) {
      return {
        code: 'ACP_SPAWN_ERROR',
        message: `未找到命令 ${enoentMatch[1].trim()}，请先安装对应命令行工具并确认已加入系统 PATH，或切换为其他已安装的 Agent。`,
      }
    }
    const code =
      message.includes('超时') || message.toLowerCase().includes('timeout')
        ? 'ACP_TIMEOUT'
        : message.includes('spawn') || message.includes('ENOENT')
          ? 'ACP_SPAWN_ERROR'
          : 'ACP_PROTOCOL_ERROR'
    return { code, message: message || fallback }
  }
  return { code: 'ACP_PROTOCOL_ERROR', message: fallback }
}
