// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatUiProvider, GenUiCard } from '@yitom/chat-ui'
import type { PresentGenUi } from '@yitom/contracts'
import { createMontreeCardHostBridge } from '@/lib/agent/card-host-bridge'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import { useGenUiCanvasStore } from '@/stores/gen-ui-canvas-store'
import { GenUiCanvasPane } from './GenUiCanvasPane'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

describe('GenUiCanvasPane 与 cardHostBridge.onCallTool 集成', () => {
  let container: HTMLDivElement
  let root: Root
  const queryClient = new QueryClient()

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    useGenUiCanvasStore.getState().closeCard()
    useAcpUiStore.setState({ activeThreadId: 'thread-canvas', prompting: false } as never)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    queryClient.clear()
    useGenUiCanvasStore.getState().closeCard()
  })

  it('GenUiCanvasPane 展示展开卡片，支持返回文档、Esc 与切线程自动收起', async () => {
    const card: PresentGenUi = {
      schemaVersion: 1,
      kind: 'gen-ui',
      id: 'present-gen-ui-wide-1',
      title: '宽画布分析板',
      summary: '并排协作视图',
      spec: {
        root: 'r',
        elements: {
          r: { type: 'Metric', props: { label: '章节数', value: '12' } },
        },
      },
    }

    useGenUiCanvasStore.getState().openCard({
      cardId: card.id,
      threadId: 'thread-canvas',
      result: card,
    })

    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(GenUiCanvasPane),
        ),
      )
      await new Promise((r) => setTimeout(r, 30))
    })

    expect(container.querySelector('[data-testid="gen-ui-canvas-pane"]')).not.toBeNull()
    expect(container.textContent).toContain('宽画布分析板')
    expect(container.textContent).toContain('12')

    // 按 Esc 关闭画布
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(useGenUiCanvasStore.getState().activeCard).toBeNull()
    expect(container.querySelector('[data-testid="gen-ui-canvas-pane"]')).toBeNull()

    // 重新打开后切换活跃对话线程 -> 自动收起避免串线
    act(() => {
      useGenUiCanvasStore.getState().openCard({
        cardId: card.id,
        threadId: 'thread-canvas',
        result: card,
      })
    })
    expect(container.querySelector('[data-testid="gen-ui-canvas-pane"]')).not.toBeNull()

    act(() => {
      useAcpUiStore.setState({ activeThreadId: 'thread-other' } as never)
    })
    expect(useGenUiCanvasStore.getState().activeCard).toBeNull()
  })

  it('GenUiCard 的 action="callTool" 经 createMontreeCardHostBridge 读取文档并把结果写回本地状态', async () => {
    const resolveSnapshot = vi.fn(async () => JSON.stringify({ unitCount: 18, format: 'epub' }))
    const bridge = createMontreeCardHostBridge({
      getThreadId: () => 'thread-canvas',
      onOpenLink: vi.fn(),
      resolveSnapshot,
    })

    const card: PresentGenUi = {
      schemaVersion: 1,
      kind: 'gen-ui',
      id: 'present-gen-ui-calltool-1',
      title: '目录查询器',
      spec: {
        root: 'root',
        state: { tocInfo: { unitCount: 0 } },
        elements: {
          root: { type: 'Stack', children: ['metric', 'btn'] },
          metric: {
            type: 'Metric',
            props: { label: '章节总数', value: '{{tocInfo.unitCount}} 章' },
          },
          btn: {
            type: 'Button',
            props: {
              label: '读取目录',
              action: 'callTool',
              toolName: 'montree_read',
              args: { scope: 'toc' },
              resultKey: 'tocInfo',
            },
          },
        },
      },
    }

    act(() => {
      root.render(
        createElement(ChatUiProvider, {
          value: { cardHostBridge: bridge },
          children: createElement(GenUiCard, { result: card, threadId: 'thread-canvas', zoomable: false }),
        }),
      )
    })

    expect(container.textContent).toContain('0 章')

    const callBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('读取目录'),
    ) as HTMLButtonElement
    expect(callBtn).toBeTruthy()

    await act(async () => {
      callBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(resolveSnapshot).toHaveBeenCalledWith('toc.json', {})
    expect(container.textContent).toContain('18 章')
  })
})
