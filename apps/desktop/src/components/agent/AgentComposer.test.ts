// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentComposer } from './AgentComposer'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
describe('community composer keyboard', () => {
  let host: HTMLDivElement, root: Root
  beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
  afterEach(() => { act(() => root.unmount()); host.remove() })
  const mount = async (prompting = false) => {
    const send = vi.fn(), cancel = vi.fn(), change = vi.fn()
    await act(async () => root.render(createElement(AgentComposer, { draft: '中文内容', onDraftChange: change, disabled: false, prompting, promptCapabilities: { image: false, audio: false, embeddedContext: false }, toolbarStart: null, onSubmit: send, onCancel: cancel })))
    return { send, cancel, change, textarea: host.querySelector('textarea')! }
  }
  it('Enter submits; Shift+Enter and native IME confirmation do not', async () => {
    const { send, change, textarea } = await mount()
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })))
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })))
    expect(send).not.toHaveBeenCalled()
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0].text).toBe('中文内容')
    expect(change).toHaveBeenCalledExactlyOnceWith('')
  })
  it('composition lifecycle protects Enter even when a platform omits isComposing', async () => {
    const { send, textarea } = await mount()
    await act(async () => textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(send).not.toHaveBeenCalled()
    await act(async () => textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('streaming Stop cancels without submitting another message', async () => {
    const { send, cancel } = await mount(true)
    await act(async () => (host.querySelector('[aria-label="停止"]') as HTMLButtonElement).click())
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  it('shows slash command autocomplete when typing / and selects via Enter without submitting', async () => {
    const send = vi.fn(), cancel = vi.fn(), change = vi.fn()
    const commands = [
      { name: 'compact', description: '压缩会话上下文', input: { hint: 'scope' } },
      { name: 'review', description: '审阅变更' },
    ]
    await act(async () => {
      root.render(
        createElement(AgentComposer, {
          draft: '/',
          onDraftChange: change,
          disabled: false,
          prompting: false,
          promptCapabilities: { image: false, audio: false, embeddedContext: false },
          availableCommands: commands,
          toolbarStart: null,
          onSubmit: send,
          onCancel: cancel,
        }),
      )
    })

    const listbox = host.querySelector('[role="listbox"]')
    expect(listbox).not.toBeNull()
    expect(listbox?.textContent).toContain('/compact')
    expect(listbox?.textContent).toContain('/review')

    const textarea = host.querySelector('textarea')!
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    expect(send).not.toHaveBeenCalled()
    expect(change).toHaveBeenCalledWith('/review ')

    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(host.querySelector('[role="listbox"]')).toBeNull()
  })

  it('canSteer 启用且正在回复时：Enter 与中途引导按钮触发 onSteer 而不取消当前回合', async () => {
    const send = vi.fn(), steer = vi.fn(), cancel = vi.fn(), change = vi.fn()
    await act(async () => {
      root.render(
        createElement(AgentComposer, {
          draft: '先重点检查第三章',
          onDraftChange: change,
          disabled: false,
          prompting: true,
          canSteer: true,
          promptCapabilities: { image: false, audio: false, embeddedContext: false },
          toolbarStart: null,
          onSubmit: send,
          onSteer: steer,
          onCancel: cancel,
        }),
      )
    })

    const steerBtn = host.querySelector('[aria-label="中途引导"]') as HTMLButtonElement | null
    expect(steerBtn).not.toBeNull()
    expect(host.querySelector('[aria-label="停止"]')).not.toBeNull()

    const textarea = host.querySelector('textarea')!
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(steer).toHaveBeenCalledTimes(1)
    expect(steer.mock.calls[0][0].text).toBe('先重点检查第三章')
    expect(change).toHaveBeenCalledWith('')
    expect(cancel).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()

    await act(async () => {
      steerBtn!.click()
    })
    expect(steer).toHaveBeenCalledTimes(2)
  })

  it('异步 onSteer 返回 false 时保留草稿，返回 true 后才清空并防止重复提交', async () => {
    let resolveFirst: ((ok: boolean) => void) | null = null
    let resolveSecond: ((ok: boolean) => void) | null = null
    const steer = vi
      .fn()
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => { resolveFirst = resolve }))
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => { resolveSecond = resolve }))
    const send = vi.fn(), cancel = vi.fn(), change = vi.fn()

    await act(async () => {
      root.render(
        createElement(AgentComposer, {
          draft: '保留我直到成功',
          onDraftChange: change,
          disabled: false,
          prompting: true,
          canSteer: true,
          promptCapabilities: { image: false, audio: false, embeddedContext: false },
          toolbarStart: null,
          onSubmit: send,
          onSteer: steer,
          onCancel: cancel,
        }),
      )
    })

    const textarea = host.querySelector('textarea')!
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(steer).toHaveBeenCalledTimes(1)
    expect(change).not.toHaveBeenCalled()

    // In-flight steer ignores rapid duplicate submit
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(steer).toHaveBeenCalledTimes(1)

    // Failure keeps draft intact
    await act(async () => {
      resolveFirst!(false)
      await Promise.resolve()
    })
    expect(change).not.toHaveBeenCalled()

    // Second attempt succeeds and clears draft
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(steer).toHaveBeenCalledTimes(2)
    await act(async () => {
      resolveSecond!(true)
      await Promise.resolve()
    })
    expect(change).toHaveBeenCalledExactlyOnceWith('')
  })
})
