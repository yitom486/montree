import type { AcpAgentQuota } from '@yitom/acp-client'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import {
  formatQuotaCreditsPill,
  formatQuotaResetText,
  formatQuotaWindowTitle,
  resolveQuotaBadgeSummary,
} from '@/lib/agent/agent-quota-format'
import { cn } from '@/lib/utils'

export interface AgentQuotaBadgeProps {
  quota: AcpAgentQuota | null | undefined
  refreshing?: boolean
  onRefresh: () => void
}

/**
 * 聊天顶栏紧凑配额徽章（全运行时通用）：
 * - 常驻显示最早到期（或当前最紧迫）的一个窗口，例如 `5h 82%` / `周 8%` / `¥18.5`；
 * - 悬停（HoverCard）展开 5 小时、周额度与其余窗口的完整余量和精确重置时间；
 * - 点击可直接手动刷新配额。
 */
export function AgentQuotaBadge({
  quota,
  refreshing = false,
  onRefresh,
}: AgentQuotaBadgeProps) {
  const summary = resolveQuotaBadgeSummary(quota)
  if (!quota || !summary) return null

  const pillColorClass =
    summary.severity === 'critical'
      ? 'bg-destructive/15 text-destructive hover:bg-destructive/25'
      : summary.severity === 'warning'
        ? 'bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:text-amber-400'
        : 'bg-muted/80 text-muted-foreground hover:bg-muted hover:text-foreground'

  return (
    <HoverCard openDelay={160} closeDelay={120}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            onRefresh()
          }}
          aria-label={summary.isAlert ? '配额告警' : `配额状态：${summary.pillText}`}
          className={cn(
            'inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-full px-1.5 text-[10px] font-medium tabular-nums transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-ring',
            pillColorClass,
          )}
        >
          {summary.isAlert ? <AlertTriangle className="size-2.5 shrink-0" /> : null}
          <span className="truncate">{summary.pillText}</span>
        </button>
      </HoverCardTrigger>
      <HoverCardContent align="end" className="w-64 p-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">
              {quota.account?.plan || quota.account?.email || '使用额度与配额'}
            </p>
            {quota.account?.plan && quota.account?.email ? (
              <p className="truncate text-[10px] text-muted-foreground">{quota.account.email}</p>
            ) : null}
          </div>
          <button
            type="button"
            disabled={refreshing}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              onRefresh()
            }}
            title="刷新配额状态"
            aria-label="悬浮卡刷新配额"
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
          </button>
        </div>

        {summary.windows.length > 0 ? (
          <div className="mt-2.5 space-y-2.5">
            {(() => {
              const distinctGroups = new Set(
                summary.windows.map((w) => w.group?.trim()).filter(Boolean),
              )
              const showGroupHeaders = distinctGroups.size > 1
              return summary.windows.map((win, index) => {
                const prevGroup = index > 0 ? summary.windows[index - 1]?.group?.trim() : undefined
                const currGroup = win.group?.trim()
                const renderGroupHeader = showGroupHeaders && Boolean(currGroup) && currGroup !== prevGroup
                const pct = Math.max(0, Math.min(100, Math.round(win.percentLeft)))
                const resetText = formatQuotaResetText(win.resetsAt)
                const barColor =
                  pct <= 5
                    ? 'bg-destructive'
                    : pct <= 20
                      ? 'bg-amber-500'
                      : 'bg-primary'
                return (
                  <div key={`${currGroup ?? ''}-${win.label}-${index}`} className="space-y-1">
                    {renderGroupHeader ? (
                      <p className="pt-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground/80">
                        {currGroup}
                      </p>
                    ) : null}
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate font-medium text-foreground/90">
                        {formatQuotaWindowTitle(win)}
                      </span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        剩余 {pct}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className={cn('h-full rounded-full transition-all', barColor)}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    {resetText ? (
                      <p className="text-[10px] text-muted-foreground">{resetText}</p>
                    ) : null}
                  </div>
                )
              })
            })()}
          </div>
        ) : null}

        {quota.credits ? (
          <div className="mt-2.5 flex items-center justify-between border-t border-border/60 pt-2 text-[11px]">
            <span className="text-muted-foreground">账户余额</span>
            <span className="font-medium tabular-nums text-foreground">
              {formatQuotaCreditsPill(quota.credits)}
            </span>
          </div>
        ) : null}

        {quota.message ? (
          <p
            className={cn(
              'mt-2 rounded-md px-2 py-1 text-[10.5px] leading-relaxed',
              quota.status === 'unavailable' || quota.status === 'ok'
                ? 'bg-muted text-muted-foreground'
                : 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
            )}
          >
            {quota.message}
          </p>
        ) : null}
      </HoverCardContent>
    </HoverCard>
  )
}
