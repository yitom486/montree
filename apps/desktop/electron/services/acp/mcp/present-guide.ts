import { type MontreeSnapshotArgs, type MontreeSnapshotResource } from '@montree/contracts'
import { DIAGRAM_TYPES, diagramDesignGuide, MARKDOWN_COMPONENT_GUIDE } from '@yitom/contracts'
import { MONTREE_GEN_UI_LIBRARY } from '../../../../contracts/gen-ui'

export const PRESENT_GUIDE_TOPICS = [
  'all',
  'reading-plan',
  'analysis',
  'dashboard',
  'comparison',
  'form',
  'guide',
  'preset',
  'chapter-comparison',
  'html-artifact',
  'react-artifact',
] as const

export type PresentGuideTopic = (typeof PRESENT_GUIDE_TOPICS)[number]

export interface MontreeMcpResourceDefinition {
  uri: string
  name: string
  title: string
  description: string
  mimeType: string
  read: () => string | Promise<string>
}

export interface MontreeMcpResourceTemplateDefinition {
  uriTemplate: string
  name: string
  title: string
  description: string
  mimeType: string
  match: (uri: string) => Record<string, string> | null
  read: (params: Record<string, string>) => string | Promise<string>
}

export interface MontreeMcpPromptDefinition {
  name: string
  title: string
  description: string
  arguments?: Array<{ name: string; description: string; required?: boolean }>
  buildMessages: (
    args: Record<string, string>,
  ) => Array<{ role: 'user'; content: { type: 'text'; text: string } }>
}

const COMMON_PRESENT_RULES = [
  '【montree_present 通用契约与正交边界】',
  '- 只做聊天内展示声明，不写文件、不改文档；同一输入重放得到同一 id；参数非法或超限整单拒绝。',
  '- 唯一首选路径：常规结构化展示、对比、步骤、公式调参、图表、Mermaid 图解、静态/参数联动矢量示意图（`SvgVisual`）与端侧自测，一律走正文内联 ```gen-ui JSONL 围栏（流式零往返，共 35 种声明式组件）；仅在需要自由 JS 动画/画布沙盘（`react-artifact` / `html-artifact`）或阅读器原文校验/跳转定位模板（`preset`）时调用 `montree_present`。',
  '- 成功返回后，可在同一回合正文中用独立围栏 ```montree-present 嵌入该结果：围栏正文只写返回的 id，每个结果仅引用一次；未引用的结果保持独立卡片；围栏语法仅限聊天，非 Markdown 正文格式。',
].join('\n')

const PRESET_GUIDE = [
  '## 1. kind="preset"（阅读器强绑定固定模板；关闭通用生成式 UI 时仍可用）',
  '- `preset="diagram"`：先调用 `montree_diagram_guide` 读取目标图表规范，再传 `diagramType`（flowchart/sequence/architecture/mindmap/swimlane/timeline/fishbone/cycle/er）与 `nodes`/`edges` 纯参数（泳道图需 `lanes`，时间线可带 `when`，ER 需 `fields` 与两端基数），返回聊天内联可缩放 SVG。普通 Mermaid 图优先用内联 ```gen-ui 的 `Diagram` 或普通 ```mermaid。',
  '- `preset="chapter-comparison"`：多章对比（2–6 个已读章节），传 `chapters` 与 `items`（规范同 `kind="chapter-comparison"`），自动校验章节原文并提供跳转定位。',
  '- `preset="citation-guide"`：引文导览（1–6 个已读章节），传 `citations: [{ label, chapterKey, excerpt, note? }]`；会核对章节原文并提供正文定位与“继续分析”入口。',
  '- `preset="reading-quiz"`：随堂测验（1–6 个已读章节），传 `questions: [{ question, options }]`（2–6 个不重复选项）；用户选择后提交回当前会话由助手点评，不自动判分（若只需端侧 0ms 即时自测判分，优先用内联 ```gen-ui 的 `Quiz` 组件）。',
].join('\n')

