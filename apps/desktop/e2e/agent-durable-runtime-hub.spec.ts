import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { test, expect } from '@playwright/test'
import { launchBuiltApp } from './helpers/launch-app'

function readRpcLog(logFile: string): Array<{ method: string; params: Record<string, unknown> | null }> {
  if (!existsSync(logFile)) return []
  return readFileSync(logFile, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> | null })
}

function createCliShim(binDir: string, name: string, fixturePath: string): string {
  if (process.platform === 'win32') {
    const shimPath = join(binDir, `${name}.cmd`)
    writeFileSync(shimPath, `@echo off\r\n"${process.execPath}" "${fixturePath}" %*\r\n`, 'utf8')
    return shimPath
  }
  const shimPath = join(binDir, name)
  writeFileSync(shimPath, `#!/bin/sh\nexec "${process.execPath}" "${fixturePath}" "$@"\n`, 'utf8')
  chmodSync(shimPath, 0o755)
  return shimPath
}

test.describe('多运行时持久连接池与后台并发任务 E2E', () => {
  test('运行中切 Agent 不断线、并发对话互不串流、零重连切回、重载自动水合及一键断开全部', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'montree-durable-hub-e2e-'))
    const workspace = join(tempRoot, 'workspace')
    const codexHome = join(tempRoot, 'codex-home')
    const binDir = join(tempRoot, 'bin')
    const logFile = join(tempRoot, 'codex-rpc.ndjson')
    const gateFile = join(tempRoot, 'codex-finish.gate')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(codexHome, { recursive: true })
    mkdirSync(binDir, { recursive: true })

    writeFileSync(join(workspace, 'notes.md'), '# Durable Hub E2E\n\n测试正文。\n', 'utf8')
    writeFileSync(
      join(codexHome, 'auth.json'),
      JSON.stringify({ tokens: { access_token: 'e2e-mock-access-token' } }),
      'utf8',
    )

    const codexFixture = resolve('apps/desktop/e2e/fixtures/mock-codex-app-server.cjs')
    const agyFixture = resolve('apps/desktop/e2e/fixtures/mock-window-agent.cjs')
    createCliShim(binDir, 'codex', codexFixture)
    const agyBin = createCliShim(binDir, 'agy', agyFixture)

    // On Windows the runtime probes codex.exe across PATH before codex.cmd.
    // Keep the real CLI out of the mock process even when the developer has it installed.
    const fixturePath = [binDir, ...(process.env.PATH ?? '').split(delimiter).filter(dir =>
      process.platform !== 'win32' || !existsSync(join(dir, 'codex.exe')),
    )].join(delimiter)
    const app = await launchBuiltApp({
      E2E_AUTO_OPEN_PATH: workspace,
      CODEX_HOME: codexHome,
      AGY_BIN: agyBin,
      PATH: fixturePath,
      ...(process.platform === 'win32' ? { Path: fixturePath } : {}),
      E2E_CODEX_LOG_FILE: logFile,
      E2E_CODEX_GATE_FILE: gateFile,
    })

    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page.waitForTimeout(2500)

      await page.evaluate(() => {
        const win = window as unknown as { electronAPI?: { windowScopeId?: string } }
        const scopeId = win.electronAPI?.windowScopeId
        const scopeSuffix = scopeId && scopeId !== 'main' ? ':' + scopeId : ''
        const meta = {
          panelOpen: true,
          hudDisplayMode: 'docked',
          selectedRuntimeId: 'codex-native',
          runtimeSelectionExplicit: true,
          activeThreadId: 'durable-codex-thread',
        }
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
                  id: 'durable-codex-thread',
                  hostThreadId: 'durable-codex-thread',
                  runtimeId: 'codex-native',
                  title: 'ChatGPT 后台长任务',
                  feed: { messages: [], turnSettled: false },
                },
              ],
              activeThreadId: 'durable-codex-thread',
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
      await expect(runtimeTrigger).toContainText('ChatGPT 原生')

      // 1. 连接 ChatGPT 原生并启动后台长任务（等待 gateFile 才结束）
      await panel.locator('button[title="连接"]').click()
      await expect(panel.getByRole('button', { name: '已连接，查看 MCP 与工具详情' })).toBeVisible({
        timeout: 15_000,
      })
      const initCountAfterFirstConnect = readRpcLog(logFile).filter((e) => e.method === 'initialize').length
      expect(initCountAfterFirstConnect).toBe(1)

      const input = panel.locator('textarea')
      await input.fill('bg-stream-demo')
      await panel.getByRole('button', { name: '发送', exact: true }).click()

      await expect(panel.locator('[data-slot="streaming-response"]').last()).toContainText('后台任务开始…', {
        timeout: 10_000,
      })
      await expect(panel.getByRole('button', { name: '停止', exact: true })).toBeVisible()

      // 2. 运行中直接切换到 Antigravity：绝不断开 ChatGPT 原生，头部出现「后台运行」徽标
      await runtimeTrigger.click()
      await page.getByRole('menuitemradio', { name: /Antigravity/ }).click()

      await expect(runtimeTrigger).toContainText('Antigravity', { timeout: 10_000 })
      await expect(panel.getByRole('button', { name: '已连接，查看 MCP 与工具详情' })).toBeVisible({
        timeout: 15_000,
      })
      const bgPill = panel.locator('button[title*="后台运行中"]')
      await expect(bgPill).toBeVisible({ timeout: 10_000 })
      await expect(bgPill).toContainText('后台运行')

      // 运行时菜单里应同时标注 ChatGPT 原生「运行中」
      await runtimeTrigger.click()
      await expect(page.getByRole('menuitemradio', { name: /ChatGPT 原生/ })).toContainText('运行中')
      await page.keyboard.press('Escape')

      // 3. 前台 Antigravity 并发聊天，与后台 ChatGPT 原生互不串流
      await input.fill('hello-agy-concurrent')
      await panel.getByRole('button', { name: '发送', exact: true }).click()
      await expect(panel.locator('[data-slot="streaming-response"]').last()).toContainText(
        'hello-agy-concurrent',
        { timeout: 10_000 },
      )
      const agyListBefore = await panel.locator('[data-acp-probe="message-list"]').innerText()
      expect(agyListBefore).not.toContain('后台任务开始')

      // 4. 放行 gateFile 让后台 ChatGPT 原生在后台完成输出与收尾
      writeFileSync(gateFile, 'go\n', 'utf8')
      await expect(bgPill).toBeHidden({ timeout: 10_000 })

      // Antigravity 聊天流依然零污染
      const agyListAfter = await panel.locator('[data-acp-probe="message-list"]').innerText()
      expect(agyListAfter).not.toContain('后台任务已完成')

      // 5. 切回 ChatGPT 原生：零重连（initialize 次数仍为 1），直接看到完整后台流式结果
      await runtimeTrigger.click()
      await page.getByRole('menuitemradio', { name: /ChatGPT 原生/ }).click()
      await expect(runtimeTrigger).toContainText('ChatGPT 原生')
      await expect(panel.getByRole('button', { name: '已连接，查看 MCP 与工具详情' })).toBeVisible()
      const codexListText = await panel.locator('[data-acp-probe="message-list"]').innerText()
      expect(codexListText).toContain('后台任务开始…')
      expect(codexListText).toContain('后台任务已完成！')
      expect(readRpcLog(logFile).filter((e) => e.method === 'initialize')).toHaveLength(1)

      // 6. 渲染进程重载：自动从主进程水合存活连接态，无需重连，溢出菜单显示「断开全部后台 Agent (2)」
      await page.reload()
      await page.waitForLoadState('domcontentloaded')
      await expect(panel).toBeVisible({ timeout: 15_000 })
      await expect(panel.getByRole('button', { name: '已连接，查看 MCP 与工具详情' })).toBeVisible({
        timeout: 15_000,
      })
      expect(readRpcLog(logFile).filter((e) => e.method === 'initialize')).toHaveLength(1)

      const moreBtn = panel.getByRole('button', { name: '更多面板操作', exact: true })
      await moreBtn.click()
      const disconnectAllItem = page.getByRole('menuitem', { name: /断开全部后台 Agent \(2\)/ })
      await expect(disconnectAllItem).toBeVisible({ timeout: 5_000 })
      await disconnectAllItem.click()

      // 断开全部后，当前视图回到未连接状态
      await expect(panel.locator('button[title="连接"]')).toBeVisible({ timeout: 10_000 })
    } finally {
      await app.close().catch(() => {})
      rmSync(tempRoot, { recursive: true, force: true })
    }
  })
})
