import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
import { DEFAULT_ACP_RUNTIME_ID, isOk, type AcpProviderStatus, type AcpProxySettings } from '@yitom/contracts'
import type { MontreeMcpCodeMode } from '../../../contracts/acp'
import { acpApi } from '@/api/acp-api'
import { queryKeys } from '@/api/query-keys'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import {
  MONTREE_ACP_RUNTIMES as BUILTIN_ACP_RUNTIMES,
  formatAcpRuntimeTitle,
  formatAcpSupportTierLabel,
  mergeAcpRuntimeMetadata,
} from '@/lib/agent/acp-runtimes'
import { AgentProviderDialog } from '@/components/agent/AgentProviderDialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { toast } from 'sonner'
import { OptionButtons, SettingRow, ToggleSwitch } from './SettingsPrimitives'

const MCP_CODE_MODE_OPTIONS: Array<{ value: MontreeMcpCodeMode; label: string }> = [
  { value: 'off', label: '关闭' },
  { value: 'read-only', label: '只读编排' },
  { value: 'full', label: '读写编排' },
]

export function AgentSettingsSection({ active }: { active: boolean }) {
  const selectedRuntimeId = useAcpUiStore((s) => s.selectedRuntimeId)
  const setSelectedRuntimeId = useAcpUiStore((s) => s.setSelectedRuntimeId)
  const requestSwitchRuntime = useAcpUiStore((s) => s.requestSwitchRuntime)
  const mcpCodeMode = useAcpUiStore((s) => s.mcpCodeMode)
  const setMcpCodeMode = useAcpUiStore((s) => s.setMcpCodeMode)
  const status = useAcpUiStore((s) => s.status)

  const [providerDialogOpen, setProviderDialogOpen] = useState(false)
  const [providerStatus, setProviderStatus] = useState<AcpProviderStatus | null>(null)
  const [proxySettings, setProxySettings] = useState<AcpProxySettings | null>(null)
  const [portDraft, setPortDraft] = useState('7897')

  const { data: liveRuntimes } = useQuery({
    queryKey: queryKeys.acpRuntimes,
    queryFn: async () => {
      const result = await acpApi.listRuntimes()
      return isOk(result) ? result.value : []
    },
    staleTime: Infinity,
    enabled: active,
  })

  const runtimeOptions = useMemo(
    () => mergeAcpRuntimeMetadata(BUILTIN_ACP_RUNTIMES, liveRuntimes),
    [liveRuntimes],
  )
  const currentRuntime = runtimeOptions.find((rt) => rt.id === selectedRuntimeId)
  const currentRuntimeTier = formatAcpSupportTierLabel(currentRuntime?.supportTier)
  const isCodexRuntime = selectedRuntimeId === DEFAULT_ACP_RUNTIME_ID

  useEffect(() => {
    if (!active) return
    let cancelled = false
    void (async () => {
      const [providerRes, proxyRes] = await Promise.all([
        acpApi.getProvider(),
        acpApi.getProxySettings(),
      ])
      if (cancelled) return
      if (isOk(providerRes)) {
        setProviderStatus(providerRes.value)
      }
      if (isOk(proxyRes)) {
        setProxySettings(proxyRes.value)
        setPortDraft(String(proxyRes.value.port))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [active])

  const updateProxySettings = useCallback((patch: Partial<AcpProxySettings>) => {
    setProxySettings((prev) => {
      const next: AcpProxySettings = {
        enabled: prev?.enabled ?? false,
        host: prev?.host ?? '127.0.0.1',
        port: prev?.port ?? 7897,
        ...patch,
      }
      void acpApi.saveProxySettings(next)
      return next
    })
  }, [])

  const proxyLocked = status === 'connected' || status === 'connecting' || status === 'awaiting_auth'

  return (
    <section>
      <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        Agent 与运行环境
      </h3>

      <SettingRow
        title="默认 Agent 运行时"
        description={
          currentRuntime?.verifiedVersions
            ? `已验证版本：${currentRuntime.verifiedVersions}`
            : '选择右侧 AI 面板与伴读会话所使用的默认引擎。'
        }
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="sm" aria-label="默认 Agent 运行时" className="max-w-60 gap-2">
              <span className="truncate">{currentRuntime?.name ?? selectedRuntimeId}</span>
              {currentRuntimeTier ? (
                <span className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                  {currentRuntimeTier}
                </span>
              ) : null}
              <ChevronDown className="size-3.5 shrink-0" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuRadioGroup
              value={selectedRuntimeId}
              onValueChange={(nextId) => {
                if (nextId === selectedRuntimeId) return
                if (useAcpUiStore.getState().status === 'connected') {
                  requestSwitchRuntime(nextId)
                  toast.success('已切换运行时并正在重新连接')
                } else {
                  setSelectedRuntimeId(nextId)
                  toast.success('默认运行时已更新')
                }
              }}
            >
              {runtimeOptions.map((rt) => {
                const tierLabel = formatAcpSupportTierLabel(rt.supportTier)
                return (
                  <DropdownMenuRadioItem
                    key={rt.id}
                    value={rt.id}
                    title={formatAcpRuntimeTitle(rt)}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="truncate">{rt.name}</span>
                    {tierLabel ? (
                      <span className="ml-auto rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                        {tierLabel}
                      </span>
                    ) : null}
                  </DropdownMenuRadioItem>
                )
              })}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </SettingRow>

      <SettingRow
        title="MCP 工具编排模式"
        description="默认开启 Code Mode（只读编排），通过内置 QuickJS 沙箱按需发现并并发编排 Montree 工具；已连接时切换会通过 MCP 2.0 热通知刷新目录。"
      >
        <OptionButtons<MontreeMcpCodeMode>
          value={mcpCodeMode}
          options={MCP_CODE_MODE_OPTIONS}
          onChange={(mode) => {
            setMcpCodeMode(mode)
            if (useAcpUiStore.getState().status === 'connected') {
              void acpApi.setMcpCodeMode(mode).then((result) => {
                if (!isOk(result)) {
                  toast.error(result.error.message)
                  return
                }
                toast.message('已更新 Code Mode（已通知刷新工具目录）')
              })
            } else {
              toast.message('已更新 Code Mode，下次连接时生效')
            }
          }}
        />
      </SettingRow>

      <SettingRow
        title="Codex 自定义 API"
        description={
          isCodexRuntime
            ? providerStatus?.configured
              ? `当前已启用：${providerStatus.name ?? '自定义'} · ${providerStatus.model ?? ''}`
              : '未配置自定义接口，连接 Codex 时使用本机 ~/.codex 登录。'
            : '仅在 Codex 运行时下生效；当前状态仍可预先配置。'
        }
      >
        <Button type="button" size="xs" variant="outline" onClick={() => setProviderDialogOpen(true)}>
          {providerStatus?.configured ? '管理配置…' : '配置…'}
        </Button>
      </SettingRow>

      <SettingRow
        title="Agent 子进程代理"
        description="仅向 Agent 子进程注入 HTTP(S)_PROXY 环境变量；已连接时需先断开后再修改。"
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          <ToggleSwitch
            checked={proxySettings?.enabled ?? false}
            disabled={proxyLocked}
            onChange={(enabled) => updateProxySettings({ enabled })}
            label="启用 Agent 子进程代理"
          />
          <div className="flex items-center gap-1">
            <input
              aria-label="代理主机"
              className="h-7 w-28 rounded-md border border-border/70 bg-background px-2 text-xs outline-none disabled:opacity-50"
              value={proxySettings?.host ?? '127.0.0.1'}
              disabled={proxyLocked || !(proxySettings?.enabled ?? false)}
              spellCheck={false}
              onChange={(e) => updateProxySettings({ host: e.target.value })}
            />
            <span className="text-xs text-muted-foreground">:</span>
            <input
              aria-label="代理端口"
              className="h-7 w-16 rounded-md border border-border/70 bg-background px-2 text-xs outline-none disabled:opacity-50"
              value={portDraft}
              disabled={proxyLocked || !(proxySettings?.enabled ?? false)}
              inputMode="numeric"
              onChange={(e) => {
                setPortDraft(e.target.value)
                const port = Number(e.target.value)
                if (Number.isInteger(port) && port >= 1 && port <= 65535) {
                  updateProxySettings({ port })
                }
              }}
              onBlur={() => {
                if (proxySettings) setPortDraft(String(proxySettings.port))
              }}
            />
          </div>
        </div>
      </SettingRow>

      <AgentProviderDialog
        open={providerDialogOpen}
        onOpenChange={setProviderDialogOpen}
        onChanged={(nextStatus) => {
          setProviderStatus(nextStatus)
          toast.success(
            nextStatus.configured
              ? `已保存自定义 API（${nextStatus.name ?? '自定义'}）`
              : '已清除自定义 API，回到本机 ~/.codex 登录',
          )
        }}
      />
    </section>
  )
}
