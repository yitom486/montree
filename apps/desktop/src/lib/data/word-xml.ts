import { strFromU8, strToU8 } from 'fflate'

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
export const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
export const XML = 'http://www.w3.org/XML/1998/namespace'
export const PKG_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
export const OFFICE_DOCUMENT_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument'

export type WordFiles = Record<string, Uint8Array>

export function normalizePartPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\//, '')
}

export function resolvePartPath(base: string, target: string): string {
  return new URL(target, `https://word.invalid/${base}`).pathname.slice(1)
}

export function parseXml(bytes: Uint8Array, label: string): Document {
  const doc = new DOMParser().parseFromString(strFromU8(bytes), 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error(`${label} 无法解析`)
  return doc
}

export function encodeXml(doc: Document): Uint8Array {
  const raw = new XMLSerializer().serializeToString(doc)
  const text = raw.startsWith('<?xml') ? raw : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${raw}`
  return strToU8(text)
}

export function findOfficeDocumentPath(files: WordFiles): string {
  const relsPath = Object.keys(files).find((path) => normalizePartPath(path).toLowerCase() === '_rels/.rels')
  if (!relsPath) throw new Error('Word 包缺少关系部件')
  const rels = parseXml(files[relsPath], 'Word 关系')
  const matches = Array.from(rels.getElementsByTagName('Relationship')).filter((node) => (node.getAttribute('Type') ?? '').endsWith('/officeDocument'))
  if (matches.length !== 1) throw new Error('Word 正文部件关系缺失')
  const target = matches[0].getAttribute('Target')
  if (!target) throw new Error('Word 正文部件关系缺失')
  return resolvePartPath('', target)
}
