import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from 'node:child_process'
import { isWslPath, parseWslPath } from '@montree/contracts'
import { type AcpRuntimeInfo } from '@yitom/contracts'
import {
  augmentEnvWithUserBinDirs,
  bunNotInstalledMessage,
  isLikelyBunMissingMessage,
  runtimeCommandNeedsBun,
} from '../bun-runtime'
import { bindAcpContext, currentAcpContext } from './acp-context'
import { logAcpDiagnostic } from './mcp/diagnostics'

export interface SpawnedAcpProcess {
  runtimeId: string
  executionContext?: string
  /** 原生规则绑定标签（rules 摘要 + 运行时；缺席=旧进程或未绑定，按旧语义复用） */
  profileTag?: string | null
  /** 握手后记录的桥版本（同一进程内不变，供诊断与模式裁决） */
  bridgeVersion?: string
  child: ChildProcessWithoutNullStreams
  kill: () => void
  /** spawn 时间戳（保留供诊断/排序，stderr 归因已去窗口化，不再参与判定） */
  spawnedAt: number
  /** stderr 最后 N 行活引用（连接失败自诊断用，上限见 ACP_EARLY_EXIT_STDERR_TAIL_LINES） */
  stderrTail: string[]
  /** 进程启动失败（如 ENOENT/EACCES）时保留原始错误及可读诊断，供连接层优先呈现。 */
  spawnError?: NodeJS.ErrnoException
  spawnErrorCode?: 'BUN_NOT_INSTALLED' | 'ACP_SPAWN_ERROR'
  spawnErrorMessage?: string
}

const active = new Map<string, SpawnedAcpProcess>()

function processKey(runtimeId: string): string {
  const context = currentAcpContext()
  return context.id === 'default' ? runtimeId : `${context.id}:${runtimeId}`
}

/** 连接失败时拼进错误的 stderr 尾部行数上限。单处常量。 */
export const ACP_EARLY_EXIT_STDERR_TAIL_LINES = 20

export interface SpawnAcpOptions {
  runtime: AcpRuntimeInfo
  cwd: string
  env?: NodeJS.ProcessEnv
  /** 需要从继承环境里剔除的变量名（如关闭代理时清理 HTTP(S)_PROXY） */
  envRemove?: string[]
  /** 原生规则绑定标签（与温进程标签一致才复用；缺席=不要求绑定） */
  profileTag?: string | null
  onStderrLine?: (line: string) => void
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void
}

/**
 * 进程是否仍存活。exitCode 非 null 表示已退出；killed 仅表示收到过 kill 信号，
 * 必须两者结合判断，避免对已退出（PID 可能已被系统复用）的进程再下手。
 */
export function isSpawnedAcpProcessAlive(handle: SpawnedAcpProcess): boolean {
  if (handle.spawnError) return false
  const child = handle.child
  return !child.killed && child.exitCode === null && child.signalCode === null
}

/** 判断 stderr 尾部是否属于命令未找到（兼容 Windows cmd.exe 与 POSIX shell）。 */
export function isCommandNotFoundStderr(detail: string | null): boolean {
  if (!detail) return false
  const lower = detail.toLowerCase()
  return (
    lower.includes('not recognized as an internal or external command') ||
    detail.includes('不是内部或外部命令') ||
    lower.includes('command not found') ||
    detail.includes('无法将') ||
    lower.includes('enoent') ||
    lower.includes('no such file or directory')
  )
}

