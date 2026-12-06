// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResourceBrowserState } from '../../../contracts/resource-slots'

const hoisted = vi.hoisted(() => {
  const baseState: ResourceBrowserState = {
    slot: {
      id: 'slot-1',
      name: 'Test Slot',
      entryUrl: 'https://example.com/',
      lastVisitedUrl: undefined,
      rememberLastUrl: true,
      partition: 'persist:resource-slot-1',
      proxyMode: 'system',
      proxyUrl: undefined,
      downloadTarget: 'workspace',
      customDownloadDir: undefined,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
    },
    currentUrl: 'https://example.com/start',
    title: 'Example',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
  }

  let stateListener: ((next: ResourceBrowserState) => void) | null = null
  const unsubState = vi.fn(() => {
    stateListener = null
  })
  const unsubDownload = vi.fn()

  return {
    baseState,
    emitState: (next: ResourceBrowserState) => stateListener?.(next),
    api: {
      browserGetState: vi.fn(async () => ({ ok: true as const, value: baseState })),
      listDownloads: vi.fn(async () => ({ ok: true as const, value: [] })),
      browserCommand: vi.fn(async () => ({ ok: true as const, value: baseState })),
      onBrowserState: vi.fn((cb: (next: ResourceBrowserState) => void) => {
        stateListener = cb
        return unsubState
      }),
      onDownloadEvent: vi.fn(() => unsubDownload),
    },
    unsubState,
    unsubDownload,
  }
})

vi.mock('@/api/resource-slots-api', () => ({
  resourceSlotsApi: hoisted.api,
}))

import ResourceBrowserApp from './ResourceBrowserApp'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

describe('ResourceBrowserApp', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.clearAllMocks()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('focusing and blurring the address bar does not re-subscribe or refetch browser state, and preserves user input while editing', async () => {
    await act(async () => {
      root.render(createElement(ResourceBrowserApp, { slotId: 'slot-1' }))
      await Promise.resolve()
    })

    expect(hoisted.api.browserGetState).toHaveBeenCalledTimes(1)
    expect(hoisted.api.listDownloads).toHaveBeenCalledTimes(1)
    expect(hoisted.api.onBrowserState).toHaveBeenCalledTimes(1)
    expect(hoisted.api.onDownloadEvent).toHaveBeenCalledTimes(1)

    const input = host.querySelector('input') as HTMLInputElement
    expect(input.value).toBe('https://example.com/start')

    // Focus and type without losing subscription or refetching
    await act(async () => {
      input.focus()
    })
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, 'https://custom-typed.example')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(input.value).toBe('https://custom-typed.example')

    // Background state update while editing must not clobber user input
    await act(async () => {
      hoisted.emitState({
        ...hoisted.baseState,
        currentUrl: 'https://example.com/redirected',
      })
    })
    expect(input.value).toBe('https://custom-typed.example')

    // Blur should not tear down or re-run the subscription effect
    await act(async () => {
      input.blur()
    })

    expect(hoisted.api.browserGetState).toHaveBeenCalledTimes(1)
    expect(hoisted.api.listDownloads).toHaveBeenCalledTimes(1)
    expect(hoisted.api.onBrowserState).toHaveBeenCalledTimes(1)
    expect(hoisted.unsubState).not.toHaveBeenCalled()
    expect(hoisted.unsubDownload).not.toHaveBeenCalled()
  })
})
