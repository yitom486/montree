import type { InkdownMcpToolDefinition } from './inkdown-mcp-tools'
import type { MontreeSnapshotResource } from '@montree/contracts'
import type { ReaderVisualToolContext } from './reader-visual-tools'
import {
  buildGenUiPresentResult,
  DIAGRAM_TYPES,
  diagramDesignGuide,
  GEN_UI_CHROME_MODES,
  GEN_UI_PATCH_TOOL_INPUT_SCHEMA,
  GEN_UI_TOOL_INPUT_SCHEMA,
  MARKDOWN_COMPONENT_GUIDE,
  parseGenUiPatchEnvelope,
  PRESENT_SCHEMA_VERSION,
} from '@yitom/contracts'
import { PRESENT_GUIDE_TOPICS, presentDesignGuide } from './present-guide'
import { MONTREE_GEN_UI_LIBRARY } from '../../../../contracts/gen-ui'

const documentPath = { type: 'string', description: '当前文档完整路径，必须与读取结果一致' }
const revision = { type: 'integer', minimum: 0, description: '最近读取返回的文档版本；版本过期则拒绝修改' }
const target = { type: 'object', properties: {
  range: { type: 'string', description: 'A1 或 B2:D3，表头同样是普通单元格' },
  ranges: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 },
  selectionId: { type: 'string', description: 'montree_get_selection 返回的 target.selectionId' },
  row: { type: 'integer', minimum: 1 }, column: { type: 'string', description: 'A、B、AA 等列名' },
  start: { type: 'integer', minimum: 1 }, count: { type: 'integer', minimum: 1 },
}, additionalProperties: false, description: '仅指定range/ranges/selectionId/row/column之一；row或column必须提供start和count（均从1开始）' }
const value = { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }, { type: 'null' },
  { type: 'object', properties: { formula: { type: 'string', description: 'Excel公式；CSV/TSV不支持' } }, required: ['formula'], additionalProperties: false }] }
const elementIds = { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100 }
const readOnlyAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const writeAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
const textPatch = { type: 'object', minProperties: 1, properties: {
  text: { type: 'string', maxLength: 50000 }, fontSize: { type: 'number', minimum: 1, maximum: 1000 }, color: { type: 'string', pattern: '^#[a-fA-F0-9]{6}$' },
  bold: { type: 'boolean' }, italic: { type: 'boolean' }, underline: { type: 'boolean' }, fontFamily: { type: 'string', minLength: 1, maxLength: 100 },
  align: { type: 'string', enum: ['left', 'center', 'right', 'justify'] }, spaceBefore: { type: 'number', minimum: 0, maximum: 1000 }, spaceAfter: { type: 'number', minimum: 0, maximum: 1000 },
}, additionalProperties: false }
const textEdit = { type: 'object', properties: {
  elementId: { type: 'string' }, paragraphId: { type: 'string', pattern: '^p[1-9][0-9]*$' }, runId: { type: 'string', pattern: '^r[1-9][0-9]*$' },
  start: { type: 'integer', minimum: 0 }, end: { type: 'integer', minimum: 0 }, expectedText: { type: 'string' }, patch: textPatch,
}, required: ['elementId', 'paragraphId', 'patch'], additionalProperties: false }
const slideNumber = { type: 'integer', minimum: 1 }
const expectedSlides = { type: 'array', items: slideNumber, uniqueItems: true, description: '读取结果的受影响页，必须完全一致；图表按升序传入' }
const animationEffect = { type: 'object', properties: { id: { type: 'string' }, elementId: { type: 'string' }, effect: { type: 'string', enum: ['appear', 'fade'] }, trigger: { type: 'string', enum: ['onClick', 'withPrevious', 'afterPrevious'] }, durationMs: { type: 'number', minimum: 1, maximum: 60000 }, delayMs: { type: 'number', minimum: 0, maximum: 60000 } }, required: ['elementId', 'effect', 'trigger', 'durationMs', 'delayMs'], additionalProperties: false }
const transition = { type: 'object', properties: { effect: { type: 'string', enum: ['none', 'fade', 'push'] }, direction: { type: 'string', enum: ['left', 'right', 'up', 'down'] }, durationMs: { type: 'number', minimum: 0, maximum: 10000 }, advanceOnClick: { type: 'boolean' }, advanceAfterMs: { type: 'number', minimum: 100, maximum: 3600000 } }, required: ['effect', 'durationMs', 'advanceOnClick'], additionalProperties: false }
const batchSchema = (edit: unknown) => ({ type: 'object', properties: { documentPath, revision, edits: { type: 'array', items: edit, minItems: 1, maxItems: 100 }, expectedCount: { type: 'integer', minimum: 1, maximum: 100 } }, required: ['documentPath', 'revision', 'edits', 'expectedCount'], additionalProperties: false })

