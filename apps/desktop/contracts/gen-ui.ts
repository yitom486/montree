import { createGenUiLibrary, type GenUiPropsOf, type GenUiSpec } from '@yitom/genui-core'

/** The same definitions drive the MCP instructions, renderer and repair diagnostics. */
export const MONTREE_GEN_UI_LIBRARY = createGenUiLibrary({
  Evidence: {
    description: '原文证据摘录卡，点击可校验并高亮定位当前文档原文',
    props: {
      excerpt: { type: 'string' },
      chapterLabel: { type: 'string', optional: true },
      chapterKey: { type: 'string', optional: true },
      flatIndex: { type: 'number', optional: true },
      note: { type: 'string', optional: true },
    },
  },
  DocPatchPreview: {
    description: '文档片段或改写预览卡，支持插入当前 Markdown 或文本编辑器，兼容审阅模式',
    props: {
      title: { type: 'string', optional: true },
      before: { type: 'string', optional: true },
      after: { type: 'string' },
      note: { type: 'string', optional: true },
    },
  },
})

type Definitions = typeof MONTREE_GEN_UI_LIBRARY.definitions
export type MontreeGenUiProps<K extends keyof Definitions> = GenUiPropsOf<Definitions[K]>

// Older saved cards used alternative field names and numeric chapter labels.
// Leave expressions intact for the library to evaluate against the current state.
function textField(value: unknown) {
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : value
}

export function hostProps(type: keyof Definitions, props: Record<string, unknown>) {
  if (type === 'Evidence') {
    return {
      excerpt: textField(props.excerpt ?? props.quote ?? props.text ?? props.content),
      chapterLabel: textField(props.chapterLabel ?? props.chapter ?? props.label),
      chapterKey: textField(props.chapterKey),
      flatIndex: props.flatIndex,
      note: textField(props.note ?? props.comment),
    }
  }
  return {
    title: textField(props.title),
    before: textField(props.before ?? props.original),
    after: textField(props.after ?? props.content ?? props.text),
    note: textField(props.note ?? props.summary),
  }
}

export function validateMontreeGenUi(spec: GenUiSpec) {
  const elements = { ...spec.elements }
  for (const [id, el] of Object.entries(elements)) {
    if (el.type === 'Evidence' || el.type === 'DocPatchPreview') {
      elements[id] = { ...el, props: hostProps(el.type, el.props ?? {}) }
    }
  }
  return MONTREE_GEN_UI_LIBRARY.validate({ ...spec, elements })
}
