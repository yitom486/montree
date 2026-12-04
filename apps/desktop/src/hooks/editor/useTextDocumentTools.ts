import { useEffect, useMemo, useRef } from 'react'
import { getDocumentKind, isOk } from '@montree/contracts'
import { fileApi } from '@/api/file-api'
import { TextDocument } from '@/lib/editor/text-document'
import '@/lib/editor/ai-proposals/install'
import { registerLiveDocument } from '@/lib/editor/ai-proposals/live-documents'
import { notifyDocumentTools, registerDocumentTools } from '@/lib/agent/context/document-tool-registry'
import { registerSelectionProvider, commitDocumentSelection, getStickyReaderSelection, clearReaderSelection } from '@/lib/agent/context/reader-selection-registry'
import { clearDraftForFile } from './useDraftPersistence'

export function useTextDocumentTools(options: {
  filePath?: string; content: string; savedContent: string; diskContent: string; session: number
  onChange: (text: string) => void; onSaved: (text: string) => void
}): TextDocument | undefined {
  const latest = useRef(options)
  latest.current = options
  const kind = options.filePath ? getDocumentKind(options.filePath) : 'unknown'
  // 另存为/重命名 Typst 只迁移路径，保留同一份 CodeMirror 撤销历史。
  const modelKey = kind === 'typst' ? 'typst' : options.filePath
  const model = useMemo(() => {
    const { filePath, content, savedContent, diskContent, session } = latest.current
    if (!filePath || !['markdown', 'typst', 'html'].includes(getDocumentKind(filePath))) return undefined
    const model = new TextDocument(filePath, content, savedContent, diskContent,
      (text) => {
        if (latest.current.filePath === model.filePath && latest.current.session === session) {
          if (getStickyReaderSelection()?.filePath === model.filePath) clearReaderSelection()
          latest.current.onChange(text)
        }
      }, notifyDocumentTools,
      async (text, expectedContent) => {
        const targetPath = model.filePath
        const result = await fileApi.saveFile({ filePath: targetPath, content: text, expectedContent })
        if (!isOk(result)) throw new Error(result.error.message)
        if (latest.current.filePath === targetPath && latest.current.session === session) latest.current.onSaved(text)
        clearDraftForFile(targetPath)
      })
    // Typst 与 Markdown/TXT 共用源码、撤销历史与 Agent 选区/文本工具
    model.onSelectionChange = () => {
      if (latest.current.filePath !== model.filePath || latest.current.session !== session) return
      const target = model.selectionSnapshot()
      if (target) commitDocumentSelection(target, target.ranges.map((range) => range.text).join('\n'))
      else if (getStickyReaderSelection()?.filePath === model.filePath) clearReaderSelection()
    }
    return model
  }, [modelKey, options.session])
  if (model && kind === 'typst' && options.filePath && model.filePath !== options.filePath) {
    // Typst 模型跨路径复用（另存为/切换），旧路径上的建议不得落到新文件
    const stale = new Set(model.proposals.pending().map((item) => item.id))
    const target = model
    queueMicrotask(() => target.proposals.withdraw((item) => stale.has(item.id), '文档路径已变化'))
    model.filePath = options.filePath
  }
  // 文件关闭/切换 → 释放建议列表（StrictMode 重挂会取消释放）
  useEffect(() => (model ? registerLiveDocument(model) : undefined), [model])
  useEffect(() => { model?.sync(options.content) }, [model, options.content])
  useEffect(() => { model?.markSaved(options.savedContent, options.diskContent) }, [model, options.savedContent, options.diskContent])
  useEffect(() => {
    if (!model) return
    const filePath = model.filePath
    const disposeTools = registerDocumentTools({ filePath, kind: 'text', isDirty: model.isDirty,
      save: model.save, undo: model.undo, read: model.read, edit: model.edit, propose: model.propose })
    const disposeSelection = registerSelectionProvider({ filePath,
      getSelectionText: () => model.selection()?.ranges.map((range) => range.text).join('\n') ?? null,
      getSelectionTarget: model.selectionSnapshot })
    return () => { disposeSelection(); disposeTools() }
  }, [model, kind, options.filePath])
  return model
}
