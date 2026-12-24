import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect } from '@playwright/test'
import { launchBuiltApp } from './helpers/launch-app'
import { connectMockAgent, mockAgentEnv, sendToAgent } from './helpers/mock-agent'
import { seedMockChatThread } from './helpers/seed-chat'

// 新用例不允许靠重试掩盖抖动（全局 CI retries=1 对本文件关闭）
test.describe.configure({ retries: 0 })

/**
 * ACP v1 协议能力与聊天交互卡片端到端回归（真实 Electron + mock stdio ACP peer，零真实模型）：
 * 1. 可交互计划卡（ChatPlanCard 步骤触发、关联工具展开与 toolLocations 行号跳转）与 PlanMarkdown 文件打开；
 * 2. 并发多审批排队（< 1/N > 翻页逐条审批）+ 跨对话保活提问（切换线程不取消、历史「待回答」徽标、切回续交）；
 * 3. 内嵌实时终端（ToolCallContent type=terminal）实时输出/运行中终止 + terminal/release 后快照保留；
 * 4. ACP v1 能力握手、状态条（compaction/subagent requires_action/StopReason 继续生成）、顶栏上下文占用预警与按指令压缩、
 *    远端会话 nextCursor 分页加载、消息级回退/分叉与子代理会话切入；
 * 5. AuthMethodTerminal 一键拉起内置终端登录（非阻塞浮动条 + PTY 真实执行 + 完成连接）；
 * 6. 同消息多张内联 gen-ui 卡片 sharedScope 0ms 跨卡联动 + ChatRichBlocks 富媒体资源链接。
 */