const MONTREE_RENDER_UI_DESCRIPTION = [
  '【历史直调兼容入口】新建声明式交互卡片、Mermaid 图解或自定义矢量示意图（SvgVisual），请直接在回答正文流式输出 ```gen-ui 围栏（完整 35 组件目录与范例见 montree_patch_ui 描述）；对已有卡片做局部微调请用 montree_patch_ui。',
  '工具直调参数契约：`{ title, summary?, chrome?, root, elements, state?, computed?, submitLabel?, targetId? }`（支持单根嵌套自动拍平）；成功后可用独立 ```montree-present 围栏（正文仅写返回 id）嵌入回答正文（未写围栏也会自动附着）。',
].join('\n')

const MONTREE_PATCH_UI_DESCRIPTION = [
  '对当前会话中已存在的声明式 GenUI 卡片（正文内联 ```gen-ui 生成的 inline-gen-ui-* 或工具返回的 present-gen-ui-*）执行局部增量更新，无需重传整卡。必须提供已有卡片的 targetId；切勿调用本工具新建卡片。',
  '参数契约：`{ targetId, title?, summary?, root?, state?, computed?, upsertElements?, removeElements?, submitLabel? }`（summary/submitLabel/computed[k] 传 null 表示删除）。',
  '',
  '【新建声明式卡片的唯一首选路径】请直接在回答正文流式输出 ```gen-ui 围栏（零工具往返、边说边长、默认 minimal 轻壳），完整组件与表达式协议如下：',
  '阅读分析可调用 montree_present_guide(topic="analysis") 获取观点对照与核查示例。阅读计划可调用 montree_present_guide(topic="reading-plan") 获取本地联动示例。超过 500 条的阅读记录请先按周或月汇总，注明统计范围。不要编造缺失的阅读数据。',
  MONTREE_GEN_UI_LIBRARY.inlinePrompt,
].join('\n')

const GEN_UI_SELF_HEAL_HINT =
  '修正提示：请提供有效 title 与组件定义（扁平 { title, root, elements } 或单根嵌套 { title, type, props?, children? }），确保无循环引用、深度 ≤ 14、元素数 ≤ 250 且体积 ≤ 64KiB。'

