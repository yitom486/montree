import { Loader2, Terminal } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { AcpAuthMethod } from '@yitom/contracts'
import { findMontreeAcpRuntime as findBuiltinAcpRuntime } from '@/lib/agent/acp-runtimes'
import { formatAuthTerminalCommand, requestOpenAuthTerminal } from '@/lib/agent/agent-host-bus'
import { toast } from 'sonner'

const FALLBACK_AUTH_HINT =
  '复用本机登录凭证（如 ~/.codex / 环境变量），或选择 Agent 提供的认证方式。'

interface AgentAuthDialogProps {
  open: boolean
  methods: AcpAuthMethod[]
  busy?: boolean
  error?: string | null
  runtimeName?: string
  runtimeId?: string
  runtimeCommand?: string
  onSelect: (methodId: string) => void
  onCancel: () => void
}

function resolveTerminalAuthCommand(
  method: AcpAuthMethod,
  runtimeId?: string,
  runtimeCommand?: string,
): { command: string; args: string[]; env?: Record<string, string> } | null {
  const args = method.args ?? []
  const cmd =
    runtimeCommand?.trim() ||
    (runtimeId ? findBuiltinAcpRuntime(runtimeId)?.command?.trim() : '') ||
    ''
  if (!cmd && args.length === 0) return null
  if (!cmd && args.length > 0) {
    return { command: args[0]!, args: args.slice(1), env: method.env }
  }
  return { command: cmd, args, env: method.env }
}