test.describe('ACP v1 协议能力与聊天交互卡片 E2E', () => {
  test('可交互计划卡：步骤重试回传、关联工具展开跳文件行号与 PlanMarkdown 文件打开', async () => {
    test.setTimeout(90_000)
    const workspace = await mkdtemp(join(tmpdir(), 'montree-acp-plan-'))
    const guideLines = Array.from({ length: 60 }, (_, idx) =>
      idx === 41 ? '# Target Section Line 42' : `第 ${idx + 1} 行正文内容`,
    ).join('\n')
    await writeFile(join(workspace, 'guide.md'), guideLines, 'utf8')
    await writeFile(join(workspace, 'plan-notes.md'), '# 实施草案文档\n\n真实落盘计划文件。\n', 'utf8')

    const app = await launchBuiltApp(mockAgentEnv(workspace))
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await seedMockChatThread(page, { id: 'plan-thread', title: '计划交互测试' })
      // 通过真实菜单打开临时工作区，让主进程与 Agent 共享真实的 workspaceRoot
      await page.getByRole('button', { name: '更多操作', exact: true }).click()
      await page.getByRole('menuitem', { name: /打开文件夹/ }).click()
      await expect(page.getByText('guide.md').first()).toBeVisible({ timeout: 15_000 })

      const chat = page.getByRole('region', { name: 'Agent 聊天' })
      await chat.locator('button[title="连接"]').click()
      await expect(chat.getByRole('button', { name: '已连接，查看 MCP 与工具详情' })).toBeVisible({ timeout: 15_000 })
      await sendToAgent(page, 'plan-interactive')

      // 结构化计划卡 + Markdown 计划卡同时提升显示
      const planCards = chat.getByTestId('chat-plan-card')
      await expect(planCards).toHaveCount(2, { timeout: 15_000 })

      const structuredPlan = planCards.filter({ hasText: '版本重构实施计划' }).first()
      await expect(structuredPlan).toContainText('1/3 已完成 · 失败 1')
      await expect(structuredPlan.getByTestId('chat-plan-action-retry')).toBeVisible()
      await expect(structuredPlan.getByTestId('chat-plan-action-run')).toBeVisible()
      await expect(structuredPlan.getByTestId('chat-plan-action-skip')).toHaveCount(2)

      // 点击关联工具胶囊 -> 自动展开对应工作记录并定位；点开工具行再点击 tool-location-link 打开 guide.md
      await structuredPlan.getByTestId('chat-plan-tool-link').first().click()
      const toolRowToggle = chat.locator('[data-slot="agent-activity-row"] > button').filter({ hasText: '读取核心文档' }).first()
      await expect(toolRowToggle).toBeVisible({ timeout: 10_000 })
      if ((await toolRowToggle.getAttribute('aria-expanded')) !== 'true') {
        await toolRowToggle.click()
      }
      const locBtn = chat.getByTestId('tool-location-link').filter({ hasText: 'guide.md:42' }).first()
      await expect(locBtn).toBeVisible({ timeout: 10_000 })
      await locBtn.click()
      await expect(page.getByTestId('editor').getByText('Target Section Line 42')).toBeVisible({ timeout: 10_000 })

      // 点击 PlanMarkdown 文件链接打开 plan-notes.md
      const mdPlan = planCards.filter({ hasText: 'Markdown 实施草案' }).first()
      await expect(mdPlan.getByTestId('chat-plan-markdown')).toContainText('核对文件')
      await mdPlan.getByTestId('chat-plan-file-link').click()
      await expect(page.getByText('真实落盘计划文件')).toBeVisible({ timeout: 10_000 })

      // 点击失败步骤「重试」按钮 -> 发送结构化提示回到同一 ACP 会话并收到回复
      await structuredPlan.getByTestId('chat-plan-action-retry').click()
      await expect(chat.getByText(/请重试计划中的第 2 步：「编译校验失败」/).last()).toBeVisible({ timeout: 15_000 })
    } finally {
      await app.close()
      await rm(workspace, { recursive: true, force: true })
    }
  })

  test('并发多审批排队（1/2 翻页逐条审批）与跨对话保活提问（切对话不取消、待回答徽标与切回续交）', async () => {
    test.setTimeout(90_000)
    const workspace = await mkdtemp(join(tmpdir(), 'montree-acp-queue-'))
    const app = await launchBuiltApp(mockAgentEnv(workspace))
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await connectMockAgent(page, 'queue-thread-1')

      const chat = page.getByRole('region', { name: 'Agent 聊天' })

      // Part A: 同一回合并发弹出两条权限审批，验证 < 1/2 > 翻页并倒序逐条审批
      await sendToAgent(page, 'multi-permission')
      const approvalCard = chat.getByTestId('bui-approval-card')
      await expect(approvalCard).toBeVisible({ timeout: 15_000 })
      await expect(approvalCard).toContainText('1/2')
      await expect(approvalCard).toContainText('写入 alpha.md')

      // 翻到第 2 条审批并拒绝
      await approvalCard.getByRole('button', { name: '下一条待审批请求', exact: true }).click()
      await expect(approvalCard).toContainText('2/2')
      await expect(approvalCard).toContainText('删除 beta.md')
      await approvalCard.getByRole('button', { name: '拒绝删除', exact: true }).click()

      // 自动回到剩余第 1 条且按钮解锁（不误锁）
      await expect(approvalCard).toContainText('1/1')
      await expect(approvalCard).toContainText('写入 alpha.md')
      await approvalCard.getByRole('button', { name: '允许写入', exact: true }).click()
      await expect(chat.getByText('MULTI_PERM:allow-a|reject-b')).toBeVisible({ timeout: 15_000 })
      await expect(approvalCard).toHaveCount(0)

      // Part B: 挂起提问期间切换新对话不误取消，历史菜单出现「待回答」徽标，切回后继续提交完成回合
      await sendToAgent(page, 'elicit-form')
      const questions = page.getByRole('region', { name: '助手提问' })
      await expect(questions.getByText('请选择克隆方式并补充配置', { exact: true })).toBeVisible({ timeout: 15_000 })

      await chat.locator('button[title="对话历史"]').click()
      await page.getByRole('menuitem', { name: '新对话' }).click()
      await page.keyboard.press('Escape')
      // 切到空白新对话后，原对话的提问不会出现在新对话里
      await expect(questions).toHaveCount(0)

      // 再打开对话历史，原线程应保留「待回答」徽标（未被取消）
      await chat.locator('button[title="对话历史"]').click()
      const waitingRow = page.getByRole('button', { name: /待回答/ }).first()
      await expect(waitingRow).toBeVisible({ timeout: 10_000 })
      await waitingRow.click()
      await page.keyboard.press('Escape')

      // 切回原线程，提问表单仍存活且可直接一步选择并提交
      await expect(questions.getByText('请选择克隆方式并补充配置', { exact: true })).toBeVisible({ timeout: 10_000 })
      await questions.getByRole('button', { name: /完整克隆/ }).click()
      await questions.getByRole('checkbox', { name: '文档', exact: true }).click()
      await questions.getByRole('button', { name: '提交回答', exact: true }).click()
      await expect(chat.getByText(/ELICITATION:.*"strategy":"clone"/)).toBeVisible({ timeout: 15_000 })
    } finally {
      await app.close()
      await rm(workspace, { recursive: true, force: true })
    }
  })

  test('内嵌实时终端：运行中实时输出与一键终止，及 terminal/release 后输出快照保留', async () => {
    test.setTimeout(90_000)
    const workspace = await mkdtemp(join(tmpdir(), 'montree-acp-embed-term-'))
    const app = await launchBuiltApp(mockAgentEnv(workspace))
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await connectMockAgent(page, 'embed-term-thread')
      await page.setViewportSize({ width: 1280, height: 560 })

      const chat = page.getByRole('region', { name: 'Agent 聊天' })

      // 1) 运行中长驻终端：先批准并信任工作区，再展开独立提升的工具卡看实时输出并点击终止
      await sendToAgent(page, 'embedded-terminal-live')
      await expect(chat.getByText(/运行命令：/).last()).toBeVisible({ timeout: 15_000 })
      await chat.getByRole('button', { name: '信任此工作区', exact: true }).click()

      const liveCardToggle = chat.locator('[data-acp-probe="tool"]').filter({ hasText: '运行长驻终端任务' }).locator('button').first()
      await expect(liveCardToggle).toBeVisible({ timeout: 15_000 })
      await liveCardToggle.click()

      const liveTerminal = chat.getByTestId('agent-embedded-terminal').last()
      await expect(liveTerminal).toBeVisible({ timeout: 10_000 })
      await expect(liveTerminal).toContainText('运行中')
      await expect(liveTerminal).toContainText('LIVE_TICK_READY', { timeout: 10_000 })

      // 点击终止按钮终止长驻进程，回合随之收尾
      await liveTerminal.getByRole('button', { name: '终止终端进程', exact: true }).click()
      await expect(chat.getByText(/EMBED_LIVE_DONE:/)).toBeVisible({ timeout: 15_000 })

      // 保持在上一轮展开的终端处。新一轮工具和最终回执都必须进入列表，不能抢走阅读位置。
      const viewport = chat.getByTestId('chat-viewport')
      await viewport.hover()
      await page.mouse.wheel(0, -120)
      const toBottom = chat.getByRole('button', { name: '回到底部' })
      await expect(toBottom).toBeVisible()

      // 2) 短命令完成后立即 terminal/release：再展开工具卡仍能看到完整退出码与输出快照
      await sendToAgent(page, 'embedded-terminal-done')
      await expect(chat.getByText('EMBED_SNAPSHOT_DONE')).toBeVisible({ timeout: 15_000 })
      await expect(toBottom).toBeVisible()

      const doneCardToggle = chat.locator('[data-acp-probe="tool"]').filter({ hasText: '短命令终端回执' }).locator('button').first()
      await expect(doneCardToggle).toBeVisible({ timeout: 10_000 })
      await doneCardToggle.click()

      const doneTerminal = chat.locator('[data-acp-probe="tool"]').filter({ hasText: '短命令终端回执' }).getByTestId('agent-embedded-terminal')
      await expect(doneTerminal).toContainText('RELEASED_SNAPSHOT_OK', { timeout: 10_000 })
      await expect(doneTerminal).toContainText('退出 0')
    } finally {
      await app.close()
      await rm(workspace, { recursive: true, force: true })
    }
  })

  test('ACP v1 完整控制面：状态条、上下文预警、按指令压缩、继续生成、历史分页与消息级回退/分叉/子代理跳转', async () => {
    test.setTimeout(90_000)
    const workspace = await mkdtemp(join(tmpdir(), 'montree-acp-v1-ctrl-'))
    const app = await launchBuiltApp(mockAgentEnv(workspace, { E2E_ACP_V1_FULL_CAPS: '1' }))
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await seedMockChatThread(page, { id: 'v1-ctrl-thread', title: '初始会话' })
      const chat = page.getByRole('region', { name: 'Agent 聊天' })
      // 通过真实 UI「连接」按钮完成能力协商（写入 compactionSupported / forkMode / rewindSupported / listSessionsSupported）
      await chat.locator('button[title="连接"]').click()
      await expect(chat.getByRole('button', { name: '已连接，查看 MCP 与工具详情' })).toBeVisible({ timeout: 15_000 })

      // 1) 触发 session_info_update + usage_update(85%) + subagent(requires_action) + StopReason(max_tokens)
      await sendToAgent(page, 'v1-signals')
      await expect(chat.getByText('第一段输出已到达上限位置。')).toBeVisible({ timeout: 15_000 })

      // 顶栏上下文占用 85% 预警徽标与费用提示
      const usageBadge = chat.getByTestId('agent-context-usage-badge')
      await expect(usageBadge).toBeVisible({ timeout: 10_000 })
      await expect(usageBadge).toContainText('85%')
      expect(await usageBadge.getAttribute('title')).toContain('$0.12')

      // 状态条展示 requires_action 子代理胶囊 + max_tokens 友好提示与「继续生成」按钮
      const statusBar = chat.locator('[data-slot="agent-runtime-status-bar"]')
      await expect(statusBar).toContainText('代码审计员')
      await expect(statusBar).toContainText('待处理')
      await expect(statusBar).toContainText('token 上限')
      await statusBar.getByRole('button', { name: '继续生成', exact: true }).click()
      await expect(chat.getByText(/请紧接上一轮被截断的位置继续完成剩余内容/).last()).toBeVisible({ timeout: 15_000 })

      // 2) 自定义指令压缩上下文 -> 实时展示 compaction_update + compaction_summary_chunk
      await chat.getByRole('button', { name: '更多面板操作', exact: true }).click()
      await page.getByRole('menuitem', { name: '按指令压缩上下文…', exact: true }).click()
      const compactDialog = page.getByRole('dialog', { name: '按自定义指令压缩上下文' })
      await expect(compactDialog).toBeVisible({ timeout: 5_000 })
      await compactDialog.locator('textarea').fill('保留接口契约')
      await compactDialog.getByRole('button', { name: '开始压缩', exact: true }).click()
      const compactionStatus = chat.getByTestId('agent-compaction-status')
      await expect(compactionStatus).toContainText('上下文压缩完成', { timeout: 10_000 })
      await expect(compactionStatus).toContainText('已按指令压缩：保留接口契约')

      // 3) 历史菜单：同步后的会话标题 + 远端会话 nextCursor「加载更多」分页
      await chat.locator('button[title="对话历史"]').click()
      await expect(page.getByText('重构后的会话标题')).toBeVisible({ timeout: 10_000 })
      await expect(page.getByText('远端第一页会话')).toBeVisible({ timeout: 10_000 })
      const loadMoreRemote = page.getByRole('button', { name: '加载更多远端会话', exact: true })
      await expect(loadMoreRemote).toBeVisible()
      await loadMoreRemote.click()
      await expect(page.getByText('远端第二页会话')).toBeVisible({ timeout: 10_000 })
      await expect(loadMoreRemote).toHaveCount(0)
      await page.keyboard.press('Escape')

      // 4) 用户气泡消息级「回退到此轮之前」与「从此处分支对话」
      const firstUserBubble = chat.locator('[data-acp-probe="user"]').first()
      await firstUserBubble.hover()
      await firstUserBubble.getByRole('button', { name: '回退到此轮之前', exact: true }).click()
      await expect(chat.getByText(/已回退 \d+ 轮会话与文件改动/)).toBeVisible({ timeout: 10_000 })

      // 先测试子代理会话跳转（趁当前线程还挂着 sub-session-99 胶囊），再回到原线程测消息级分叉
      await statusBar.getByRole('button', { name: /代码审计员/ }).click()
      await expect(chat.getByText(/已恢复会话 sub-session-99/)).toBeVisible({ timeout: 10_000 })
      // 切回原线程（重构后的会话标题）
      await chat.locator('button[title="对话历史"]').click()
      await page.getByRole('button', { name: /重构后的会话标题/ }).first().click()
      await page.keyboard.press('Escape')
      await expect(chat.getByText('第一段输出已到达上限位置。')).toBeVisible({ timeout: 10_000 })

      const targetUserBubble = chat.locator('[data-acp-probe="user"]').first()
      await targetUserBubble.hover()
      await targetUserBubble.getByRole('button', { name: '从此处分支对话', exact: true }).click()
      await expect(chat.getByText('已从所选消息创建分支对话')).toBeVisible({ timeout: 10_000 })
      // 分支到第 1 条用户消息处，第 2 轮「继续生成」的文本不应出现在分支会话中
      await expect(chat.getByText(/请紧接上一轮被截断的位置继续完成剩余内容/)).toHaveCount(0)
    } finally {
      await app.close()
      await rm(workspace, { recursive: true, force: true })
    }
  })

  test('AuthMethodTerminal：认证弹窗一键拉起内置终端且不遮挡终端交互，完成后继续连接', async () => {
    test.setTimeout(90_000)
    const workspace = await mkdtemp(join(tmpdir(), 'montree-acp-term-auth-'))
    const app = await launchBuiltApp(mockAgentEnv(workspace, { E2E_ACP_TERMINAL_AUTH: '1' }))
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await seedMockChatThread(page, { id: 'term-auth-thread', title: '终端认证' })

      const chat = page.getByRole('region', { name: 'Agent 聊天' })
      await chat.locator('button[title="连接"]').click()

      // 弹出认证对话框并展示终端登录徽标与命令预览
      const authDialog = page.getByRole('dialog', { name: /需要认证/ })
      await expect(authDialog).toBeVisible({ timeout: 15_000 })
      await expect(authDialog).toContainText('CLI 终端登录')
      await expect(authDialog).toContainText('终端登录')
      await expect(authDialog).toContainText('AUTH_TERM_')

      // 点击「在内置终端中登录」-> 切为非阻塞浮动条 + 底部内置终端打开且无 modal 遮罩挡住点击
      await authDialog.getByRole('button', { name: '在内置终端中登录', exact: true }).click()
      await expect(authDialog).toHaveCount(0)
      const banner = page.getByTestId('agent-auth-terminal-banner')
      await expect(banner).toBeVisible({ timeout: 10_000 })
      await expect(page.locator('.xterm').first()).toBeVisible({ timeout: 10_000 })
      // 验证没有残留的 dialog-overlay 遮住终端区域
      await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(0)
      // 断言内置 PTY 真实执行了 AuthMethodTerminal 命令并输出拼接结果（非命令行回显）
      await expect
        .poll(
          () =>
            page.evaluate(async () => {
              const listed = await window.montreeTerminal!.list()
              if (!listed.ok || listed.value.length === 0) return ''
              const read = await window.montreeTerminal!.read(listed.value[listed.value.length - 1]!.id)
              return read.ok ? read.value.output : ''
            }),
          { timeout: 15_000 },
        )
        .toContain('AUTH_TERM_EXECUTED_OK')

      // 点击「已完成登录，继续连接」-> 调用 authenticate 并成功建立会话
      await banner.getByRole('button', { name: '已完成登录，继续连接', exact: true }).click()
      await expect(banner).toHaveCount(0)
      await expect(chat.getByRole('button', { name: '已连接，查看 MCP 与工具详情' })).toBeVisible({ timeout: 15_000 })
    } finally {
      await app.close()
      await rm(workspace, { recursive: true, force: true })
    }
  })

  test('同条消息多张内联 gen-ui 卡片 sharedScope 0ms 跨卡联动与 ChatRichBlocks 资源链接', async () => {
    test.setTimeout(90_000)
    const workspace = await mkdtemp(join(tmpdir(), 'montree-acp-shared-scope-'))
    const app = await launchBuiltApp(mockAgentEnv(workspace))
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await connectMockAgent(page, 'shared-scope-thread')

      const chat = page.getByRole('region', { name: 'Agent 聊天' })
      await sendToAgent(page, 'shared-scope-and-rich')

      const inlineCards = chat.getByTestId('inline-gen-ui')
      await expect(inlineCards).toHaveCount(2, { timeout: 15_000 })

      // 初始状态：第 2 张卡显示概览，未显示架构深潜
      await expect(inlineCards.nth(1)).toContainText('当前处于概览视角')
      await expect(inlineCards.nth(1)).not.toContainText('架构深潜详情已联动')

      // 点击第 1 张卡的 Segmented「架构视角」-> 第 2 张卡 0ms 同步切换（零新请求）
      await inlineCards.nth(0).getByRole('radio', { name: '架构视角', exact: true }).click()
      await expect(inlineCards.nth(1)).toContainText('架构深潜详情已联动')
      await expect(inlineCards.nth(1)).not.toContainText('当前处于概览视角')

      // 同条消息附带的 ChatRichBlocks 资源链接可见
      await expect(chat.getByText('架构规范文档')).toBeVisible({ timeout: 10_000 })
    } finally {
      await app.close()
      await rm(workspace, { recursive: true, force: true })
    }
  })
})
