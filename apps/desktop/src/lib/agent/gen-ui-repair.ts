import { validateMontreeGenUi } from '../../../contracts/gen-ui'
import { repairGenUiSpec } from '@yitom/genui-core'
import type { GenerativeSubmitPayload } from '@yitom/chat-core'
import {
  applyPresentGenUiPatch,
  parseGenUiStream,
  toInlinePresentGenUi,
  type GenUiDiagnostic,
  type PresentGenUi,
  type PresentGenUiPatchEnvelope,
} from '@yitom/contracts'

const MAX_REPAIR_RAW_CHARS = 1200
const MAX_DIAGNOSTICS_IN_PROMPT = 6

export type InlineGenUiHealth =
  | { status: 'streaming' }
  | { status: 'healthy'; present: PresentGenUi }
  | {
      status: 'degraded'
      present: PresentGenUi
      diagnostics: GenUiDiagnostic[]
      unknownTypes: string[]
    }
  | {
      status: 'failed'
      title: string
      diagnostics: GenUiDiagnostic[]
    }

export interface AnalyzeInlineGenUiHealthInput {
  cardId: string
  raw: string
  closed: boolean
  streaming: boolean
  patches?: PresentGenUiPatchEnvelope[]
  knownTypes: ReadonlySet<string>
}

/**
 * 分析正文内联 ` ```gen-ui ` 围栏在闭合且非流式态下的健康度：
 * - `failed`：整卡无法构造出有效组件树（如 JSONL 语法全坏、空块、根缺失且无有效元素）
 * - `degraded`：卡片能渲染但有部分行解析跳过，或包含未注册组件类型（且未被后续 patch 修复）
 * - `healthy`：完全正常
 */
export function analyzeInlineGenUiHealth({
  cardId,
  raw,
  closed,
  streaming,
  patches,
  knownTypes,
}: AnalyzeInlineGenUiHealthInput): InlineGenUiHealth {
  if (!closed || streaming) {
    return { status: 'streaming' }
  }

  const parsed = parseGenUiStream(raw, { closed: true })
  let present = toInlinePresentGenUi(cardId, parsed)
  let patchAppliedCount = 0

  if (present && patches?.length) {
    for (const patchEnv of patches) {
      if (patchEnv.targetId !== cardId) continue
      const applied = applyPresentGenUiPatch(present, patchEnv)
      if (applied.ok) {
        present = applied.value
        patchAppliedCount += 1
      }
    }
  }

  if (parsed.failed || !present) {
    return {
      status: 'failed',
      title: parsed.title,
      diagnostics: parsed.diagnostics,
    }
  }

  const { spec } = repairGenUiSpec(present.spec)
  if (spec !== present.spec) present = { ...present, spec }
  const unknownSet = new Set<string>()
  for (const element of Object.values(present.spec.elements)) {
    if (!knownTypes.has(element.type)) {
      unknownSet.add(element.type)
    }
  }
  const unknownTypes = [...unknownSet]

  // The renderer checks live inputs and shared state. Default values can be
  // incomplete, so only ask the agent to repair structural or formula issues.
  const validation = validateMontreeGenUi(present.spec).filter(d => {
    if (d.path.endsWith('.type')) return false
    if (d.path.startsWith('computed.') || d.path.endsWith('.visibleWhen')) {
      return d.code !== 'DIVISION_BY_ZERO' && d.code !== 'INVALID_NUMBER' && d.code !== 'MISSING_FIELD'
    }
    return true
  })
  const unresolvedDiagnostics = [
    ...(patchAppliedCount ? [] : parsed.diagnostics.filter(d => d.path !== '$' && !('retainedCount' in d))),
    ...validation,
  ]
  if (unresolvedDiagnostics.length > 0 || unknownTypes.length > 0) {
    return {
      status: 'degraded',
      present,
      diagnostics: unresolvedDiagnostics,
      unknownTypes,
    }
  }

  return {
    status: 'healthy',
    present,
  }
}

export type GenUiRepairPayloadInput =
  | {
      mode: 'inline-failed'
      cardId: string
      threadId: string
      title: string
      diagnostics: GenUiDiagnostic[]
      raw: string
    }
  | {
      mode: 'inline-degraded'
      cardId: string
      threadId: string
      title: string
      diagnostics: GenUiDiagnostic[]
      unknownTypes: string[]
      raw: string
    }
  | {
      mode: 'present-failed'
      cardId: string
      threadId: string
      title?: string
      raw: string
    }

