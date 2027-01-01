import { postMcp } from './helpers/mcp'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { launchBuiltApp } from './helpers/launch-app'
import { seedMockChatThread } from './helpers/seed-chat'

/**
 * G4 生成式 UI 生产链路（真实 Electron + mock ACP/MCP，不调用真实模型）：
 * 0. React artifact 内联：真实工具→聊天内直接 iframe 可交互；错误降级/隔离边界/宽度高度。
 * 1. 全流程：旧 kind="component-ui" 直调拒绝 + 真实 MCP 阅读预设（citation-guide / chapter-comparison / reading-quiz）
 *    → 回放进聊天 → 证据定位 & 选择提交 → 原 ACP session 收到后续输入并继续回答。
 * 2. 线程隔离：新对话无旧卡；切回旧线程卡仍在；旧卡提交不串新线程。
 */

const MOCK_ENV = {
  E2E_ACP_WINDOW_TEST: '1',
  E2E_ACP_COMMAND: process.execPath,
  E2E_ACP_FIXTURE: resolve('apps/desktop/e2e/fixtures/mock-window-agent.cjs'),
}

async function openPanel(page: Page) {
  const panel = page.locator('aside[aria-label="Agent 聊天"]:visible')
  if ((await panel.count()) === 0) {
    await page.getByRole('button', { name: 'AI 伴读', exact: true }).click()
  }
  await expect(panel.first()).toBeVisible({ timeout: 10_000 })
  return panel.first()
}

/**
 * 框内点击前静置：聊天跟滚（smooth）在内容位移时 arriving 的 mouseup 会落空，
 * 表现为点击无响应且无报错。等包围盒稳定后再操作（产品跟滚行为保持不动）。
 */
async function settleFrame(page: Page, frame: ReturnType<Page['locator']>) {
  await frame.scrollIntoViewIfNeeded()
  await expect.poll(async () => {
    const a = await frame.boundingBox()
    await page.waitForTimeout(400)
    const b = await frame.boundingBox()
    return a && b ? Math.abs(a.y - b.y) < 2 && Math.abs(a.x - b.x) < 2 : false
  }, { timeout: 15_000 }).toBe(true)
}

async function connect(page: Page) {
  const connected = await page.evaluate(() =>
    (window as any).electronAPI.acpConnect({ runtimeId: 'mock-window' }),
  )
  expect(connected.ok, JSON.stringify(connected)).toBe(true)
  return connected.value.sessionId as string
}

async function prompt(page: Page, sessionId: string, text: string) {
  await page.evaluate(
    ({ sessionId, text }) => {
      void (window as any).electronAPI.acpPrompt({ sessionId, prompt: [{ type: 'text', text }] })
    },
    { sessionId, text },
  )
}

interface McpEndpoint {
  url: string
  authToken: string
}

async function mcpCall(page: Page, endpoint: McpEndpoint, name: string, args: Record<string, unknown>) {
  const response = await postMcp(endpoint, 'tools/call', { name, arguments: args })
  const body = await response.text()
  expect(response.ok, `MCP ${name}: HTTP ${response.status}, ${body.slice(0, 500)}`).toBe(true)
  return JSON.parse(body)
}

function citationGuidePresetArgs() {
  return {
    kind: 'preset',
    preset: 'citation-guide',
    title: '两章论证对比',
    summary: '选引文后继续分析',
    chapters: [
      { key: 'c1', label: '第一章', title: '第一章' },
      { key: 'c2', label: '第二章', title: '第二章' },
    ],
    citations: [
      { label: '论证方法', chapterKey: 'c1', excerpt: '甲论点原文在此。' },
      { label: '证据运用', chapterKey: 'c2', excerpt: '乙论点原文在此。' },
    ],
  }
}

