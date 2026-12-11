import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, Loader2, Square, Terminal } from 'lucide-react'
import { isOk } from '@montree/contracts'
import { acpApi } from '@/api/acp-api'
import { cn } from '@/lib/utils'
import type { AcpTerminalOutputSnapshot } from '../../../../contracts/acp'

const POLL_INTERVAL_MS = 650

export interface AgentEmbeddedTerminalProps {
  terminalId: string
  runtimeId?: string
  running?: boolean
}

/**
 * ACP `ToolCallContent(type: "terminal")` 实时输出视图：
 * 通过窗口级 `acp:v1:read-terminal-output` 轮询拉取 Agent 创建的受控终端输出，
 * 支持状态/退出码徽章、一键复制与运行中强制终止。
 */
export function AgentEmbeddedTerminal({
  terminalId,
  runtimeId,
  running = false,
}: AgentEmbeddedTerminalProps) {
  const [snapshot, setSnapshot] = useState<AcpTerminalOutputSnapshot | null>(null)
  const [unavailable, setUnavailable] = useState<string | null>(null)
  const [killing, setKilling] = useState(false)
  const [copied, setCopied] = useState(false)
  const preRef = useRef<HTMLPreElement>(null)

  const fetchOutput = useCallback(async (): Promise<boolean> => {
    const res = await acpApi.readTerminalOutput({ terminalId, runtimeId })
    if (!isOk(res)) {
      setUnavailable(res.error.message)
      return false
    }
    setUnavailable(null)
    setSnapshot(res.value)
    return !res.value.exitStatus
  }, [runtimeId, terminalId])

  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const poll = async () => {
      const stillRunning = await fetchOutput()
      if (disposed) return
      if (stillRunning || running) {
        timer = setTimeout(() => void poll(), POLL_INTERVAL_MS)
      }
    }

    void poll()
    return () => {
      disposed = true
      if (timer) clearTimeout(timer)
    }
  }, [fetchOutput, running])

  useEffect(() => {
    const el = preRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [snapshot?.output])

  const exited = snapshot?.exitStatus !== undefined
  const exitCode = snapshot?.exitStatus?.exitCode
  const signal = snapshot?.exitStatus?.signal
  const isLive = !exited && !unavailable

  const handleCopy = async () => {
    if (!snapshot?.output) return
    try {
      await navigator.clipboard.writeText(snapshot.output)
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  }

  const handleKill = async () => {
    if (killing || !isLive) return
    setKilling(true)
    try {
      await acpApi.killTerminal({ terminalId, runtimeId })
      await fetchOutput()
    } finally {
      setKilling(false)
    }
  }

  return (
    <div
      data-testid="agent-embedded-terminal"
      data-terminal-id={terminalId}
      className="min-w-0 overflow-hidden rounded-lg border border-border/70 bg-background/90"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/50 bg-muted/40 px-2.5 py-1 text-[10.5px]">
        <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <Terminal className="size-3 shrink-0 text-primary/80" />
          <span className="truncate font-mono">终端 {terminalId.slice(0, 12)}</span>
          {exited ? (
            <span
              className={cn(
                'shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-medium tabular-nums',
                exitCode === 0
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                  : 'bg-destructive/15 text-destructive',
              )}
            >
              {signal ? `信号 ${signal}` : `退出 ${exitCode ?? '?'}`}
            </span>
          ) : unavailable ? (
            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[9.5px] text-muted-foreground">
              已释放
            </span>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-sky-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-sky-700 dark:text-sky-400">
              <Loader2 className="size-2.5 animate-spin motion-reduce:animate-none" />
              运行中
            </span>
          )}
          {snapshot?.truncated ? (
            <span className="shrink-0 text-[9.5px] text-amber-600 dark:text-amber-400">已截断</span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {snapshot?.output ? (
            <button
              type="button"
              aria-label="复制终端输出"
              title="复制终端输出"
              onClick={() => void handleCopy()}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {copied ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
            </button>
          ) : null}
          {isLive ? (
            <button
              type="button"
              aria-label="终止终端进程"
              title="终止终端进程"
              disabled={killing}
              onClick={() => void handleKill()}
              className="inline-flex items-center gap-0.5 rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-40"
            >
              <Square className="size-2.5 fill-current" />
              终止
            </button>
          ) : null}
        </div>
      </div>
      {snapshot?.output ? (
        <pre
          ref={preRef}
          className="max-h-56 overflow-auto whitespace-pre-wrap break-all px-2.5 py-2 font-mono text-[11px] leading-relaxed text-foreground/90"
        >
          {snapshot.output}
        </pre>
      ) : (
        <div className="px-2.5 py-2 font-mono text-[11px] text-muted-foreground">
          {unavailable ?? (exited ? '（无输出）' : '等待终端输出…')}
        </div>
      )}
    </div>
  )
}
