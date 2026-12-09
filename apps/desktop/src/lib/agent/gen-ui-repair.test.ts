import { describe, expect, it } from 'vitest'
import { analyzeInlineGenUiHealth, buildGenUiRepairPayload } from './gen-ui-repair'

const KNOWN_TYPES = new Set(['Stack', 'Metric', 'Text', 'Button', 'Evidence', 'DocPatchPreview'])

describe('gen-ui-repair', () => {
  it('未闭合或仍在流式输出时返回 streaming，不提前报故障', () => {
    expect(
      analyzeInlineGenUiHealth({
        cardId: 'inline-gen-ui-1',
        raw: '{broken',
        closed: false,
        streaming: true,
        knownTypes: KNOWN_TYPES,
      }),
    ).toEqual({ status: 'streaming' })

    expect(
      analyzeInlineGenUiHealth({
        cardId: 'inline-gen-ui-1',
        raw: '{broken',
        closed: true,
        streaming: true,
        knownTypes: KNOWN_TYPES,
      }),
    ).toEqual({ status: 'streaming' })
  })

  it('合法闭合 JSONL 返回 healthy', () => {
    const raw = [
      '{"meta":{"title":"指标卡片"}}',
      '{"type":"Metric","props":{"label":"命中率","value":"98%"}}',
    ].join('\n')
    const health = analyzeInlineGenUiHealth({
      cardId: 'inline-gen-ui-ok',
      raw,
      closed: true,
      streaming: false,
      knownTypes: KNOWN_TYPES,
    })
    expect(health.status).toBe('healthy')
  })

  it('闭合后全坏 JSONL 返回 failed 并携带诊断', () => {
    const health = analyzeInlineGenUiHealth({
      cardId: 'inline-gen-ui-bad',
      raw: '{"meta":{"title":"损坏卡"}}\n{not valid json',
      closed: true,
      streaming: false,
      knownTypes: KNOWN_TYPES,
    })
    expect(health.status).toBe('failed')
    if (health.status === 'failed') {
      expect(health.title).toBe('损坏卡')
      expect(health.diagnostics.length).toBeGreaterThan(0)
    }
  })

  it('存在跳过坏行或未注册组件时返回 degraded；patch 修复后恢复 healthy', () => {
    const raw = [
      '{"meta":{"title":"部分降级"}}',
      '{"id":"m1","type":"Metric","props":{"label":"延迟","value":"120ms"}}',
      '{"id":"u1","type":"FancyUnknownWidget","props":{"label":"未知"}}',
    ].join('\n')

    const degraded = analyzeInlineGenUiHealth({
      cardId: 'inline-gen-ui-deg',
      raw,
      closed: true,
      streaming: false,
      knownTypes: KNOWN_TYPES,
    })
    expect(degraded.status).toBe('degraded')
    if (degraded.status === 'degraded') {
      expect(degraded.unknownTypes).toEqual(['FancyUnknownWidget'])
    }

    const patched = analyzeInlineGenUiHealth({
      cardId: 'inline-gen-ui-deg',
      raw,
      closed: true,
      streaming: false,
      patches: [
        {
          schemaVersion: 1,
          kind: 'gen-ui-patch',
          targetId: 'inline-gen-ui-deg',
          patch: {
            upsertElements: {
              u1: { type: 'Text', props: { text: '已替换为合法组件' } },
            },
          },
        },
      ],
      knownTypes: KNOWN_TYPES,
    })
    expect(patched.status).toBe('healthy')
  })

  it('buildGenUiRepairPayload 构造三类清晰修复提示词并安全截断长原文', () => {
    const failedPayload = buildGenUiRepairPayload({
      mode: 'inline-failed',
      cardId: 'inline-gen-ui-1',
      threadId: 'thread-a',
      title: '对比卡',
      diagnostics: [{ path: 'line:2', message: '无效 JSON 行，已容错跳过' }],
      raw: 'x'.repeat(2000),
    })
    expect(failedPayload.threadId).toBe('thread-a')
    expect(failedPayload.displayText).toContain('对比卡')
    expect(failedPayload.promptText).toContain('[gen-ui-repair cardId=inline-gen-ui-1 mode=inline-failed]')
    expect(failedPayload.promptText).toContain('line:2')
    expect(failedPayload.promptText).toContain('已截断')

    const degradedPayload = buildGenUiRepairPayload({
      mode: 'inline-degraded',
      cardId: 'inline-gen-ui-2',
      threadId: 'thread-a',
      title: '局部异常卡',
      diagnostics: [],
      unknownTypes: ['UnknownChart'],
      raw: '{"type":"UnknownChart"}',
    })
    expect(degradedPayload.promptText).toContain('montree_patch_ui(targetId="inline-gen-ui-2"')
    expect(degradedPayload.promptText).toContain('UnknownChart')

    const presentPayload = buildGenUiRepairPayload({
      mode: 'present-failed',
      cardId: 'tc-99',
      threadId: 'thread-b',
      title: 'montree_present',
      raw: '{"schemaVersion":2}',
    })
    expect(presentPayload.promptText).toContain('[present-repair toolCallId=tc-99 mode=present-failed]')
    expect(presentPayload.promptText).toContain('montree_present_guide')
  })
})
