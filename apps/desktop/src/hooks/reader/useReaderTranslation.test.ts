// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReaderTranslation } from './useReaderTranslation'
import { useReaderTranslationStore } from '@/stores/reader-translation-store'
import { sendTranslationPrompt } from '@/lib/agent/translation-session'

vi.mock('@/lib/agent/translation-session', async () => ({
  ...await import('@/lib/reader/text-quality'),
  ...await import('@/lib/agent/translation-session'),
  sendTranslationPrompt: vi.fn(), TRANSLATION_MAX_INPUT_CHARS: 4000,
}))
vi.mock('@/stores/app-settings-store', () => ({
  useAppSettingsStore: { getState: () => ({ translationTargetLang: 'zh-CN', translationRuntimeId: 'test', translationModelByRuntime: {}, translationThoughtByRuntime: {} }) },
  translationTargetLabel: () => '简体中文',
}))
vi.mock('@/stores/acp-ui-store', () => ({
  useAcpUiStore: { getState: () => ({ selectedRuntimeId: 'test' }) },
}))

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('translation OCR recovery', () => {
  let root: Root
  let host: HTMLDivElement
  let model: ReturnType<typeof useReaderTranslation>
  let options: Parameters<typeof useReaderTranslation>[0]
  function Harness() { model = useReaderTranslation(options); return null }
  const render = async () => { await act(async () => { root.render(createElement(Harness)) }) }
  const position = { x: 100, y: 150 }

  beforeEach(async () => {
    useReaderTranslationStore.setState({ entries: {} })
    vi.mocked(sendTranslationPrompt).mockReset().mockResolvedValue({ status: 'ok', reply: '译文' })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    options = { getSourceText: () => 'Hello', dimTextSelection: vi.fn(), sourceKey: 'book' }
    await render()
  })
  afterEach(async () => { await act(async () => { root.unmount() }); host.remove() })

  it('translates readable text without invoking OCR', async () => {
    options.recoverSourceText = vi.fn()
    await render()
    await act(async () => { await model.translate(position) })
    expect(options.recoverSourceText).not.toHaveBeenCalled()
    expect(sendTranslationPrompt).toHaveBeenCalledWith(expect.objectContaining({ text: 'Hello' }))
    expect(model.translation?.phase).toBe('done')
  })

  it('shows recognition progress then sends recovered selection only', async () => {
    const recovery = deferred<string>()
    options = { ...options, getSourceText: () => '\u0001is \uE001 book', recoverSourceText: () => recovery.promise }
    await render()
    let pending!: Promise<void>
    await act(async () => { pending = model.translate(position) })
    expect(model.translation?.phase).toBe('recognizing')
    expect(sendTranslationPrompt).not.toHaveBeenCalled()
    await act(async () => { recovery.resolve('This SICP book'); await pending })
    expect(sendTranslationPrompt).toHaveBeenCalledWith(expect.objectContaining({ text: 'This SICP book' }))
    expect(model.translation).toMatchObject({ phase: 'done', sourceText: 'This SICP book', text: '译文' })
  })

  it('does not start translation after dismissal during OCR', async () => {
    const recovery = deferred<string>()
    options = { ...options, getSourceText: () => '\uFFFD', recoverSourceText: () => recovery.promise }
    await render()
    let pending!: Promise<void>
    await act(async () => { pending = model.translate(position) })
    act(() => model.dismiss())
    await act(async () => { recovery.resolve('Old text'); await pending })
    expect(sendTranslationPrompt).not.toHaveBeenCalled()
    expect(model.translation).toBeNull()
  })

  it('discards old OCR results when a newer translation starts', async () => {
    const recovery = deferred<string>()
    options = { ...options, getSourceText: () => '\uFFFD', recoverSourceText: () => recovery.promise }
    await render()
    let pending!: Promise<void>
    await act(async () => { pending = model.translate(position) })
    options = { ...options, getSourceText: () => 'New selection' }
    await render()
    await act(async () => { await model.translate(position) })
    await act(async () => { recovery.resolve('Old text'); await pending })
    expect(sendTranslationPrompt).toHaveBeenCalledTimes(1)
    expect(model.translation?.sourceText).toBe('New selection')
  })

  it('keeps the original selection recovery on retry even after options change', async () => {
    const recover = vi.fn().mockRejectedValueOnce(new Error('OCR 暂不可用')).mockResolvedValue('Original selection')
    options = { ...options, getSourceText: () => '\uFFFD', recoverSourceText: recover }
    await render()
    await act(async () => { await model.translate(position) })
    expect(model.translation).toMatchObject({ phase: 'error', error: 'OCR 暂不可用' })
    options = { ...options, recoverSourceText: vi.fn().mockResolvedValue('Wrong selection') }
    await render()
    await act(async () => { await model.retry() })
    expect(sendTranslationPrompt).toHaveBeenCalledWith(expect.objectContaining({ text: 'Original selection' }))
    expect(recover).toHaveBeenCalledTimes(2)
  })

  it('isolates documents while retaining the original translation for return navigation', async () => {
    const recovery = deferred<string>()
    options = { ...options, getSourceText: () => '\uFFFD', recoverSourceText: () => recovery.promise }
    await render()
    let pending!: Promise<void>
    await act(async () => { pending = model.translate(position) })
    options = { ...options, sourceKey: 'another-book' }
    await render()
    expect(model.translation).toBeNull()
    await act(async () => { recovery.resolve('Old book'); await pending })
    expect(sendTranslationPrompt).toHaveBeenCalledWith(expect.objectContaining({ text: 'Old book' }))
    expect(model.translation).toBeNull()
    options = { ...options, sourceKey: 'book' }
    await render()
    expect(model.translation).toMatchObject({ phase: 'done', sourceText: 'Old book', text: '译文' })
  })

  it('keeps streaming results and moved position across unmount/remount, until explicit dismissal', async () => {
    const response = deferred<Awaited<ReturnType<typeof sendTranslationPrompt>>>()
    let send!: Parameters<typeof sendTranslationPrompt>[0]
    vi.mocked(sendTranslationPrompt).mockImplementationOnce(async (request) => { send = request; return response.promise })
    let pending!: Promise<void>
    await act(async () => { pending = model.translate(position) })
    await act(async () => { send.onDelta?.('第一段'); model.move({ x: 230, y: 160 }); root.unmount() })
    send.onDelta?.('第二段')
    root = createRoot(host)
    await render()
    expect(model.translation).toMatchObject({ text: '第一段第二段', floatingPosition: { x: 230, y: 160 }, phase: 'streaming' })
    await act(async () => { response.resolve({ status: 'ok', reply: '完整译文' }); await pending })
    expect(model.translation?.phase).toBe('done')
    act(() => model.dismiss())
    send.onDelta?.('late')
    await act(async () => { root.unmount() })
    root = createRoot(host)
    await render()
    expect(model.translation).toBeNull()
    expect(useReaderTranslationStore.getState().entries.book).toBeUndefined()
  })

  it('retains the captured note writer after remount and still prevents duplicate saves', async () => {
    const writer = vi.fn(async () => undefined)
    options.captureNoteWriter = () => writer
    await render()
    await act(async () => { await model.translate(position); root.unmount() })
    options = { ...options, captureNoteWriter: () => undefined }
    root = createRoot(host)
    await render()
    await act(async () => { await model.saveNote(); await model.saveNote() })
    expect(writer).toHaveBeenCalledOnce()
    expect(model.translation?.saved).toBe(true)
  })

  it.each(['', '\uFFFD remains', 'a'.repeat(4001)])('never sends invalid recovered text (%#)', async (text) => {
    options = { ...options, getSourceText: () => '\uFFFD', recoverSourceText: async () => text }
    await render()
    await act(async () => { await model.translate(position) })
    expect(model.translation?.phase).toBe('error')
    expect(sendTranslationPrompt).not.toHaveBeenCalled()
  })

  it('shows translation while optional details are being completed', async () => {
    const result = deferred<Awaited<ReturnType<typeof sendTranslationPrompt>>>()
    vi.mocked(sendTranslationPrompt).mockImplementationOnce(async (request) => {
      request.onDelta?.('译文')
      request.onDetails?.({ sourceLanguage: '英语', phrases: [{ text: 'Hello', meaning: '问候' }], terms: [] })
      request.onDetailsStart?.()
      return result.promise
    })
    let pending!: Promise<void>
    await act(async () => { pending = model.translate(position) })
    expect(model.translation).toMatchObject({ phase: 'enriching', text: '译文', details: { sourceLanguage: '英语', phrases: [{ text: 'Hello', meaning: '问候' }] } })
    await act(async () => {
      result.resolve({ status: 'ok', reply: '译文', details: { sourceLanguage: '英语', phrases: [], terms: [] } })
      await pending
    })
    expect(model.translation).toMatchObject({ phase: 'done', details: { sourceLanguage: '英语' } })
  })

  it('saves against the captured selection, prevents duplicate saves and preserves the card', async () => {
    const save = deferred<unknown>()
    const originalWriter = vi.fn(() => save.promise)
    options.captureNoteWriter = () => originalWriter
    await render()
    await act(async () => { await model.translate(position) })
    options = { ...options, getSourceText: () => 'Another selection', captureNoteWriter: () => vi.fn() }
    await render()
    let pending!: Promise<void>
    await act(async () => { pending = model.saveNote(); await model.saveNote() })
    expect(originalWriter).toHaveBeenCalledTimes(1)
    expect(originalWriter).toHaveBeenCalledWith(expect.stringContaining('原文\nHello'), 'Hello')
    expect(model.translation?.saving).toBe(true)
    await act(async () => { save.resolve(undefined); await pending; await model.saveNote() })
    expect(originalWriter).toHaveBeenCalledTimes(1)
    expect(model.translation).toMatchObject({ phase: 'done', text: '译文', saved: true, saving: false })
  })

  it('retains translation on save failure and supports retry', async () => {
    const writer = vi.fn().mockRejectedValueOnce(new Error('磁盘不可写')).mockResolvedValueOnce(undefined)
    options.captureNoteWriter = () => writer
    await render()
    await act(async () => { await model.translate(position) })
    await act(async () => { await model.saveNote() })
    expect(model.translation).toMatchObject({ phase: 'done', text: '译文', saveError: '磁盘不可写', saving: false })
    await act(async () => { await model.saveNote() })
    expect(model.translation).toMatchObject({ saved: true, saveError: undefined })
  })

  it('propagates friendly spawn and connection errors to translation card instead of generic failure', async () => {
    vi.mocked(sendTranslationPrompt).mockResolvedValueOnce({
      status: 'failed',
      reply: '',
      errorCode: 'ACP_SPAWN_ERROR',
      errorMessage: '未检测到 OpenCode CLI（未找到命令 opencode）。请切换 Agent。',
    })
    await act(async () => { await model.translate(position) })
    expect(model.translation).toMatchObject({
      phase: 'error',
      error: '未检测到 OpenCode CLI（未找到命令 opencode）。请切换 Agent。',
    })

    vi.mocked(sendTranslationPrompt).mockRejectedValueOnce(new Error('ACP connection closed'))
    await act(async () => { await model.translate(position) })
    expect(model.translation?.phase).toBe('error')
    expect(model.translation?.error).toContain('翻译服务连接已中断')
  })
})
