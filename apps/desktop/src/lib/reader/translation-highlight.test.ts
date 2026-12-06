import { describe, expect, it } from 'vitest'
import {
  buildTranslationFollowUpDraft,
  normalizeTranslationMatchKey,
  splitSourceTextWithHighlights,
} from './translation-highlight'

describe('translation-highlight', () => {
  it('splits source text cleanly with longest-match-first, case/whitespace insensitivity, and exact reconstruction', () => {
    const source = 'We use a Called  The Plaintext encryption procedure and Enc with dec.'
    const segments = splitSourceTextWithHighlights(
      source,
      [
        { text: 'plaintext', meaning: '明文' },
        { text: 'called the plaintext', meaning: '被称为明文' },
      ],
      [
        { text: 'Enc', meaning: '加密程序' },
        { text: 'Dec', meaning: '解密算法' },
      ],
    )

    expect(segments.map((s) => s.text).join('')).toBe(source)
    const matched = segments.filter((s) => s.matchKey)
    expect(matched).toEqual([
      {
        text: 'Called  The Plaintext',
        matchKey: normalizeTranslationMatchKey('called the plaintext'),
        matchKind: 'phrase',
      },
      {
        text: 'Enc',
        matchKey: 'enc',
        matchKind: 'term',
      },
      {
        text: 'dec',
        matchKey: 'dec',
        matchKind: 'term',
      },
    ])
  })

  it('returns plain segment when phrases/terms are empty or unfound', () => {
    const source = 'Hello world.'
    expect(splitSourceTextWithHighlights(source, [], [])).toEqual([{ text: source }])
    expect(splitSourceTextWithHighlights(source, [{ text: 'missing', meaning: '无' }], [])).toEqual([{ text: source }])
  })

  it('builds follow-up drafts for both full selection and focused item', () => {
    const longSource = 'A'.repeat(300)
    const full = buildTranslationFollowUpDraft({
      sourceText: longSource,
      translationText: '这是译文。',
    })
    expect(full).toContain('请结合当前阅读上下文深入讲解这段内容')
    expect(full).toContain('译文：这是译文。')
    expect(full).toContain('…')

    const focused = buildTranslationFollowUpDraft({
      sourceText: 'The Enc procedure',
      translationText: '加密过程',
      focusItem: { text: 'Enc', meaning: '加密程序', kind: 'term' },
    })
    expect(focused).toContain('「Enc」（当前译作「加密程序」）')
    expect(focused).toContain('> The Enc procedure')
  })
})
