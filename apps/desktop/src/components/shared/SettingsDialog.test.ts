// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsDialog, type SettingsTabId } from './SettingsDialog'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

describe('SettingsDialog', () => {
  let host: HTMLDivElement
  let root: Root
  let queryClient: QueryClient

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    queryClient.clear()
  })

  async function renderDialog(initialTab?: SettingsTabId) {
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(SettingsDialog, {
            open: true,
            initialTab,
            onOpenChange: vi.fn(),
            onOpenErrorLog: vi.fn(),
            onOpenAbout: vi.fn(),
          }),
        ),
      )
    })
  }

  it('renders 7 categorized tabs and switches between sections cleanly', async () => {
    await renderDialog()

    const tabs = Array.from(document.querySelectorAll('[role="tab"]'))
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
      '通用与外观',
      '编辑器',
      '阅读与 OCR',
      '语音朗读',
      'AI 与 Agent',
      '云同步',
      '诊断与调试',
    ])

    expect(document.body.textContent).toContain('外观主题')
    expect(document.body.textContent).not.toContain('羊皮纸')
    expect(document.body.textContent).not.toContain('编辑器字号')

    const themeTrigger = document.body.querySelector('[aria-label="外观主题"]') as HTMLButtonElement
    expect(themeTrigger).not.toBeNull()
    await act(async () => {
      themeTrigger.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(document.body.textContent).toContain('Dracula')
    expect(document.body.textContent).toContain('GitHub 浅色')
    expect(document.body.textContent).toContain('Catppuccin 摩卡')
    expect(document.body.textContent).toContain('Nord 北欧极光')

    const auraBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '极光柔雾',
    ) as HTMLButtonElement | undefined
    expect(auraBtn).toBeDefined()
    await act(async () => {
      auraBtn?.click()
    })
    expect(document.body.querySelector('[aria-label="背景透明度"]')).not.toBeNull()
    expect(document.body.querySelector('[aria-label="背景模糊度"]')).not.toBeNull()

    const editorTab = tabs.find((tab) => tab.textContent?.trim() === '编辑器') as HTMLButtonElement
    await act(async () => {
      editorTab.click()
    })
    expect(document.body.textContent).toContain('编辑器字号')

    const aiTab = tabs.find((tab) => tab.textContent?.trim() === 'AI 与 Agent') as HTMLButtonElement
    await act(async () => {
      aiTab.click()
    })
    expect(document.body.textContent).toContain('Agent 与运行环境')
    expect(document.body.textContent).toContain('MCP 工具编排模式')
    expect(document.body.textContent).toContain('审阅模式')
    expect(document.body.textContent).toContain('划词翻译')

    const debugTab = tabs.find((tab) => tab.textContent?.trim() === '诊断与调试') as HTMLButtonElement
    await act(async () => {
      debugTab.click()
    })
    expect(document.body.textContent).toContain('详细控制台日志')
  })

  it('opens directly to initialTab when specified', async () => {
    await renderDialog('tts')
    const ttsTab = Array.from(document.querySelectorAll('[role="tab"]')).find(
      (tab) => tab.textContent?.trim() === '语音朗读',
    )
    expect(ttsTab?.getAttribute('aria-selected')).toBe('true')
    expect(document.body.textContent).toContain('语音朗读设置')
  })
})