/** 为常见未安装的 Agent CLI 生成面向用户的中文指引。 */
export function buildMissingRuntimeCliMessage(
  runtime: Pick<AcpRuntimeInfo, 'id' | 'name' | 'command'>,
  executable?: string,
): string {
  const cmd = executable?.trim() || runtime.command
  if (runtimeCommandNeedsBun(cmd) || isLikelyBunMissingMessage(cmd)) {
    return bunNotInstalledMessage()
  }
  if (cmd.toLowerCase() === 'wsl.exe') {
    return '未检测到 WSL 命令（wsl.exe），请确认系统已启用 WSL 后重试。'
  }
  switch (runtime.id) {
    case 'codex-native':
      return `未检测到 Codex CLI（未找到命令 ${cmd}）。请先安装 OpenAI Codex CLI（codex）并在终端运行 codex login，或切换为其他已安装的 Agent。`
    case 'claude-native':
    case 'claude-sdk':
      return `未检测到 Claude Code CLI（未找到命令 ${cmd}）。请先安装 Claude Code CLI（claude）并在终端运行 claude login，或切换为其他已安装的 Agent。`
    case 'pi-native':
    case 'pi':
      return `未检测到 Pi CLI（未找到命令 ${cmd}）。请先安装 Pi CLI（pi）并配置对应凭证，或切换为其他已安装的 Agent。`
    case 'opencode':
      return `未检测到 OpenCode CLI（未找到命令 ${cmd}）。请先安装 OpenCode 并在终端运行 opencode auth login 完成登录，或切换为其他已安装的 Agent。`
    case 'gemini':
      return `未检测到 Gemini CLI（未找到命令 ${cmd}）。请先安装 Gemini CLI 并在终端运行 gemini 完成登录，或切换为其他已安装的 Agent。`
    case 'copilot':
      return `未检测到 Copilot CLI（未找到命令 ${cmd}）。请先安装 GitHub Copilot CLI 并运行 copilot login，或切换为其他已安装的 Agent。`
    case 'cursor-cli':
    case 'cursor':
      return `未检测到 Cursor CLI（未找到命令 ${cmd}）。请先安装 Cursor Agent CLI（agent）并运行 agent login，或切换为其他已安装的 Agent。`
    case 'antigravity-cli':
    case 'agy':
      return `未检测到 Antigravity CLI（未找到命令 ${cmd}）。请先安装 Antigravity CLI（agy）并完成登录，或切换为其他已安装的 Agent。`
    default:
      return `未检测到 ${runtime.name} CLI（未找到命令 ${cmd}）。请先安装对应命令行工具并确认已加入系统 PATH，或切换为其他已安装的 Agent。`
  }
}

export function formatAcpSpawnError(
  runtime: Pick<AcpRuntimeInfo, 'id' | 'name' | 'command'>,
  executable: string,
  error: NodeJS.ErrnoException,
): { code: 'BUN_NOT_INSTALLED' | 'ACP_SPAWN_ERROR'; message: string } {
  const code = error?.code
  if (code === 'ENOENT') {
    return {
      code: runtimeCommandNeedsBun(executable) ? 'BUN_NOT_INSTALLED' : 'ACP_SPAWN_ERROR',
      message: buildMissingRuntimeCliMessage(runtime, executable),
    }
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return {
      code: 'ACP_SPAWN_ERROR',
      message: `无法启动 ${runtime.name}（${executable} 缺少可执行权限）。请检查命令行工具权限后重试，或切换为其他 Agent。`,
    }
  }
  return {
    code: 'ACP_SPAWN_ERROR',
    message: `启动 ${runtime.name} 失败（${executable}：${code || error?.message || '未知错误'}）。请检查命令行工具是否安装完整后重试。`,
  }
}

/**
 * 按 PID 树级联杀（Windows）：趁父进程（PyInstaller 引导器）还活着时沿父子链
 * 把外层引导器 / 内层 Python / harness 一并击杀，避免只杀外层留下孤儿。
 * 仅对确认存活的进程执行，防止误伤已被系统回收复用的 PID。
 */
function killProcessTree(pid: number): void {
  if (process.platform !== 'win32') return
  try {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
      windowsHide: true,
      timeout: 8000,
    })
  } catch {
    // taskkill 失败时上层仍有 child.kill() 兜底
  }
}

export interface ResolvedAcpExecution {
  file: string
  args: string[]
  cwd?: string
  shell: boolean
}

export function acpExecutionContext(cwd?: string): string {
  if (process.platform === 'win32' && cwd && isWslPath(cwd)) {
    return `wsl:${parseWslPath(cwd).distro ?? ''}`
  }
  return 'native'
}

/**
 * 解析 ACP 运行命令与执行环境。
 * 当工作区为 WSL 路径时，穿透进入 WSL Linux 命名空间内执行，共享 Linux 凭证与工具链。
 */