const CHAPTER_COMPARISON_GUIDE = [
  '## 2. kind="chapter-comparison"（2–6 个已读章节多维度对比）',
  '- `chapters`：每项必填 `key`、`label`，以及匹配目录的 `flatIndex` 或 `title`（必须与目录对应，否则整单拒绝）。',
  '- `items`（最多 30 项）：每项包含 `dimension`、`chapterKey`，以及可选 `id`、`excerpt`、`note`。',
  '- `excerpt` 须为对应章节原文（请先用 `montree_read` 读取）；验证失败的条目仍保留显示，但不提供原文定位入口。',
].join('\n')

const HTML_ARTIFACT_GUIDE = [
  '## 3. kind="html-artifact"（离线单文件 HTML/Canvas 兜底沙箱，非流式）',
  '- 适用边界：仅当 35 种声明式 GenUI 组件（含 `SvgVisual`）无法表达时使用（如自定义 Canvas 动画、自由画布、原生 HTML 交互演示）；常规矢量示意与图表一律走内联 ```gen-ui。',
  '- `html`：完整单文件 HTML 源码，UTF-8 编码不超过 96 KiB；可选 `chrome`（`"bare" | "minimal" | "card"`）与 `initialHeight`（`64–640` px）。',
  '- 严格离线隔离：不得包含外链脚本/样式/图片（CDN/远程 URL）、不得读取本地文件、不得依赖网络请求。',
].join('\n')

const REACT_ARTIFACT_GUIDE = [
  '## 4. kind="react-artifact"（单文件离线 React 交互微件/沙盘，非流式）',
  '- 适用边界：仅当 35 种声明式 GenUI 组件（含 `SvgVisual`）无法表达时升级使用（如算法/物理连续动画模拟、拖拽/自由画布、多面板复杂联动沙盘）；能用声明式组件清晰表达的不要手写 React 源码。',
  '- `source`：单文件 JSX/TSX，须 `export default` 一个函数组件，UTF-8 不超过 96 KiB；可选 `css`（纯 CSS ≤ 16 KiB）、`chrome`（`"bare"` 无框无缝嵌正文 / `"minimal"` 单行轻壳+hover 动作 / `"card"` 完整卡片头，信息类小微件推荐 `"bare"` 或 `"minimal"`）与 `initialHeight`（`64–640` px，避免矮微件出现空白跳变）。',
  '- 运行环境预置 `react`、`react/jsx-runtime`、`react-dom/client` 与 `lucide-react` 常用图标；内置跟随浅色/深色/护眼主题的 CSS 变量（`--bg`/`--fg`/`--surface`/`--card`/`--muted`/`--muted-fg`/`--border`/`--primary`/`--primary-fg`/`--accent`/`--accent-fg`/`--success`/`--warning`/`--danger`/`--chart-1..5`）、窄屏自适应与编辑风基础样式（`.stack`/`.row`/`.grid-2`/`.card`/`.subtle-card`/`.eyebrow`/`.stat-bar`/`.kpi`/`.divider`/`.btn-primary`/`.btn-ghost`/`.badge`/`.pill`/`.table-wrap`，且 `bare` 模式下自动透明背景与紧凑边距）；无 CDN/网络、无文件系统/宿主直接 API；编译或缺少默认导出会返回带「修正提示」的错误信息供当轮自愈。',
  '- 若需与宿主或当前会话交互，可在用户触发的事件处理器中调用 `window.montreeArtifact`：`requestAnalysis(text)`（预填待确认追问，≤ 1536 UTF-8 字节）、`hostAction(action, payload?)`（支持 `copy` / `toast` / `open-link` / `locate`({ excerpt, chapterKey?, chapterLabel?, flatIndex? }) / `insert-markdown`({ markdown }) / `save-card`({ title?, summary?, markdown, tags? })）、`callTool(toolName, args?)`（受控只读白名单：`montree_read` / `montree_get_selection` / `montree_list_marks` / `montree_inspect_content` / `montree_focused` / `montree_text_read` / `montree_table_read` / `montree_docx_read` / `montree_ppt_read`，拒绝任何写/终端工具）、`updateModelContext({ state?, summary? })`（上报轻量交互状态供后续回合可见）、`openLink(url)`（通过宿主打开外链）。',
].join('\n')

