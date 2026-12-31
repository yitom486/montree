// @vitest-environment happy-dom
import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentMessageList, collectSupersededFailedToolIds, formatUsageText } from './AgentMessageList'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import { getOwnedUiContextPrompt, updateOwnedChatThreadMessages } from '@/lib/agent/chat-session-authority'
import { getOwnedChatSessionStore, resetOwnedChatSessionStoreForTests } from '@/lib/agent/chat-session-owner'
import { subscribeOpenWorkspaceLocation } from '@/lib/agent/agent-host-bus'
import type { AcpChatMessage } from '@/stores/acp-chat-types'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

/**
 * AgentMessageList 宿主薄适配接线（C6）：通用列表编排由包 `ChatMessageList` 实现，
 * 此处只锁定宿主职责——包 feed 渲染、业务槽位、审批执行、章节回调、ref/右键接线与滚动落盘。
 * 分页/跟滚/恢复行为由包侧单测覆盖，不在此重复；右键菜单打开由真实 Electron（E2E）覆盖，
 * 此处只断言接线（ref 落点 + 事件无异常），不断言 happy-dom 下环境相关的 Radix 提交时序。
 */
describe('AgentMessageList 宿主接线', () => {
  let container: HTMLDivElement
  let root: Root
  const queryClient = new QueryClient()

  const makeMessages = (count: number, prefix = 'm'): AcpChatMessage[] =>
    Array.from({ length: count }, (_, i) => {
      const n = String(i + 1).padStart(2, '0')
      return {
        id: `${prefix}${n}`,
        role: i % 2 === 0 ? 'user' : 'agent',
        text: `正文${prefix}${n}`,
        createdAt: 1000 + i,
      }
    }) as AcpChatMessage[]

  function seedThread(threadId: string, messages: AcpChatMessage[]) {
    useAcpUiStore.setState({
      threads: [{ id: threadId, title: 't', createdAt: 1, updatedAt: 1, messages }],
      activeThreadId: threadId,
    } as never)
    updateOwnedChatThreadMessages({ id: threadId, title: 't' }, messages, false)
    getOwnedChatSessionStore().switchThread(threadId)
  }

  beforeEach(() => {
    localStorage.clear()
    resetOwnedChatSessionStoreForTests()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    queryClient.clear()
    useAcpUiStore.setState({
      threads: [],
      activeThreadId: '',
      chatScrollByThread: {},
      pendingPermission: null,
      pendingPermissionsByThread: {},
      pendingPermissionQueuesByThread: {},
      activePermissionIndexByThread: {},
    } as never)
  })

  async function renderList(props: {
    onChapterPlanSelect?: (payload: { entry: { id: string } }) => void
    onPlanStepAction?: (action: string, entry: unknown, index: number) => void
    onForkMessage?: (message: AcpChatMessage) => void
    onQuote?: (text: string) => void
    authHint?: string | null
    runtimeName?: string
  } = {}) {
    const messagesRef = createRef<HTMLDivElement>()
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(AgentMessageList, {
            messagesRef,
            bottomRef: createRef<HTMLDivElement>(),
            authHint: props.authHint ?? null,
            runtimeName: props.runtimeName,
            onChapterPlanSelect: props.onChapterPlanSelect as never,
            onPlanStepAction: props.onPlanStepAction as never,
            onForkMessage: props.onForkMessage,
            onQuote: props.onQuote,
          }),
        ),
      )
    })
    return messagesRef
  }

  function viewport(): HTMLElement {
    const el = container.querySelector('[data-testid="chat-viewport"]')
    if (!(el instanceof HTMLElement)) throw new Error('viewport 缺失')
    return el
  }

  it('包 feed 正文正常渲染', async () => {
    seedThread('t1', makeMessages(3))
    await renderList()
    expect(container.textContent).toContain('正文m01')
    expect(container.textContent).toContain('正文m03')
  })

  it('空态展示运行时名与认证提示', async () => {
    seedThread('t1', [])
    await renderList({ authHint: '已检测到本机 Codex 登录', runtimeName: 'Codex' })
    expect(container.textContent).toContain('开始与 Codex 对话')
    expect(container.textContent).toContain('已检测到本机 Codex 登录')
  })

  it('图表业务槽接入且只渲染一次', async () => {
    const diagram = JSON.stringify({ diagramId: 'd1', diagramType: 'flowchart', title: '推演', summary: '摘要', mermaidCode: 'graph TD; A-->B' })
    seedThread('t1', [
      { id: 'u1', role: 'user', text: '画图', createdAt: 1 },
      { id: 't1', role: 'tool', text: diagram, createdAt: 2, updatedAt: 3, streaming: false, toolCallId: 'tc-1', toolKind: 'other', toolTitle: 'montree_generate_diagram', toolStatus: 'completed', toolContentText: diagram },
    ] as AcpChatMessage[])
    await renderList()
    expect(container.querySelectorAll('[data-testid="diagram-viewer-card"]')).toHaveLength(1)
  })

  it('孤立审批经宿主执行且只出现一次', async () => {
    seedThread('t1', makeMessages(2))
    useAcpUiStore.setState({
      pendingPermission: {
        requestId: 9,
        toolCallId: 'ghost-tool',
        summary: '执行命令',
        options: [{ optionId: 'allow', name: '允许', kind: 'allow_once' }],
      },
    } as never)
    await renderList()
    expect(container.querySelectorAll('[data-testid="agent-permission-card"]')).toHaveLength(1)
  })

  it('章节计划点选回调用宿主回调', async () => {
    const onChapterPlanSelect = vi.fn()
    seedThread('t1', [
      { id: 'u1', role: 'user', text: '划重点', createdAt: 1 },
      {
        id: 'a1', role: 'agent', text: '建议', createdAt: 2, streaming: false,
        chapterMarkPlan: [{ id: 'ch-3', flatIndex: 3, title: '第三章', reason: '核心', status: 'pending' }],
      },
    ] as AcpChatMessage[])
    await renderList({ onChapterPlanSelect })
    const entry = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('第三章')) as HTMLElement
    expect(entry).toBeTruthy()
    await act(async () => {
      entry.click()
    })
    expect(onChapterPlanSelect).toHaveBeenCalledTimes(1)
    expect(onChapterPlanSelect.mock.calls[0]![0].entry.id).toBe('ch-3')
  })

  it('外部 messagesRef 落在消息容器，右键事件可达根容器', async () => {
    seedThread('t1', makeMessages(2))
    const messagesRef = await renderList({ onQuote: () => {} })
    // ref 透传进包：落在带 message-list 探针的消息容器
    expect(messagesRef.current?.getAttribute('data-acp-probe')).toBe('message-list')
    // 右键外壳经 Slot 把 onContextMenu 注入包组件根 div（包侧单测锁定透传）；
    // 此处只断言事件可达且无异常，菜单打开由真实 Electron（E2E 右键引用）覆盖。
    await act(async () => {
      messagesRef.current!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    })
    expect(messagesRef.current?.isConnected).toBe(true)
  })

  it('滚动快照按线程落盘，不串线程', async () => {
    seedThread('t1', makeMessages(12))
    await renderList()
    const el = viewport()
    Object.defineProperty(el, 'scrollHeight', { value: 3000, configurable: true })
    Object.defineProperty(el, 'clientHeight', { value: 500, configurable: true })
    el.scrollTop = 456
    await act(async () => {
      el.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    expect(useAcpUiStore.getState().chatScrollByThread['t1']?.scrollTop).toBe(456)
    expect(useAcpUiStore.getState().chatScrollByThread['t2']).toBeUndefined()
  })

  it('助手正文内联 gen-ui 渲染、支持 montree_patch_ui 原地更新并将交互状态同步至 ui-context', async () => {
    const inlineFence = [
      '```gen-ui',
      '{"meta":{"title":"内联成本面板","root":"r"}}',
      '{"state":{"enabled":false},"computed":{"label":"enabled ? \'已启用\' : \'已停用\'"}}',
      '{"id":"r","type":"Stack","children":["sw","txt"]}',
      '{"id":"sw","type":"Switch","props":{"id":"enabled","label":"启用缓存"}}',
      '{"id":"txt","type":"Text","props":{"content":"状态：{{label}}"}}',
      '```',
    ].join('\n')

    const patchPayload = JSON.stringify({
      schemaVersion: 1,
      kind: 'gen-ui-patch',
      targetId: 'inline-gen-ui-a1-0',
      patch: {
        title: '内联成本面板（已更新）',
        state: { enabled: true },
      },
    })

    seedThread('t1', [
      { id: 'u1', role: 'user', text: '看看预算', createdAt: 1 },
      { id: 'a1', role: 'agent', text: inlineFence, createdAt: 2, streaming: false },
      {
        id: 't-patch',
        role: 'tool',
        text: patchPayload,
        createdAt: 3,
        updatedAt: 4,
        streaming: false,
        toolCallId: 'tc-patch-1',
        toolKind: 'other',
        toolTitle: 'montree_patch_ui',
        toolStatus: 'completed',
        toolContentText: patchPayload,
      },
    ] as AcpChatMessage[])

    await renderList()
    // InlineGenUiCard 是 lazy 加载，等待 Suspense settle
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30))
    })

    expect(container.querySelectorAll('[data-testid="inline-gen-ui"]')).toHaveLength(1)
    expect(container.textContent).toContain('内联成本面板（已更新）')
    expect(container.textContent).toContain('状态：已启用')

    // 通过 Switch 交互回写 cardHostBridge.onUpdateModelContext -> chatSessionStore
    const switchEl = container.querySelector('[role="switch"]') as HTMLElement | null
    expect(switchEl).not.toBeNull()
    await act(async () => {
      switchEl!.click()
      await new Promise((r) => setTimeout(r, 20))
    })

    expect(container.textContent).toContain('状态：已停用')
    const uiPrompt = getOwnedUiContextPrompt('t1')
    expect(uiPrompt).toContain('[ui-context]')
    expect(uiPrompt).toContain('inline-gen-ui-a1-0')
    expect(uiPrompt).toContain('enabled=false')
  })

  it('阅读计划输入修正后清除计算错误和过期的修复提示', async () => {
    const text = [
      '```gen-ui',
      '{"state":{"enabled":false},"computed":{"weeks":"ceil(300 / (enabled ? 75 : 0))"}}',
      '{"type":"Switch","props":{"id":"enabled","label":"启用计划"}}',
      '{"type":"Metric","props":{"label":"预计用时","value":"{{weeks}}"}}',
      '```',
    ].join('\n')
    seedThread('t-estimate', [
      { id: 'u1', role: 'user', text: '阅读计划', createdAt: 1 },
      { id: 'a1', role: 'agent', text, createdAt: 2, streaming: false },
    ] as AcpChatMessage[])
    await renderList()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(container.textContent).toContain('部分指标暂时无法计算')
    await act(async () => { container.querySelector<HTMLElement>('[role="switch"]')!.click() })
    expect(container.querySelector('[data-testid="gen-ui-metric"]')?.textContent).toContain('4')
    expect(container.textContent).not.toContain('部分指标暂时无法计算')
    expect(container.querySelector('[data-testid="gen-ui-inline-degraded"]')).toBeNull()
  })

  it('正文内联 gen-ui 卡片闭合后渲染 GenUiPersistActions（复制/持久化动作组）', async () => {
    const inlineFence = [
      '```gen-ui',
      '{"meta":{"title":"测试卡片","root":"r"}}',
      '{"id":"r","type":"Text","props":{"content":"内容"}}',
      '```',
    ].join('\n')

    seedThread('t-persist', [
      { id: 'u1', role: 'user', text: '生成卡片', createdAt: 1 },
      { id: 'a1', role: 'agent', text: inlineFence, createdAt: 2, streaming: false },
    ] as AcpChatMessage[])

    await renderList()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30))
    })

    const card = container.querySelector('[data-testid="gen-ui-card"]')
    expect(card).not.toBeNull()
    const actions = container.querySelector('[data-testid="gen-ui-persist-actions"]')
    expect(actions).not.toBeNull()
    expect(actions?.textContent).toContain('复制')
  })

  it('启用可交互 ChatPlanCard（单步运行动作）、多审批队列翻页与工作区文件定位跳转', async () => {
    const onPlanStepAction = vi.fn()
    const onForkMessage = vi.fn()
    const onLocation = vi.fn()
    const unsubLoc = subscribeOpenWorkspaceLocation(onLocation)
    try {
      seedThread('t-acp-rich', [
        { id: 'u1', role: 'user', text: '开始执行计划', createdAt: 1 },
        {
          id: 'p1',
          role: 'plan',
          text: 'ACP 执行计划',
          createdAt: 2,
          planEntries: [{ id: 's1', content: '补齐单测', status: 'pending' }],
        },
        {
          id: 'p2',
          role: 'plan',
          text: 'Markdown 计划',
          createdAt: 3,
          planTitle: '架构文档计划',
          planMarkdown: '- 核对协议',
          planFilePath: '/workspace/PLAN.md',
        },
      ] as AcpChatMessage[])

      useAcpUiStore.getState().setPendingPermission(
        { requestId: 201, toolCallId: 'ghost-a', summary: '审批一', options: [{ optionId: 'ok', name: '允许', kind: 'allow_once' }] },
        't-acp-rich',
      )
      useAcpUiStore.getState().setPendingPermission(
        { requestId: 202, toolCallId: 'ghost-b', summary: '审批二', options: [{ optionId: 'ok', name: '允许', kind: 'allow_once' }] },
        't-acp-rich',
      )

      await renderList({ onPlanStepAction, onForkMessage })

      // 1. 可交互 ChatPlanCard：点击运行步骤按钮回调宿主
      const runBtn = container.querySelector<HTMLButtonElement>('[data-testid="chat-plan-action-run"]')
      expect(runBtn).not.toBeNull()
      await act(async () => {
        runBtn!.click()
      })
      expect(onPlanStepAction).toHaveBeenCalledWith('run', expect.objectContaining({ id: 's1' }), 0)

      // 2. PlanMarkdown 文件路径点击触发工作区定位事件总线
      const fileBtn = container.querySelector<HTMLButtonElement>('[data-testid="chat-plan-file-link"]')
      expect(fileBtn).not.toBeNull()
      await act(async () => {
        fileBtn!.click()
      })
      expect(onLocation).toHaveBeenCalledWith({ path: '/workspace/PLAN.md' })

      // 3. 多审批队列分页 < 1/2 > 切到下一条待审批
      expect(container.textContent).toContain('1/2')
      const nextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="下一条待审批请求"]')
      expect(nextBtn).not.toBeNull()
      await act(async () => {
        nextBtn!.click()
      })
      expect(container.textContent).toContain('2/2')
      expect(container.textContent).toContain('审批二')

      // 4. 用户气泡消息级分支回调接线
      const forkBtn = container.querySelector<HTMLButtonElement>('button[aria-label="从此处分支对话"]')
      expect(forkBtn).not.toBeNull()
      await act(async () => {
        forkBtn!.click()
      })
      expect(onForkMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 'u1' }))
    } finally {
      unsubLoc()
    }
  })
})