export function resolveAcpExecution(runtime: AcpRuntimeInfo, cwd?: string): ResolvedAcpExecution {
  if (process.platform === 'win32' && cwd && isWslPath(cwd)) {
    const parsed = parseWslPath(cwd)
    if (parsed.isWsl && parsed.distro) {
      const linuxCwd = parsed.linuxPath || '~'
      // Use the account's login shell: bash misses tools configured by zsh/fish users.
      // The Windows registry says opencode.exe; using it in WSL silently launches Windows again.
      const command = runtime.id === 'opencode' ? 'opencode' : runtime.command
      const cmdStr = `exec ${[command, ...runtime.args].map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' ')}`
      return {
        file: 'wsl.exe',
        args: ['-d', parsed.distro, '--cd', linuxCwd, 'sh', '-lc', `exec "\${SHELL:-/bin/sh}" -lic '${cmdStr.replace(/'/g, "'\\''")}'`],
        shell: false,
      }
    }
  }

  // Windows 上 bunx 常为 .cmd，需 shell
  if (process.platform === 'win32') {
    return {
      file: runtime.command,
      args: runtime.args,
      cwd,
      shell: !/\.(?:exe|com)$/i.test(runtime.command),
    }
  }

  return {
    file: runtime.command,
    args: runtime.args,
    cwd,
    shell: false,
  }
}

/**
 * 温进程按窗口与 runtime.id 分键，绝不跨窗口或 runtime 串用。
 * connect 前一律经 `getLiveAcpProcess(runtime.id)` 取同 runtime 温进程；
 * 不同 runtime 即使 command 相同也各持独立句柄。
 */
