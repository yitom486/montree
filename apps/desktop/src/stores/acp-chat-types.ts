import type { ChatMessage } from '@yitom/chat-core'
import type { ChapterMarkPlanEntry, MarkProposalStatus, ProposedMark } from '@montree/annotations'

export type {
  ChatRole as AcpChatRole,
  ChatToolDiff as AcpToolDiff,
  ChatToolLocation as AcpToolLocation,
  AcpPlanEntry,
  AcpMessageAttachment,
  DiffLineKind,
  DiffLine,
} from '@yitom/chat-core'

export {
  extractTextFromContent,
  parseToolDiffs,
  toolUpdateContentText,
  flattenToolContent,
  parseToolLocations,
  isToolActiveStatus,
  formatDuration,
  buildSimpleDiffLines,
} from '@yitom/chat-core'

/** Montree 专属对话消息扩展：在通用 ChatMessage 之上附加阅读器批注与交互步骤字段。 */
export interface AcpChatMessage extends ChatMessage {
  /** montree_propose_* 工具结果（promote 前） */
  markProposal?: ProposedMark
  markProposalStatus?: MarkProposalStatus
  /** promote 后挂在 Agent 回复下方的内嵌提议 */
  markProposals?: Array<{
    proposal: ProposedMark
    status: MarkProposalStatus
    toolCallId?: string
  }>
  /** montree_suggest_chapters 章级建议（promote 前在 tool，promote 后在 agent） */
  chapterMarkPlan?: ChapterMarkPlanEntry[]
  /** 交互经纬流转分步卡片（带对应章句穿透定位） */
  steps?: Array<{
    num: number
    title: string
    desc: string
    anchorId?: string
  }>
}
