import type { TranslationOutputEvent } from '../../../contracts/translation'
import { parsePartialJson } from 'ai'

export interface TranslationExplanation { text: string; meaning: string }
export interface TranslationDetails { sourceLanguage: string | null; phrases: TranslationExplanation[]; terms: TranslationExplanation[] }
export interface TranslationOutputState { text: string; details: TranslationDetails; done: boolean }
export interface TranslationStreamOptions {
  sourceText?: string
  onDetailsStart?: () => void
  onDetails?: (details: TranslationDetails) => void
}
export interface TranslationStreamResult {
  text: string
  sourceLanguage: string | null
  details: TranslationDetails
}

const ALLOWED_TRANSLATION_KEYS = new Set(['translation', 'sourceLanguage', 'phrases', 'terms'])

function normalize(text: string) {
  return text.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim()
}

export function filterTranslationExplanations(
  rawItems: unknown,
  sourceText: string,
  maxCount: number,
): TranslationExplanation[] {
  if (!Array.isArray(rawItems) || maxCount <= 0) return []
  const normalizedSource = sourceText ? normalize(sourceText) : ''
  const out: TranslationExplanation[] = []
  const seen = new Set<string>()
  for (const item of rawItems) {
    if (out.length >= maxCount) break
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    if (typeof rec.text !== 'string' || typeof rec.meaning !== 'string') continue
    const text = rec.text.trim()
    const meaning = rec.meaning.trim()
    if (!text || text.length > 200 || !meaning || meaning.length > 600) continue
    const norm = normalize(text)
    if (!norm || seen.has(norm)) continue
    if (normalizedSource && !normalizedSource.includes(norm)) continue
    seen.add(norm)
    out.push({ text, meaning })
  }
  return out
}

interface JsonScanProgress {
  translationClosed: boolean
  sourceLanguageClosed: boolean
  completedPhrases: number
  completedTerms: number
  rootEnd: number
}

interface ScanFrame {
  kind: 'obj' | 'arr'
  expectingKey: boolean
  expectingValue: boolean
  currentKey: string | null
  field?: 'phrases' | 'terms'
}

function scanTranslationJsonProgress(snapshot: string): JsonScanProgress {
  const stack: ScanFrame[] = []
  let inString = false
  let escaped = false
  let strStart = -1
  let translationClosed = false
  let sourceLanguageClosed = false
  let completedPhrases = 0
  let completedTerms = 0
  let rootEnd = -1

  for (let i = 0; i < snapshot.length; i += 1) {
    const ch = snapshot[i]
    if (inString) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === '"') {
        inString = false
        const top = stack[stack.length - 1]
        if (top?.kind === 'obj') {
          if (top.expectingKey) {
            if (stack.length === 1) {
              try {
                const parsedKey = JSON.parse(snapshot.slice(strStart, i + 1))
                top.currentKey = typeof parsedKey === 'string' ? parsedKey : null
              } catch {
                top.currentKey = null
              }
            } else {
              top.currentKey = null
            }
            top.expectingKey = false
          } else if (top.expectingValue) {
            if (stack.length === 1) {
              if (top.currentKey === 'translation') translationClosed = true
              else if (top.currentKey === 'sourceLanguage') sourceLanguageClosed = true
            }
            top.expectingValue = false
          }
        }
      }
      continue
    }

    if (ch === '"') {
      inString = true
      escaped = false
      strStart = i
      continue
    }

    if (ch === '{') {
      stack.push({ kind: 'obj', expectingKey: true, expectingValue: false, currentKey: null })
      continue
    }

    if (ch === '[') {
      const top = stack[stack.length - 1]
      const field =
        stack.length === 1 &&
        top?.kind === 'obj' &&
        top.expectingValue &&
        (top.currentKey === 'phrases' || top.currentKey === 'terms')
          ? top.currentKey
          : undefined
      stack.push({ kind: 'arr', expectingKey: false, expectingValue: false, currentKey: null, field })
      continue
    }

    if (ch === ':') {
      const top = stack[stack.length - 1]
      if (top?.kind === 'obj' && !top.expectingKey) {
        top.expectingValue = true
      }
      continue
    }

    if (ch === ',') {
      const top = stack[stack.length - 1]
      if (top?.kind === 'obj') {
        if (stack.length === 1 && top.expectingValue && top.currentKey === 'sourceLanguage') {
          sourceLanguageClosed = true
        }
        top.expectingKey = true
        top.expectingValue = false
        top.currentKey = null
      }
      continue
    }

    if (ch === '}') {
      const closed = stack.pop()
      if (!closed) break
      if (stack.length === 0) {
        if (closed.expectingValue && closed.currentKey === 'sourceLanguage') {
          sourceLanguageClosed = true
        }
        rootEnd = i
        break
      }
      const parent = stack[stack.length - 1]
      if (stack.length === 2 && parent?.kind === 'arr') {
        if (parent.field === 'phrases') completedPhrases += 1
        else if (parent.field === 'terms') completedTerms += 1
      } else if (parent?.kind === 'obj') {
        parent.expectingValue = false
      }
      continue
    }

    if (ch === ']') {
      stack.pop()
      const parent = stack[stack.length - 1]
      if (parent?.kind === 'obj') {
        parent.expectingValue = false
      }
    }
  }

  return {
    translationClosed,
    sourceLanguageClosed,
    completedPhrases,
    completedTerms,
    rootEnd,
  }
}

