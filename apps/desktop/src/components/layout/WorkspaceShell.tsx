import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { appApi } from '@/api/app-api'
import { Minimize2 } from 'lucide-react'
import { useDefaultLayout } from 'react-resizable-panels'
import { ActivityBar } from '@/components/layout/ActivityBar'
import { AppTitleBar } from '@/components/layout/AppTitleBar'
import { StatusBar } from '@/components/layout/StatusBar'
import { Sidebar } from '@/components/layout/Sidebar'
import { DocumentOutline } from '@/components/layout/panels/DocumentOutline'
import { RemoteConnectModal } from '@/components/layout/RemoteConnectModal'
import { useIsDockedAgentVisible } from '@/components/agent/AgentPanel'
import { WorkspaceCardRailContext } from './WorkspaceCardRail'
import { WorkspaceCompanionPanel } from './WorkspaceCompanionPanel'
import { WorkspaceDocumentOutlineContext } from './WorkspaceDocumentArea'
import {
  SecondaryDocumentPane,
  isSecondaryDirectSupportedPath,
} from '@/components/layout/main/SecondaryDocumentPane'
import { fileApi } from '@/api/file-api'
import { terminalApi } from '@/api/terminal-api'
import {
  formatAuthTerminalCommand,
  subscribeOpenAuthTerminal,
} from '@/lib/agent/agent-host-bus'
import { isOk } from '@montree/contracts'
import { joinPath } from '@/lib/workspace/file-tree-ops'
import { toast } from 'sonner'
import { FloatingAIHud } from '@/components/agent/FloatingAIHud'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable'
import { useCollapsiblePanelSync } from '@/hooks/workspace/useSidebarPanelSync'
import { useWindowFileDrop } from '@/hooks/workspace/useWindowFileDrop'
import type { MarkdownHeading } from '@/lib/editor/markdown-headings'
import { useEditorUiStore } from '@/stores/editor-ui-store'
import { AppBackgroundLayer } from '@/components/shared/AppBackgroundLayer'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import type { FileTreeNode } from '@montree/contracts'
import type { useFileTreeActions } from '@/hooks/workspace/useFileTreeActions'
import { preserveScrollAnchor } from '@/lib/reader/scroll-anchor'
import { runViewTransition } from '@/lib/workspace/view-transition'
import { DiagramModal } from '@/components/agent/DiagramModal'
import { GenUiCanvasPane } from '@/components/agent/tools/GenUiCanvasPane'
import { useGenUiCanvasStore } from '@/stores/gen-ui-canvas-store'
import { NotesDrawer } from '@/components/reader/NotesDrawer'
import { LibraryWorkspaceMain } from '@/components/reader/LibraryWorkspaceMain'
import { useReaderHudUiStore } from '@/stores/acp/reader-hud-store'
import { useReadingMarks } from '@/hooks/reader/useReadingMarks'
import { parseDiagramFromMark } from '@/lib/reader/marks/diagram-mark-parser'

import type { AppTheme } from '@/stores/editor-ui-store'
const TerminalPanel = lazy(() => import('./TerminalPanel'))

export interface WorkspaceShellProps {
  workspaceRoot?: string
  fileTree: FileTreeNode[]
  activeFilePath?: string
  isDirty?: boolean
  webPageUrl?: string | null
  recentWebUrls?: string[]
  recentFiles: string[]
  treeActions?: ReturnType<typeof useFileTreeActions>
  headings?: MarkdownHeading[]
  activeHeadingId?: string
  onSelectHeading?: (heading: MarkdownHeading) => void
  readOnly?: boolean
  onOpenFile: () => void
  onOpenFolder: () => void
  onOpenRemote?: () => void
  onCloseWorkspace?: () => void
  onOpenWorkspacePath?: (path: string) => void
  onQuickOpen?: () => void
  onOpenWebDoc?: (url: string) => void
  onRescanWorkspace?: () => void
  isRescanningWorkspace?: boolean
  onSelectFile: (path: string) => void
  onSave: () => void
  onSaveAs: () => void
  onExportHtml: () => void
  onExportPdf: () => void
  onOpenSettings: () => void
  onOpenErrorLog: () => void
  onOpenDevTools: () => void
  onAbout: () => void
  onNewWindow: () => void
  onQuit: () => void
  onDropFile?: (filePath: string) => void | Promise<void>
  onDropFolder?: (folderPath: string) => void | Promise<void>
  children: ReactNode
}

