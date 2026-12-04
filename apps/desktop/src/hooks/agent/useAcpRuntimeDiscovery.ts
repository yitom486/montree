import { useCallback, useEffect, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { isOk } from '@montree/contracts'
import { DEFAULT_ACP_RUNTIME_ID } from '@yitom/contracts'
import { acpApi } from '@/api/acp-api'
import { queryKeys } from '@/api/query-keys'
import {
  CODEX_NATIVE_RUNTIME_ID,
  buildMontreeRuntimeCatalog,
  type MontreeRuntimeCatalog,
} from '@/lib/agent/acp-runtimes'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import type { AcpRuntimeDiscoverySnapshot } from '../../../contracts/acp'

export interface UseAcpRuntimeDiscoveryResult {
  catalog: MontreeRuntimeCatalog
  discovery: AcpRuntimeDiscoverySnapshot | null
  isDiscoveryLoading: boolean
  isDiscoveryFetching: boolean
  refreshDiscovery: () => Promise<void>
}

/**
 * 查询本机 CLI/SDK 可用性快照并构建动态分组运行时目录：
 * - 支持自动将首次默认 `codex-acp` 静默优选为本机已安装的 `codex-native`（ChatGPT 原生）；
 * - 若未显式选择过运行时但线程已有历史/会话则不动，避免干扰既有线程或兼容模式开关。
 */
export function useAcpRuntimeDiscovery(options?: {
  enabled?: boolean
  autoAdoptPreferred?: boolean
}): UseAcpRuntimeDiscoveryResult {
  const enabled = options?.enabled ?? true
  const autoAdoptPreferred = options?.autoAdoptPreferred ?? true
  const queryClient = useQueryClient()

  const selectedRuntimeId = useAcpUiStore((s) => s.selectedRuntimeId)
  const preferCodexAcpBridge = useAcpUiStore((s) => s.preferCodexAcpBridge)
  const runtimeSelectionExplicit = useAcpUiStore((s) => s.runtimeSelectionExplicit)
  const status = useAcpUiStore((s) => s.status)
  const adoptDetectedDefaultRuntime = useAcpUiStore((s) => s.adoptDetectedDefaultRuntime)

  const { data: liveRuntimes } = useQuery({
    queryKey: queryKeys.acpRuntimes,
    queryFn: async () => {
      const result = await acpApi.listRuntimes()
      return isOk(result) ? result.value : []
    },
    staleTime: Infinity,
    enabled,
  })

  const {
    data: discovery,
    isLoading: isDiscoveryLoading,
    isFetching: isDiscoveryFetching,
  } = useQuery({
    queryKey: queryKeys.acpRuntimeDiscovery,
    queryFn: async (): Promise<AcpRuntimeDiscoverySnapshot | null> => {
      const result = await acpApi.discoverRuntimes()
      return isOk(result) ? result.value : null
    },
    staleTime: 30_000,
    retry: false,
    enabled,
  })

  const catalog = useMemo(
    () =>
      buildMontreeRuntimeCatalog({
        liveRuntimes,
        discovery,
        selectedRuntimeId,
        preferCodexAcpBridge,
      }),
    [liveRuntimes, discovery, selectedRuntimeId, preferCodexAcpBridge],
  )

  useEffect(() => {
    if (!autoAdoptPreferred || !catalog.discoveryReady) return
    if (runtimeSelectionExplicit || preferCodexAcpBridge) return
    if (status !== 'disconnected') return
    if (selectedRuntimeId !== DEFAULT_ACP_RUNTIME_ID) return
    if (!catalog.codexNativeAvailable) return
    adoptDetectedDefaultRuntime(CODEX_NATIVE_RUNTIME_ID)
  }, [
    autoAdoptPreferred,
    catalog.discoveryReady,
    catalog.codexNativeAvailable,
    runtimeSelectionExplicit,
    preferCodexAcpBridge,
    status,
    selectedRuntimeId,
    adoptDetectedDefaultRuntime,
  ])

  const refreshDiscovery = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.acpRuntimeDiscovery })
  }, [queryClient])

  return {
    catalog,
    discovery: discovery ?? null,
    isDiscoveryLoading,
    isDiscoveryFetching,
    refreshDiscovery,
  }
}
