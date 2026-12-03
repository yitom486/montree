import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { launchBuiltApp } from './helpers/launch-app'
import { screenshotWithoutToasts } from './helpers/screenshot'

function readRpcLog(logFile: string): Array<{ method: string; params: Record<string, unknown> | null }> {
  if (!existsSync(logFile)) return []
  return readFileSync(logFile, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> | null })
}

async function saveShot(target: Page | import('@playwright/test').Locator, outputPath: string, fileName: string): Promise<void> {
  await screenshotWithoutToasts(target, outputPath)
  const extraDir = process.env.E2E_SAVE_SHOTS_DIR?.trim()
  if (extraDir) {
    mkdirSync(extraDir, { recursive: true })
    copyFileSync(outputPath, join(extraDir, fileName))
  }
}

test.describe('Codex 原生传输与 Wave 3 控制面 E2E', () => {
  test('覆盖连接、实时配额刷新与告警、运行时状态条、轮中纠偏及压缩/分支/回退全链路', async ({}, info) => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'montree-codex-native-e2e-'))
    const workspace = join(tempRoot, 'workspace')
    const codexHome = join(tempRoot, 'codex-home')
    const binDir = join(tempRoot, 'bin')
    const logFile = join(tempRoot, 'codex-rpc.ndjson')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(codexHome, { recursive: true })
    mkdirSync(binDir, { recursive: true })

    writeFileSync(join(workspace, 'notes.md'), '# Codex 原生 E2E 文档\n\n测试正文内容。\n', 'utf8')
    writeFileSync(
      join(codexHome, 'auth.json'),
      JSON.stringify({ tokens: { access_token: 'e2e-mock-access-token' } }),
      'utf8',
    )

    const fixturePath = resolve('apps/desktop/e2e/fixtures/mock-codex-app-server.cjs')
    if (process.platform === 'win32') {
      writeFileSync(
        join(binDir, 'codex.cmd'),
        `@echo off\r\n"${process.execPath}" "${fixturePath}" %*\r\n`,
        'utf8',
      )
    } else {
      const shimPath = join(binDir, 'codex')
      writeFileSync(
        shimPath,
        `#!/bin/sh\nexec "${process.execPath}" "${fixturePath}" "$@"\n`,
        'utf8',
      )
      chmodSync(shimPath, 0o755)
    }

    const app = await launchBuiltApp({
      E2E_AUTO_OPEN_PATH: workspace,
      CODEX_HOME: codexHome,
      PATH: `${binDir}${delimiter}${process.env.PATH ?? ''}`,
      E2E_CODEX_LOG_FILE: logFile,
    })

    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page.waitForTimeout(3000)

      await page.evaluate(() => {
        const win = window as unknown as { electronAPI?: { windowScopeId?: string } }
        const scopeId = win.electronAPI?.windowScopeId
        const scopeSuffix = scopeId && scopeId !== 'main' ? ':' + scopeId : ''
        const meta = {
          panelOpen: true,
          hudDisplayMode: 'docked',
          selectedRuntimeId: 'codex-native',
          activeThreadId: 'native-e2e',
        }
        localStorage.setItem('markdown-editor-ui', JSON.stringify({ version: 0, state: { theme: 'dark' } }))
        localStorage.setItem('montree-acp-ui' + scopeSuffix, JSON.stringify({ version: 0, state: meta }))
        localStorage.setItem('montree-acp-metadata/v2' + scopeSuffix, JSON.stringify({ state: meta }))
        localStorage.setItem(
          'montree-chat-session/v1' + scopeSuffix,
          JSON.stringify({
            version: 1,
            authorityVersion: 1,
            snapshot: {
              threads: [
                {
                  id: 'native-e2e',
                  hostThreadId: 'native-e2e',
                  runtimeId: 'codex-native',
                  title: '原生控制面回归',
                  feed: { messages: [], turnSettled: false },
                },
              ],
              activeThreadId: 'native-e2e',
              modelConfig: { runtimeId: 'codex-native' },
            },
          }),
        )
        location.reload()
      })
      await page.waitForLoadState('domcontentloaded')

      const panel = page.locator('[data-testid="agent-panel"]:visible').first()
      await expect(panel).toBeVisible({ timeout: 15_000 })

      const runtimeTrigger = panel.locator('button[title*="点击切换 Agent 运行时"]')
      await expect(runtimeTrigger).toContainText('Codex 原生')

      // a. 连接 codex-native（通过 PATH shim 命中 mock-codex-app-server）
      await panel.locator('button[title="连接"]').click()
      await expect(panel.getByRole('button', { name: '已连接，查看 MCP 与工具详情' })).toBeVisible({
        timeout: 15_000,
      })

      // b. 实时配额读取、手动刷新与低配额告警图标
      await runtimeTrigger.click()
      await expect(page.getByText('ChatGPT plus')).toBeVisible()
      await expect(page.getByText(/5h limit：剩余 88%/)).toBeVisible()
      await expect(page.getByText(/Weekly limit：剩余 75%/)).toBeVisible()
      await page.waitForTimeout(250)
      await saveShot(page, info.outputPath('native-quota-dropdown.png'), 'native-quota-dropdown.png')

      await page.getByRole('button', { name: '刷新配额', exact: true }).click()
      await expect(page.getByText(/5h limit：剩余 8%/)).toBeVisible()
      await expect(page.getByText(/Weekly limit：剩余 40%/)).toBeVisible()

      await page.keyboard.press('Escape')
      const quotaAlertIcon = panel.getByLabel('配额告警')
      const connectedIcon = panel.getByRole('button', { name: '已连接，查看 MCP 与工具详情' })
      const disconnectBtn = panel.locator('button[title="断开"]')
      await expect(quotaAlertIcon).toBeVisible()
      const [alertBox, connectedBox, disconnectBox] = await Promise.all([
        quotaAlertIcon.boundingBox(),
        connectedIcon.boundingBox(),
        disconnectBtn.boundingBox(),
      ])
      expect(alertBox!.x + alertBox!.width).toBeLessThanOrEqual(connectedBox!.x + 1)
      expect(connectedBox!.x + connectedBox!.width).toBeLessThanOrEqual(disconnectBox!.x + 1)

      // c. 运行时状态条（子代理芯片 + 可关闭配额通知）、轮中纠偏（turn/steer）与聊天流零污染
      const input = panel.locator('textarea')
      await input.fill('steer-demo')
      await panel.getByRole('button', { name: '发送', exact: true }).click()

      const statusBar = panel.locator('[data-slot="agent-runtime-status-bar"]')
      await expect(statusBar).toBeVisible()
      await expect(statusBar).toContainText('检索章节目录')
      await expect(statusBar).toContainText('5 小时配额接近上限')

      const stopBtn = panel.getByRole('button', { name: '停止', exact: true })
      await expect(stopBtn).toBeVisible()

      await input.fill('只输出三条结论')
      const steerBtn = panel.getByRole('button', { name: '中途引导', exact: true })
      await expect(steerBtn).toBeVisible()
      await expect(stopBtn).toBeVisible()
      await saveShot(panel, info.outputPath('native-midturn-steer-statusbar.png'), 'native-midturn-steer-statusbar.png')

      // 关闭瞬态提示横幅：配额提示消失，并行子代理芯片保留
      await statusBar.getByRole('button', { name: '关闭提示', exact: true }).click()
      await expect(statusBar).not.toContainText('5 小时配额接近上限')
      await expect(statusBar).toContainText('检索章节目录')

      // 点击中途引导发送 turn/steer 完成当前回合，且不撕裂或裁剪已有流式正文
      await steerBtn.click()
      await expect(statusBar).toContainText('已注入中途引导：只输出三条结论', { timeout: 10_000 })
      const lastResponse = panel.locator('[data-slot="streaming-response"]').last()
      await expect(lastResponse).toContainText('正在分析…', { timeout: 10_000 })
      await expect(lastResponse).toContainText('已按引导收敛：只输出三条结论', { timeout: 10_000 })
      await expect(panel.getByRole('button', { name: '发送', exact: true })).toBeVisible()

      // 验证 RPC 日志里记录了真实 turn/steer 且携带引导内容
      await expect
        .poll(() =>
          readRpcLog(logFile).some(
            (entry) =>
              entry.method === 'turn/steer' &&
              Array.isArray(entry.params?.input) &&
              entry.params.input.some(
                (block) => typeof block?.text === 'string' && block.text.includes('只输出三条结论'),
              ),
          ),
        )
        .toBe(true)

      // 验证瞬态信号与中途引导状态提示未污染消息历史列表
      const messageListText = await panel.locator('[data-acp-probe="message-list"]').innerText()
      expect(messageListText).not.toContain('5 小时配额接近上限')
      expect(messageListText).not.toContain('已注入中途引导：只输出三条结论')

      // d. 溢出菜单控制面：压缩上下文 / 分支当前对话 / 回退上一轮
      const moreBtn = panel.getByRole('button', { name: '更多面板操作', exact: true })
      await moreBtn.click()
      const compactItem = page.getByRole('menuitem', { name: '压缩上下文', exact: true })
      const forkItem = page.getByRole('menuitem', { name: '分支当前对话', exact: true })
      const rewindItem = page.getByRole('menuitem', { name: '回退上一轮', exact: true })
      await expect(compactItem).toBeVisible()
      await expect(forkItem).toBeVisible()
      await expect(rewindItem).toBeVisible()
      await page.waitForTimeout(250)
      await saveShot(page, info.outputPath('native-overflow-menu.png'), 'native-overflow-menu.png')

      await compactItem.click()
      await expect
        .poll(() => readRpcLog(logFile).some((entry) => entry.method === 'thread/compact/start'))
        .toBe(true)

      await moreBtn.click()
      await page.getByRole('menuitem', { name: '分支当前对话', exact: true }).click()
      await expect
        .poll(() => readRpcLog(logFile).some((entry) => entry.method === 'thread/fork'))
        .toBe(true)

      // 分支后的新线程直接发送消息，应路由到分支 threadId (thr-forked)
      await input.fill('hello-fork')
      await panel.getByRole('button', { name: '发送', exact: true }).click()
      await expect(panel.locator('[data-slot="streaming-response"]').last()).toContainText(
        'THREAD:thr-forked|ECHO:hello-fork',
        { timeout: 10_000 },
      )

      await moreBtn.click()
      await page.getByRole('menuitem', { name: '回退上一轮', exact: true }).click()
      await expect
        .poll(() =>
          readRpcLog(logFile).some(
            (entry) => entry.method === 'thread/turns/list' && entry.params?.threadId === 'thr-forked',
          ),
        )
        .toBe(true)
      await expect
        .poll(() =>
          readRpcLog(logFile).some(
            (entry) => entry.method === 'thread/revert' && entry.params?.threadId === 'thr-forked',
          ),
        )
        .toBe(true)
    } finally {
      await app.close().catch(() => {})
      rmSync(tempRoot, { recursive: true, force: true })
    }
  })
})
