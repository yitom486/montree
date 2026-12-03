import { describe, expect, it, vi } from 'vitest'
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
} from './app-updater-diagnostics'

describe('interpretUpdaterLog', () => {
  it('recognizes a differential download start from electron-updater', () => {
    expect(interpretUpdaterLog('Differential download: https://github.com/yitom486/montree/releases/download/v0.5.1/Montree-0.5.1.AppImage')).toBe(
      'differential',
    )
  })

  it('recognizes a full-package fallback after a failed differential attempt', () => {
    expect(interpretUpdaterLog('Cannot download differentially, fallback to full download: Error: unexpected end of file')).toBe(
      'full-fallback',
    )
  })

  it('ignores unrelated updater logs including blockmap prefetch', () => {
    expect(interpretUpdaterLog('Checking for update')).toBeNull()
    expect(
      interpretUpdaterLog('Download block maps (old: "https://example/old.blockmap", new: https://example/new.blockmap)'),
    ).toBeNull()
    expect(interpretUpdaterLog(undefined)).toBeNull()
  })
})

describe('reduceDownloadMode', () => {
  it('promotes unknown to differential, then latches on fallback', () => {
    expect(reduceDownloadMode('unknown', 'differential')).toBe('differential')
    expect(reduceDownloadMode('differential', 'full-fallback')).toBe('full-fallback')
    expect(reduceDownloadMode('full-fallback', 'differential')).toBe('full-fallback')
    expect(reduceDownloadMode('differential', null)).toBe('differential')
  })
})

describe('formatUpdateDownloadMessage', () => {
  it('describes download and completion for each mode', () => {
    expect(formatUpdateDownloadMessage('downloading', 'unknown')).toBe('正在下载更新…')
    expect(formatUpdateDownloadMessage('downloading', 'differential')).toBe('正在增量下载更新…')
    expect(formatUpdateDownloadMessage('downloading', 'full-fallback')).toBe('增量下载失败，已改为整包下载…')
    expect(formatUpdateDownloadMessage('downloaded', 'differential', '0.5.1')).toBe(
      'v0.5.1 已通过增量下载就绪，重启后即可启动新版本',
    )
    expect(formatUpdateDownloadMessage('downloaded', 'full-fallback', '0.5.1')).toBe(
      'v0.5.1 已整包下载就绪（增量下载已回退），重启后即可启动新版本',
    )
    expect(formatUpdateDownloadMessage('downloaded', 'unknown', '0.5.1')).toBe(
      'v0.5.1 安装包已就绪，重启后即可启动新版本',
    )
  })
})

describe('describeLinuxAutoUpdateAvailability', () => {
  it('is silent on Windows, macOS, and Linux AppImage', () => {
    expect(describeLinuxAutoUpdateAvailability({ platform: 'win32', env: {} })).toBeNull()
    expect(describeLinuxAutoUpdateAvailability({ platform: 'darwin', env: {} })).toBeNull()
    expect(describeLinuxAutoUpdateAvailability({ platform: 'linux', env: { APPIMAGE: '/opt/Montree.AppImage' } })).toBeNull()
  })

  it('allows Linux .deb package-type while explaining that Snap or unknown installs cannot use in-app updates', () => {
    expect(describeLinuxAutoUpdateAvailability({ platform: 'linux', env: {} }, 'deb')).toBeNull()

    const debUnknown = describeLinuxAutoUpdateAvailability({ platform: 'linux', env: {} })
    expect(debUnknown).toContain('不是 AppImage')
    expect(debUnknown).toContain('.deb')
    expect(debUnknown).toContain('GitHub Release')

    const snap = describeLinuxAutoUpdateAvailability({ platform: 'linux', env: { SNAP: '/snap/montree/current' } }, 'deb')
    expect(snap).toContain('Snap')
    expect(snap).toContain('AppImage')
  })
})

