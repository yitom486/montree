import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { _electron as electron, type ElectronApplication } from '@playwright/test'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// Electron resolves package.json#main. A JS file argument is also picked up
// by Montree's document open queue and can cover the toolbar with an error.
const APP_ROOT = path.resolve(__dirname, '../../../..')

export async function launchBuiltApp(
  extraEnv: Record<string, string> = {},
): Promise<ElectronApplication> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'montree-e2e-'))
  const electronTestArgs =
    process.platform === 'win32' && process.env.E2E_NATIVE_RENDERER !== '1' ? ['--disable-gpu', '--in-process-gpu', '--no-sandbox'] : ([] as string[])
  // 高 DPI 回归：E2E_DEVICE_SCALE_FACTOR=1.25/1.5 模拟 Windows 125%/150% 缩放
  const scale = process.env.E2E_DEVICE_SCALE_FACTOR?.trim()
  if (scale) electronTestArgs.push(`--force-device-scale-factor=${scale}`, '--high-dpi-support=1')
  const packagedExecutable = process.env.E2E_PACKAGED_EXE?.trim()
  const env = { ...process.env, ...extraEnv }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({
    ...(packagedExecutable ? { executablePath: path.resolve(packagedExecutable) } : {}),
    // E2E exercises DOM/IPC behavior and must also run on Windows hosts without
    // a usable GPU/sandbox runtime; keep the test target deterministic there.
    args: [...electronTestArgs, ...(packagedExecutable ? [] : [APP_ROOT]), `--user-data-dir=${userDataDir}`],
    env,
  })

  app.on('close', () => {
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true })
    } catch {}
  })

  return app
}