function readingPlanGuide(args?: Record<string, string>) {
  const remaining = args ? Number(args.remaining) : 300
  const pages = Number(args?.pages?.trim() || '15')
  if (!Number.isSafeInteger(remaining) || remaining < 1 || !Number.isSafeInteger(pages) || pages < 1) {
    return '请先询问剩余页数和每日阅读目标，两项都应是正整数。确认后再制作阅读计划。'
  }
  return [
    args
      ? `我的剩余页数为 ${remaining}，每日目标为 ${pages} 页。请在正文中按下方数据生成可交互的阅读计划。`
      : '以下为阅读计划示例，请改用读者的实际剩余页数和每日目标。缺少页数时先询问，不要从阅读百分比推测总页数。',
    '按整周估算，向上取整。确保每日目标在滑块范围内。无需提交或调用工具。',
    '```gen-ui',
    JSON.stringify({ meta: { title: '阅读计划' } }),
    JSON.stringify({ state: { remaining, pages, weekends: false }, computed: {
      weekly: 'pages * (weekends ? 7 : 5)', weeks: 'ceil(remaining / weekly)',
    } }),
    JSON.stringify({ type: 'Slider', props: { id: 'pages', label: '每天阅读', min: 1, max: Math.max(100, pages), step: 1, unit: '页' } }),
    JSON.stringify({ type: 'Switch', props: { id: 'weekends', label: '周末也读' } }),
    JSON.stringify({ type: 'Metric', props: { label: '预计用时', value: '{{weeks}} 周', hint: '剩余 {{remaining}} 页，每周 {{weekly}} 页' } }),
    '```',
  ].join('\n')
}

const TOPIC_SECTION = {
  preset: PRESET_GUIDE,
  'chapter-comparison': CHAPTER_COMPARISON_GUIDE,
  'html-artifact': HTML_ARTIFACT_GUIDE,
  'react-artifact': REACT_ARTIFACT_GUIDE,
}

/** 按需返回 `montree_present` 的完整参数与安全规范，避免巨型说明常驻 tools/list。 */
function analysisGuide() {
  const example = [
    { meta: { title: '两种阅读方法', summary: '先按目标选择方法，再检查结论是否有原文支持。' } },
    { type: 'Tabs', props: { tabs: [
      { id: 'compare', label: '方法对照', content: {
        type: 'Compare', props: { leftLabel: '略读', rightLabel: '精读', items: [
          { aspect: '阅读目标', left: '定位相关章节', right: '核对作者的论证' },
          { aspect: '记录方式', left: '标记关键词', right: '摘录并批注', note: '保留页码，区分引文与自己的解释。' },
        ] },
      } },
      { id: 'check', label: '核查依据', content: {
        type: 'Checklist', props: { id: 'verified', items: ['找到原文位置', '核对上下文', '标出仍需验证的推断'] },
      } },
    ] } },
  ]
  return [
    '按问题选择内容。对照两种观点用 Compare，按时间回顾事件用 Timeline，多维比较用 Matrix。只有需要依次操作时才用 Stepper。',
    '下例只演示布局。请替换为当前材料，保留出处，标明推断与未知项。不要编造引文或分数。',
    '```gen-ui', ...example.map(row => JSON.stringify(row)), '```',
  ].join('\n')
}

export function presentDesignGuide(topic?: unknown): string {
  if (topic === 'analysis') return analysisGuide()
  if (topic === 'dashboard' || topic === 'comparison' || topic === 'form' || topic === 'guide') {
    return MONTREE_GEN_UI_LIBRARY.promptFor({ intent: topic })
  }
  if (topic === 'reading-plan') return readingPlanGuide()
  if (typeof topic === 'string' && Object.hasOwn(TOPIC_SECTION, topic)) {
    return `${COMMON_PRESENT_RULES}\n\n${TOPIC_SECTION[topic as keyof typeof TOPIC_SECTION]}`
  }
  return [
    COMMON_PRESENT_RULES,
    PRESET_GUIDE,
    CHAPTER_COMPARISON_GUIDE,
    HTML_ARTIFACT_GUIDE,
    REACT_ARTIFACT_GUIDE,
  ].join('\n\n')
}

