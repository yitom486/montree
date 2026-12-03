import { useState, type FormEvent } from 'react'
import { AlertTriangle, Loader2, Lock, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { PdfViewerPhase } from '@/lib/reader/pdf/pdf-load-error'

interface PdfLoadFallbackProps {
  phase: Exclude<PdfViewerPhase, 'ready'>
  message?: string
  onRetry?: () => void
  onSubmitPassword?: (password: string) => void
}

export function PdfLoadFallback({
  phase,
  message,
  onRetry,
  onSubmitPassword,
}: PdfLoadFallbackProps) {
  const [password, setPassword] = useState('')

  if (phase === 'loading') {
    return (
      <div
        className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground"
        data-testid="pdf-load-fallback"
        data-phase="loading"
        role="status"
      >
        <Loader2 className="size-4 animate-spin" />
        正在加载 PDF…
      </div>
    )
  }

  if (phase === 'password') {
    const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (!password) return
      onSubmitPassword?.(password)
    }

    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
        data-testid="pdf-load-fallback"
        data-phase="password"
      >
        <Lock className="size-8 text-muted-foreground/80" />
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">这份 PDF 已加密</p>
          <p className="max-w-md text-xs text-muted-foreground">{message ?? '请输入密码后打开。'}</p>
        </div>
        <form className="flex w-full max-w-xs flex-col gap-3 text-left" onSubmit={handleSubmit}>
          <Input
            type="password"
            value={password}
            autoFocus
            autoComplete="off"
            placeholder="输入密码"
            aria-label="PDF 密码"
            onChange={(event) => setPassword(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={!password}>
            打开
          </Button>
        </form>
      </div>
    )
  }

  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
      data-testid="pdf-load-fallback"
      data-phase="error"
      role="alert"
    >
      <AlertTriangle className="size-8 text-destructive/80" />
      <div className="space-y-1">
        <p className="text-sm font-medium text-foreground">无法打开 PDF</p>
        <p className="max-w-md text-xs text-muted-foreground">{message ?? 'PDF 加载失败'}</p>
      </div>
      <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={onRetry}>
        <RefreshCw className="size-3.5" />
        重试加载
      </Button>
    </div>
  )
}
