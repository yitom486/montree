/// <reference types="vite/client" />

import type { AppError, ElectronAPI, Result, TypstExportPayload, TypstExportResult } from '@montree/contracts'
import type { TerminalAPI } from '../contracts/terminal'
import type { AcpElicitationAPI } from '../contracts/acp-elicitation'
import type { AcpV1API } from '../contracts/acp'
import type { TranslationAPI } from '../contracts/translation'
import type { WebDocBrowserAPI, WebDocImagesAPI } from '../contracts/web-doc'
import type { HnAPI } from '../contracts/hn'
import type { FeedAPI, FeedAuthAPI } from '../contracts/feed'
import type { AgentInspectionAPI } from '../contracts/agent-inspection'
import type { HtmlPreviewAPI } from '../contracts/html-preview'
import type { InlineCompletionAPI } from '../contracts/inline-completion'
import type { FileDropAPI } from '../contracts/file-drop'
import type { BinaryDocumentOpenAPI } from '../contracts/binary-document-open'
import type { ResourceSlotsAPI } from '../contracts/resource-slots'
import type { WindowZoomAPI } from '../contracts/window-zoom'
import type {
  WebDocFetchPayloadWithMarkdown,
  WebDocFetchResultWithMarkdown,
} from '../contracts/web-doc'

/**
 * 上游 contracts 补 `TYPST_EXPORT_HTML` 前，preload 经本仓字面通道透出，
 * 此处同步放宽声明；contracts 补上后删掉该扩展。
 */
export interface MontreeElectronAPI extends ElectronAPI {
  typstExportHtml: (payload: TypstExportPayload) => Promise<Result<TypstExportResult, AppError>>
  fetchWebDocPage: (
    payload: WebDocFetchPayloadWithMarkdown,
  ) => Promise<Result<WebDocFetchResultWithMarkdown, AppError>>
}

declare global {
  interface Window {
    electronAPI?: MontreeElectronAPI
    montreeTerminal?: TerminalAPI
    montreeAcpElicitation?: AcpElicitationAPI
    montreeAcpV1?: AcpV1API
    montreeTranslation?: TranslationAPI
    montreeWebDocImages?: WebDocImagesAPI
    montreeWebDocBrowser?: WebDocBrowserAPI
    montreeHn?: HnAPI
    montreeFeed?: FeedAPI
    montreeFeedAuth?: FeedAuthAPI
    montreeAgentInspection?: AgentInspectionAPI
    montreeHtmlPreview?: HtmlPreviewAPI
    montreeInlineCompletion?: InlineCompletionAPI
    montreeFileDrop?: FileDropAPI
    montreeBinaryDocumentOpen?: BinaryDocumentOpenAPI
    montreeResourceSlots?: ResourceSlotsAPI
    montreeWindowZoom?: WindowZoomAPI
  }
}

export {}