export const MONTREE_MCP_GUIDE_RESOURCES: readonly MontreeMcpResourceDefinition[] = [
  {
    uri: 'montree://guides/present',
    name: 'montree_present_guide',
    title: 'Montree 交互展示与小应用规范',
    description: 'montree_present 的 preset、chapter-comparison、html-artifact 与 react-artifact 完整参数、选型边界与沙箱限制。',
    mimeType: 'text/markdown',
    read: () => presentDesignGuide('all'),
  },
  {
    uri: 'montree://guides/markdown',
    name: 'montree_markdown_guide',
    title: 'Montree Markdown 内嵌组件规范',
    description: 'Markdown 文档可嵌入的 montree-diagram / montree-ui JSON 格式、静态降级与编辑规则。',
    mimeType: 'text/markdown',
    read: () => MARKDOWN_COMPONENT_GUIDE,
  },
  {
    uri: 'montree://guides/diagram',
    name: 'montree_diagram_guide',
    title: 'Montree 内置图解与参数规范',
    description: '流程图、时序图、架构图、思维导图、泳道图、时间线、鱼骨图、循环图与 ER 图参数模板总览。',
    mimeType: 'text/markdown',
    read: () => DIAGRAM_TYPES.map((type) => `## ${type}\n${diagramDesignGuide(type)}`).join('\n\n'),
  },
]

const DIAGRAM_TEMPLATE_RE = /^montree:\/\/guides\/diagram\/([a-z-]+)$/
const PRESENT_TEMPLATE_RE = /^montree:\/\/guides\/present\/([a-z-]+)$/

export const MONTREE_MCP_RESOURCE_TEMPLATES: readonly MontreeMcpResourceTemplateDefinition[] = [
  {
    uriTemplate: 'montree://guides/diagram/{diagramType}',
    name: 'montree_diagram_guide_by_type',
    title: 'Montree 单类图解参数规范',
    description: `按 diagramType（${DIAGRAM_TYPES.join(' / ')}）按需读取对应图解的参数约束。`,
    mimeType: 'text/markdown',
    match: (uri) => {
      const m = DIAGRAM_TEMPLATE_RE.exec(uri)
      if (!m || !DIAGRAM_TYPES.includes(m[1] as (typeof DIAGRAM_TYPES)[number])) return null
      return { diagramType: m[1]! }
    },
    read: (params) => diagramDesignGuide(params.diagramType),
  },
  {
    uriTemplate: 'montree://guides/present/{topic}',
    name: 'montree_present_guide_by_topic',
    title: 'Montree 交互展示单项规范',
    description: `按 topic（${PRESENT_GUIDE_TOPICS.join(' / ')}）读取 GenUI 示例或 montree_present 参数规范。`,
    mimeType: 'text/markdown',
    match: (uri) => {
      const m = PRESENT_TEMPLATE_RE.exec(uri)
      if (!m || !PRESENT_GUIDE_TOPICS.includes(m[1] as PresentGuideTopic)) return null
      return { topic: m[1]! }
    },
    read: (params) => presentDesignGuide(params.topic),
  },
]

/** 为当前窗口实时暴露文档只读状态资源，支持 MCP resources/read 与沙箱 readResource()。 */
export function createMontreeDocumentResources(context: {
  readSnapshot: (resource: MontreeSnapshotResource, args?: MontreeSnapshotArgs) => Promise<string>
}): MontreeMcpResourceDefinition[] {
  return [
    {
      uri: 'montree://document/toc',
      name: 'montree_document_toc',
      title: '当前文档目录',
      description: '读取当前打开文档/在线文档的目录结构（JSON）。',
      mimeType: 'application/json',
      read: () => context.readSnapshot('toc.json'),
    },
    {
      uri: 'montree://document/viewport',
      name: 'montree_document_viewport',
      title: '当前可见阅读区正文',
      description: '读取用户当前屏幕可见阅读区的纯文本内容。',
      mimeType: 'text/plain',
      read: () => context.readSnapshot('viewport.txt'),
    },
    {
      uri: 'montree://document/selection',
      name: 'montree_document_selection',
      title: '当前用户选区',
      description: '读取用户当前在编辑器或阅读器中的最新选区（JSON）。',
      mimeType: 'application/json',
      read: () => context.readSnapshot('selection'),
    },
    {
      uri: 'montree://document/marks',
      name: 'montree_document_marks',
      title: '当前文档批注与书签',
      description: '读取当前打开文档的高亮、批注和书签列表（JSON）。',
      mimeType: 'application/json',
      read: () => context.readSnapshot('marks'),
    },
  ]
}

