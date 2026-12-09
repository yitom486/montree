import { AlertCircle, Check, Info, Loader2, Target, X } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import { cn } from '@/lib/utils'

/**
 * 瞬态运行时状态条（目标 / 并行子代理进度 / 供应商配额或重试通知）：
 * 仅展示进程内实时状态，不写入持久化消息流；三项全空时返回 null（零占位）。
 */
export function AgentRuntimeStatusBar() {
  const { threadGoal, activeSubagents, providerNotice, dismissProviderNotice } = useAcpUiStore(
    useShallow((s) => ({
      threadGoal: s.threadGoal,
      activeSubagents: s.activeSubagents,
      providerNotice: s.providerNotice,
      dismissProviderNotice: s.dismissProviderNotice,
    })),
  )

  if (!threadGoal && activeSubagents.length === 0 && !providerNotice) {
    return null
  }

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

      {activeSubagents.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {activeSubagents.map((sub) => (
            <span
              key={sub.agentId}
              title={sub.error || sub.summary || sub.label || sub.agentId}
              className={cn(
                'inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px]',
                sub.state === 'failed'
                  ? 'border-destructive/40 bg-destructive/10 text-destructive'
                  : sub.state === 'running'
                    ? 'border-border/60 bg-background/80 text-foreground/85'
                    : 'border-border/40 bg-muted/40 text-muted-foreground',
              )}
            >
              {sub.state === 'running' ? (
                <Loader2 className="size-2.5 shrink-0 animate-spin text-primary motion-reduce:animate-none" />
              ) : sub.state === 'failed' ? (
                <AlertCircle className="size-2.5 shrink-0" />
              ) : (
                <Check className="size-2.5 shrink-0 text-emerald-500" />
              )}
              <span className="truncate font-medium">{sub.label ?? sub.agentId}</span>
              {sub.summary ? (
                <span className="max-w-36 truncate text-muted-foreground">· {sub.summary}</span>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}

      {providerNotice ? (
        <div
          role="status"
          className={cn(
            'flex items-start justify-between gap-2 rounded-md border px-2 py-1 text-[11px]',
            noticeIsAlert
              ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
              : 'border-sky-500/30 bg-sky-500/10 text-sky-900 dark:text-sky-200',
          )}
        >
          <div className="flex min-w-0 items-start gap-1.5">
            {noticeIsAlert ? (
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
            ) : (
              <Info className="mt-0.5 size-3.5 shrink-0" />
            )}
            <span className="min-w-0 break-words leading-snug">
              {providerNotice.message}
              {providerNotice.resetsAt ? (
                <span className="ml-1.5 opacity-80">（重置：{providerNotice.resetsAt}）</span>
              ) : null}
            </span>
          </div>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => dismissProviderNotice()}
            className="mt-0.5 shrink-0 rounded p-0.5 opacity-70 transition-opacity hover:opacity-100"
          >
            <X className="size-3" />
          </button>
        </div>
      ) : null}
    </div>
  )
}
