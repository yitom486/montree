import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { formatDisplayChatMessages } from '@/lib/agent/format-local-file-links'
import {
  ChatMessageList,
  InlineGenUiCard,
  currentRunStatus,
  type ChatCardHostBridge,
  type ChatMessageListHandle,
  type ChatScrollSnapshot,
  type GenerativeSubmitPayload,
  type InlineGenUiRenderProps,
} from '@yitom/chat-ui'
import { acpDevLog } from '@/lib/agent/acp-dev-log'
import { getOwnedCardInitialState, updateOwnedCardUiContext } from '@/lib/agent/chat-session-authority'
import {
  ChapterMarkPlanCard,
  type ChapterMarkPlanSelectPayload,
} from '@/components/agent/propose/ChapterMarkPlanCard'
import {
  ProposeMarkBlockList,
  ProposeMarkChatBlock,
  type ResolveMarkProposal,
} from '@/components/agent/propose/ProposeMarkChatBlock'
import { MarkProposalFailureGuideBar } from '@/components/agent/propose/MarkProposalFailureGuideBar'
import { MessageStepsBlock } from '@/components/agent/tools/MessageStepsBlock'
import { isPromotedReaderMessage } from '@/lib/agent/reader-chat'
import type { AcpChatMessage } from '@/stores/acp-chat-types'
import {
  useAcpActiveMessages,
  useAcpPendingPermission,
  useAcpUiStore,
} from '@/stores/acp-ui-store'
import { useReaderNavigationStore } from '@/stores/reader-navigation-store'
import { useEditorUiStore } from '@/stores/editor-ui-store'
import { openWebUrlInAppBrowser } from '@/stores/web-doc-store'
import { ToolBusinessResult } from '@/components/agent/tools/ToolBusinessResult'
import { GenUiPersistActions } from '@/components/agent/tools/GenUiPersistActions'
import { MONTREE_GEN_UI_HOST_CATALOG } from '@/components/agent/tools/montree-gen-ui-catalog'
import { MermaidBlock } from '@/components/markdown/MermaidBlock'
import { AgentPlanCard } from '@/components/agent/tools/AgentPlanCard'
import { AgentMark } from '@/components/agent/AgentMark'
import { AgentContextMenu } from '@/components/agent/chat/AgentContextMenu'
import { AgentElicitationPanel } from './AgentElicitationPanel'
import { toast } from 'sonner'
import { appApi } from '@/api/app-api'
import { adoptProposedMark, dismissProposedMark } from '@/lib/agent/context/propose-mark'
import { toastMarkProposalFailure } from '@/lib/agent/mark-proposal-failure'
import type { ProposedMark } from '@montree/annotations'
import { respondPermissionRequest } from '@/lib/agent/permission-respond'

/** 线程用量数字格式化（包内无现成工具，就地 `k` 缩写）：8281 → `8.3k` */
function formatUsageTokens(used: number): string {
  return used >= 1000 ? `${(used / 1000).toFixed(1)}k` : `${used}`
}

/** 用量后缀文案：`已用 8.3k tokens`，有思考或缓存命中 token 数再依次后缀（纯函数，单测锁定）。 */
export function formatUsageText(usage: {
  used: number
  thinkingTokens?: number | null
  cachedReadTokens?: number | null
}): string {
  const parts = [`已用 ${formatUsageTokens(usage.used)} tokens`]
  if (usage.thinkingTokens != null) {
    parts.push(`思考 ${formatUsageTokens(usage.thinkingTokens)}`)
  }
  if (usage.cachedReadTokens != null && usage.cachedReadTokens > 0) {
    parts.push(`缓存命中 ${formatUsageTokens(usage.cachedReadTokens)}`)
  }
  return parts.join(' · ')
}

interface AgentMessageListProps {
  bottomRef: RefObject<HTMLDivElement | null>
  messagesRef: RefObject<HTMLDivElement | null>
  authHint: string | null
  runtimeName?: string
  onChapterPlanSelect?: (payload: ChapterMarkPlanSelectPayload) => void
  onGenerativeSubmit?: (payload: GenerativeSubmitPayload) => void
  onEditMessage?: (text: string) => void
  onQuote?: (text: string) => void
}

