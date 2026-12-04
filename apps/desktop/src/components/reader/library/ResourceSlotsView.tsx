import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BookOpen,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  Pencil,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Eraser,
} from 'lucide-react'
import { toast } from 'sonner'
import { isOk } from '@montree/contracts'
import { resourceSlotsApi } from '@/api/resource-slots-api'
import { queryKeys } from '@/api/query-keys'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type {
  ResourceDownloadItem,
  ResourceDownloadTarget,
  ResourceProxyMode,
  ResourceSlot,
} from '../../../../contracts/resource-slots'

const PUBLIC_SLOT_TEMPLATES = [
  { name: 'arXiv', entryUrl: 'https://arxiv.org' },
  { name: 'Project Gutenberg', entryUrl: 'https://www.gutenberg.org' },
  { name: 'Open Library', entryUrl: 'https://openlibrary.org' },
] as const

interface SlotFormState {
  id: string | null
  partition?: string
  name: string
  entryUrl: string
  rememberLastUrl: boolean
  clearLastVisitedUrl: boolean
  proxyMode: ResourceProxyMode
  proxyUrl: string
  downloadTarget: ResourceDownloadTarget
  customDownloadDir: string
}

function emptyFormState(): SlotFormState {
  return {
    id: null,
    name: '',
    entryUrl: '',
    rememberLastUrl: true,
    clearLastVisitedUrl: false,
    proxyMode: 'system',
    proxyUrl: '',
    downloadTarget: 'workspace',
    customDownloadDir: '',
  }
}

