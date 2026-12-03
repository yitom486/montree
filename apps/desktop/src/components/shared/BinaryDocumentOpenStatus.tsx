import { AlertCircle, Loader2, RefreshCw } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import {
  binaryDocumentConfirmMessage,
  formatBinarySize,
} from '../../../contracts/binary-document-open'
import type { BinaryDocumentOpenState } from '@/hooks/reader/useBinaryDocumentOpen'

export function BinaryDocumentOpenStatus({
  label,
  open,
  className,
}: {
  label: string
  open: BinaryDocumentOpenState
  className?: string
}) {
  const { status, error, progress, confirmSize, confirmOpen, cancelOpen, retry } = open
  if (status === 'idle' || status === 'ready') return null

  const totalBytes = progress?.totalBytes ?? confirmSize ?? 0
  const bytesRead = progress?.bytesRead ?? 0
  const percent = totalBytes > 0 ? Math.min(100, Math.round((bytesRead / totalBytes) * 100)) : 0

  return (
    <div className={className ?? 'flex h-full min-h-40 flex-col items-center justify-center gap-3 p-6 text-center'}>
      {(status === 'checking' || status === 'reading') && (
        <>
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              {status === 'checking' ? `正在检查${label}体积…` : `正在打开${label}`}
            </p>
            {status === 'reading' && totalBytes > 0 ? (
              <>
                <Progress value={percent} className="h-1.5 w-64 max-w-full" />
                <p className="text-xs tabular-nums text-muted-foreground">
                  已读取 {formatBinarySize(bytesRead)} / {formatBinarySize(totalBytes)}
                </p>
              </>
            ) : null}
          </div>
        </>
      )}

      {status === 'error' && error ? (
        <>
          <AlertCircle className="size-8 text-destructive" />
          <p className="max-w-md text-sm font-medium text-destructive">{error.message}</p>
          {error.code !== 'CANCELLED' ? (
            <p className="text-xs text-muted-foreground">可以检查文件后重试，或改选较小的文档。</p>
          ) : null}
          <Button variant="outline" size="sm" className="gap-1.5" onClick={retry}>
            <RefreshCw className="size-3.5" />
            重试
          </Button>
        </>
      ) : null}

      <AlertDialog open={status === 'confirm'}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>文件体积较大</AlertDialogTitle>
            <AlertDialogDescription>
              {binaryDocumentConfirmMessage(confirmSize ?? 0)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={cancelOpen}>
              取消
            </Button>
            <Button onClick={confirmOpen}>继续打开</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
