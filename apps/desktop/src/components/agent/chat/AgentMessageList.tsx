import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { QueryClientContext } from '@tanstack/react-query'
import { formatDisplayChatMessages } from '@/lib/agent/format-local-file-links'
import {
  ChatMessageList,
  currentRunStatus,
  type ChatCardHostBridge,
  type ChatMessageListHandle,
  type ChatPlanStepAction,
  type ChatScrollSnapshot,
  type GenerativeSubmitPayload,
  type InlineGenUiRenderProps,
} from '@yitom/chat-ui'
import type { AcpPlanEntry } from '@yitom/chat-core'
import { createMontreeCardHostBridge } from '@/lib/agent/card-host-bridge'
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
  useAcpPendingPermissionQueue,
  useAcpUiStore,
} from '@/stores/acp-ui-store'
import { useGenUiCanvasStore } from '@/stores/gen-ui-canvas-store'
import { requestOpenWorkspaceLocation } from '@/lib/agent/agent-host-bus'
import { AgentEmbeddedTerminal } from '@/components/agent/tools/AgentEmbeddedTerminal'
import { useReaderNavigationStore } from '@/stores/reader-navigation-store'
import { useEditorUiStore } from '@/stores/editor-ui-store'
import { openWebUrlInAppBrowser } from '@/stores/web-doc-store'
import { ToolBusinessResult } from '@/components/agent/tools/ToolBusinessResult'
import { MontreeInlineGenUiCard } from '@/components/agent/tools/MontreeInlineGenUiCard'
import { MermaidBlock } from '@/components/markdown/MermaidBlock'
import { AgentMark } from '@/components/agent/AgentMark'
import { AgentContextMenu } from '@/components/agent/chat/AgentContextMenu'
import { AgentElicitationPanel } from './AgentElicitationPanel'
import { toast } from 'sonner'
import { appApi } from '@/api/app-api'
import { queryKeys } from '@/api/query-keys'
import { adoptProposedMark, dismissProposedMark } from '@/lib/agent/context/propose-mark'
import { toastMarkProposalFailure } from '@/lib/agent/mark-proposal-failure'
import type { ProposedMark } from '@montree/annotations'
import { respondPermissionRequest } from '@/lib/agent/permission-respond'

