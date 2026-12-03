import type { AppError, DocumentKind, Result } from '@yitom/contracts'

/**
 * 主进程发给渲染端的合成 ACP 更新：一次 prompt 已终止。
 *
 * `session/prompt` 的响应仍然是首选收尾信号；这个事件用于兜底——即使 IPC
 * 响应在路由/会话代际检查中被丢弃，渲染端也能收到明确的回合结束标记并
 * 关闭「工作中」与停止按钮。
 */
export const MONTREE_PROMPT_COMPLETE_KIND = 'montree_prompt_complete'

export type MontreeMcpCodeMode = 'off' | 'read-only' | 'full'

export const DEFAULT_MONTREE_MCP_CODE_MODE: MontreeMcpCodeMode = 'read-only'

export function normalizeMontreeMcpCodeMode(raw: unknown): MontreeMcpCodeMode {
  if (raw === 'off' || raw === 'read-only' || raw === 'full') return raw
  return DEFAULT_MONTREE_MCP_CODE_MODE
}

/**
 * 当前窗口活动文档对应的 MCP 顶层写入工具裁剪档位：
 * - `all`：全量暴露（未指定或兼容旧调用方）
 * - `reader`：PDF / EPUB / MOBI / 网页阅读模式（隐藏编辑/保存/撤销类写入工具）
 * - `text`：Markdown / Typst / HTML / 纯文本（或尚未打开文档时的默认写作档位）
 * - `table`：XLSX / CSV / TSV 表格
 * - `pptx`：PPTX 演示文稿
 * - `docx`：DOCX Word 文档
 */
export type MontreeMcpDocumentProfile = 'all' | 'reader' | 'text' | 'table' | 'pptx' | 'docx'

export const DEFAULT_MONTREE_MCP_DOCUMENT_PROFILE: MontreeMcpDocumentProfile = 'all'

export function normalizeMontreeMcpDocumentProfile(raw: unknown): MontreeMcpDocumentProfile {
  if (raw === 'all' || raw === 'reader' || raw === 'text' || raw === 'table' || raw === 'pptx' || raw === 'docx') return raw
  return DEFAULT_MONTREE_MCP_DOCUMENT_PROFILE
}

export function resolveMontreeMcpDocumentProfile(kind: DocumentKind | null | undefined): MontreeMcpDocumentProfile {
  if (!kind) return 'text'
  if (kind === 'pptx') return 'pptx'
  if (kind === 'docx') return 'docx'
  if (kind === 'xlsx' || kind === 'csv' || kind === 'tsv') return 'table'
  if (kind === 'pdf' || kind === 'epub' || kind === 'mobi' || kind === 'web') {
    return 'reader'
  }
  return 'text'
}

export const ACP_V1_IPC = {
  getCapabilities: 'acp:v1:capabilities',
  logout: 'acp:v1:logout',
  setMode: 'acp:v1:set-mode',
  listSessions: 'acp:v1:list-sessions',
  deleteSession: 'acp:v1:delete-session',
  setAntigravityMcpWriteTrust: 'acp:v1:set-antigravity-mcp-write-trust',
  setMcpCodeMode: 'acp:v1:set-mcp-code-mode',
  setMcpDocumentProfile: 'acp:v1:set-mcp-document-profile',
  snapshotCancel: 'acp:v1:snapshot-cancel',
  snapshotProgress: 'acp:v1:snapshot-progress',
} as const

export interface AcpSnapshotCancelEvent {
  requestId: number
}

export interface AcpSnapshotProgressPayload {
  requestId: number
  progress: number
  total?: number
  message?: string
}

export interface AcpV1Capabilities {
  logout: boolean
  listSessions: boolean
  deleteSession: boolean
  closeSession: boolean
  setMode: boolean
}

export interface AcpSessionListItem {
  sessionId: string
  cwd: string
  title?: string | null
  updatedAt?: string | null
}

export interface AcpSessionPage {
  sessions: AcpSessionListItem[]
  nextCursor?: string | null
}

export interface AcpSessionModeItem {
  id: string
  name: string
  description?: string
}

export interface AcpSessionModesState {
  currentModeId?: string
  availableModes?: AcpSessionModeItem[]
}

export interface AcpAvailableCommandItem {
  name: string
  description: string
  input?: { hint: string } | null
}

export interface AcpV1API {
  getCapabilities: () => Promise<Result<AcpV1Capabilities, AppError>>
  logout: () => Promise<Result<void, AppError>>
  setSessionMode: (payload: { sessionId: string; modeId: string }) => Promise<Result<void, AppError>>
  listSessions: (payload?: { cwd?: string; cursor?: string }) => Promise<Result<AcpSessionPage, AppError>>
  deleteSession: (payload: { sessionId: string }) => Promise<Result<void, AppError>>
  setAntigravityMcpWriteTrust: (enabled: boolean) => Promise<Result<void, AppError>>
  setMcpCodeMode: (mode: MontreeMcpCodeMode) => Promise<Result<{ notified: number }, AppError>>
  setMcpDocumentProfile: (profile: MontreeMcpDocumentProfile) => Promise<Result<{ notified: number }, AppError>>
  onSnapshotCancel: (callback: (event: AcpSnapshotCancelEvent) => void) => () => void
  reportSnapshotProgress: (payload: AcpSnapshotProgressPayload) => void
}
