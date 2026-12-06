// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReaderTranslationState } from '@/hooks/reader/useReaderTranslation'
import { TranslationCard } from './TranslationCard'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
}

const sampleTranslation: ReaderTranslationState = {
  requestId: 'req-ui-1',
  phase: 'done',
  sourceText: 'Alice uses a called the plaintext procedure Enc and decryption algorithm Dec.',
  targetLang: 'zh-CN',
  targetLabel: '简体中文',
  position: { x: 200, y: 200 },
  text: 'Alice 使用名为 Enc 的加密程序和 Dec 解密算法。',
  details: {
    sourceLanguage: '英语',
    phrases: [
      { text: 'called the plaintext', meaning: '被称为明文' },
      { text: 'decryption algorithm', meaning: '解密算法' },
    ],
    terms: [
      { text: 'Enc', meaning: '加密程序' },
      { text: 'Dec', meaning: '解密算法' },
    ],
  },
  canSave: true,
  startedAt: 1,
}

describe('TranslationCard UI enhancements', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
    document.body.innerHTML = ''
  })

  it('links source excerpt highlights bidirectionally with phrase rows and compact term pills, and wires follow-up actions', async () => {
    const onAskAgent = vi.fn()
    await act(async () => {
      root.render(
        createElement(TranslationCard, {
          translation: sampleTranslation,
          onClose: vi.fn(),
          onRetry: vi.fn(),
          onCopy: vi.fn(),
          onSave: vi.fn(),
          onMove: vi.fn(),
          onAskAgent,
        }),
      )
    })

    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.querySelector('section[aria-label="关键短语"]')).not.toBeNull()
    expect(dialog?.querySelector('section[aria-label="专有名词"]')).not.toBeNull()

    // Hover phrase row -> source excerpt span highlights without height or font-weight reflow
    const excerpt = dialog?.querySelector('[data-testid="translation-source-excerpt"]') as HTMLElement | null
    expect(excerpt?.className).toContain('line-clamp-4')
    expect(excerpt?.className).not.toContain('line-clamp-2')

    const phraseRow = dialog?.querySelector('[data-translation-item="called the plaintext"]') as HTMLElement | null
    const sourcePhrase = dialog?.querySelector('[data-translation-match="called the plaintext"]') as HTMLElement | null
    expect(phraseRow).not.toBeNull()
    expect(sourcePhrase).not.toBeNull()

    await act(async () => {
      phraseRow!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(sourcePhrase?.getAttribute('data-highlighted')).toBe('true')
    expect(sourcePhrase?.className).toContain('bg-primary/15')
    expect(sourcePhrase?.className).not.toContain('font-medium')
    expect(excerpt?.className).toContain('line-clamp-4')
    expect(phraseRow?.getAttribute('data-highlighted')).toBe('true')

    await act(async () => {
      phraseRow!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    })
    expect(sourcePhrase?.getAttribute('data-highlighted')).toBeNull()
    expect(excerpt?.className).toContain('line-clamp-4')

    // Hover source term span -> compact term pill highlights
    const sourceTerm = dialog?.querySelector('[data-translation-match="enc"]') as HTMLElement | null
    const termPill = dialog?.querySelector('[data-translation-item="enc"]') as HTMLElement | null
    expect(sourceTerm).not.toBeNull()
    expect(termPill).not.toBeNull()

    await act(async () => {
      sourceTerm!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(termPill?.getAttribute('data-highlighted')).toBe('true')

    // Keep exact bottom button naming so E2E locator for "复制" stays unique
    const copyButtons = Array.from(dialog?.querySelectorAll('button') ?? []).filter((btn) =>
      (btn.textContent ?? '').includes('复制') || (btn.getAttribute('aria-label') ?? '').includes('复制'),
    )
    expect(copyButtons).toHaveLength(1)

    // Bottom "追问" + per-term "深问 Enc"
    const askMain = Array.from(dialog?.querySelectorAll('button') ?? []).find((btn) =>
      (btn.textContent ?? '').includes('追问'),
    )
    expect(askMain).toBeTruthy()
    await act(async () => {
      askMain!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onAskAgent).toHaveBeenCalledWith()

    const askTerm = dialog?.querySelector('button[aria-label="深问 Enc"]') as HTMLElement | null
    expect(askTerm).not.toBeNull()
    await act(async () => {
      askTerm!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onAskAgent).toHaveBeenLastCalledWith({ text: 'Enc', meaning: '加密程序', kind: 'term' })
  })
})
