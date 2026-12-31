import { describe, expect, it } from 'vitest'
import { analyzeInlineGenUiHealth, buildGenUiRepairPayload } from './gen-ui-repair'

const KNOWN_TYPES = new Set(['Stack', 'Metric', 'Text', 'Button', 'Evidence', 'DocPatchPreview'])

describe('gen-ui-repair', () => {
  it('reports one truncation and clears it only after replacing the affected data', () => {
    const input = {
      cardId: 'reading', closed: true, streaming: false, knownTypes: KNOWN_TYPES,
      raw: JSON.stringify({ type: 'Text', state: { days: Array(501).fill(1) }, props: { content: '计划' } }),
    }
    const health = analyzeInlineGenUiHealth(input)
    expect(health.status).toBe('degraded')
    if (health.status !== 'degraded') throw Error('missing warning')
    expect(health.diagnostics).toHaveLength(1)
    expect(health.diagnostics[0].code).toBe('ARRAY_TRUNCATED')
    expect(analyzeInlineGenUiHealth({ ...input, patches: [{
      schemaVersion: 1, kind: 'gen-ui-patch', targetId: 'reading', patch: { state: { days: [1] } },
    }] }).status).toBe('healthy')
  })

  it('uses the repaired chart in the canvas and checks the post-patch result', () => {
    const health = analyzeInlineGenUiHealth({
      cardId: 'chart', closed: true, streaming: false, knownTypes: new Set(['Chart']),
      raw: JSON.stringify({ id: 'plot', type: 'Chart', props: { chartType: 'column', xKey: 'day', yKey: 'Pages',
        data: [{ day: 'Mon', pages: 15 }, { day: 'Tue', pages: 12 }] } }),
    })
    expect(health).toMatchObject({ status: 'healthy', present: { spec: { elements: {
      plot: { props: { chartType: 'bar', yKey: 'pages' } },
    } } } })
  })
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

  it('ignores patches addressed to other cards and validates the corrected host fields', () => {
    const input = {
      cardId: 'inline-case', closed: true, streaming: false, knownTypes: KNOWN_TYPES,
      raw: '{"id":"ev","type":"Evidence","props":{"excerpt":"{{quote}}"}}\n{"state":{"quote":"原文"}}',
    }
    const replacement = {
      schemaVersion: 1, kind: 'gen-ui-patch', targetId: 'other',
      patch: { upsertElements: { ev: { type: 'Text', props: { content: '被覆盖' } } } },
    } as const
    const original = analyzeInlineGenUiHealth({ ...input, patches: [replacement] })
    expect(original.status === 'healthy' && original.present.spec.elements.ev.type).toBe('Evidence')
    const invalid = { ...input, raw: '{"id":"ev","type":"Evidence","props":{"note":"缺少摘录"}}' }
    const health = analyzeInlineGenUiHealth({ ...invalid, patches: [replacement] })
    expect(health).toMatchObject({
      status: 'degraded', diagnostics: [{ path: 'elements.ev.props.excerpt' }],
    })
    expect(analyzeInlineGenUiHealth({
      ...invalid, patches: [{ ...replacement, targetId: input.cardId }],
    }).status).toBe('healthy')
  })

  it('does not ask for a repair when a valid single host component is normalized', () => {
    const health = analyzeInlineGenUiHealth({
      cardId: 'inline-tree', closed: true, streaming: false, knownTypes: KNOWN_TYPES,
      raw: '{"type":"Evidence","props":{"excerpt":"原文"}}',
    })
    expect(health.status).toBe('healthy')
  })

  it('keeps legacy field aliases and reports broken child references by path', () => {
    const input = {
      cardId: 'inline-legacy', closed: true, streaming: false, knownTypes: KNOWN_TYPES,
      raw: '{"type":"Evidence","props":{"quote":"旧引文"}}\n{"type":"DocPatchPreview","props":{"content":"新版"}}',
    }
    expect(analyzeInlineGenUiHealth(input).status).toBe('healthy')
    expect(analyzeInlineGenUiHealth({
      ...input, raw: '{"id":"g","type":"Stack","children":["absent"]}',
    })).toMatchObject({ status: 'degraded', diagnostics: [{ path: 'elements.g.children[0]' }] })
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
