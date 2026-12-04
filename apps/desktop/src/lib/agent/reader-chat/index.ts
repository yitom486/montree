import { isToolActiveStatus, type ChatMessage } from '@yitom/chat-core'
import type { AcpChatMessage } from '@/stores/acp-chat-types'
import { enrichToolMessageWithChapterPlan } from './parse-chapter-mark-plan'
import { enrichToolMessageWithMarkProposal } from './parse-mark-proposal'
import { isChapterPlanPromotedToAgent, promoteChapterMarkPlansToLastAgent } from './chapter-mark-plans'
import { isProposalPromotedToAgent, promoteMarkProposalsToLastAgent, type ChatMarkProposal } from './mark-promotion'

export * from './parse-mark-proposal'
export * from './parse-chapter-mark-plan'
export * from './chapter-mark-plans'
export * from './mark-promotion'

/** Montree 阅读器工具消息 enrich：批注提议 + 章级划重点计划。 */
export function enrichReaderToolMessage(message: ChatMessage): AcpChatMessage {
  const withProposal = enrichToolMessageWithMarkProposal(message as AcpChatMessage, isToolActiveStatus)
  return enrichToolMessageWithChapterPlan(withProposal, isToolActiveStatus)
}

/** Montree 回合收尾扩展：将批注提议与章级建议提升到最近一条 Agent 回复。 */
export function finalizeReaderMessages(
  messages: ChatMessage[],
  meta?: Record<string, unknown>,
): AcpChatMessage[] {
  const proposalFallback = (meta?.proposalFallback as ChatMarkProposal | null | undefined) ?? null
  return promoteChapterMarkPlansToLastAgent(
    promoteMarkProposalsToLastAgent(messages as AcpChatMessage[], proposalFallback),
  )
}

/** Montree 时间线提升判定：未合入回复气泡的批注提议或章级建议保持主时间线单条展示。 */
export function isPromotedReaderMessage(msg: ChatMessage, allMessages: ChatMessage[]): boolean {
  const m = msg as AcpChatMessage
  const all = allMessages as AcpChatMessage[]
  if (m.role !== 'tool') return false
  if (m.markProposal) {
    return !isProposalPromotedToAgent(all, m.markProposal.id)
  }
  if (m.markProposals?.length) {
    return !m.markProposals.every((row) => isProposalPromotedToAgent(all, row.proposal.id))
  }
  if (m.chapterMarkPlan?.length) {
    return !m.chapterMarkPlan.every((row) => isChapterPlanPromotedToAgent(all, row.id))
  }
  return false
}
