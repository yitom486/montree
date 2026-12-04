import { ChevronRight, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'
import {
  formatAcpAvailabilityBadge,
  formatAcpRuntimeTitle,
  type MontreeAcpRuntimeView,
  type MontreeRuntimeCatalog,
} from '@/lib/agent/acp-runtimes'
import { cn } from '@/lib/utils'

interface AgentRuntimeMenuGroupsProps {
  catalog: MontreeRuntimeCatalog
  selectedRuntimeId: string
  connected?: boolean
  refreshing?: boolean
  headerLabel?: string
  onRefresh?: () => void
  onSelect: (runtimeId: string) => void
}

function RuntimeRadioRow({
  runtime,
  selectedRuntimeId,
  connected,
}: {
  runtime: MontreeAcpRuntimeView
  selectedRuntimeId: string
  connected?: boolean
}) {
  const badge = formatAcpAvailabilityBadge(runtime)
  return (
    <DropdownMenuRadioItem
      value={runtime.id}
      title={formatAcpRuntimeTitle(runtime)}
      className="flex items-center justify-between gap-2 text-xs"
    >
      <span className="truncate">{runtime.name}</span>
      <span className="ml-auto flex shrink-0 items-center gap-1.5">
        {badge ? (
          <span
            className={cn(
              'rounded px-1 py-0.5 text-[9px] font-medium',
              badge.tone === 'ready' &&
                'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
              badge.tone === 'warn' &&
                'bg-amber-500/15 text-amber-700 dark:text-amber-400',
              badge.tone === 'muted' && 'bg-muted text-muted-foreground',
            )}
          >
            {badge.label}
          </span>
        ) : null}
        {connected && runtime.id === selectedRuntimeId ? (
          <span className="size-1.5 rounded-full bg-emerald-500" />
        ) : null}
      </span>
    </DropdownMenuRadioItem>
  )
}

/**
 * 分组渲染 ACP 运行时选择器：
 * - 顶部显示「本机可用」（已安装 CLI/SDK 且可直连的运行时）；
 * - 底部提供可折叠「更多运行时」（桥接兜底 / 未安装 / 缺凭证）。
 */
export function AgentRuntimeMenuGroups({
  catalog,
  selectedRuntimeId,
  connected,
  refreshing,
  headerLabel = '本机可用',
  onRefresh,
  onSelect,
}: AgentRuntimeMenuGroupsProps) {
  const selectedInMore = catalog.more.some((rt) => rt.id === selectedRuntimeId)
  const [moreExpanded, setMoreExpanded] = useState(
    () => selectedInMore || catalog.available.length === 0,
  )

  return (
    <>
      <DropdownMenuLabel className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
        <span>{catalog.discoveryReady ? headerLabel : '切换 Agent 运行时'}</span>
        {onRefresh ? (
          <button
            type="button"
            aria-label="刷新本机运行时检测"
            title="重新检测本机可用运行时"
            disabled={refreshing}
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              onRefresh()
            }}
            className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className={cn('size-3', refreshing && 'animate-spin')} />
          </button>
        ) : null}
      </DropdownMenuLabel>

      <DropdownMenuRadioGroup value={selectedRuntimeId} onValueChange={onSelect}>
        {catalog.available.length > 0 ? (
          catalog.available.map((rt) => (
            <RuntimeRadioRow
              key={rt.id}
              runtime={rt}
              selectedRuntimeId={selectedRuntimeId}
              connected={connected}
            />
          ))
        ) : (
          <p className="px-2 py-1 text-[11px] text-muted-foreground">
            未检测到已安装的本机 CLI
          </p>
        )}

        {catalog.more.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                setMoreExpanded((prev) => !prev)
              }}
              className="flex w-full items-center justify-between rounded-sm px-2 py-1 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
            >
              <span>更多运行时 ({catalog.more.length})</span>
              <ChevronRight
                className={cn(
                  'size-3 transition-transform',
                  moreExpanded && 'rotate-90',
                )}
              />
            </button>
            {moreExpanded
              ? catalog.more.map((rt) => (
                  <RuntimeRadioRow
                    key={rt.id}
                    runtime={rt}
                    selectedRuntimeId={selectedRuntimeId}
                    connected={connected}
                  />
                ))
              : null}
          </>
        ) : null}
      </DropdownMenuRadioGroup>
    </>
  )
}
