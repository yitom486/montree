import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { FILE_DROP_IPC, type FileDropAPI } from '../contracts/file-drop'
import { APP_ZOOM_IPC, type WindowZoomAPI } from '../contracts/window-zoom'
import {
  BINARY_DOCUMENT_OPEN_IPC,
  type BinaryDocumentOpenAPI,
  type BinaryDocumentOpenProgress,
} from '../contracts/binary-document-open'
import { ACP_ELICITATION_IPC, type AcpElicitationAPI, type ElicitationEvent } from '../contracts/acp-elicitation'
import {
  ACP_V1_IPC,
  type AcpSnapshotCancelEvent,
  type AcpV1API,
} from '../contracts/acp'
import {
  WEB_DOC_BROWSER_IPC,
  WEB_DOC_IMAGE_IPC,
  type WebDocBrowserAPI,
  type WebDocBrowserState,
  type WebDocImagesAPI,
} from '../contracts/web-doc'
import { HN_FIND_DISCUSSION_IPC, type HnAPI } from '../contracts/hn'
import {
  FEED_AUTH_LOGIN_IPC,
  FEED_AUTH_LOGOUT_IPC,
  FEED_AUTH_STATUS_IPC,
  FEED_FETCH_IPC,
  type FeedAPI,
  type FeedAuthAPI,
} from '../contracts/feed'
import { TRANSLATION_IPC, type TranslationAPI } from '../contracts/translation'
import { AGENT_INSPECTION_IPC, type AgentInspectionAPI } from '../contracts/agent-inspection'
import { HTML_PREVIEW_IPC, type HtmlPreviewAPI } from '../contracts/html-preview'
import {
  RESOURCE_SLOTS_IPC,
  type ResourceBrowserState,
  type ResourceDownloadItem,
  type ResourceOpenFileRequest,
  type ResourceSlotsAPI,
} from '../contracts/resource-slots'
import { TERMINAL_IPC, type TerminalAPI, type TerminalEvent } from '../contracts/terminal'
import { INLINE_COMPLETION_IPC, type InlineCompletionAPI } from '../contracts/inline-completion'
import {
  INLINE_COMPLETION_CHATGPT_IPC,
  INLINE_COMPLETION_MODEL_IPC,
  INLINE_COMPLETION_PROVIDER_IPC,
} from '../contracts/inline-completion-provider'
import type { SaveBinaryDocumentPayload } from '@montree/contracts'
import { IPC } from '@montree/contracts'
import type { AppError } from '@montree/contracts'
import type { Result } from '@montree/contracts'
import type { ExportDocumentPayload, ExportMarkdownPayload, OpenDialogOptions, SaveFilePayload, SavePastedImagePayload } from '@montree/contracts'
import type { RendererErrorPayload } from '@montree/contracts'
import type { WindowInit } from '@montree/contracts'
import type { ElectronAPI } from '@montree/contracts'
import type { TypstExportPayload } from '@montree/contracts'
import type { WebDocDiscoverTocPayload } from '@montree/contracts'
import type { WebDocFetchPayloadWithMarkdown } from '../contracts/web-doc'
import type { DetectPdfTocPagesPayload, GetPdfOcrTocPayload, GetPdfOcrPagePayload, ListPdfOcrPagesPayload, RecognizePdfPagePayload, RecognizePdfTocPayload, SavePdfOcrTocPayload } from '@montree/contracts'
import type { ClassifyPdfDocumentPayload, ExtractPdfBookMarkdownPayload } from '@montree/contracts'
import type { RosettaActiveImport, RosettaBodyWatermarkApplyPayload, RosettaBodyWatermarkPreviewPayload, RosettaImportPayload, RosettaImportStatus, RosettaInspectContentPayload, RosettaQuery, RosettaTocRebuildPayload } from '@montree/contracts'
import type { QuizSessionRecord } from '@montree/contracts'
import type { WindowWorkspaceStatus, WorkspaceChangedEvent, WorkspaceConnectPayload } from '@montree/contracts'

const windowInit = ipcRenderer.sendSync(IPC.APP_GET_WINDOW_INIT) as WindowInit
const isFreshWindow = windowInit?.isFreshWindow ?? false
const e2eFoliateReader = windowInit?.e2eFoliateReader ?? false
const e2ePdfStructure = windowInit?.e2ePdfStructure ?? false

const webDocImagesAPI: WebDocImagesAPI = {
  fetch: (payload) => ipcRenderer.invoke(WEB_DOC_IMAGE_IPC, payload),
}
contextBridge.exposeInMainWorld('montreeWebDocImages', webDocImagesAPI)

const webDocBrowserAPI: WebDocBrowserAPI = {
  open: (payload) => ipcRenderer.invoke(WEB_DOC_BROWSER_IPC.open, payload),
  setBounds: (payload) => ipcRenderer.invoke(WEB_DOC_BROWSER_IPC.setBounds, payload),
  command: (action) => ipcRenderer.invoke(WEB_DOC_BROWSER_IPC.command, action),
  extractPage: () => ipcRenderer.invoke(WEB_DOC_BROWSER_IPC.extractPage),
  readSnapshot: () => ipcRenderer.invoke(WEB_DOC_BROWSER_IPC.readSnapshot),
  captureBackdrop: () => ipcRenderer.invoke(WEB_DOC_BROWSER_IPC.captureBackdrop),
  close: () => ipcRenderer.invoke(WEB_DOC_BROWSER_IPC.close),
  clearSession: () => ipcRenderer.invoke(WEB_DOC_BROWSER_IPC.clearSession),
  onState: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, state: WebDocBrowserState) => callback(state)
    ipcRenderer.on(WEB_DOC_BROWSER_IPC.onState, handler)
    return () => { ipcRenderer.removeListener(WEB_DOC_BROWSER_IPC.onState, handler) }
  },
}
contextBridge.exposeInMainWorld('montreeWebDocBrowser', webDocBrowserAPI)

