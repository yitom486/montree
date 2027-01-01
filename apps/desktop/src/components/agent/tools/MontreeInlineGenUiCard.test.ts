// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MontreeInlineGenUiCard } from './MontreeInlineGenUiCard'
import { useGenUiCanvasStore } from '@/stores/gen-ui-canvas-store'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

describe('MontreeInlineGenUiCard', () => {
  let container: HTMLDivElement
  let root: Root
  const queryClient = new QueryClient()

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    useGenUiCanvasStore.getState().closeCard()
  })

  it('矩阵确实缺失数据时等流式结束再提示，修复请求保留字段说明', async () => {
    const raw = JSON.stringify({ type: 'Matrix', props: { columns: ['风险'], rows: ['甲'] } })
    const onSubmit = vi.fn()
    function renderMatrix(streaming: boolean) {
      act(() => {
        root.render(createElement(QueryClientProvider, { client: queryClient },
          createElement(MontreeInlineGenUiCard, {
            cardId: 'missing-cells', raw, closed: !streaming, streaming, threadId: 'thread-1', onSubmit,
          }),
        ))
      })
    }
    renderMatrix(true)
    expect(container.querySelector('[data-testid="gen-ui-inline-degraded"]')).toBeNull()
    renderMatrix(false)
    expect(container.querySelector('[data-testid="gen-ui-inline-degraded"]')?.textContent).toContain('矩阵没有可显示的数据')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="gen-ui-repair-button"]')?.click()
    })
    expect(onSubmit.mock.calls[0]?.[0]?.promptText).toContain('在 cells 中按行填写二维数组')
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    queryClient.clear()
    useGenUiCanvasStore.getState().closeCard()
  })

  it('Matrix 历史消息保留行标题和内嵌单元格，空值才显示占位符', () => {
    const raw = JSON.stringify({
      type: 'Matrix',
      props: {
        columns: ['关注度', '现实风险', '可能获得的回报'],
        rows: [
          { label: '方案甲', cells: ['高', { label: '低', detail: '可控' }, '反馈'] },
          { label: '方案乙', cells: ['低', 0] },
        ],
      },
    })
    act(() => {
      root.render(createElement(QueryClientProvider, { client: queryClient },
        createElement(MontreeInlineGenUiCard, {
          cardId: 'inline-matrix', raw, closed: true, streaming: false, threadId: 'thread-1',
        }),
      ))
    })
    const rows = container.querySelectorAll('[data-testid="gen-ui-matrix"] tbody tr')
    expect([...rows].map(row => [...row.querySelectorAll('th[scope="row"], td > div')].map(cell => cell.textContent)))
      .toEqual([['方案甲', '高', '低可控', '反馈'], ['方案乙', '低', '0', '—']])
  })

  it('闭合失败的 inline gen-ui 展示诊断、可查看原始片段并支持一键让 Agent 修复', async () => {
    const onSubmit = vi.fn()
    act(() => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(MontreeInlineGenUiCard, {
            cardId: 'inline-gen-ui-broken',
            raw: '{"meta":{"title":"损坏仪表盘"}}\n{not-json',
            closed: true,
            streaming: false,
            threadId: 'thread-1',
            onSubmit,
          }),
        ),
      )
    })

    const errorCard = container.querySelector('[data-testid="gen-ui-inline-error"]')
    expect(errorCard).not.toBeNull()
    expect(errorCard?.textContent).toContain('损坏仪表盘')
    expect(errorCard?.textContent).toContain('line:2')

    const toggleRaw = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('查看原始片段'),
    )
    act(() => {
      toggleRaw?.click()
    })
    expect(container.querySelector('[data-testid="gen-ui-inline-raw"]')?.textContent).toContain('{not-json')

    const repairBtn = container.querySelector('[data-testid="gen-ui-repair-button"]') as HTMLButtonElement
    expect(repairBtn).not.toBeNull()
    await act(async () => {
      repairBtn.click()
    })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      resultId: 'inline-gen-ui-broken',
      threadId: 'thread-1',
      displayText: '请修复交互卡片「损坏仪表盘」',
    })
    expect(String(onSubmit.mock.calls[0]?.[0]?.promptText)).toContain('mode=inline-failed')
  })

  it('局部降级卡显示修复条，一键修复引导 montree_patch_ui；展开画布后 patch 自动同步', async () => {
    const onSubmit = vi.fn()
    const raw = [
      '{"meta":{"title":"延迟监控"}}',
      '{"id":"m1","type":"Metric","props":{"label":"P95","value":"120ms"}}',
      '{"id":"bad","type":"NonExistentComp","props":{"text":"x"}}',
    ].join('\n')

    act(() => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(MontreeInlineGenUiCard, {
            cardId: 'inline-gen-ui-live',
            raw,
            closed: true,
            streaming: false,
            threadId: 'thread-live',
            onSubmit,
          }),
        ),
      )
    })

    expect(container.querySelector('[data-testid="gen-ui-inline-degraded"]')?.textContent).toContain('NonExistentComp')

    const repairBtn = container.querySelector('[data-testid="gen-ui-repair-button"]') as HTMLButtonElement
    await act(async () => {
      repairBtn.click()
    })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(String(onSubmit.mock.calls[0]?.[0]?.promptText)).toContain('montree_patch_ui(targetId="inline-gen-ui-live"')

    // 点击「画布」展开至主工作区宽画布
    const canvasToggle = container.querySelector('[data-testid="gen-ui-canvas-toggle"]') as HTMLButtonElement
    expect(canvasToggle).not.toBeNull()
    act(() => {
      canvasToggle.click()
    })
    expect(useGenUiCanvasStore.getState().activeCard?.cardId).toBe('inline-gen-ui-live')
    expect(useGenUiCanvasStore.getState().activeCard?.result.title).toBe('延迟监控')

    // 收到 montree_patch_ui 后，既清除降级条又实时更新宽画布中的卡片定义
    act(() => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(MontreeInlineGenUiCard, {
            cardId: 'inline-gen-ui-live',
            raw,
            closed: true,
            streaming: false,
            threadId: 'thread-live',
            onSubmit,
            patches: [
              {
                schemaVersion: 1,
                kind: 'gen-ui-patch',
                targetId: 'inline-gen-ui-live',
                patch: {
                  title: '延迟监控（已修复）',
                  upsertElements: {
                    bad: { type: 'Text', props: { text: '修复完成' } },
                  },
                },
              },
            ],
          }),
        ),
      )
    })
    expect(container.querySelector('[data-testid="gen-ui-inline-degraded"]')).toBeNull()
    expect(useGenUiCanvasStore.getState().activeCard?.result.title).toBe('延迟监控（已修复）')
    // 已有顶栏「画布」入口，不再在卡内重复渲染独占一行的「放大查看」按钮
    const zoomBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('放大查看'),
    )
    expect(zoomBtn).toBeUndefined()
  })
})
