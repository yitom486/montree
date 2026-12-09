import { test, expect } from '@playwright/test'
import { launchBuiltApp } from './helpers/launch-app'
import { resolve } from 'node:path'

/**
 * Agent 面板壳冒烟：不依赖真实 codex-acp。
 * 权限按钮浮现 / session resume 的深层路径由 Vitest 单元+集成覆盖。
 */
test.describe('Agent 面板壳', () => {
  test('窄屏参数与发送互不遮挡，聊天选区和输入框右键可用', async ({}, info) => {
    const app = await launchBuiltApp({ E2E_ACP_WINDOW_TEST: '1', E2E_ACP_COMPOSER_TEST: '1', E2E_ACP_COMMAND: process.execPath, E2E_ACP_FIXTURE: resolve('apps/desktop/e2e/fixtures/mock-window-agent.cjs') })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      // 静置：等启动期 persist 节流排空，否则播种会被应用落盘覆盖
      await window.waitForTimeout(3000)
      await window.evaluate(() => {
        const scopeSuffix = (window.electronAPI?.windowScopeId && window.electronAPI.windowScopeId !== 'main' ? ':' + window.electronAPI.windowScopeId : '')
        localStorage.setItem('markdown-editor-ui', JSON.stringify({ version: 0, state: { theme: 'dark' } }))
        localStorage.setItem('montree-acp-ui' + scopeSuffix, JSON.stringify({ version: 0, state: { panelOpen: true, hudDisplayMode: 'docked', selectedRuntimeId: 'mock-window', activeThreadId: 'composer-test' } }))
        localStorage.setItem('montree-acp-metadata/v2' + scopeSuffix, JSON.stringify({ state: { panelOpen: true, hudDisplayMode: 'docked', selectedRuntimeId: 'mock-window', activeThreadId: 'composer-test' } }))
        localStorage.setItem('montree-chat-session/v1' + scopeSuffix, JSON.stringify({ version: 1, authorityVersion: 1, snapshot: {
          threads: [{ id: 'composer-test', hostThreadId: 'composer-test', runtimeId: 'mock-window', title: '输入框回归', feed: { messages: [], turnSettled: false } }],
          activeThreadId: 'composer-test',
          modelConfig: { runtimeId: 'mock-window' },
        } }))
        // 与 reload 同任务提交： persist 节流落盘与 reload 读取之间不留跨任务窗口。
        location.reload()
      })
      const panel = window.locator('aside[aria-label="Agent 聊天"]:visible').first()
      const input = panel.locator('textarea')
      await input.fill('identity')
      await panel.getByRole('button', { name: '发送', exact: true }).click()
      await expect(panel.locator('[data-slot="streaming-response"]').last()).toContainText('IDENTITY:')
      await expect(panel.getByTitle('Reasoning effort')).toBeVisible()
      for (const width of [320, 390, 480]) {
        await panel.evaluate((element, size) => { const host = element.closest('[data-panel]') as HTMLElement; host.style.flex = `0 0 ${size}px` }, width)
        const composer = panel.locator('[data-slot="agent-composer"]')
        const send = composer.getByRole('button', { name: '发送', exact: true })
        await expect(send).toBeInViewport({ ratio: 1 })
        const box = await send.boundingBox()
        expect(box!.width).toBeLessThanOrEqual(33)
        const controls = composer.locator('[data-slot="agent-composer-controls"]')
        expect(await controls.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
        for (const control of await controls.locator('button, input').all()) {
          const rect = await control.boundingBox()
          if (rect) expect(rect.x + rect.width).toBeLessThanOrEqual(box!.x)
        }
        await expect(panel.getByTitle('Reasoning effort')).toBeVisible()
        if (width === 320) await composer.screenshot({ path: info.outputPath('composer-320-dark.png') })
      }
      await window.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text: string) => { document.documentElement.dataset.chatCopied = text; return Promise.resolve() }, readText: () => Promise.resolve('粘贴内容') } }) })
      const userText = panel.locator('[data-bui-message="user"] .whitespace-pre-wrap').first()
      const select = async () => userText.evaluate((element) => { const range = document.createRange(); range.setStart(element.firstChild!, 0); range.setEnd(element.firstChild!, 3); const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range) })
      await select()
      await userText.click({ button: 'right', position: { x: 3, y: 5 } })
      const chatMenu = window.getByRole('menu', { name: '聊天操作' })
      await expect(chatMenu).toBeVisible()
      await chatMenu.getByRole('menuitem', { name: '复制选中文字', exact: true }).click()
      await expect(window.locator('html')).toHaveAttribute('data-chat-copied', 'ide')
      await select()
      await userText.dispatchEvent('contextmenu')
      await chatMenu.getByRole('menuitem', { name: '引用选中文字', exact: true }).click()
      await expect(input).toHaveValue('> ide\n\n')
      await input.fill('替换这段')
      await input.evaluate((element) => { element.focus(); element.setSelectionRange(0, element.value.length) })
      await input.dispatchEvent('contextmenu')
      const inputMenu = window.getByRole('menu', { name: '输入框操作' })
      await expect(inputMenu).toBeVisible()
      await inputMenu.getByRole('menuitem', { name: '粘贴文本', exact: true }).click()
      await expect(input).toHaveValue('粘贴内容')
      // 粘贴在下一帧恢复光标；等待完成后再建立剪切选区，避免被旧恢复覆盖。
      await expect.poll(() => input.evaluate((element) => [element.selectionStart, element.selectionEnd])).toEqual([4, 4])
      await input.evaluate((element) => { element.focus(); element.setSelectionRange(0, 2) })
      await input.dispatchEvent('contextmenu')
      await inputMenu.getByRole('menuitem', { name: '剪切', exact: true }).click()
      await expect(input).toHaveValue('内容')
      await expect(window.locator('html')).toHaveAttribute('data-chat-copied', '粘贴')
      await panel.locator('[data-acp-probe="message-list"]').dispatchEvent('contextmenu')
      await expect(chatMenu.getByRole('menuitem', { name: '回到底部', exact: true })).toBeVisible()
      await window.keyboard.press('Escape')
      await expect(chatMenu).toBeHidden()
    } finally { await app.close() }
  })

  test('可打开 Agent 聊天区并看到连接入口', async () => {
    const app = await launchBuiltApp()

    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      await expect(window.getByRole('button',   { name: '更多操作', exact: true })).toBeVisible({
        timeout: 15_000,
      })

      const agentToggle = window.getByRole('button', { name: 'AI 伴读', exact: true })
      await expect(agentToggle).toBeVisible({ timeout: 10_000 })

      // docked 面板常驻挂载（折叠不断挂），floating 开启时再挂第二个：
      // 全页 role 定位必然撞车，只认当前可见的那个（HUD 双形态设计如此）。
      const panel = window.locator('aside[aria-label="Agent 聊天"]:visible')
      if ((await panel.count()) === 0) {
        await agentToggle.click()
      }
      await expect(panel.first()).toBeVisible({ timeout: 10_000 })
      // 面板头已改为运行时名（旧 "Agent" 字样是阶段 9 前的叫法）：断言运行时切换器
      await expect(panel.getByTitle('点击切换 Agent 运行时')).toBeVisible()

      const connectOrHint = panel
        .getByRole('button', { name: '连接' })
        .or(panel.getByText(/请先打开工作区|开始与 Codex 对话|未连接/))
      await expect(connectOrHint.first()).toBeVisible({ timeout: 10_000 })
    } finally {
      await app.close()
    }
  })

  test('统一 Code Mode 菜单默认只读、隐藏旧 PTC 开关，且读写模式可切换并持久化', async ({}) => {
    const app = await launchBuiltApp({
      E2E_ACP_WINDOW_TEST: '1',
      E2E_ACP_COMMAND: process.execPath,
      E2E_ACP_FIXTURE: resolve('apps/desktop/e2e/fixtures/mock-window-agent.cjs'),
    })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      await window.waitForTimeout(3000)
      await window.evaluate(() => {
        const scopeSuffix = (window.electronAPI?.windowScopeId && window.electronAPI.windowScopeId !== 'main' ? ':' + window.electronAPI.windowScopeId : '')
        localStorage.setItem('markdown-editor-ui', JSON.stringify({ version: 0, state: { theme: 'dark' } }))
        localStorage.setItem('montree-acp-ui' + scopeSuffix, JSON.stringify({ version: 0, state: { panelOpen: true, hudDisplayMode: 'docked', selectedRuntimeId: 'mock-window', activeThreadId: 'code-mode-test' } }))
        localStorage.setItem('montree-acp-metadata/v2' + scopeSuffix, JSON.stringify({ state: { panelOpen: true, hudDisplayMode: 'docked', selectedRuntimeId: 'mock-window', activeThreadId: 'code-mode-test' } }))
        localStorage.setItem('montree-chat-session/v1' + scopeSuffix, JSON.stringify({ version: 1, authorityVersion: 1, snapshot: {
          threads: [{ id: 'code-mode-test', hostThreadId: 'code-mode-test', runtimeId: 'mock-window', title: 'Code mode 回归', feed: { messages: [], turnSettled: false } }],
          activeThreadId: 'code-mode-test',
          modelConfig: { runtimeId: 'mock-window' },
        } }))
        location.reload()
      })
      const panel = window.locator('aside[aria-label="Agent 聊天"]:visible').first()
      await expect(panel).toBeVisible({ timeout: 10_000 })

      const more = panel.getByRole('button', { name: '更多面板操作' })
      await more.click()
      await expect(window.getByRole('menuitemcheckbox', { name: /PTC/ })).toHaveCount(0)
      const codeModeTrigger = window.getByRole('menuitem', { name: /Code Mode/ })
      await expect(codeModeTrigger).toContainText('只读')
      await codeModeTrigger.hover()
      const fullRadio = window.getByRole('menuitemradio', { name: /读写编排/ })
      await expect(fullRadio).toBeVisible()
      await fullRadio.click()

      await expect.poll(async () => window.evaluate(() => {
        const scopeSuffix = (window.electronAPI?.windowScopeId && window.electronAPI.windowScopeId !== 'main' ? ':' + window.electronAPI.windowScopeId : '')
        const raw = localStorage.getItem('montree-acp-metadata/v2' + scopeSuffix)
        return raw ? JSON.parse(raw)?.state?.mcpCodeMode : null
      })).toBe('full')
    } finally {
      await app.close()
    }
  })

  test('上下文注入跨重载去重与 Code Mode 参数签名/报错端到端验证', async () => {
    test.setTimeout(120_000)
    const app = await launchBuiltApp({
      E2E_ACP_WINDOW_TEST: '1',
      E2E_ACP_COMMAND: process.execPath,
      E2E_ACP_FIXTURE: resolve('apps/desktop/e2e/fixtures/mock-window-agent.cjs'),
    })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      await window.waitForTimeout(3000)
      const seedDone = window.waitForEvent('domcontentloaded')
      await window.evaluate(() => {
        const scopeSuffix = (window.electronAPI?.windowScopeId && window.electronAPI.windowScopeId !== 'main' ? ':' + window.electronAPI.windowScopeId : '')
        localStorage.setItem('montree-acp-ui' + scopeSuffix, JSON.stringify({ version: 0, state: { panelOpen: true, hudDisplayMode: 'docked', selectedRuntimeId: 'mock-window', activeThreadId: 'context-slimming-e2e' } }))
        localStorage.setItem('montree-acp-metadata/v2' + scopeSuffix, JSON.stringify({ state: { panelOpen: true, hudDisplayMode: 'docked', selectedRuntimeId: 'mock-window', activeThreadId: 'context-slimming-e2e' } }))
        localStorage.setItem('montree-chat-session/v1' + scopeSuffix, JSON.stringify({ version: 1, authorityVersion: 1, snapshot: {
          threads: [{ id: 'context-slimming-e2e', hostThreadId: 'context-slimming-e2e', runtimeId: 'mock-window', title: '上下文与签名E2E', feed: { messages: [], turnSettled: false } }],
          activeThreadId: 'context-slimming-e2e',
          modelConfig: { runtimeId: 'mock-window' },
        } }))
        location.reload()
      })
      await seedDone

      const panel = window.locator('aside[aria-label="Agent 聊天"]:visible').first()
      await expect(panel).toBeVisible({ timeout: 15_000 })
      const input = panel.locator('textarea')
      const sendBtn = panel.getByRole('button', { name: '发送', exact: true })
      const responses = panel.locator('[data-slot="streaming-response"]')

      const parsePrefixedJson = async <T>(prefix: string, minCount: number): Promise<T> => {
        await expect.poll(async () => {
          const count = await responses.count()
          if (count < minCount) return null
          const text = await responses.last().textContent()
          const idx = text?.indexOf(prefix) ?? -1
          if (idx === -1) return null
          try {
            return JSON.parse(text!.slice(idx + prefix.length).trim()) as T
          } catch {
            return null
          }
        }, { timeout: 20_000 }).not.toBeNull()
        const raw = await responses.last().textContent()
        return JSON.parse(raw!.slice(raw!.indexOf(prefix) + prefix.length).trim()) as T
      }

      // 第 1 轮：仅发 1 次 <montree-client>，不双叠短 <montree-bootstrap>
      await input.fill('inspect-prefix')
      await sendBtn.click()
      const turn1 = await parsePrefixedJson<{ sessionId: string; bootstrapCount: number; clientCount: number }>('PREFIX:', 1)
      expect(turn1.bootstrapCount).toBe(1)
      expect(turn1.clientCount).toBe(1)

      // 第 2 轮（同会话续聊）：零重复 <montree-bootstrap> / <montree-client>
      await input.fill('inspect-prefix')
      await sendBtn.click()
      const turn2 = await parsePrefixedJson<{ sessionId: string; bootstrapCount: number; clientCount: number }>('PREFIX:', 2)
      expect(turn2.sessionId).toBe(turn1.sessionId)
      expect(turn2.bootstrapCount).toBe(0)
      expect(turn2.clientCount).toBe(0)

      // 等待会话 ID 与 bootstrap 标记持久化落盘后再重载页面
      await expect.poll(async () => window.evaluate((sid) => {
        const sent = localStorage.getItem('montree-acp-bootstrap-sent/v1') || ''
        const meta = Object.keys(localStorage)
          .filter((k) => k.startsWith('montree-acp-metadata') || k.startsWith('montree-chat-session'))
          .map((k) => localStorage.getItem(k) || '')
          .join('\n')
        return sent.includes(sid) && meta.includes(sid)
      }, turn1.sessionId), { timeout: 10_000 }).toBe(true)

      await window.reload()
      await expect(panel).toBeVisible({ timeout: 15_000 })
      // 重载后等待持久化日志水合，确认已落盘的历史回答不会被重复拼接
      await window.waitForTimeout(300)
      const postReloadTexts = await responses.allTextContents()
      expect(postReloadTexts.every((text) => (text.match(/PREFIX:/g) ?? []).length <= 1)).toBe(true)

      // 第 3 轮（重载恢复同一 sessionId）：不再重复注入 <montree-client>，也不误报 documentChanged
      const countBeforeTurn3 = await responses.count()
      await input.fill('inspect-prefix')
      await sendBtn.click()
      const turn3 = await parsePrefixedJson<{
        sessionId: string
        bootstrapCount: number
        clientCount: number
        documentChanged: boolean | null
      }>('PREFIX:', countBeforeTurn3 + 1)
      expect(turn3.sessionId).toBe(turn1.sessionId)
      expect(turn3.bootstrapCount).toBe(0)
      expect(turn3.clientCount).toBe(0)
      expect(turn3.documentChanged).not.toBe(true)

      // 真实 MCP montree_codemode 工具清单签名与报错提示端到端核验
      // 聊天列表初始分页窗 CHAT_HISTORY_INITIAL_COUNT=5，720p 视口下可见回复数封顶为 3（交替 user/agent），
      // 不可用 DOM 可见条数单调 +1 判新回合；以本轮独占前缀 CODEMODE_AUDIT: 校验最新回答。
      await input.fill('codemode-audit')
      await sendBtn.click()
      const audit = await parsePrefixedJson<{
        hasCrossRefSig: boolean
        hasInspectSig: boolean
        invalidError: string
      }>('CODEMODE_AUDIT:', 1)
      expect(audit.hasCrossRefSig).toBe(true)
      expect(audit.hasInspectSig).toBe(true)
      expect(audit.invalidError).toContain('工具参数无效（montree_cross_reference）')
      expect(audit.invalidError).toContain('montree_cross_reference({entityName, maxPerChapter?})')
    } finally {
      await app.close()
    }
  })
})