/** 只发布结构化译文、源语言及已完成短语/术语的真实增量，不把模型前言、JSON 外壳或半截项交给 UI。 */
export function createTranslationTextStream(
  onDelta?: (text: string) => void,
  options?: TranslationStreamOptions,
) {
  let raw = ''
  let visible = ''
  let queue = Promise.resolve()
  let received = false
  let detailsStarted = false
  const sourceText = options?.sourceText ?? ''
  let lastDetailsKey = JSON.stringify({ sourceLanguage: null, phrases: [], terms: [] } satisfies TranslationDetails)

  const payload = () => {
    const start = raw.search(/\{\s*"translation"\s*:\s*"/)
    return start < 0 ? undefined : raw.slice(start)
  }

  const emitDetailsIfChanged = (next: TranslationDetails) => {
    const key = JSON.stringify(next)
    if (key === lastDetailsKey) return
    lastDetailsKey = key
    options?.onDetails?.(next)
  }

  const extractValidSourceLanguage = (value: unknown): string | null => {
    if (typeof value !== 'string') return null
    const trimmed = value.trim()
    return trimmed && trimmed.length <= 40 ? trimmed : null
  }

  const publish = (value: unknown, scan: JsonScanProgress) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return
    const data = value as Record<string, unknown>
    if (Object.keys(data).some((key) => !ALLOWED_TRANSLATION_KEYS.has(key))) return
    if (typeof data.translation !== 'string' || data.translation.length > 32000) return
    // 不发布半个 UTF-16 代理对；补齐转义后的字符在下一段一起显示。
    const text = data.translation.replace(/[\uD800-\uDBFF]$/, '')
    if (!text.startsWith(visible)) return
    const delta = text.slice(visible.length)
    visible = text
    if (delta) onDelta?.(delta)

    if (scan.translationClosed && scan.rootEnd < 0 && !detailsStarted) {
      detailsStarted = true
      options?.onDetailsStart?.()
    }

    const nextDetails: TranslationDetails = {
      sourceLanguage: scan.sourceLanguageClosed ? extractValidSourceLanguage(data.sourceLanguage) : null,
      phrases:
        scan.completedPhrases > 0 && Array.isArray(data.phrases)
          ? filterTranslationExplanations(data.phrases.slice(0, scan.completedPhrases), sourceText, 3)
          : [],
      terms:
        scan.completedTerms > 0 && Array.isArray(data.terms)
          ? filterTranslationExplanations(data.terms.slice(0, scan.completedTerms), sourceText, 2)
          : [],
    }
    emitDetailsIfChanged(nextDetails)
  }

  return {
    append(delta: string) {
      received = true
      if (raw.length + delta.length > 192000) return
      raw += delta
      const snapshot = payload()
      queue = queue.then(async () => {
        if (!snapshot) return
        const scan = scanTranslationJsonProgress(snapshot)
        const slice = scan.rootEnd >= 0
          ? snapshot.slice(0, scan.rootEnd + 1)
          : snapshot.trim().replace(/\s*```$/, '')
        if (slice) publish((await parsePartialJson(slice)).value, scan)
      })
    },
    async finish(reply: string): Promise<TranslationStreamResult | null> {
      // 某些运行时只提供最终回复；支持真实增量时不再重复追加完整回复。
      if (!received && reply) this.append(reply)
      await queue
      try {
        const snapshot = payload()
        if (!snapshot) return null
        const scan = scanTranslationJsonProgress(snapshot)
        if (scan.rootEnd < 0) return null
        const jsonText = snapshot.slice(0, scan.rootEnd + 1)
        const data = JSON.parse(jsonText) as Record<string, unknown>
        if (
          typeof data.translation !== 'string' ||
          !data.translation.trim() ||
          data.translation.length > 32000 ||
          Object.keys(data).some((key) => !ALLOWED_TRANSLATION_KEYS.has(key)) ||
          (data.sourceLanguage !== undefined &&
            data.sourceLanguage !== null &&
            (typeof data.sourceLanguage !== 'string' || !data.sourceLanguage.trim() || data.sourceLanguage.length > 40)) ||
          (data.phrases !== undefined && !Array.isArray(data.phrases)) ||
          (data.terms !== undefined && !Array.isArray(data.terms))
        ) {
          return null
        }
        publish(data, scan)
        const sourceLanguage = typeof data.sourceLanguage === 'string' ? data.sourceLanguage.trim() : null
        const details: TranslationDetails = {
          sourceLanguage,
          phrases: filterTranslationExplanations(data.phrases, sourceText, 3),
          terms: filterTranslationExplanations(data.terms, sourceText, 2),
        }
        emitDetailsIfChanged(details)
        return { text: data.translation.trim(), sourceLanguage, details }
      } catch {
        return null
      }
    },
  }
}

export function emptyTranslationOutput(): TranslationOutputState {
  return { text: '', details: { sourceLanguage: null, phrases: [], terms: [] }, done: false }
}

export function applyTranslationOutput(state: TranslationOutputState, event: TranslationOutputEvent, source: string): TranslationOutputState {
  if (state.done) return state
  if (event.type === 'done') return { ...state, done: true }
  if (event.type === 'language') return { ...state, details: { ...state.details, sourceLanguage: event.sourceLanguage } }
  if (event.type === 'text') return { ...state, text: state.text + event.text }
  const key = event.type === 'phrase' ? 'phrases' : 'terms'
  const items = state.details[key]
  const normalized = normalize(event.text)
  if (!normalized || !normalize(source).includes(normalized) || items.length >= (key === 'phrases' ? 3 : 2)
    || items.some(item => normalize(item.text) === normalized)) return state
  return { ...state, details: { ...state.details, [key]: [...items, { text: event.text, meaning: event.meaning }] } }
}

export function translationNote(sourceText: string, text: string, targetLabel: string, details?: TranslationDetails): string {
  const sections = [
    `翻译（${details?.sourceLanguage || '自动识别'} → ${targetLabel}）`,
    `原文\n${sourceText.trim()}`,
    `译文\n${text.trim()}`,
  ]
  if (details?.phrases.length) sections.push(`关键短语\n${details.phrases.map((item) => `${item.text}：${item.meaning}`).join('\n')}`)
  if (details?.terms.length) sections.push(`专有名词\n${details.terms.map((item) => `${item.text}：${item.meaning}`).join('\n')}`)
  return sections.join('\n\n')
}
