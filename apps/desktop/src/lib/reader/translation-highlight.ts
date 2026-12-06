import type { TranslationExplanation } from '@/lib/agent/translation-result'

export interface TranslationFollowUpFocus {
  text: string
  meaning: string
  kind: 'phrase' | 'term'
}

export interface TranslationSourceSegment {
  text: string
  matchKey?: string
  matchKind?: 'phrase' | 'term'
}

export function normalizeTranslationMatchKey(text: string): string {
  return text.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim()
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function truncateExcerpt(text: string, maxChars: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) return trimmed
  return `${trimmed.slice(0, maxChars - 1)}…`
}

/**
 * 将原文摘录按已知关键短语与专有名词切分为连续片段，供翻译卡内“原文 ↔ 解读条目”双向联动高亮。
 * 按长度降序优先匹配更长的短语，避免短词把长短语拆碎；返回值拼接后与原串逐字符一致。
 */
export function splitSourceTextWithHighlights(
  sourceText: string,
  phrases: readonly TranslationExplanation[] = [],
  terms: readonly TranslationExplanation[] = [],
): TranslationSourceSegment[] {
  if (!sourceText) return []

  const candidates: Array<{ raw: string; matchKey: string; matchKind: 'phrase' | 'term' }> = []
  const seen = new Set<string>()
  const push = (items: readonly TranslationExplanation[], matchKind: 'phrase' | 'term') => {
    for (const item of items) {
      const raw = item.text.trim()
      const matchKey = normalizeTranslationMatchKey(raw)
      if (!raw || !matchKey || seen.has(matchKey)) continue
      seen.add(matchKey)
      candidates.push({ raw, matchKey, matchKind })
    }
  }
  push(phrases, 'phrase')
  push(terms, 'term')

  if (candidates.length === 0) return [{ text: sourceText }]

  candidates.sort((a, b) => b.raw.length - a.raw.length)

  const occupied = new Uint8Array(sourceText.length)
  const ranges: Array<{ start: number; end: number; matchKey: string; matchKind: 'phrase' | 'term' }> = []

  for (const cand of candidates) {
    const tokens = cand.raw.split(/\s+/).filter(Boolean)
    if (tokens.length === 0) continue
    const leadingBoundary = /^[A-Za-z0-9_]/.test(tokens[0]) ? '\\b' : ''
    const trailingBoundary = /[A-Za-z0-9_]$/.test(tokens[tokens.length - 1]) ? '\\b' : ''
    const regex = new RegExp(
      `${leadingBoundary}${tokens.map(escapeRegExp).join('\\s+')}${trailingBoundary}`,
      'gi',
    )
    let match: RegExpExecArray | null
    while ((match = regex.exec(sourceText)) !== null) {
      const start = match.index
      const end = start + match[0].length
      if (end <= start) break
      let overlaps = false
      for (let i = start; i < end; i += 1) {
        if (occupied[i]) {
          overlaps = true
          break
        }
      }
      if (overlaps) continue
      for (let i = start; i < end; i += 1) occupied[i] = 1
      ranges.push({ start, end, matchKey: cand.matchKey, matchKind: cand.matchKind })
    }
  }

  if (ranges.length === 0) return [{ text: sourceText }]
  ranges.sort((a, b) => a.start - b.start)

  const segments: TranslationSourceSegment[] = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start > cursor) {
      segments.push({ text: sourceText.slice(cursor, range.start) })
    }
    segments.push({
      text: sourceText.slice(range.start, range.end),
      matchKey: range.matchKey,
      matchKind: range.matchKind,
    })
    cursor = range.end
  }
  if (cursor < sourceText.length) {
    segments.push({ text: sourceText.slice(cursor) })
  }
  return segments
}

/** 构造从划词翻译卡送入右侧 AI 伴读输入框的追问草稿。 */
export function buildTranslationFollowUpDraft(options: {
  sourceText: string
  translationText: string
  focusItem?: TranslationFollowUpFocus
}): string {
  const excerpt = truncateExcerpt(options.sourceText, 260)
  if (options.focusItem) {
    return `请结合当前阅读上下文详细解释「${options.focusItem.text}」（当前译作「${options.focusItem.meaning}」），出处选段：\n> ${excerpt}`
  }
  const translated = truncateExcerpt(options.translationText, 260)
  return `请结合当前阅读上下文深入讲解这段内容：\n> ${excerpt}\n译文：${translated}`
}
