/**
 * Agent 聊天与宿主工作区（打开文件定位、拉起内置终端登录）之间的轻量事件总线。
 * 遵循 `agent-prompt-bus.ts` 模式，避免把 App/WorkspaceShell 回调层层透传到深层消息气泡。
 */

export interface WorkspaceLocationRequest {
  path: string
  line?: number
}

export interface AuthTerminalLaunchRequest {
  command: string
  args?: string[]
  env?: Record<string, string>
  title?: string
}

type LocationListener = (request: WorkspaceLocationRequest) => void
type AuthTerminalListener = (request: AuthTerminalLaunchRequest) => void

let locationListener: LocationListener | null = null
let authTerminalListener: AuthTerminalListener | null = null

export function requestOpenWorkspaceLocation(request: WorkspaceLocationRequest): boolean {
  if (!locationListener) return false
  locationListener(request)
  return true
}

export function subscribeOpenWorkspaceLocation(next: LocationListener): () => void {
  locationListener = next
  return () => {
    if (locationListener === next) locationListener = null
  }
}

export function requestOpenAuthTerminal(request: AuthTerminalLaunchRequest): boolean {
  if (!authTerminalListener) return false
  authTerminalListener(request)
  return true
}

export function subscribeOpenAuthTerminal(next: AuthTerminalListener): () => void {
  authTerminalListener = next
  return () => {
    if (authTerminalListener === next) authTerminalListener = null
  }
}

/** 构造在内置交互终端中执行的认证命令（POSIX 单引号转义，兼容 Linux/macOS 与 Git Bash/WSL；Windows PowerShell 用单引号规则）。 */
export function formatAuthTerminalCommand(
  request: AuthTerminalLaunchRequest,
  platform: 'win32' | 'posix' = typeof navigator !== 'undefined' && /win/i.test(navigator.platform) ? 'win32' : 'posix',
): string {
  const args = request.args ?? []
  const envEntries = Object.entries(request.env ?? {}).filter(
    ([key]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key),
  )

  if (platform === 'win32') {
    const quotePs = (token: string) => `'${token.replace(/'/g, "''")}'`
    const envPrefix = envEntries
      .map(([k, v]) => `$env:${k}=${quotePs(v)}`)
      .join('; ')
    const cmdTokens = [request.command, ...args].map((t) =>
      /^[A-Za-z0-9_./:-]+$/.test(t) ? t : quotePs(t),
    )
    const invocation = cmdTokens.length > 0 ? `& ${cmdTokens[0]}${cmdTokens.length > 1 ? ` ${cmdTokens.slice(1).join(' ')}` : ''}` : ''
    return envPrefix ? `${envPrefix}; ${invocation}` : invocation
  }

  const quotePosix = (token: string) =>
    /^[A-Za-z0-9_./:=+-]+$/.test(token) ? token : `'${token.replace(/'/g, `'\\''`)}'`
  const envPrefix = envEntries.map(([k, v]) => `${k}=${quotePosix(v)}`).join(' ')
  const cmd = [request.command, ...args].map(quotePosix).join(' ')
  return envPrefix ? `${envPrefix} ${cmd}` : cmd
}
