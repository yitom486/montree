import { useEffect, useRef, useState } from 'react'
import {
  BookOpen,
  Bot,
  Bug,
  ChevronDown,
  Cloud,
  FileEdit,
  SlidersHorizontal,
  Volume2,
  type LucideIcon,
} from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import {
  AUTO_SAVE_INTERVAL_OPTIONS,
  DEFAULT_VIEW_MODE_OPTIONS,
  EDITOR_FONT_SIZE_OPTION_LABELS,
  PREVIEW_DEBOUNCE_OPTIONS,
  READER_FONT_SIZE_OPTION_LABELS,
  READER_LINE_HEIGHT_OPTION_LABELS,
  RECENT_FILES_LIMIT_OPTIONS,
  TAB_SIZE_OPTION_LABELS,
  TRANSLATION_TARGET_OPTIONS,
  PDF_OCR_SCALE_OPTION_LABELS,
  WEB_DOC_DEFAULT_VIEW_MODE_OPTIONS,
  useAppSettingsStore,
  type AutoSaveIntervalMs,
  type EditorFontSize,
  type EditorTabSize,
  type PreviewDebounceMs,
  type RecentFilesLimit,
  type ReaderFontSize,
  type ReaderLineHeight,
  type PdfOcrScale,
  type TranslationTargetLang,
  type WebDocDefaultViewMode,
} from '@/stores/app-settings-store'
import { useEditorUiStore, type EditorViewMode } from '@/stores/editor-ui-store'
import { useTranslationConfig } from '@/hooks/reader/useTranslationConfig'
import { useAcpRuntimeDiscovery } from '@/hooks/agent/useAcpRuntimeDiscovery'
import { AgentAuthDialog } from '@/components/agent/AgentAuthDialog'
import { findMontreeAcpRuntime } from '@/lib/agent/acp-runtimes'
import { TRANSLATION_LOWEST_THOUGHT, TRANSLATION_DEFAULT_THOUGHT } from '@/lib/agent/translation-config'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { appApi } from '@/api/app-api'
import { clearAllPdfOcrCache } from '@/api/ocr-api'
import { useOcrComponent } from '@/hooks/reader/useOcrComponent'
import { SyncSettingsSection } from './SyncSettingsSection'
import { TtsSettingsSection } from './TtsSettingsSection'
import { InlineCompletionProviderSettings } from './InlineCompletionProviderSettings'
import { AgentSettingsSection } from './AgentSettingsSection'
import { AppearanceSettingsSection } from './AppearanceSettingsSection'
import { OptionButtons, SettingRow, ToggleSwitch } from './SettingsPrimitives'
import { isWslPath } from '@montree/contracts'
import { toast } from 'sonner'

export type SettingsTabId = 'general' | 'editor' | 'reader' | 'tts' | 'ai' | 'sync' | 'debug'

interface SettingsTabItem {
  id: SettingsTabId
  label: string
  description: string
  icon: LucideIcon
}

const SETTINGS_TABS: readonly SettingsTabItem[] = [
  { id: 'general', label: '通用与外观', description: '主题配色、文件历史、启动恢复与关于', icon: SlidersHorizontal },
  { id: 'editor', label: '编辑器', description: '自动保存、默认视图、预览防抖与编辑排版', icon: FileEdit },
  { id: 'reader', label: '阅读与 OCR', description: '电子书字号行距、在线网页默认模式与 PDF OCR 识别选项', icon: BookOpen },
  { id: 'tts', label: '语音朗读', description: 'TTS 引擎服务、音色、倍速、文本降噪与缓存', icon: Volume2 },
  { id: 'ai', label: 'AI 与 Agent', description: '运行时与代理、AI 编辑补全及划词翻译设置', icon: Bot },
  { id: 'sync', label: '云同步', description: 'WebDAV 同步服务连接与记录同步', icon: Cloud },
  { id: 'debug', label: '诊断与调试', description: '控制台日志、开发者工具与会话错误日志', icon: Bug },
] as const

interface SettingsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenErrorLog: () => void
  onOpenAbout: () => void
  initialTab?: SettingsTabId
}