// TODO(下游 contracts 未就绪): 8 模板落地后各 runtime 独立 command/args 在此自然分键，无需再改。
export function spawnAcpProcess(options: SpawnAcpOptions): SpawnedAcpProcess {
  // 防御性：模板缺 command/args 时早失败，避免 spawn 空命令污染温进程表。
  if (!options.runtime?.id || !options.runtime.command || !Array.isArray(options.runtime.args)) {
    throw new Error(`ACP 运行时模板缺失 command/args: ${options.runtime?.id ?? '(empty)'}`)
  }
  // 同 runtime 旧句柄先杀（换命令/参数后不复用）；其他 runtime 的温进程不受影响。
  const key = processKey(options.runtime.id)
  const existing = active.get(key)
  if (existing) {
    existing.kill()
  }

  const execution = resolveAcpExecution(options.runtime, options.cwd)
  const isNativeContext = acpExecutionContext(options.cwd) === 'native'
  logAcpDiagnostic('agent.spawn', { runtime: options.runtime.id, environment: acpExecutionContext(options.cwd), executable: execution.file })
  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...options.env,
  }
  const env: NodeJS.ProcessEnv = isNativeContext ? augmentEnvWithUserBinDirs(baseEnv) : baseEnv
  for (const key of options.envRemove ?? []) {
    delete env[key]
  }

  // 过滤 Python/PyInstaller 临时环境变量，避免嵌入式运行时校验中断
  for (const key of Object.keys(env)) {
    if (key.startsWith('_PYI') || key.startsWith('_MEI')) {
      delete env[key]
    }
  }

  // 默认允许本机浏览器 OAuth（对齐 VS Code/Zed）；无头/CI 才禁用
  const forceNoBrowser =
    process.env.MONTREE_ACP_NO_BROWSER === '1' ||
    process.env.CI === 'true' ||
    process.env.CI === '1'
  if (forceNoBrowser) {
    env.NO_BROWSER = '1'
  } else {
    delete env.NO_BROWSER
  }

  const child = spawn(execution.file, execution.args, {
    cwd: execution.cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: execution.shell,
    windowsHide: true,
  }) as ChildProcessWithoutNullStreams

  let exitNotified = false
  const notifyExitOnce = (code: number | null, signal: NodeJS.Signals | null) => {
    if (exitNotified) return
    exitNotified = true
    options.onExit?.(code, signal)
  }

  let stderrBuffer = ''
  const stderrTail: string[] = []
  const pushStderrTailLine = (line: string) => {
    if (!line.trim()) return
    stderrTail.push(line)
    if (stderrTail.length > ACP_EARLY_EXIT_STDERR_TAIL_LINES) {
      stderrTail.splice(0, stderrTail.length - ACP_EARLY_EXIT_STDERR_TAIL_LINES)
    }
  }

  const handle: SpawnedAcpProcess = {
    runtimeId: options.runtime.id,
    executionContext: acpExecutionContext(options.cwd),
    profileTag: options.profileTag ?? null,
    child,
    spawnedAt: Date.now(),
    stderrTail,
    kill: () => {
      // 已退出的进程不再下手：其 PID 可能已被系统回收复用，误杀后果严重。
      if (isSpawnedAcpProcessAlive(handle)) {
        // 先递 EOF，让官方服务端走 stdin 优雅退出（PyInstaller 退出钩子会自删 _MEI）。
        try {
          child.stdin.end()
        } catch {
          // stdin 已坏时忽略，走下面的强制路径
        }
        // 树杀整棵进程树（外层引导器/内层 Python/harness），杜绝孤儿残留。
        // 注意：必须趁父子关系还在内核登记时执行，父死后 /T 即失效。
        if (typeof child.pid === 'number') {
          killProcessTree(child.pid)
        }
        if (!child.killed) {
          try {
            child.kill()
          } catch {
            // 忽略竞态关闭
          }
        }
      }
      if (active.get(key) === handle) active.delete(key)
    },
  }

  // 当目标 CLI（如 opencode / opencode.exe）未安装且 shell=false 时，Node 会异步触发
  // child 'error'（ENOENT）而不触发 'exit'。必须第一时间挂载监听，防止主进程抛出
  // Uncaught Exception 致命弹窗，并立刻清理管道让连接层拿到友好中文提示。
  child.on('error', bindAcpContext((error: NodeJS.ErrnoException) => {
    const formatted = formatAcpSpawnError(options.runtime, execution.file, error)
    handle.spawnError = error
    handle.spawnErrorCode = formatted.code
    handle.spawnErrorMessage = formatted.message
    logAcpDiagnostic('agent.spawn_error', {
      runtime: options.runtime.id,
      executable: execution.file,
      code: error?.code ?? 'unknown',
    })
    if (active.get(key) === handle) active.delete(key)
    for (const stream of [child.stdout, child.stderr, child.stdin]) {
      try {
        if (stream && !stream.destroyed) stream.destroy()
      } catch {
        // 忽略启动失败后的流清理异常
      }
    }
    notifyExitOnce(null, null)
  }))

  // Agent 进程已退出后，SDK 桥接（PassThrough → child.stdin）仍可能写入，
  // stdin 会异步抛 EPIPE / ERR_STREAM_DESTROYED。无监听时 Node 视为未捕获异常，
  // Electron 主进程弹出阻塞式错误框并卡死整个应用。这里统一兜住：记诊断、
  // 写入 stderr 尾部供连接层拼进可恢复错误，真正的退出由下面 'exit' → onExit 上报 UI。
  let streamErrorReported = false
  const onStdioError = (stream: 'stdin' | 'stdout' | 'stderr') => bindAcpContext((error: NodeJS.ErrnoException) => {
    logAcpDiagnostic('agent.stdio_error', { runtime: options.runtime.id, stream, code: error?.code ?? 'unknown' })
    if (handle.spawnError) return
    if (!streamErrorReported) {
      streamErrorReported = true
      pushStderrTailLine(`[montree] Agent ${stream} 已断开（${error?.code ?? error?.message ?? 'error'}），进程可能已退出`)
    }
  })
  child.stdin.on('error', onStdioError('stdin'))
  child.stdout.on('error', onStdioError('stdout'))
  child.stderr.on('error', onStdioError('stderr'))
  // Windows 的匿名管道在子进程关闭读端后不一定立即抛 EPIPE：写入可能静默排队，
  // 直到流被销毁才以回调/close 形式落定。补一条 close 诊断，保证跨平台都能在
  // stderr 尾部留下“stdin 已断开”，同时避免把父进程主动 kill 的收尾误报为异常。
  child.stdin.on('close', bindAcpContext(() => {
    if (handle.spawnError || streamErrorReported || child.killed) return
    streamErrorReported = true
    logAcpDiagnostic('agent.stdio_close', { runtime: options.runtime.id, stream: 'stdin' })
    pushStderrTailLine('[montree] Agent stdin 已断开（stream closed），进程可能已退出')
  }))

  child.stderr.setEncoding('utf8')
  child.stderr.on('data', bindAcpContext((chunk: string) => {
    stderrBuffer += chunk
    while (true) {
      const idx = stderrBuffer.indexOf('\n')
      if (idx < 0) break
      const line = stderrBuffer.slice(0, idx).replace(/\r$/, '')
      stderrBuffer = stderrBuffer.slice(idx + 1)
      if (line.trim()) {
        pushStderrTailLine(line)
        if (/mcp|connection|timeout|error/i.test(line)) {
          logAcpDiagnostic('agent.stderr', { runtime: options.runtime.id, mcp: /mcp/i.test(line), timeout: /timeout/i.test(line), error: /error|failed/i.test(line) })
        }
        if (process.env.NODE_ENV !== 'production') {
          console.error(`[acp:${options.runtime.id}]`, line)
        }
        options.onStderrLine?.(line)
      }
    }
  }))

  child.on('exit', bindAcpContext((code, signal) => {
    // 无换行结尾的 stderr 残行落尾（harness 缺 key 秒退常为单行无换行输出，不丢）。
    const rest = stderrBuffer.trim()
    if (rest) pushStderrTailLine(rest)
    stderrBuffer = ''
    if (active.get(key) === handle) active.delete(key)
    notifyExitOnce(code, signal)
  }))

  active.set(key, handle)
  return handle
}

