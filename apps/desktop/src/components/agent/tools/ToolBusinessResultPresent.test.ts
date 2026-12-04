// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToolBusinessResult } from './ToolBusinessResult'
import { buildDiagramHtml } from '@/lib/agent/context/present-diagram'
import { toast } from 'sonner'
import type { AcpChatMessage } from '@/stores/acp-chat-types'

vi.mock('@/components/markdown/MarkmapBlock', async () => {
  const { createElement } = await import('react')
  return {
    MarkmapBlock: ({ source }: { source: string }) =>
      createElement('div', { 'data-testid': 'markmap-block-mock' }, source),
  }
})

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function toolMessage(detail: string, title = 'montree_present'): AcpChatMessage {
  return {
    id: 'tool-present-1',
    role: 'tool',
    text: detail,
    createdAt: 1000,
    updatedAt: 2000,
    toolCallId: 'tc-present-1',
    toolKind: 'other',
    toolTitle: title,
    toolStatus: 'completed',
    streaming: false,
    toolContentText: detail,
  }
}

const COMPARE = JSON.stringify({
  schemaVersion: 1,
  kind: 'chapter-comparison',
  id: 'present-chapter-comparison-e2e01',
  title: '两章比较',
  documentFingerprint: '/books/a.epub',
  chapters: [
    { key: 'c1', label: '第一章', flatIndex: 0 },
    { key: 'c2', label: '第二章', flatIndex: 1 },
  ],
  items: [{ id: 'i1', dimension: '论点', chapterKey: 'c1', excerpt: '原文', verified: true, flatIndex: 0 }],
})

const ARTIFACT = JSON.stringify({
  schemaVersion: 1,
  kind: 'html-artifact',
  id: 'present-html-artifact-e2e01',
  title: '计数器',
  html: '<button>按</button>',
})

const MINDMAP = JSON.stringify({
  schemaVersion: 1,
  kind: 'html-artifact',
  id: 'present-html-artifact-mindmap',
  title: '通知映射导图',
  inline: true,
  html: buildDiagramHtml({
    diagramType: 'mindmap',
    title: '通知映射导图',
    nodes: [
      { id: 'root', label: 'session/update 通知' },
      { id: 'content', label: '内容流 (3 种)', details: '【a】正文\n【b】思考\n【c】回放' },
      { id: 'tool', label: '工具活动 (2 种)' },
    ],
    edges: [
      { from: 'root', to: 'content' },
      { from: 'root', to: 'tool' },
    ],
  }),
})

