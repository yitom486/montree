import type { BrowserWindow, Session } from 'electron'

/**
 * 嵌入式外部网页（原网页模式 / 外部资源槽位 / 资讯源登录窗）共享安全边界：
 * - 权限默认拒绝，仅放行 http(s) 下的全屏与无害剪贴板写入（clipboard-sanitized-write）；
 * - 显式拦截麦克风/摄像头、定位、通知、剪贴板读取、屏幕共享、USB/HID/串口/蓝牙及外链调起；
 * - 递归加固由 window.open() 放行的 OAuth / 登录弹窗，禁止二次弹窗逃逸或跳往非安全协议。
 *
 * 注意：本文件仅使用 `import type` 引入 Electron 类型，保持零运行时依赖以便单测隔离。
 */
export const ALLOWED_EXTERNAL_WEB_PERMISSIONS = new Set<string>([
  'fullscreen',
  'clipboard-sanitized-write',
])

export function isAllowedExternalWebPermission(
  permission: string,
  requestingUrlOrOrigin?: string,
): boolean {
  if (!ALLOWED_EXTERNAL_WEB_PERMISSIONS.has(permission)) {
    return false
  }
  const raw = typeof requestingUrlOrOrigin === 'string' ? requestingUrlOrOrigin.trim() : ''
  if (!raw) return true
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

const hardenedSessions = new WeakSet<object>()

export type ExternalSessionLike = Pick<Session, 'setPermissionRequestHandler'> &
  Partial<
    Pick<
      Session,
      | 'setPermissionCheckHandler'
      | 'setDevicePermissionHandler'
      | 'setDisplayMediaRequestHandler'
      | 'setBluetoothPairingHandler'
    >
  >

/**
 * 为外部网页持久化 Session 挂载默认拒绝权限策略（按 Session 实例幂等执行）。
 * Electron 默认会在未设置 handler 时自动批准网页权限请求，因此必须显式收口。
 */
export function hardenExternalWebSession(ses: ExternalSessionLike | null | undefined): void {
  if (!ses || typeof ses !== 'object') return
  if (hardenedSessions.has(ses)) return
  hardenedSessions.add(ses)

  if (typeof ses.setPermissionRequestHandler === 'function') {
    ses.setPermissionRequestHandler((_webContents, permission, callback, details) => {
      const requestingUrl =
        details && typeof details === 'object' && 'requestingUrl' in details
          ? String((details as { requestingUrl?: unknown }).requestingUrl ?? '')
          : undefined
      callback(isAllowedExternalWebPermission(permission, requestingUrl))
    })
  }

  if (typeof ses.setPermissionCheckHandler === 'function') {
    ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) =>
      isAllowedExternalWebPermission(permission, requestingOrigin),
    )
  }

  if (typeof ses.setDevicePermissionHandler === 'function') {
    ses.setDevicePermissionHandler(() => false)
  }

  if (typeof ses.setDisplayMediaRequestHandler === 'function') {
    ses.setDisplayMediaRequestHandler((_request, callback) => {
      callback({})
    })
  }

  if (typeof ses.setBluetoothPairingHandler === 'function') {
    ses.setBluetoothPairingHandler((_details, callback) => {
      callback({ confirmed: false })
    })
  }
}

export interface ExternalPopupGuardOptions {
  partition: string
  isAllowedNavigation: (url: string) => boolean
  isAllowedPopup?: (url: string) => boolean
  maxDepth?: number
  depth?: number
}

function isDefaultPublicHttpsUrl(url: string): boolean {
  return /^https:\/\//i.test(url.trim())
}

/**
 * 为通过 `setWindowOpenHandler` 放行的 OAuth / 登录子窗口挂载导航、重定向与嵌套弹窗守卫。
 */
export function attachExternalPopupGuards(
  childWindow: BrowserWindow,
  options: ExternalPopupGuardOptions,
): void {
  if (!childWindow || typeof childWindow.isDestroyed === 'function' && childWindow.isDestroyed()) {
    return
  }
  const depth = options.depth ?? 1
  const maxDepth = options.maxDepth ?? 2
  const allowPopup = options.isAllowedPopup ?? isDefaultPublicHttpsUrl

  if (typeof childWindow.removeMenu === 'function') {
    childWindow.removeMenu()
  }

  const wc = childWindow.webContents
  if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return

  if (typeof wc.on === 'function') {
    wc.on('will-navigate', (event, url) => {
      if (!options.isAllowedNavigation(url)) {
        event.preventDefault()
      }
    })

    wc.on('will-redirect', (details) => {
      if (!details.isMainFrame) return
      if (!options.isAllowedNavigation(details.url)) {
        details.preventDefault()
      }
    })

    wc.on('did-create-window', (nestedWin) => {
      attachExternalPopupGuards(nestedWin, {
        ...options,
        depth: depth + 1,
      })
    })
  }

  if (typeof wc.setWindowOpenHandler === 'function') {
    wc.setWindowOpenHandler(({ url, disposition }) => {
      if (disposition === 'foreground-tab' || disposition === 'background-tab') {
        if (options.isAllowedNavigation(url)) {
          void wc.loadURL(url).catch(() => undefined)
        }
        return { action: 'deny' }
      }
      if (depth >= maxDepth || !allowPopup(url)) {
        return { action: 'deny' }
      }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          webPreferences: {
            partition: options.partition,
            sandbox: true,
            nodeIntegration: false,
            contextIsolation: true,
            webSecurity: true,
          },
        },
      }
    })
  }
}

/**
 * 清理默认 Chromium UA 中的 `Electron/<ver>` 与 `Montree/<ver>` 标识，
 * 避免依赖标准浏览器 UA 校验的外部站点（如 Cloudflare / OpenResty / 登录站）误判。
 */
export function sanitizeExternalBrowserUserAgent(ua: string): string {
  return ua
    .replace(/\s+(?:Electron|Montree)\/[^\s]+/gi, '')
    .replace(/^(?:Electron|Montree)\/[^\s]+\s*/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

const SENSITIVE_DIAGNOSTICS_QUERY_KEY = /(?:^|[_-])(?:token|auth|key|secret|password|passwd|session|cookie|ticket|code|sig|signature)(?:$|[_-])/i

/**
 * 脱敏诊断日志里的 URL：剔除基础认证凭据并打码常见敏感 query 参数，不泄露开发态密钥。
 */
export function redactDiagnosticsUrl(rawUrl: string): string {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    parsed.username = ''
    parsed.password = ''
    let mutated = false
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_DIAGNOSTICS_QUERY_KEY.test(key)) {
        parsed.searchParams.set(key, '[redacted]')
        mutated = true
      }
    }
    return mutated || parsed.href !== trimmed ? parsed.toString() : trimmed
  } catch {
    return trimmed.slice(0, 500)
  }
}

/**
 * 清洗原网页触发下载时的建议文件名：剔除路径穿越、控制字符、前导点与系统保留字符。
 */
export function sanitizeWebDocDownloadFilename(rawName: string): string {
  let decoded = String(rawName ?? '').trim()
  try {
    if (/%[0-9a-f]{2}/i.test(decoded)) {
      decoded = decodeURIComponent(decoded)
    }
  } catch {
    // 保留原始文本
  }
  const base = decoded.split(/[\\/]/).pop() ?? ''
  // eslint-disable-next-line no-control-regex
  const cleaned = base
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'download.bin'
  }
  return cleaned
}