const hnAPI: HnAPI = {
  findDiscussion: (payload) => ipcRenderer.invoke(HN_FIND_DISCUSSION_IPC, payload),
}
contextBridge.exposeInMainWorld('montreeHn', hnAPI)

const feedAPI: FeedAPI = {
  fetch: (payload) => ipcRenderer.invoke(FEED_FETCH_IPC, payload),
}
contextBridge.exposeInMainWorld('montreeFeed', feedAPI)

const feedAuthAPI: FeedAuthAPI = {
  login: (source) => ipcRenderer.invoke(FEED_AUTH_LOGIN_IPC, source),
  status: (source) => ipcRenderer.invoke(FEED_AUTH_STATUS_IPC, source),
  logout: (source) => ipcRenderer.invoke(FEED_AUTH_LOGOUT_IPC, source),
}
contextBridge.exposeInMainWorld('montreeFeedAuth', feedAuthAPI)

const electronAPI: ElectronAPI = {
  typstGetConfig: filePath => ipcRenderer.invoke(IPC.TYPST_GET_CONFIG, filePath),
  typstSaveConfig: (config, filePath) => ipcRenderer.invoke(IPC.TYPST_SAVE_CONFIG, config, filePath),
  typstStatus: () => ipcRenderer.invoke(IPC.TYPST_STATUS),
  typstOpen: payload => ipcRenderer.invoke(IPC.TYPST_OPEN, payload),
  typstSync: payload => ipcRenderer.invoke(IPC.TYPST_SYNC, payload),
  typstRequest: payload => ipcRenderer.invoke(IPC.TYPST_REQUEST, payload),
  typstClose: sessionId => ipcRenderer.invoke(IPC.TYPST_CLOSE, sessionId),
  typstExportPdf: payload => ipcRenderer.invoke(IPC.TYPST_EXPORT_PDF, payload),
  onTypstEvent: callback => {
    const handler = (_event: Electron.IpcRendererEvent, event: import('@montree/contracts').TypstEvent) => callback(event)
    ipcRenderer.on(IPC.TYPST_EVENT, handler)
    return () => { ipcRenderer.removeListener(IPC.TYPST_EVENT, handler) }
  },
  compileReactArtifact: (payload) => ipcRenderer.invoke(IPC.COMPILE_REACT_ARTIFACT, payload),
  platform: process.platform,
  isFreshWindow,
  windowScopeId: windowInit?.windowScopeId,
  e2eFoliateReader,
  e2ePdfStructure,
  getVersion: () => ipcRenderer.invoke(IPC.APP_GET_VERSION),
  setDirty: (isDirty: boolean) => {
    ipcRenderer.send(IPC.APP_SET_DIRTY, isDirty)
  },
  confirmClose: (decision: 'proceed' | 'cancel') => {
    ipcRenderer.send(IPC.APP_CLOSE_DECISION, decision)
  },
  minimizeWindow: () => {
    ipcRenderer.send(IPC.APP_WINDOW_MINIMIZE)
  },
  toggleMaximizeWindow: () => {
    ipcRenderer.send(IPC.APP_WINDOW_TOGGLE_MAXIMIZE)
  },
  closeWindow: () => {
    ipcRenderer.send(IPC.APP_WINDOW_CLOSE)
  },
  isWindowMaximized: () => ipcRenderer.invoke(IPC.APP_WINDOW_IS_MAXIMIZED),
  onWindowMaximizeChanged: (callback: (isMaximized: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, isMaximized: boolean): void => callback(isMaximized)
    ipcRenderer.on(IPC.APP_WINDOW_MAXIMIZE_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(IPC.APP_WINDOW_MAXIMIZE_CHANGED, handler)
    }
  },
  onRequestClose: (callback: () => void) => {
    const handler = (): void => callback()
    ipcRenderer.on(IPC.APP_REQUEST_CLOSE, handler)
    return () => {
      ipcRenderer.removeListener(IPC.APP_REQUEST_CLOSE, handler)
    }
  },
  onGlobalAction: (callback: (action: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, action: string): void => callback(action)
    ipcRenderer.on(IPC.APP_GLOBAL_ACTION, handler)
    return () => {
      ipcRenderer.removeListener(IPC.APP_GLOBAL_ACTION, handler)
    }
  },
  openFile: (options?: OpenDialogOptions) => ipcRenderer.invoke(IPC.FILE_OPEN, options),
  openFolder: (options?: OpenDialogOptions) => ipcRenderer.invoke(IPC.FILE_OPEN_FOLDER, options),
  scanWorkspace: (rootPath: string) => ipcRenderer.invoke(IPC.FILE_SCAN_WORKSPACE, rootPath),
  searchWorkspaceMarkdown: (payload) =>
    ipcRenderer.invoke(IPC.WORKSPACE_SEARCH_MARKDOWN, payload),
  watchWorkspace: (rootPath: string) => {
    ipcRenderer.send(IPC.WORKSPACE_WATCH, rootPath)
  },
  unwatchWorkspace: () => {
    ipcRenderer.send(IPC.WORKSPACE_UNWATCH)
  },
  onWorkspaceChanged: (callback: (payload: WorkspaceChangedEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: WorkspaceChangedEvent) => {
      callback(payload)
    }
    ipcRenderer.on(IPC.WORKSPACE_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(IPC.WORKSPACE_CHANGED, handler)
    }
  },
  connectWorkspace: (payload: WorkspaceConnectPayload) =>
    ipcRenderer.invoke(IPC.WORKSPACE_CONNECT, payload),
  disconnectWorkspace: () => ipcRenderer.invoke(IPC.WORKSPACE_DISCONNECT),
  getWorkspaceStatus: () => ipcRenderer.invoke(IPC.WORKSPACE_GET_STATUS),
  onWorkspaceStatusChanged: (callback: (status: WindowWorkspaceStatus) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: WindowWorkspaceStatus) => {
      callback(status)
    }
    ipcRenderer.on(IPC.WORKSPACE_STATUS_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(IPC.WORKSPACE_STATUS_CHANGED, handler)
    }
  },
  readFile: (filePath: string) => ipcRenderer.invoke(IPC.FILE_READ, filePath),
  readBinaryFile: (filePath: string) => ipcRenderer.invoke(IPC.FILE_READ_BINARY, filePath),
  saveBinaryDocument: (payload: SaveBinaryDocumentPayload) => ipcRenderer.invoke(IPC.FILE_SAVE_BINARY_DOCUMENT, payload),
  readImage: (filePath: string) => ipcRenderer.invoke(IPC.FILE_READ_IMAGE, filePath),
  saveFile: (payload: SaveFilePayload) => ipcRenderer.invoke(IPC.FILE_SAVE, payload),
  saveFileAs: (payload: SaveFilePayload) => ipcRenderer.invoke(IPC.FILE_SAVE_AS, payload),
  workspaceReadText: (payload) => ipcRenderer.invoke(IPC.WORKSPACE_READ_TEXT, payload),
  workspaceWriteText: (payload) => ipcRenderer.invoke(IPC.WORKSPACE_WRITE_TEXT, payload),
  workspaceSaveTextAs: (payload) => ipcRenderer.invoke(IPC.WORKSPACE_SAVE_TEXT_AS, payload),
  workspaceReadImage: (payload) => ipcRenderer.invoke(IPC.WORKSPACE_READ_IMAGE, payload),
  savePastedImage: (payload: SavePastedImagePayload) =>
    ipcRenderer.invoke(IPC.FILE_SAVE_PASTED_IMAGE, payload),
  createWorkspaceFile: (payload) => ipcRenderer.invoke(IPC.FILE_CREATE, payload),
  createWorkspaceDirectory: (payload) => ipcRenderer.invoke(IPC.FILE_CREATE_DIR, payload),
  renameWorkspacePath: (payload) => ipcRenderer.invoke(IPC.FILE_RENAME, payload),
  deleteWorkspacePath: (payload) => ipcRenderer.invoke(IPC.FILE_DELETE, payload),
  copyWorkspacePath: (payload) => ipcRenderer.invoke(IPC.FILE_COPY, payload),
  moveWorkspacePath: (payload) => ipcRenderer.invoke(IPC.FILE_MOVE, payload),
  exportHtml: (payload: ExportDocumentPayload) =>
    ipcRenderer.invoke(IPC.FILE_EXPORT_HTML, payload),
  exportPdf: (payload: ExportDocumentPayload) => ipcRenderer.invoke(IPC.FILE_EXPORT_PDF, payload),
  exportMarkdown: (payload: ExportMarkdownPayload) =>
    ipcRenderer.invoke(IPC.FILE_EXPORT_MARKDOWN, payload),
  updateTitle: (payload) => {
    ipcRenderer.send(IPC.FILE_UPDATE_TITLE, payload)
  },
  quit: () => {
    ipcRenderer.send(IPC.APP_QUIT)
  },
  newWindow: () => {
    ipcRenderer.send(IPC.APP_NEW_WINDOW)
  },
  takePendingExternalFile: () => ipcRenderer.invoke(IPC.APP_TAKE_PENDING_EXTERNAL_FILE),
  openExternal: (url: string) => ipcRenderer.invoke(IPC.APP_OPEN_EXTERNAL, url),
  importBookToRosetta: (payload: RosettaImportPayload) =>
    ipcRenderer.invoke(IPC.ROSETTA_IMPORT_BOOK, payload),
  cancelRosettaImport: () => {
    ipcRenderer.send(IPC.ROSETTA_CANCEL_IMPORT)
  },
  onRosettaImportStatus: (callback: (status: RosettaImportStatus) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: RosettaImportStatus) => {
      callback(status)
    }
    ipcRenderer.on(IPC.ROSETTA_IMPORT_STATUS, handler)
    return () => {
      ipcRenderer.removeListener(IPC.ROSETTA_IMPORT_STATUS, handler)
    }
  },
  getRosettaBookInfo: (fingerprint: string) =>
    ipcRenderer.invoke(IPC.ROSETTA_BOOK_INFO, fingerprint),
  getActiveRosettaImport: (): Promise<Result<RosettaActiveImport | null, AppError>> =>
    ipcRenderer.invoke(IPC.ROSETTA_ACTIVE_IMPORT),
  queryRosettaBook: (query: RosettaQuery) => ipcRenderer.invoke(IPC.ROSETTA_QUERY_BOOK, query),
  rebuildRosettaToc: (payload: RosettaTocRebuildPayload) =>
    ipcRenderer.invoke(IPC.ROSETTA_REBUILD_TOC, payload),
  previewBodyWatermark: (payload: RosettaBodyWatermarkPreviewPayload) =>
    ipcRenderer.invoke(IPC.ROSETTA_PREVIEW_BODY_WATERMARK, payload),
  applyBodyWatermark: (payload: RosettaBodyWatermarkApplyPayload) =>
    ipcRenderer.invoke(IPC.ROSETTA_APPLY_BODY_WATERMARK, payload),
  inspectRosettaContent: (payload: RosettaInspectContentPayload) =>
    ipcRenderer.invoke(IPC.ROSETTA_INSPECT_CONTENT, payload),
  getBunRuntimeStatus: () => ipcRenderer.invoke(IPC.BUN_GET_STATUS),
  installBunRuntime: () => ipcRenderer.invoke(IPC.BUN_INSTALL),
  toggleDevTools: () => {
    ipcRenderer.send(IPC.APP_TOGGLE_DEVTOOLS)
  },
  logRendererError: (payload: RendererErrorPayload) =>
    ipcRenderer.invoke(IPC.APP_LOG_RENDERER_ERROR, payload),
  getErrorLogPath: () => ipcRenderer.invoke(IPC.APP_GET_ERROR_LOG_PATH),
  setVerboseLogs: (enabled: boolean) => {
    ipcRenderer.send(IPC.APP_SET_VERBOSE_LOGS, enabled)
  },
  listReadingMarks: (filePath: string) => ipcRenderer.invoke(IPC.MARKS_LIST, filePath),
  createReadingMark: (payload) => ipcRenderer.invoke(IPC.MARKS_CREATE, payload),
  updateReadingMark: (payload) => ipcRenderer.invoke(IPC.MARKS_UPDATE, payload),
  deleteReadingMark: (id: string) => ipcRenderer.invoke(IPC.MARKS_DELETE, id),
  searchReadingMarks: (payload) => ipcRenderer.invoke(IPC.MARKS_SEARCH, payload),
  listReadingMarksByChapter: (payload) =>
    ipcRenderer.invoke(IPC.MARKS_LIST_BY_CHAPTER, payload),
  listDueFlashcards: (payload) => ipcRenderer.invoke(IPC.FLASHCARDS_LIST_DUE, payload),
  appendFlashcardReview: (payload) =>
    ipcRenderer.invoke(IPC.FLASHCARDS_APPEND_REVIEW, payload),
  listAcpRuntimes: () => ipcRenderer.invoke(IPC.ACP_LIST_RUNTIMES),
  acpAuthPreflight: (payload) => ipcRenderer.invoke(IPC.ACP_AUTH_PREFLIGHT, payload),
  acpConnect: (payload) => ipcRenderer.invoke(IPC.ACP_CONNECT, payload),
  acpAuthenticate: (payload) => ipcRenderer.invoke(IPC.ACP_AUTHENTICATE, payload),
  acpLoadSession: (payload) => ipcRenderer.invoke(IPC.ACP_LOAD_SESSION, payload),
  acpDisconnect: () => ipcRenderer.invoke(IPC.ACP_DISCONNECT),
  acpSessionNew: (payload) => ipcRenderer.invoke(IPC.ACP_SESSION_NEW, payload),
  acpPrompt: (payload) => ipcRenderer.invoke(IPC.ACP_PROMPT, payload),
  acpCancel: (payload) => ipcRenderer.invoke(IPC.ACP_CANCEL, payload),
  acpSetConfigOption: (payload) => ipcRenderer.invoke(IPC.ACP_SET_CONFIG_OPTION, payload),
  getAcpProvider: () => ipcRenderer.invoke(IPC.ACP_PROVIDER_GET),
  saveAcpProvider: (payload) => ipcRenderer.invoke(IPC.ACP_PROVIDER_SAVE, payload),
  clearAcpProvider: () => ipcRenderer.invoke(IPC.ACP_PROVIDER_CLEAR),
  getAcpProxySettings: () => ipcRenderer.invoke(IPC.ACP_PROXY_GET),
  saveAcpProxySettings: (payload) => ipcRenderer.invoke(IPC.ACP_PROXY_SAVE, payload),
  acpRespondPermission: (payload) => {
    ipcRenderer.send(IPC.ACP_PERMISSION_RESPONSE, payload)
  },
  acpRespondSnapshot: (payload) => {
    ipcRenderer.send(IPC.ACP_SNAPSHOT_RESPONSE, payload)
  },
  onAcpSessionUpdate: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => {
      callback(payload)
    }
    ipcRenderer.on(IPC.ACP_SESSION_UPDATE, handler)
    return () => {
      ipcRenderer.removeListener(IPC.ACP_SESSION_UPDATE, handler)
    }
  },
  onAcpStatusChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => {
      callback(payload)
    }
    ipcRenderer.on(IPC.ACP_STATUS_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(IPC.ACP_STATUS_CHANGED, handler)
    }
  },
  onAcpPermissionRequest: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => {
      callback(payload)
    }
    ipcRenderer.on(IPC.ACP_PERMISSION_REQUEST, handler)
    return () => {
      ipcRenderer.removeListener(IPC.ACP_PERMISSION_REQUEST, handler)
    }
  },
  onAcpSnapshotRequest: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => {
      callback(payload)
    }
    ipcRenderer.on(IPC.ACP_SNAPSHOT_REQUEST, handler)
    return () => {
      ipcRenderer.removeListener(IPC.ACP_SNAPSHOT_REQUEST, handler)
    }
  },
  probeAgyCli: () => ipcRenderer.invoke(IPC.ACP_PROBE_AGY_CLI),
  installAgyCli: () => ipcRenderer.invoke(IPC.ACP_INSTALL_AGY_CLI),
  fetchWebDocPage: (payload: WebDocFetchPayloadWithMarkdown) =>
    ipcRenderer.invoke(IPC.WEB_DOC_FETCH_PAGE, payload),
  discoverWebDocToc: (payload: WebDocDiscoverTocPayload) =>
    ipcRenderer.invoke(IPC.WEB_DOC_DISCOVER_TOC, payload),
  getPdfOcrToc: (payload: GetPdfOcrTocPayload) =>
    ipcRenderer.invoke(IPC.OCR_GET_PDF_TOC, payload),
  recognizePdfOcrToc: (payload: RecognizePdfTocPayload) =>
    ipcRenderer.invoke(IPC.OCR_RECOGNIZE_PDF_TOC, payload),
  detectPdfTocPages: (payload: DetectPdfTocPagesPayload) =>
    ipcRenderer.invoke(IPC.OCR_DETECT_PDF_TOC_PAGES, payload),
  deletePdfOcrToc: (payload: GetPdfOcrTocPayload) =>
    ipcRenderer.invoke(IPC.OCR_DELETE_PDF_TOC, payload),
  getPdfOcrPage: (payload: GetPdfOcrPagePayload) =>
    ipcRenderer.invoke(IPC.OCR_GET_PDF_PAGE, payload),
  recognizePdfOcrPage: (payload: RecognizePdfPagePayload) =>
    ipcRenderer.invoke(IPC.OCR_RECOGNIZE_PDF_PAGE, payload),
  listPdfOcrPages: (payload: ListPdfOcrPagesPayload) =>
    ipcRenderer.invoke(IPC.OCR_LIST_PDF_PAGES, payload),
  clearPdfOcrCache: (payload: GetPdfOcrTocPayload) =>
    ipcRenderer.invoke(IPC.OCR_CLEAR_PDF_CACHE, payload),
  clearAllPdfOcrCache: () => ipcRenderer.invoke(IPC.OCR_CLEAR_ALL_CACHE),
  savePdfOcrToc: (payload: SavePdfOcrTocPayload) =>
    ipcRenderer.invoke(IPC.OCR_SAVE_PDF_TOC, payload),
  getOcrComponentStatus: () => ipcRenderer.invoke(IPC.OCR_GET_COMPONENT_STATUS),
  ensureOcrComponent: () => ipcRenderer.invoke(IPC.OCR_ENSURE_COMPONENT),
  cancelOcrComponentDownload: () => ipcRenderer.invoke(IPC.OCR_CANCEL_COMPONENT_DOWNLOAD),
  classifyPdfDocument: (payload: ClassifyPdfDocumentPayload) =>
    ipcRenderer.invoke(IPC.PDF_INSPECT_CLASSIFY, payload),
  extractPdfBookMarkdown: (payload: ExtractPdfBookMarkdownPayload) =>
    ipcRenderer.invoke(IPC.PDF_INSPECT_BOOK_MARKDOWN, payload),
  onOcrComponentStatus: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => {
      callback(payload)
    }
    ipcRenderer.on(IPC.OCR_COMPONENT_STATUS, handler)
    return () => {
      ipcRenderer.removeListener(IPC.OCR_COMPONENT_STATUS, handler)
    }
  },
  checkAppUpdate: () => ipcRenderer.invoke(IPC.APP_UPDATE_CHECK),
  downloadAppUpdate: () => ipcRenderer.invoke(IPC.APP_UPDATE_DOWNLOAD),
  installAppUpdate: () => ipcRenderer.invoke(IPC.APP_UPDATE_INSTALL),
  getAppUpdateStatus: () => ipcRenderer.invoke(IPC.APP_UPDATE_GET_STATUS),
  onAppUpdateStatus: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => {
      callback(payload)
    }
    ipcRenderer.on(IPC.APP_UPDATE_STATUS, handler)
    return () => {
      ipcRenderer.removeListener(IPC.APP_UPDATE_STATUS, handler)
    }
  },
  appendQuizSession: (session: QuizSessionRecord) =>
    ipcRenderer.invoke(IPC.QUIZ_APPEND_SESSION, session),
  getAllQuizSessions: () => ipcRenderer.invoke(IPC.QUIZ_GET_ALL_SESSIONS),
  getQuizSessionsByFile: (filePath: string) =>
    ipcRenderer.invoke(IPC.QUIZ_GET_SESSIONS_BY_FILE, filePath),
  getAiSession: (payload) => ipcRenderer.invoke(IPC.AI_SESSIONS_GET, payload),
  putAiSession: (payload) => ipcRenderer.invoke(IPC.AI_SESSIONS_PUT, payload),
  touchAiSession: (payload) => ipcRenderer.invoke(IPC.AI_SESSIONS_TOUCH, payload),
  getSyncConfig: () => ipcRenderer.invoke(IPC.SYNC_GET_CONFIG),
  saveSyncConfig: (config) => ipcRenderer.invoke(IPC.SYNC_SAVE_CONFIG, config),
  testSyncConnection: (config) => ipcRenderer.invoke(IPC.SYNC_TEST_CONNECTION, config),
  runSyncNow: () => ipcRenderer.invoke(IPC.SYNC_RUN_NOW),
  getSyncStatus: () => ipcRenderer.invoke(IPC.SYNC_GET_STATUS),
  onSyncStatusChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) => {
      callback(status)
    }
    ipcRenderer.on(IPC.SYNC_STATUS_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(IPC.SYNC_STATUS_CHANGED, handler)
    }
  },
  onApplyRemoteProgress: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, progressJson: string) => {
      callback(progressJson)
    }
    ipcRenderer.on(IPC.SYNC_APPLY_REMOTE_PROGRESS, handler)
    return () => {
      ipcRenderer.removeListener(IPC.SYNC_APPLY_REMOTE_PROGRESS, handler)
    }
  },
  saveLocalProgress: (progressJson: string) =>
    ipcRenderer.invoke(IPC.SYNC_SAVE_LOCAL_PROGRESS, progressJson),
  /* ===== 语音朗读（TTS / Gemini TTS） ===== */
  getTtsConfig: () => ipcRenderer.invoke(IPC.TTS_GET_CONFIG),
  saveTtsConfig: (config) => ipcRenderer.invoke(IPC.TTS_SAVE_CONFIG, config),
  synthesizeTts: (payload) => ipcRenderer.invoke(IPC.TTS_SYNTHESIZE, payload),
  synthesizeTtsStream: (payload) => ipcRenderer.invoke(IPC.TTS_SYNTHESIZE_STREAM, payload),
  cancelTtsStream: (streamId) => ipcRenderer.invoke(IPC.TTS_CANCEL_STREAM, streamId),
  onTtsStreamProgress: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => callback(payload)
    ipcRenderer.on(IPC.TTS_STREAM_PROGRESS, handler)
    return () => ipcRenderer.removeListener(IPC.TTS_STREAM_PROGRESS, handler)
  },
  onTtsStreamChunk: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => {
      callback(payload)
    }
    ipcRenderer.on(IPC.TTS_STREAM_CHUNK, handler)
    return () => {
      ipcRenderer.removeListener(IPC.TTS_STREAM_CHUNK, handler)
    }
  },
  onTtsStreamEnd: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => {
      callback(payload)
    }
    ipcRenderer.on(IPC.TTS_STREAM_END, handler)
    return () => {
      ipcRenderer.removeListener(IPC.TTS_STREAM_END, handler)
    }
  },
  onTtsStreamError: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => {
      callback(payload)
    }
    ipcRenderer.on(IPC.TTS_STREAM_ERROR, handler)
    return () => {
      ipcRenderer.removeListener(IPC.TTS_STREAM_ERROR, handler)
    }
  },
  testTtsKey: (payload) => ipcRenderer.invoke(IPC.TTS_TEST_KEY, payload),
  getTtsCacheStats: () => ipcRenderer.invoke(IPC.TTS_GET_CACHE_STATS),
  clearTtsCache: () => ipcRenderer.invoke(IPC.TTS_CLEAR_CACHE),
  listTtsModels: (apiKey?: string) => ipcRenderer.invoke(IPC.TTS_LIST_MODELS, apiKey),
  listTtsVoices: (provider?: string, apiKey?: string, region?: string) =>
    ipcRenderer.invoke(IPC.TTS_LIST_VOICES, provider, apiKey, region),
  createTtsBatchJob: (payload) => ipcRenderer.invoke(IPC.TTS_CREATE_BATCH_JOB, payload),
  getTtsBatchJob: (name, apiKey) => ipcRenderer.invoke(IPC.TTS_GET_BATCH_JOB, name, apiKey),
  cancelTtsBatchJob: (name, apiKey) =>
    ipcRenderer.invoke(IPC.TTS_CANCEL_BATCH_JOB, name, apiKey),
  /* ===== Git 版本控制 ===== */
  gitStatus: (cwd) => ipcRenderer.invoke(IPC.GIT_STATUS, cwd),
  gitPush: (payload) => ipcRenderer.invoke(IPC.GIT_PUSH, payload),
  gitCommit: (payload) => ipcRenderer.invoke(IPC.GIT_COMMIT, payload),
  gitDiff: (payload) => ipcRenderer.invoke(IPC.GIT_DIFF, payload),
  gitBranches: (cwd) => ipcRenderer.invoke(IPC.GIT_BRANCHES, cwd),
  /* ===== 远程与 WSL 环境 ===== */
  remoteListWslDistros: () => ipcRenderer.invoke(IPC.REMOTE_LIST_WSL_DISTROS),
  remoteGetWslHome: (distro) => ipcRenderer.invoke(IPC.REMOTE_GET_WSL_HOME, distro),
  remoteBrowseWsl: (payload) => ipcRenderer.invoke(IPC.REMOTE_BROWSE_WSL, payload),
  remoteConnectWsl: (payload) => ipcRenderer.invoke(IPC.REMOTE_WSL_CONNECT, payload),
  remoteDisconnectWsl: () => ipcRenderer.invoke(IPC.REMOTE_WSL_DISCONNECT),
  remoteWslStatus: () => ipcRenderer.invoke(IPC.REMOTE_WSL_STATUS),
  remoteWslStat: (payload) => ipcRenderer.invoke(IPC.REMOTE_WSL_STAT, payload),
  remoteOpenWslWorkspace: (payload) => ipcRenderer.invoke(IPC.REMOTE_WSL_OPEN_WORKSPACE, payload),
  remoteListSshConfigHosts: () => ipcRenderer.invoke(IPC.REMOTE_LIST_SSH_CONFIG_HOSTS),
  /* ===== 远端工作区服务本地管道（A2） ===== */
  remoteServerConnect: (payload) => ipcRenderer.invoke(IPC.REMOTE_SERVER_CONNECT, payload),
  remoteServerInvoke: (payload) => ipcRenderer.invoke(IPC.REMOTE_SERVER_INVOKE, payload),
  remoteServerDisconnect: (connectionId) => ipcRenderer.invoke(IPC.REMOTE_SERVER_DISCONNECT, connectionId),
  remoteServerStatus: (connectionId) => ipcRenderer.invoke(IPC.REMOTE_SERVER_STATUS, connectionId),
}