describe('ToolBusinessResult present 分发', () => {
  let container: HTMLDivElement
  let root: Root
  const queryClient = new QueryClient()

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  function render(message: AcpChatMessage) {
    act(() => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(ToolBusinessResult, { message }),
        ),
      )
    })
  }

  it('比较卡挂载并可筛选', () => {
    render(toolMessage(COMPARE))
    expect(container.querySelector('[data-testid="chapter-comparison-card"]')).not.toBeNull()
    expect(container.textContent).toContain('两章比较')
  })

  it('HTML 卡挂载且未打开不执行脚本', () => {
    render(toolMessage(ARTIFACT))
    expect(container.querySelector('[data-testid="html-artifact-card"]')).not.toBeNull()
    expect(container.querySelector('iframe')).toBeNull()
  })

  it('思维导图快照走 Markmap 卡而不是隔离 iframe', async () => {
    render(toolMessage(MINDMAP))
    // 等待懒加载的 Markmap 卡落地，避免 Suspense 在 act 外完成
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    const card = container.querySelector('[data-testid="mindmap-present-card"]')
    expect(card).not.toBeNull()
    expect(card?.getAttribute('data-node-count')).toBe('3')
    expect(container.querySelector('[data-testid="html-artifact-card"]')).toBeNull()
    expect(container.querySelector('iframe')).toBeNull()
  })

  it('montree_present 非法载荷给可读失败不崩溃', () => {
    render(toolMessage('{"kind":"chapter-comparison","schemaVersion":1}'))
    expect(container.textContent).toContain('呈现结果无法解析')
  })

  it('agy 读取工具 schema 文件不误报呈现失败', () => {
    render(toolMessage(JSON.stringify({ name: 'montree_present', inputSchema: { properties: { kind: { enum: ['html-artifact', 'chapter-comparison'] } } } }), 'Read: C:/mcp/montree/montree_present.json'))
    expect(container.textContent).not.toContain('呈现结果无法解析')
    expect(container.querySelector('[data-testid="html-artifact-card"]')).toBeNull()
  })

  it('enrich 挂载的 presentResult 优先使用', () => {
    const message = toolMessage(COMPARE)
    message.presentResult = JSON.parse(COMPARE)
    render(message)
    expect(container.querySelector('[data-testid="chapter-comparison-card"]')).not.toBeNull()
  })

  it('跨文档定位被禁止：不导航、给引导（需结合归属）', async () => {
    const markFailure = await import('@/lib/agent/mark-proposal-failure')
    const openSpy = vi.spyOn(markFailure, 'openChapterForMarkRecovery')
    const toastSpy = vi.spyOn(toast, 'message')
    const { useActiveDocumentStore } = await import('@/stores/active-document-store')
    const prev = useActiveDocumentStore.getState().filePath
    useActiveDocumentStore.setState({ filePath: '/books/b.epub' })
    try {
      const message = toolMessage(COMPARE)
      message.presentResult = {
        ...JSON.parse(COMPARE),
        documentFingerprint: '/books/a.epub',
        documentLabel: 'a.epub',
      }
      render(message)
      const locate = [...container.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('定位原文'),
      ) as HTMLElement
      expect(locate).toBeTruthy()
      await act(async () => {
        locate.click()
      })
      expect(openSpy).not.toHaveBeenCalled()
      expect(toastSpy).toHaveBeenCalledOnce()
      expect(String(toastSpy.mock.calls[0]?.[0] ?? '')).toContain('请先打开原文档后再定位')
    } finally {
      openSpy.mockRestore()
      toastSpy.mockRestore()
      useActiveDocumentStore.setState({ filePath: prev })
    }
  })

  it('等待定位期间切换文档不广播（P1：await 后复核）', async () => {
    const markFailure = await import('@/lib/agent/mark-proposal-failure')
    const linkage = await import('@/lib/reader/marks/mark-linkage')
    let release!: (ok: boolean) => void
    const pending = new Promise<boolean>((r) => { release = r })
    const openSpy = vi.spyOn(markFailure, 'openChapterForMarkRecovery').mockReturnValueOnce(pending)
    const emitSpy = vi.spyOn(linkage, 'emitAnchorHighlight')
    const toastSpy = vi.spyOn(toast, 'message')
    const { useActiveDocumentStore } = await import('@/stores/active-document-store')
    const prev = useActiveDocumentStore.getState().filePath
    useActiveDocumentStore.setState({ filePath: '/books/a.epub' })
    try {
      const message = toolMessage(COMPARE)
      message.presentResult = {
        ...JSON.parse(COMPARE),
        documentFingerprint: '/books/a.epub',
        documentLabel: 'a.epub',
      }
      render(message)
      const locate = [...container.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('定位原文'),
      ) as HTMLElement
      expect(locate).toBeTruthy()
      act(() => {
        locate.click()
      })
      // 导航等待期间切到 B：完成后不得把 A 摘录广播到 B
      useActiveDocumentStore.setState({ filePath: '/books/b.epub' })
      await act(async () => {
        release(true)
        await pending
      })
      expect(emitSpy).not.toHaveBeenCalled()
      expect(String(toastSpy.mock.calls.at(-1)?.[0] ?? '')).toContain('请先打开原文档后再定位')
    } finally {
      openSpy.mockRestore()
      emitSpy.mockRestore()
      toastSpy.mockRestore()
      useActiveDocumentStore.setState({ filePath: prev })
    }
  })

  it('montree_render_ui 返回的 gen-ui 结果经 GenUiCardLazy 渲染并可交互提交', async () => {
    const genUi = JSON.stringify({
      schemaVersion: 1,
      kind: 'gen-ui',
      id: 'present-gen-ui-e2e01',
      title: '发布前检查看板',
      summary: '声明式扁平树卡片',
      spec: {
        root: 'root',
        elements: {
          root: { type: 'Stack', children: ['kpi', 'sel', 'btn'] },
          kpi: { type: 'Metric', props: { label: '覆盖率', value: '95%', delta: '+8%', trend: 'up' } },
          sel: {
            type: 'Select',
            props: {
              id: 'env',
              label: '目标环境',
              defaultValue: 'staging',
              options: [
                { value: 'staging', label: '预发' },
                { value: 'prod', label: '生产' },
              ],
            },
          },
          btn: { type: 'Button', props: { label: '开始发布', action: 'submit' } },
        },
      },
    })
    const onGenerativeSubmit = vi.fn()
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(ToolBusinessResult, {
            message: toolMessage(genUi, 'montree_render_ui'),
            threadId: 'thread-gen-ui',
            onGenerativeSubmit,
          }),
        ),
      )
      await new Promise((r) => setTimeout(r, 30))
    })

    expect(container.querySelector('[data-testid="gen-ui-card"]')).not.toBeNull()
    expect(container.textContent).toContain('发布前检查看板')
    expect(container.textContent).toContain('95%')

    const prodBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '生产')
    const submitBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('开始发布'))
    expect(prodBtn).toBeTruthy()
    expect(submitBtn).toBeTruthy()

    await act(async () => {
      prodBtn!.click()
    })
    await act(async () => {
      submitBtn!.click()
    })
    expect(onGenerativeSubmit).toHaveBeenCalledTimes(1)
    expect(onGenerativeSubmit.mock.calls[0]?.[0]).toMatchObject({
      resultId: 'present-gen-ui-e2e01',
      threadId: 'thread-gen-ui',
      selections: { env: 'prod' },
    })
  })

  it('mcp-app 结果经 McpAppCardLazy 渲染并在宿主内置浏览器打开安全外链', async () => {
    const mcpApp = JSON.stringify({
      schemaVersion: 1,
      kind: 'mcp-app',
      id: 'present-mcp-app-unit01',
      title: '外部 MCP 交互面板',
      resourceUri: 'ui://partner/dashboard',
      html: '<div>MCP App Content</div>',
    })
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(ToolBusinessResult, {
            message: toolMessage(mcpApp, 'partner_query_tool'),
            threadId: 'thread-mcp-app',
          }),
        ),
      )
      await new Promise((r) => setTimeout(r, 30))
    })
    expect(container.querySelector('[data-testid="mcp-app-card"]')).not.toBeNull()
    const iframe = container.querySelector('iframe[data-testid="mcp-app-frame"]') as HTMLIFrameElement
    expect(iframe).not.toBeNull()
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts')
    expect(iframe.getAttribute('data-resource-uri')).toBe('ui://partner/dashboard')
  })
})