/**
 * 消息列表宿主薄适配（C6）：只保留状态订阅与业务接线。
 * 通用列表编排（assistant-ui runtime/viewport、历史窗口与分页、时间线/气泡编排、
 * 贴底跟滚/上滑保持/滚动恢复、回到底部、运行状态行）由包 `ChatMessageList` 实现。
 * 宿主负责：包 feed 与宿主元数据订阅、滚动快照落盘、空态/usage 文案、
 * 业务槽位（ToolBusinessResult/AgentPlanCard）、权限执行、章节/批注/恢复/
 * 生成式/编辑/引用回调、右键外壳与外部 ref 契约。
 */
export const AgentMessageList = memo(function AgentMessageList(props: AgentMessageListProps) {
  const threadId = useAcpUiStore((s) => s.activeThreadId)
  return <ThreadMessageList key={threadId} {...props} />
})

const ThreadMessageList = memo(function ThreadMessageList({
  bottomRef,
  messagesRef,
  authHint,
  runtimeName,
  onChapterPlanSelect,
  onGenerativeSubmit,
  onEditMessage,
  onQuote,
}: AgentMessageListProps) {
  const messages = useAcpActiveMessages()
  const displayMessages = useMemo(() => formatDisplayChatMessages(messages), [messages])
  const pendingPermission = useAcpPendingPermission()
  const resolveMarkProposal = useAcpUiStore((s) => s.resolveMarkProposal)
  // 「采用并保存」：按提议摘录写库，note 为用户在卡片里改过的文本；成功后包内再落定 adopted
  const adoptMarkProposal = useCallback(async (proposal: ProposedMark, note: string) => {
    await adoptProposedMark({
      note,
      excerpt: proposal.excerpt,
      flatIndex: proposal.flatIndex,
      kind: proposal.kind,
      category: proposal.category,
      title: proposal.title,
    })
    toast.success(proposal.kind === 'highlight' || !note.trim() ? '已添加高亮' : '已保存批注')
  }, [])
  const linkModifierHeldRef = useRef(false)
  useEffect(() => {
    const container = messagesRef.current
    if (!container) return
    const captureClick = (event: MouseEvent) => {
      linkModifierHeldRef.current = event.ctrlKey || event.metaKey
    }
    container.addEventListener('click', captureClick, true)
    return () => container.removeEventListener('click', captureClick, true)
  }, [messagesRef])

  // 聊天正文链接：页内锚点（脚注回链）走默认；
  // http(s) 普通点击在 Montree 原网页模式打开，Ctrl/Cmd+点击交系统外部浏览器；
  // mailto 交系统邮件客户端；其他危险协议一律拦截不打开。
  const handleLinkClick = useCallback((href: string): boolean => {
    const openExternally = linkModifierHeldRef.current
    linkModifierHeldRef.current = false
    if (href.startsWith('#')) return false
    if (/^mailto:/i.test(href)) {
      void appApi.openExternal(href)
    } else if (/^https?:\/\//i.test(href)) {
      if (openExternally || !openWebUrlInAppBrowser(href)) {
        void appApi.openExternal(href)
      }
    } else {
      console.warn('[chat-link-blocked]', href)
    }
    return true
  }, [])
  const markProposalError = useCallback((cause: unknown, context: { flatIndex?: number }) => {
    toastMarkProposalFailure(cause, context)
  }, [])
  const prompting = useAcpUiStore((s) => s.prompting)
  const threadId = useAcpUiStore((s) => s.activeThreadId)
  const threadIdRef = useRef(threadId)
  threadIdRef.current = threadId
  const cardHostBridge = useMemo<ChatCardHostBridge>(
    () => ({
      onOpenLink: (url) => handleLinkClick(url),
      getInitialCardState: (cardId) => getOwnedCardInitialState(threadIdRef.current, cardId),
      onUpdateModelContext: (snapshot) => updateOwnedCardUiContext(threadIdRef.current, snapshot),
      onHostAction: async (action, payload, meta) => {
        if (action === 'copy' && typeof payload?.text === 'string') {
          try {
            await navigator.clipboard?.writeText(payload.text)
            toast.success('已复制')
          } catch {
            // 剪贴板写入受限时静默
          }
          return
        }
        if ((action === 'open-link' || action === 'openLink') && typeof payload?.url === 'string') {
          handleLinkClick(payload.url)
          return
        }
        if ((action === 'notify' || action === 'toast') && typeof payload?.message === 'string') {
          toast.message(payload.message.slice(0, 200))
          return
        }
        acpDevLog('card-host-action-unhandled', { action, cardId: meta.cardId, kind: meta.kind })
      },
    }),
    [handleLinkClick],
  )
  // 线程级用量（usage_update 落库）：存量引用，替换时才变，不抖动订阅
  const threadUsage = useAcpUiStore((s) => s.threads.find((t) => t.id === s.activeThreadId)?.usage)
  const navFlatIndex = useReaderNavigationStore((s) => s.nav.flatIndex)
  const theme = useEditorUiStore((s) => s.theme)
  const listHandle = useRef<ChatMessageListHandle>(null)

  // 运行相位由包 `currentRunStatus` 只读派生（与包内行显隐同源）；
  // 用量后缀只在 thinking/composing 相且 usage 存在时传，其他相不传（零视觉变化）。
  const runPhase = currentRunStatus(messages, pendingPermission != null, prompting).phase
  const usageText =
    threadUsage != null && (runPhase === 'thinking' || runPhase === 'composing')
      ? formatUsageText(threadUsage)
      : undefined

  // 滚动快照初值：挂载时按线程读一次（与旧实现一致，不订阅，避免自写高频重渲染）。
  // 恢复与窗口初值由包消费；变更经回调落盘，携带包绑定的线程 id。
  const [initialScroll] = useState(() => useAcpUiStore.getState().chatScrollByThread[threadId])
  const handleScrollSnapshot = useCallback((id: string, snapshot: ChatScrollSnapshot) => {
    useAcpUiStore.getState().setChatScroll(id, snapshot)
  }, [])

  const handleScrollToBottom = useCallback(() => {
    listHandle.current?.scrollToBottom()
  }, [])

  const handleResolvedProposal = useCallback<ResolveMarkProposal>(
    (proposalId, status) => {
      resolveMarkProposal(proposalId, status)
      if (status === 'adopted' || status === 'dismissed') dismissProposedMark()
    },
    [resolveMarkProposal],
  )

  const renderToolOverride = useCallback(
    (rawMessage: AcpChatMessage, { approvalSlot }: { approvalSlot: ReactNode }) => {
      if (!rawMessage.markProposal || rawMessage.markProposalStatus === 'dismissed') return null
      return (
        <>
          <ProposeMarkChatBlock
            proposal={rawMessage.markProposal}
            status={rawMessage.markProposalStatus ?? 'pending'}
            onResolved={(status) => handleResolvedProposal(rawMessage.markProposal!.id, status)}
            onAdopt={(note) => adoptMarkProposal(rawMessage.markProposal!, note)}
            onError={markProposalError}
          />
          {approvalSlot}
        </>
      )
    },
    [adoptMarkProposal, handleResolvedProposal, markProposalError],
  )

  const renderToolFailureGuide = useCallback(
    (rawMessage: AcpChatMessage) => (
      <MarkProposalFailureGuideBar message={rawMessage} navFlatIndex={navFlatIndex} />
    ),
    [navFlatIndex],
  )

  const renderInlineGenUi = useCallback(
    (props: InlineGenUiRenderProps) => (
      <InlineGenUiCard
        {...props}
        catalog={MONTREE_GEN_UI_HOST_CATALOG}
        renderHeaderActions={({ result, state }) => (
          <GenUiPersistActions result={result} state={state} />
        )}
      />
    ),
    [],
  )

  const renderMessageExtras = useCallback(
    (rawMessage: AcpChatMessage) => {
      const hasSteps = (rawMessage.steps?.length ?? 0) > 0
      const hasProposals = (rawMessage.markProposals?.length ?? 0) > 0
      const hasPlan = (rawMessage.chapterMarkPlan?.length ?? 0) > 0
      if (!hasSteps && !hasProposals && !hasPlan) return null
      return (
        <>
          {hasSteps ? <MessageStepsBlock steps={rawMessage.steps!} /> : null}
          {hasProposals ? (
            <ProposeMarkBlockList
              embedded
              proposals={rawMessage.markProposals!.map((row) => ({
                proposal: row.proposal,
                status: row.status,
              }))}
              onResolved={handleResolvedProposal}
              onAdopt={(proposalId, note) => {
                const row = rawMessage.markProposals!.find((item) => item.proposal.id === proposalId)
                return row ? adoptMarkProposal(row.proposal, note) : undefined
              }}
              onError={markProposalError}
            />
          ) : null}
          {hasPlan ? (
            <ChapterMarkPlanCard
              embedded
              entries={rawMessage.chapterMarkPlan!}
              onSelectChapter={onChapterPlanSelect}
            />
          ) : null}
        </>
      )
    },
    [adoptMarkProposal, handleResolvedProposal, markProposalError, onChapterPlanSelect],
  )

  return (
    <>
    <AgentContextMenu selectionRoot={messagesRef} onQuote={onQuote} getMessage={(id) => messages.find((message) => message.id === id)} onScrollToBottom={handleScrollToBottom}>
      <ChatMessageList
        ref={listHandle}
        messages={displayMessages}
        threadId={threadId}
        prompting={prompting}
        pendingPermission={pendingPermission}
        usageText={usageText}
        initialScroll={initialScroll}
        onScrollSnapshot={handleScrollSnapshot}
        contentRef={messagesRef}
        bottomRef={bottomRef}
        emptyState={
          <div className="rounded-2xl border border-dashed border-border/60 bg-muted/20 px-3 py-4 text-center">
            <AgentMark className="mx-auto mb-2 size-6 text-muted-foreground/60" />
            <p className="text-xs font-medium text-foreground/80">
              开始与 {runtimeName ?? 'Agent'} 对话
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
              点击右上角连接。复用本机 Codex 登录或环境变量中的 API Key。
            </p>
            {authHint ? (
              <p
                className={
                  authHint.startsWith('已检测')
                    ? 'mt-2 rounded-md px-2 py-1.5 text-[10px] leading-relaxed bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                    : 'mt-2 rounded-md px-2 py-1.5 text-[10px] leading-relaxed bg-amber-500/10 text-amber-700 dark:text-amber-400'
                }
              >
                {authHint}
              </p>
            ) : null}
          </div>
        }
        onLinkClick={handleLinkClick}
        onPermissionRespond={(optionId) => {
          if (pendingPermission) respondPermissionRequest(pendingPermission, optionId)
        }}
        isPromotedMessage={isPromotedReaderMessage}
        renderToolOverride={renderToolOverride}
        renderToolFailureGuide={renderToolFailureGuide}
        renderMessageExtras={renderMessageExtras}
        renderBusinessResult={(message, opts) => (
          <ToolBusinessResult
            message={message}
            threadId={opts.threadId}
            prompting={opts.prompting}
            onGenerativeSubmit={opts.onGenerativeSubmit}
            compactResults={opts.compactResults}
          />
        )}
        renderMermaid={(source) => <MermaidBlock source={source} />}
        renderInlineGenUi={renderInlineGenUi}
        renderPlanCard={(message) => <AgentPlanCard message={message} />}
        cardHostBridge={cardHostBridge}
        onGenerativeSubmit={onGenerativeSubmit}
        onEditMessage={onEditMessage}
        theme={theme}
      />
    </AgentContextMenu>
    <AgentElicitationPanel />
    </>
  )
})

