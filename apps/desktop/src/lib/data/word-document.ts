import { unzipSync, zipSync } from 'fflate'
import { applyWordTextEdits, listBodyParagraphs, parseWordTextEdits, readWordParagraphs, wDescendants } from './word-text-edit'
import { encodeXml, findOfficeDocumentPath, normalizePartPath, parseXml, resolvePartPath, type WordFiles } from './word-xml'

const HEADER_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header'
const FOOTER_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer'
const COMMENT_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments'

function partText(files: WordFiles, path: string | undefined): string | undefined {
  if (!path || !files[path]) return undefined
  const doc = parseXml(files[path], path)
  const text = wDescendants(doc, 't').map((node) => node.textContent ?? '').join('')
  return text
}

function relatedParts(files: WordFiles, documentPath: string, type: string): string[] {
  const relsPath = Object.keys(files).find((path) => normalizePartPath(path) === documentPath.replace(/([^/]+)$/, '_rels/$1.rels'))
  if (!relsPath) return []
  const rels = parseXml(files[relsPath], relsPath)
  return Array.from(rels.getElementsByTagName('Relationship')).flatMap((node) => {
    if (node.getAttribute('Type') !== type || node.getAttribute('TargetMode') === 'External') return []
    const target = node.getAttribute('Target')
    return target ? [resolvePartPath(documentPath, target)] : []
  })
}

export class WordDocument {
  private files: WordFiles
  private history: WordFiles[] = []
  private savedBytes: Uint8Array
  private serialized: { files: WordFiles; bytes: Uint8Array }
  private readonly original: { files: WordFiles; bytes: Uint8Array }
  revision = 0
  readonly documentPart: string
  constructor(readonly filePath: string, bytes: Uint8Array) {
    const unpacked = unzipSync(bytes)
    this.files = Object.fromEntries(Object.entries(unpacked).map(([path, data]) => [normalizePartPath(path), data]))
    this.documentPart = findOfficeDocumentPath(this.files)
    if (!this.files[this.documentPart]) throw new Error('Word 正文部件不存在')
    this.serialized = this.original = { files: this.files, bytes }
    this.savedBytes = bytes
  }
  get dirty(): boolean {
    const current = this.serialize()
    return current !== this.savedBytes && (current.length !== this.savedBytes.length || current.some((value, i) => value !== this.savedBytes[i]))
  }
  markSaved(bytes: Uint8Array): void { this.savedBytes = bytes }
  serialize(): Uint8Array {
    if (this.files === this.original.files) return this.original.bytes
    if (this.files === this.serialized.files) return this.serialized.bytes
    const bytes = zipSync(this.files, { level: 3, mtime: new Date('2000-01-01T00:00:00Z') })
    this.serialized = { files: this.files, bytes }
    return bytes
  }
  private documentXml(): Document { return parseXml(this.files[this.documentPart], 'Word 正文') }
  private snapshot() {
    const paragraphs = readWordParagraphs(this.documentXml())
    const headers = relatedParts(this.files, this.documentPart, HEADER_REL).map((path) => ({ path, text: partText(this.files, path) ?? '', editable: false }))
    const footers = relatedParts(this.files, this.documentPart, FOOTER_REL).map((path) => ({ path, text: partText(this.files, path) ?? '', editable: false }))
    const comments = relatedParts(this.files, this.documentPart, COMMENT_REL).map((path) => ({ path, text: partText(this.files, path) ?? '', editable: false }))
    return {
      documentPath: this.filePath,
      format: 'docx' as const,
      source: 'editor-buffer',
      offsetUnit: 'UTF-16',
      revision: this.revision,
      dirty: this.dirty,
      paragraphCount: paragraphs.length,
      paragraphs,
      readOnlyParts: { headers, footers, comments },
    }
  }
  read = (args: Record<string, unknown> = {}) => {
    for (const key of Object.keys(args)) if (!['documentPath', 'workspaceId', 'target', 'paragraphId'].includes(key)) throw new Error(`不支持的参数：${key}`)
    const state = this.snapshot()
    const target = args.target ?? 'document'
    if (target === 'metadata') {
      const { paragraphs: _paragraphs, ...metadata } = state
      return { ...metadata, target: 'metadata' as const, units: state.paragraphs.map((paragraph, index) => ({ id: paragraph.id, index, text: paragraph.text, runCount: paragraph.runs.length })) }
    }
    if (target === 'paragraph') {
      if (typeof args.paragraphId !== 'string') throw new Error('请提供 paragraphId')
      const paragraph = state.paragraphs.find((item) => item.id === args.paragraphId)
      if (!paragraph) throw new Error('段落不存在')
      return { ...state, target: 'paragraph' as const, paragraph }
    }
    if (target !== 'document') throw new Error('未知 Word 查询 target')
    return { ...state, target: 'document' as const }
  }
  edit = (args: Record<string, unknown>) => {
    if (args.revision !== this.revision) throw new Error('文档版本已变化，请重新读取')
    const xml = this.documentXml()
    const edits = parseWordTextEdits(args, listBodyParagraphs(xml))
    const changedCount = applyWordTextEdits(xml, edits)
    this.history.push(this.files)
    if (this.history.length > 30) this.history.shift()
    this.files = { ...this.files, [this.documentPart]: encodeXml(xml) }
    this.revision++
    return { ...this.read({ target: 'document' }), changedCount }
  }
  undo(): void {
    const files = this.history.pop()
    if (!files) throw new Error('没有可撤销的 Word 修改')
    this.files = files
    this.revision++
  }
}