function truncateRepairSnippet(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length <= MAX_REPAIR_RAW_CHARS) return trimmed
  return `${trimmed.slice(0, MAX_REPAIR_RAW_CHARS)}\n…（已截断，原文共 ${trimmed.length} 字符）`
}

function formatDiagnosticsLines(diagnostics: GenUiDiagnostic[]): string[] {
  return diagnostics
    .slice(0, MAX_DIAGNOSTICS_IN_PROMPT)
    .map((diag) => `- ${diag.path}: ${diag.message}${diag.hint ? '。' + diag.hint : ''}`)
}

/** 组装发送给 Agent 的结构化一键修复提交负载（沿原会话 `onGenerativeSubmit` 链路发送）。 */
export function buildGenUiRepairPayload(input: GenUiRepairPayloadInput): GenerativeSubmitPayload {
  const snippet = truncateRepairSnippet(input.raw)

  if (input.mode === 'inline-failed') {
    const cleanTitle = input.title.trim() || '交互视图'
    const diagLines = formatDiagnosticsLines(input.diagnostics)
    const promptLines = [
      `[gen-ui-repair cardId=${input.cardId} mode=inline-failed]`,
      `上一条回复中的内联 \`\`\`gen-ui 卡片「${cleanTitle}」解析失败，请修正语法/结构后重新输出合法的 \`\`\`gen-ui 围栏（支持单行或自然缩进的多行 JSON 对象）。`,
      ...(diagLines.length > 0 ? ['解析诊断：', ...diagLines] : ['解析诊断：未能解析出任何有效组件元素。']),
      ...(snippet ? ['原始片段（供定位问题）：', '```text', snippet, '```'] : []),
    ]
    return {
      resultId: input.cardId,
      threadId: input.threadId,
      title: cleanTitle,
      selections: {
        action: 'repair',
        mode: input.mode,
        diagnosticCount: String(input.diagnostics.length),
      },
      displayText: `请修复交互卡片「${cleanTitle}」`,
      promptText: promptLines.join('\n'),
    }
  }

  if (input.mode === 'inline-degraded') {
    const cleanTitle = input.title.trim() || '交互视图'
    const diagLines = formatDiagnosticsLines(input.diagnostics)
    const issueSummaryParts: string[] = []
    if (input.diagnostics.length > 0) {
      issueSummaryParts.push(`${input.diagnostics.length} 处内容异常`)
    }
    if (input.unknownTypes.length > 0) {
      issueSummaryParts.push(`未注册组件：${input.unknownTypes.join(', ')}`)
    }
    const promptLines = [
      `[gen-ui-repair cardId=${input.cardId} mode=inline-degraded]`,
      `内联交互卡片「${cleanTitle}」（targetId=${input.cardId}）存在局部渲染降级（${issueSummaryParts.join('；')}）。`,
      `请调用 montree_patch_ui(targetId="${input.cardId}", ...) 原地补全/替换异常元素（仅使用已注册的声明式组件），或重新输出完整合法的 \`\`\`gen-ui 卡片。`,
      ...(input.unknownTypes.length > 0
        ? [`未注册组件类型：${input.unknownTypes.join(', ')}`]
        : []),
      ...(diagLines.length > 0 ? ['解析诊断：', ...diagLines] : []),
      ...(snippet ? ['原始片段（供定位问题）：', '```text', snippet, '```'] : []),
    ]
    return {
      resultId: input.cardId,
      threadId: input.threadId,
      title: cleanTitle,
      selections: {
        action: 'repair',
        mode: input.mode,
        ...(input.unknownTypes.length > 0 ? { unknownTypes: input.unknownTypes } : {}),
      },
      displayText: `请修复交互卡片「${cleanTitle}」中的异常片段`,
      promptText: promptLines.join('\n'),
    }
  }

  const cleanTitle = input.title?.trim() || 'montree_present 卡片'
  const promptLines = [
    `[present-repair toolCallId=${input.cardId} mode=present-failed]`,
    `工具 ${cleanTitle} 返回的呈现结果未通过 Schema 校验（需要 schemaVersion: 1 及合法 kind 与必填字段），请先按需核对 montree_present_guide 规范，修正参数后重新调用 montree_present。`,
    ...(snippet ? ['原始返回截断：', '```text', snippet, '```'] : []),
  ]
  return {
    resultId: input.cardId,
    threadId: input.threadId,
    title: cleanTitle,
    selections: {
      action: 'repair',
      mode: input.mode,
    },
    displayText: `请修复无法解析的呈现卡片（${cleanTitle}）`,
    promptText: promptLines.join('\n'),
  }
}
