import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, RefreshCw } from 'lucide-react'
import { isOk } from '@montree/contracts'
import { type AcpProviderStatus, type AcpProxySettings } from '@yitom/contracts'
import type { MontreeMcpCodeMode } from '../../../contracts/acp'
import { acpApi } from '@/api/acp-api'
import { useAcpRuntimeDiscovery } from '@/hooks/agent/useAcpRuntimeDiscovery'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import {
  CODEX_ACP_RUNTIME_ID,
  CODEX_NATIVE_RUNTIME_ID,
  formatAcpAvailabilityBadge,
  isCodexRuntimeId,
} from '@/lib/agent/acp-runtimes'
import { AgentProviderDialog } from '@/components/agent/AgentProviderDialog'
import { AgentRuntimeMenuGroups } from '@/components/agent/AgentRuntimeMenuGroups'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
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
  const preferCodexAcpBridge = useAcpUiStore((s) => s.preferCodexAcpBridge)
  const setPreferCodexAcpBridge = useAcpUiStore((s) => s.setPreferCodexAcpBridge)
  const mcpCodeMode = useAcpUiStore((s) => s.mcpCodeMode)
  const setMcpCodeMode = useAcpUiStore((s) => s.setMcpCodeMode)
  const generativeUiEnabled = useAcpUiStore((s) => s.generativeUiEnabled)
  const setGenerativeUiEnabled = useAcpUiStore((s) => s.setGenerativeUiEnabled)
  const status = useAcpUiStore((s) => s.status)

  const [providerDialogOpen, setProviderDialogOpen] = useState(false)
  const [providerStatus, setProviderStatus] = useState<AcpProviderStatus | null>(null)
  const [proxySettings, setProxySettings] = useState<AcpProxySettings | null>(null)
  const [portDraft, setPortDraft] = useState('7897')

  const {
    catalog,
    isDiscoveryFetching,
    refreshDiscovery,
  } = useAcpRuntimeDiscovery({ enabled: active })

  const currentRuntime = catalog.all.find((rt) => rt.id === selectedRuntimeId)
  const currentBadge = currentRuntime ? formatAcpAvailabilityBadge(currentRuntime) : null
  const isCodexRuntime = isCodexRuntimeId(selectedRuntimeId)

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

  const applyRuntimeChoice = useCallback(
    (nextId: string, notice: string) => {
      if (nextId === selectedRuntimeId) return
      if (useAcpUiStore.getState().status === 'connected') {
        requestSwitchRuntime(nextId)
        toast.success(`${notice}（正在重新连接）`)
      } else {
        setSelectedRuntimeId(nextId)
        toast.success(notice)
      }
    },
    [requestSwitchRuntime, selectedRuntimeId, setSelectedRuntimeId],
  )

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
          catalog.discoveryReady
            ? `已检测到 ${catalog.available.length} 个本机可用运行时${
                currentRuntime?.verifiedVersions?.length
                  ? ` · 已验证版本：${currentRuntime.verifiedVersions.join(', ')}`
                  : ''
              }`
            : currentRuntime?.verifiedVersions?.length
              ? `已验证版本：${currentRuntime.verifiedVersions.join(', ')}`
              : '选择右侧 AI 面板与伴读会话所使用的默认引擎。'
        }
      >
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            title="重新检测本机运行时"
            aria-label="重新检测本机运行时"
            disabled={isDiscoveryFetching}
            onClick={() => void refreshDiscovery()}
          >
            <RefreshCw className={cn('size-3.5', isDiscoveryFetching && 'animate-spin')} />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="sm" aria-label="默认 Agent 运行时" className="max-w-60 gap-2">
                <span className="truncate">{currentRuntime?.name ?? selectedRuntimeId}</span>
                {currentBadge ? (
                  <span
                    className={cn(
                      'rounded px-1 py-0.5 text-[10px]',
                      currentBadge.tone === 'ready' &&
                        'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
                      currentBadge.tone === 'warn' &&
                        'bg-amber-500/15 text-amber-700 dark:text-amber-400',
                      currentBadge.tone === 'muted' && 'bg-muted text-muted-foreground',
                    )}
                  >
                    {currentBadge.label}
                  </span>
                ) : null}
                <ChevronDown className="size-3.5 shrink-0" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <AgentRuntimeMenuGroups
                catalog={catalog}
                selectedRuntimeId={selectedRuntimeId}
                connected={status === 'connected'}
                refreshing={isDiscoveryFetching}
                onRefresh={() => void refreshDiscovery()}
                onSelect={(nextId) => applyRuntimeChoice(nextId, '默认运行时已更新')}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </SettingRow>

      <SettingRow
        title="Codex 兼容模式（ACP 桥接）"
        description={
          catalog.codexNativeAvailable
            ? '默认优先使用本机 codex app-server（「ChatGPT 原生」）；开启后改为兼容的 bunx codex-acp 桥接（「ChatGPT」）。'
            : '本机未检测到 codex CLI，当前已自动回退到 ACP 桥接（「ChatGPT」）；开启可固定使用桥接。'
        }
      >
        <ToggleSwitch
          checked={preferCodexAcpBridge}
          onChange={(enabled) => {
            setPreferCodexAcpBridge(enabled)
            if (enabled && selectedRuntimeId === CODEX_NATIVE_RUNTIME_ID) {
              applyRuntimeChoice(CODEX_ACP_RUNTIME_ID, '已切换为 Codex 兼容桥接模式')
            } else if (!enabled && selectedRuntimeId === CODEX_ACP_RUNTIME_ID && catalog.codexNativeAvailable) {
              applyRuntimeChoice(CODEX_NATIVE_RUNTIME_ID, '已切回 ChatGPT 原生（codex app-server）')
            } else {
              toast.success(enabled ? '已开启 Codex 兼容桥接模式' : '已设为优先使用 ChatGPT 原生')
            }
          }}
          label="启用 Codex 兼容模式"
        />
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
        title="生成式 UI"
        description="默认开启；Agent 可在正文中流式渲染交互式声明 UI，或调用工具呈现交互卡片与定制 React/HTML 小应用。关闭后切回纯文本回复并节省工具 Schema token（仍保留章节对比、引文导览、阅读测验与图解预设）。"
      >
        <ToggleSwitch
          checked={generativeUiEnabled}
          onChange={(enabled) => {
            setGenerativeUiEnabled(enabled)
            if (useAcpUiStore.getState().status === 'connected') {
              void acpApi.setGenerativeUiEnabled(enabled).then((result) => {
                if (!isOk(result)) {
                  toast.error(result.error.message)
                  return
                }
                toast.message(
                  enabled
                    ? '已开启生成式 UI（已通知刷新工具目录）'
                    : '已关闭生成式 UI（保留阅读预设与图解，已通知刷新工具目录）',
                )
              })
            } else {
              toast.message(enabled ? '已开启生成式 UI，下次连接时生效' : '已关闭生成式 UI（保留阅读预设与图解）')
            }
          }}
          label="启用生成式 UI"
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