test.describe('生成式 UI 生产链路 G4', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`阅读分析卡片在窄栏与画布保持内容和键盘操作（${theme}）`, async ({}, info) => {
      const app = await launchBuiltApp(MOCK_ENV)
      try {
        const page = await app.firstWindow()
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
        await page.setViewportSize({ width: 1440, height: 1550 })
        await seedMockChatThread(page, { id: 'analysis', title: '阅读分析' }, { theme })
        const panel = await openPanel(page)
        const sid = await connect(page)
        const source = [
          { meta: { title: '阅读笔记', summary: '从章节线索到可验证的结论' } },
          { type: 'Stepper', props: { label: '精读练习', steps: [
            { title: '找线索', description: '标出作者第一次提出判断的句子。' },
            { title: '核对证据', description: '对照原文，分清事实和推断。' },
            { title: '写下结论', description: '用自己的话概括，再回到原文检查。' },
          ] } },
          { type: 'Compare', props: { leftLabel: '泛读', rightLabel: '精读', items: [
            { aspect: '阅读目标', left: '把握全貌', right: '理解论证' },
            { aspect: '记录方式', left: '标注章节', right: '摘录并批注', highlight: 'right' },
          ] } },
          { type: 'Timeline', props: { items: [
            { time: '周一', title: '通读章节', status: 'done' },
            { time: '周三', title: '整理证据', status: 'active', description: '为每条判断补上出处。' },
            { time: '周五', title: '回看笔记', status: 'pending' },
          ] } },
          { type: 'Matrix', props: { columns: ['进度', '待办'], rows: [
            { label: '导论', cells: ['已读', '复核'] }, { label: '正文', cells: ['在读', '摘录'] },
          ] } },
        ].map(item => JSON.stringify(item)).join('\n')
        await prompt(page, sid, 'echo-md:```gen-ui\n' + source + '\n```')
        const card = panel.getByTestId('gen-ui-card').filter({ hasText: '阅读笔记' })
        await expect(card.getByTestId('gen-ui-matrix')).toContainText('复核')
        const steps = card.getByRole('tablist', { name: '精读练习' })
        await steps.getByRole('tab').first().press('ArrowRight')
        await expect(steps.getByRole('tab').nth(1)).toBeFocused()
        await expect(card.getByRole('tabpanel')).toContainText('分清事实和推断')
        await expect(card.getByTestId('gen-ui-compare')).toContainText('摘录并批注')
        await expect(card.getByTestId('gen-ui-timeline')).toContainText('为每条判断补上出处')
        await expect(card.getByTestId('gen-ui-repair-button')).toHaveCount(0)
        await expect.poll(() => card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
        await card.scrollIntoViewIfNeeded()
        await card.screenshot({ path: info.outputPath('sidebar.png') })
        await card.getByTestId('gen-ui-canvas-toggle').click()
        const canvas = page.getByTestId('gen-ui-canvas-pane')
        await expect(canvas.getByRole('tabpanel')).toContainText('分清事实和推断')
        await expect.poll(() => canvas.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
        await canvas.getByTestId('gen-ui-card').screenshot({ path: info.outputPath('canvas.png') })
      } finally {
        await app.close()
      }
    })
  }

  test('看板联动和阅读分析范例可直接交互', async ({}, info) => {
    const app = await launchBuiltApp({ ...MOCK_ENV, E2E_DOCUMENT_TOOLS: '1' })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 1100 })
      await seedMockChatThread(page, { id: 'examples', title: '范例' }, { theme: 'dark' })
      const panel = await openPanel(page)
      await connect(page)
      const endpoint = await app.evaluate(async () => (globalThis as any).__montreeE2eMcpEndpoint()) as McpEndpoint
      async function showExample(topic: string, title: string) {
        const guide = await mcpCall(page, endpoint, 'montree_present_guide', { topic })
        const fence = guide.result.content[0].text.match(/```gen-ui\n[\s\S]*?\n```/)?.[0]
        expect(fence).toBeTruthy()
        await panel.getByRole('textbox', { name: '输入消息，Enter 发送，Shift+Enter 换行' }).fill('echo-md:' + fence)
        await panel.getByRole('button', { name: '发送', exact: true }).click()
        const card = panel.getByTestId('gen-ui-card').filter({ hasText: title })
        await expect(card).toBeVisible()
        await expect(card.getByTestId('gen-ui-repair-button')).toHaveCount(0)
        return card
      }
      const dashboard = await showExample('dashboard', '本周阅读')
      const rows = dashboard.getByTestId('gen-ui-table').locator('tbody tr')
      await expect(rows).toHaveCount(4)
      await expect(dashboard.getByTestId('gen-ui-metric')).toContainText('87')
      const chart = dashboard.getByRole('slider', { name: '每日阅读' })
      await chart.press('Home')
      await chart.press('ArrowRight')
      await expect(rows).toHaveCount(1)
      await expect(rows).toContainText('第一章')
      await dashboard.screenshot({ path: info.outputPath('dashboard.png') })
      await chart.press('Escape')
      await expect(rows).toHaveCount(4)
      const analysis = await showExample('analysis', '两种阅读方法')
      await expect(analysis.getByTestId('gen-ui-compare')).toContainText('保留页码')
      await expect(analysis.getByTestId('gen-ui-chart')).toHaveCount(0)
      await settleFrame(page, analysis)
      await analysis.screenshot({ path: info.outputPath('analysis.png') })
      await analysis.getByRole('tab', { name: '核查依据' }).click()
      await expect(analysis).toContainText('核对上下文')

      const missingCells = JSON.stringify({ type: 'Matrix', props: { columns: ['风险'], rows: ['甲'] } })
      await panel.getByRole('textbox', { name: '输入消息，Enter 发送，Shift+Enter 换行' })
        .fill('echo-md:```gen-ui\n' + missingCells + '\n```')
      await panel.getByRole('button', { name: '发送', exact: true }).click()
      const warning = panel.getByTestId('gen-ui-inline-degraded')
      await expect(warning).toContainText('矩阵没有可显示的数据')
      await expect(warning.getByTestId('gen-ui-repair-button')).toBeEnabled()
    } finally {
      await app.close()
    }
  })

  test('阅读计划按周重算、复制当前结果并在宽画布保留选择', async () => {
    const app = await launchBuiltApp({ ...MOCK_ENV, E2E_DOCUMENT_TOOLS: '1' })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      const panel = await openPanel(window)
      const floating = window.getByTestId('floating-ai-hud')
      if (await floating.isVisible()) await floating.getByTitle('停靠到侧栏').click()
      const sessionId = await connect(window)
      const endpoint = await app.evaluate(async () => (globalThis as any).__montreeE2eMcpEndpoint()) as McpEndpoint
      const guide = await mcpCall(window, endpoint, 'montree_present_guide', { topic: 'reading-plan' })
      const fence = guide.result.content[0].text.match(/```gen-ui\n[\s\S]*?\n```/)?.[0]
      expect(fence).toBeTruthy()
      await prompt(window, sessionId, `echo-md:${fence}`)
      const card = panel.getByTestId('gen-ui-card').filter({ hasText: '阅读计划' })
      const estimate = card.getByTestId('gen-ui-metric')
      await expect(estimate).toContainText('4 周')
      await card.getByRole('switch').click()
      await expect(estimate).toContainText('3 周')
      await expect(estimate).toContainText('105 页')
      await expect(panel.getByTestId('gen-ui-inline-degraded')).toHaveCount(0)

      // Intercept only the test window's write so the user's clipboard remains unchanged.
      await window.evaluate(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          value: async (text: string) => { (window as any).__testMarkdown = text },
        })
      })
      await card.getByTitle('复制结构化 Markdown（含当前交互状态）').click()
      await expect.poll(() => window.evaluate(() => (window as any).__testMarkdown)).toContain('3 周')
      await card.getByTestId('gen-ui-canvas-toggle').click()
      const canvas = window.getByTestId('gen-ui-canvas-pane')
      await expect(canvas.getByTestId('gen-ui-metric')).toContainText('3 周')
      await canvas.getByRole('switch').click()
      await expect(canvas.getByTestId('gen-ui-metric')).toContainText('4 周')
      await canvas.getByTestId('gen-ui-canvas-close').click()
    } finally {
      await app.close()
    }
  })

  test('正文嵌入：已闭合围栏流式即嵌单卡、完成后段落间交互、重复引用与重载', async ({}, info) => {
    test.setTimeout(120_000)
    const directory = await mkdtemp(join(tmpdir(), 'montree-inline-present-'))
    const gate = join(directory, 'continue')
    const app = await launchBuiltApp({ ...MOCK_ENV, E2E_DOCUMENT_TOOLS: '1', E2E_ACP_STREAM_GATE: gate })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      const panel = await openPanel(window)
      const floating = window.getByTestId('floating-ai-hud')
      if (await floating.isVisible()) await floating.getByTitle('停靠到侧栏').click()
      await panel.evaluate(el => { const host = el.closest('[data-panel]') as HTMLElement; host.style.flex = 'none'; host.style.width = '520px' })
      await connect(window)
      await panel.getByRole('textbox', { name: '输入消息，Enter 发送，Shift+Enter 换行' }).fill('inline-diagram')
      await panel.getByRole('button', { name: '发送', exact: true }).click()
      const inline = panel.getByTestId('inline-present')
      await expect(inline).toHaveCount(1)
      await expect(panel.getByTestId('inline-present-loading')).toHaveCount(0)
      await expect(panel.getByTestId('html-artifact-card')).toHaveCount(1)
      await expect(panel.getByText('该组件已在上文展示', { exact: true })).toBeVisible()
      await writeFile(gate, 'continue')
      await expect(inline).toHaveCount(1)
      await expect(panel.getByTestId('inline-present-loading')).toHaveCount(0)
      await expect(panel.getByTestId('html-artifact-card')).toHaveCount(1)
      await expect(panel.getByText('该组件已在上文展示', { exact: true })).toBeVisible()
      const frame = inline.frameLocator('[data-testid="svg-diagram-frame"]')
      await expect(frame.getByRole('img', { name: '内置flowchart' })).toBeVisible()
      await frame.getByRole('button', { name: '内容已准备好？', exact: true }).focus()
      await window.keyboard.press('Enter')
      await expect(frame.getByRole('status', { name: '节点详情' })).toContainText('检查文档与工具是否就绪')
      const paragraphs = await inline.evaluate(el => {
        const parent = el.parentElement!
        return { before: parent.textContent!.indexOf('正文前段'), card: parent.textContent!.indexOf('内置flowchart'), after: parent.textContent!.indexOf('正文后段') }
      })
      expect(paragraphs.before).toBeLessThan(paragraphs.card)
      expect(paragraphs.card).toBeLessThan(paragraphs.after)
      await frame.getByRole('button', { name: '适应宽度', exact: true }).click()
      await inline.screenshot({ path: info.outputPath('inline-present.png') })
      await expect.poll(() => window.evaluate(() => (localStorage.getItem('montree-chat-session/v1') ?? '').includes('montree-present'))).toBe(true)
      await window.reload()
      await expect(window.getByTestId('inline-present')).toHaveCount(1)
      await expect(window.getByTestId('html-artifact-card')).toHaveCount(1)
      await expect(window.getByTestId('inline-present').frameLocator('[data-testid="svg-diagram-frame"]').getByRole('img', { name: '内置flowchart' })).toBeVisible()
    } finally {
      await app.close()
      await rm(directory, { recursive: true, force: true })
    }
  })

  test('历史图表恢复：原工具补正文、内联交互、重载保留且不重复', async ({}, info) => {
    test.setTimeout(90_000)
    const directory = await mkdtemp(join(tmpdir(), 'montree-recovery-'))
    const recoveryFile = join(directory, 'outputs.json')
    const app = await launchBuiltApp({...MOCK_ENV, E2E_DOCUMENT_TOOLS: '1', E2E_ACP_TOOL_RECOVERY_FILE: recoveryFile})
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      // 静置：等启动期 persist 节流排空，否则播种会被应用落盘覆盖
      await window.waitForTimeout(3000)
      const historyReloaded = window.waitForEvent('domcontentloaded')
      await window.evaluate(async () => {
        const workspaceRoot = (await window.electronAPI.getWorkspaceStatus()).value?.rootLabel
        const thread = { id: 'recovery-test', runtimeId: 'mock-window', title: '历史恢复', createdAt: 1, updatedAt: 1, workspaceRoot }
        localStorage.setItem('montree-acp-metadata/v2', JSON.stringify({ version: 0, state: { panelOpen: true, hudDisplayMode: 'docked', selectedRuntimeId: 'mock-window', activeThreadId: thread.id, threads: [thread] } }))
        localStorage.setItem('montree-chat-session/v1', JSON.stringify({ version: 1, authorityVersion: 1, snapshot: {
          threads: [{ id: thread.id, hostThreadId: thread.id, runtimeId: thread.runtimeId, title: thread.title, feed: { messages: [], turnSettled: false } }],
          activeThreadId: thread.id, modelConfig: { runtimeId: thread.runtimeId },
        } }))
        location.reload()
      })
      await historyReloaded
      const panel = await openPanel(window)
      const floating = window.getByTestId('floating-ai-hud')
      if (await floating.isVisible()) await floating.getByTitle('停靠到侧栏').click()
      await expect(panel).toContainText('mock-window')
      await panel.evaluate(el => { const host=el.closest('[data-panel]') as HTMLElement; host.style.flex='none'; host.style.width='480px' })
      await panel.getByRole('button',{name:'连接',exact:true}).click()
      await expect(panel.getByRole('button',{name:'断开',exact:true})).toBeVisible()
      const endpoint = await app.evaluate(async () => (globalThis as any).__montreeE2eMcpEndpoint()) as McpEndpoint
      const response = await mcpCall(window, endpoint, 'montree_present', {kind:'preset',preset:'diagram',diagramType:'flowchart',title:'恢复的历史流程图',nodes:[{id:'start',label:'开始',kind:'start',layer:0,details:'恢复后仍可交互'},{id:'end',label:'结束',kind:'end',layer:1}],edges:[{from:'start',to:'end'}]})
      expect(response.result.isError).not.toBe(true)
      const text = response.result.content[0].text
      await writeFile(recoveryFile, JSON.stringify([{toolCallId:'agy-t1-s17',text}]))
      await panel.getByRole('textbox',{name:'输入消息，Enter 发送，Shift+Enter 换行'}).fill('recover-empty-tool')
      await panel.getByRole('button',{name:'发送',exact:true}).click()
      await expect(panel).toContainText('EMPTY_TOOL_SAVED')
      await expect(panel.getByTestId('html-artifact-card')).toHaveCount(0)
      await panel.getByRole('button',{name:'断开',exact:true}).click()
      await panel.getByRole('button',{name:'连接',exact:true}).click()
      const card = panel.getByTestId('html-artifact-card')
      await expect(card).toHaveCount(1)
      await expect(card).toBeVisible()
      const frame = card.frameLocator('[data-testid="svg-diagram-frame"]')
      await expect(frame.getByRole('img',{name:'恢复的历史流程图'})).toBeVisible()
      await frame.getByRole('button',{name:'开始',exact:true}).focus()
      await window.keyboard.press('Enter')
      await expect(frame.getByRole('status',{name:'节点详情'})).toContainText('恢复后仍可交互')
      await expect.poll(()=>window.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('montree-chat-session')).some(k=>{try{const s=JSON.parse(localStorage.getItem(k)!).snapshot;return (s?.threads ?? []).some((t:any)=>(t.feed?.messages ?? []).some((m:any)=>m.toolCallId==='agy-t1-s17' && m.presentResult))}catch{return false}}))).toBe(true)
      await card.screenshot({path:info.outputPath('recovered-chart.png')})
      await window.reload()
      await expect(window.getByTestId('html-artifact-card')).toHaveCount(1)
      await expect(window.getByTestId('html-artifact-card').frameLocator('[data-testid="svg-diagram-frame"]').getByRole('img',{name:'恢复的历史流程图'})).toBeVisible()
    } finally { await app.close(); await rm(directory,{recursive:true,force:true}) }
  })

  test('SVG 图解：模拟模型纯参数→真实 MCP→固定区与浮窗交互', async ({}, info) => {
    test.setTimeout(120_000)
    const app = await launchBuiltApp({ ...MOCK_ENV, E2E_DOCUMENT_TOOLS: '1' })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      // 静置：等启动期 persist 节流排空，否则播种会被应用落盘覆盖
      await window.waitForTimeout(3000)
      await window.evaluate(() => {
        localStorage.setItem('montree-acp-ui', JSON.stringify({ version: 0, state: { panelOpen: true, hudDisplayMode: 'docked', selectedRuntimeId: 'mock-window', activeThreadId: 'diagram-test' } }))
        localStorage.setItem('montree-chat-session/v1', JSON.stringify({ version: 1, authorityVersion: 1, snapshot: {
          threads: [{ id: 'diagram-test', hostThreadId: 'diagram-test', runtimeId: 'mock-window', title: '图解回归', feed: { messages: [], turnSettled: false } }],
          activeThreadId: 'diagram-test',
          modelConfig: { runtimeId: 'mock-window' },
        } }))
        location.reload()
      })
      const panel = await openPanel(window)
      const initialFloating = window.getByTestId('floating-ai-hud')
      if (await initialFloating.isVisible()) await initialFloating.getByTitle('停靠到侧栏').click()
      await panel.evaluate((el) => { const host = el.closest('[data-panel]') as HTMLElement; host.style.flex = 'none'; host.style.width = '480px' })
      await connect(window)
      const endpoint = await app.evaluate(async () => (globalThis as any).__montreeE2eMcpEndpoint()) as McpEndpoint
      const markdownGuide = await mcpCall(window, endpoint, 'montree_markdown_guide', {})
      expect(markdownGuide.result.content[0].text).toContain('montree-ui')
      expect(markdownGuide.result.content[0].text).toContain('本地')
      const rejected = await mcpCall(window, endpoint, 'montree_present', { kind: 'preset', preset: 'diagram', diagramType: 'flowchart', title: '错误端点', nodes: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }], edges: [{ from: 'a', to: 'unknown' }] })
      expect(rejected.result.isError).toBe(true)
      // 思维导图走 Markmap：树布局、自动 fit、折叠与全屏，不再使用固定画布的 SVG iframe。
      // 放在图解循环之前，避免后续消息把 architecture 卡收进历史工作记录，影响主题回执检查。
      await panel.getByRole('textbox', { name: '输入消息，Enter 发送，Shift+Enter 换行' }).fill('diagram:mindmap')
      await panel.getByRole('button', { name: '发送', exact: true }).click()
      await expect(panel.locator('[data-slot="streaming-response"]').last(), await panel.innerText()).toContainText('|mindmap')
      const mindmapCard = panel.getByTestId('mindmap-present-card').filter({ hasText: '内置mindmap' })
      await expect(mindmapCard, await panel.innerText()).toBeVisible()
      const mindmap = mindmapCard.getByTestId('markmap-block')
      await expect(mindmap).toBeVisible()
      await expect(mindmap.locator('[data-testid="markmap-svg"]')).toBeVisible()
      await expect(mindmap).toContainText('读者')
      await expect(mindmap).toContainText('阅读方法')
      // 等 Markmap 的 fit 过渡落定后再截图
      await window.waitForTimeout(800)
      await mindmapCard.screenshot({ path: info.outputPath('markmap-mindmap.png') })
      await mindmapCard.getByTitle('全屏放大查看').click()
      const mindmapDialog = window.getByRole('dialog', { name: '内置mindmap', exact: true })
      await expect(mindmapDialog).toBeVisible()
      await expect(mindmapDialog.getByTestId('markmap-block')).toBeVisible()
      await expect(mindmapDialog).toContainText('点击圆圈节点折叠/展开分支')
      await mindmapDialog.screenshot({ path: info.outputPath('markmap-mindmap-enlarged.png') })
      await mindmapDialog.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(mindmapDialog).toHaveCount(0)
      for (const type of ['flowchart', 'sequence', 'swimlane', 'timeline', 'fishbone', 'cycle', 'er', 'architecture']) {
        await panel.getByRole('textbox', { name: '输入消息，Enter 发送，Shift+Enter 换行' }).fill(`diagram:${type}`)
        await panel.getByRole('button', { name: '发送', exact: true }).click()
        await expect(panel.locator('[data-slot="streaming-response"]').last(), await panel.innerText()).toContainText(`|${type}`)
        const card = panel.getByTestId('html-artifact-card').filter({ hasText: `内置${type}` })
        await expect(card, await panel.innerText()).toBeVisible()
        const frame = card.frameLocator('[data-testid="svg-diagram-frame"]')
        await expect(frame.getByRole('img', { name: `内置${type}` })).toBeVisible()
        if (type === 'swimlane') await expect(frame.locator('.lane')).toHaveCount(2)
        if (type === 'er') {
          await expect(frame.locator('.entity')).toHaveCount(3)
          await expect(frame.locator('svg')).toContainText('PK')
          await expect(frame.locator('svg')).toContainText('FK')
          await expect(frame.locator('svg')).toContainText('0..*')
        }
        await expect(card.getByRole('button', { name: '打开预览' })).toHaveCount(0)
        await settleFrame(window, card.locator('[data-testid="svg-diagram-frame"]'))
        await frame.getByRole('button', { name: '放大', exact: true }).click()
        await expect(frame.locator('#zoom')).toHaveText('125%')
        const nodeName = type === 'flowchart' ? '内容已准备好？' : '读者'
        await frame.getByRole('button', { name: nodeName, exact: true }).focus()
        await window.keyboard.press('Enter')
        await expect(frame.getByRole('status', { name: '节点详情' })).toContainText(type === 'flowchart' ? '检查文档与工具是否就绪' : '</script><script>window.injected=1</script>')
        if (type === 'er') await expect(frame.getByRole('status', { name: '节点详情' })).toContainText('实体唯一标识')
        expect(await frame.locator('body').evaluate(() => typeof (window as any).injected)).toBe('undefined')
        expect(await frame.locator('body').evaluate(() => typeof (window as any).electronAPI)).toBe('undefined')
        expect(await frame.locator('body').evaluate(() => { try { void parent.document; return false } catch { return true } })).toBe(true)
        await frame.getByRole('button', { name: '适应宽度' }).click()
        await card.screenshot({ path: info.outputPath(`svg-${type}.png`) })
        if (['swimlane', 'timeline', 'fishbone', 'cycle', 'er'].includes(type)) {
          await card.getByRole('button', { name: `放大查看：内置${type}` }).click()
          const dialog = window.getByRole('dialog', { name: `内置${type}`, exact: true })
          await expect(dialog).toBeVisible()
          await settleFrame(window, dialog.locator('iframe'))
          await expect(dialog.frameLocator('iframe').getByRole('status', { name: '节点详情' })).toContainText('window.injected=1')
          await dialog.frameLocator('iframe').getByRole('button', { name: '适应宽度' }).click()
          await dialog.screenshot({ path: info.outputPath(`svg-${type}-enlarged.png`) })
          await dialog.getByRole('button', { name: 'Close', exact: true }).click()
          await expect(dialog).toHaveCount(0)
        }
        await expect(panel.getByRole('button', { name: '发送', exact: true })).toBeVisible()
      }
      // 已完成工具会随历史工作记录收起，主题/稳定性检查针对当前最新图表。
      const flow = panel.getByTestId('html-artifact-card').filter({ hasText: '内置architecture' })
      const iframe = flow.locator('[data-testid="svg-diagram-frame"]')
      await iframe.evaluate((el) => { (window as any).__svgFrame = el })
      await window.evaluate(() => { (window as any).__themeAcks = 0; window.addEventListener('message', (event) => { if (event.data?.type === 'artifact-theme-applied') (window as any).__themeAcks++ }) })
      for (let i = 0; i < 2 && !(await window.locator('html').getAttribute('class'))?.split(' ').includes('dark'); i++) {
        const before = await window.locator('html').getAttribute('class')
        const theme = before?.split(' ').includes('dark') ? 'light' : 'dark'
        await window.getByRole('button', { name: '切换主题', exact: true }).click()
        // theme-transitioning is added before the actual theme class changes.
        await expect(window.locator('html')).toHaveClass(new RegExp(`(?:^|\\s)${theme}(?:\\s|$)`))
        await expect(flow.frameLocator('iframe').locator('html')).toHaveAttribute('data-theme', theme)
      }
      await expect.poll(() => window.evaluate(() => (window as any).__themeAcks)).toBeGreaterThan(0)
      await expect(flow.frameLocator('iframe').locator('html')).toHaveAttribute('data-theme', 'dark')
      await expect.poll(() => flow.frameLocator('iframe').locator('body').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(32, 35, 34)')
      expect(await iframe.evaluate((el) => el === (window as any).__svgFrame)).toBe(true)
      await flow.getByRole('button', { name: '放大查看：内置architecture' }).click()
      const enlargedDiagram = window.getByRole('dialog', { name: '内置architecture', exact: true })
      await expect(enlargedDiagram).toBeVisible()
      expect(await enlargedDiagram.locator('iframe').evaluate((el) => el === (window as any).__svgFrame)).toBe(true)
      await settleFrame(window, enlargedDiagram.locator('iframe'))
      await enlargedDiagram.frameLocator('iframe').getByRole('button', { name: '适应宽度' }).click()
      await expect.poll(async () => {
        const layout = await enlargedDiagram.frameLocator('iframe').locator('body').evaluate((el) => {
          const details = el.querySelector('#details')!.getBoundingClientRect()
          const viewport = el.querySelector('#viewport')!.getBoundingClientRect()
          return { detailsHeight: details.height, bottomGap: el.clientHeight - details.bottom, viewportHeight: viewport.height, height: el.clientHeight }
        })
        return layout.detailsHeight <= 80 && layout.bottomGap <= 16 && layout.viewportHeight > layout.height * 0.6
      }, { timeout: 15_000 }).toBe(true)
      const diagramLayout = await enlargedDiagram.frameLocator('iframe').locator('body').evaluate((el) => {
        const details = el.querySelector('#details')!.getBoundingClientRect()
        const viewport = el.querySelector('#viewport')!.getBoundingClientRect()
        return { detailsHeight: details.height, bottomGap: el.clientHeight - details.bottom, viewportHeight: viewport.height, height: el.clientHeight }
      })
      expect(diagramLayout.detailsHeight).toBeLessThanOrEqual(80)
      expect(diagramLayout.bottomGap).toBeLessThanOrEqual(16)
      expect(diagramLayout.viewportHeight).toBeGreaterThan(diagramLayout.height * 0.6)
      await enlargedDiagram.screenshot({ path: info.outputPath('svg-enlarged.png') })
      await enlargedDiagram.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(enlargedDiagram).toHaveCount(0)
      expect(await iframe.evaluate((el) => el === (window as any).__svgFrame)).toBe(true)
      for (const width of [320, 390, 480]) {
        await panel.evaluate((el, width) => { const host = el.closest('[data-panel]') as HTMLElement; host.style.flex = 'none'; host.style.width = `${width}px` }, width)
        expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 2)).toBe(true)
      }
      await flow.scrollIntoViewIfNeeded()
      await flow.screenshot({ path: info.outputPath('svg-architecture-dark.png') })
      await panel.getByRole('button', { name: '更多面板操作' }).click()
      await window.getByRole('menuitem', { name: '切换为悬浮伴读小窗' }).click()
      const floatingCard = window.getByTestId('floating-ai-hud').getByTestId('html-artifact-card').filter({ hasText: '内置architecture' })
      const floatingFrame = floatingCard.frameLocator('[data-testid="svg-diagram-frame"]')
      await expect(floatingFrame.getByRole('img', { name: '内置architecture' })).toBeVisible()
      await settleFrame(window, floatingCard.locator('[data-testid="svg-diagram-frame"]'))
      await floatingFrame.getByRole('button', { name: '适应宽度' }).click()
      await settleFrame(window, floatingCard.locator('[data-testid="svg-diagram-frame"]'))
      await floatingFrame.getByRole('button', { name: '读者', exact: true }).focus()
      await window.keyboard.press('Enter')
      await expect(floatingFrame.getByRole('status', { name: '节点详情' })).toContainText('</script><script>window.injected=1</script>', { timeout: 15_000 })
      await expect(floatingCard.locator('iframe')).toHaveCount(1)
      await expect(window.getByText('呈现结果无法解析')).toHaveCount(0)
      await floatingCard.screenshot({ path: info.outputPath('svg-floating.png') })
    } finally { await app.close() }
  })

  test('R3：页面提议经宿主确认回到原 session，错误修复同链提交', async ({}, info) => {
    const app = await launchBuiltApp({ ...MOCK_ENV, E2E_DOCUMENT_TOOLS: '1' })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      await expect(window.getByRole('button', { name: '更多操作', exact: true })).toBeVisible()
      const panel = await openPanel(window)
      const sessionId = await connect(window)
      const endpoint = await app.evaluate(async () => (globalThis as any).__montreeE2eMcpEndpoint()) as McpEndpoint
      const args = { kind: 'react-artifact', title: '分析请求', source: 'import {useState} from "react"; export default function App(){const [text,setText]=useState("论证方法");return <main><input aria-label="请求内容" value={text} onChange={e=>setText(e.target.value)}/><button onClick={()=>window.montreeArtifact.requestAnalysis(text)}>请求继续分析</button></main>}' }
      const envelope = await mcpCall(window, endpoint, 'montree_present', args)
      expect(envelope.result.isError ?? false).toBe(false)
      await prompt(window, sessionId, `present-echo:${envelope.result.content[0].text}`)
      const card = panel.getByTestId('react-artifact-card').filter({ hasText: '分析请求' })
      await expect(panel.getByText(`ECHO:${sessionId}|${JSON.parse(envelope.result.content[0].text).id}`, { exact: true })).toBeVisible()
      await expect(card).toHaveAttribute('data-build-status', 'ready')
      const frame = card.frameLocator('[data-testid="react-inline-frame"]')
      await expect(frame.getByRole('button', { name: '请求继续分析' })).toBeVisible()
      const node = await card.locator('iframe').elementHandle()
      await settleFrame(window, card.locator('iframe'))
      await frame.getByRole('button', { name: '请求继续分析' }).click()
      await expect(card.getByTestId('artifact-request-confirmation')).toContainText('论证方法')
      const replies = panel.locator('[data-slot="streaming-response"]').filter({ hasText: `ARTIFACT_REPLY:${sessionId}` })
      await expect(replies).toHaveCount(0)
      await card.getByTestId('artifact-request-confirmation').screenshot({ path: info.outputPath('react-request-confirm.png') })
      await card.getByRole('button', { name: '确认发送给 Agent' }).click()
      await expect(replies).toHaveCount(1)
      await expect(replies.first()).toContainText('react-artifact-submit')
      await expect(replies.first()).toContainText('论证方法')
      expect(await node!.evaluate(el => el.isConnected)).toBe(true)
      await expect(frame.getByRole('textbox', { name: '请求内容' })).toHaveValue('论证方法')

      const broken = await mcpCall(window, endpoint, 'montree_present', { kind: 'react-artifact', title: '修复请求', source: 'export default function App(){throw new Error("R3-boom")}' })
      await prompt(window, sessionId, `present-echo:${broken.result.content[0].text}`)
      const failedCard = panel.getByTestId('react-artifact-card').filter({ hasText: '修复请求' })
      await expect(failedCard.getByText(/运行失败/)).toBeVisible()
      await failedCard.getByRole('button', { name: '请求 Agent 修复' }).click()
      await expect(failedCard.getByTestId('artifact-request-confirmation')).toContainText('R3-boom')
      await expect(replies).toHaveCount(1)
      await failedCard.getByRole('button', { name: '确认发送给 Agent' }).click()
      await expect(replies).toHaveCount(2)
      await expect(replies.last()).toContainText('react-artifact-repair')
      await expect(replies.last()).toContainText('R3-boom')
    } finally { await app.close() }
  })
  test('React artifact：真实工具→聊天内联 iframe，直接可交互', async ({}, info) => {
    const app = await launchBuiltApp({ ...MOCK_ENV, E2E_DOCUMENT_TOOLS: '1' })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      await expect(window.getByRole('button', { name: '更多操作', exact: true })).toBeVisible()
      const panel = await openPanel(window)
      // 默认为浮窗；先停靠验证固定区，再经菜单切回浮窗验证第二个实例。
      const initialFloating = window.getByTestId('floating-ai-hud')
      if (await initialFloating.isVisible()) await initialFloating.getByTitle('停靠到侧栏').click()
      await expect(panel).toBeVisible()
      const sessionId = await connect(window)
      const endpoint = await app.evaluate(async () => (globalThis as any).__montreeE2eMcpEndpoint()) as McpEndpoint
      const bad = await mcpCall(window, endpoint, 'montree_present', { kind: 'react-artifact', title: '非法', source: 'export default function(' })
      expect(bad.result.isError).toBe(true)
      // 模拟模型给出空源码、越界 CSS 或未预置依赖：经真实 MCP 拒绝。
      for (const invalid of [
        { source: '' },
        { source: 'import fs from "node:fs"; export default ()=>fs.readFileSync("x")' },
        { source: 'export default ()=>null', css: 'x'.repeat(16 * 1024 + 1) },
      ]) {
        const rejected = await mcpCall(window, endpoint, 'montree_present', { kind: 'react-artifact', title: '非法模型输出', ...invalid })
        expect(rejected.result.isError, JSON.stringify(rejected)).toBe(true)
      }
      const args = { kind: 'react-artifact', title: '交互计数器', source: 'import {useState} from "react"; export default function App(){const [n,setN]=useState(0);const [t,setT]=useState("");return <main><h1>计数 {n}</h1><button onClick={()=>setN(n+1)}>加一</button><input aria-label="备注" value={t} onChange={e=>setT(e.target.value)}/><p>{typeof window.electronAPI}</p></main>}', css: 'button{padding:12px;border-radius:8px}' }
      const envelope = await mcpCall(window, endpoint, 'montree_present', args)
      expect(envelope.result.isError ?? false).toBe(false)
      const result = JSON.parse(envelope.result.content[0].text)
      expect(result.kind).toBe('react-artifact')
      const replay = await mcpCall(window, endpoint, 'montree_present', args)
      expect(JSON.parse(replay.result.content[0].text).id).toBe(result.id)
      await prompt(window, sessionId, `present-raw-echo:${JSON.stringify(envelope.result)}`)
      const card = panel.getByTestId('react-artifact-card')
      await expect(card).toBeVisible({ timeout: 15_000 })
      // 同一张卡直接内联 iframe：无需打开预览，对话框不出现
      await expect(panel.getByRole('dialog')).toHaveCount(0)
      const frame = card.locator('iframe[data-testid="react-inline-frame"]')
      await expect(frame).toBeVisible({ timeout: 20_000 })
      expect(await frame.getAttribute('sandbox')).toBe('allow-scripts')
      // 卡片作用域定位：停靠/悬浮双镜像各挂一份（既有架构，不重构），不断言全局唯一
      const inner = card.frameLocator('iframe[data-testid="react-inline-frame"]')
      // ready 即 React commit：标题出现后才可交互
      await expect(inner.getByRole('heading', { name: '计数 0' })).toBeVisible({ timeout: 20_000 })
      await settleFrame(window, frame)
      await inner.getByRole('button', { name: '加一' }).click()
      await expect(inner.getByRole('heading', { name: '计数 1' })).toBeVisible()
      await settleFrame(window, frame)
      await inner.getByLabel('备注').fill('保持')
      await card.getByRole('button', { name: '放大查看：交互计数器' }).click()
      const enlarged = window.getByRole('dialog', { name: '交互计数器', exact: true })
      await expect(enlarged).toBeVisible()
      const enlargedFrame = enlarged.frameLocator('[data-testid="react-inline-frame"]')
      await expect(enlargedFrame.getByRole('heading', { name: '计数 1' })).toBeVisible()
      await expect(enlargedFrame.getByLabel('备注')).toHaveValue('保持')
      await settleFrame(window, enlarged.locator('iframe'))
      await enlargedFrame.getByRole('button', { name: '加一' }).click()
      await expect(enlargedFrame.getByRole('heading', { name: '计数 2' })).toBeVisible()
      await enlargedFrame.getByLabel('备注').focus()
      await window.keyboard.press('Escape')
      await expect(enlarged).toHaveCount(0)
      await expect(inner.getByRole('heading', { name: '计数 2' })).toBeVisible()
      // 隔离：宿主接口缺失、父文档阻断
      await expect(inner.getByText('undefined', { exact: true })).toBeVisible()
      expect(await inner.locator('body').evaluate(() => { try { void (parent as any).document; return false } catch { return true } })).toBe(true)
      // 键盘：源码按钮聚焦回车可展开（行为级可达性）
      await card.getByRole('button', { name: '查看源码' }).focus()
      await window.keyboard.press('Enter')
      await expect(card.getByTestId('react-artifact-source')).toBeVisible()
      await expect(card.getByTestId('react-artifact-source')).toContainText('export default function App')
      // 宿主更新后同一节点、页面状态保持：源码展开 + 新消息追加不重建 iframe
      await card.evaluate((el) => { (window as any).__genuiFrame = el.querySelector('iframe[data-testid="react-inline-frame"]') })
      await prompt(window, sessionId, 'ping-inline')
      await expect(panel.getByText('ping-inline')).toBeVisible({ timeout: 15_000 })
      const same = await card.evaluate((root) => {
        const f = root.querySelector('iframe[data-testid="react-inline-frame"]')
        return f != null && f === (window as any).__genuiFrame && root.contains(f)
      })
      expect(same).toBe(true)
      await expect(inner.getByRole('heading', { name: '计数 2' })).toBeVisible()
      expect(await inner.getByLabel('备注').inputValue()).toBe('保持')
      // 同一 tool 结果在同一镜像只一张卡、一个 iframe
      await expect(card.locator('iframe[data-testid="react-inline-frame"]')).toHaveCount(1)
      await card.getByRole('button', { name: '收起源码' }).click()
      await expect(card.getByTestId('react-artifact-source')).toHaveCount(0)
      await card.scrollIntoViewIfNeeded()
      await card.screenshot({ path: info.outputPath('react-inline.png') })
      await info.attach('react-inline', { path: info.outputPath('react-inline.png'), contentType: 'image/png' })
      await panel.getByRole('button', { name: '更多面板操作' }).click()
      await window.getByRole('menuitem', { name: '切换为悬浮伴读小窗' }).click()
      const floating = window.getByTestId('floating-ai-hud')
      await expect(floating).toBeVisible()
      const floatingCard = floating.getByTestId('react-artifact-card')
      const floatingFrame = floatingCard.locator('iframe[data-testid="react-inline-frame"]')
      const floatingInner = floatingCard.frameLocator('iframe[data-testid="react-inline-frame"]')
      await expect(floatingInner.getByRole('heading', { name: '计数 0' })).toBeVisible({ timeout: 20_000 })
      await settleFrame(window, floatingFrame)
      await floatingInner.getByRole('button', { name: '加一' }).click()
      await expect(floatingInner.getByRole('heading', { name: '计数 1' })).toBeVisible()
      await expect(floating.getByText('呈现结果无法解析')).toHaveCount(0)
      await floating.screenshot({ path: info.outputPath('react-inline-floating.png') })
    } finally { await app.close() }
  })
  test('React artifact：错误降级、隔离边界、宽度与高度限制', async ({}, info) => {
    test.setTimeout(180_000)
    const app = await launchBuiltApp({ ...MOCK_ENV, E2E_DOCUMENT_TOOLS: '1' })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      await expect(window.getByRole('button', { name: '更多操作', exact: true })).toBeVisible()
      const panel = await openPanel(window)
      const sessionId = await connect(window)
      const endpoint = await app.evaluate(async () => (globalThis as any).__montreeE2eMcpEndpoint()) as McpEndpoint

      // 运行错误：同步抛错 → 卡内降级；随后不再被 ready 清掉
      const boom = { kind: 'react-artifact', title: '必崩计数器', source: 'export default function App(){throw new Error("boom-42")}' }
      const boomEnv = await mcpCall(window, endpoint, 'montree_present', boom)
      expect(boomEnv.result.isError ?? false).toBe(false)
      const boomResult = JSON.parse(boomEnv.result.content[0].text)
      await prompt(window, sessionId, `present-echo:${JSON.stringify(boomResult)}`)
      const boomCard = panel.getByTestId('react-artifact-card').filter({ hasText: '必崩计数器' })
      await expect(boomCard.getByText(/运行失败/)).toBeVisible({ timeout: 20_000 })
      await expect(boomCard.getByText(/boom-42/)).toBeVisible()
      await window.waitForTimeout(2000)
      await expect(boomCard.getByText(/运行失败/)).toBeVisible()
      await expect(boomCard.getByRole('button', { name: '重新运行' })).toBeVisible()

      // 编译错误（伪造回放直达卡片编译路径）：可读 + 重试不崩
      await prompt(window, sessionId, `present-echo:${JSON.stringify({ schemaVersion: 1, kind: 'react-artifact', id: 'fake-bad-source-1', title: '坏源码', source: 'export default function(' })}`)
      const badCard = panel.getByTestId('react-artifact-card').filter({ hasText: '坏源码' })
      await expect(badCard.getByText(/编译失败/)).toBeVisible({ timeout: 20_000 })
      await badCard.getByRole('button', { name: '重试' }).click()
      await expect(badCard.getByText(/编译失败/)).toBeVisible()

      // 好卡：伪造挂载与超高上报的边界
      const args = { kind: 'react-artifact', title: '边界计数器', source: 'import {useState} from "react"; export default function App(){const [n,setN]=useState(0);return <main><h1>边界 {n}</h1><button onClick={()=>setN(n+1)}>加一</button></main>}' }
      const envelope = await mcpCall(window, endpoint, 'montree_present', args)
      expect(envelope.result.isError ?? false).toBe(false)
      await prompt(window, sessionId, `present-echo:${envelope.result.content[0].text}`)
      const card = panel.getByTestId('react-artifact-card').filter({ hasText: '边界计数器' })
      const frame = card.locator('iframe[data-testid="react-inline-frame"]')
      await expect(frame).toBeVisible({ timeout: 20_000 })
      const inner = card.frameLocator('iframe[data-testid="react-inline-frame"]')
      await expect(inner.getByRole('heading', { name: '边界 0' })).toBeVisible({ timeout: 20_000 })
      const heightBefore = await frame.evaluate((el) => (el as HTMLElement).style.height)
      // 伪造来源的高度消息被忽略
      await window.evaluate(() => {
        window.dispatchEvent(new MessageEvent('message', { source: window, data: { mountId: 'forged', type: 'artifact-height', value: 900 } }))
      })
      expect(await frame.evaluate((el) => (el as HTMLElement).style.height)).toBe(heightBefore)
      // 真实来源的超高上报钳制到 640（等限频窗口过去；以卡片内帧为作用域）
      await window.waitForTimeout(600)
      const clamped = await card.evaluate((root) => {
        const el = root.querySelector('iframe[data-testid="react-inline-frame"]') as HTMLIFrameElement | null
        const src = el?.getAttribute('srcdoc') ?? ''
        const mountId = /var m="([^"]+)"/.exec(src)?.[1]
        if (!el?.contentWindow || !mountId) return 'skip'
        window.dispatchEvent(new MessageEvent('message', { source: el.contentWindow, data: { mountId, type: 'artifact-height', value: 99999 } }))
        return (el as HTMLElement).style.height
      })
      expect(clamped).toBe('640px')

      // 320/390/480 宽度包含：无横向撑开
      const dragTo = async (target: number): Promise<number> => {
        const handle = window.locator('[data-slot="resizable-handle"]').last()
        for (let i = 0; i < 6; i += 1) {
          const w = Math.round(await panel.evaluate((el) => el.getBoundingClientRect().width))
          if (Math.abs(w - target) <= 45) return w
          const box = await handle.boundingBox()
          if (!box) throw new Error('分隔线无位置')
          const dx = Math.max(-220, Math.min(220, w - target))
          await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
          await window.mouse.down()
          await window.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2, { steps: 10 })
          await window.mouse.up()
          await window.waitForTimeout(350)
        }
        return Math.round(await panel.evaluate((el) => el.getBoundingClientRect().width))
      }
      for (const target of [320, 390, 480]) {
        const measured = await dragTo(target)
        await expect(card).toBeVisible()
        await expect(frame).toBeVisible()
        const overflow = await panel.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }))
        expect(overflow.scrollWidth, `宽度 ${measured}px 不应横向撑开`).toBeLessThanOrEqual(overflow.clientWidth + 2)
      }
      await panel.screenshot({ path: info.outputPath('react-inline-width.png') })
      await info.attach('react-inline-width', { path: info.outputPath('react-inline-width.png'), contentType: 'image/png' })

      // 超高内容：iframe 钳制 640 且内部可滚
      const tall = { kind: 'react-artifact', title: '高塔', source: 'export default function App(){return <div style={{height:"2000px"}}>高塔内容</div>}' }
      const tallEnv = await mcpCall(window, endpoint, 'montree_present', tall)
      expect(tallEnv.result.isError ?? false).toBe(false)
      await prompt(window, sessionId, `present-echo:${tallEnv.result.content[0].text}`)
      const tallCard = panel.getByTestId('react-artifact-card').filter({ hasText: '高塔' })
      const tallFrame = tallCard.locator('iframe[data-testid="react-inline-frame"]')
      await expect(tallFrame).toBeVisible({ timeout: 20_000 })
      await expect.poll(async () => tallFrame.evaluate((el) => parseFloat((el as HTMLElement).style.height || '0')), { timeout: 20_000 }).toBeLessThanOrEqual(640)
      const innerScrollable = await tallCard.frameLocator('iframe[data-testid="react-inline-frame"]').locator('html').evaluate((el) => el.scrollHeight > (el.clientHeight + 100))
      expect(innerScrollable).toBe(true)

      // 深色：重载后历史恢复照常内联，截图留证
      await window.evaluate(() => {
        const raw = JSON.parse(localStorage.getItem('markdown-editor-ui') ?? '{"state":{}}')
        raw.state = { ...(raw.state ?? {}), theme: 'dark' }
        localStorage.setItem('markdown-editor-ui', JSON.stringify(raw))
      })
      await window.reload()
      await expect(window.getByRole('button', { name: '更多操作', exact: true })).toBeVisible({ timeout: 15_000 })
      const darkPanel = await openPanel(window)
      const darkCard = darkPanel.getByTestId('react-artifact-card').first()
      await expect(darkCard).toBeVisible({ timeout: 15_000 })
      await darkCard.scrollIntoViewIfNeeded()
      await darkCard.screenshot({ path: info.outputPath('react-inline-dark.png') })
      await info.attach('react-inline-dark', { path: info.outputPath('react-inline-dark.png'), contentType: 'image/png' })
    } finally { await app.close() }
  })
  test('全流程：真实工具→界面→选择→原 session 继续回答', async ({}, info) => {
    test.setTimeout(120_000)
    const workspace = await mkdtemp(join(tmpdir(), 'montree-e2e-genui-'))
    await writeFile(join(workspace, 'compare.md'), '# 第一章\n\n甲论点原文在此。\n\n# 第二章\n\n乙论点原文在此。\n')
    const app = await launchBuiltApp({
      E2E_AUTO_OPEN_PATH: workspace,
      E2E_DOCUMENT_TOOLS: '1',
      ...MOCK_ENV,
    })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      await expect(window.getByRole('button', { name: '更多操作', exact: true })).toBeVisible({ timeout: 15_000 })
      await window.getByRole('button', { name: '更多操作', exact: true }).click()
      await window.getByRole('menuitem', { name: /打开文件夹/ }).click()
      await window.keyboard.press('Control+p')
      const dialog = window.getByRole('dialog', { name: '快速打开文件' })
      await dialog.getByPlaceholder('搜索工作区文件或电子书...').fill('compare.md')
      await dialog.getByRole('button').filter({ hasText: 'compare.md' }).click()
      await expect(dialog).toBeHidden()
      await expect(window.locator('.cm-editor')).toBeVisible()

      const panel = await openPanel(window)
      const sessionId = await connect(window)
      const endpoint = (await app.evaluate(
        async () => (globalThis as any).__montreeE2eMcpEndpoint(),
      )) as McpEndpoint

      // 历史直调 kind="component-ui" 已从 MCP 接口移除，应被 Schema 直接拒绝
      const legacyRejected = await mcpCall(window, endpoint, 'montree_present', {
        kind: 'component-ui',
        title: '旧版直调',
        chapters: citationGuidePresetArgs().chapters,
        ui: { root: { component: 'Text', props: { text: 'legacy' } } },
      })
      expect(legacyRejected.result.isError).toBe(true)

      // 真实 MCP 调用产生界面结果（阅读预设 citation-guide：先读后呈，摘录逐条验原文）
      const envelope = await mcpCall(window, endpoint, 'montree_present', citationGuidePresetArgs())
      expect(envelope.result.isError, JSON.stringify(envelope)).toBeFalsy()
      const result = JSON.parse(envelope.result.content[0].text)
      expect(result.kind).toBe('component-ui')
      expect(result.id).toMatch(/^present-component-ui-/)
      // 同一输入重放得同一 id
      const replay = await mcpCall(window, endpoint, 'montree_present', citationGuidePresetArgs())
      expect(JSON.parse(replay.result.content[0].text).id).toBe(result.id)
      // 伪造原文摘录整单拒绝
      const bad = await mcpCall(window, endpoint, 'montree_present', {
        ...citationGuidePresetArgs(),
        title: '坏摘录',
        citations: [{ label: '伪造', chapterKey: 'c1', excerpt: '根本不存在的原文。' }],
      })
      expect(bad.result.isError).toBe(true)

      // mock 回放进聊天（透传真实结果，不编造）
      await prompt(window, sessionId, `present-echo:${JSON.stringify(result)}`)
      const card = panel.getByTestId('component-ui-card')
      await expect(card).toBeVisible({ timeout: 15_000 })
      await expect(card.getByText('两章论证对比')).toBeVisible()
      // 布局由预设组装：Select 在 Evidence 之前
      const order = await card.evaluate((el) => el.textContent ?? '')
      expect(order.indexOf('选择一条引用继续分析')).toBeLessThan(order.indexOf('甲论点原文在此。'))

      // 用户选择引用并提交 → 原 ACP session 收到后续输入并继续回答
      // （单选组为 radiogroup 语义，选项按 radio 定位）
      await card.getByRole('radio', { name: '论证方法', exact: true }).click()
      await card.getByRole('button', { name: '分析所选引用' }).click()
      await expect(panel.getByText(/generative-ui-submit/)).toBeVisible({ timeout: 15_000 })
      await expect(panel.getByText(/citation: citation-1/)).toBeVisible({ timeout: 15_000 })

      // 证据定位到真实原文
      await card.getByRole('button', { name: '定位原文' }).first().click()
      const selected = await mcpCall(window, endpoint, 'montree_text_read', {
        documentPath: join(workspace, 'compare.md'),
        target: 'selection',
      })
      expect(JSON.parse(selected.result.content[0].text).text).toBe('甲论点原文在此。')

      await panel.screenshot({ path: info.outputPath('generative-ui.png') })
      await info.attach('generative-ui', { path: info.outputPath('generative-ui.png'), contentType: 'image/png' })
      const chapters = [{ key: 'c1', label: '第一章', flatIndex: 0 }]
      const comparison = await mcpCall(window, endpoint, 'montree_present', { kind: 'preset', preset: 'chapter-comparison', title: '内置对比', chapters: citationGuidePresetArgs().chapters, items: [] })
      expect(comparison.result.isError ?? false).toBe(false)
      expect(JSON.parse(comparison.result.content[0].text).kind).toBe('chapter-comparison')

      const citations = await mcpCall(window, endpoint, 'montree_present', { kind: 'preset', preset: 'citation-guide', title: '内置引用导航', chapters, citations: [{ label: '主要论点', chapterKey: 'c1', excerpt: '甲论点原文在此。' }] })
      expect(citations.result.isError ?? false).toBe(false)
      await prompt(window, sessionId, `present-raw-echo:${JSON.stringify(citations.result)}`)
      const citationCard = panel.getByTestId('component-ui-card').filter({ hasText: '内置引用导航' })
      await expect(citationCard).toBeVisible()
      await citationCard.getByRole('button', { name: '定位原文' }).click()
      const citationSelection = await mcpCall(window, endpoint, 'montree_text_read', { documentPath: join(workspace, 'compare.md'), target: 'selection' })
      expect(JSON.parse(citationSelection.result.content[0].text).text).toBe('甲论点原文在此。')
      await citationCard.getByRole('radio', { name: '主要论点', exact: true }).click()
      await citationCard.getByRole('button', { name: '分析所选引用' }).click()
      await expect(panel.getByText(/citation: citation-1/).first()).toBeVisible()

      const quiz = await mcpCall(window, endpoint, 'montree_present', { kind: 'preset', preset: 'reading-quiz', title: '内置阅读测验', chapters, questions: [{ question: '第一章的主要论点是什么？', options: ['论点甲', '论点乙'] }] })
      expect(quiz.result.isError ?? false).toBe(false)
      await prompt(window, sessionId, `present-raw-echo:${JSON.stringify(quiz.result)}`)
      const quizCard = panel.getByTestId('component-ui-card').filter({ hasText: '内置阅读测验' })
      await expect(quizCard).toBeVisible()
      await quizCard.getByRole('radio', { name: '论点甲', exact: true }).click()
      await quizCard.getByRole('button', { name: '提交答案，请助手点评' }).click()
      await expect(panel.getByText(/question-1: 论点甲/).first()).toBeVisible()
      await quizCard.screenshot({ path: info.outputPath('reading-quiz-preset.png') })
    } finally {
      await app.close()
      await rm(workspace, { recursive: true, force: true })
    }
  })

  test('线程隔离：新对话无旧卡，切回旧卡仍在且不串线', async ({}, info) => {
    test.setTimeout(120_000)
    const workspace = await mkdtemp(join(tmpdir(), 'montree-e2e-genui-thread-'))
    await writeFile(join(workspace, 'compare.md'), '# 第一章\n\n甲论点原文在此。\n\n# 第二章\n\n乙论点原文在此。\n')
    const app = await launchBuiltApp({
      E2E_AUTO_OPEN_PATH: workspace,
      E2E_DOCUMENT_TOOLS: '1',
      ...MOCK_ENV,
    })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      await expect(window.getByRole('button', { name: '更多操作', exact: true })).toBeVisible({ timeout: 15_000 })
      await window.getByRole('button', { name: '更多操作', exact: true }).click()
      await window.getByRole('menuitem', { name: /打开文件夹/ }).click()
      await window.keyboard.press('Control+p')
      const dialog = window.getByRole('dialog', { name: '快速打开文件' })
      await dialog.getByPlaceholder('搜索工作区文件或电子书...').fill('compare.md')
      await dialog.getByRole('button').filter({ hasText: 'compare.md' }).click()
      await expect(dialog).toBeHidden()

      const panel = await openPanel(window)
      const sessionId = await connect(window)
      const endpoint = (await app.evaluate(
        async () => (globalThis as any).__montreeE2eMcpEndpoint(),
      )) as McpEndpoint
      const envelope = await mcpCall(window, endpoint, 'montree_present', citationGuidePresetArgs())
      const result = JSON.parse(envelope.result.content[0].text)
      await prompt(window, sessionId, `present-echo:${JSON.stringify(result)}`)
      const card = panel.getByTestId('component-ui-card')
      await expect(card).toBeVisible({ timeout: 15_000 })
      // persist 落盘异步，poll 等待线程 id 可读
      let oldThreadId = ''
      await expect
        .poll(
          () =>
            window.evaluate(() => {
              try {
                const raw = localStorage.getItem('montree-acp-metadata/v2') ?? ''
                return (JSON.parse(raw).state?.activeThreadId ?? '') as string
              } catch {
                return ''
              }
            }),
          { timeout: 10_000 },
        )
        .not.toBe('')
      oldThreadId = await window.evaluate(() => {
        try {
          const raw = localStorage.getItem('montree-acp-metadata/v2') ?? ''
          return (JSON.parse(raw).state?.activeThreadId ?? '') as string
        } catch {
          return ''
        }
      })
      expect(oldThreadId).toBeTruthy()

      // 新对话：旧卡不在新线程（线程隔离，消息不串）
      // 注：历史菜单 onSelect 用 preventDefault 保持打开，操作后先 Escape 关闭
      await panel.getByRole('button', { name: '对话历史', exact: true }).click()
      await window.getByRole('menuitem', { name: '新对话' }).click()
      await window.keyboard.press('Escape')
      await expect(panel.getByTestId('component-ui-card')).toHaveCount(0, { timeout: 10_000 })
      await expect
        .poll(
          () =>
            window.evaluate(() => {
              try {
                const raw = localStorage.getItem('montree-acp-metadata/v2') ?? ''
                return (JSON.parse(raw).state?.activeThreadId ?? '') as string
              } catch {
                return ''
              }
            }),
          { timeout: 10_000 },
        )
        .not.toBe(oldThreadId)

      // 切回旧线程：旧卡仍在（历史恢复保持界面数据）
      await panel.getByRole('button', { name: '对话历史', exact: true }).click()
      const history = window.locator('[role="menu"]')
      const threadSelects = history.locator('div.group > button:first-child')
      await expect(threadSelects).toHaveCount(2, { timeout: 10_000 })
      await threadSelects.nth(1).click()
      await window.keyboard.press('Escape')
      await expect(panel.getByTestId('component-ui-card')).toBeVisible({ timeout: 15_000 })
      // persist 落盘异步，用 poll 等待切回旧线程（防读到切换前快照）
      await expect
        .poll(
          () =>
            window.evaluate(() => {
              const raw = localStorage.getItem('montree-acp-metadata/v2') ?? ''
              return (JSON.parse(raw).state?.activeThreadId ?? '') as string
            }),
          { timeout: 10_000 },
        )
        .toBe(oldThreadId)

      await panel.screenshot({ path: info.outputPath('generative-ui-thread.png') })
      await info.attach('generative-ui-thread', {
        path: info.outputPath('generative-ui-thread.png'),
        contentType: 'image/png',
      })
    } finally {
      await app.close()
      await rm(workspace, { recursive: true, force: true })
    }
  })

  test('Track A montree_render_ui：无打开文档直出仪表盘/图表并交互提交回原 session', async () => {
    test.setTimeout(90_000)
    const app = await launchBuiltApp({ ...MOCK_ENV, E2E_DOCUMENT_TOOLS: '1' })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      const panel = await openPanel(window)
      const sessionId = await connect(window)
      const endpoint = (await app.evaluate(
        async () => (globalThis as any).__montreeE2eMcpEndpoint(),
      )) as McpEndpoint
      expect(endpoint?.url).toBeTruthy()

      const res = await mcpCall(window, endpoint, 'montree_render_ui', {
        title: '无文档数据看板',
        summary: 'KPI + 图表 + 决策选择',
        root: 'root',
        elements: {
          root: { type: 'Stack', props: { gap: 'md' }, children: ['kpis', 'chart', 'pick', 'go'] },
          kpis: { type: 'Grid', props: { columns: 2 }, children: ['m1', 'm2'] },
          m1: { type: 'Metric', props: { label: '首屏体积', value: '0.86MB', delta: '-12%', trend: 'down' } },
          m2: { type: 'Metric', props: { label: '测试通过率', value: '100%', delta: '+4%', trend: 'up' } },
          chart: {
            type: 'Chart',
            props: {
              chartType: 'bar',
              title: '模型渲染成功率',
              xKey: 'model',
              data: [
                { model: 'Claude', rate: 98 },
                { model: 'GPT', rate: 96 },
              ],
            },
          },
          pick: {
            type: 'Select',
            props: {
              id: 'track',
              label: '下一步推进',
              defaultValue: 'track-a',
              options: [
                { value: 'track-a', label: '巩固轨道 A' },
                { value: 'track-b', label: '开启轨道 B' },
              ],
            },
          },
          go: { type: 'Button', props: { label: '确认执行', action: 'submit' } },
        },
      })
      expect(res.result.isError ?? false).toBe(false)
      const parsed = JSON.parse(res.result.content[0].text)
      expect(parsed.kind).toBe('gen-ui')

      await prompt(window, sessionId, `present-raw-echo:${JSON.stringify(res.result)}`)
      const card = panel.getByTestId('gen-ui-card')
      await expect(card).toBeVisible({ timeout: 15_000 })
      await expect(card.getByText('无文档数据看板')).toBeVisible()
      await expect(card.locator('[data-testid="gen-ui-chart"] svg')).toBeVisible()

      await card.getByRole('radio', { name: '开启轨道 B', exact: true }).click()
      await card.getByRole('button', { name: '确认执行' }).click()
      await expect(panel.getByText(/gen-ui-submit/)).toBeVisible({ timeout: 15_000 })
      await expect(panel.getByText(/track: track-b/)).toBeVisible({ timeout: 15_000 })
    } finally {
      await app.close()
    }
  })

  test('Track B MCP Apps Host (SEP-1865) 与升级版 React Artifact（lucide-react）真实双向交互', async () => {
    test.setTimeout(90_000)
    const app = await launchBuiltApp({ ...MOCK_ENV, E2E_DOCUMENT_TOOLS: '1' })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      const panel = await openPanel(window)
      const sessionId = await connect(window)
      const endpoint = (await app.evaluate(
        async () => (globalThis as any).__montreeE2eMcpEndpoint(),
      )) as McpEndpoint

      // 1) SEP-1865 MCP App 沙箱 iframe：握手 → 接收 tool-result → 发起 ui/message → 人工确认回传原 session
      const mcpAppHtml = `<!DOCTYPE html><html><body>
        <div id="status">init</div>
        <div id="payload"></div>
        <button id="ask" type="button">发送追问</button>
        <script>
          window.addEventListener("message", function(e) {
            var d = e.data;
            if (!d || d.jsonrpc !== "2.0") return;
            if (d.id === 1 && d.result) {
              document.getElementById("status").textContent = "connected:" + d.result.protocolVersion;
              parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
            }
            if (d.method === "ui/notifications/tool-result" && d.params && d.params.structuredContent) {
              document.getElementById("payload").textContent = "rows=" + d.params.structuredContent.rows;
            }
          });
          document.getElementById("ask").addEventListener("click", function() {
            parent.postMessage({ jsonrpc: "2.0", id: 2, method: "ui/message", params: { content: "请基于 MCP App 的 42 行数据生成总结" } }, "*");
          });
          parent.postMessage({ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: { appInfo: { name: "DemoApp", version: "1.0" } } }, "*");
        </script>
      </body></html>`

      const mcpAppPayload = {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              schemaVersion: 1,
              kind: 'mcp-app',
              id: 'present-mcp-app-e2e01',
              title: 'SEP-1865 演示应用',
              summary: '双向 JSON-RPC 协议握手',
              resourceUri: 'ui://demo/sql-explorer',
              html: mcpAppHtml,
              toolName: 'run_sql',
              toolInput: { limit: 42 },
              toolResult: { structuredContent: { rows: 42 } },
            }),
          },
        ],
      }

      await prompt(window, sessionId, `present-raw-echo:${JSON.stringify(mcpAppPayload)}`)
      const appCard = panel.getByTestId('mcp-app-card')
      await expect(appCard).toBeVisible({ timeout: 15_000 })
      await expect(appCard.getByTestId('mcp-app-status')).toHaveText('MCP App 已连接', { timeout: 15_000 })

      const appFrame = appCard.frameLocator('iframe[data-testid="mcp-app-frame"]')
      await expect(appFrame.locator('#status')).toHaveText('connected:2026-01-26', { timeout: 10_000 })
      await expect(appFrame.locator('#payload')).toHaveText('rows=42', { timeout: 10_000 })

      await settleFrame(window, appCard.locator('iframe[data-testid="mcp-app-frame"]'))
      await appFrame.locator('#ask').click()

      const draft = appCard.getByTestId('mcp-app-message-draft')
      await expect(draft).toBeVisible({ timeout: 10_000 })
      await draft.getByRole('button', { name: '确认发送' }).click()
      await expect(panel.getByText(/mcp-app-message/)).toBeVisible({ timeout: 15_000 })
      await expect(panel.getByText(/42 行数据生成总结/).first()).toBeVisible({ timeout: 15_000 })

      // 2) 升级版 React Artifact：支持 lucide-react（含高频图标 + 冷门图标容错降级）与主题令牌
      const reactRes = await mcpCall(window, endpoint, 'montree_present', {
        kind: 'react-artifact',
        title: 'Lucide 图标与主题令牌演示',
        source: `
          import { useState } from 'react'
          import { Sparkles, NonExistentFutureIcon } from 'lucide-react'
          export default function App() {
            const [count, setCount] = useState(0)
            return (
              <div className="card">
                <Sparkles size={16} />
                <NonExistentFutureIcon size={16} />
                <button className="btn-primary" onClick={() => setCount(c => c + 1)}>
                  计数：{count}
                </button>
              </div>
            )
          }
        `,
      })
      expect(reactRes.result.isError ?? false).toBe(false)
      await prompt(window, sessionId, `present-raw-echo:${JSON.stringify(reactRes.result)}`)
      const reactCard = panel.getByTestId('react-artifact-card')
      await expect(reactCard).toBeVisible({ timeout: 15_000 })
      const reactFrame = reactCard.frameLocator('iframe[data-testid="react-inline-frame"]')
      await expect(reactFrame.getByRole('button', { name: '计数：0' })).toBeVisible({ timeout: 15_000 })
      await expect(reactFrame.locator('svg')).toHaveCount(2)
      await settleFrame(window, reactCard.locator('iframe[data-testid="react-inline-frame"]'))
      await reactFrame.getByRole('button', { name: '计数：0' }).click()
      await expect(reactFrame.getByRole('button', { name: '计数：1' })).toBeVisible({ timeout: 10_000 })
    } finally {
      await app.close()
    }
  })

  test('宽画布并排协作与受控只读 cardHostBridge.onCallTool 真实闭环', async () => {
    test.setTimeout(90_000)
    const app = await launchBuiltApp({ ...MOCK_ENV, E2E_DOCUMENT_TOOLS: '1' })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      const panel = await openPanel(window)
      const floating = window.getByTestId('floating-ai-hud')
      if (await floating.isVisible()) await floating.getByTitle('停靠到侧栏').click()
      await expect(panel).toBeVisible()
      const sessionId = await connect(window)
      const endpoint = (await app.evaluate(
        async () => (globalThis as any).__montreeE2eMcpEndpoint(),
      )) as McpEndpoint

      // 1) GenUI 卡片展开至主工作区宽画布：右侧对话保持可见，画布内可交互提交并一键返回文档
      const genUiRes = await mcpCall(window, endpoint, 'montree_render_ui', {
        title: '并排宽画布看板',
        summary: '宽屏数据分析与协作',
        root: 'root',
        elements: {
          root: { type: 'Stack', props: { gap: 'md' }, children: ['pick', 'go'] },
          pick: {
            type: 'Select',
            props: {
              id: 'view',
              label: '分析维度',
              defaultValue: 'summary',
              options: [
                { value: 'summary', label: '概览' },
                { value: 'deep', label: '深潜' },
              ],
            },
          },
          go: { type: 'Button', props: { label: '按宽画布提交', action: 'submit' } },
        },
      })
      expect(genUiRes.result.isError ?? false).toBe(false)
      await prompt(window, sessionId, `present-raw-echo:${JSON.stringify(genUiRes.result)}`)

      const sidebarCard = panel.getByTestId('gen-ui-card')
      await expect(sidebarCard).toBeVisible({ timeout: 15_000 })
      await sidebarCard.getByTestId('gen-ui-canvas-toggle').click()

      const canvasPane = window.getByTestId('gen-ui-canvas-pane')
      await expect(canvasPane).toBeVisible({ timeout: 10_000 })
      await expect(panel).toBeVisible()
      await expect(canvasPane.getByText('并排宽画布看板')).toBeVisible()

      await canvasPane.getByRole('radio', { name: '深潜', exact: true }).click()
      await canvasPane.getByRole('button', { name: '按宽画布提交' }).click()
      await expect(panel.getByText(/view: deep/)).toBeVisible({ timeout: 15_000 })

      await canvasPane.getByTestId('gen-ui-canvas-close').click()
      await expect(canvasPane).toHaveCount(0)

      // 2) React Artifact 经 window.montreeArtifact.callTool 调用只读工具放行、写工具拒绝
      const bridgeRes = await mcpCall(window, endpoint, 'montree_present', {
        kind: 'react-artifact',
        title: '受控工具桥验证',
        source: `
          import { useState } from 'react'
          export default function App() {
            const [readOut, setReadOut] = useState('idle')
            const [denyOut, setDenyOut] = useState('idle')
            return (
              <div>
                <button onClick={async () => {
                  const res = await window.montreeArtifact.callTool('montree_read', { scope: 'toc' })
                  setReadOut('toc:' + String(res.unitCount))
                }}>读取目录</button>
                <button onClick={async () => {
                  try {
                    await window.montreeArtifact.callTool('montree_text_edit', {})
                    setDenyOut('unexpected-allow')
                  } catch (err) {
                    setDenyOut('denied:' + err.message)
                  }
                }}>尝试写工具</button>
                <p data-testid="read-out">{readOut}</p>
                <p data-testid="deny-out">{denyOut}</p>
              </div>
            )
          }
        `,
      })
      expect(bridgeRes.result.isError ?? false).toBe(false)
      await prompt(window, sessionId, `present-raw-echo:${JSON.stringify(bridgeRes.result)}`)

      const artifactCard = panel.getByTestId('react-artifact-card').filter({ hasText: '受控工具桥验证' })
      await expect(artifactCard).toHaveAttribute('data-build-status', 'ready', { timeout: 20_000 })
      const frame = artifactCard.frameLocator('[data-testid="react-inline-frame"]')
      await settleFrame(window, artifactCard.locator('iframe[data-testid="react-inline-frame"]'))

      await frame.getByRole('button', { name: '读取目录' }).click()
      await expect(frame.getByTestId('read-out')).toContainText('toc:0', { timeout: 10_000 })

      await frame.getByRole('button', { name: '尝试写工具' }).click()
      await expect(frame.getByTestId('deny-out')).toContainText('仅允许交互卡片调用只读文档工具', { timeout: 10_000 })
    } finally {
      await app.close()
    }
  })

  test('GenUI v2 回归：顺序匿名容器不吞元素、SvgVisual XSS 拦截与 0ms 联动、Card 展开及 ReactArtifact bare 轻壳矮高度', async () => {
    test.setTimeout(90_000)
    const app = await launchBuiltApp({ ...MOCK_ENV, E2E_DOCUMENT_TOOLS: '1' })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      const panel = await openPanel(window)
      const floating = window.getByTestId('floating-ai-hud')
      if (await floating.isVisible()) await floating.getByTitle('停靠到侧栏').click()
      await expect(panel).toBeVisible()
      const sessionId = await connect(window)
      const endpoint = (await app.evaluate(
        async () => (globalThis as any).__montreeE2eMcpEndpoint(),
      )) as McpEndpoint

      // 1) 正文内联 ```gen-ui：首行匿名嵌套容器 + 后续匿名 Slider / 多行带原始换行 SvgVisual / Checklist，验证不吞元素、多行 JSON 与换行容错、XSS 拦截、0ms 滑块驱动 SVG 与 Card.detail 展开
      const inlineFence = [
        '先看一段动态矢量图解与零样板交互：',
        '',
        '```gen-ui',
        '{"meta":{"title":"GenUI v2 实测卡"}}',
        '{"state":{"pct":50,"todo":["a"]},"computed":{"barW":"pct * 2"}}',
        '{"type":"Grid","props":{"columns":2},"children":[{"type":"Card","props":{"eyebrow":"01 · 原则","title":"零样板概念卡","tags":["Editorial"],"detail":"点开可见隐藏说明"}},{"type":"Metric","props":{"label":"实时宽度","value":"{{barW}}px"}}]}',
        '{"type":"Slider","props":{"id":"pct","label":"调节比例","min":20,"max":100,"unit":"%"}}',
        '{',
        '  "type": "SvgVisual",',
        '  "props": {',
        '    "title": "动态条形",',
        '    "caption": "安全清洗矢量图",',
        '    "svg": "<svg viewBox=\'0 0 220 40\' onload=\'window.__svgXss=1\'>',
        '      <script>window.__svgXss=2</script>',
        '      <rect data-role=\'bar\' x=\'0\' y=\'8\' width=\'{{barW}}\' height=\'20\' rx=\'4\' fill=\'var(--chart-1)\'/>',
        '      <text x=\'8\' y=\'22\' fill=\'var(--primary-foreground)\' font-size=\'11\'>{{pct}}%</text>',
        '    </svg>"',
        '  }',
        '}',
        '{"type":"Checklist","props":{"id":"todo","items":[{"id":"a","label":"第一项"},{"id":"b","label":"第二项"},{"id":"c","label":"第三项"}]}}',
        '```',
        '',
        '以上为动态卡片演示。',
      ].join('\n')

      await prompt(window, sessionId, `echo-md:${inlineFence}`)
      const card = panel.getByTestId('gen-ui-card').filter({ hasText: 'GenUI v2 实测卡' })
      await expect(card).toBeVisible({ timeout: 15_000 })
      // 匿名 Grid 之后的 Slider、SvgVisual、Checklist 全部保留
      await expect(card.getByTestId('gen-ui-card-block')).toContainText('01 · 原则')
      await expect(card.getByTestId('gen-ui-checklist-progress')).toBeVisible()
      await expect(card.getByTestId('gen-ui-svg-canvas')).toBeVisible()

      // Card detail 默认折叠、点击展开
      await expect(card.getByTestId('gen-ui-card-detail')).toHaveCount(0)
      await card.getByTestId('gen-ui-card-detail-toggle').click()
      await expect(card.getByTestId('gen-ui-card-detail')).toContainText('点开可见隐藏说明')

      // SvgVisual 拦截 <script> 与 onload，且初始宽度为 100
      const svgHtmlBefore = await card.getByTestId('gen-ui-svg-canvas').innerHTML()
      expect(svgHtmlBefore).toContain('width="100"')
      expect(svgHtmlBefore).not.toContain('<script')
      expect(svgHtmlBefore).not.toContain('onload')
      expect(await window.evaluate(() => (window as any).__svgXss ?? null)).toBeNull()

      // 拖动 Slider 0ms 更新 SVG 矩形宽度（80 * 2 = 160）
      await card.locator('input[type="range"]').fill('80')
      await expect.poll(async () => card.getByTestId('gen-ui-svg-canvas').innerHTML()).toContain('width="160"')

      // 1b) 多行缩进 Grid + 自带边框子节点（Card / Metric）：minimal 轻壳免套外层边框
      const gridFence = [
        '再看一张无外框概念宫格：',
        '',
        '```gen-ui',
        '{"meta":{"title":"无框概念宫格"}}',
        '{',
        '  "type": "Grid",',
        '  "props": { "columns": 2 },',
        '  "children": [',
        '    { "type": "Card", "props": { "eyebrow": "01", "title": "多行解析" } },',
        '    { "type": "Metric", "props": { "label": "去套娃框", "value": "0 层" } }',
        '  ]',
        '}',
        '```',
      ].join('\n')
      await prompt(window, sessionId, `echo-md:${gridFence}`)
      const gridCard = panel.getByTestId('gen-ui-card').filter({ hasText: '无框概念宫格' })
      await expect(gridCard).toBeVisible({ timeout: 15_000 })
      await expect(gridCard).toHaveAttribute('data-gen-ui-chrome', 'minimal')
      expect(await gridCard.getAttribute('class')).not.toContain('rounded-xl border')
      await expect(gridCard.getByTestId('gen-ui-card-block')).toContainText('多行解析')
      await expect(gridCard.getByTestId('gen-ui-metric')).toContainText('0 层')

      // 2) ReactArtifact bare 无壳模式 + initialHeight 88：无厚重标题栏、无“交互界面已就绪”、首帧 data-chrome="bare" 且可正常交互
      const bareRes = await mcpCall(window, endpoint, 'montree_present', {
        kind: 'react-artifact',
        title: '无壳矮微件',
        chrome: 'bare',
        initialHeight: 88,
        source: `
          import { useState } from 'react'
          export default function App() {
            const [n, setN] = useState(0)
            return (
              <div className="row">
                <span className="eyebrow">INLINE</span>
                <button className="btn-primary" onClick={() => setN((v) => v + 1)}>轻点：{n}</button>
              </div>
            )
          }
        `,
      })
      expect(bareRes.result.isError ?? false).toBe(false)
      await prompt(window, sessionId, `present-raw-echo:${JSON.stringify(bareRes.result)}`)

      const bareCard = panel.locator('[data-testid="react-artifact-card"][data-chrome="bare"]')
      await expect(bareCard).toHaveAttribute('data-build-status', 'ready', { timeout: 20_000 })
      await expect(bareCard.getByTestId('react-artifact-header')).toHaveCount(0)
      await expect(bareCard.getByText('交互界面已就绪')).toHaveCount(0)
      const bareIframe = bareCard.locator('iframe[data-testid="react-inline-frame"]')
      expect(await bareIframe.getAttribute('srcdoc')).toContain('<html data-chrome="bare">')
      const bareBox = await bareIframe.boundingBox()
      expect(bareBox?.height ?? 999).toBeLessThan(120)

      const bareFrame = bareCard.frameLocator('iframe[data-testid="react-inline-frame"]')
      await settleFrame(window, bareIframe)
      await bareFrame.getByRole('button', { name: '轻点：0' }).click()
      await expect(bareFrame.getByRole('button', { name: '轻点：1' })).toBeVisible({ timeout: 10_000 })
    } finally {
      await app.close()
    }
  })
})
