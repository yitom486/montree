// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
})
