import { describe, expect, it } from 'vitest'
import type { PresentGenUi } from '@yitom/contracts'
import { buildMarkdownFromGenUi } from './gen-ui-markdown'
import { normalizeGenUiSpec } from '@yitom/genui-core'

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
  it('keeps the original count and both axes when exporting state-bound reading data', () => {
    const parsed = normalizeGenUiSpec({
      type: 'Chart', props: { data: '{{days}}', xKey: 'day', yKey: 'pages' },
      state: { days: Array.from({ length: 501 }, (_, day) => ({ day, pages: day + 10 })) },
    })
    if (!parsed.ok) throw Error(parsed.error)
    const markdown = buildMarkdownFromGenUi(makeGenUi({ spec: parsed.value }))
    expect(markdown).toContain('输入 501 项，仅保留 500 项')
    expect(markdown).toContain('| 499 | 509 |')
    expect(markdown).not.toContain('| 500 | 510 |')
  })

  it('preserves supporting notes, matrix axes and bound timeline details', () => {
    const md = buildMarkdownFromGenUi(makeGenUi({
      spec: {
        root: 'root', state: { chapter: '导论' },
        elements: {
          root: { type: 'Stack', children: ['m', 'c', 't'] },
          m: { type: 'Matrix', props: {
            rows: ['{{chapter}}'], columns: ['风险'], yAxis: '章节', xAxis: '维度',
            cells: [[{ label: '待确认', detail: '复核出处' }]],
          } },
          c: { type: 'Compare', props: { items: [{ aspect: '依据', left: '摘要', right: '原文', note: '见{{chapter}}' }] } },
          t: { type: 'Timeline', props: { items: [{ time: '周一', title: '精读{{chapter}}', description: '{{chapter}}摘录' }] } },
        },
      },
    }))
    expect(md).toContain('| 章节 / 维度 | 风险 |')
    expect(md).toContain('| 导论 | 待确认（复核出处） |')
    expect(md).toContain('| 依据 | 摘要 | 原文 | 见导论 |')
    expect(md).toContain('**[周一] 精读导论**\n  导论摘录')
  })

  it('distinguishes invalid estimates from zero and recovers with a live input', () => {
    const card = makeGenUi({ spec: {
      root: 'days', state: { pages: 0 }, computed: { days: 'ceil(300 / pages)' },
      elements: { days: { type: 'Metric', props: { label: '阅读天数', value: '{{days}}' } } },
    } })
    const bad = buildMarkdownFromGenUi(card)
    expect(bad).toContain('部分指标暂时无法计算')
    expect(bad).not.toContain('**阅读天数**: 0')
    const fixed = buildMarkdownFromGenUi(card, { pages: 15 })
    expect(fixed).toContain('**阅读天数**: 20')
    expect(fixed).not.toContain('无法计算')
  })
  it('exports host aliases and computed values using the same defaults as the rendered card', () => {
    const ui = makeGenUi({
      spec: {
        root: 'root',
        computed: { next: 'page + 1' },
        elements: {
          root: { type: 'Stack', children: ['page', 'evidence', 'draft'] },
          page: { type: 'Slider', props: { id: 'page', defaultValue: 5 } },
          evidence: { type: 'Evidence', props: { label: '章节甲', quote: '第 {{page}} 页', comment: '原文' } },
          draft: { type: 'DocPatchPreview', props: { original: '待改', content: '接第 {{next}} 页' } },
        },
      },
    })
    const markdown = buildMarkdownFromGenUi(ui)
    expect(markdown).toContain('> **章节甲**')
    expect(markdown).toContain('> 第 5 页')
    expect(markdown).toContain('接第 6 页')
    expect(markdown).not.toContain('待改')
    expect(buildMarkdownFromGenUi(ui, { page: 10 })).toContain('接第 11 页')
  })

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

  it('serializes Math, Compare, Matrix, Tree, Segmented, Quiz, Evidence, DocPatchPreview, and direct-value gauge Chart', () => {
    const ui = makeGenUi({
      title: '扩展组件导出回归',
      summary: undefined,
      spec: {
        root: 'root',
        state: { k: 3, mode: 'deep' },
        elements: {
          root: {
            type: 'Stack',
            children: ['math', 'cmp', 'mat', 'tree', 'seg', 'quiz', 'ev', 'patch', 'gauge'],
          },
          math: { type: 'Math', props: { label: '核心公式', content: 'y = {{k}}x + 1', caption: '线性关系' } },
          cmp: {
            type: 'Compare',
            props: {
              leftLabel: '旧版',
              rightLabel: '新版',
              items: [{ aspect: '速度', left: '1x', right: '3x' }],
            },
          },
          mat: {
            type: 'Matrix',
            props: { quadrants: [{ title: '高优先', items: ['修核心竞态'] }] },
          },
          tree: {
            type: 'Tree',
            props: {
              items: [{ label: '系统', detail: '总览', children: [{ label: '子模块' }] }],
            },
          },
          seg: {
            type: 'Segmented',
            props: { id: 'mode', label: '模式', options: [{ value: 'fast', label: '速览' }, { value: 'deep', label: '精读' }] },
          },
          quiz: {
            type: 'Quiz',
            props: {
              title: '自测',
              questions: [{ prompt: '1+1=?', options: ['1', '2'], explanation: '基础加法' }],
            },
          },
          ev: {
            type: 'Evidence',
            props: { chapterLabel: '第 2 章', excerpt: '原文关键句', note: '值得精读' },
          },
          patch: {
            type: 'DocPatchPreview',
            props: { title: '补充小结', after: '这是待插入的一段小结。' },
          },
          gauge: {
            type: 'Chart',
            props: { chartType: 'gauge', title: '完成度', value: 88, max: 100, unit: '%', data: [] },
          },
        },
      },
    })

    const md = buildMarkdownFromGenUi(ui)
    expect(md).toContain('$$\ny = 3x + 1\n$$')
    expect(md).toContain('| 速度 | 1x | 3x |')
    expect(md).toContain('## 高优先')
    expect(md).toContain('- **系统**：总览\n  - **子模块**')
    expect(md).toContain('- **模式**: 精读')
    expect(md).toContain('1. 1+1=?')
    expect(md).toContain('> **第 2 章**\n> 原文关键句')
    expect(md).toContain('这是待插入的一段小结。')
    expect(md).toContain('- **完成度**: 88% / 100%')
  })

  it('serializes state-bound ActionChips and omits pure follow-up prompt chips', () => {
    const ui = makeGenUi({
      title: '视角切换',
      summary: undefined,
      spec: {
        root: 'root',
        state: { angle: 'intuition' },
        elements: {
          root: { type: 'Stack', children: ['switchChips', 'followUpChips'] },
          switchChips: {
            type: 'ActionChips',
            props: {
              label: '当前视角',
              stateKey: 'angle',
              items: [{ label: '直觉', value: 'intuition' }, { label: '公式', value: 'math' }],
            },
          },
          followUpChips: {
            type: 'ActionChips',
            props: {
              items: [{ label: '举个例子' }],
            },
          },
        },
      },
    })
    const md = buildMarkdownFromGenUi(ui)
    expect(md).toContain('- **当前视角**: intuition')
    expect(md).not.toContain('举个例子')
  })

  it('falls back SvgVisual to clean title/caption placeholder without raw svg tags and exports Card editorial metadata', () => {
    const ui = makeGenUi({
      title: '矢量与概念卡',
      summary: undefined,
      spec: {
        root: 'root',
        state: { pct: 60 },
        elements: {
          root: { type: 'Stack', children: ['vis', 'card'] },
          vis: {
            type: 'SvgVisual',
            props: {
              title: '当前占比 {{pct}}%',
              caption: '仅导出文字说明不污染笔记',
              svg: "<svg viewBox='0 0 100 40'><rect width='{{pct}}' height='40'/></svg>",
            },
          },
          card: {
            type: 'Card',
            props: {
              eyebrow: '01 · 原则',
              title: '单一正交路径',
              description: '避免多路内耗',
              tags: ['流式', '零往返'],
              detail: '常规图解统一走内联 gen-ui。',
            },
          },
        },
      },
    })
    const md = buildMarkdownFromGenUi(ui)
    expect(md).toContain('## 当前占比 60%')
    expect(md).toContain('[矢量图解：当前占比 60%]')
    expect(md).toContain('*仅导出文字说明不污染笔记*')
    expect(md).not.toContain('<svg')
    expect(md).not.toContain('<rect')
    expect(md).toContain('## 01 · 原则 · 单一正交路径')
    expect(md).toContain('标签：`流式` `零往返`')
    expect(md).toContain('常规图解统一走内联 gen-ui。')
  })
})
