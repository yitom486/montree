import { AlertCircle, Archive, Check, Info, Loader2, ShieldAlert, Target, X } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import { cn } from '@/lib/utils'

export interface AgentRuntimeStatusBarProps {
  onOpenSubagentSession?: (sessionId: string, label?: string) => void
  onContinueTurn?: () => void
}

/**
 * 瞬态运行时状态条（目标 / 上下文压缩进度 / 并行子代理进度 / 供应商配额或协议通知）：
 * 仅展示进程内实时状态，不写入持久化消息流；全空时返回 null（零占位）。
 */
export function AgentRuntimeStatusBar({
  onOpenSubagentSession,
  onContinueTurn,
}: AgentRuntimeStatusBarProps) {
  const {
    threadGoal,
    compactionState,
    activeSubagents,
    providerNotice,
    dismissProviderNotice,
    setCompactionState,
  } = useAcpUiStore(
    useShallow((s) => ({
      threadGoal: s.threadGoal,
      compactionState: s.compactionState,
      activeSubagents: s.activeSubagents,
      providerNotice: s.providerNotice,
      dismissProviderNotice: s.dismissProviderNotice,
      setCompactionState: s.setCompactionState,
    })),
  )

  if (!threadGoal && !compactionState && activeSubagents.length === 0 && !providerNotice) {
    return null
  }

  const noticeIsError = providerNotice?.kind === 'error'
  const noticeIsAlert =
    providerNotice?.kind === 'quota' ||
    providerNotice?.kind === 'retry' ||
    providerNotice?.kind === 'warning'

  return (
    <div
      data-slot="agent-runtime-status-bar"
      className="flex shrink-0 flex-col gap-1.5 border-b border-border/40 bg-muted/20 px-3 py-1.5"
    >
      {threadGoal ? (
        <div
          className="flex items-center gap-1.5 text-[11px] text-muted-foreground"
          title={threadGoal}
        >
          <Target className="size-3 shrink-0 text-primary/80" />
          <span className="truncate font-medium text-foreground/85">目标：{threadGoal}</span>
        </div>
      ) : null}

      {compactionState ? (
        <div
          role="status"
          data-testid="agent-compaction-status"
          className={cn(
            'flex items-start justify-between gap-2 rounded-md border px-2 py-1 text-[11px]',
            compactionState.status === 'failed'
              ? 'border-destructive/40 bg-destructive/10 text-destructive'
              : compactionState.status === 'completed'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                : 'border-sky-500/30 bg-sky-500/10 text-sky-900 dark:text-sky-200',
          )}
        >
          <div className="flex min-w-0 flex-1 items-start gap-1.5">
            {compactionState.status === 'in_progress' ? (
              <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
            ) : compactionState.status === 'failed' ? (
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
            ) : (
              <Archive className="mt-0.5 size-3.5 shrink-0" />
            )}
            <div className="min-w-0 flex-1">
              <div className="font-medium leading-snug">
                {compactionState.status === 'in_progress'
                  ? '正在压缩上下文…'
                  : compactionState.status === 'completed'
                    ? '上下文压缩完成'
                    : compactionState.status === 'failed'
                      ? `上下文压缩失败${compactionState.error ? `：${compactionState.error}` : ''}`
                      : '上下文压缩已取消'}
              </div>
              {compactionState.summaryText ? (
                <p className="mt-0.5 line-clamp-2 text-[10.5px] opacity-85 break-words">
                  {compactionState.summaryText}
                </p>
              ) : null}
            </div>
          </div>
          {compactionState.status !== 'in_progress' ? (
            <button
              type="button"
              aria-label="关闭压缩状态"
              onClick={() => setCompactionState(null)}
              className="mt-0.5 shrink-0 rounded p-0.5 opacity-70 transition-opacity hover:opacity-100"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </div>
      ) : null}

      {activeSubagents.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {activeSubagents.map((sub) => {
            const clickable = Boolean(sub.sessionId && onOpenSubagentSession)
            const content = (
              <>
                {sub.state === 'running' ? (
                  <Loader2 className="size-2.5 shrink-0 animate-spin text-primary motion-reduce:animate-none" />
                ) : sub.state === 'requires_action' ? (
                  <ShieldAlert className="size-2.5 shrink-0 text-amber-600 dark:text-amber-400" />
                ) : sub.state === 'failed' ? (
                  <AlertCircle className="size-2.5 shrink-0" />
                ) : (
                  <Check className="size-2.5 shrink-0 text-emerald-500" />
                )}
                <span className="truncate font-medium">{sub.label ?? sub.agentId}</span>
                {sub.state === 'requires_action' ? (
                  <span className="shrink-0 text-[9.5px] font-medium text-amber-700 dark:text-amber-300">
                    待处理
                  </span>
                ) : null}
                {sub.summary ? (
                  <span className="max-w-36 truncate text-muted-foreground">· {sub.summary}</span>
                ) : null}
              </>
            )
            const cls = cn(
              'inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px]',
              sub.state === 'failed'
                ? 'border-destructive/40 bg-destructive/10 text-destructive'
                : sub.state === 'requires_action'
                  ? 'border-amber-500/45 bg-amber-500/12 text-amber-800 dark:text-amber-200'
                  : sub.state === 'running'
                    ? 'border-border/60 bg-background/80 text-foreground/85'
                    : 'border-border/40 bg-muted/40 text-muted-foreground',
              clickable && 'cursor-pointer transition-colors hover:border-primary/50 hover:text-primary',
            )
            return clickable ? (
              <button
                key={sub.agentId}
                type="button"
                title={`点击查看子代理会话：${sub.error || sub.summary || sub.label || sub.sessionId}`}
                onClick={() => onOpenSubagentSession?.(sub.sessionId!, sub.label)}
                className={cls}
              >
                {content}
              </button>
            ) : (
              <span
                key={sub.agentId}
                title={sub.error || sub.summary || sub.label || sub.agentId}
                className={cls}
              >
                {content}
              </span>
            )
          })}
        </div>
      ) : null}

      {providerNotice ? (
        <div
          role="status"
          className={cn(
            'flex items-start justify-between gap-2 rounded-md border px-2 py-1 text-[11px]',
            noticeIsError
              ? 'border-destructive/40 bg-destructive/10 text-destructive'
              : noticeIsAlert
                ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                : 'border-sky-500/30 bg-sky-500/10 text-sky-900 dark:text-sky-200',
          )}
        >
          <div className="flex min-w-0 flex-1 items-start gap-1.5">
            {noticeIsError || noticeIsAlert ? (
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
            ) : (
              <Info className="mt-0.5 size-3.5 shrink-0" />
            )}
            <span className="min-w-0 flex-1 break-words leading-snug">
              {providerNotice.message}
              {providerNotice.resetsAt ? (
                <span className="ml-1.5 opacity-80">（重置：{providerNotice.resetsAt}）</span>
              ) : null}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {providerNotice.action?.kind === 'continue' && onContinueTurn ? (
              <button
                type="button"
                onClick={() => {
                  dismissProviderNotice()
                  onContinueTurn()
                }}
                className="cursor-pointer rounded bg-primary/15 px-1.5 py-0.5 text-[10.5px] font-medium text-primary transition-colors hover:bg-primary/25"
              >
                {providerNotice.action.label}
              </button>
            ) : null}
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => dismissProviderNotice()}
              className="mt-0.5 shrink-0 rounded p-0.5 opacity-70 transition-opacity hover:opacity-100"
            >
              <X className="size-3" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