function TranslationConfigMenu({ label, value, options, disabled, fallbackLabel = '所选配置已不可用', onChange }: {
  label: string
  value: string
  options: Array<{ value: string; name: string }>
  disabled: boolean
  fallbackLabel?: string
  onChange: (value: string) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" aria-label={label} disabled={disabled} className="max-w-56 gap-2">
          <span className="truncate">{options.find((option) => option.value === value)?.name ?? fallbackLabel}</span>
          <ChevronDown className="size-3.5 shrink-0" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-72 max-w-[calc(100vw-2rem)] overflow-y-auto">
        <DropdownMenuRadioGroup value={value} onValueChange={onChange} aria-label={label}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value} className="max-w-80 whitespace-normal break-words text-xs">
              {option.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function SettingsDialog({
  open,
  onOpenChange,
  onOpenErrorLog,
  onOpenAbout,
  initialTab = 'general',
}: SettingsDialogProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab)
  const contentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab)
    }
  }, [open, initialTab])

  useEffect(() => {
    if (contentRef.current) {
      contentRef.current.scrollTop = 0
    }
  }, [activeTab])

  const autoSaveEnabled = useAppSettingsStore((state) => state.autoSaveEnabled)
  const autoSaveIntervalMs = useAppSettingsStore((state) => state.autoSaveIntervalMs)
  const maxRecentFiles = useAppSettingsStore((state) => state.maxRecentFiles)
  const recentFiles = useAppSettingsStore((state) => state.recentFiles)
  const setAutoSaveEnabled = useAppSettingsStore((state) => state.setAutoSaveEnabled)
  const setAutoSaveIntervalMs = useAppSettingsStore((state) => state.setAutoSaveIntervalMs)
  const setMaxRecentFiles = useAppSettingsStore((state) => state.setMaxRecentFiles)
  const clearRecentFiles = useAppSettingsStore((state) => state.clearRecentFiles)
  const defaultViewMode = useAppSettingsStore((state) => state.defaultViewMode)
  const previewDebounceMs = useAppSettingsStore((state) => state.previewDebounceMs)
  const restoreLastFileOnStartup = useAppSettingsStore((state) => state.restoreLastFileOnStartup)
  const restoreWorkspaceOnStartup = useAppSettingsStore((state) => state.restoreWorkspaceOnStartup)
  const lastWorkspaceRoot = useAppSettingsStore((state) => state.lastWorkspaceRoot)
  const setDefaultViewMode = useAppSettingsStore((state) => state.setDefaultViewMode)
  const setPreviewDebounceMs = useAppSettingsStore((state) => state.setPreviewDebounceMs)
  const setRestoreLastFileOnStartup = useAppSettingsStore((state) => state.setRestoreLastFileOnStartup)
  const setRestoreWorkspaceOnStartup = useAppSettingsStore((state) => state.setRestoreWorkspaceOnStartup)
  const tabSize = useAppSettingsStore((state) => state.tabSize)
  const editorFontSize = useAppSettingsStore((state) => state.editorFontSize)
  const setTabSize = useAppSettingsStore((state) => state.setTabSize)
  const setEditorFontSize = useAppSettingsStore((state) => state.setEditorFontSize)
  const readerFontSize = useAppSettingsStore((state) => state.readerFontSize)
  const readerLineHeight = useAppSettingsStore((state) => state.readerLineHeight)
  const setReaderFontSize = useAppSettingsStore((state) => state.setReaderFontSize)
  const setReaderLineHeight = useAppSettingsStore((state) => state.setReaderLineHeight)
  const webDocDefaultViewMode = useAppSettingsStore((state) => state.webDocDefaultViewMode)
  const setWebDocDefaultViewMode = useAppSettingsStore((state) => state.setWebDocDefaultViewMode)
  const pdfOcrBackgroundPrefetch = useAppSettingsStore((state) => state.pdfOcrBackgroundPrefetch)
  const setPdfOcrBackgroundPrefetch = useAppSettingsStore((state) => state.setPdfOcrBackgroundPrefetch)
  const pdfOcrAgentAutoOcr = useAppSettingsStore((state) => state.pdfOcrAgentAutoOcr)
  const setPdfOcrAgentAutoOcr = useAppSettingsStore((state) => state.setPdfOcrAgentAutoOcr)
  const translationTargetLang = useAppSettingsStore((state) => state.translationTargetLang)
  const setTranslationTargetLang = useAppSettingsStore((state) => state.setTranslationTargetLang)
  const setTranslationModel = useAppSettingsStore((state) => state.setTranslationModel)
  const setTranslationThought = useAppSettingsStore((state) => state.setTranslationThought)
  const setTranslationRuntime = useAppSettingsStore((state) => state.setTranslationRuntime)
  const [translationAuthOpen, setTranslationAuthOpen] = useState(false)

  // 仅当 AI 分类打开时探测翻译模型，避免打开其它设置页时无谓拉起 Agent
  const aiTabActive = open && activeTab === 'ai'
  const readerTabActive = open && activeTab === 'reader'
  const translationConfig = useTranslationConfig(aiTabActive)
  const { catalog: runtimeCatalog } = useAcpRuntimeDiscovery({
    enabled: aiTabActive,
    autoAdoptPreferred: false,
  })
  const translationRuntimeOptions = runtimeCatalog.all.map((runtime) => ({ value: runtime.id, name: runtime.name }))
  if (!translationRuntimeOptions.some((runtime) => runtime.value === translationConfig.runtimeId)) {
    translationRuntimeOptions.push({
      value: translationConfig.runtimeId,
      name: findMontreeAcpRuntime(translationConfig.runtimeId)?.name ?? translationConfig.runtimeId,
    })
  }
  const pdfOcrScale = useAppSettingsStore((state) => state.pdfOcrScale)
  const setPdfOcrScale = useAppSettingsStore((state) => state.setPdfOcrScale)
  const verboseRendererLogs = useAppSettingsStore((state) => state.verboseRendererLogs)
  const setVerboseRendererLogs = useAppSettingsStore((state) => state.setVerboseRendererLogs)
  const aiEditReviewMode = useAppSettingsStore((state) => state.aiEditReviewMode)
  const setAiEditReviewMode = useAppSettingsStore((state) => state.setAiEditReviewMode)
  const aiInlineCompletion = useAppSettingsStore((state) => state.aiInlineCompletion)
  const setAiInlineCompletion = useAppSettingsStore((state) => state.setAiInlineCompletion)
  const [clearingOcrCache, setClearingOcrCache] = useState(false)
  const {
    status: ocrComponentStatus,
    loading: ocrComponentLoading,
    download: downloadOcrComponent,
    cancel: cancelOcrComponentDownload,
  } = useOcrComponent(readerTabActive)

  const ocrComponentPhaseLabel =
    ocrComponentStatus.phase === 'ready'
      ? '已就绪'
      : ocrComponentStatus.phase === 'downloading'
        ? `${ocrComponentStatus.progress}%`
        : ocrComponentStatus.phase === 'error'
          ? '失败'
          : '未安装'

  const handleClearAllOcrCache = async () => {
    if (
      !window.confirm(
        '将清除所有 PDF 的正文页与目录 OCR 缓存。已打开的文件需重新识别，是否继续？',
      )
    ) {
      return
    }
    setClearingOcrCache(true)
    try {
      const result = await clearAllPdfOcrCache()
      if (result.ok) {
        toast.success('已清除全部 OCR 缓存')
      } else {
        toast.error(result.error.message)
      }
    } finally {
      setClearingOcrCache(false)
    }
  }

  const recentLimitOptions = RECENT_FILES_LIMIT_OPTIONS.map((value) => ({
    value,
    label: String(value),
  }))

  const activeMeta = SETTINGS_TABS.find((tab) => tab.id === activeTab) ?? SETTINGS_TABS[0]

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowRight'
    ) {
      return
    }
    event.preventDefault()
    const delta = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1
    const nextIndex = (currentIndex + delta + SETTINGS_TABS.length) % SETTINGS_TABS.length
    const nextTab = SETTINGS_TABS[nextIndex]!
    setActiveTab(nextTab.id)
    const targetButton = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(
      `[data-settings-tab="${nextTab.id}"]`,
    )
    targetButton?.focus()
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(82vh,680px)] w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl">
        <DialogHeader className="shrink-0 border-b border-border/60 px-6 py-4">
          <DialogTitle>设置</DialogTitle>
          <DialogDescription>按功能域分类浏览偏好设置，所有修改自动保存到本地。</DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden sm:flex-row">
          <nav
            role="tablist"
            aria-label="设置分类"
            className="flex shrink-0 flex-row gap-1 overflow-x-auto border-b border-border/60 bg-muted/20 px-3 py-2 sm:w-48 sm:flex-col sm:overflow-y-auto sm:border-r sm:border-b-0 sm:p-2.5"
          >
            {SETTINGS_TABS.map((tab, index) => {
              const Icon = tab.icon
              const selected = activeTab === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  data-settings-tab={tab.id}
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, index)}
                  className={cn(
                    'flex shrink-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    selected
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                  )}
                >
                  <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{tab.label}</span>
                </button>
              )
            })}
          </nav>

          <div
            ref={contentRef}
            role="tabpanel"
            aria-label={activeMeta.label}
            className="min-w-0 flex-1 overflow-y-auto px-6 py-4"
          >
            <div className="mb-3 border-b border-border/40 pb-2.5">
              <h2 className="text-sm font-semibold text-foreground">{activeMeta.label}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">{activeMeta.description}</p>
            </div>

            {activeTab === 'general' ? (
              <div className="space-y-4">
                <AppearanceSettingsSection />

                <Separator />

                <section>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">文件与启动</h3>
                  <SettingRow title="最近文件数量" description={`当前已记录 ${recentFiles.length} 个路径`}>
                    <OptionButtons<RecentFilesLimit>
                      value={maxRecentFiles}
                      options={recentLimitOptions}
                      onChange={setMaxRecentFiles}
                    />
                  </SettingRow>
                  <SettingRow title="清除最近记录" description="不影响磁盘上的实际文件。">
                    <Button type="button" size="xs" variant="outline" onClick={clearRecentFiles}>
                      清除
                    </Button>
                  </SettingRow>
                  <SettingRow
                    title="启动时恢复上次文件与网页"
                    description="重启或更新后自动回到上次打开的文档、电子书或在线网页（有未保存草稿时优先恢复草稿）。"
                  >
                    <ToggleSwitch
                      checked={restoreLastFileOnStartup}
                      onChange={setRestoreLastFileOnStartup}
                      label="启动时恢复上次文件与网页"
                    />
                  </SettingRow>
                  <SettingRow
                    title="启动时恢复工作区与远程环境"
                    description="下次启动时自动重新连接并打开上次的工作区（含 WSL / 远程环境）。关闭后下次启动将处于独立模式。"
                  >
                    <ToggleSwitch
                      checked={restoreWorkspaceOnStartup}
                      onChange={setRestoreWorkspaceOnStartup}
                      label="启动时恢复工作区与远程环境"
                    />
                  </SettingRow>
                  {lastWorkspaceRoot && isWslPath(lastWorkspaceRoot) ? (
                    <SettingRow
                      title="已连接的远程环境"
                      description={`当前记录路径: ${lastWorkspaceRoot}`}
                    >
                      <Button
                        type="button"
                        size="xs"
                        variant="destructive"
                        onClick={() => {
                          useAppSettingsStore.getState().setLastWorkspaceRoot(undefined)
                          toast.success('已清除远程连接记忆，下次启动不会自动重连')
                        }}
                      >
                        清除自动连接记忆
                      </Button>
                    </SettingRow>
                  ) : null}
                </section>

                <Separator />

                <section>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">应用</h3>
                  <SettingRow title="检查更新" description="从 GitHub Release 获取新版本（打包版支持一键安装）。">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        onOpenChange(false)
                        onOpenAbout()
                      }}
                    >
                      关于
                    </Button>
                  </SettingRow>
                </section>
              </div>
            ) : null}

            {activeTab === 'editor' ? (
              <section>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">编辑器</h3>
                <SettingRow
                  title="自动保存"
                  description="仅对已保存到磁盘的文件生效；未命名文档需先另存为。"
                >
                  <ToggleSwitch
                    checked={autoSaveEnabled}
                    onChange={setAutoSaveEnabled}
                    label="自动保存"
                  />
                </SettingRow>
                <SettingRow title="自动保存间隔" description={autoSaveEnabled ? '按设定间隔写入文件' : '启用自动保存后可配置'}>
                  <OptionButtons<AutoSaveIntervalMs>
                    value={autoSaveIntervalMs}
                    options={AUTO_SAVE_INTERVAL_OPTIONS}
                    onChange={setAutoSaveIntervalMs}
                  />
                </SettingRow>
                <SettingRow title="默认视图模式" description="无历史记录的新文档或文件首次打开时使用。">
                  <OptionButtons<EditorViewMode>
                    value={defaultViewMode}
                    options={DEFAULT_VIEW_MODE_OPTIONS}
                    onChange={setDefaultViewMode}
                  />
                </SettingRow>
                <SettingRow title="预览刷新延迟" description="停止输入后更新预览的等待时间。">
                  <OptionButtons<PreviewDebounceMs>
                    value={previewDebounceMs}
                    options={PREVIEW_DEBOUNCE_OPTIONS}
                    onChange={setPreviewDebounceMs}
                  />
                </SettingRow>
                <SettingRow title="Tab 宽度" description="影响缩进显示与 Tab 键插入的空格数。">
                  <OptionButtons<EditorTabSize>
                    value={tabSize}
                    options={TAB_SIZE_OPTION_LABELS}
                    onChange={setTabSize}
                  />
                </SettingRow>
                <SettingRow title="编辑器字号" description="仅作用于 CodeMirror 编辑区。">
                  <OptionButtons<EditorFontSize>
                    value={editorFontSize}
                    options={EDITOR_FONT_SIZE_OPTION_LABELS}
                    onChange={setEditorFontSize}
                  />
                </SettingRow>
              </section>
            ) : null}

            {activeTab === 'reader' ? (
              <section>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">阅读与 OCR</h3>
                <SettingRow title="电子书字号" description="作用于 EPUB、MOBI、AZW3 和 AZW 正文；顶部工具栏也可快速调整。">
                  <OptionButtons<ReaderFontSize>
                    value={readerFontSize}
                    options={READER_FONT_SIZE_OPTION_LABELS}
                    onChange={setReaderFontSize}
                  />
                </SettingRow>
                <SettingRow title="电子书行距" description="作用于 EPUB、MOBI、AZW3 和 AZW 正文。">
                  <OptionButtons<ReaderLineHeight>
                    value={readerLineHeight}
                    options={READER_LINE_HEIGHT_OPTION_LABELS}
                    onChange={setReaderLineHeight}
                  />
                </SettingRow>
                <SettingRow
                  title="在线网页默认模式"
                  description="自动判断：文章与文档页进入纯净阅读，ChatGPT/Claude 等 Web 应用与站点首页直接进入原网页。"
                >
                  <OptionButtons<WebDocDefaultViewMode>
                    value={webDocDefaultViewMode}
                    options={WEB_DOC_DEFAULT_VIEW_MODE_OPTIONS}
                    onChange={setWebDocDefaultViewMode}
                  />
                </SettingRow>
                <SettingRow
                  title="OCR 组件"
                  description={
                    ocrComponentStatus.message ??
                    (ocrComponentStatus.phase === 'ready'
                      ? '识别引擎已就绪（PP-OCR 内置中英文字库，可离线识别）。'
                      : '首次识别前需下载（不会自动开始）。')
                  }
                >
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <span className="text-xs text-muted-foreground">
                      {ocrComponentPhaseLabel}
                      {!ocrComponentStatus.runtimeReady && ocrComponentStatus.phase !== 'ready'
                        ? ' · 缺运行时'
                        : ''}
                    </span>
                    {ocrComponentStatus.phase === 'downloading' ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => void cancelOcrComponentDownload()}
                      >
                        取消
                      </Button>
                    ) : ocrComponentStatus.phase !== 'ready' ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={ocrComponentLoading}
                        onClick={() => {
                          void downloadOcrComponent().then((result) => {
                            if (!result.ok && result.error.code !== 'CANCELLED') {
                              toast.error(result.error.message)
                            } else if (result.ok) {
                              toast.success('OCR 组件已就绪')
                            }
                          })
                        }}
                      >
                        {ocrComponentLoading ? '下载中…' : '下载'}
                      </Button>
                    ) : null}
                  </div>
                </SettingRow>
                <SettingRow
                  title="PDF 后台预识别"
                  description="扫描版 PDF 在后台识别当前章邻近页，减少翻页等待；默认关闭，不打开文件即全书识别。"
                >
                  <ToggleSwitch
                    checked={pdfOcrBackgroundPrefetch}
                    onChange={setPdfOcrBackgroundPrefetch}
                    label="PDF 后台预识别"
                  />
                </SettingRow>
                <SettingRow
                  title="PDF OCR 精度"
                  description="越高识别越清晰但更慢；修改后建议清除 OCR 缓存并重新识别。"
                >
                  <OptionButtons<PdfOcrScale>
                    value={pdfOcrScale}
                    options={PDF_OCR_SCALE_OPTION_LABELS}
                    onChange={setPdfOcrScale}
                  />
                </SettingRow>
                <SettingRow
                  title="Agent 自动识别"
                  description="Agent 读扫描版正文时自动 OCR 未识别页；关闭后需手动点工具栏「识别本页」。"
                >
                  <ToggleSwitch
                    checked={pdfOcrAgentAutoOcr}
                    onChange={setPdfOcrAgentAutoOcr}
                    label="Agent 自动识别"
                  />
                </SettingRow>
                <SettingRow
                  title="清除 OCR 缓存"
                  description="删除所有已保存的 PDF 正文页与目录识别结果；识别引擎保留在本地。"
                >
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={clearingOcrCache}
                    onClick={() => void handleClearAllOcrCache()}
                  >
                    {clearingOcrCache ? '清除中…' : '全部清除'}
                  </Button>
                </SettingRow>
              </section>
            ) : null}

            {activeTab === 'tts' ? <TtsSettingsSection /> : null}

            {activeTab === 'ai' ? (
              <div className="space-y-4">
                <AgentSettingsSection active={aiTabActive} />

                <Separator />

                <section>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">AI 编辑</h3>
                  <SettingRow
                    title="审阅模式"
                    description="Agent 直接改写 Markdown / Typst 时，先显示为修改建议，由你逐条接受或拒绝。"
                  >
                    <ToggleSwitch checked={aiEditReviewMode} onChange={setAiEditReviewMode} label="审阅模式" />
                  </SettingRow>
                  <SettingRow
                    title="行内补全"
                    description="停顿后在光标处显示灰色续写建议：Tab 接受、Ctrl/Cmd+→ 逐词接受、Esc 忽略、Alt+] 切换候选。默认使用 Agent 的自定义模型供应商，也可以单独配置补全模型。可在状态栏为单个文件关闭。"
                  >
                    <ToggleSwitch checked={aiInlineCompletion} onChange={setAiInlineCompletion} label="行内补全" />
                  </SettingRow>
                  <InlineCompletionProviderSettings />
                </section>

                <Separator />

                <section>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">AI 阅读</h3>
                  <SettingRow
                    title="划词翻译"
                    description="选中文字后点「翻译」，自动识别源语言。目标语言、模型与思考档独立保存。"
                  >
                    <OptionButtons<TranslationTargetLang>
                      value={translationTargetLang}
                      options={TRANSLATION_TARGET_OPTIONS.map((item) => ({ value: item.value, label: item.label }))}
                      onChange={setTranslationTargetLang}
                    />
                  </SettingRow>
                  <SettingRow
                    title="翻译 Agent"
                    description="单独选择翻译 Agent，自动读取可用模型。未安装或未登录不影响正常阅读与主聊天。"
                  >
                    <TranslationConfigMenu
                      label="翻译 Agent"
                      value={translationConfig.runtimeId}
                      options={translationRuntimeOptions}
                      disabled={false}
                      onChange={setTranslationRuntime}
                    />
                  </SettingRow>
                  <SettingRow
                    title="翻译模型"
                    description="可选择轻量模型，下一次翻译生效。模型列表来自当前 Agent。"
                  >
                    <TranslationConfigMenu
                      label="翻译模型"
                      value={translationConfig.model}
                      options={[{ value: '', name: '运行时默认模型' }, ...(translationConfig.modelOption?.options ?? [])]}
                      disabled={translationConfig.loading}
                      fallbackLabel={translationConfig.ready ? '所选配置已不可用' : (translationConfig.model || '运行时默认模型')}
                      onChange={(value) => {
                        setTranslationModel(translationConfig.runtimeId, value)
                        setTranslationThought(translationConfig.runtimeId, TRANSLATION_LOWEST_THOUGHT)
                      }}
                    />
                  </SettingRow>
                  <SettingRow
                    title="翻译思考档"
                    description={translationConfig.thoughtOption
                      ? `默认使用最低可用档，独立于主聊天。${translationConfig.ready ? `当前生效：${translationConfig.thoughtOption.options?.find((option) => option.value === translationConfig.thoughtOption?.currentValue)?.name ?? translationConfig.thoughtOption.currentValue}。` : ''}`
                      : '默认使用最低可用档；模型未提供可调档位时使用其默认配置。'}
                  >
                    <TranslationConfigMenu
                      label="翻译思考档"
                      value={translationConfig.thought}
                      options={[
                        { value: TRANSLATION_LOWEST_THOUGHT, name: '最低可用（推荐）' },
                        { value: TRANSLATION_DEFAULT_THOUGHT, name: '运行时默认档位' },
                        ...(translationConfig.thoughtOption?.options ?? []),
                      ]}
                      disabled={translationConfig.loading}
                      fallbackLabel={translationConfig.ready ? '所选配置已不可用' : (translationConfig.thought || '最低可用（推荐）')}
                      onChange={(value) => setTranslationThought(translationConfig.runtimeId, value)}
                    />
                  </SettingRow>
                  {translationConfig.loading ? <p role="status" className="text-xs text-muted-foreground">正在读取翻译模型配置…</p> : null}
                  {translationConfig.error ? (
                    <div
                      role="status"
                      className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
                    >
                      <span className="min-w-0 flex-1 leading-relaxed">
                        {translationConfig.error}（暂未配置翻译模型不影响正常阅读与主聊天）
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {translationConfig.authMethods ? (
                          <Button type="button" size="xs" variant="outline" onClick={() => setTranslationAuthOpen(true)}>
                            登录翻译 Agent
                          </Button>
                        ) : null}
                        <Button type="button" size="xs" variant="ghost" onClick={() => void translationConfig.refresh()}>
                          重试读取
                        </Button>
                      </div>
                    </div>
                  ) : translationConfig.authMethods ? (
                    <div className="mt-2 flex items-center justify-end">
                      <Button type="button" size="sm" variant="outline" onClick={() => setTranslationAuthOpen(true)}>
                        登录翻译 Agent
                      </Button>
                    </div>
                  ) : null}
                  <AgentAuthDialog
                    key={translationConfig.runtimeId}
                    open={translationAuthOpen && Boolean(translationConfig.authMethods)}
                    methods={translationConfig.authMethods ?? []}
                    runtimeId={translationConfig.runtimeId}
                    runtimeName={`翻译 · ${translationRuntimeOptions.find((runtime) => runtime.value === translationConfig.runtimeId)?.name}`}
                    busy={translationConfig.authenticating}
                    error={translationConfig.authError}
                    onSelect={translationConfig.authenticate}
                    onCancel={() => setTranslationAuthOpen(false)}
                  />
                </section>
              </div>
            ) : null}

            {activeTab === 'sync' ? <SyncSettingsSection /> : null}

            {activeTab === 'debug' ? (
              <section>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">调试</h3>
                <SettingRow
                  title="详细控制台日志"
                  description="将渲染进程 Console 转发到启动应用的终端（用于排查黑屏）。"
                >
                  <ToggleSwitch
                    checked={verboseRendererLogs}
                    onChange={setVerboseRendererLogs}
                    label="详细控制台日志"
                  />
                </SettingRow>
                <SettingRow title="开发者工具" description="快捷键 Ctrl+Shift+I。">
                  <Button type="button" size="xs" variant="outline" onClick={() => appApi.toggleDevTools()}>
                    打开
                  </Button>
                </SettingRow>
                <SettingRow title="错误日志" description="查看本会话错误与磁盘日志路径。">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      onOpenChange(false)
                      onOpenErrorLog()
                    }}
                  >
                    查看
                  </Button>
                </SettingRow>
              </section>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
