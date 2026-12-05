// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHeaderOverflowMenu } from './AgentHeaderOverflowMenu'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

/**
 * Agent 头部 ⋯ 菜单：动作收敛、致灰透传、模式分支。
 */
describe('AgentHeaderOverflowMenu', () => {
  let container: HTMLDivElement
  let root: Root

  const handlers = () => ({
    onNewThread: vi.fn(),
    onClearMessages: vi.fn(),
    onMinimizeToCapsule: vi.fn(),
    onDockPanel: vi.fn(),
    onFloatPanel: vi.fn(),
  })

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
    document.body.innerHTML = ''
  })

  async function renderMenu(props: Record<string, unknown>) {
    await act(async () => {
      root.render(createElement(AgentHeaderOverflowMenu, props as never))
    })
  }

  async function ensureOpen() {
    if (document.body.querySelectorAll('[role="menuitem"]').length > 0) return
    const trigger = container.querySelector(
      'button[aria-label="更多面板操作"]',
    ) as HTMLElement | null
    expect(trigger).not.toBeNull()
    try {
      trigger!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    } catch {
      // 无 PointerEvent 实现时回落纯 click
    }
    trigger!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    trigger!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    trigger!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await act(async () => {})
  }

  function menuItems(): HTMLElement[] {
    return Array.from(document.body.querySelectorAll('[role="menuitem"]')) as HTMLElement[]
  }

  async function clickItem(text: string) {
    await ensureOpen()
    const el = menuItems().find((item) => (item.textContent ?? '').includes(text)) as HTMLElement
    expect(el).not.toBeUndefined()
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await act(async () => {})
  }

  it('悬浮模式：新对话/清空/最小化/停靠齐全', async () => {
    await renderMenu({ ...handlers(), floating: true })
    await ensureOpen()
    const names = menuItems().map((el) => el.textContent ?? '')
    for (const expected of ['新对话', '清空当前对话', '最小化为极简胶囊', '停靠回侧栏']) {
      expect(names.some((name) => name.includes(expected))).toBe(true)
    }
    expect(names.some((name) => name.includes('切换为悬浮伴读小窗'))).toBe(false)
  })

  it('侧栏模式：展示悬浮化入口', async () => {
    await renderMenu({ ...handlers(), floating: false })
    await ensureOpen()
    const names = menuItems().map((el) => el.textContent ?? '')
    expect(names.some((name) => name.includes('切换为悬浮伴读小窗'))).toBe(true)
    expect(names.some((name) => name.includes('停靠回侧栏'))).toBe(false)
  })

  it('点击直达回调', async () => {
    const h = handlers()
    await renderMenu({ ...h, floating: true })
    await clickItem('新对话')
    expect(h.onNewThread).toHaveBeenCalledTimes(1)
    await clickItem('清空当前对话')
    expect(h.onClearMessages).toHaveBeenCalledTimes(1)
    await clickItem('停靠回侧栏')
    expect(h.onDockPanel).toHaveBeenCalledTimes(1)
  })

  it('对话进行中新建/清空致灰', async () => {
    await renderMenu({ ...handlers(), floating: false, actionDisabled: true })
    await ensureOpen()
    const byName = (text: string) =>
      menuItems().find((el) => (el.textContent ?? '').includes(text)) as HTMLElement
    expect(byName('新对话').getAttribute('aria-disabled')).toBe('true')
    expect(byName('清空当前对话').getAttribute('aria-disabled')).toBe('true')
  })

  it('生成回复时仍可查看只读 MCP 和 Skills 详情', async () => {
    const onInspectMcp = vi.fn(), onInspectSkills = vi.fn()
    await renderMenu({ ...handlers(), floating: false, actionDisabled: true, onInspectMcp, onInspectSkills })
    await clickItem('MCP 连接详情')
    expect(onInspectMcp).toHaveBeenCalledOnce()
    await clickItem('Skills 技能详情')
    expect(onInspectSkills).toHaveBeenCalledOnce()
  })

  it('shows an opt-in checkbox for Montree MCP write approval when Antigravity is selected', async () => {
    const onChangeAntigravityMcpTrust = vi.fn()
    await renderMenu({ ...handlers(), floating: false, onChangeAntigravityMcpTrust })
    await ensureOpen()
    const item = Array.from(document.body.querySelectorAll('[role="menuitemcheckbox"]'))
      .find(node => node.textContent?.includes('Full mode'))
    expect(item?.getAttribute('aria-checked')).toBe('false')
    await act(async () => { item?.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(onChangeAntigravityMcpTrust).toHaveBeenCalledWith(true)
  })

  it('仅在支持 logout 且已提供回调时展示退出 Agent 登录并透传触发与禁用态', async () => {
    const onLogout = vi.fn()
    await renderMenu({ ...handlers(), floating: false, logoutSupported: false, onLogout })
    await ensureOpen()
    expect(menuItems().some((el) => (el.textContent ?? '').includes('退出 Agent 登录'))).toBe(false)

    await renderMenu({ ...handlers(), floating: false, logoutSupported: true, actionDisabled: true, onLogout })
    await ensureOpen()
    const disabledItem = menuItems().find((el) => (el.textContent ?? '').includes('退出 Agent 登录'))!
    expect(disabledItem.getAttribute('aria-disabled')).toBe('true')

    await renderMenu({ ...handlers(), floating: false, logoutSupported: true, actionDisabled: false, onLogout })
    await clickItem('退出 Agent 登录')
    expect(onLogout).toHaveBeenCalledTimes(1)
  })

  it('renders unified Code Mode submenu without legacy PTC checkbox', async () => {
    const onChangeMcpCodeMode = vi.fn()
    await renderMenu({
      ...handlers(),
      floating: false,
      mcpCodeMode: 'read-only',
      onChangeMcpCodeMode,
    })
    await ensureOpen()
    const names = menuItems().map((el) => el.textContent ?? '')
    expect(names.some((name) => name.includes('Code Mode') && name.includes('只读'))).toBe(true)
    const checkboxes = Array.from(document.body.querySelectorAll('[role="menuitemcheckbox"]'))
      .map((node) => node.textContent ?? '')
    expect(checkboxes.some((label) => label.includes('PTC'))).toBe(false)
  })

  it('renders Generative UI checkbox unchecked by default and toggles via callback', async () => {
    const onChangeGenerativeUiEnabled = vi.fn()
    await renderMenu({
      ...handlers(),
      floating: false,
      onChangeGenerativeUiEnabled,
    })
    await ensureOpen()
    const item = Array.from(document.body.querySelectorAll('[role="menuitemcheckbox"]'))
      .find((node) => node.textContent?.includes('生成式 UI'))
    expect(item).toBeTruthy()
    expect(item?.getAttribute('aria-checked')).toBe('false')
    await act(async () => { item?.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(onChangeGenerativeUiEnabled).toHaveBeenCalledWith(true)
  })

  it('按能力门控展示压缩上下文 / 分支对话 / 回退上一轮，并透传禁用态与点击回调', async () => {
    const onCompact = vi.fn()
    const onFork = vi.fn()
    const onRewind = vi.fn()

    await renderMenu({ ...handlers(), floating: false })
    await ensureOpen()
    const hidden = menuItems().map((el) => el.textContent ?? '')
    expect(hidden.some((n) => n.includes('压缩上下文'))).toBe(false)
    expect(hidden.some((n) => n.includes('分支当前对话'))).toBe(false)
    expect(hidden.some((n) => n.includes('回退上一轮'))).toBe(false)

    await renderMenu({
      ...handlers(),
      floating: false,
      actionDisabled: true,
      compactionSupported: true,
      forkSupported: true,
      rewindSupported: true,
      onCompact,
      onFork,
      onRewind,
    })
    await ensureOpen()
    for (const label of ['压缩上下文', '分支当前对话', '回退上一轮']) {
      const item = menuItems().find((el) => (el.textContent ?? '').includes(label))
      expect(item?.getAttribute('aria-disabled')).toBe('true')
    }

    await renderMenu({
      ...handlers(),
      floating: false,
      actionDisabled: false,
      compactionSupported: true,
      forkSupported: true,
      rewindSupported: true,
      onCompact,
      onFork,
      onRewind,
    })
    await clickItem('压缩上下文')
    await clickItem('分支当前对话')
    await clickItem('回退上一轮')
    expect(onCompact).toHaveBeenCalledTimes(1)
    expect(onFork).toHaveBeenCalledTimes(1)
    expect(onRewind).toHaveBeenCalledTimes(1)
  })
})