export const MONTREE_MCP_PROMPTS: readonly MontreeMcpPromptDefinition[] = [
  {
    name: 'montree_reading_plan',
    title: '制定阅读计划',
    description: '按剩余页数和每日目标估算完成时间，可在卡片内调整阅读节奏。',
    arguments: [
      { name: 'remaining', description: '剩余页数', required: true },
      { name: 'pages', description: '每天阅读页数，默认 15 页', required: false },
    ],
    buildMessages: (args) => [{
      role: 'user',
      content: { type: 'text', text: readingPlanGuide(args) },
    }],
  },
  {
    name: 'montree_compare_chapters',
    title: '多章节深度对比',
    description: '围绕当前已读章节做多维度原句对比，并用 montree_present(preset="chapter-comparison") 输出交互对比卡片。',
    arguments: [
      { name: 'focus', description: '可选：希望重点对比的维度或主题', required: false },
    ],
    buildMessages: (args) => [{
      role: 'user',
      content: {
        type: 'text',
        text: [
          '请先通过 Montree 阅读工具获取目录并读取相关章节正文（切勿编造摘录），然后调用 `montree_present(kind="preset", preset="chapter-comparison", ...)` 进行结构化对比。',
          args.focus?.trim() ? `重点对比方向：${args.focus.trim()}` : '',
        ].filter(Boolean).join('\n'),
      },
    }],
  },
  {
    name: 'montree_cross_reference',
    title: '全书跨章节引证追踪',
    description: '追踪指定概念、术语或人物在全书各章的分布、原文摘录与演变脉络。',
    arguments: [
      { name: 'entity', description: '需要追踪的概念、术语或实体名称', required: true },
    ],
    buildMessages: (args) => [{
      role: 'user',
      content: {
        type: 'text',
        text: `请调用 \`montree_cross_reference\`（或通过 \`montree_codemode\` 并发检索与读取）追踪「${args.entity}」在各章节中的出现位置、上下文演变与可跳转引证。`,
      },
    }],
  },
  {
    name: 'montree_reading_quiz',
    title: '章节理解互动测验',
    description: '基于当前章节已读内容生成互动选择题，由 montree_present(preset="reading-quiz") 呈现在聊天区。',
    arguments: [
      { name: 'topic', description: '可选：测验聚焦的概念或章节主题', required: false },
    ],
    buildMessages: (args) => [{
      role: 'user',
      content: {
        type: 'text',
        text: [
          '请基于当前已读章节内容出 3–5 道理解选择题，并调用 `montree_present(kind="preset", preset="reading-quiz", ...)` 呈现卡片（不直接剧透答案，等用户选择后再点评）。',
          args.topic?.trim() ? `考察主题：${args.topic.trim()}` : '',
        ].filter(Boolean).join('\n'),
      },
    }],
  },
  {
    name: 'montree_visualize',
    title: '参数化图解生成',
    description: '先按需读取目标图解规范，再用 montree_present(preset="diagram") 生成可缩放矢量图解。',
    arguments: [
      { name: 'diagramType', description: `图解类型（${DIAGRAM_TYPES.join('/')}）`, required: true },
      { name: 'topic', description: '可选：需要可视化的章节或主题', required: false },
    ],
    buildMessages: (args) => [{
      role: 'user',
      content: {
        type: 'text',
        text: [
          `请先读取 \`montree://guides/diagram/${args.diagramType}\`（或调用 \`montree_diagram_guide\`），随后用 \`montree_present(kind="preset", preset="diagram", diagramType="${args.diagramType}", ...)\` 提交纯参数生成图解。`,
          args.topic?.trim() ? `图解主题：${args.topic.trim()}` : '',
        ].filter(Boolean).join('\n'),
      },
    }],
  },
]
