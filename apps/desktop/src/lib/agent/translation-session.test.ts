import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AcpConfigOption } from '@yitom/contracts'
import { ok, err } from '@montree/contracts'
import { translationApi } from '@/api/translation-api'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import { TRANSLATION_LOWEST_THOUGHT, TRANSLATION_DEFAULT_THOUGHT } from './translation-config'
import { buildTranslationPrompt, formatTranslationError, hasUnreadableText, sendTranslationPrompt } from './translation-session'
import { TranslationAuthRequiredError, TranslationTransportError } from './translation-transport'
import { sendSubsessionPrompt } from './acp-subsession'

vi.mock('./acp-subsession', () => ({
  sendSubsessionPrompt: vi.fn(async () => ({ status: 'ok', reply: '译文' })),
}))
vi.mock('@/api/translation-api', () => ({ translationApi: { setConfigOption: vi.fn() } }))
vi.mock('./translation-transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./translation-transport')>()
  return {
    ...actual,
    translationConnectionEpoch: () => 0,
    translationClient: (runtimeId: string) => ({ setConfigOption: (payload: object) => translationApi.setConfigOption({ ...payload, runtimeId } as never) }),
  }
})

const models: AcpConfigOption = {
  configId: 'language-model', category: 'model', name: 'Model', type: 'select', currentValue: 'large',
  options: [{ value: 'large', name: 'Large' }, { value: 'small', name: 'Small' }],
}
const effort: AcpConfigOption = {
  configId: 'thinking-level', category: 'thought_level', name: 'Effort', type: 'select', currentValue: 'max',
  options: [{ value: 'max', name: 'Max' }, { value: 'low', name: 'Low' }],
}

beforeEach(() => {
  vi.clearAllMocks()
  useAcpUiStore.setState({ sessionId: 'main', configOptions: [models, effort] })
})

