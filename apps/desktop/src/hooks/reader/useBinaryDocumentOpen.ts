import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { fileApi } from '@/api/file-api'
import { binaryDocumentApi } from '@/api/binary-document-api'
import { queryKeys } from '@/api/query-keys'
import { isAppError, isOk, type AppError } from '@montree/contracts'
import type { ReadBinaryResult } from '@montree/contracts'
import type { BinaryDocumentOpenProgress } from '../../../contracts/binary-document-open'
import { planBinaryDocumentOpen } from '../../../contracts/binary-document-open'

export type BinaryDocumentOpenStatus = 'idle' | 'checking' | 'confirm' | 'reading' | 'ready' | 'error'

export type BinaryDocumentOpenState = {
  status: BinaryDocumentOpenStatus
  data: ReadBinaryResult | undefined
  error: AppError | undefined
  isLoading: boolean
  isReading: boolean
  confirmSize: number | null
  progress: BinaryDocumentOpenProgress | null
  confirmOpen: () => void
  cancelOpen: () => void
  retry: () => void
}

export function useBinaryDocumentOpen(
  filePath?: string,
  enabled = true,
  options?: { preserveBuffer?: boolean },
): BinaryDocumentOpenState {
  const queryClient = useQueryClient()
  const [attempt, setAttempt] = useState(0)
  const [confirmed, setConfirmed] = useState(false)
  const [confirmSize, setConfirmSize] = useState<number | null>(null)
  const [statError, setStatError] = useState<AppError | undefined>(undefined)
  const [checking, setChecking] = useState(false)
  const [progress, setProgress] = useState<BinaryDocumentOpenProgress | null>(null)
  const [cancelled, setCancelled] = useState(false)

  const active = Boolean(enabled && filePath)

  useEffect(() => {
    setConfirmed(false)
    setConfirmSize(null)
    setStatError(undefined)
    setProgress(null)
    setCancelled(false)
  }, [filePath, enabled])

  useEffect(() => {
    if (!active || !filePath) {
      setChecking(false)
      return
    }
    if (cancelled) return

    const cached = queryClient.getQueryData<ReadBinaryResult>(queryKeys.readBinary(filePath))
    if (cached) {
      setConfirmed(true)
      setConfirmSize(null)
      setChecking(false)
      return
    }

    let disposed = false
    setChecking(true)
    setStatError(undefined)
    setConfirmSize(null)

    void (async () => {
      const result = await binaryDocumentApi.stat(filePath)
      if (disposed) return
      const plan = planBinaryDocumentOpen(result, false)
      setChecking(false)
      if (plan.kind === 'error') {
        setStatError(plan.error)
        return
      }
      if (plan.kind === 'confirm') {
        setConfirmSize(plan.size)
        return
      }
      setConfirmed(true)
    })()

    return () => {
      disposed = true
    }
  }, [active, filePath, attempt, cancelled, queryClient])

  useEffect(() => {
    if (!filePath) return
    return binaryDocumentApi.onProgress((event) => {
      if (event.filePath === filePath) setProgress(event)
    })
  }, [filePath])

  const query = useQuery({
    queryKey: queryKeys.readBinary(filePath ?? ''),
    queryFn: async () => {
      const result = await fileApi.readBinaryFile(filePath!)
      if (!isOk(result)) throw result.error
      return result.value
    },
    enabled: active && confirmed && !cancelled && Boolean(filePath),
    staleTime: Infinity,
    retry: false,
    // An open edit buffer must not be replaced by a background refetch after saving.
    refetchOnWindowFocus: options?.preserveBuffer ? false : undefined,
    refetchOnReconnect: options?.preserveBuffer ? false : undefined,
  })

  const confirmOpen = useCallback(() => {
    setCancelled(false)
    setStatError(undefined)
    setConfirmed(true)
    setConfirmSize(null)
  }, [])

  const cancelOpen = useCallback(() => {
    setCancelled(true)
    setConfirmed(false)
    setConfirmSize(null)
    setChecking(false)
    setStatError({ code: 'CANCELLED', message: '已取消打开文件' })
  }, [])

  const retry = useCallback(() => {
    if (!filePath) return
    setCancelled(false)
    setConfirmed(false)
    setConfirmSize(null)
    setStatError(undefined)
    setProgress(null)
    void queryClient.resetQueries({ queryKey: queryKeys.readBinary(filePath) })
    setAttempt((value) => value + 1)
  }, [filePath, queryClient])

  const queryError = isAppError(query.error)
    ? query.error
    : query.error instanceof Error
      ? { code: 'FILE_READ_ERROR' as const, message: query.error.message }
      : undefined
  const error = cancelled ? { code: 'CANCELLED' as const, message: '已取消打开文件' } : statError ?? queryError
  const isReading = query.isFetching
  const data = query.data
  const status: BinaryDocumentOpenStatus = !active
    ? 'idle'
    : error
      ? 'error'
      : checking
        ? 'checking'
        : confirmSize !== null && !confirmed
          ? 'confirm'
          : isReading
            ? 'reading'
            : data
              ? 'ready'
              : confirmed
                ? 'reading'
                : 'checking'

  return useMemo(
    () => ({
      status,
      data,
      error,
      isLoading: status === 'checking' || status === 'reading',
      isReading,
      confirmSize,
      progress,
      confirmOpen,
      cancelOpen,
      retry,
    }),
    [status, data, error, isReading, confirmSize, progress, confirmOpen, cancelOpen, retry],
  )
}