/** 线程用量数字格式化（`k` / `M` 缩写）：8281 → `8.3k`，1048576 → `1.05M` */
function formatUsageTokens(used: number): string {
  if (used >= 1_000_000) {
    const m = used / 1_000_000
    return `${Number(m.toFixed(m >= 10 ? 1 : 2))}M`
  }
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

/**
 * 识别已被后续步骤、助手回复或新一轮对话覆盖的失败工具消息 ID：
 * 这类过程级调用错误不再作为独立大红卡长期挂在主时间线上抢占视觉（工作记录副标题仍保留真实失败计数），
 * 仅保留当前仍待审批、含未处理批注提议、或仍处于最新阻塞末端的失败工具卡。
 */
export function collectSupersededFailedToolIds(
  messages: readonly AcpChatMessage[],
  pendingToolCallId?: string | null,
): Set<string> {
  const supersededIds = new Set<string>()
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!
    if (msg.role !== 'tool' || msg.toolStatus !== 'failed') continue
    if (pendingToolCallId && msg.toolCallId === pendingToolCallId) continue
    if (msg.markProposal && msg.markProposalStatus !== 'dismissed') continue
    const hasLaterProgress = messages.slice(i + 1).some(
      (later) =>
        later.role === 'user' ||
        later.role === 'tool' ||
        (later.role === 'agent' && later.text.trim().length > 0),
    )
    if (hasLaterProgress) {
      supersededIds.add(msg.id)
    }
  }
  return supersededIds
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
  onPlanStepAction?: (action: ChatPlanStepAction, entry: AcpPlanEntry, index: number) => void
  onOpenSubagentSession?: (sessionId: string) => void
  onForkMessage?: (message: AcpChatMessage) => void
  onRewindMessage?: (message: AcpChatMessage) => void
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
  onPlanStepAction,
  onOpenSubagentSession,
  onForkMessage,
  onRewindMessage,
}: AgentMessageListProps) {
  const messages = useAcpActiveMessages()
  const displayMessages = useMemo(() => formatDisplayChatMessages(messages), [messages])
  const pendingPermission = useAcpPendingPermission()
  const supersededFailedToolIds = useMemo(
    () => collectSupersededFailedToolIds(displayMessages, pendingPermission?.toolCallId ?? null),
    [displayMessages, pendingPermission?.toolCallId],
  )
  const permissionQueueState = useAcpPendingPermissionQueue()
  const selectedRuntimeId = useAcpUiStore((s) => s.selectedRuntimeId)
  const stepPendingPermission = useAcpUiStore((s) => s.stepPendingPermission)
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
  const queryClient = useContext(QueryClientContext)
  const prompting = useAcpUiStore((s) => s.prompting)
  const threadId = useAcpUiStore((s) => s.activeThreadId)
  const threadIdRef = useRef(threadId)
  threadIdRef.current = threadId
  const cardHostBridge = useMemo<ChatCardHostBridge>(
    () =>
      createMontreeCardHostBridge({
        getThreadId: () => threadIdRef.current,
        onOpenLink: handleLinkClick,
        invalidateReadingMarks: (filePath) =>
          queryClient?.invalidateQueries({ queryKey: queryKeys.readingMarks(filePath) }),
      }),
    [handleLinkClick, queryClient],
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
      if (supersededFailedToolIds.has(rawMessage.id)) {
        return <></>
      }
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
    [adoptMarkProposal, handleResolvedProposal, markProposalError, supersededFailedToolIds],
  )

  const renderToolFailureGuide = useCallback(
    (rawMessage: AcpChatMessage) => (
      <MarkProposalFailureGuideBar message={rawMessage} navFlatIndex={navFlatIndex} />
    ),
    [navFlatIndex],
  )

  const isPromotedMessage = useCallback(
    (msg: AcpChatMessage, allMessages: AcpChatMessage[]) =>
      isPromotedReaderMessage(msg, allMessages) ||
      (msg.role === 'plan' && Boolean(msg.planMarkdown?.trim())) ||
      (msg.role === 'tool' && (msg.toolTerminalIds?.length ?? 0) > 0),
    [],
  )

  const renderInlineGenUi = useCallback(
    (props: InlineGenUiRenderProps) => <MontreeInlineGenUiCard {...props} />,
    [],
  )

  const handleOpenLocation = useCallback((location: { path: string; line?: number }) => {
    if (!requestOpenWorkspaceLocation(location)) {
      toast.message(`无法定位文件：${location.path}`)
    }
  }, [])

  const renderEmbeddedTerminal = useCallback(
    (terminalId: string, toolMessage: AcpChatMessage) => (
      <AgentEmbeddedTerminal
        terminalId={terminalId}
        runtimeId={selectedRuntimeId}
        running={toolMessage.toolStatus === 'in_progress' || toolMessage.toolStatus === 'pending'}
      />
    ),
    [selectedRuntimeId],
  )

  const scrollToMessageId = useCallback(
    (messageId: string) => {
      const root = messagesRef.current
      if (!root) return
      const target = root.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`)
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    },
    [messagesRef],
  )

  const handlePlanSelectTool = useCallback(
    (toolMessage: AcpChatMessage) => {
      const root = messagesRef.current
      if (!root) return
      const direct = root.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(toolMessage.id)}"]`)
      if (direct) {
        direct.scrollIntoView({ behavior: 'smooth', block: 'center' })
        return
      }
      // 工具被折叠在工作记录（work-log）内时，自动展开对应工作记录并定位。
      const activities = Array.from(root.querySelectorAll<HTMLElement>('[data-acp-probe="activity"]'))
      const targetActivity = activities[activities.length - 1]
      if (targetActivity) {
        const toggle = targetActivity.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')
        toggle?.click()
        targetActivity.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    },
    [messagesRef],
  )

  const handlePlanSelectArtifact = useCallback(
    (artifactMessage: AcpChatMessage) => {
      if (artifactMessage.presentResult?.kind === 'gen-ui') {
        useGenUiCanvasStore.getState().openCard({
          cardId: artifactMessage.presentResult.id,
          result: artifactMessage.presentResult,
          threadId: threadIdRef.current,
        })
        return
      }
      scrollToMessageId(artifactMessage.id)
    },
    [scrollToMessageId],
  )

  const permissionQueue = useMemo(
    () =>
      permissionQueueState.total > 1
        ? {
            index: permissionQueueState.index,
            total: permissionQueueState.total,
            onPrev: () => stepPendingPermission(-1, threadIdRef.current),
            onNext: () => stepPendingPermission(1, threadIdRef.current),
          }
        : undefined,
    [permissionQueueState.index, permissionQueueState.total, stepPendingPermission],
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
        isPromotedMessage={isPromotedMessage}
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
        renderMermaid={(source) => (
          <MermaidBlock
            source={source}
            showToolbar={false}
            className="my-0 rounded-none border-0 bg-transparent shadow-none"
          />
        )}
        renderInlineGenUi={renderInlineGenUi}
        promotePlan
        onPlanStepAction={onPlanStepAction}
        onPlanSelectTool={handlePlanSelectTool}
        onPlanSelectArtifact={handlePlanSelectArtifact}
        onOpenLocation={handleOpenLocation}
        renderEmbeddedTerminal={renderEmbeddedTerminal}
        onOpenSubagentSession={onOpenSubagentSession}
        permissionQueue={permissionQueue}
        cardHostBridge={cardHostBridge}
        onGenerativeSubmit={onGenerativeSubmit}
        onEditMessage={onEditMessage}
        onForkMessage={onForkMessage}
        onRewindMessage={onRewindMessage}
        theme={theme}
      />
    </AgentContextMenu>
    <AgentElicitationPanel />
    </>
  )
})

