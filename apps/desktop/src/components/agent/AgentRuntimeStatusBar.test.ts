// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import { AgentRuntimeStatusBar } from './AgentRuntimeStatusBar'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

describe('AgentRuntimeStatusBar', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    localStorage.clear()
    useAcpUiStore.setState({
      threadGoal: null,
      compactionState: null,
      activeSubagents: [],
      providerNotice: null,
    })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('无瞬态信号时返回 null（零占位）', async () => {
    await act(async () => {
      root.render(createElement(AgentRuntimeStatusBar))
    })
    expect(host.querySelector('[data-slot="agent-runtime-status-bar"]')).toBeNull()
  })

  it('渲染线程目标、运行/失败子代理 chip 与可关闭的供应商通知', async () => {
    useAcpUiStore.setState({
      threadGoal: '核对全部批注并与正文对齐',
      activeSubagents: [
        { agentId: 'sub-1', state: 'running', label: '交叉引证', summary: '扫描第 3 章', updatedAt: 2 },
        { agentId: 'sub-2', state: 'failed', label: '格式检查', error: '超时', updatedAt: 1 },
      ],
      providerNotice: {
        kind: 'quota',
        message: '当前 5 小时窗口额度剩余 8%',
        resetsAt: '18:05',
        receivedAt: Date.now(),
      },
    })

    await act(async () => {
      root.render(createElement(AgentRuntimeStatusBar))
    })

    const bar = host.querySelector('[data-slot="agent-runtime-status-bar"]')
    expect(bar).not.toBeNull()
    expect(bar?.textContent).toContain('目标：核对全部批注并与正文对齐')
    expect(bar?.textContent).toContain('交叉引证')
    expect(bar?.textContent).toContain('扫描第 3 章')
    expect(bar?.textContent).toContain('格式检查')
    expect(bar?.textContent).toContain('当前 5 小时窗口额度剩余 8%')
    expect(bar?.textContent).toContain('18:05')

    const dismiss = bar!.querySelector('button[aria-label="关闭提示"]') as HTMLButtonElement
    await act(async () => {
      dismiss.click()
    })
    expect(useAcpUiStore.getState().providerNotice).toBeNull()
    expect(host.textContent).not.toContain('当前 5 小时窗口额度剩余 8%')
  })

  it('渲染实时压缩进度、requires_action 可跳转子代理与截断继续按钮', async () => {
    const onOpenSubagentSession = vi.fn()
    const onContinueTurn = vi.fn()
    useAcpUiStore.setState({
      compactionState: {
        compactionId: 'cmp-1',
        status: 'in_progress',
        summaryText: '正在提炼前 20 轮架构决策',
        updatedAt: Date.now(),
      },
      activeSubagents: [
        {
          agentId: 'sub-req',
          sessionId: 'sub-session-99',
          state: 'requires_action',
          label: '安全审计',
          summary: '等待确认',
          updatedAt: Date.now(),
        },
      ],
      providerNotice: {
        kind: 'warning',
        message: '本轮输出达到 token 上限已截断',
        action: { kind: 'continue', label: '继续生成' },
        receivedAt: Date.now(),
      },
    })

    await act(async () => {
      root.render(
        createElement(AgentRuntimeStatusBar, {
          onOpenSubagentSession,
          onContinueTurn,
        }),
      )
    })

    expect(host.querySelector('[data-testid="agent-compaction-status"]')?.textContent).toContain('正在压缩上下文')
    expect(host.textContent).toContain('正在提炼前 20 轮架构决策')
    expect(host.textContent).toContain('待处理')

    const subBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('安全审计'),
    )
    expect(subBtn).toBeDefined()
    await act(async () => {
      subBtn!.click()
    })
    expect(onOpenSubagentSession).toHaveBeenCalledWith('sub-session-99', '安全审计')

    const contBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent === '继续生成',
    )
    expect(contBtn).toBeDefined()
    await act(async () => {
      contBtn!.click()
    })
    expect(onContinueTurn).toHaveBeenCalledTimes(1)
  })
})
