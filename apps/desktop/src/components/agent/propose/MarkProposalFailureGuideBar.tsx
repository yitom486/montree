import { Button } from '@/components/ui/button'
import { isProposeMarkToolTitle } from '@/lib/agent/reader-chat'
import {
  classifyMarkProposalFailure,
  openChapterForMarkRecovery,
  promptSelectTextForMarkRecovery,
} from '@/lib/agent/mark-proposal-failure'
import type { AcpChatMessage } from '@/stores/acp-chat-types'

interface MarkProposalFailureGuideBarProps {
  message: AcpChatMessage
  navFlatIndex: number
}

/** 批注/章节划重点工具失败时的 Montree 专属恢复引导（打开该章 / 去划词）。 */
export function MarkProposalFailureGuideBar({
  message,
  navFlatIndex,
}: MarkProposalFailureGuideBarProps) {
  const failed = message.toolStatus === 'failed' || message.toolStatus === 'error'
  const proposeFailed =
    failed &&
    (isProposeMarkToolTitle(message.toolTitle) ||
      /propose.?mark|suggest.?chapters/i.test(message.toolTitle ?? ''))
  if (!proposeFailed) return null

  const detail = message.toolContentText || message.text
  const guide = classifyMarkProposalFailure(detail || message.toolTitle || '标记定位失败', navFlatIndex)
  if (!guide.canOpenChapter && !guide.canSelectText) return null

  return (
    <div className="flex flex-wrap gap-1.5 px-2.5 pb-2">
      {guide.canOpenChapter ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 px-2.5 text-[11px]"
          onClick={() => {
            void openChapterForMarkRecovery(guide.flatIndex)
          }}
        >
          打开该章
        </Button>
      ) : null}
      {guide.canSelectText ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2.5 text-[11px]"
          onClick={() => promptSelectTextForMarkRecovery()}
        >
          去划词
        </Button>
      ) : null}
    </div>
  )
}
