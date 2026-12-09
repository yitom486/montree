import type { MontreeVirtualResource } from './montree-virtual-fs.js'

/**
 * 主进程能向渲染进程索取的内存快照。
 *
 * 虚拟文件资源都能当快照读；`search` 只走 MCP —— 它需要参数，
 * 没法表达成一个固定的 fs 路径。
 */
export type MontreeSnapshotResource =
  | MontreeVirtualResource
  | 'search'
  | 'selection'
  | 'chapter'
  | 'marks'
  | 'highlights'
  | 'create-bookmark'
  | 'create-note'
  | 'propose-note'
  | 'propose-mark'
  | 'suggest-chapters'
  | 'toc-draft-read'
  | 'toc-draft-write'
  | 'content-audit'
  | 'visual-context'
  | 'viewport-image'
  | 'table-read'
  | 'text-read'
  | 'text-edit'
  | 'text-propose'
  | 'present'
  | 'table-edit'
  | 'slide-read'
  | 'slide-edit'
  | 'docx-read'
  | 'docx-edit'
  | 'document-save'
  | 'document-undo'

export interface MontreeSnapshotArgs {
  query?: string
  /** content-audit：展示条数 1–10，缺省 10；marks：展示条数 1–100，缺省 40 */
  limit?: number
  /** marks / 正文续读：0 基偏移量 */
  offset?: number
  flatIndex?: number
  /** toc.json：按最大层级折叠（0 = 仅一级章，1 = 章+节） */
  maxLevel?: number
  /** toc.json：设为 true 返回未折叠的全量扁平条目（上限 600） */
  full?: boolean
  title?: string
  note?: string
  excerpt?: string
  kind?: 'highlight' | 'note' | 'auto'
  /** montree_list_marks：all | highlights | bookmarks */
  filter?: 'all' | 'highlights' | 'bookmarks'
  chapters?: Array<{
    flatIndex: number
    title: string
    reason: string
  }>
  marks?: Array<{
    excerpt: string
    note?: string
    flatIndex?: number
    kind?: 'highlight' | 'note' | 'auto'
  }>
  /** toc-draft-write：replace | upsert | delete */
  op?: string
  /** toc-draft 系列：目标书指纹（快照侧校验归属） */
  fingerprint?: string
  /** toc-draft-write replace：整单条目 */
  entries?: unknown
  /** toc-draft-write upsert：单条 */
  entry?: unknown
  /** toc-draft-write delete：按序号或标题 */
  index?: number
  [key: string]: unknown
}

/** 常规快照应在毫秒级返回 */
export const ACP_SNAPSHOT_TIMEOUT_MS = 5_000

/** 可能触发扫描 PDF 按需 OCR 的快照 */
export const ACP_SNAPSHOT_OCR_TIMEOUT_MS = 120_000

export function resolveSnapshotTimeoutMs(resource: MontreeSnapshotResource): number {
  switch (resource) {
    case 'visual-context':
    case 'viewport-image':
      return 15_000
    case 'viewport.txt':
    case 'chapter.txt':
    case 'chapter':
    case 'search':
      return ACP_SNAPSHOT_OCR_TIMEOUT_MS
    default:
      return ACP_SNAPSHOT_TIMEOUT_MS
  }
}

/** 主进程向渲染进程索取 Montree 内存快照 */
export interface AcpSnapshotRequestEvent {
  requestId: number
  /** 要哪一类快照（当前文档、目录等） */
  resource: MontreeSnapshotResource
  args?: MontreeSnapshotArgs
}

/** 用 ok 判别成功/失败，避免 content 与 message 同时可选对不齐 */
export type AcpSnapshotResponsePayload =
  | { requestId: number; ok: true; content: string }
  | { requestId: number; ok: false; message: string }
