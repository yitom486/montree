import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  augmentEnvWithUserBinDirs,
  bunNotInstalledMessage,
  ensureBunForCommand,
  probeBunRuntime,
  resolveBunBin,
  runtimeCommandNeedsBun,
} from './bun-runtime'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('bun-runtime 路径探测与环境变量补全', () => {
  it('runtimeCommandNeedsBun 识别裸命令名、完整路径与 Windows 扩展名', () => {
    expect(runtimeCommandNeedsBun('bunx')).toBe(true)
    expect(runtimeCommandNeedsBun('bun')).toBe(true)
    expect(runtimeCommandNeedsBun('/home/tty123/.bun/bin/bunx')).toBe(true)
    expect(runtimeCommandNeedsBun('C:\\Users\\demo\\.bun\\bin\\bunx.exe')).toBe(true)
    expect(runtimeCommandNeedsBun('bunx.cmd')).toBe(true)
    expect(runtimeCommandNeedsBun('opencode')).toBe(false)
    expect(runtimeCommandNeedsBun('node')).toBe(false)
  })

  it('Linux 桌面环境 PATH 缺失 ~/.bun/bin 时仍可定位到 bun 与 bunx', () => {
    const home = '/home/gui-user'
    const existing = new Set([`${home}/.bun/bin/bun`, `${home}/.bun/bin/bunx`])
    const overrides = {
      platform: 'linux' as const,
      home,
      env: { PATH: '/usr/local/bin:/usr/bin:/bin' },
      existsSync: (p: string) => existing.has(p),
    }

    expect(resolveBunBin('bun', overrides)).toBe(`${home}/.bun/bin/bun`)
    expect(resolveBunBin('bunx', overrides)).toBe(`${home}/.bun/bin/bunx`)
  })

  it('Windows 环境可识别 USERPROFILE/.bun/bin 与 LOCALAPPDATA/bun/bin', () => {
    const userHome = 'C:\\Users\\demo'
    const localBun = 'C:\\Users\\demo\\AppData\\Local\\bun\\bin\\bunx.exe'
    const existing = new Set([`${userHome}\\.bun\\bin\\bun.exe`, localBun])

    expect(
      resolveBunBin('bun', {
        platform: 'win32',
        home: userHome,
        env: { Path: 'C:\\Windows\\System32' },
        existsSync: (p) => existing.has(p),
      }),
    ).toBe(`${userHome}\\.bun\\bin\\bun.exe`)

    expect(
      resolveBunBin('bunx', {
        platform: 'win32',
        home: userHome,
        env: { LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local', Path: 'C:\\Windows\\System32' },
        existsSync: (p) => existing.has(p),
      }),
    ).toBe(localBun)
  })

  it('未安装时返回 null', () => {
    expect(
      resolveBunBin('bun', {
        platform: 'linux',
        home: '/home/nobody',
        env: { PATH: '/usr/bin:/bin' },
        existsSync: () => false,
      }),
    ).toBeNull()
  })

  it('augmentEnvWithUserBinDirs 仅追加存在且缺失的用户级工具目录，保留原有顺序且不重复', () => {
    const home = makeTempDir('montree-bun-env-')
    const bunBinDir = join(home, '.bun', 'bin')
    const opencodeBinDir = join(home, '.opencode', 'bin')
    const localBinDir = join(home, '.local', 'bin')
    mkdirSync(bunBinDir, { recursive: true })
    mkdirSync(opencodeBinDir, { recursive: true })
    mkdirSync(localBinDir, { recursive: true })

    const updated = augmentEnvWithUserBinDirs(
      { HOME: home, PATH: `/usr/bin:${localBinDir}/` },
      { platform: 'linux', home },
    )

    const segments = (updated.PATH ?? '').split(':')
    expect(segments[0]).toBe('/usr/bin')
    expect(segments[1]).toBe(`${localBinDir}/`)
    expect(segments).toContain(bunBinDir)
    expect(segments).toContain(opencodeBinDir)
    expect(segments.filter((s) => s.replace(/\/$/, '') === localBinDir)).toHaveLength(1)
  })

  it('Windows 上沿用 Path 键名并忽略大小写去重', () => {
    const existing = new Set(['C:\\Users\\demo\\.bun\\bin'])
    const updated = augmentEnvWithUserBinDirs(
      { Path: 'C:\\Windows;c:\\users\\demo\\.bun\\bin\\' },
      {
        platform: 'win32',
        home: 'C:\\Users\\demo',
        existsSync: (p) => existing.has(p),
      },
    )

    expect(updated.Path).toBe('C:\\Windows;c:\\users\\demo\\.bun\\bin\\')
    expect(updated.PATH).toBeUndefined()
  })

  it('POSIX 桌面受限 PATH 下，probeBunRuntime 与 ensureBunForCommand 可通过 BUN_INSTALL 真实探测到 bun', async () => {
    if (process.platform === 'win32') return

    const home = makeTempDir('montree-bun-probe-')
    const bunInstall = join(home, '.bun')
    const bunBinDir = join(bunInstall, 'bin')
    mkdirSync(bunBinDir, { recursive: true })
    const fakeBun = join(bunBinDir, 'bun')
    writeFileSync(fakeBun, '#!/bin/sh\necho "1.4.4-test"\n', 'utf8')
    chmodSync(fakeBun, 0o755)

    vi.stubEnv('HOME', home)
    vi.stubEnv('BUN_INSTALL', bunInstall)
    vi.stubEnv('PATH', '/bin:/usr/bin')

    const status = await probeBunRuntime()
    expect(status).toEqual({ installed: true, version: '1.4.4-test' })

    const ensured = await ensureBunForCommand('bunx')
    expect(ensured.ok).toBe(true)
    expect((process.env.PATH ?? '').split(':')).toContain(bunBinDir)
  })

  it('存在 fnm / volta / npm-global 目录时一并补入 PATH，且缺失提示不写死单一运行时', () => {
    const home = makeTempDir('montree-node-managers-')
    const fnmDir = join(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin')
    const voltaDir = join(home, '.volta', 'bin')
    mkdirSync(fnmDir, { recursive: true })
    mkdirSync(voltaDir, { recursive: true })

    const updated = augmentEnvWithUserBinDirs(
      { HOME: home, PATH: '/usr/bin' },
      { platform: 'linux', home },
    )
    const segments = (updated.PATH ?? '').split(':')
    expect(segments).toContain(fnmDir)
    expect(segments).toContain(voltaDir)
    expect(segments).not.toContain(join(home, '.npm-global', 'bin'))
    expect(bunNotInstalledMessage()).not.toContain('Codex')
    expect(bunNotInstalledMessage()).toContain('bunx')
  })
})
