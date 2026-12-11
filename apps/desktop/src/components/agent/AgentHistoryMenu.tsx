import { useCallback, useState } from 'react'
import { Archive, ArchiveRestore, Check, History, Pencil, Plus, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { acpApi } from '@/api/acp-api'
import { cn } from '@/lib/utils'
import { findMontreeAcpRuntime as findBuiltinAcpRuntime } from '@/lib/agent/acp-runtimes'
import {
  useAcpUiStore,
  selectThreadsForWorkspaceAndRuntime,
  threadAgentSessionForRuntime,
  type AcpChatThread,
} from '@/stores/acp-ui-store'
import { isOk } from '@montree/contracts'
import type { AcpSessionListItem } from '../../../contracts/acp'
import { useElicitationStore } from '@/stores/acp/elicitation-store'

function formatThreadTime(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) {
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  }
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

interface AgentHistoryMenuProps {
  workspaceRoot?: string
  disabled?: boolean
  onAfterSwitchThread?: () => void
}

export function AgentHistoryMenu({
  workspaceRoot,
  disabled,
  onAfterSwitchThread,
}: AgentHistoryMenuProps) {
  const threads = useAcpUiStore((s) => s.threads)
  const selectedRuntimeId = useAcpUiStore((s) => s.selectedRuntimeId)
  const activeThreadId = useAcpUiStore((s) => s.activeThreadId)
  const promptingByThread = useAcpUiStore((s) => s.promptingByThread)
  const pendingPermissionsByThread = useAcpUiStore((s) => s.pendingPermissionsByThread)
  const pendingElicitations = useElicitationStore((s) => s.pending)
  const status = useAcpUiStore((s) => s.status)
  const listSessionsSupported = useAcpUiStore((s) => s.listSessionsSupported)
  const deleteSessionSupported = useAcpUiStore((s) => s.deleteSessionSupported)
  const setSessionTitleSupported = useAcpUiStore((s) => s.setSessionTitleSupported)
  const archiveSessionSupported = useAcpUiStore((s) => s.archiveSessionSupported)
  const createThread = useAcpUiStore((s) => s.createThread)
  const switchThread = useAcpUiStore((s) => s.switchThread)
  const deleteThread = useAcpUiStore((s) => s.deleteThread)

  const [remoteSessions, setRemoteSessions] = useState<AcpSessionListItem[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [showArchivedRemote, setShowArchivedRemote] = useState(false)
  const [loadingRemote, setLoadingRemote] = useState(false)
  const [loadingMoreRemote, setLoadingMoreRemote] = useState(false)

  // 按 runtime 与工作区双维隔离：保证只列出当前工作区名下的对话历史
  const runtimeThreads = selectThreadsForWorkspaceAndRuntime(
    threads,
    workspaceRoot,
    selectedRuntimeId,
  )
  const runtimeName = findBuiltinAcpRuntime(selectedRuntimeId)?.name ?? selectedRuntimeId
  const folderName = workspaceRoot?.split(/[/\\]/).filter(Boolean).pop()

  const localSessionIds = new Set(
    runtimeThreads
      .map((t) => threadAgentSessionForRuntime(t, selectedRuntimeId))
      .filter((id): id is string => Boolean(id)),
  )
  const unlinkedRemoteSessions = remoteSessions.filter((s) => !localSessionIds.has(s.sessionId))

  const refreshRemoteSessions = useCallback(async (archivedOverride?: boolean) => {
    const archived = archivedOverride ?? showArchivedRemote
    if (status !== 'connected' || !listSessionsSupported || typeof acpApi.listSessions !== 'function') {
      setRemoteSessions([])
      setNextCursor(null)
      return
    }
    setLoadingRemote(true)
    try {
      const result = await acpApi.listSessions({
        cwd: workspaceRoot,
        ...(archiveSessionSupported && archived ? { archived: true } : {}),
      })
      if (isOk(result)) {
        setRemoteSessions(result.value.sessions)
        setNextCursor(result.value.nextCursor?.trim() || null)
      }
    } finally {
      setLoadingRemote(false)
    }
  }, [archiveSessionSupported, listSessionsSupported, showArchivedRemote, status, workspaceRoot])

  const loadMoreRemoteSessions = useCallback(async () => {
    if (
      !nextCursor ||
      loadingMoreRemote ||
      status !== 'connected' ||
      !listSessionsSupported ||
      typeof acpApi.listSessions !== 'function'
    ) {
      return
    }
    setLoadingMoreRemote(true)
    try {
      const result = await acpApi.listSessions({
        cwd: workspaceRoot,
        cursor: nextCursor,
        ...(archiveSessionSupported && showArchivedRemote ? { archived: true } : {}),
      })
      if (isOk(result)) {
        setRemoteSessions((prev) => {
          const seen = new Set(prev.map((item) => item.sessionId))
          const appended = result.value.sessions.filter((item) => !seen.has(item.sessionId))
          return [...prev, ...appended]
        })
        setNextCursor(result.value.nextCursor?.trim() || null)
      }
    } finally {
      setLoadingMoreRemote(false)
    }
  }, [archiveSessionSupported, listSessionsSupported, loadingMoreRemote, nextCursor, showArchivedRemote, status, workspaceRoot])

  const handleRenameThread = useCallback(
    async (thread: AcpChatThread, nextTitle: string) => {
      const trimmed = nextTitle.trim()
      if (!trimmed || trimmed === thread.title) return
      useAcpUiStore.setState((s) => ({
        threads: s.threads.map((t) => (t.id === thread.id ? { ...t, title: trimmed, updatedAt: Date.now() } : t)),
      }))
      const sid = threadAgentSessionForRuntime(thread, selectedRuntimeId)
      if (
        status === 'connected' &&
        setSessionTitleSupported &&
        sid &&
        typeof acpApi.setSessionTitle === 'function'
      ) {
        const res = await acpApi.setSessionTitle({ sessionId: sid, title: trimmed })
        if (isOk(res) && res.value.title && res.value.title !== trimmed) {
          useAcpUiStore.setState((s) => ({
            threads: s.threads.map((t) => (t.id === thread.id ? { ...t, title: res.value.title } : t)),
          }))
        }
      }
    },
    [selectedRuntimeId, setSessionTitleSupported, status],
  )

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) void refreshRemoteSessions()
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 rounded-lg"
          title="对话历史"
          disabled={disabled}
        >
          <History className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
          <span className="truncate">
            {folderName ? `${folderName} · ` : ''}{runtimeName} 对话历史
          </span>
          <span className="font-normal shrink-0">{runtimeThreads.length}</span>
        </DropdownMenuLabel>
        <DropdownMenuItem
          className="gap-2 text-xs"
          onSelect={(e) => {
            e.preventDefault()
            createThread(workspaceRoot)
            onAfterSwitchThread?.()
          }}
        >
          <Plus className="size-3.5" />
          新对话
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <div className="max-h-64 overflow-y-auto">
          {runtimeThreads.map((thread) => {
            const threadRunning = Boolean(promptingByThread[thread.id])
            const threadPendingApproval = Boolean(pendingPermissionsByThread[thread.id])
            const threadPendingElicitation = pendingElicitations.some((item) => item.threadId === thread.id)
            return (
              <ThreadRow
                key={thread.id}
                thread={thread}
                active={thread.id === activeThreadId}
                running={threadRunning}
                pendingApproval={threadPendingApproval}
                pendingElicitation={threadPendingElicitation}
                onSelect={() => {
                  switchThread(thread.id)
                  onAfterSwitchThread?.()
                }}
                onRename={(nextTitle) => void handleRenameThread(thread, nextTitle)}
                onDelete={() => {
                  if (threadRunning) return
                  const sid = threadAgentSessionForRuntime(thread, selectedRuntimeId)
                  deleteThread(thread.id)
                  if (
                    status === 'connected' &&
                    deleteSessionSupported &&
                    sid &&
                    typeof acpApi.deleteSession === 'function'
                  ) {
                    void acpApi.deleteSession({ sessionId: sid })
                  }
                }}
              />
            )
          })}
        </div>
        {status === 'connected' && listSessionsSupported && (loadingRemote || unlinkedRemoteSessions.length > 0 || (archiveSessionSupported && showArchivedRemote)) ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
              <span>{showArchivedRemote ? 'Agent 已归档会话' : 'Agent 远端会话'}</span>
              <div className="flex items-center gap-1.5">
                {loadingRemote ? <span className="font-normal">加载中…</span> : null}
                {archiveSessionSupported ? (
                  <button
                    type="button"
                    className="cursor-pointer rounded px-1 py-0.5 text-[10px] font-normal text-primary hover:bg-muted"
                    onClick={(e) => {
                      e.stopPropagation()
                      const next = !showArchivedRemote
                      setShowArchivedRemote(next)
                      void refreshRemoteSessions(next)
                    }}
                  >
                    {showArchivedRemote ? '看活跃' : '已归档'}
                  </button>
                ) : null}
              </div>
            </DropdownMenuLabel>
            <div className="max-h-36 overflow-y-auto">
              {unlinkedRemoteSessions.map((remote) => (
                <div key={remote.sessionId} className="group flex items-start gap-1 rounded-md px-1 py-0.5">
                  <button
                    type="button"
                    className="min-w-0 flex-1 rounded-md px-1.5 py-1 text-left disabled:opacity-50"
                    onClick={() => {
                      const threadId = createThread(workspaceRoot)
                      useAcpUiStore.setState((s) => ({
                        threads: s.threads.map((t) =>
                          t.id === threadId
                            ? {
                                ...t,
                                title: remote.title?.trim() || t.title,
                                agentSessionIds: {
                                  ...(t.agentSessionIds ?? {}),
                                  [selectedRuntimeId]: remote.sessionId,
                                },
                              }
                            : t,
                        ),
                      }))
                      onAfterSwitchThread?.()
                    }}
                  >
                    <div className="truncate text-xs font-medium">
                      {remote.title?.trim() || `会话 ${remote.sessionId.slice(0, 8)}…`}
                    </div>
                    <div className="truncate text-[10px] text-muted-foreground">
                      {remote.updatedAt ? formatThreadTime(Date.parse(remote.updatedAt) || Date.now()) : remote.sessionId.slice(0, 12)}
                    </div>
                  </button>
                  {archiveSessionSupported ? (
                    <button
                      type="button"
                      className="mt-1 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground group-hover:opacity-100"
                      title={showArchivedRemote || remote.archived ? '取消归档会话' : '归档会话'}
                      onClick={(e) => {
                        e.stopPropagation()
                        const op = showArchivedRemote || remote.archived ? acpApi.unarchiveSession : acpApi.archiveSession
                        void op?.({ sessionId: remote.sessionId }).then((res) => {
                          if (isOk(res)) {
                            setRemoteSessions((prev) => prev.filter((item) => item.sessionId !== remote.sessionId))
                          }
                        })
                      }}
                    >
                      {showArchivedRemote || remote.archived ? (
                        <ArchiveRestore className="size-3" />
                      ) : (
                        <Archive className="size-3" />
                      )}
                    </button>
                  ) : null}
                  {deleteSessionSupported ? (
                    <button
                      type="button"
                      className="mt-1 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100"
                      title="从 Agent 删除该会话"
                      onClick={(e) => {
                        e.stopPropagation()
                        void acpApi.deleteSession?.({ sessionId: remote.sessionId }).then((res) => {
                          if (isOk(res)) {
                            setRemoteSessions((prev) => prev.filter((item) => item.sessionId !== remote.sessionId))
                          }
                        })
                      }}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  ) : null}
                </div>
              ))}
              {nextCursor ? (
                <button
                  type="button"
                  disabled={loadingMoreRemote}
                  onClick={(e) => {
                    e.stopPropagation()
                    void loadMoreRemoteSessions()
                  }}
                  className="mt-1 w-full cursor-pointer rounded-md border border-border/50 px-2 py-1 text-center text-[11px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:opacity-50"
                >
                  {loadingMoreRemote ? '正在加载更多…' : '加载更多远端会话'}
                </button>
              ) : null}
            </div>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <p className="px-2 py-1.5 text-[10px] leading-relaxed text-muted-foreground">
          切换历史会自动连接并尝试恢复该对话的 Agent 会话；失败时仍可查看本地气泡。
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ThreadRow({
  thread,
  active,
  running,
  pendingApproval,
  pendingElicitation,
  onSelect,
  onRename,
  onDelete,
}: {
  thread: AcpChatThread
  active: boolean
  running: boolean
  pendingApproval: boolean
  pendingElicitation: boolean
  onSelect: () => void
  onRename: (title: string) => void
  onDelete: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [draftTitle, setDraftTitle] = useState(thread.title)
  const preview =
    thread.messages.find((m) => m.role === 'user')?.text.replace(/\s+/g, ' ').trim() ??
    '尚无消息'

  const commitRename = () => {
    const trimmed = draftTitle.trim()
    setEditing(false)
    if (trimmed && trimmed !== thread.title) onRename(trimmed)
  }

  return (
    <div
      className={cn(
        'group flex items-start gap-1 rounded-md px-1 py-0.5',
        active && 'bg-accent/60',
      )}
    >
      {editing ? (
        <div
          className="flex min-w-0 flex-1 items-center gap-1 px-1 py-1"
          onClick={(e) => e.stopPropagation()}
        >
          <input
            type="text"
            value={draftTitle}
            autoFocus
            maxLength={120}
            aria-label="重命名对话标题"
            className="h-6 min-w-0 flex-1 rounded border border-border bg-background px-1.5 text-xs outline-none focus:border-primary"
            onChange={(e) => setDraftTitle(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') commitRename()
              else if (e.key === 'Escape') {
                setDraftTitle(thread.title)
                setEditing(false)
              }
            }}
          />
          <button
            type="button"
            className="rounded p-1 text-emerald-600 hover:bg-muted"
            title="确认重命名"
            onClick={commitRename}
          >
            <Check className="size-3" />
          </button>
          <button
            type="button"
            className="rounded p-1 text-muted-foreground hover:bg-muted"
            title="取消重命名"
            onClick={() => {
              setDraftTitle(thread.title)
              setEditing(false)
            }}
          >
            <X className="size-3" />
          </button>
        </div>
      ) : (
        <>
          <button
            type="button"
            className="min-w-0 flex-1 rounded-md px-1.5 py-1.5 text-left"
            onClick={onSelect}
          >
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-medium">{thread.title}</span>
              {pendingApproval ? (
                <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[9px] font-medium text-amber-700 dark:text-amber-400">
                  待审批
                </span>
              ) : pendingElicitation ? (
                <span className="shrink-0 rounded bg-violet-500/15 px-1 py-0.5 text-[9px] font-medium text-violet-700 dark:text-violet-400">
                  待回答
                </span>
              ) : running ? (
                <span className="inline-flex shrink-0 items-center gap-1 rounded bg-sky-500/15 px-1 py-0.5 text-[9px] font-medium text-sky-700 dark:text-sky-400">
                  <span className="size-1.5 animate-pulse rounded-full bg-sky-500 motion-reduce:animate-none" />
                  运行中
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <span className="shrink-0">{formatThreadTime(thread.updatedAt)}</span>
              <span className="truncate opacity-80">{preview.slice(0, 40)}</span>
            </div>
          </button>
          <button
            type="button"
            className="mt-1 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground group-hover:opacity-100"
            title="重命名对话"
            onClick={(e) => {
              e.stopPropagation()
              setDraftTitle(thread.title)
              setEditing(true)
            }}
          >
            <Pencil className="size-3" />
          </button>
          <button
            type="button"
            disabled={running}
            className="mt-1 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100 disabled:pointer-events-none disabled:opacity-30"
            title={running ? '该对话正在运行中，请先停止后再删除' : '删除对话'}
            onClick={(e) => {
              e.stopPropagation()
              onDelete()
            }}
          >
            <Trash2 className="size-3" />
          </button>
        </>
      )}
    </div>
  )
}