describe('Linux .deb elevation helpers', () => {
  it('normalizes package-type and parses NoNewPrivs from /proc/self/status', () => {
    expect(normalizeLinuxPackageType(' deb\n')).toBe('deb')
    expect(normalizeLinuxPackageType('RPM')).toBe('rpm')
    expect(normalizeLinuxPackageType('unknown')).toBeNull()

    expect(parseLinuxNoNewPrivs('Name:\tmontree\nNoNewPrivs:\t1\nSeccomp:\t0\n')).toBe(true)
    expect(parseLinuxNoNewPrivs('Name:\tbash\nNoNewPrivs:\t0\n')).toBe(false)
    expect(parseLinuxNoNewPrivs('')).toBe(false)
  })

  it('routes non-root NoNewPrivs .deb install through systemd-run --user + pkexec without shell wrapping', () => {
    const debPath = '/tmp/montree_0.5.0_amd64.deb'

    expect(
      buildLinuxDebInstallCommand({
        debPath,
        isRoot: true,
        hasNoNewPrivs: true,
        hasSystemdRun: true,
      }),
    ).toEqual({
      command: '/usr/bin/dpkg',
      args: ['-i', debPath],
      requiresPasswordPrompt: false,
    })

    const viaSystemd = buildLinuxDebInstallCommand({
      debPath,
      isRoot: false,
      hasNoNewPrivs: true,
      hasSystemdRun: true,
    })
    expect(viaSystemd.command).toBe('systemd-run')
    expect(viaSystemd.args).toContain('--user')
    expect(viaSystemd.args).toContain('/usr/bin/pkexec')
    expect(viaSystemd.args).toContain('--disable-internal-agent')
    expect(viaSystemd.args).toContain('/usr/bin/dpkg')
    expect(viaSystemd.args.slice(-2)).toEqual(['-i', debPath])
    expect(viaSystemd.requiresPasswordPrompt).toBe(true)

    const directPkexec = buildLinuxDebInstallCommand({
      debPath,
      isRoot: false,
      hasNoNewPrivs: false,
      hasSystemdRun: true,
    })
    expect(directPkexec).toEqual({
      command: '/usr/bin/pkexec',
      args: ['--disable-internal-agent', '/usr/bin/dpkg', '-i', debPath],
      requiresPasswordPrompt: true,
    })
  })

  it('classifies pkexec exit codes 0, 126, 127 and dpkg errors cleanly', () => {
    const debPath = '/tmp/montree_0.5.0_amd64.deb'
    expect(classifyLinuxDebInstallOutcome(0, '', debPath)).toEqual({ outcome: 'installed' })
    expect(classifyLinuxDebInstallOutcome(126, 'Request dismissed', debPath)).toMatchObject({
      outcome: 'cancelled',
      message: expect.stringContaining('已取消管理员授权'),
    })
    expect(classifyLinuxDebInstallOutcome(127, 'pkexec must be setuid root', debPath)).toMatchObject({
      outcome: 'error',
      message: expect.stringContaining(`sudo dpkg -i "${debPath}"`),
    })
    expect(classifyLinuxDebInstallOutcome(2, 'dpkg: error processing archive\ndependency problems', debPath)).toMatchObject({
      outcome: 'error',
      message: expect.stringContaining('dependency problems'),
    })
  })

  it('formats raw electron-updater pkexec errors into actionable Chinese messages', () => {
    expect(formatAppUpdateError('Command pkexec exited with code 126')).toContain('已取消管理员授权')
    expect(formatAppUpdateError('Command pkexec exited with code 127', '/tmp/a.deb')).toContain('sudo dpkg -i "/tmp/a.deb"')
    expect(formatAppUpdateError('Command pkexec exited with code 127')).toContain('AppImage')
    expect(formatAppUpdateError('net::ERR_TIMED_OUT')).toBe('net::ERR_TIMED_OUT')
  })
})

describe('createUpdaterLogger', () => {
  it('forwards logs to the previous logger and reports each message', () => {
    const previous = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    }
    const onMessage = vi.fn()
    const logger = createUpdaterLogger(previous, onMessage)

    logger.info('Differential download: https://example/app.AppImage')
    logger.error('Cannot download differentially, fallback to full download: boom')
    logger.debug?.('download range: bytes=0-1')

    expect(onMessage).toHaveBeenCalledWith('info', 'Differential download: https://example/app.AppImage')
    expect(onMessage).toHaveBeenCalledWith('error', 'Cannot download differentially, fallback to full download: boom')
    expect(previous.info).toHaveBeenCalledWith('Differential download: https://example/app.AppImage')
    expect(previous.error).toHaveBeenCalledWith('Cannot download differentially, fallback to full download: boom')
    expect(previous.debug).toHaveBeenCalledWith('download range: bytes=0-1')
  })
})
