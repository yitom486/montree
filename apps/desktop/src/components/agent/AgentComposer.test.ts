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
})
