import { disposeAllTypst } from './ipc/typst-handlers'
import { initializeAgentResources } from './services/acp/agent-resources'
import { agentResourceTemplateDir } from './services/acp/native-binding'
import { app, BrowserWindow, crashReporter } from 'electron'
import path from 'node:path'
import { existsSync, statSync } from 'node:fs'
import { IPC } from '@montree/contracts'
import { createWindow } from './window/create-window'
import { extractExternalFilePaths, pendingExternalFiles } from './window/external-file'
import { installAppMenu } from './window/app-menu'
import { registerIpcHandlers } from './ipc/register-handlers'
import { registerHtmlPreviewScheme } from './ipc/html-preview-handlers'
import { workspaceTerminals } from './services/terminal-runtime'
import { initAppUpdater } from './services/app-updater'
import { disposeAllAcp } from './services/acp/acp-client'
import { disposeAllResourceBrowsers } from './services/resource-slots/resource-browser-manager'
import { disposeAllWebDocBrowsers } from './services/web-doc/web-doc-browser-manager'
import { configureAcpDiagnostics } from './services/acp/mcp/diagnostics'
import { closeAllBookDbs } from './services/book-db/open-book-db'
import { disposeAllWorkspaceWatches } from './services/workspace-watcher'
import { syncManager } from './services/sync/sync-manager'
import { syncUserToolchainProcessPath } from './services/bun-runtime'
import { weavonRuntime } from './services/weavon-runtime'

// HTML 预览独立源协议须在 ready 之前声明特权
registerHtmlPreviewScheme()

// 全局禁用 <webview> 标签挂载，所有外部网页必须走主进程受控 WebContentsView
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
})

// 注册应用自定义深度协议 montree://
if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('montree', process.execPath, [path.resolve(process.argv[1] ?? '')])
  }
} else {
  app.setAsDefaultProtocolClient('montree')
}

// 开发环境下隔离应用数据目录，避免与已安装的正式版互相冲突锁定或污染数据；若命令行显式传入了 --user-data-dir 则优先遵循
if (!app.isPackaged) {
  const customUserDataArg = process.argv.find((arg) => arg.startsWith('--user-data-dir='))
  if (customUserDataArg) {
    const customDir = customUserDataArg.slice('--user-data-dir='.length).trim()
    if (customDir) {
      app.setPath('userData', customDir)
    }
  } else {
    app.setPath('userData', path.join(app.getPath('appData'), 'montree-dev'))
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  // Start before any renderer. Native dumps stay on this device.
  try {
    crashReporter.start({ uploadToServer: false })
  } catch (error) {
    console.warn('[crash-reporter] 本地崩溃记录初始化失败', error)
  }

  app.on('second-instance', (_event, commandLine) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
      const deepLink = commandLine.find((arg) => arg.startsWith('montree://'))
      if (deepLink) {
        win.webContents.send(IPC.APP_GLOBAL_ACTION, `deep-link:${deepLink}`)
      }
      // 资源管理器“打开方式”的文件路径只入队，由渲染进程取走打开；
      // 此前这里直接丢弃，是外部双击永远落回主页的原因
      queueExternalFiles(commandLine)
    }
  })
}

/** 命令行文件参数入队；不存在或非普通文件一律忽略 */
function queueExternalFiles(commandLine: readonly string[]): void {
  for (const filePath of extractExternalFilePaths(commandLine, isRegularFile)) {
    pendingExternalFiles.push(filePath)
  }
}

function isRegularFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile()
  } catch {
    return false
  }
}

// macOS：Dock/访达 open-file（可能早于 whenReady，先入队）
app.on('open-file', (event, filePath) => {
  event.preventDefault()
  pendingExternalFiles.push(filePath)
})

app.on('open-url', (event, url) => {
  event.preventDefault()
  const win = BrowserWindow.getAllWindows()[0]
  if (win && !win.isDestroyed()) {
    win.webContents.send(IPC.APP_GLOBAL_ACTION, `deep-link:${url}`)
  }
})

app.whenReady().then(async () => {
  // 桌面图标启动时可能未加载 ~/.zshrc 等交互 shell 配置，预先补齐存在的用户级工具目录（~/.bun/bin 等）
  syncUserToolchainProcessPath()
  try {
    await initializeAgentResources(agentResourceTemplateDir(app.getAppPath(), app.isPackaged), app.getPath('home'))
  } catch (error) {
    console.warn('[agent] 无法初始化 .montree 规则与技能目录', { code: (error as NodeJS.ErrnoException).code })
  }
  configureAcpDiagnostics(path.join(app.getPath('userData'), 'logs'))
  weavonRuntime.configure(path.join(app.getPath('userData'), 'weavon-jobs'))
  installAppMenu()
  registerIpcHandlers()
  initAppUpdater()
  createWindow()
  // 冷启动同样可能带文件参数（应用未运行时双击文件）
  queueExternalFiles(process.argv)
  syncManager.initAutoSync()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

let drainingWeavon = false
let weavonQuitReady = false
app.on('before-quit', (event) => {
  if (!weavonQuitReady) {
    if (drainingWeavon) {
      event.preventDefault()
      return
    }
    const drain = weavonRuntime.stop()
    if (drain) {
      event.preventDefault()
      drainingWeavon = true
      // Prefer completing cleanup, but never hold up application exit indefinitely.
      const deadline = setTimeout(finish, 2000)
      function finish(): void {
        if (weavonQuitReady) return
        clearTimeout(deadline)
        weavonQuitReady = true
        app.quit()
      }
      void drain.then(finish)
      return
    }
    weavonQuitReady = true
  }
  workspaceTerminals.dispose()
  closeAllBookDbs()
  disposeAllAcp()
  disposeAllTypst()
  disposeAllResourceBrowsers()
  disposeAllWebDocBrowsers()
})

app.on('window-all-closed', () => {
  workspaceTerminals.dispose()
  disposeAllWorkspaceWatches()
  disposeAllAcp()
  disposeAllTypst()
  disposeAllResourceBrowsers()
  disposeAllWebDocBrowsers()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
