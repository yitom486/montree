import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Download,
  Eraser,
  FolderOpen,
  Home,
  Loader2,
  RotateCcw,
  RotateCw,
  Settings2,
  ShieldCheck,
  X,
} from 'lucide-react'
import { isOk } from '@montree/contracts'
import { resourceSlotsApi } from '@/api/resource-slots-api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import type {
  ResourceBrowserState,
  ResourceDownloadItem,
  ResourceDownloadTarget,
  ResourceProxyMode,
} from '../../../contracts/resource-slots'

interface ResourceBrowserAppProps {
  slotId: string
}

type ActiveOverlay = 'settings' | 'downloads' | null

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export default function ResourceBrowserApp({ slotId }: ResourceBrowserAppProps) {
  const [browserState, setBrowserState] = useState<ResourceBrowserState | null>(null)
  const [addressInput, setAddressInput] = useState('')
  const [addressEditing, setAddressEditing] = useState(false)
  const addressEditingRef = useRef(addressEditing)
  addressEditingRef.current = addressEditing
  const [overlay, setOverlay] = useState<ActiveOverlay>(null)
  const [downloads, setDownloads] = useState<ResourceDownloadItem[]>([])
  const [bannerItem, setBannerItem] = useState<ResourceDownloadItem | null>(null)
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearNotice = useCallback(() => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    setNotice(null)
  }, [])

  const showNotice = useCallback((kind: 'success' | 'error', text: string) => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    setNotice({ kind, text })
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null
      setNotice(null)
    }, 4000)
  }, [])

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current)
      }
    }
  }, [])

  // 可编辑槽位表单（用于设置浮层与加载失败恢复卡）
  const [editName, setEditName] = useState('')
  const [editEntryUrl, setEditEntryUrl] = useState('')
  const [editRememberLastUrl, setEditRememberLastUrl] = useState(true)
  const [editProxyMode, setEditProxyMode] = useState<ResourceProxyMode>('system')
  const [editProxyUrl, setEditProxyUrl] = useState('')
  const [editDownloadTarget, setEditDownloadTarget] = useState<ResourceDownloadTarget>('workspace')
  const [editCustomDir, setEditCustomDir] = useState('')
  const [saving, setSaving] = useState(false)

  const syncEditableFields = useCallback((nextState: ResourceBrowserState) => {
    setEditName(nextState.slot.name)
    setEditEntryUrl(nextState.slot.entryUrl)
    setEditRememberLastUrl(nextState.slot.rememberLastUrl)
    setEditProxyMode(nextState.slot.proxyMode)
    setEditProxyUrl(nextState.slot.proxyUrl ?? '')
    setEditDownloadTarget(nextState.slot.downloadTarget)
    setEditCustomDir(nextState.slot.customDownloadDir ?? '')
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const [stateRes, downloadsRes] = await Promise.all([
        resourceSlotsApi.browserGetState(slotId),
        resourceSlotsApi.listDownloads(),
      ])
      if (cancelled) return
      if (isOk(stateRes)) {
        setBrowserState(stateRes.value)
        if (!addressEditingRef.current) {
          setAddressInput(stateRes.value.currentUrl)
        }
        syncEditableFields(stateRes.value)
      }
      if (isOk(downloadsRes)) {
        setDownloads(downloadsRes.value)
      }
    })()

    const unsubState = resourceSlotsApi.onBrowserState((nextState) => {
      if (nextState.slot.id !== slotId) return
      setBrowserState((prev) => {
        if (!prev || prev.slot.updatedAt !== nextState.slot.updatedAt) {
          syncEditableFields(nextState)
        }
        return nextState
      })
      setAddressInput((prev) => (addressEditingRef.current ? prev : nextState.currentUrl))
    })

    const unsubDownload = resourceSlotsApi.onDownloadEvent((item) => {
      setDownloads((prev) => {
        const rest = prev.filter((entry) => entry.id !== item.id)
        return [item, ...rest].slice(0, 100)
      })
      if (item.slotId === slotId) {
        setBannerItem(item)
      }
    })

    return () => {
      cancelled = true
      unsubState()
      unsubDownload()
    }
  }, [slotId, syncEditableFields])

  const showBottomBar = Boolean(bannerItem && !overlay && !browserState?.loadError)
  const showNoticeBar = Boolean(notice && !overlay && !browserState?.loadError)

  useEffect(() => {
    void resourceSlotsApi.browserCommand(slotId, {
      type: 'set-chrome-layout',
      overlayVisible: overlay !== null,
      topInset: 48 + (showNoticeBar ? 32 : 0),
      bottomInset: showBottomBar ? 44 : 0,
    })
  }, [overlay, showBottomBar, showNoticeBar, slotId])

  const slotDownloads = useMemo(
    () => downloads.filter((item) => item.slotId === slotId),
    [downloads, slotId],
  )

  const handleNavigateSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setAddressEditing(false)
    const res = await resourceSlotsApi.browserCommand(slotId, {
      type: 'navigate',
      url: addressInput,
    })
    if (!isOk(res)) {
      showNotice('error', res.error.message)
    }
  }

  const handleSaveSlotAndReload = async (reloadToEntry = true) => {
    if (saving) return
    setSaving(true)
    try {
      const updated = await resourceSlotsApi.update({
        id: slotId,
        name: editName.trim() || browserState?.slot.name || '外部资源',
        entryUrl: editEntryUrl,
        rememberLastUrl: editRememberLastUrl,
        clearLastVisitedUrl: reloadToEntry,
        proxyMode: editProxyMode,
        proxyUrl: editProxyUrl,
        downloadTarget: editDownloadTarget,
        customDownloadDir: editCustomDir,
      })
      if (!isOk(updated)) {
        showNotice('error', updated.error.message)
        return
      }
      showNotice('success', '已更新槽位配置（原会话容器与 Cookie 保留）')
      setOverlay(null)
      if (reloadToEntry) {
        setAddressInput(updated.value.entryUrl)
        await resourceSlotsApi.browserCommand(slotId, { type: 'home' })
      }
    } finally {
      setSaving(false)
    }
  }

  const handleClearSession = async () => {
    const res = await resourceSlotsApi.clearSession(slotId)
    if (!isOk(res)) {
      showNotice('error', res.error.message)
      return
    }
    showNotice('success', '已清除此槽位登录数据并刷新')
  }

  const handleResetSlot = async () => {
    const res = await resourceSlotsApi.resetSlot(slotId)
    if (!isOk(res)) {
      showNotice('error', res.error.message)
      return
    }
    setOverlay(null)
    showNotice('success', '已重置槽位并回到入口地址')
  }

  const handleOpenDownloaded = async (filePath: string) => {
    const res = await resourceSlotsApi.openDownloadedFile({ filePath, slotId })
    if (!isOk(res)) {
      showNotice('error', res.error.message)
    }
  }

  const loadError = browserState?.loadError ?? null

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground select-none">
      {/* 顶部受信任浏览器控制栏（48px，对应主进程 topInset=48） */}
      <header className="relative flex h-12 shrink-0 items-center gap-1.5 border-b border-border/70 bg-sidebar px-2.5">
        {browserState?.loading ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-primary/20">
            <div className="h-full w-1/3 animate-pulse bg-primary" />
          </div>
        ) : null}
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 rounded-md"
            title="后退"
            aria-label="后退"
            disabled={!browserState?.canGoBack}
            onClick={() => void resourceSlotsApi.browserCommand(slotId, { type: 'back' })}
          >
            <ArrowLeft className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 rounded-md"
            title="前进"
            aria-label="前进"
            disabled={!browserState?.canGoForward}
            onClick={() => void resourceSlotsApi.browserCommand(slotId, { type: 'forward' })}
          >
            <ArrowRight className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 rounded-md"
            title={browserState?.loading ? '停止加载' : '刷新'}
            aria-label={browserState?.loading ? '停止加载' : '刷新'}
            onClick={() =>
              void resourceSlotsApi.browserCommand(slotId, {
                type: browserState?.loading ? 'stop' : 'reload',
              })
            }
          >
            {browserState?.loading ? (
              <X className="size-4" />
            ) : (
              <RotateCw className="size-4" />
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 rounded-md"
            title="回到入口地址"
            aria-label="回到入口地址"
            onClick={() => void resourceSlotsApi.browserCommand(slotId, { type: 'home' })}
          >
            <Home className="size-4" />
          </Button>
        </div>

        <form onSubmit={(e) => void handleNavigateSubmit(e)} className="min-w-0 flex-1">
          <Input
            aria-label="当前浏览地址"
            value={addressInput}
            onFocus={() => setAddressEditing(true)}
            onBlur={() => setAddressEditing(false)}
            onChange={(e) => setAddressInput(e.target.value)}
            placeholder="输入 https:// 网址后按 Enter 访问…"
            className="h-8 bg-background/90 font-mono text-xs"
          />
        </form>

        <div className="flex shrink-0 items-center gap-1">
          {browserState?.slot.partition && (
            <span
              className="hidden items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-2 py-1 font-mono text-[10.5px] text-muted-foreground lg:inline-flex"
              title="固定且隔离的 Chromium 会话分区"
            >
              <ShieldCheck className="size-3 text-emerald-500" />
              {browserState.slot.partition}
            </span>
          )}
          <Button
            type="button"
            variant={overlay === 'settings' ? 'secondary' : 'ghost'}
            size="sm"
            className="h-8 gap-1 px-2 text-xs"
            onClick={() => setOverlay((prev) => (prev === 'settings' ? null : 'settings'))}
          >
            <Settings2 className="size-3.5" />
            <span className="hidden sm:inline">槽位设置</span>
          </Button>
          <Button
            type="button"
            variant={overlay === 'downloads' ? 'secondary' : 'ghost'}
            size="sm"
            className="h-8 gap-1 px-2 text-xs"
            onClick={() => setOverlay((prev) => (prev === 'downloads' ? null : 'downloads'))}
          >
            <Download className="size-3.5" />
            <span className="hidden sm:inline">下载</span>
            {slotDownloads.length > 0 && (
              <span className="rounded bg-muted px-1 text-[10px] tabular-nums">
                {slotDownloads.length}
              </span>
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            title="清除此槽位 Cookie 与站点登录态"
            onClick={() => void handleClearSession()}
          >
            <Eraser className="size-3.5" />
            <span className="hidden md:inline">清除登录</span>
          </Button>
        </div>
      </header>

      {/* 原生通知条（避免浮层 toast 被原生 WebContentsView 合成层裁切） */}
      {notice && (
        <div
          data-testid="resource-browser-notice"
          role="status"
          className={cn(
            'flex h-8 shrink-0 items-center justify-between gap-2 border-b px-3 text-xs',
            notice.kind === 'error'
              ? 'border-destructive/30 bg-destructive/15 text-destructive'
              : 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
          )}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {notice.kind === 'error' ? (
              <AlertTriangle className="size-3.5 shrink-0" />
            ) : (
              <CheckCircle2 className="size-3.5 shrink-0" />
            )}
            <span className="truncate">{notice.text}</span>
          </div>
          <button
            type="button"
            onClick={clearNotice}
            aria-label="关闭提示"
            className="rounded p-0.5 opacity-70 transition-opacity hover:opacity-100"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {/* 主区域：默认透明交给原生 WebContentsView 绘制；打开设置/下载或加载失败时由主进程隐藏 WebContentsView 并显示对应面板 */}
      <main className="relative min-h-0 flex-1 overflow-y-auto">
        {overlay === 'settings' ? (
          <div data-testid="resource-browser-settings" className="mx-auto max-w-xl space-y-4 p-6">
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-base font-semibold">槽位配置与入口更换</h1>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  修改入口域名不会改变固定分区（{browserState?.slot.partition ?? slotId}），已有 Cookie 与存储数据保持原容器。
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="关闭设置"
                onClick={() => setOverlay(null)}
              >
                <X className="size-4" />
              </Button>
            </div>

            <div className="space-y-3 rounded-lg border border-border bg-card p-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium">资源名称</span>
                <Input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="h-8 text-xs"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium">入口地址</span>
                <Input
                  value={editEntryUrl}
                  onChange={(e) => setEditEntryUrl(e.target.value)}
                  placeholder="https://example.org"
                  className="h-8 font-mono text-xs"
                />
              </label>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <span className="text-xs font-medium">代理设置</span>
                  <select
                    aria-label="槽位代理模式"
                    value={editProxyMode}
                    onChange={(e) => setEditProxyMode(e.target.value as ResourceProxyMode)}
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs outline-none"
                  >
                    <option value="system">跟随系统代理</option>
                    <option value="direct">直连</option>
                    <option value="custom">自定义代理</option>
                  </select>
                </div>
                {editProxyMode === 'custom' && (
                  <label className="space-y-1">
                    <span className="text-xs font-medium">自定义代理地址</span>
                    <Input
                      value={editProxyUrl}
                      onChange={(e) => setEditProxyUrl(e.target.value)}
                      placeholder="socks5://127.0.0.1:7897"
                      className="h-8 text-xs"
                    />
                  </label>
                )}
              </div>

              <div className="space-y-1">
                <span className="text-xs font-medium">下载保存目标</span>
                <div className="flex items-center gap-2">
                  <select
                    aria-label="槽位下载目标"
                    value={editDownloadTarget}
                    onChange={(e) =>
                      setEditDownloadTarget(e.target.value as ResourceDownloadTarget)
                    }
                    className="h-8 rounded-md border border-input bg-background px-2 text-xs outline-none"
                  >
                    <option value="workspace">优先当前工作区 Downloads（无工作区存默认目录）</option>
                    <option value="library">Montree 书库默认目录</option>
                    <option value="custom">自定义目录</option>
                  </select>
                  {editDownloadTarget === 'custom' && (
                    <Input
                      value={editCustomDir}
                      onChange={(e) => setEditCustomDir(e.target.value)}
                      className="h-8 flex-1 text-xs"
                    />
                  )}
                </div>
              </div>

              <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={editRememberLastUrl}
                  onChange={(e) => setEditRememberLastUrl(e.target.checked)}
                  className="size-3.5 accent-primary"
                />
                自动记住最后成功访问的有效页面地址
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1 text-xs text-muted-foreground"
                  onClick={() => void handleResetSlot()}
                >
                  <RotateCcw className="size-3.5" />
                  重置槽位与登录态
                </Button>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={() => setOverlay(null)}
                  >
                    返回网页
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={saving}
                    className="h-8 text-xs"
                    onClick={() => void handleSaveSlotAndReload(true)}
                  >
                    {saving ? '保存中…' : '保存入口并打开'}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        ) : overlay === 'downloads' ? (
          <div data-testid="resource-browser-downloads" className="mx-auto max-w-2xl space-y-4 p-6">
            <div className="flex items-center justify-between">
              <h1 className="text-base font-semibold">本槽位下载记录</h1>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="关闭下载列表"
                onClick={() => setOverlay(null)}
              >
                <X className="size-4" />
              </Button>
            </div>
            {slotDownloads.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
                暂无下载记录。在网页中点击下载电子书或文档时，会自动保存并通知导入 Montree 阅读器。
              </p>
            ) : (
              <ul className="divide-y divide-border/60 rounded-lg border border-border bg-card">
                {slotDownloads.map((item) => (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium">{item.fileName}</p>
                      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        {item.state === 'progressing'
                          ? `下载中 ${formatBytes(item.receivedBytes)}${item.totalBytes > 0 ? ` / ${formatBytes(item.totalBytes)}` : ''}`
                          : item.state === 'completed'
                            ? `已完成 · ${formatBytes(item.receivedBytes)}`
                            : item.error || item.state}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {item.state === 'completed' && item.supportedByMontree && (
                        <Button
                          type="button"
                          size="sm"
                          className="h-7 gap-1 px-2.5 text-xs"
                          onClick={() => void handleOpenDownloaded(item.savePath)}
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
                        onClick={() => void resourceSlotsApi.revealDownloadedFile(item.savePath)}
                      >
                        <FolderOpen className="size-3" />
                        目录
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : loadError ? (
          <div
            data-testid="resource-browser-recovery"
            className="mx-auto flex h-full max-w-lg flex-col justify-center p-6"
          >
            <div className="space-y-4 rounded-xl border border-border bg-card p-6 shadow-sm">
              <div className="flex items-start gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-500">
                  <AlertTriangle className="size-5" />
                </span>
                <div className="min-w-0">
                  <h1 className="text-sm font-semibold">无法访问当前入口地址</h1>
                  <p className="mt-1 break-all text-xs text-muted-foreground">
                    {loadError.validatedUrl}（错误码 {loadError.errorCode}：{loadError.errorDescription}）
                  </p>
                </div>
              </div>

              <div className="space-y-3 border-t border-border/50 pt-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium">
                    更新入口地址（槽位 {browserState?.slot.partition} 保持不变）
                  </span>
                  <Input
                    aria-label="新入口地址"
                    value={editEntryUrl}
                    onChange={(e) => setEditEntryUrl(e.target.value)}
                    placeholder="https://example.org"
                    className="h-8 font-mono text-xs"
                  />
                </label>

                <div className="flex items-center gap-2">
                  <select
                    aria-label="恢复代理模式"
                    value={editProxyMode}
                    onChange={(e) => setEditProxyMode(e.target.value as ResourceProxyMode)}
                    className="h-8 rounded-md border border-input bg-background px-2 text-xs outline-none"
                  >
                    <option value="system">跟随系统代理</option>
                    <option value="direct">直连</option>
                    <option value="custom">自定义代理</option>
                  </select>
                  {editProxyMode === 'custom' && (
                    <Input
                      value={editProxyUrl}
                      onChange={(e) => setEditProxyUrl(e.target.value)}
                      placeholder="socks5://127.0.0.1:7897"
                      className="h-8 flex-1 text-xs"
                    />
                  )}
                </div>

                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={() => void resourceSlotsApi.browserCommand(slotId, { type: 'home' })}
                  >
                    返回原入口重试
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={saving}
                    className="h-8 text-xs"
                    onClick={() => void handleSaveSlotAndReload(true)}
                  >
                    {saving ? '保存中…' : '保存入口并重试'}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </main>

      {/* 底部下载状态条（44px，对应主进程 bottomInset=44） */}
      {showBottomBar && bannerItem && (
        <footer
          data-testid="resource-browser-download-bar"
          className={cn(
            'flex h-11 shrink-0 items-center justify-between gap-3 border-t border-border/70 bg-sidebar px-3 text-xs',
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            {bannerItem.state === 'progressing' ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
            ) : (
              <Download className="size-3.5 shrink-0 text-emerald-500" />
            )}
            <span className="truncate font-medium">{bannerItem.fileName}</span>
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {bannerItem.state === 'progressing'
                ? bannerItem.totalBytes > 0
                  ? `${Math.round((bannerItem.receivedBytes / bannerItem.totalBytes) * 100)}%`
                  : formatBytes(bannerItem.receivedBytes)
                : bannerItem.state === 'completed'
                  ? `已下载（${formatBytes(bannerItem.receivedBytes)}）`
                  : bannerItem.error || bannerItem.state}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {bannerItem.state === 'completed' && bannerItem.supportedByMontree && (
              <Button
                type="button"
                size="sm"
                className="h-7 gap-1 px-2.5 text-xs"
                onClick={() => void handleOpenDownloaded(bannerItem.savePath)}
              >
                <BookOpen className="size-3" />
                在阅读器打开
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() => void resourceSlotsApi.revealDownloadedFile(bannerItem.savePath)}
            >
              打开目录
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7"
              aria-label="关闭下载条"
              onClick={() => setBannerItem(null)}
            >
              <X className="size-3.5" />
            </Button>
          </div>
        </footer>
      )}
    </div>
  )
}
