import { describe, expect, it } from 'vitest'
import {
  isProposeMarkToolTitle,
  parseMarkProposalBatchToolResult,
  parseMarkProposalFromTool,
  parseMarkProposalToolResult,
  parseMarkProposalsFromTool,
} from './parse-mark-proposal'

describe('parse-mark-proposal', () => {
  it('识别 propose 工具名', () => {
    expect(isProposeMarkToolTitle('montree_propose_note')).toBe(true)
    expect(isProposeMarkToolTitle('montree_propose_mark')).toBe(true)
    expect(isProposeMarkToolTitle('montree_create_note')).toBe(true)
    expect(isProposeMarkToolTitle('Read file')).toBe(false)
  })

  it('解析工具 JSON 结果', () => {
    const parsed = parseMarkProposalToolResult(
      JSON.stringify({
        proposed: true,
        note: '我的批注',
        excerpt: '原文摘录',
        message: '等待确认',
      }),
    )
    expect(parsed).toEqual({
      proposed: true,
      note: '我的批注',
      excerpt: '原文摘录',
      message: '等待确认',
      locationHint: undefined,
      kind: 'note',
    })
  })

  it('从工具卡内容生成 ProposedMark', () => {
    const mark = parseMarkProposalFromTool(
      'montree_propose_note',
      JSON.stringify({ proposed: true, note: '', excerpt: '关键句', message: '' }),
      'call-1',
    )
    expect(mark?.kind).toBe('highlight')
    expect(mark?.excerpt).toBe('关键句')
    expect(mark?.id).toBe('tool:call-1')
  })

  it('从 JSON 内容识别提议，不要求工具标题', () => {
    const mark = parseMarkProposalFromTool(
      '工具调用',
      JSON.stringify({ proposed: true, note: '批注', excerpt: '原文', message: '' }),
      'call-2',
    )
    expect(mark?.note).toBe('批注')
  })

  it('解析批量工具 JSON', () => {
    const batch = parseMarkProposalBatchToolResult(
      JSON.stringify({
        proposed: true,
        count: 2,
        marks: [
          { proposed: true, excerpt: '句一', note: '', message: '' },
          { proposed: true, excerpt: '句二', note: '批注', message: '' },
        ],
        message: 'ok',
      }),
    )
    expect(batch?.count).toBe(2)
    const proposals = parseMarkProposalsFromTool('montree_propose_mark', JSON.stringify(batch), 'c1')
    expect(proposals).toHaveLength(2)
    expect(proposals[1]?.kind).toBe('note')
  })

  it('解析精简批量工具 JSON（子项省略 proposed / message / 空 note）', () => {
    const json = JSON.stringify({
      proposed: true,
      count: 2,
      marks: [
        { excerpt: '句一', kind: 'highlight', locationHint: '第 1 章' },
        { excerpt: '句二', kind: 'note', note: '批注', title: '概念' },
      ],
      message: '已生成 2 条标记提议',
    })
    const batch = parseMarkProposalBatchToolResult(json)
    expect(batch?.count).toBe(2)
    const proposals = parseMarkProposalsFromTool('montree_propose_mark', json, 'c2')
    expect(proposals).toHaveLength(2)
    expect(proposals[0]).toMatchObject({ kind: 'highlight', excerpt: '句一', note: '', locationHint: '第 1 章' })
    expect(proposals[1]).toMatchObject({ kind: 'note', excerpt: '句二', note: '批注', title: '概念' })
  })
})
