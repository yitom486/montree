import { describe, expect, it, vi } from 'vitest'
import { applyTranslationOutput, createTranslationTextStream, emptyTranslationOutput, translationNote, type TranslationDetails } from './translation-result'
const details = { sourceLanguage: '英语', phrases: [{ text: 'second edition', meaning: '第二版' }], terms: [{ text: 'SICP', meaning: '此处的书名缩写' }] }
const source = 'This is the second edition SICP book.'
describe('structured translation results', () => {
  it('appends text and each explanation immediately, filters invented/duplicate entries', () => {
    let state = emptyTranslationOutput()
    state = applyTranslationOutput(state, { type: 'text', text: '这是' }, source)
    state = applyTranslationOutput(state, { type: 'text', text: '第二版。' }, source)
    expect(state.text).toBe('这是第二版。')
    state = applyTranslationOutput(state, { type: 'phrase', ...details.phrases[0] }, source)
    expect(state.details.phrases).toEqual(details.phrases)
    for (const text of ['SECOND EDITION', 'invented phrase']) state = applyTranslationOutput(state, { type: 'phrase', text, meaning: 'discard' }, source)
    expect(state.details.phrases).toHaveLength(1)
    state = applyTranslationOutput(state, { type: 'term', ...details.terms[0] }, source)
    expect(state.details.terms).toEqual(details.terms)
    state = applyTranslationOutput(state, { type: 'done' }, source)
    expect(applyTranslationOutput(state, { type: 'text', text: 'late' }, source)).toBe(state)
  })
  it('formats a self-contained note with original text, translation, language and explanations', () => {
    const note = translationNote(source, '译文', '简体中文', details)
    for (const text of [source, '译文', '英语 → 简体中文', '关键短语', 'second edition：第二版', '专有名词', 'SICP：此处的书名缩写']) expect(note).toContain(text)
  })
})

describe('real translation text stream', () => {
  it('publishes incomplete translation strings without waiting for a JSON object or turn completion', async () => {
    const deltas: string[] = []
    const stream = createTranslationTextStream(delta => deltas.push(delta))
    stream.append('Explanation that must stay hidden.\n{"translation":"第')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(deltas.join('')).toBe('第')
    stream.append('一段')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(deltas.join('')).toBe('第一段')
    stream.append('。","sourceLanguage":"英语"}')
    expect(await stream.finish('complete reply is not appended twice')).toEqual({
      text: '第一段。',
      sourceLanguage: '英语',
      details: { sourceLanguage: '英语', phrases: [], terms: [] },
    })
    expect(deltas.join('')).toBe('第一段。')
  })

  it('streams details progressively only as sourceLanguage/phrase/term entries complete and enforces grounding & caps', async () => {
    const deltas: string[] = []
    const detailSnapshots: TranslationDetails[] = []
    const onDetailsStart = vi.fn()
    const stream = createTranslationTextStream(
      delta => deltas.push(delta),
      {
        sourceText: 'Hello second edition SICP alpha beta gamma Rust LLVM world.',
        onDetailsStart,
        onDetails: next => detailSnapshots.push(next),
      },
    )

    stream.append('{"translation":"译文主体。')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(deltas.join('')).toBe('译文主体。')
    expect(onDetailsStart).not.toHaveBeenCalled()
    expect(detailSnapshots).toHaveLength(0)

    stream.append('","sourceLanguage":"英')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(onDetailsStart).toHaveBeenCalledOnce()
    // Half-typed sourceLanguage must not leak yet
    expect(detailSnapshots).toHaveLength(0)

    stream.append('语","phrases":[{"text":"second edition","meaning":"第二')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(detailSnapshots.at(-1)).toEqual({ sourceLanguage: '英语', phrases: [], terms: [] })

    stream.append('版"},{"text":"invented phrase","meaning":"ignored"},{"text":"SECOND EDITION","meaning":"dup"},{"text":"alpha","meaning":"一"},{"text":"beta","meaning":"二"},{"text":"gamma","meaning":"三"}')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(detailSnapshots.at(-1)?.phrases).toEqual([
      { text: 'second edition', meaning: '第二版' },
      { text: 'alpha', meaning: '一' },
      { text: 'beta', meaning: '二' },
    ])

    stream.append('],"terms":[{"text":"SICP","meaning":"教材"},{"text":"Rust","meaning":"语言"},{"text":"LLVM","meaning":"编译器"}]}\n```')
    await new Promise(resolve => setTimeout(resolve, 0))
    const finalResult = await stream.finish('ignored after streaming')
    expect(finalResult).toEqual({
      text: '译文主体。',
      sourceLanguage: '英语',
      details: {
        sourceLanguage: '英语',
        phrases: [
          { text: 'second edition', meaning: '第二版' },
          { text: 'alpha', meaning: '一' },
          { text: 'beta', meaning: '二' },
        ],
        terms: [
          { text: 'SICP', meaning: '教材' },
          { text: 'Rust', meaning: '语言' },
        ],
      },
    })
  })

  it('handles every chunk boundary in escaped text, newlines and surrogate pairs without flicker', async () => {
    const original = '中文 "quoted" \n next \u003c literal 😀 𝑥'
    const body = JSON.stringify({ translation: original, sourceLanguage: null }).replace('😀', '\\ud83d\\ude00')
    let visible = ''
    const stream = createTranslationTextStream(delta => {
      visible += delta
      expect(original.startsWith(visible)).toBe(true)
      expect(visible).not.toContain('\ufffd')
    })
    for (const char of body) { stream.append(char); await new Promise(resolve => setTimeout(resolve, 0)) }
    expect(await stream.finish(body)).toEqual({
      text: original,
      sourceLanguage: null,
      details: { sourceLanguage: null, phrases: [], terms: [] },
    })
    expect(visible).toBe(original)
  })
  it('rejects plain narration, wrong shapes and unfinished final results', async () => {
    for (const raw of ['Translating text into Chinese.', '{"translation":123}', '{"translation":"译文","reasoning":"private"}', '{"translation":"译文","phrases":"bad"}', '{"translation":"unfinished']) {
      const stream = createTranslationTextStream()
      stream.append(raw)
      expect(await stream.finish(raw)).toBeNull()
    }
  })
})