contextBridge.exposeInMainWorld('electronAPI', {
  ...electronAPI,
  // 上游 contracts 补 `TYPST_EXPORT_HTML` 前经本仓字面通道透出，见 ipc/typst-handlers。
  typstExportHtml: (payload: TypstExportPayload) => ipcRenderer.invoke('typst:export-html', payload),
})
const terminalAPI: TerminalAPI = {
  profiles: () => ipcRenderer.invoke(TERMINAL_IPC.profiles),
  list: () => ipcRenderer.invoke(TERMINAL_IPC.list),
  create: payload => ipcRenderer.invoke(TERMINAL_IPC.create, payload),
  write: (id, data) => ipcRenderer.invoke(TERMINAL_IPC.write, id, data),
  resize: (id, cols, rows) => ipcRenderer.invoke(TERMINAL_IPC.resize, id, cols, rows),
  read: (id, cursor) => ipcRenderer.invoke(TERMINAL_IPC.read, id, cursor),
  close: id => ipcRenderer.invoke(TERMINAL_IPC.close, id),
  onEvent: callback => {
    const listener = (_event: Electron.IpcRendererEvent, event: TerminalEvent) => callback(event)
    ipcRenderer.on(TERMINAL_IPC.event, listener)
    return () => ipcRenderer.removeListener(TERMINAL_IPC.event, listener)
  },
}
contextBridge.exposeInMainWorld('montreeTerminal', terminalAPI)
const inlineCompletionAPI: InlineCompletionAPI = {
  complete: (request) => ipcRenderer.invoke(INLINE_COMPLETION_IPC.complete, request),
  cancel: (requestId) => ipcRenderer.invoke(INLINE_COMPLETION_IPC.cancel, requestId),
  status: () => ipcRenderer.invoke(INLINE_COMPLETION_IPC.status),
  providerStatus: () => ipcRenderer.invoke(INLINE_COMPLETION_PROVIDER_IPC.get),
  saveProvider: (payload) => ipcRenderer.invoke(INLINE_COMPLETION_PROVIDER_IPC.save, payload),
  clearProvider: () => ipcRenderer.invoke(INLINE_COMPLETION_PROVIDER_IPC.clear),
  chatGptStatus: () => ipcRenderer.invoke(INLINE_COMPLETION_CHATGPT_IPC.status),
  loginChatGpt: () => ipcRenderer.invoke(INLINE_COMPLETION_CHATGPT_IPC.login),
  logoutChatGpt: () => ipcRenderer.invoke(INLINE_COMPLETION_CHATGPT_IPC.logout),
  listProviderModels: (payload) => ipcRenderer.invoke(INLINE_COMPLETION_MODEL_IPC.list, payload),
}
contextBridge.exposeInMainWorld('montreeInlineCompletion', inlineCompletionAPI)
const agentInspectionAPI: AgentInspectionAPI = {
  inspect: (request) => ipcRenderer.invoke(AGENT_INSPECTION_IPC.inspect, request),
  skill: (request) => ipcRenderer.invoke(AGENT_INSPECTION_IPC.skill, request),
  reveal: (request) => ipcRenderer.invoke(AGENT_INSPECTION_IPC.reveal, request),
}
contextBridge.exposeInMainWorld('montreeAgentInspection', agentInspectionAPI)
const htmlPreviewAPI: HtmlPreviewAPI = {
  resolveLink: (token, href) => ipcRenderer.invoke(HTML_PREVIEW_IPC.resolveLink, token, href),
  register: (filePath) => ipcRenderer.invoke(HTML_PREVIEW_IPC.register, filePath),
  update: (token, html) => ipcRenderer.invoke(HTML_PREVIEW_IPC.update, token, html),
  release: (token) => ipcRenderer.invoke(HTML_PREVIEW_IPC.release, token),
}
contextBridge.exposeInMainWorld('montreeHtmlPreview', htmlPreviewAPI)
const acpElicitationAPI: AcpElicitationAPI = {
  subscribe: callback => {
    const handler = (_event: Electron.IpcRendererEvent, event: ElicitationEvent) => callback(event)
    ipcRenderer.on(ACP_ELICITATION_IPC.event, handler)
    return () => { ipcRenderer.removeListener(ACP_ELICITATION_IPC.event, handler) }
  },
  respond: reply => ipcRenderer.invoke(ACP_ELICITATION_IPC.respond, reply),
  openUrl: id => ipcRenderer.invoke(ACP_ELICITATION_IPC.openUrl, id),
}
contextBridge.exposeInMainWorld('montreeAcpElicitation', acpElicitationAPI)
const acpV1API: AcpV1API = {
  discoverRuntimes: () => ipcRenderer.invoke(ACP_V1_IPC.discoverRuntimes),
  getCapabilities: payload => ipcRenderer.invoke(ACP_V1_IPC.getCapabilities, payload),
  getRuntimeStates: () => ipcRenderer.invoke(ACP_V1_IPC.getRuntimeStates),
  replaySessionEvents: payload => ipcRenderer.invoke(ACP_V1_IPC.replaySessionEvents, payload),
  disconnectRuntime: payload => ipcRenderer.invoke(ACP_V1_IPC.disconnectRuntime, payload),
  setActiveRuntime: runtimeId => ipcRenderer.invoke(ACP_V1_IPC.setActiveRuntime, runtimeId),
  logout: payload => ipcRenderer.invoke(ACP_V1_IPC.logout, payload),
  setSessionMode: payload => ipcRenderer.invoke(ACP_V1_IPC.setMode, payload),
  listSessions: payload => ipcRenderer.invoke(ACP_V1_IPC.listSessions, payload),
  deleteSession: payload => ipcRenderer.invoke(ACP_V1_IPC.deleteSession, payload),
  setSessionTitle: payload => ipcRenderer.invoke(ACP_V1_IPC.setSessionTitle, payload),
  archiveSession: payload => ipcRenderer.invoke(ACP_V1_IPC.archiveSession, payload),
  unarchiveSession: payload => ipcRenderer.invoke(ACP_V1_IPC.unarchiveSession, payload),
  steerSession: payload => ipcRenderer.invoke(ACP_V1_IPC.steerSession, payload),
  compactSession: payload => ipcRenderer.invoke(ACP_V1_IPC.compactSession, payload),
  forkSession: payload => ipcRenderer.invoke(ACP_V1_IPC.forkSession, payload),
  rewindSession: payload => ipcRenderer.invoke(ACP_V1_IPC.rewindSession, payload),
  getQuota: payload => ipcRenderer.invoke(ACP_V1_IPC.getQuota, payload),
  setAntigravityMcpWriteTrust: enabled => ipcRenderer.invoke(ACP_V1_IPC.setAntigravityMcpWriteTrust, enabled),
  setAutoApproveAllTools: enabled => ipcRenderer.invoke(ACP_V1_IPC.setAutoApproveAllTools, enabled),
  setMcpCodeMode: mode => ipcRenderer.invoke(ACP_V1_IPC.setMcpCodeMode, mode),
  setMcpDocumentProfile: profile => ipcRenderer.invoke(ACP_V1_IPC.setMcpDocumentProfile, profile),
  setGenerativeUiEnabled: enabled => ipcRenderer.invoke(ACP_V1_IPC.setGenerativeUiEnabled, enabled),
  recoverPresentOutputs: items => ipcRenderer.invoke(ACP_V1_IPC.recoverPresentOutputs, items),
  readTerminalOutput: payload => ipcRenderer.invoke(ACP_V1_IPC.readTerminalOutput, payload),
  killTerminal: payload => ipcRenderer.invoke(ACP_V1_IPC.killTerminal, payload),
  onSnapshotCancel: callback => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AcpSnapshotCancelEvent) => callback(payload)
    ipcRenderer.on(ACP_V1_IPC.snapshotCancel, handler)
    return () => {
      ipcRenderer.removeListener(ACP_V1_IPC.snapshotCancel, handler)
    }
  },
  reportSnapshotProgress: payload => ipcRenderer.send(ACP_V1_IPC.snapshotProgress, payload),
}
contextBridge.exposeInMainWorld('montreeAcpV1', acpV1API)
const translationAPI: TranslationAPI = {
  onOutput: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => callback(payload)
    ipcRenderer.on(TRANSLATION_IPC.output, handler)
    return () => ipcRenderer.removeListener(TRANSLATION_IPC.output, handler)
  },
  connect: (runtimeId) => ipcRenderer.invoke(TRANSLATION_IPC.connect, runtimeId),
  authenticate: (payload) => ipcRenderer.invoke(TRANSLATION_IPC.authenticate, payload),
  sessionNew: (payload) => ipcRenderer.invoke(TRANSLATION_IPC.sessionNew, payload),
  loadSession: (payload) => ipcRenderer.invoke(TRANSLATION_IPC.loadSession, payload),
  prompt: (payload) => ipcRenderer.invoke(TRANSLATION_IPC.prompt, payload),
  setConfigOption: (payload) => ipcRenderer.invoke(TRANSLATION_IPC.setConfigOption, payload),
  onSessionUpdate: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) => callback(value)
    ipcRenderer.on(TRANSLATION_IPC.update, handler)
    return () => ipcRenderer.removeListener(TRANSLATION_IPC.update, handler)
  },
  onStatusChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) => callback(value)
    ipcRenderer.on(TRANSLATION_IPC.status, handler)
    return () => ipcRenderer.removeListener(TRANSLATION_IPC.status, handler)
  },
}
contextBridge.exposeInMainWorld('montreeTranslation', translationAPI)
const fileDropAPI: FileDropAPI = {
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) ?? ''
    } catch {
      return ''
    }
  },
  classifyPath: (targetPath) => ipcRenderer.invoke(FILE_DROP_IPC.classifyPath, targetPath),
}
contextBridge.exposeInMainWorld('montreeFileDrop', fileDropAPI)