describe('translation-session', () => {
  it('only asks for the target language and does not require a source language', () => {
    const prompt = buildTranslationPrompt('Hello world', '简体中文')
    expect(prompt).toContain('简体中文')
    expect(prompt).toContain('Hello world')
    expect(prompt).not.toContain('source language:')
  })

  it('uses the hidden translate subsession with the streaming delta callback', async () => {
    const onDelta = vi.fn()
    await sendTranslationPrompt({ text: '  Hello  ', targetLang: 'English', onDelta })
    expect(sendSubsessionPrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        purpose: 'translate',
        key: JSON.stringify(['codex-acp', '', TRANSLATION_LOWEST_THOUGHT, 0, 'stream-v3']),
        inheritConfigPreferences: false,
      }),
      expect.stringContaining('English'),
    )
  })

  it('streams translation and incremental details in a single turn without extra MCP round-trips', async () => {
    const onDelta = vi.fn(), onDetails = vi.fn(), onDetailsStart = vi.fn()
    vi.mocked(sendSubsessionPrompt).mockImplementationOnce(async (request) => {
      request.onDelta?.('Unwanted preamble. {"translation":"你')
      expect(request.canRetry?.()).toBe(false)
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(onDelta).toHaveBeenLastCalledWith('你')
      expect(onDetailsStart).not.toHaveBeenCalled()

      request.onDelta?.('好，世界。","sourceLanguage":"英语","phrases":[')
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(onDetailsStart).toHaveBeenCalledOnce()
      expect(onDetails).toHaveBeenLastCalledWith({ sourceLanguage: '英语', phrases: [], terms: [] })

      request.onDelta?.('{"text":"Hello","meaning":"问候"},{"text":"Invented","meaning":"ignored"}')
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(onDetails).toHaveBeenLastCalledWith({
        sourceLanguage: '英语',
        phrases: [{ text: 'Hello', meaning: '问候' }],
        terms: [],
      })

      request.onDelta?.('],"terms":[{"text":"World","meaning":"此处所指的世界"}]}')
      return {
        status: 'ok',
        reply: 'Unwanted preamble. {"translation":"你好，世界。","sourceLanguage":"英语","phrases":[{"text":"Hello","meaning":"问候"},{"text":"Invented","meaning":"ignored"}],"terms":[{"text":"World","meaning":"此处所指的世界"}]}',
      }
    })

    const result = await sendTranslationPrompt({ text: 'Hello World', targetLang: '简体中文', onDelta, onDetails, onDetailsStart })
    expect(sendSubsessionPrompt).toHaveBeenCalledOnce()
    expect(result).toEqual({
      status: 'ok',
      reply: '你好，世界。',
      details: {
        sourceLanguage: '英语',
        phrases: [{ text: 'Hello', meaning: '问候' }],
        terms: [{ text: 'World', meaning: '此处所指的世界' }],
      },
    })
    expect(onDelta.mock.calls.flat().join('')).toBe('你好，世界。')
  })
  it('rejects unstructured free text without displaying it or returning partial results', async () => {
    const onDelta = vi.fn()
    const result = await sendTranslationPrompt({ text: 'Hello', targetLang: '简体中文', onDelta })
    expect(result).toMatchObject({ status: 'failed', reply: '' })
    expect(onDelta).not.toHaveBeenCalled()
    expect(sendSubsessionPrompt).toHaveBeenCalledOnce()
  })
  it('accepts optional empty or omitted phrases/terms in a single turn', async () => {
    vi.mocked(sendSubsessionPrompt).mockResolvedValueOnce({
      status: 'ok',
      reply: '{"translation":"完整译文","sourceLanguage":"英语"}',
    })
    expect(await sendTranslationPrompt({ text: 'Hello', targetLang: '简体中文' })).toEqual({
      status: 'ok',
      reply: '完整译文',
      details: { sourceLanguage: '英语', phrases: [], terms: [] },
    })
    expect(sendSubsessionPrompt).toHaveBeenCalledOnce()
  })

  it('uses independent model/effort configuration and isolates the session key', async () => {
    vi.mocked(sendSubsessionPrompt).mockClear()
    await sendTranslationPrompt({
      text: 'Hello',
      targetLang: 'English',
      runtimeId: 'opencode',
      model: 'fast-model',
    })
    expect(sendSubsessionPrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        purpose: 'translate',
        key: JSON.stringify(['opencode', 'fast-model', TRANSLATION_LOWEST_THOUGHT, 0, 'stream-v3']),
        runtimeId: 'opencode',
        configureSession: expect.any(Function),
      }),
      expect.any(String),
    )
  })

  it('applies model first then lowest effort from refreshed options, without changing main chat', async () => {
    const updatedEffort = { ...effort, options: [{ value: 'high', name: 'High' }, { value: 'minimal', name: 'Minimal' }] }
    vi.mocked(translationApi.setConfigOption)
      .mockResolvedValueOnce(ok({ configOptions: [{ ...models, currentValue: 'small' }, updatedEffort] }))
      .mockResolvedValueOnce(ok({ configOptions: [{ ...models, currentValue: 'small' }, { ...updatedEffort, currentValue: 'minimal' }] }))
    await sendTranslationPrompt({ text: 'Hello', targetLang: 'English', runtimeId: 'opencode', model: 'small' })
    const opts = vi.mocked(sendSubsessionPrompt).mock.calls[0][0]
    const result = await opts.configureSession!('translation', [models, effort])
    expect(translationApi.setConfigOption).toHaveBeenNthCalledWith(1, { runtimeId: 'opencode', sessionId: 'translation', configId: 'language-model', value: 'small' })
    expect(translationApi.setConfigOption).toHaveBeenNthCalledWith(2, { runtimeId: 'opencode', sessionId: 'translation', configId: 'thinking-level', value: 'minimal' })
    expect(result[1].currentValue).toBe('minimal')
    expect(useAcpUiStore.getState().configOptions).toEqual([models, effort])
  })

  it('runtime default effort skips overrides and different efforts get different sessions', async () => {
    await sendTranslationPrompt({ text: 'Hello', targetLang: 'English', thought: TRANSLATION_DEFAULT_THOUGHT })
    const first = vi.mocked(sendSubsessionPrompt).mock.calls[0][0]
    expect(await first.configureSession!('translation', [models, effort])).toEqual([models, effort])
    expect(translationApi.setConfigOption).not.toHaveBeenCalled()
    await sendTranslationPrompt({ text: 'Hello', targetLang: 'English', thought: 'low' })
    expect(vi.mocked(sendSubsessionPrompt).mock.calls[1][0].key).not.toBe(first.key)
  })

  it('does not silently ignore unavailable models or rejected effort changes', async () => {
    await sendTranslationPrompt({ text: 'Hello', targetLang: 'English', model: 'removed' })
    await expect(vi.mocked(sendSubsessionPrompt).mock.calls[0][0].configureSession!('translation', [models, effort])).rejects.toThrow('模型已不可用')
    await sendTranslationPrompt({ text: 'Hello', targetLang: 'English' })
    vi.mocked(translationApi.setConfigOption).mockResolvedValueOnce(err({ code: 'INVALID_ARGUMENT', message: 'effort rejected' }))
    await expect(vi.mocked(sendSubsessionPrompt).mock.calls[1][0].configureSession!('translation', [models, effort])).rejects.toThrow('effort rejected')
  })

  it('detects PDF text-layer replacement characters', () => {
    expect(hasUnreadableText('normal text')).toBe(false)
    expect(hasUnreadableText('�is is the second edition ��� book')).toBe(true)
  })

  it('detects control codes and private glyphs while preserving real typography', () => {
    for (const text of ['\u0001is', '\uE001\uE002', '\u{F0001}', '\uD800', '\u0080']) {
      expect(hasUnreadableText(text)).toBe(true)
    }
    for (const text of ['This SICP book', 'ﬃ ligature', '中文\nEnglish\t✓ □ ☑', '∫ α 𝑥 😀']) {
      expect(hasUnreadableText(text)).toBe(false)
    }
  })

  it('does not send empty selections', async () => {
    vi.mocked(sendSubsessionPrompt).mockClear()
    const result = await sendTranslationPrompt({ text: '   ', targetLang: 'English' })
    expect(result.status).toBe('failed')
    expect(sendSubsessionPrompt).not.toHaveBeenCalled()
  })

  it('formats missing CLI, auth required, and closed transport into friendly messages', () => {
    expect(formatTranslationError(
      new TranslationTransportError('opencode', 'ACP_SPAWN_ERROR', '未检测到 OpenCode CLI（未找到命令 opencode）。'),
      'opencode',
    )).toContain('OpenCode CLI')
    expect(formatTranslationError(
      new Error('spawn opencode.exe ENOENT'),
      'opencode',
    )).toContain('未检测到 OpenCode CLI')
    expect(formatTranslationError(
      new TranslationTransportError('codex-acp', 'BUN_NOT_INSTALLED', 'missing bun'),
      'codex-acp',
    )).toContain('ChatGPT')
    expect(formatTranslationError(
      new TranslationAuthRequiredError('codex-acp', []),
      'codex-acp',
    )).toContain('尚未登录')
    expect(formatTranslationError(
      new Error('ACP connection closed'),
      'codex-acp',
    )).toContain('翻译服务连接已中断')
  })
})