/**
 * 工作区外壳：ActivityBar / 侧栏 / 文档 / 卡片与 AI 共享辅助区。
 * 切换 Markdown ↔ PDF 时只替换 children（主区），避免 Agent 面板整树卸载。
 */
export function WorkspaceShell({
  workspaceRoot,
  fileTree,
  activeFilePath,
  webPageUrl,
  recentWebUrls,
  recentFiles,
  treeActions,
  headings = [],
  activeHeadingId,
  onSelectHeading,
  readOnly = false,
  onOpenFile,
  onOpenFolder,
  onOpenRemote,
  onCloseWorkspace,
  onOpenWorkspacePath,
  onQuickOpen,
  onOpenWebDoc,
  onRescanWorkspace,
  isRescanningWorkspace,
  onSelectFile,
  onSave,
  onSaveAs,
  onExportHtml,
  onExportPdf,
  onOpenSettings,
  onOpenErrorLog,
  onOpenDevTools,
  onAbout,
  onNewWindow,
  onQuit,
  onDropFile,
  onDropFolder,
  children,
  isDirty = false,
}: WorkspaceShellProps) {
  const { isDraggingFiles } = useWindowFileDrop({
    enabled: Boolean(onDropFile || onDropFolder),
    onOpenFile: (filePath) => onDropFile?.(filePath),
    onOpenFolder: (folderPath) => onDropFolder?.(folderPath),
  })
  const [internalRemoteModalOpen, setInternalRemoteModalOpen] = useState(false)
  const [terminalVisible, setTerminalVisible] = useState(false)
  const [terminalMounted, setTerminalMounted] = useState(false)
  const [readerAvailable, setReaderAvailable] = useState(false)
  const [cardsHost, setCardsHost] = useState<HTMLDivElement | null>(null)
  const cardRailContext = useMemo(() => ({ host: cardsHost, setReaderAvailable }), [cardsHost])
  const toggleTerminal = useCallback(() => {
    runViewTransition('terminal-toggle', () => {
      setTerminalMounted(true)
      setTerminalVisible(value => !value)
    })
  }, [])

  useEffect(() => {
    return subscribeOpenAuthTerminal((request) => {
      setTerminalMounted(true)
      setTerminalVisible(true)
      void (async () => {
        try {
          const created = await terminalApi.create({})
          if (!isOk(created)) {
            toast.error(`无法启动内置终端：${created.error.message}`)
            return
          }
          const cmd = formatAuthTerminalCommand(request)
          if (cmd) {
            setTimeout(() => {
              void terminalApi.write(created.value.id, `${cmd}\r`)
            }, 350)
          }
        } catch (error) {
          toast.error(error instanceof Error ? error.message : '无法启动内置认证终端')
        }
      })()
    })
  }, [])
  const handleOpenRemoteModal = onOpenRemote || (() => setInternalRemoteModalOpen(true))

  const theme = useEditorUiStore((state) => state.theme)
  const cycleTheme = useEditorUiStore((state) => state.cycleTheme)
  const sidebarVisible = useEditorUiStore((state) => state.sidebarVisible)
  const setSidebarVisible = useEditorUiStore((state) => state.setSidebarVisible)
  const toggleSidebar = useEditorUiStore((state) => state.toggleSidebar)
  const secondaryPaneOpen = useEditorUiStore((state) => state.secondaryPaneOpen)
  const secondaryFilePath = useEditorUiStore((state) => state.secondaryFilePath)
  const openSecondaryPane = useEditorUiStore((state) => state.openSecondaryPane)
  const closeSecondaryPane = useEditorUiStore((state) => state.closeSecondaryPane)
  const toggleSecondaryPane = useEditorUiStore((state) => state.toggleSecondaryPane)
  const outlineVisible = useEditorUiStore((state) => state.outlineVisible)
  const setOutlineVisible = useEditorUiStore((state) => state.setOutlineVisible)
  const fileTreeExpanded = useEditorUiStore((state) => state.fileTreeExpanded)
  const setFileTreeExpanded = useEditorUiStore((state) => state.setFileTreeExpanded)
  const webDocExpanded = useEditorUiStore((state) => state.webDocExpanded)
  const setWebDocExpanded = useEditorUiStore((state) => state.setWebDocExpanded)
  const agentPanelOpen = useAcpUiStore((state) => state.panelOpen)
  const dockedAgentVisible = useIsDockedAgentVisible()
  const cardRailOpen = useReaderHudUiStore((state) => state.isCardRailOpen)
  const workspacePanelTab = useReaderHudUiStore((state) => state.workspacePanelTab)
  const toggleAgentPanel = useAcpUiStore((state) => state.togglePanel)
  const isNotesDrawerOpen = useReaderHudUiStore((state) => state.isNotesDrawerOpen)
  const setIsNotesDrawerOpen = useReaderHudUiStore((state) => state.setIsNotesDrawerOpen)
  const isLibraryOpen = useReaderHudUiStore((state) => state.isLibraryOpen)
  const setIsLibraryOpen = useReaderHudUiStore((state) => state.setIsLibraryOpen)
  const selectedDiagram = useReaderHudUiStore((state) => state.selectedDiagram)
  const setSelectedDiagram = useReaderHudUiStore((state) => state.setSelectedDiagram)
  const zenMode = useReaderHudUiStore((state) => state.zenMode)
  const setZenMode = useReaderHudUiStore((state) => state.setZenMode)
  const toggleZenMode = useReaderHudUiStore((state) => state.toggleZenMode)
  const showCards = !zenMode && readerAvailable && cardRailOpen &&
    (!dockedAgentVisible || workspacePanelTab === 'cards')
  const isDockedPanelVisible = dockedAgentVisible || showCards

  // 进入阅读馆主视图时收起左侧文件树面板，让阅读馆独占完整主工作区；返回文档时恢复原侧栏状态
  const isSidebarVisible = !zenMode && !isLibraryOpen && sidebarVisible
  const outlineAvailable = !zenMode && !isLibraryOpen && headings.length > 0 && Boolean(onSelectHeading)
  const showOutline = outlineAvailable && outlineVisible

  const { marks, deleteMark } = useReadingMarks(activeFilePath || '')

  const sidebarPanelRef = useCollapsiblePanelSync(isSidebarVisible)
  const agentPanelRef = useCollapsiblePanelSync(isDockedPanelVisible)

  const shellLayout = useDefaultLayout({
    id: 'workspace-shell',
    panelIds: ['sidebar', 'main', 'agent'],
  })

  const handleToggleSidebar = useCallback(() => {
    runViewTransition('workspace-layout', () => {
      preserveScrollAnchor(() => {
        if (isLibraryOpen) {
          setIsLibraryOpen(false)
          setSidebarVisible(true)
          return
        }
        const panel = sidebarPanelRef.current
        if (panel && !zenMode) {
          const collapsed = panel.isCollapsed()
          if (collapsed && sidebarVisible) {
            // 手拖折叠导致 store 与实际面板失步时直接展开，避免第一次点击无反应
            panel.expand()
            return
          }
          if (!collapsed && !sidebarVisible) {
            panel.collapse()
            return
          }
        }
        toggleSidebar()
      })
    })
  }, [isLibraryOpen, setIsLibraryOpen, setSidebarVisible, sidebarPanelRef, sidebarVisible, toggleSidebar, zenMode])

  const handleSetSidebarVisible = (visible: boolean) => {
    runViewTransition('workspace-layout', () => preserveScrollAnchor(() => setSidebarVisible(visible)))
  }

  const handleToggleLibrary = () => {
    useGenUiCanvasStore.getState().closeCard()
    runViewTransition('library-switch', () => preserveScrollAnchor(() => setIsLibraryOpen(!isLibraryOpen)))
  }

  const handleToggleAgentPanel = useCallback(() => {
    runViewTransition('workspace-layout', () => {
      preserveScrollAnchor(() => {
        if (showCards && dockedAgentVisible) {
          useAcpUiStore.getState().openPanelAndFocusComposer()
        } else {
          toggleAgentPanel()
        }
      })
    })
  }, [dockedAgentVisible, showCards, toggleAgentPanel])

  const handleToggleSecondaryPane = useCallback(() => {
    runViewTransition('workspace-layout', () => {
      preserveScrollAnchor(() => {
        if (isLibraryOpen) setIsLibraryOpen(false)
        toggleSecondaryPane(null)
      })
    })
  }, [isLibraryOpen, setIsLibraryOpen, toggleSecondaryPane])

  const handleOpenInSecondary = useCallback((targetPath: string) => {
    runViewTransition('workspace-layout', () => {
      preserveScrollAnchor(() => {
        if (isLibraryOpen) setIsLibraryOpen(false)
        openSecondaryPane(targetPath)
      })
    })
  }, [isLibraryOpen, openSecondaryPane, setIsLibraryOpen])

  const handleSwapPanes = useCallback(() => {
    if (!secondaryFilePath) return
    const nextPrimary = secondaryFilePath
    const nextSecondary = isSecondaryDirectSupportedPath(activeFilePath) ? activeFilePath ?? null : null
    runViewTransition('workspace-layout', () => {
      preserveScrollAnchor(() => {
        onSelectFile(nextPrimary)
        if (nextSecondary) {
          openSecondaryPane(nextSecondary)
        } else {
          openSecondaryPane(null)
        }
      })
    })
  }, [activeFilePath, onSelectFile, openSecondaryPane, secondaryFilePath])

  const handleCreateSecondaryNote = useCallback(async () => {
    if (!workspaceRoot || !treeActions) return
    const name = treeActions.defaultNewFileName(workspaceRoot)
    const targetPath = joinPath(workspaceRoot, name)
    const created = await fileApi.createWorkspaceFile({
      workspaceRoot,
      path: targetPath,
      content: `# ${name.replace(/\.md$/i, '')}\n\n`,
    })
    if (!isOk(created)) {
      toast.error(created.error.message || '新建伴读笔记失败')
      return
    }
    onRescanWorkspace?.()
    openSecondaryPane(created.value.path)
  }, [onRescanWorkspace, openSecondaryPane, treeActions, workspaceRoot])

  const globalShortcutHandlersRef = useRef({
    toggleSidebar: handleToggleSidebar,
    toggleTerminal,
    toggleAgent: handleToggleAgentPanel,
  })
  globalShortcutHandlersRef.current = {
    toggleSidebar: handleToggleSidebar,
    toggleTerminal,
    toggleAgent: handleToggleAgentPanel,
  }

  useEffect(() => {
    return appApi.onGlobalAction((action) => {
      if (action === 'toggle-sidebar') {
        globalShortcutHandlersRef.current.toggleSidebar()
      } else if (action === 'toggle-terminal') {
        globalShortcutHandlersRef.current.toggleTerminal()
      } else if (action === 'toggle-agent') {
        globalShortcutHandlersRef.current.toggleAgent()
      }
    })
  }, [])

  const layoutPersistTimerRef = useRef<number | null>(null)
  const pendingLayoutSaveRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      if (layoutPersistTimerRef.current !== null) {
        window.clearTimeout(layoutPersistTimerRef.current)
        layoutPersistTimerRef.current = null
      }
      pendingLayoutSaveRef.current?.()
      pendingLayoutSaveRef.current = null
    }
  }, [])

  const handleLayoutChanged: typeof shellLayout.onLayoutChanged = (layout, meta) => {
    pendingLayoutSaveRef.current = () => shellLayout.onLayoutChanged(layout, meta)
    if (layoutPersistTimerRef.current !== null) {
      window.clearTimeout(layoutPersistTimerRef.current)
    }
    layoutPersistTimerRef.current = window.setTimeout(() => {
      layoutPersistTimerRef.current = null
      const flush = pendingLayoutSaveRef.current
      pendingLayoutSaveRef.current = null
      flush?.()
    }, 120)
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      const code = event.code
      if (mod && !event.shiftKey && !event.altKey && (code === 'KeyB' || key === 'b')) {
        event.preventDefault()
        handleToggleSidebar()
        return
      }
      if (mod && !event.shiftKey && !event.altKey && (code === 'Backquote' || key === '`')) {
        event.preventDefault()
        toggleTerminal()
        return
      }
      if (mod && !event.shiftKey && !event.altKey && (code === 'Backslash' || key === '\\')) {
        event.preventDefault()
        handleToggleSecondaryPane()
        return
      }
      if (event.key === 'Escape' && zenMode) {
        runViewTransition('zen-switch', () => preserveScrollAnchor(() => setZenMode(false)))
        return
      }
      if (mod && event.altKey && !event.shiftKey && (code === 'KeyZ' || key === 'z')) {
        event.preventDefault()
        runViewTransition('zen-switch', () => preserveScrollAnchor(() => toggleZenMode()))
        return
      }
      if (!mod || !event.shiftKey || event.altKey) return
      if (code === 'KeyA' || key === 'a') {
        event.preventDefault()
        handleToggleAgentPanel()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleToggleAgentPanel, handleToggleSecondaryPane, handleToggleSidebar, zenMode, setZenMode, toggleTerminal, toggleZenMode])

  return (
    <>
    <AppBackgroundLayer />
    <div
      data-app-shell="true"
      className="relative z-10 flex h-screen flex-col bg-background text-foreground overflow-hidden"
    >
      {!zenMode && (
        <AppTitleBar
          activeFilePath={isLibraryOpen ? '阅读馆' : activeFilePath}
          isDirty={isDirty}
          sidebarVisible={isSidebarVisible}
          onToggleSidebar={handleToggleSidebar}
          onQuickOpen={onQuickOpen}
          onToggleAgentPanel={handleToggleAgentPanel}
          agentPanelOpen={agentPanelOpen}
          secondaryPaneOpen={secondaryPaneOpen}
          onToggleSecondaryPane={handleToggleSecondaryPane}
          theme={theme}
          onCycleTheme={cycleTheme}
          onOpenSettings={onOpenSettings}
        />
      )}

      <div className="flex min-h-0 flex-1">
        {!zenMode && (
          <ActivityBar
            sidebarVisible={sidebarVisible}
            onToggleSidebar={handleToggleSidebar}
            onOpenLibrary={handleToggleLibrary}
            libraryActive={isLibraryOpen}
            notesLabel={readerAvailable ? '卡片流' : '全书札记中心'}
            notesActive={showCards}
            onOpenNotes={() => readerAvailable
              ? runViewTransition('workspace-layout', () => preserveScrollAnchor(() => useReaderHudUiStore.getState().setIsCardRailOpen(true)))
              : setIsNotesDrawerOpen(true)}
            onOpenSettings={onOpenSettings}
          />
        )}

        <ResizablePanelGroup
          id="workspace-shell"
          orientation="horizontal"
          defaultLayout={shellLayout.defaultLayout}
          onLayoutChanged={handleLayoutChanged}
          className="min-h-0 min-w-0 flex-1"
        >
          <ResizablePanel
            id="sidebar"
            panelRef={sidebarPanelRef}
            collapsible
            collapsedSize={0}
            defaultSize="18%"
            minSize="12%"
            maxSize="36%"
            className="min-w-0"
          >
            <div
              data-vt="ws-sidebar"
              data-panel-visible={isSidebarVisible ? 'true' : 'false'}
              className={isSidebarVisible ? 'h-full w-full overflow-hidden panel-slide-from-left' : 'h-full w-full overflow-hidden'}
              style={{ contain: 'strict' }}
            >
            <Sidebar
              workspaceRoot={workspaceRoot}
              fileTree={fileTree}
              activeFilePath={activeFilePath}
              secondaryFilePath={secondaryPaneOpen ? secondaryFilePath : null}
              webPageUrl={webPageUrl}
              recentWebUrls={recentWebUrls}
              fileTreeExpanded={fileTreeExpanded}
              onFileTreeToggle={() => setFileTreeExpanded(!fileTreeExpanded)}
              webDocExpanded={webDocExpanded}
              onWebDocToggle={() => setWebDocExpanded(!webDocExpanded)}
              onOpenFolder={onOpenFolder}
              onOpenRemote={handleOpenRemoteModal}
              onCloseWorkspace={onCloseWorkspace}
              onOpenWebDoc={(url) => {
                useGenUiCanvasStore.getState().closeCard()
                setIsLibraryOpen(false)
                onOpenWebDoc?.(url)
              }}
              onRescanWorkspace={onRescanWorkspace}
              isRescanningWorkspace={isRescanningWorkspace}
              onSelectFile={(path) => {
                useGenUiCanvasStore.getState().closeCard()
                setIsLibraryOpen(false)
                onSelectFile(path)
              }}
              onOpenInSecondary={handleOpenInSecondary}
              onHideSidebar={() => handleSetSidebarVisible(false)}
              treeActions={treeActions}
              readOnly={readOnly}
              onOpenFile={onOpenFile}
              onQuickOpen={onQuickOpen}
              onNewWindow={onNewWindow}
              onSave={onSave}
              onSaveAs={onSaveAs}
              onExportHtml={onExportHtml}
              onExportPdf={onExportPdf}
              onOpenSettings={onOpenSettings}
              onOpenErrorLog={onOpenErrorLog}
              onOpenDevTools={onOpenDevTools}
              onAbout={onAbout}
              onQuit={onQuit}
            />
            </div>
          </ResizablePanel>

          {isSidebarVisible ? <ResizableHandle withHandle /> : null}

          <ResizablePanel id="main" defaultSize={isDockedPanelVisible ? '57%' : '75%'} minSize="30%" className="min-w-0">
            <ResizablePanelGroup orientation="vertical">
              <ResizablePanel id="document" defaultSize="70%" minSize="20%">
                {/* 文档区隔离：底层文档始终保持挂载以保留阅读位置与编辑草稿；阅读馆以完整页面层呈现于主工作区 */}
                <div className="relative h-full w-full overflow-hidden" style={{ contain: 'strict' }} data-testid="workspace-document-frame" data-vt="ws-document">
                  <div className={isLibraryOpen ? 'hidden h-full w-full' : 'h-full w-full'}>
                    <WorkspaceDocumentOutlineContext.Provider value={{
                      available: outlineAvailable,
                      onToggle: () => runViewTransition('workspace-layout', () => preserveScrollAnchor(() => setOutlineVisible(!outlineVisible))),
                      content: showOutline ? (
                        <DocumentOutline
                          headings={headings}
                          activeHeadingId={activeHeadingId}
                          onSelectHeading={onSelectHeading ?? (() => undefined)}
                          onHide={() => runViewTransition('workspace-layout', () => preserveScrollAnchor(() => setOutlineVisible(false)))}
                        />
                      ) : null,
                    }}>
                      <WorkspaceCardRailContext.Provider value={cardRailContext}>
                        {secondaryPaneOpen ? (
                          <ResizablePanelGroup id="workspace-dual-pane" orientation="horizontal" className="h-full w-full min-w-0">
                            <ResizablePanel id="primary-pane" defaultSize="55%" minSize="25%" className="min-w-0">
                              {children}
                            </ResizablePanel>
                            <ResizableHandle withHandle />
                            <ResizablePanel id="secondary-pane" defaultSize="45%" minSize="22%" className="min-w-0">
                              <SecondaryDocumentPane
                                filePath={secondaryFilePath}
                                primaryFilePath={activeFilePath}
                                workspaceRoot={workspaceRoot}
                                fileTree={fileTree}
                                recentFiles={recentFiles}
                                theme={theme}
                                onSelectSecondaryFile={(path) => openSecondaryPane(path)}
                                onOpenInPrimary={(path) => {
                                  const prevPrimary = isSecondaryDirectSupportedPath(activeFilePath)
                                    ? activeFilePath ?? null
                                    : null
                                  onSelectFile(path)
                                  openSecondaryPane(prevPrimary)
                                }}
                                onSwapPanes={handleSwapPanes}
                                onCreateNote={workspaceRoot && treeActions ? () => void handleCreateSecondaryNote() : undefined}
                                onClose={() => runViewTransition('workspace-layout', () => preserveScrollAnchor(() => closeSecondaryPane()))}
                              />
                            </ResizablePanel>
                          </ResizablePanelGroup>
                        ) : (
                          children
                        )}
                      </WorkspaceCardRailContext.Provider>
                    </WorkspaceDocumentOutlineContext.Provider>
                  </div>

                  {isLibraryOpen && (
                    <div className="h-full w-full">
                      <LibraryWorkspaceMain
                        workspaceRoot={workspaceRoot}
                        activeFilePath={activeFilePath}
                        isDirty={isDirty}
                        webPageUrl={webPageUrl}
                        recentFiles={recentFiles}
                        recentWebUrls={recentWebUrls}
                        onResumeActiveSession={() => runViewTransition('library-switch', () => setIsLibraryOpen(false))}
                        onOpenWebDoc={onOpenWebDoc}
                        onSelectFile={onSelectFile}
                        onOpenFile={onOpenFile}
                      />
                    </div>
                  )}

                  <GenUiCanvasPane />
                </div>
              </ResizablePanel>
              {terminalVisible && <ResizableHandle withHandle />}
              {terminalMounted && <ResizablePanel id="terminal" defaultSize="30%" minSize={terminalVisible ? '15%' : 0} maxSize={terminalVisible ? '75%' : 0} style={{ display: terminalVisible ? undefined : 'none' }}>
                <div
                  className="h-full w-full overflow-hidden"
                  data-vt="ws-terminal"
                  data-panel-visible={terminalVisible ? 'true' : 'false'}
                >
                  <Suspense fallback={<div className="p-2 text-xs">正在加载终端…</div>}><TerminalPanel visible={terminalVisible} workspaceRoot={workspaceRoot} onClose={() => runViewTransition('terminal-toggle', () => setTerminalVisible(false))} /></Suspense>
                </div>
              </ResizablePanel>}
            </ResizablePanelGroup>
          </ResizablePanel>

          {isDockedPanelVisible ? <ResizableHandle withHandle /> : null}

          <ResizablePanel
            id="agent"
            panelRef={agentPanelRef}
            collapsible
            collapsedSize={0}
            defaultSize="25%"
            minSize="280px"
            maxSize="45%"
            className="min-w-0"
          >
            <div
              data-vt="ws-agent"
              data-panel-visible={isDockedPanelVisible ? 'true' : 'false'}
              className={isDockedPanelVisible ? 'h-full w-full overflow-hidden panel-slide-from-right' : 'h-full w-full overflow-hidden'}
              style={{ contain: 'strict' }}
            >
            <WorkspaceCompanionPanel
              workspaceRoot={workspaceRoot}
              readerAvailable={readerAvailable}
              showCards={showCards}
              onCardsHost={setCardsHost}
            />
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>

      {!zenMode && (
        <StatusBar
          terminalVisible={terminalVisible}
          onToggleTerminal={toggleTerminal}
          workspaceRoot={workspaceRoot}
          activeFilePath={activeFilePath}
          onOpenWorkspacePath={onOpenWorkspacePath}
          onDisconnectWorkspace={onCloseWorkspace}
          onOpenRemote={handleOpenRemoteModal}
        />
      )}

      {/* 远程环境连接器模态弹窗（供侧边栏与状态栏统一呼出） */}
      <RemoteConnectModal
        isOpen={internalRemoteModalOpen}
        onClose={() => setInternalRemoteModalOpen(false)}
        currentWorkspace={workspaceRoot}
        onDisconnectRemote={onCloseWorkspace}
        onOpenWorkspace={(path) => onOpenWorkspacePath?.(path)}
      />

      {!zenMode && (
        <FloatingAIHud workspaceRoot={workspaceRoot} activeFilePath={activeFilePath} />
      )}

      {zenMode && (
        <button
          type="button"
          data-overlay-surface="true"
          onClick={() => runViewTransition('zen-switch', () => preserveScrollAnchor(() => setZenMode(false)))}
          className="fixed bottom-4 right-4 z-50 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-popover/90 hover:bg-popover border border-border shadow-lg text-xs text-muted-foreground hover:text-foreground backdrop-blur-md transition-all cursor-pointer group animate-in fade-in"
          title="退出沉浸禅模式 (Esc)"
        >
          <Minimize2 className="size-3.5 text-primary group-hover:scale-110 transition-transform" />
          <span>退出禅模式 (Esc)</span>
        </button>
      )}

      <NotesDrawer
        isOpen={isNotesDrawerOpen}
        onClose={() => setIsNotesDrawerOpen(false)}
        marks={marks ?? []}
        bookTitle={activeFilePath ? activeFilePath.split(/[/\\]/).pop() : undefined}
        filePath={activeFilePath ?? undefined}
        onDeleteMark={(id) => void deleteMark(id)}
        onOpenDiagram={(diagramId) => {
          const m = marks?.find((item) => item.diagramId === diagramId || item.id === diagramId)
          if (m) {
            const parsed = parseDiagramFromMark(m)
            if (parsed) {
              setSelectedDiagram(parsed)
            }
          }
        }}
      />

      {/* 大图全屏交互模态框：必须置于抽屉之后渲染并保持最高层叠优先级 */}
      <DiagramModal
        isOpen={!!selectedDiagram}
        onClose={() => setSelectedDiagram(null)}
        diagram={selectedDiagram}
      />

      {isDraggingFiles && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/55 backdrop-blur-xs animate-in fade-in duration-100"
        >
          <div
            data-overlay-surface="true"
            className="mx-6 flex max-w-md flex-col items-center gap-1.5 rounded-2xl border-2 border-dashed border-primary/70 px-8 py-6 text-center shadow-xl"
          >
            <p className="text-sm font-medium text-foreground">松开以在当前窗口打开文件或文件夹</p>
            <p className="text-xs text-muted-foreground">
              支持 Markdown、PDF、EPUB、MOBI、Office、图片及工作区文件夹
            </p>
          </div>
        </div>
      )}
    </div>
    </>
  )
}
