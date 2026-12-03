import React, { useEffect, useMemo, useRef } from 'react'
import { BookOpen, Compass, Clock, FolderOpen, Globe, History, Library, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { appApi } from '@/api/app-api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { FeedItem } from '../../../contracts/feed'
import { findFeedSource } from '../../../contracts/feed'
import {
  useLibraryStore,
  useLibraryUi,
  feedItemKey,
  type LibraryPrimaryTab,
  type ReadLaterEntry,
  type ShelfEntry,
} from '@/stores/library-store'
import { FeedStream } from './library/FeedStream'
import { RecentView } from './library/RecentView'
import { ReadLaterView } from './library/ReadLaterView'
import { ResourceSlotsView } from './library/ResourceSlotsView'
import { ShelfView } from './library/ShelfView'
import { extractDomain, getFileExt, getFileName } from './library/format'
import { runViewTransition } from '@/lib/workspace/view-transition'
import { registerReaderContent } from '@/lib/agent/context/reader-content-registry'

export interface LibraryWorkspaceMainProps {
  /** 当前工作区根目录（供外部资源槽位下载目标选项使用） */
  workspaceRoot?: string
  /** 当前底层保持打开的本地文档路径（未卸载） */
  activeFilePath?: string
  /** 当前底层文件是否有未保存草稿 */
  isDirty?: boolean
  /** 当前底层打开的在线阅读器 URL */
  webPageUrl?: string | null
  /** 最近打开的本地文件路径（仅归入「最近阅读」，不伪装为已收藏） */
  recentFiles: string[]
  /** 最近访问的在线 URL（仅归入「最近阅读」，不伪装为已收藏） */
  recentWebUrls?: string[]
  /** 关闭阅读馆，直接回到刚才的文档/阅读现场 */
  onResumeActiveSession: () => void
  /** 在 Montree 在线阅读器中打开指定 URL */
  onOpenWebDoc?: (url: string) => void
  /** 打开指定本地文件 */
  onSelectFile: (path: string) => void
  /** 系统文件对话框导入新书 */
  onOpenFile?: () => void
}

const TABS: Array<{ id: LibraryPrimaryTab; label: string; icon: React.ReactNode }> = [
  { id: 'discover', label: '发现', icon: <Compass className="size-3.5" /> },
  { id: 'shelf', label: '书架', icon: <Library className="size-3.5" /> },
  { id: 'later', label: '稍后阅读', icon: <Clock className="size-3.5" /> },
  { id: 'recent', label: '最近', icon: <History className="size-3.5" /> },
  { id: 'resources', label: '外部资源', icon: <Globe className="size-3.5" /> },
]

export const LibraryWorkspaceMain: React.FC<LibraryWorkspaceMainProps> = ({
  workspaceRoot,
  activeFilePath,
  isDirty = false,
  webPageUrl,
  recentFiles,
  recentWebUrls = [],
  onResumeActiveSession,
  onOpenWebDoc,
  onSelectFile,
  onOpenFile,
}) => {
  const { activeTab, shelfFilter, searchQuery, readLaterItems, shelfItems } = useLibraryUi(
    (s) => ({
      activeTab: s.activeTab,
      shelfFilter: s.shelfFilter,
      searchQuery: s.searchQuery,
      readLaterItems: s.readLaterItems,
      shelfItems: s.shelfItems,
    }),
  )
  const setActiveTab = useLibraryStore((s) => s.setActiveTab)
  const setShelfFilter = useLibraryStore((s) => s.setShelfFilter)
  const setSearchQuery = useLibraryStore((s) => s.setSearchQuery)
  const saveScrollOffset = useLibraryStore((s) => s.saveScrollOffset)
  const setReturnContext = useLibraryStore((s) => s.setReturnContext)
  const toggleShelfItem = useLibraryStore((s) => s.toggleShelfItem)
  const removeShelfItem = useLibraryStore((s) => s.removeShelfItem)
  const removeReadLater = useLibraryStore((s) => s.removeReadLater)

  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const scrollKey = `${activeTab}:${shelfFilter}`

  // 书架 / 稍后阅读 / 最近 / 外部资源 接入统一只读 MCP（发现页由 FeedStream 提供更完整的实时条目列表）
  useEffect(() => {
    if (activeTab === 'discover') return
    const query = searchQuery.trim().toLowerCase()
    const path = `montree://library/${activeTab}`
    const tabTitle = TABS.find((t) => t.id === activeTab)?.label ?? '阅读馆'
    const buildText = (): string => {
      if (activeTab === 'shelf') {
        const rows = shelfItems.filter((item) => {
          if (shelfFilter !== 'all' && item.kind !== shelfFilter) return false
          if (!query) return true
          return (
            item.title.toLowerCase().includes(query) ||
            item.authorOrSource.toLowerCase().includes(query) ||
            item.target.toLowerCase().includes(query)
          )
        })
        const header = `# 阅读馆 · 书架（共 ${rows.length} 项${query ? `，搜索：${searchQuery.trim()}` : ''}）`
        if (rows.length === 0) return `${header}\n\n（当前列表为空）`
        return [
          header,
          '',
          ...rows.map((item, idx) =>
            `${idx + 1}. ${item.title}\n   类型: ${item.format} | 来源/作者: ${item.authorOrSource}${item.points ? ` | ${item.points} 分` : ''}${item.commentsCount ? ` | ${item.commentsCount} 评论` : ''}\n   地址: ${item.target}${item.commentUrl ? `\n   讨论: ${item.commentUrl}` : ''}`,
          ),
        ].join('\n')
      }
      if (activeTab === 'later') {
        const rows = readLaterItems.filter((item) => {
          if (!query) return true
          return (
            item.title.toLowerCase().includes(query) ||
            item.domain.toLowerCase().includes(query) ||
            (item.author ?? '').toLowerCase().includes(query)
          )
        })
        const header = `# 阅读馆 · 稍后阅读（共 ${rows.length} 项${query ? `，搜索：${searchQuery.trim()}` : ''}）`
        if (rows.length === 0) return `${header}\n\n（当前列表为空）`
        return [
          header,
          '',
          ...rows.map((item, idx) =>
            `${idx + 1}. ${item.title}\n   来源: ${item.domain}${item.author ? ` | 作者: ${item.author}` : ''}${item.points ? ` | ${item.points} 分` : ''}${item.commentsCount ? ` | ${item.commentsCount} 评论` : ''}\n   原文: ${item.url}${item.commentUrl ? `\n   讨论: ${item.commentUrl}` : ''}`,
          ),
        ].join('\n')
      }
      if (activeTab === 'recent') {
        const webRows = recentWebUrls.filter((u) => !query || u.toLowerCase().includes(query))
        const fileRows = recentFiles.filter((f) => !query || f.toLowerCase().includes(query))
        const lines: string[] = [`# 阅读馆 · 最近阅读（本地 ${fileRows.length} 项 / 在线 ${webRows.length} 项）`, '']
        if (webRows.length > 0) {
          lines.push('## 最近在线文档')
          webRows.forEach((url, idx) => lines.push(`${idx + 1}. ${url}`))
          lines.push('')
        }
        if (fileRows.length > 0) {
          lines.push('## 最近本地文档')
          fileRows.forEach((fp, idx) => lines.push(`${idx + 1}. ${getFileName(fp)} (${fp})`))
        }
        return lines.join('\n').trim()
      }
      const domText = (scrollContainerRef.current?.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim()
      return `# 阅读馆 · ${tabTitle}\n\n${domText || '（当前列表为空）'}`
    }

    return registerReaderContent({
      filePath: path,
      getCurrentText: buildText,
      getViewportText: buildText,
      getUnits: () => [{ label: `阅读馆 · ${tabTitle}`, level: 1, href: path }],
      getCurrentUnitIndex: () => 0,
      iterateUnits: async function* () {
        yield { label: `阅读馆 · ${tabTitle}`, flatIndex: 0, text: buildText(), href: path }
      },
      getUnitByIndex: (flatIndex) =>
        flatIndex === 0 ? { label: `阅读馆 · ${tabTitle}`, flatIndex: 0, text: buildText(), href: path } : null,
    })
  }, [activeTab, readLaterItems, recentFiles, recentWebUrls, searchQuery, shelfFilter, shelfItems])

  useEffect(() => {
    const element = scrollContainerRef.current
    if (!element) return
    element.scrollTop = useLibraryStore.getState().scrollOffsets[scrollKey] ?? 0
  }, [scrollKey])

  const activeSessionSummary = useMemo(() => {
    if (activeFilePath) {
      const name = getFileName(activeFilePath)
      const ext = getFileExt(name)
      const isBook = /\.(epub|pdf|mobi|azw3)$/i.test(name)
      return {
        label: name,
        badge: isDirty ? `${ext} · 未保存` : isBook ? `${ext} · 阅读中` : `${ext} · 编辑中`,
      }
    }
    if (webPageUrl) return { label: extractDomain(webPageUrl), badge: '在线文档 · 已保留位置' }
    return null
  }, [activeFilePath, isDirty, webPageUrl])

  const openStory = (item: FeedItem) => {
    const target = item.url ?? item.discussionUrl
    const source = findFeedSource(item.source)
    setReturnContext({
      fromLibrary: true,
      tab: 'discover',
      sourceId: item.source,
      feedChannel: useLibraryStore.getState().feedChannel,
      itemTitle: item.title,
      itemKey: feedItemKey(item.source, item.id),
      hnId: item.source === 'hacker-news' ? Number(item.id) : undefined,
      discussionUrl: item.comments > 0 ? item.discussionUrl : undefined,
      discussionSource: source.label,
      discussionCount: item.comments,
      originalUrl: target,
    })
    onOpenWebDoc?.(target)
    onResumeActiveSession()
  }

  const openDiscussion = (item: FeedItem) => {
    const source = findFeedSource(item.source)
    setReturnContext({
      fromLibrary: true,
      tab: 'discover',
      sourceId: item.source,
      feedChannel: useLibraryStore.getState().feedChannel,
      itemTitle: `讨论 · ${item.title}`,
      itemKey: feedItemKey(item.source, item.id),
      hnId: item.source === 'hacker-news' ? Number(item.id) : undefined,
      discussionUrl: item.discussionUrl,
      discussionSource: source.label,
      discussionCount: item.comments,
      originalUrl: item.url ?? item.discussionUrl,
    })
    onOpenWebDoc?.(item.discussionUrl)
    onResumeActiveSession()
  }

  const openShelfEntry = (item: ShelfEntry) => {
    const source = item.sourceId ? findFeedSource(item.sourceId) : null
    setReturnContext({
      fromLibrary: true,
      tab: 'shelf',
      sourceId: item.sourceId,
      feedChannel: useLibraryStore.getState().feedChannel,
      itemTitle: item.title,
      itemKey: item.hnId ? feedItemKey('hacker-news', item.hnId) : undefined,
      hnId: item.hnId,
      discussionUrl: item.commentUrl,
      discussionSource: source?.label,
      discussionCount: item.commentsCount,
      originalUrl: item.target,
    })
    if (/^https?:\/\//i.test(item.target)) onOpenWebDoc?.(item.target)
    else onSelectFile(item.target)
    onResumeActiveSession()
  }

  const openReadLater = (item: ReadLaterEntry) => {
    const source = item.sourceId ? findFeedSource(item.sourceId) : null
    setReturnContext({
      fromLibrary: true,
      tab: 'later',
      sourceId: item.sourceId,
      feedChannel: useLibraryStore.getState().feedChannel,
      itemTitle: item.title,
      itemKey: item.id,
      hnId: item.hnId,
      discussionUrl: item.commentUrl,
      discussionSource: source?.label,
      discussionCount: item.commentsCount,
      originalUrl: item.url,
    })
    onOpenWebDoc?.(item.url)
    onResumeActiveSession()
  }

  const moveReadLaterToShelf = (item: ReadLaterEntry) => {
    const source = item.sourceId ? findFeedSource(item.sourceId) : null
    toggleShelfItem({
      id: item.id,
      kind: 'article',
      sourceId: item.sourceId,
      hnId: item.hnId,
      title: item.title,
      authorOrSource: item.domain,
      domain: item.domain,
      format: source?.label ?? '文章',
      versionOrYear: item.points ? `${item.points} 分` : undefined,
      target: item.url,
      commentUrl: item.commentUrl,
      points: item.points,
      commentsCount: item.commentsCount,
      createdAt: item.createdAt,
    })
    removeReadLater(item.id)
    toast.success('已收藏到书架')
  }

  const toggleRecentShelf = (entry: Omit<ShelfEntry, 'addedAt'>) => {
    const added = toggleShelfItem(entry)
    toast.success(added ? '已收入书架' : '已从书架移除')
  }

  const handleTabChange = (nextTab: LibraryPrimaryTab) => {
    if (nextTab === activeTab) return
    const prevIdx = TABS.findIndex((t) => t.id === activeTab)
    const nextIdx = TABS.findIndex((t) => t.id === nextTab)
    const kind = nextIdx > prevIdx ? 'library-tab-forward' : 'library-tab-backward'
    runViewTransition(kind, () => setActiveTab(nextTab))
  }

  const searchPlaceholder =
    activeTab === 'discover'
      ? '搜索当前资讯列表…'
      : activeTab === 'shelf'
        ? '搜索书架…'
        : activeTab === 'later'
          ? '搜索稍后阅读…'
          : activeTab === 'resources'
            ? '搜索外部资源槽位或下载…'
            : '搜索最近阅读…'

  return (
    <div
      data-testid="library-workspace-main"
      className="flex h-full min-h-0 w-full flex-col bg-editor text-foreground"
    >
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border/60 px-4">
        <Tabs value={activeTab} onValueChange={(value) => handleTabChange(value as LibraryPrimaryTab)}>
          <TabsList variant="line" className="h-9 gap-1">
            {TABS.map((tab) => (
              <TabsTrigger key={tab.id} value={tab.id} className="h-8 gap-1.5 px-2.5 text-[13px]">
                {tab.icon}
                {tab.label}
                {tab.id === 'later' && readLaterItems.length > 0 && (
                  <span className="rounded bg-muted px-1 text-[10px] tabular-nums text-muted-foreground">
                    {readLaterItems.length}
                  </span>
                )}
                {tab.id === 'shelf' && shelfItems.length > 0 && (
                  <span className="rounded bg-muted px-1 text-[10px] tabular-nums text-muted-foreground">
                    {shelfItems.length}
                  </span>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="ml-auto flex min-w-0 items-center gap-2">
          <div className="relative hidden w-56 md:block">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={searchPlaceholder}
              className="h-8 bg-muted/50 pl-8 pr-7 text-[13px]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                title="清空搜索"
                aria-label="清空搜索"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          {onOpenFile && (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 gap-1.5 px-2 text-xs text-muted-foreground"
              onClick={onOpenFile}
            >
              <FolderOpen className="size-3.5" />
              <span className="hidden sm:inline">导入</span>
            </Button>
          )}

          <Button
            variant={activeSessionSummary ? 'secondary' : 'ghost'}
            size="sm"
            className="h-8 max-w-56 gap-1.5 px-2 text-xs"
            onClick={onResumeActiveSession}
            title="保留阅读位置与未保存草稿，返回工作区"
          >
            <BookOpen className="size-3.5 shrink-0" />
            <span className="truncate">
              {activeSessionSummary ? `继续：${activeSessionSummary.label}` : '返回工作区'}
            </span>
          </Button>
        </div>
      </header>

      <div
        ref={scrollContainerRef}
        data-reader-viewport
        data-vt="library-content"
        onScroll={(event) => saveScrollOffset(scrollKey, event.currentTarget.scrollTop)}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto w-full max-w-5xl px-4 py-3">
          {activeTab === 'discover' && (
            <FeedStream
              searchQuery={searchQuery}
              activeSessionSummary={activeSessionSummary}
              onResumeActiveSession={onResumeActiveSession}
              onOpenStory={openStory}
              onOpenDiscussion={openDiscussion}
              onOpenExternal={(url) => {
                void appApi.openExternal(url)
              }}
            />
          )}

          {activeTab === 'shelf' && (
            <ShelfView
              items={shelfItems}
              filter={shelfFilter}
              searchQuery={searchQuery}
              onFilterChange={setShelfFilter}
              onOpen={openShelfEntry}
              onRemove={(item) => {
                removeShelfItem(item.id)
                toast.info('已从书架移除')
              }}
              onImport={onOpenFile}
            />
          )}

          {activeTab === 'later' && (
            <ReadLaterView
              items={readLaterItems}
              searchQuery={searchQuery}
              onOpen={openReadLater}
              onMoveToShelf={moveReadLaterToShelf}
              onRemove={(item) => {
                removeReadLater(item.id)
                toast.info('已从稍后阅读移除')
              }}
              onBrowse={() => handleTabChange('discover')}
            />
          )}

          {activeTab === 'recent' && (
            <RecentView
              recentFiles={recentFiles}
              recentWebUrls={recentWebUrls}
              activeFilePath={activeFilePath}
              webPageUrl={webPageUrl}
              searchQuery={searchQuery}
              shelfItems={shelfItems}
              onSelectFile={onSelectFile}
              onOpenWebDoc={(url) => onOpenWebDoc?.(url)}
              onResumeActiveSession={onResumeActiveSession}
              onToggleShelf={toggleRecentShelf}
            />
          )}

          {activeTab === 'resources' && (
            <ResourceSlotsView
              workspaceRoot={workspaceRoot}
              searchQuery={searchQuery}
            />
          )}
        </div>
      </div>

    </div>
  )
}