describe('formatUsageText 用量后缀', () => {
  it('无思考数只显示已用', () => {
    expect(formatUsageText({ used: 8281 })).toBe('已用 8.3k tokens')
    expect(formatUsageText({ used: 46 })).toBe('已用 46 tokens')
    expect(formatUsageText({ used: 1_048_576 })).toBe('已用 1.05M tokens')
  })
  it('有思考数缀思考量', () => {
    expect(formatUsageText({ used: 8281, thinkingTokens: 2000 })).toBe('已用 8.3k tokens · 思考 2.0k')
  })
  it('有缓存命中数缀缓存命中量（0 不显示）', () => {
    expect(formatUsageText({ used: 8281, thinkingTokens: 2000, cachedReadTokens: 4500 })).toBe(
      '已用 8.3k tokens · 思考 2.0k · 缓存命中 4.5k',
    )
    expect(formatUsageText({ used: 8281, cachedReadTokens: 0 })).toBe('已用 8.3k tokens')
  })
})

describe('collectSupersededFailedToolIds 收拢已过时失败工具卡', () => {
  it('同回合后续已有新工具、助手正文或新一轮用户对话时自动收拢失败工具；待审批或末端阻塞失败保留', () => {
    const msgs = [
      { id: 'u1', role: 'user', text: '第一轮', createdAt: 1 },
      { id: 't-fail-1', role: 'tool', toolCallId: 'tc-1', toolTitle: 'montree_read', toolStatus: 'failed', text: '读取失败', createdAt: 2 },
      { id: 't-ok-2', role: 'tool', toolCallId: 'tc-2', toolTitle: 'montree_read', toolStatus: 'completed', text: 'ok', createdAt: 3 },
      { id: 'a1', role: 'agent', text: '已找到答案', createdAt: 4 },
      { id: 'u2', role: 'user', text: '第二轮', createdAt: 5 },
      { id: 't-fail-pending', role: 'tool', toolCallId: 'tc-pending', toolTitle: 'run_cmd', toolStatus: 'failed', text: '等待审批', createdAt: 6 },
      { id: 't-fail-tail', role: 'tool', toolCallId: 'tc-tail', toolTitle: 'montree_edit', toolStatus: 'failed', text: '末端阻塞失败', createdAt: 7 },
    ] as AcpChatMessage[]

    const superseded = collectSupersededFailedToolIds(msgs, 'tc-pending')
    expect(superseded.has('t-fail-1')).toBe(true)
    // 待审批与当前末端阻塞失败保留
    expect(superseded.has('t-fail-pending')).toBe(false)
    expect(superseded.has('t-fail-tail')).toBe(false)
  })
})