export const DOCUMENT_TOOLS: readonly InkdownMcpToolDefinition[] = [
  { name: 'montree_markdown_guide', title: 'Markdown 组件规范', description: '按需读取 Markdown 可嵌入图解与本地交互组件格式、静态降级和编辑规则（支持 montree-diagram/montree-ui JSON，非 MDX）。', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: readOnlyAnnotations },
  { name: 'montree_diagram_guide', title: '内置图解参数规范', description: '按需读取 Builtin 图解（flowchart/sequence/architecture/mindmap/swimlane/timeline/fishbone/cycle/er）参数规范，再由 montree_present(kind=preset,preset=diagram) 提交参数。', inputSchema: { type: 'object', properties: { diagramType: { type: 'string', enum: [...DIAGRAM_TYPES] } }, required: ['diagramType'], additionalProperties: false }, annotations: readOnlyAnnotations },
  { name: 'montree_present_guide', title: '交互展示与小应用规范', description: '读取 GenUI 阅读分析（analysis）、阅读计划（reading-plan）、看板（dashboard）、对比（comparison）、表单（form）、步骤（guide）示例或 montree_present 的 preset、react-artifact、html-artifact 参数与嵌入规则。', inputSchema: { type: 'object', properties: { topic: { type: 'string', enum: [...PRESENT_GUIDE_TOPICS] } }, additionalProperties: false }, annotations: readOnlyAnnotations },
  { name: 'montree_text_read', title: '读取文本源码', description: '读取当前 Markdown/TXT/Typst/HTML 内存源码（含未保存修改）。本地 HTML 的可见正文请用 montree_read；本工具返回源码缓冲，不是渲染后的纯文本。target：默认 metadata（revision、UTF-16 长度、行数、目录与选区）；document 全文；lines（1 基含端点 startLine/endLine）；range（0 基 from 含/to 不含 UTF-16）；section（flatIndex 或唯一 title）；selection；viewport（预览态返回 section-fallback）。每次最多 20,000 字，truncated=true 时按返回的 to 接续。', inputSchema: { type: 'object', properties: { documentPath, target: { type: 'string', enum: ['metadata', 'document', 'lines', 'range', 'section', 'selection', 'viewport'] }, from: { type: 'integer', minimum: 0 }, to: { type: 'integer', minimum: 0 }, startLine: { type: 'integer', minimum: 1 }, endLine: { type: 'integer', minimum: 1 }, flatIndex: { type: 'integer', minimum: 0 }, title: { type: 'string' }, maxChars: { type: 'integer', minimum: 1, maximum: 20000 } }, required: ['documentPath'], additionalProperties: false }, annotations: readOnlyAnnotations },
  { name: 'montree_text_edit', title: '精确编辑文本', description: '原子编辑当前 Markdown/TXT/Typst/HTML 内存源码缓冲。先 read 取最新 revision；edits 每项 UTF-16 from 含/to 不含（from=to 且 expectedText="" 插入，text="" 删除），基于同一旧版本。expectedCount 须等于 edits 数（1–100，总字符≤200,000）；过期/原文/重叠/拆分代理对时整批拒绝。可传 selectionId 限定选区；审阅模式开启时返回 status=proposal_created 等待确认。不自动保存，可用 document_save/undo。', inputSchema: { type: 'object', properties: { documentPath, revision, selectionId: { type: 'string' }, expectedCount: { type: 'integer', minimum: 1, maximum: 100 }, edits: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', properties: { from: { type: 'integer', minimum: 0 }, to: { type: 'integer', minimum: 0 }, expectedText: { type: 'string' }, text: { type: 'string' } }, required: ['from', 'to', 'expectedText', 'text'], additionalProperties: false } } }, required: ['documentPath', 'revision', 'expectedCount', 'edits'], additionalProperties: false }, annotations: writeAnnotations },
  { name: 'montree_text_propose', title: '提交文本修改建议', description: '向当前 Markdown/TXT/Typst/HTML 提交行内审阅建议，不直接修改文档。参数与校验同 montree_text_edit；成功后返回 status=proposal_created 与建议 id，revision 不变（与未处理建议重叠会拒绝）。需要用户确认时优先使用本工具。', inputSchema: { type: 'object', properties: { documentPath, revision, selectionId: { type: 'string' }, expectedCount: { type: 'integer', minimum: 1, maximum: 100 }, edits: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', properties: { from: { type: 'integer', minimum: 0 }, to: { type: 'integer', minimum: 0 }, expectedText: { type: 'string' }, text: { type: 'string' } }, required: ['from', 'to', 'expectedText', 'text'], additionalProperties: false } } }, required: ['documentPath', 'revision', 'expectedCount', 'edits'], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'montree_table_read', title: '读取表格数据', description: '读取当前 CSV/TSV/XLSX 内存数据（含未保存修改）。不传 sheet 返回工作表目录与 revision；传 sheet 与 target 返回地址、原值、显示值与公式（每次最多 5000 格）。', inputSchema: { type: 'object', properties: { documentPath, sheet: { type: 'string' }, target }, required: ['documentPath'], additionalProperties: false }, annotations: readOnlyAnnotations },
  { name: 'montree_table_edit', title: '编辑表格单元格', description: '按精确地址或 selectionId 编辑当前表格（set 需单矩形与匹配二维 values；fill 填充 value；clear 清空）。expectedCount 须等于目标格数（≤5000）；重叠/过期/合并/数组公式整批拒绝；可撤销、不自动保存。', inputSchema: { type: 'object', properties: { documentPath, revision, sheet: { type: 'string' }, target, operation: { type: 'string', enum: ['set', 'fill', 'clear'] }, values: { type: 'array', items: { type: 'array', items: value } }, value, expectedCount: { type: 'integer', minimum: 1, maximum: 5000 } }, required: ['documentPath', 'revision', 'sheet', 'target', 'operation', 'expectedCount'], additionalProperties: false }, annotations: writeAnnotations },
  { name: 'montree_ppt_read', title: '读取幻灯片结构', description: '查询当前 PPTX（不传 slide 返回目录与宽高；文字偏移为相对段落或 run 的 UTF-16 起点含/终点不含，ID 仅当前 revision 有效；顶层元素为幻灯片 points 坐标，组合子元素标 coordinateSpace=parent-group-points）。target：默认 elements（含组合 parentId/childIds、只读继承装饰 sourcePart 与 pN/rN ID）；charts（类型/数据/系列 ID/affectedSlides）；design（母版版式 partId/affectedSlides）；animation（转场/效果 ID/顺序）。', inputSchema: { type: 'object', properties: { documentPath, slide: slideNumber, target: { type: 'string', enum: ['elements', 'charts', 'design', 'animation'] } }, required: ['documentPath'], additionalProperties: false }, annotations: readOnlyAnnotations },
  { name: 'montree_ppt_edit_text', title: '精细编辑幻灯片文字', description: '先 read 取 revision 与 pN/rN 编号。每 edit 精确指定元素+段落（可选 runId 与 UTF-16 范围；patch.text 须给 expectedText，保留未改部分样式；对齐/段距作用于整段，单位磅）。expectedCount=edits 数（≤100），支持 selectionId；整批校验、可撤销、不自动保存。', inputSchema: { type: 'object', properties: { documentPath, revision, slide: { type: 'integer', minimum: 1 }, selectionId: { type: 'string' }, edits: { type: 'array', items: textEdit, minItems: 1, maxItems: 100 }, expectedCount: { type: 'integer', minimum: 1, maximum: 100 } }, required: ['documentPath', 'revision', 'slide', 'edits', 'expectedCount'], additionalProperties: false }, annotations: writeAnnotations },
  { name: 'montree_ppt_edit', title: '编辑幻灯片元素属性', description: '按 elementIds 或 selectionId 修改元素属性（text 仅整段单段文本框，多段请用 ppt_edit_text；组合子元素用 parent-group 局部坐标；sourcePart 装饰走 design_edit；禁同批改组合与子元素）。expectedCount 须匹配唯一元素数；可撤销、需显式保存。', inputSchema: { type: 'object', properties: { documentPath, revision, slide: { type: 'integer', minimum: 1 }, elementIds, selectionId: { type: 'string' }, expectedCount: { type: 'integer', minimum: 1, maximum: 100 }, patch: { type: 'object', properties: { text: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 }, fontSize: { type: 'number', exclusiveMinimum: 0 }, color: { type: 'string', pattern: '^#[a-fA-F0-9]{6}$' } }, additionalProperties: false } }, required: ['documentPath', 'revision', 'slide', 'expectedCount', 'patch'], additionalProperties: false }, annotations: writeAnnotations },
  { name: 'montree_ppt_delete', title: '删除幻灯片元素', description: '删除当前 PPTX 明确指定的元素（elementIds 或 selectionId 二选一，支持组合内部），唯一匹配数量须等于 expectedCount；被动画或连接线引用拒绝删除。可撤销、不自动保存。', inputSchema: { type: 'object', properties: { documentPath, revision, slide: { type: 'integer', minimum: 1 }, elementIds, selectionId: { type: 'string' }, expectedCount: { type: 'integer', minimum: 1, maximum: 100 } }, required: ['documentPath', 'revision', 'slide', 'expectedCount'], additionalProperties: false }, annotations: writeAnnotations },
  { name: 'montree_ppt_chart_edit', title: '编辑幻灯片图表', description: '修改 read 返回 editable 的单一二维柱/条/折线/非负单系列饼图（同步内嵌 XLSX 与缓存；categories/values 长度不变，series 按既有 ID 更新；expectedSlides 须等于 affectedSlides）。复杂图或外链拒绝；expectedCount=edits 数，可撤销、需保存。', inputSchema: batchSchema({ type: 'object', properties: { slide: slideNumber, elementId: { type: 'string' }, expectedSlides, patch: { type: 'object', minProperties: 1, properties: { title: { type: 'string', maxLength: 1000 }, legendVisible: { type: 'boolean' }, categories: { type: 'array', items: { type: 'string', maxLength: 1000 }, maxItems: 500 }, series: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string', maxLength: 1000 }, values: { type: 'array', items: { type: 'number' }, maxItems: 500 }, color: { type: 'string', pattern: '^#[a-fA-F0-9]{6}$' } }, required: ['id'], additionalProperties: false } } }, additionalProperties: false } }, required: ['slide', 'elementId', 'expectedSlides', 'patch'], additionalProperties: false }), annotations: writeAnnotations },
  { name: 'montree_ppt_design_edit', title: '编辑幻灯片母版与版式', description: '先 read target=design。style 按 partId+expectedSlides 改背景/默认字体色号或指定 paragraphId 样式；apply-layout 按 layoutId/expectedLayoutId 应用现有版式。禁混批与重复改同 part；expectedCount=edits 数、可撤销。', inputSchema: batchSchema({ anyOf: [
    { type: 'object', properties: { kind: { const: 'style' }, partId: { type: 'string' }, expectedSlides, elementId: { type: 'string' }, paragraphId: { type: 'string' }, expectedText: { type: 'string' }, patch: { anyOf: [textPatch, { type: 'object', properties: { backgroundColor: { type: 'string', pattern: '^#[a-fA-F0-9]{6}$' }, fontFamily: { type: 'string' }, fontSize: { type: 'number', minimum: 1, maximum: 1000 }, color: { type: 'string', pattern: '^#[a-fA-F0-9]{6}$' } }, minProperties: 1, additionalProperties: false }] } }, required: ['kind', 'partId', 'expectedSlides', 'patch'], additionalProperties: false },
    { type: 'object', properties: { kind: { const: 'apply-layout' }, slide: slideNumber, layoutId: { type: 'string' }, expectedLayoutId: { type: 'string' } }, required: ['kind', 'slide', 'layoutId', 'expectedLayoutId'], additionalProperties: false },
  ] }), annotations: writeAnnotations },
  { name: 'montree_ppt_animation_edit', title: '编辑幻灯片转场与动画', description: '先 read target=animation。可设基础 transition（none 时 durationMs=0）或完整替换 effects（appear/fade，须传 expectedEffectIds 核对旧列表，空数组删除）。不支持复杂时间线/路径并拒绝覆盖；expectedCount=页数、可撤销。', inputSchema: batchSchema({ type: 'object', properties: { slide: slideNumber, transition, effects: { type: 'array', items: animationEffect, maxItems: 100 }, expectedEffectIds: { type: 'array', items: { type: 'string' }, uniqueItems: true } }, required: ['slide'], additionalProperties: false }), annotations: writeAnnotations },
  { name: 'montree_docx_read', title: '读取 Word 正文结构', description: '读取当前已打开 DOCX 的内存正文（含未保存修改）。target：默认 document（单次约 35,000 字，truncated=true 时传 start=nextStart 续读）；metadata 返回 80 字段落预览（每批最多 200 段）与只读页眉/页脚/批注计数；paragraph 需 paragraphId，仅返回元信息与目标段落。不返回排版后的可见页（可见正文请用 montree_read）。页眉页脚批注不可经本工具修改。', inputSchema: { type: 'object', properties: { documentPath, target: { type: 'string', enum: ['metadata', 'document', 'paragraph'] }, paragraphId: { type: 'string', pattern: '^p[1-9][0-9]*$' }, start: { type: 'integer', minimum: 0, description: 'target=document/metadata 时的 0 基起始段落偏移' }, limit: { type: 'integer', minimum: 1, maximum: 500, description: 'target=document/metadata 时单批最多返回的段落数' } }, required: ['documentPath'], additionalProperties: false }, annotations: readOnlyAnnotations },
  { name: 'montree_docx_edit_text', title: '精确替换 Word 正文', description: '对当前已打开 DOCX 的正文段落做原子局部替换，不重写整个文件。先 montree_docx_read 取 revision 与 paragraphId（及可选 runId）。字符范围为 UTF-16，start 含/end 不含，相对段落或片段；省略 start/end 则替换该段落或片段的全部文本。必须提供 expectedText，expectedCount 须等于 edits 数（1–100）。版本过期、原文不匹配、范围重叠或遇到修订痕迹/域/绘图等无法安全编辑的结构时整批拒绝且不改动。优先用 runId 保留混排样式。不自动保存，可用 montree_document_undo / montree_document_save。', inputSchema: { type: 'object', properties: { documentPath, revision, expectedCount: { type: 'integer', minimum: 1, maximum: 100 }, edits: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', properties: { paragraphId: { type: 'string', pattern: '^p[1-9][0-9]*$' }, runId: { type: 'string', pattern: '^r[1-9][0-9]*$' }, start: { type: 'integer', minimum: 0 }, end: { type: 'integer', minimum: 0 }, expectedText: { type: 'string' }, text: { type: 'string', maxLength: 50000 } }, required: ['paragraphId', 'expectedText', 'text'], additionalProperties: false } } }, required: ['documentPath', 'revision', 'expectedCount', 'edits'], additionalProperties: false }, annotations: writeAnnotations },
  { name: 'montree_document_undo', title: '撤销文档修改', description: '撤销当前 Markdown/TXT/Typst/HTML、Word、表格或 PPT 最近一次修改，返回新 revision；不自动保存。', inputSchema: { type: 'object', properties: { documentPath, revision }, required: ['documentPath', 'revision'], additionalProperties: false }, annotations: writeAnnotations },
  { name: 'montree_document_save', title: '保存当前文档', description: '将当前文档内存修改保存到原文件路径（保存前核对磁盘防覆盖外部变更），不接受其他路径。', inputSchema: { type: 'object', properties: { documentPath, revision }, required: ['documentPath', 'revision'], additionalProperties: false }, annotations: writeAnnotations },
  { name: 'montree_render_ui', title: '渲染交互式声明 UI', description: MONTREE_RENDER_UI_DESCRIPTION, inputSchema: GEN_UI_TOOL_INPUT_SCHEMA as unknown as Record<string, unknown>, annotations: readOnlyAnnotations },
  {
    name: 'montree_patch_ui',
    title: '增量更新声明式 UI',
    description: MONTREE_PATCH_UI_DESCRIPTION,
    inputSchema: GEN_UI_PATCH_TOOL_INPUT_SCHEMA as unknown as Record<string, unknown>,
    annotations: readOnlyAnnotations,
  },
  { name: 'montree_present', title: '呈现沙箱应用或阅读预设卡', description: '在聊天中呈现离线沙箱小应用或阅读强绑定预设卡（纯展示、不改文件；非流式，工具返回后才挂载）。常规结构化视图、交互控件、图表、Mermaid 图解与静态/参数联动矢量示意图（SvgVisual）一律走正文内联 ```gen-ui 流式围栏，勿用本工具。正交适用边界：1) kind="react-artifact"：仅在 35 种声明式 GenUI 组件无法表达时使用（连续动画/物理模拟、拖拽或自由画布、多面板沙盘）；单文件 JSX/TSX 须 export default 组件 ≤96KiB，可选 css ≤16KiB、chrome("bare"|"minimal"|"card"，小微件推荐 "bare" 或 "minimal" 无缝嵌正文) 与 initialHeight(64–640)，内置 react、lucide-react、主题变量 --bg/--fg/--card/--muted/--muted-fg/--border/--primary/--primary-fg/--chart-1..5、编辑风辅助类 .eyebrow/.subtle-card/.stat-bar 与 window.montreeArtifact 桥接；2) kind="html-artifact"：离线单文件 HTML/Canvas 兜底（同支持 chrome/initialHeight）；3) kind="preset"（关闭通用生成式 UI 时仍可用）：阅读器强绑定模板——chapter-comparison（2–6 章原文校验对照）、citation-guide（原文引证跳转）、reading-quiz（提交由助手点评）、diagram（可缩放参数化 SVG 图解，按需读 montree_diagram_guide）；4) kind="chapter-comparison"（同 preset="chapter-comparison"）。montree_present_guide 仅作按需详查。成功后可用独立 ```montree-present 围栏（仅写返回 id）嵌入正文段落之间（未写围栏也会自动附着）。', inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['preset', 'chapter-comparison', 'html-artifact', 'react-artifact'] }, title: { type: 'string', maxLength: 200 }, summary: { type: 'string', maxLength: 2000 }, chapters: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'object', properties: { key: { type: 'string', maxLength: 120 }, label: { type: 'string', maxLength: 200 }, flatIndex: { type: 'integer', minimum: 0 }, title: { type: 'string', maxLength: 200 } }, required: ['key', 'label'], additionalProperties: false } }, items: { type: 'array', maxItems: 30, items: { type: 'object', properties: { id: { type: 'string', maxLength: 120 }, dimension: { type: 'string', maxLength: 200 }, chapterKey: { type: 'string', maxLength: 120 }, excerpt: { type: 'string', maxLength: 2000 }, note: { type: 'string', maxLength: 2000 } }, required: ['dimension', 'chapterKey'], additionalProperties: false } }, source: { type: 'string', description: 'react-artifact: 单文件 JSX/TSX（≤96KiB）' }, css: { type: 'string', description: '可选纯 CSS（≤16KiB）' }, html: { type: 'string', description: 'html-artifact: 离线单文件 HTML（≤96KiB）' }, chrome: { type: 'string', enum: [...GEN_UI_CHROME_MODES], description: 'react-artifact / html-artifact 可选外壳：bare 无框嵌入正文、minimal 单行轻壳、card 完整卡片头（默认）' }, initialHeight: { type: 'integer', minimum: 64, maximum: 640, description: 'react-artifact / html-artifact 可选初始高度提示（px，64–640）' }, diagramType: { type: 'string', enum: [...DIAGRAM_TYPES] }, lanes: { type: 'array', minItems: 2, maxItems: 4, description: '仅 swimlane 必填', items: { type: 'object', properties: { id: { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9_-]*$', maxLength: 40 }, label: { type: 'string', maxLength: 20 } }, required: ['id', 'label'], additionalProperties: false } }, nodes: { type: 'array', minItems: 2, maxItems: 12, items: { type: 'object', properties: { id: { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9_-]*$', maxLength: 40 }, label: { type: 'string', maxLength: 40 }, kind: { type: 'string', enum: ['start', 'end', 'process', 'decision'] }, layer: { type: 'integer', minimum: 0, maximum: 5 }, lane: { type: 'string', description: 'swimlane 泳道 id' }, when: { type: 'string', maxLength: 20, description: 'timeline 时间说明' }, fields: { type: 'array', minItems: 1, maxItems: 8, description: 'er 实体字段', items: { type: 'object', properties: { name: { type: 'string', maxLength: 24 }, type: { type: 'string', maxLength: 12 }, key: { type: 'string', enum: ['PK', 'FK', 'PK,FK', 'UK'] }, details: { type: 'string', maxLength: 256 } }, required: ['name', 'type'], additionalProperties: false } }, details: { type: 'string', maxLength: 1000 } }, required: ['id', 'label'], additionalProperties: false } }, edges: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, label: { type: 'string', maxLength: 32 }, reply: { type: 'boolean' }, fromCardinality: { type: 'string', enum: ['1', '0..1', '1..*', '0..*'] }, toCardinality: { type: 'string', enum: ['1', '0..1', '1..*', '0..*'] }, fromField: { type: 'string', maxLength: 24 }, toField: { type: 'string', maxLength: 24 } }, required: ['from', 'to'], additionalProperties: false } }, preset: { type: 'string', enum: ['chapter-comparison', 'citation-guide', 'reading-quiz', 'diagram'], description: 'kind=preset 时必填' }, citations: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', properties: { label: { type: 'string', maxLength: 200 }, chapterKey: { type: 'string', maxLength: 120 }, excerpt: { type: 'string', maxLength: 2000 }, note: { type: 'string', maxLength: 2000 } }, required: ['label', 'chapterKey', 'excerpt'], additionalProperties: false } }, questions: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'object', properties: { question: { type: 'string', maxLength: 200 }, options: { type: 'array', minItems: 2, maxItems: 6, uniqueItems: true, items: { type: 'string', maxLength: 120 } } }, required: ['question', 'options'], additionalProperties: false } }, submitLabel: { type: 'string', maxLength: 200 } }, required: ['kind', 'title'], additionalProperties: false }, annotations: readOnlyAnnotations },
]

export async function callDocumentTool(name: string, context: ReaderVisualToolContext, args?: Record<string, unknown>) {
  if (name === 'montree_markdown_guide') return { content: [{ type: 'text' as const, text: MARKDOWN_COMPONENT_GUIDE }] }
  if (name === 'montree_diagram_guide') return { content: [{ type: 'text' as const, text: diagramDesignGuide(args?.diagramType) }] }
  if (name === 'montree_present_guide') return { content: [{ type: 'text' as const, text: presentDesignGuide(args?.topic) }] }
  if (name === 'montree_render_ui') {
    const built = buildGenUiPresentResult(args ?? {}, { onTruncation: 'reject' })
    if (!built.ok && built.diagnostics?.some(issue => 'retainedCount' in issue)) {
      throw new Error(`${built.error}请先汇总或精简数据，再重新生成卡片。`)
    }
    if (!built.ok) throw new Error(`${built.error}。${GEN_UI_SELF_HEAL_HINT}`)
    return { content: [{ type: 'text' as const, text: JSON.stringify(built.value) }] }
  }
  if (name === 'montree_patch_ui') {
    const raw = args ?? {}
    const { targetId, ...patchFields } = raw
    const envelope = parseGenUiPatchEnvelope({
      schemaVersion: PRESENT_SCHEMA_VERSION,
      kind: 'gen-ui-patch',
      targetId,
      patch: patchFields,
    })
    if (!envelope) {
      throw new Error('montree_patch_ui 参数无效：必须提供合法的 targetId（1–160 非空字符，不含空白）。')
    }
    if (envelope.patch.truncations?.length) {
      throw new Error(`${envelope.patch.truncations[0].message}请先汇总或精简数据，再更新卡片。`)
    }
    if (Object.keys(envelope.patch).length === 0) {
      throw new Error('montree_patch_ui 至少需要提供一个更新字段（title / summary / root / state / computed / upsertElements / removeElements / submitLabel）。')
    }
    return { content: [{ type: 'text' as const, text: JSON.stringify(envelope) }] }
  }
  const resources: Record<string, MontreeSnapshotResource> = { montree_table_read: 'table-read', montree_table_edit: 'table-edit', montree_ppt_read: 'slide-read', montree_ppt_edit: 'slide-edit', montree_ppt_edit_text: 'slide-edit', montree_ppt_delete: 'slide-edit', montree_ppt_chart_edit: 'slide-edit', montree_ppt_design_edit: 'slide-edit', montree_ppt_animation_edit: 'slide-edit', montree_document_save: 'document-save', montree_document_undo: 'document-undo' }
  resources.montree_text_read = 'text-read'
  resources.montree_text_edit = 'text-edit'
  resources.montree_text_propose = 'text-propose'
  resources.montree_present = 'present'
  resources.montree_docx_read = 'docx-read'
  resources.montree_docx_edit_text = 'docx-edit'
  const resource = resources[name]
  if (!resource) throw new Error('未知文档工具')
  const operations: Record<string, string> = { montree_ppt_edit_text: 'text', montree_ppt_edit: 'update', montree_ppt_delete: 'delete', montree_ppt_chart_edit: 'chart', montree_ppt_design_edit: 'design', montree_ppt_animation_edit: 'animation' }
  const values = { ...args, ...(operations[name] ? { operation: operations[name] } : {}) }
  return { content: [{ type: 'text' as const, text: await context.readSnapshot(resource, values) }] }
}