function formStateFromSlot(slot: ResourceSlot): SlotFormState {
  return {
    id: slot.id,
    partition: slot.partition,
    name: slot.name,
    entryUrl: slot.entryUrl,
    rememberLastUrl: slot.rememberLastUrl,
    clearLastVisitedUrl: false,
    proxyMode: slot.proxyMode,
    proxyUrl: slot.proxyUrl ?? '',
    downloadTarget: slot.downloadTarget,
    customDownloadDir: slot.customDownloadDir ?? '',
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

interface ResourceSlotsViewProps {
  workspaceRoot?: string
  searchQuery: string
  onOpenDownloadedFile?: (filePath: string) => void
}

export function ResourceSlotsView({
  workspaceRoot,
  searchQuery,
  onOpenDownloadedFile,
}: ResourceSlotsViewProps) {
  const queryClient = useQueryClient()
  const [form, setForm] = useState<SlotFormState | null>(null)
  const [saving, setSaving] = useState(false)

  const { data: slots = [] } = useQuery({
    queryKey: queryKeys.resourceSlots,
    queryFn: async () => {
      const res = await resourceSlotsApi.list()
      return isOk(res) ? res.value : []
    },
  })

  const { data: downloads = [] } = useQuery({
    queryKey: queryKeys.resourceDownloads,
    queryFn: async () => {
      const res = await resourceSlotsApi.listDownloads()
      return isOk(res) ? res.value : []
    },
  })

  useEffect(() => {
    const unsubDownload = resourceSlotsApi.onDownloadEvent((eventItem) => {
      queryClient.setQueryData<ResourceDownloadItem[]>(queryKeys.resourceDownloads, (prev = []) => {
        const rest = prev.filter((item) => item.id !== eventItem.id)
        return [eventItem, ...rest].slice(0, 100)
      })
    })
    const unsubState = resourceSlotsApi.onBrowserState((nextState) => {
      queryClient.setQueryData<ResourceSlot[]>(queryKeys.resourceSlots, (prev) =>
        prev ? prev.map((slot) => (slot.id === nextState.slot.id ? nextState.slot : slot)) : prev,
      )
    })
    return () => {
      unsubDownload()
      unsubState()
    }
  }, [queryClient])

  const filteredSlots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return slots
    return slots.filter(
      (slot) =>
        slot.name.toLowerCase().includes(q) ||
        slot.entryUrl.toLowerCase().includes(q) ||
        (slot.lastVisitedUrl?.toLowerCase().includes(q) ?? false) ||
        slot.partition.toLowerCase().includes(q),
    )
  }, [searchQuery, slots])

  const filteredDownloads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return downloads
    return downloads.filter(
      (item) =>
        item.fileName.toLowerCase().includes(q) || item.slotName.toLowerCase().includes(q),
    )
  }, [downloads, searchQuery])

  const handleSave = async () => {
    if (!form || saving) return
    setSaving(true)
    try {
      const res = form.id
        ? await resourceSlotsApi.update({
            id: form.id,
            name: form.name,
            entryUrl: form.entryUrl,
            rememberLastUrl: form.rememberLastUrl,
            clearLastVisitedUrl: form.clearLastVisitedUrl,
            proxyMode: form.proxyMode,
            proxyUrl: form.proxyUrl,
            downloadTarget: form.downloadTarget,
            customDownloadDir: form.customDownloadDir,
          })
        : await resourceSlotsApi.create({
            name: form.name,
            entryUrl: form.entryUrl,
            rememberLastUrl: form.rememberLastUrl,
            proxyMode: form.proxyMode,
            proxyUrl: form.proxyUrl,
            downloadTarget: form.downloadTarget,
            customDownloadDir: form.customDownloadDir,
          })

      if (!isOk(res)) {
        toast.error(res.error.message)
        return
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.resourceSlots })
      toast.success(form.id ? '已更新资源槽位（会话分区保持不变）' : '已创建外部资源槽位')
      setForm(null)
    } finally {
      setSaving(false)
    }
  }

  const handleOpenSlot = async (slotId: string) => {
    const res = await resourceSlotsApi.open({ slotId, workspaceRoot })
    if (!isOk(res)) {
      toast.error(res.error.message)
    }
  }

  const handleClearSession = async (slot: ResourceSlot) => {
    const res = await resourceSlotsApi.clearSession(slot.id)
    if (!isOk(res)) {
      toast.error(res.error.message)
      return
    }
    toast.success(`已清除「${slot.name}」的登录态与网站存储`)
  }

  const handleResetSlot = async (slot: ResourceSlot) => {
    const res = await resourceSlotsApi.resetSlot(slot.id)
    if (!isOk(res)) {
      toast.error(res.error.message)
      return
    }
    await queryClient.invalidateQueries({ queryKey: queryKeys.resourceSlots })
    toast.success(`已重置「${slot.name}」并回到入口地址`)
  }

  const handleRemoveSlot = async (slot: ResourceSlot) => {
    const res = await resourceSlotsApi.remove(slot.id)
    if (!isOk(res)) {
      toast.error(res.error.message)
      return
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.resourceSlots }),
      queryClient.invalidateQueries({ queryKey: queryKeys.resourceDownloads }),
    ])
    if (form?.id === slot.id) setForm(null)
    toast.info(`已删除槽位「${slot.name}」`)
  }

  const handlePickDir = async () => {
    const res = await resourceSlotsApi.pickDownloadDir()
    if (!isOk(res)) {
      if (res.error.code !== 'CANCELLED') toast.error(res.error.message)
      return
    }
    setForm((prev) => (prev ? { ...prev, customDownloadDir: res.value } : prev))
  }

  const handleOpenDownloadInReader = async (item: ResourceDownloadItem) => {
    if (onOpenDownloadedFile) {
      onOpenDownloadedFile(item.savePath)
      return
    }
    const res = await resourceSlotsApi.openDownloadedFile({
      filePath: item.savePath,
      slotId: item.slotId,
    })
    if (!isOk(res)) toast.error(res.error.message)
  }

  return (
    <div data-testid="resource-slots-view" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">外部资源槽位</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            固定槽位 ID 与持久化会话分区，可随时替换入口域名与独立代理，下载文档直接导入阅读器。
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          className="h-8 gap-1.5 text-xs"
          onClick={() => setForm(emptyFormState())}
        >
          <Plus className="size-3.5" />
          新建资源槽位
        </Button>
      </div>

      {form && (
        <div
          data-slot="resource-slot-form"
          className="space-y-3 rounded-lg border border-border bg-card p-4 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">
              {form.id ? '编辑资源槽位（更换域名不丢失已有会话）' : '新建资源槽位'}
            </h3>
            {form.partition ? (
              <span className="rounded bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                固定分区：{form.partition}
              </span>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">快速填入：</span>
                {PUBLIC_SLOT_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.name}
                    type="button"
                    className="rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    onClick={() =>
                      setForm((prev) =>
                        prev ? { ...prev, name: tpl.name, entryUrl: tpl.entryUrl } : prev,
                      )
                    }
                  >
                    {tpl.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="text-xs font-medium">资源名称</span>
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="例如：我的个人书库 / arXiv"
                className="h-8 text-xs"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs font-medium">入口地址（可随时修改）</span>
              <Input
                value={form.entryUrl}
                onChange={(e) => setForm({ ...form, entryUrl: e.target.value })}
                placeholder="https://example.org"
                className="h-8 text-xs"
              />
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <span className="text-xs font-medium">网络代理（仅对该槽位生效）</span>
              <div className="flex items-center gap-2">
                <select
                  aria-label="代理模式"
                  value={form.proxyMode}
                  onChange={(e) =>
                    setForm({ ...form, proxyMode: e.target.value as ResourceProxyMode })
                  }
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs outline-none"
                >
                  <option value="system">跟随系统代理</option>
                  <option value="direct">直连（不用代理）</option>
                  <option value="custom">自定义代理</option>
                </select>
                {form.proxyMode === 'custom' && (
                  <Input
                    value={form.proxyUrl}
                    onChange={(e) => setForm({ ...form, proxyUrl: e.target.value })}
                    placeholder="socks5://127.0.0.1:7897"
                    className="h-8 flex-1 text-xs"
                  />
                )}
              </div>
            </div>

            <div className="space-y-1">
              <span className="text-xs font-medium">下载保存位置</span>
              <div className="flex items-center gap-2">
                <select
                  aria-label="下载位置"
                  value={form.downloadTarget}
                  onChange={(e) =>
                    setForm({ ...form, downloadTarget: e.target.value as ResourceDownloadTarget })
                  }
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs outline-none"
                >
                  <option value="workspace">优先当前工作区 Downloads（无工作区存默认目录）</option>
                  <option value="library">Montree 书库默认目录</option>
                  <option value="custom">自定义目录</option>
                </select>
                {form.downloadTarget === 'custom' && (
                  <>
                    <Input
                      value={form.customDownloadDir}
                      onChange={(e) => setForm({ ...form, customDownloadDir: e.target.value })}
                      placeholder="选择或输入目录路径"
                      className="h-8 flex-1 text-xs"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 shrink-0 px-2 text-xs"
                      onClick={() => void handlePickDir()}
                    >
                      选择…
                    </Button>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={form.rememberLastUrl}
                onChange={(e) => setForm({ ...form, rememberLastUrl: e.target.checked })}
                className="size-3.5 accent-primary"
              />
              自动记忆最后成功访问的有效页面地址
            </label>
            {form.id && (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={form.clearLastVisitedUrl}
                  onChange={(e) => setForm({ ...form, clearLastVisitedUrl: e.target.checked })}
                  className="size-3.5 accent-primary"
                />
                保存时清除上次记忆地址（下次从新入口打开）
              </label>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 text-xs"
              onClick={() => setForm(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving}
              className="h-8 text-xs"
              onClick={() => void handleSave()}
            >
              {saving ? '保存中…' : '保存槽位'}
            </Button>
          </div>
        </div>
      )}

      {filteredSlots.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/70 bg-muted/20 px-6 py-10 text-center">
          <Globe className="mx-auto size-8 text-muted-foreground/60" />
          <p className="mt-3 text-sm font-medium">
            {searchQuery.trim() ? '未找到匹配的外部资源槽位' : '还没有配置外部资源槽位'}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            为常用站点创建一个固定槽位，独立保存登录态，入口域名变更时只需修改 URL；下载的电子书可一键导入 Montree 阅读器。
          </p>
          {!form && (
            <Button
              type="button"
              size="sm"
              className="mt-4 h-8 gap-1.5 text-xs"
              onClick={() => setForm(emptyFormState())}
            >
              <Plus className="size-3.5" />
              创建第一个资源槽位
            </Button>
          )}
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {filteredSlots.map((slot) => (
            <div
              key={slot.id}
              data-slot="resource-slot-card"
              data-slot-id={slot.id}
              className="flex flex-col justify-between gap-3 rounded-lg border border-border/70 bg-card p-3.5 transition-colors hover:border-border"
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-medium">{slot.name}</h3>
                    <p className="truncate text-xs text-muted-foreground" title={slot.entryUrl}>
                      入口：{slot.entryUrl}
                    </p>
                  </div>
                  <span
                    className="inline-flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                    title="独立且固定的 Chromium Session 分区"
                  >
                    <ShieldCheck className="size-3 text-emerald-500" />
                    {slot.partition}
                  </span>
                </div>

                {slot.lastVisitedUrl && slot.lastVisitedUrl !== slot.entryUrl && (
                  <p
                    className="truncate text-[11px] text-muted-foreground/85"
                    title={slot.lastVisitedUrl}
                  >
                    记忆落点：{slot.lastVisitedUrl}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  <span>
                    代理：
                    {slot.proxyMode === 'custom'
                      ? slot.proxyUrl
                      : slot.proxyMode === 'direct'
                        ? '直连'
                        : '系统'}
                  </span>
                  <span>·</span>
                  <span>
                    下载至：
                    {slot.downloadTarget === 'workspace'
                      ? '工作区 Downloads（回退默认目录）'
                      : slot.downloadTarget === 'custom'
                        ? '自定义目录'
                        : 'Montree 书库默认目录'}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2.5">
                <Button
                  type="button"
                  size="sm"
                  className="h-7 gap-1 px-2.5 text-xs"
                  onClick={() => void handleOpenSlot(slot.id)}
                >
                  <ExternalLink className="size-3" />
                  打开浏览
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs text-muted-foreground"
                  onClick={() => setForm(formStateFromSlot(slot))}
                >
                  <Pencil className="size-3" />
                  编辑入口
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs text-muted-foreground"
                  title="清除此槽位的 Cookie、LocalStorage 与登录数据"
                  onClick={() => void handleClearSession(slot)}
                >
                  <Eraser className="size-3" />
                  清登录态
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs text-muted-foreground"
                  title="清登录态并清除记忆地址，重置回入口 URL"
                  onClick={() => void handleResetSlot(slot)}
                >
                  <RotateCcw className="size-3" />
                  重置
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`删除槽位：${slot.name}`}
                  className="ml-auto h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                  onClick={() => void handleRemoveSlot(slot)}
                >
                  <Trash2 className="size-3" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {filteredDownloads.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-center gap-2">
            <Download className="size-3.5 text-muted-foreground" />
            <h3 className="text-sm font-semibold">最近下载与自动入库</h3>
            <span className="text-xs text-muted-foreground">{filteredDownloads.length}</span>
          </div>
          <ul className="divide-y divide-border/50 rounded-lg border border-border/60 bg-card">
            {filteredDownloads.slice(0, 20).map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium">{item.fileName}</p>
                  <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                    来自 {item.slotName} ·{' '}
                    {item.state === 'progressing'
                      ? `下载中 ${formatBytes(item.receivedBytes)}${item.totalBytes > 0 ? ` / ${formatBytes(item.totalBytes)}` : ''}`
                      : item.state === 'completed'
                        ? `已完成 · ${formatBytes(item.receivedBytes)}`
                        : item.error || item.state}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {item.state === 'completed' && item.supportedByMontree && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-7 gap-1 px-2.5 text-xs"
                      onClick={() => void handleOpenDownloadInReader(item)}
                    >
                      <BookOpen className="size-3" />
                      在阅读器打开
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1 px-2 text-xs text-muted-foreground"
                    title={item.savePath}
                    onClick={() => void resourceSlotsApi.revealDownloadedFile(item.savePath)}
                  >
                    <FolderOpen className="size-3" />
                    所在目录
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
