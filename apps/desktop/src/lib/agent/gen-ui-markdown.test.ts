import { describe, expect, it } from 'vitest'
import type { PresentGenUi } from '@yitom/contracts'
import { buildMarkdownFromGenUi } from './gen-ui-markdown'

function makeGenUi(overrides: Partial<PresentGenUi> = {}): PresentGenUi {
  return {
    schemaVersion: 1,
    kind: 'gen-ui',
    id: 'ui-1',
    title: '井冈山战术分析',
    summary: '核心结论汇总',
    spec: {
      root: 'root',
      elements: {},
    },
    ...overrides,
  }
}

describe('buildMarkdownFromGenUi', () => {
  it('resolves state, computed expressions, tables, checklists, metrics, and timelines', () => {
    const ui = makeGenUi({
      spec: {
        root: 'root',
        state: {
          days: 10,
          todo: ['a'],
        },
        computed: {
          hours: 'days * 2',
        },
        elements: {
          root: {
            type: 'Stack',
            children: ['metrics', 'note', 'tbl', 'chk', 'tl', 'btn'],
          },
          metrics: {
            type: 'Metric',
            props: {
              label: '累计时长',
              value: '{{hours}} 小时',
              delta: '+2h',
              hint: '共 {{days}} 天',
            },
          },
          note: {
            type: 'Callout',
            props: {
              title: '重点提示',
              content: '连续坚持 {{days}} 天',
            },
          },
          tbl: {
            type: 'Table',
            props: {
              caption: '阶段对比',
              columns: [
                { key: 'stage', label: '阶段' },
                { key: 'score', label: '评分' },
              ],
              rows: [
                { stage: '初创 | A', score: 90 },
                { stage: '巩固', score: 95 },
              ],
            },
          },
          chk: {
            type: 'Checklist',
            props: {
              id: 'todo',
              label: '行动清单',
              items: [
                { id: 'a', label: '复盘战例', note: '本周完成' },
                { id: 'b', label: '补充批注' },
              ],
            },
          },
          tl: {
            type: 'Timeline',
            props: {
              items: [
                { time: '1928-04', title: '会师', description: '建立根据地' },
              ],
            },
          },
          btn: {
            type: 'Button',
            props: { label: '提交' },
          },
        },
      },
    })

    const md = buildMarkdownFromGenUi(ui)
    expect(md).toContain('# 井冈山战术分析')
    expect(md).toContain('> 核心结论汇总')
    expect(md).toContain('- **累计时长**: 20 小时 (+2h) — 共 10 天')
    expect(md).toContain('> **重点提示**')
    expect(md).toContain('> 连续坚持 10 天')
    expect(md).toContain('**阶段对比**')
    expect(md).toContain('| 初创 \\| A | 90 |')
    expect(md).toContain('- [x] 复盘战例 *(本周完成)*')
    expect(md).toContain('- [ ] 补充批注')
    expect(md).toContain('- **[1928-04] 会师**\n  建立根据地')
    expect(md).not.toContain('提交')
  })

  it('respects visibleWhen conditions, tabs, accordions, flipcards, diagrams, and codeblocks', () => {
    const ui = makeGenUi({
      title: '互动学习卡',
      summary: undefined,
      spec: {
        root: 'tabs',
        state: { showSecret: false },
        elements: {
          tabs: {
            type: 'Tabs',
            props: { tabs: [{ id: 't1', label: '概念卡片' }, { id: 't2', label: '结构图' }] },
            children: ['flip', 'diag'],
          },
          flip: {
            type: 'FlipCard',
            props: {
              cards: [{ front: '游击十六字诀', back: '敌进我退，敌驻我扰', tag: '核心' }],
            },
          },
          diag: {
            type: 'Stack',
            children: ['mermaid', 'secret', 'code'],
          },
          mermaid: {
            type: 'Diagram',
            props: {
              title: '战略推演',
              code: 'graph LR\n  A --> B',
            },
          },
          secret: {
            type: 'Text',
            visibleWhen: 'showSecret',
            props: { content: '隐藏内容' },
          },
          code: {
            type: 'CodeBlock',
            props: { language: 'ts', code: 'const ok = true' },
          },
        },
      },
    })

    const md = buildMarkdownFromGenUi(ui)
    expect(md).toContain('## 概念卡片')
    expect(md).toContain('- **[核心] 游击十六字诀**：敌进我退，敌驻我扰')
    expect(md).toContain('## 结构图')
    expect(md).toContain('### 战略推演')
    expect(md).toContain('```mermaid\ngraph LR\n  A --> B\n```')
    expect(md).toContain('```ts\nconst ok = true\n```')
    expect(md).not.toContain('隐藏内容')

    const revealed = buildMarkdownFromGenUi(ui, { showSecret: true })
    expect(revealed).toContain('隐藏内容')
  })
})