const binaryDocumentOpenAPI: BinaryDocumentOpenAPI = {
  stat: (filePath) => ipcRenderer.invoke(BINARY_DOCUMENT_OPEN_IPC.stat, filePath),
  onProgress: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: BinaryDocumentOpenProgress) => callback(progress)
    ipcRenderer.on(BINARY_DOCUMENT_OPEN_IPC.progress, handler)
    return () => { ipcRenderer.removeListener(BINARY_DOCUMENT_OPEN_IPC.progress, handler) }
  },
}
contextBridge.exposeInMainWorld('montreeBinaryDocumentOpen', binaryDocumentOpenAPI)

const resourceSlotsAPI: ResourceSlotsAPI = {
  list: () => ipcRenderer.invoke(RESOURCE_SLOTS_IPC.list),
  create: (payload) => ipcRenderer.invoke(RESOURCE_SLOTS_IPC.create, payload),
  update: (payload) => ipcRenderer.invoke(RESOURCE_SLOTS_IPC.update, payload),
  remove: (slotId) => ipcRenderer.invoke(RESOURCE_SLOTS_IPC.remove, slotId),
  open: (payload) => ipcRenderer.invoke(RESOURCE_SLOTS_IPC.open, payload),
  close: (slotId) => ipcRenderer.invoke(RESOURCE_SLOTS_IPC.close, slotId),
  clearSession: (slotId) => ipcRenderer.invoke(RESOURCE_SLOTS_IPC.clearSession, slotId),
  resetSlot: (slotId) => ipcRenderer.invoke(RESOURCE_SLOTS_IPC.resetSlot, slotId),
  listDownloads: () => ipcRenderer.invoke(RESOURCE_SLOTS_IPC.listDownloads),
  openDownloadedFile: (payload) => ipcRenderer.invoke(RESOURCE_SLOTS_IPC.openDownloadedFile, payload),
  revealDownloadedFile: (filePath) => ipcRenderer.invoke(RESOURCE_SLOTS_IPC.revealDownloadedFile, filePath),
  pickDownloadDir: () => ipcRenderer.invoke(RESOURCE_SLOTS_IPC.pickDownloadDir),
  browserGetState: (slotId) => ipcRenderer.invoke(RESOURCE_SLOTS_IPC.browserGetState, slotId),
  browserCommand: (slotId, command) => ipcRenderer.invoke(RESOURCE_SLOTS_IPC.browserCommand, slotId, command),
  onBrowserState: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, state: ResourceBrowserState) => callback(state)
    ipcRenderer.on(RESOURCE_SLOTS_IPC.onBrowserState, handler)
    return () => { ipcRenderer.removeListener(RESOURCE_SLOTS_IPC.onBrowserState, handler) }
  },
  onDownloadEvent: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, item: ResourceDownloadItem) => callback(item)
    ipcRenderer.on(RESOURCE_SLOTS_IPC.onDownloadEvent, handler)
    return () => { ipcRenderer.removeListener(RESOURCE_SLOTS_IPC.onDownloadEvent, handler) }
  },
  onOpenFileRequest: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, request: ResourceOpenFileRequest) => callback(request)
    ipcRenderer.on(RESOURCE_SLOTS_IPC.onOpenFileRequest, handler)
    return () => { ipcRenderer.removeListener(RESOURCE_SLOTS_IPC.onOpenFileRequest, handler) }
  },
}
contextBridge.exposeInMainWorld('montreeResourceSlots', resourceSlotsAPI)

const windowZoomAPI: WindowZoomAPI = {
  adjust: (direction) => ipcRenderer.invoke(APP_ZOOM_IPC.adjust, direction),
}
contextBridge.exposeInMainWorld('montreeWindowZoom', windowZoomAPI)
