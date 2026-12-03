import { describe, expect, it, vi } from 'vitest'
import {
  createUpdaterLogger,
  describeLinuxAutoUpdateAvailability,
  formatUpdateDownloadMessage,
  interpretUpdaterLog,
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

  it('explains that .deb and Snap installs cannot use in-app updates', () => {
    const deb = describeLinuxAutoUpdateAvailability({ platform: 'linux', env: {} })
    expect(deb).toContain('不是 AppImage')
    expect(deb).toContain('.deb')
    expect(deb).toContain('GitHub Release')

    const snap = describeLinuxAutoUpdateAvailability({ platform: 'linux', env: { SNAP: '/snap/montree/current' } })
    expect(snap).toContain('Snap')
    expect(snap).toContain('AppImage')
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