/**
 * 连接失败自诊断（去窗口化）：进程已死且连接失败时，一律取 stderr 尾部
 * 供连接层拼进失败错误，替代裸 `ACP connection closed`。
 * 背景：dsh 自解析依赖耗时远超旧 3s 窗口，慢退漏归因；故不再限早退窗口，
 * 慢退/长会话失败同样受益；正常成功路径不调用此处，零变化。
 * 无 stderr 尾返回 null，调用方保持原错误不变；
 * killProcess/温复用路径不经此处，不受影响。
 * `now` 参数保留仅防旧调用（已忽略）。
 */
export function getAcpEarlyExitStderrDetail(
  handle: Pick<SpawnedAcpProcess, 'spawnedAt' | 'stderrTail'> | null | undefined,
  _now: number = Date.now(),
): string | null {
  if (!handle) return null
  void _now
  const tail = (handle.stderrTail ?? [])
    .filter((line) => line.trim())
    .slice(-ACP_EARLY_EXIT_STDERR_TAIL_LINES)
  if (tail.length === 0) return null
  return tail.join('\n')
}

/** 失败尾部拼进连接失败错误（已含尾部时不重复拼）。函数名保留早退字样仅防旧引用。 */
export function withAcpEarlyExitDetail(message: string, detail: string | null): string {
  if (!detail) return message
  if (message.includes(detail)) return message
  return `${message}\n\n子进程早退 stderr 尾部：\n${detail}`
}

export function disposeAllAcpProcesses(): void {
  for (const handle of [...active.values()]) {
    handle.kill()
  }
  active.clear()
}

export function getActiveAcpProcess(runtimeId: string): SpawnedAcpProcess | undefined {
  return active.get(processKey(runtimeId))
}

/** 当前仍存活的温进程 runtime 清单（调试/测试用，不暴露 child 句柄细节）。 */
export function listLiveAcpRuntimeIds(): string[] {
  const ids: string[] = []
  for (const [key, handle] of active) {
    if (key === processKey(handle.runtimeId) && isSpawnedAcpProcessAlive(handle)) ids.push(handle.runtimeId)
  }
  return ids.sort()
}

/**
 * 取同 runtime 下仍存活的常驻进程（复用时用）。已退出或被外部杀掉的返回 undefined，
 * 调用方应走冷启动并顺手清扫其残留临时目录。
 * 规则摘要绑定：要求绑定标签时不一致即视为无温进程（调用方决定杀旧或忙时延后），
 * 不要求时沿旧语义复用（含升级前无标签的老进程）。
 */
export function getLiveAcpProcess(
  runtimeId: string,
  cwd?: string,
  expectedTag?: string | null,
): SpawnedAcpProcess | undefined {
  const key = processKey(runtimeId)
  const handle = active.get(key)
  if (!handle) return undefined
  if (!isSpawnedAcpProcessAlive(handle)) {
    active.delete(key)
    return undefined
  }
  if ((handle.executionContext ?? 'native') !== acpExecutionContext(cwd)) return undefined
  if (expectedTag !== undefined && (handle.profileTag ?? null) !== expectedTag) return undefined
  return handle
}

export function disposeContextAcpProcesses(): void {
  for (const [key, handle] of [...active]) {
    if (key === processKey(handle.runtimeId)) handle.kill()
  }
}