export function AgentAuthDialog({
  open,
  methods,
  busy,
  error,
  runtimeName,
  runtimeId,
  runtimeCommand,
  onSelect,
  onCancel,
}: AgentAuthDialogProps) {
  const [selected, setSelected] = useState(methods[0]?.id ?? '')
  const [launchedTerminalId, setLaunchedTerminalId] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      setLaunchedTerminalId(null)
      return
    }
    if (!methods.some((m) => m.id === selected)) {
      setSelected(methods[0]?.id ?? '')
    }
  }, [methods, open, selected])

  const selectedMethod = methods.find((m) => m.id === selected) ?? null
  const isTerminalMethod = selectedMethod?.type === 'terminal'
  const terminalInvocation =
    isTerminalMethod && selectedMethod
      ? resolveTerminalAuthCommand(selectedMethod, runtimeId, runtimeCommand)
      : null
  const terminalPreview = terminalInvocation
    ? formatAuthTerminalCommand(terminalInvocation)
    : null

  const authHint = runtimeId === 'opencode'
    ? '使用实际运行 OpenCode 的环境中的配置与登录态。WSL 工作区使用对应发行版内的 OpenCode；若确实需要登录，请在该环境的终端运行 opencode auth login。'
    : runtimeId
      ? (findBuiltinAcpRuntime(runtimeId)?.authHint ?? FALLBACK_AUTH_HINT)
      : FALLBACK_AUTH_HINT

  const handleLaunchTerminalAuth = () => {
    if (!selectedMethod || !terminalInvocation) return
    const opened = requestOpenAuthTerminal({
      command: terminalInvocation.command,
      args: terminalInvocation.args,
      env: terminalInvocation.env,
      title: `${runtimeName ?? 'Agent'} 登录`,
    })
    if (!opened) {
      toast.error('当前窗口未挂载内置终端，请在系统终端运行上述命令后点击继续')
      return
    }
    setLaunchedTerminalId(selectedMethod.id)
    toast.message('已在底部内置终端启动登录流程，完成后回到此处点击「已完成登录，继续连接」')
  }

  const showFloatingTerminalBanner = Boolean(open && isTerminalMethod && launchedTerminalId === selected)

  if (showFloatingTerminalBanner) {
    return (
      <div
        role="region"
        aria-label="终端登录进行中"
        data-testid="agent-auth-terminal-banner"
        className="fixed top-12 right-4 z-50 w-96 max-w-[calc(100vw-2rem)] rounded-xl border border-border/80 bg-background/95 p-3.5 shadow-xl backdrop-blur"
      >
        <div className="flex items-start gap-2">
          <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-sky-500/15 text-sky-700 dark:text-sky-400">
            <Terminal className="size-3.5" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-xs font-semibold text-foreground">
              内置终端正在登录 {runtimeName ?? 'Agent'}
            </p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              请在底部内置终端完成交互式登录（不会遮挡终端输入），完成后点击「已完成登录，继续连接」。
            </p>
            {terminalPreview ? (
              <code className="block truncate rounded bg-muted/60 px-2 py-1 font-mono text-[10.5px] text-foreground/90">
                {terminalPreview}
              </code>
            ) : null}
            {error ? <p className="text-[11px] text-destructive">{error}</p> : null}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-end gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setLaunchedTerminalId(null)}
            className="h-7 px-2 text-xs"
          >
            返回选项
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={onCancel}
            className="h-7 px-2 text-xs"
          >
            取消
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy || !selected}
            onClick={() => onSelect(selected)}
            className="h-7 px-2.5 text-xs"
          >
            {busy ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" /> : null}
            已完成登录，继续连接
          </Button>
        </div>
      </div>
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel()
      }}
    >
      <DialogContent className="sm:max-w-md" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>连接 {runtimeName ?? 'Agent'} 需要认证</DialogTitle>
          <DialogDescription>{authHint}</DialogDescription>
        </DialogHeader>

        <div className="space-y-2 py-1">
          {methods.map((method) => {
            const isTerm = method.type === 'terminal'
            return (
              <button
                key={method.id}
                type="button"
                disabled={busy}
                onClick={() => setSelected(method.id)}
                className={`flex w-full flex-col rounded-lg border px-3 py-2 text-left transition-colors ${
                  selected === method.id
                    ? 'border-primary bg-primary/5'
                    : 'border-border/60 hover:bg-muted/40'
                }`}
              >
                <span className="flex items-center gap-1.5 text-sm font-medium">
                  <span>{method.name ?? method.id}</span>
                  {isTerm ? (
                    <span className="inline-flex items-center gap-0.5 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-400">
                      <Terminal className="size-2.5" />
                      终端登录
                    </span>
                  ) : null}
                </span>
                {method.description ? (
                  <span className="mt-0.5 text-[11px] text-muted-foreground">
                    {method.description}
                  </span>
                ) : (
                  <span className="mt-0.5 text-[11px] text-muted-foreground">{method.id}</span>
                )}
              </button>
            )
          })}
          {isTerminalMethod && terminalPreview ? (
            <div className="rounded-lg border border-border/60 bg-muted/30 p-2.5 text-xs">
              <p className="text-[11px] text-muted-foreground">
                该认证方式支持在 Montree 内置交互终端执行以下命令：
              </p>
              <code className="mt-1 block break-all rounded bg-background/80 px-2 py-1 font-mono text-[11px] text-foreground select-all">
                {terminalPreview}
              </code>
            </div>
          ) : null}
          {methods.length === 0 ? (
            <p className="text-xs text-muted-foreground">Agent 未返回可用认证方式</p>
          ) : null}
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </div>

        <DialogFooter className="flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
            取消
          </Button>
          {isTerminalMethod && terminalInvocation ? (
            <Button
              type="button"
              variant={launchedTerminalId === selected ? 'outline' : 'default'}
              disabled={busy}
              onClick={handleLaunchTerminalAuth}
            >
              <Terminal className="size-3.5" />
              在内置终端中登录
            </Button>
          ) : null}
          <Button
            type="button"
            variant={isTerminalMethod && launchedTerminalId !== selected ? 'secondary' : 'default'}
            disabled={busy || !selected}
            onClick={() => onSelect(selected)}
          >
            {busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : null}
            {isTerminalMethod ? '已完成登录，继续连接' : '继续'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
