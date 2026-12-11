import { dialog, BrowserWindow } from 'electron'
import { dirname, extname, join } from 'path'
import { mkdir, readFile, stat, writeFile } from 'fs/promises'
import type { ClassifiedDroppedPath } from '../../contracts/file-drop'
import {
  ALL_DOCUMENT_EXTENSIONS,
  DATA_EXTENSIONS,
  DEFAULT_SAVE_FILENAME,
  HTML_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  TYPST_EXTENSIONS,
  OFFICE_EXTENSIONS,
  getDocumentKind,
  isTextDocumentKind,
  isOfficeDocumentKind,
} from '@montree/contracts'
import { IMAGE_EXTENSION_BY_MIME } from '@montree/contracts'
import { toAppError, type AppError } from '@montree/contracts'
import { err, ok, type Result } from '@montree/contracts'
import type {
  ExportDocumentPayload,
  ExportDocumentResult,
  ExportMarkdownPayload,
  OpenDialogOptions,
  OpenDocumentResult,
  OpenFileResult,
  OpenFolderResult,
  ReadImageResult,
  SaveFilePayload,
  SaveFileResult,
  SavePastedImagePayload,
  SavePastedImageResult,
} from '@montree/contracts'
import { scanWorkspace } from './workspace'
import { resolveExportSavePath } from './export-save-path'
import { maybeExportWeavonPdf } from './weavon-pdf'
import { weavonRuntime } from './weavon-runtime'
import {
  DOCUMENT_IMAGE_EXTENSIONS,
  getImageMimeType,
  isImageFileExtension,
} from './image-formats'

export { readBinaryFileByPath, statBinaryFileByPath } from './binary-document-open'

const ALL_OPEN_EXTENSIONS = [...ALL_DOCUMENT_EXTENSIONS, ...DOCUMENT_IMAGE_EXTENSIONS]

/** Electron 文件对话框过滤器 */
export const MARKDOWN_DIALOG_FILTERS = [
  { name: 'Markdown', extensions: [...MARKDOWN_EXTENSIONS] },
  { name: 'All Files', extensions: ['*'] },
]

/** 打开文件对话框：Markdown + 电子书 + 数据表格 + Office + 图片 */
export const DOCUMENT_DIALOG_FILTERS = [
  { name: '所有支持格式', extensions: ALL_OPEN_EXTENSIONS },
  { name: 'Markdown', extensions: [...MARKDOWN_EXTENSIONS] },
  { name: 'HTML 网页', extensions: [...HTML_EXTENSIONS] },
  { name: 'Typst', extensions: [...TYPST_EXTENSIONS] },
  { name: 'PDF', extensions: ['pdf'] },
  { name: 'EPUB', extensions: ['epub'] },
  { name: 'MOBI / Kindle', extensions: ['mobi', 'azw3', 'azw'] },
  { name: '数据表格与日志', extensions: [...DATA_EXTENSIONS] },
  { name: 'Office 文档', extensions: [...OFFICE_EXTENSIONS] },
  { name: '图片', extensions: [...DOCUMENT_IMAGE_EXTENSIONS] },
  { name: 'All Files', extensions: ['*'] },
]

export const HTML_DIALOG_FILTERS = [{ name: 'HTML', extensions: ['html', 'htm'] }]

export const PDF_DIALOG_FILTERS = [{ name: 'PDF', extensions: ['pdf'] }]

/** 粘贴图片默认保存到 Markdown 文件同级的 assets 目录 */
export const PASTED_IMAGE_ASSETS_DIR = 'assets'

const markdownFilters = MARKDOWN_DIALOG_FILTERS

export async function openDocumentDialog(
  options: OpenDialogOptions = {},
): Promise<Result<OpenDocumentResult, AppError>> {
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: '打开文件',
      filters: DOCUMENT_DIALOG_FILTERS,
      properties: ['openFile'],
      ...(options.defaultPath ? { defaultPath: options.defaultPath } : {}),
    })

    if (canceled || filePaths.length === 0) {
      return err({ code: 'CANCELLED', message: '已取消打开文件' })
    }

    const filePath = filePaths[0]!
    const kind = getDocumentKind(filePath)

    if (isTextDocumentKind(kind)) {
      const content = await readFile(filePath, 'utf-8')
      return ok({ filePath, kind, content })
    }

    if (kind === 'pdf' || kind === 'epub' || kind === 'mobi' || isOfficeDocumentKind(kind)) {
      return ok({ filePath, kind })
    }

    if (isImageFileExtension(extname(filePath).toLowerCase())) {
      // DocumentKind 暂不含图片；渲染端按扩展名分流到 ImageViewer，仅借道“无正文”分支。
      return ok({ filePath, kind: 'image' } as unknown as OpenDocumentResult)
    }

    return err({
      code: 'UNSUPPORTED_FORMAT',
      message: '不支持的文件格式',
    })
  } catch (error) {
    return err(toAppError(error, '打开文件失败'))
  }
}

export async function classifyDroppedPath(
  targetPath: string,
): Promise<Result<ClassifiedDroppedPath, AppError>> {
  const trimmed = typeof targetPath === 'string' ? targetPath.trim() : ''
  if (!trimmed) {
    return err({ code: 'INVALID_ARGUMENT', message: '拖入路径不能为空' })
  }
  try {
    const info = await stat(trimmed)
    if (info.isDirectory()) {
      return ok({ path: trimmed, kind: 'directory' })
    }
    if (info.isFile()) {
      return ok({ path: trimmed, kind: 'file' })
    }
    return err({ code: 'UNSUPPORTED_FORMAT', message: '不支持拖入该类型的系统对象' })
  } catch (error) {
    return err(toAppError(error, '无法读取拖入路径'))
  }
}

/** @deprecated 使用 openDocumentDialog */
export async function openFileDialog(
  options: OpenDialogOptions = {},
): Promise<Result<OpenFileResult, AppError>> {
  const result = await openDocumentDialog(options)
  if (!result.ok) return result
  if (!('content' in result.value)) {
    return err({
      code: 'UNSUPPORTED_FORMAT',
      message: '请选择可读取的文本或数据文件',
    })
  }
  return ok({ filePath: result.value.filePath, content: result.value.content })
}

export async function scanWorkspaceFolder(
  rootPath: string,
): Promise<Result<OpenFolderResult, AppError>> {
  try {
    const tree = await scanWorkspace(rootPath)
    return ok({ rootPath, tree })
  } catch (error) {
    return err(toAppError(error, '扫描工作区失败'))
  }
}

export async function openFolderDialog(
  options: OpenDialogOptions = {},
): Promise<Result<OpenFolderResult, AppError>> {
  try {
    // E2E 测试时通过环境变量跳过原生对话框（先例见 export-save-path.ts）。
    const e2ePath = process.env.E2E_AUTO_OPEN_PATH?.trim()
    if (e2ePath) {
      return scanWorkspaceFolder(e2ePath)
    }

    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: '打开文件夹',
      properties: ['openDirectory'],
      ...(options.defaultPath ? { defaultPath: options.defaultPath } : {}),
    })

    if (canceled || filePaths.length === 0) {
      return err({ code: 'CANCELLED', message: '已取消打开文件夹' })
    }

    const rootPath = filePaths[0]!
    return scanWorkspaceFolder(rootPath)
  } catch (error) {
    return err(toAppError(error, '打开文件夹失败'))
  }
}

export async function readFileByPath(
  filePath: string,
): Promise<Result<OpenFileResult, AppError>> {
  try {
    const kind = getDocumentKind(filePath)
    if (!isTextDocumentKind(kind)) {
      return err({
        code: 'UNSUPPORTED_FORMAT',
        message: '该文件不是可读取的 Markdown、Typst、HTML 或数据文档',
      })
    }

    const content = await readFile(filePath, 'utf-8')
    return ok({ filePath, content })
  } catch (error) {
    return err(toAppError(error, '读取文件失败'))
  }
}


export async function readImageAsDataUrl(
  filePath: string,
): Promise<Result<ReadImageResult, AppError>> {
  try {
    const mime = getImageMimeType(filePath)
    if (!mime) {
      return err({
        code: 'FILE_READ_ERROR',
        message: '不支持的图片格式',
      })
    }

    const buffer = await readFile(filePath)
    return ok({
      dataUrl: `data:${mime};base64,${buffer.toString('base64')}`,
    })
  } catch (error) {
    return err(toAppError(error, '读取图片失败'))
  }
}

export async function saveFileDialog(
  payload: SaveFilePayload,
): Promise<Result<SaveFileResult, AppError>> {
  try {
    let filePath = payload.filePath

    if (!filePath) {
      const saveKind = payload.documentKind
      const { canceled, filePath: selectedPath } = await dialog.showSaveDialog({
        title:
          saveKind === 'typst'
            ? '保存 Typst 文件'
            : saveKind === 'html'
              ? '保存 HTML 文件'
              : '保存 Markdown 文件',
        filters:
          saveKind === 'typst'
            ? [{ name: 'Typst', extensions: [...TYPST_EXTENSIONS] }]
            : saveKind === 'html'
              ? [{ name: 'HTML', extensions: ['html', 'htm'] }]
              : markdownFilters,
        defaultPath:
          payload.defaultPath ??
          (saveKind === 'typst' ? '未命名.typ' : saveKind === 'html' ? '未命名.html' : DEFAULT_SAVE_FILENAME),
      })

      if (canceled || !selectedPath) {
        return err({ code: 'CANCELLED', message: '已取消保存文件' })
      }

      filePath = selectedPath
    }

    if (payload.expectedContent !== undefined) {
      if (typeof payload.expectedContent !== 'string' || await readFile(filePath, 'utf-8') !== payload.expectedContent) {
        return err({ code: 'FILE_WRITE_ERROR', message: '文件已被其他程序修改，请重新打开后再保存' })
      }
    }
    await writeFile(filePath, payload.content, 'utf-8')
    return ok({ filePath })
  } catch (error) {
    return err(toAppError(error, '保存文件失败'))
  }
}

export async function savePastedImage(
  payload: SavePastedImagePayload,
): Promise<Result<SavePastedImageResult, AppError>> {
  try {
    const extension = IMAGE_EXTENSION_BY_MIME[payload.mimeType]
    if (!extension) {
      return err({ code: 'FILE_WRITE_ERROR', message: '不支持的图片格式' })
    }

    const markdownPath = payload.markdownFilePath?.trim()
    const workspaceRoot = payload.workspaceRoot?.trim()
    if (!markdownPath && !workspaceRoot) {
      return err({
        code: 'FILE_WRITE_ERROR',
        message: '保存粘贴图片需要 markdownFilePath 或 workspaceRoot',
      })
    }

    const assetsDir = markdownPath
      ? join(dirname(markdownPath), PASTED_IMAGE_ASSETS_DIR)
      : join(workspaceRoot!, '.montree', 'agent-pasted')
    await mkdir(assetsDir, { recursive: true })

    const fileName = `pasted-${Date.now()}${extension}`
    const absolutePath = join(assetsDir, fileName)
    await writeFile(absolutePath, Buffer.from(payload.base64, 'base64'))

    const relativePath = markdownPath
      ? `./${PASTED_IMAGE_ASSETS_DIR}/${fileName}`.replace(/\\/g, '/')
      : `.montree/agent-pasted/${fileName}`.replace(/\\/g, '/')

    return ok({ relativePath, absolutePath })
  } catch (error) {
    return err(toAppError(error, '保存粘贴图片失败'))
  }
}

export async function exportHtmlDocument(
  payload: ExportDocumentPayload,
): Promise<Result<ExportDocumentResult, AppError>> {
  try {
    const { canceled, filePath } = await resolveExportSavePath({
      title: '导出 HTML',
      filters: HTML_DIALOG_FILTERS,
      defaultPath: payload.suggestedName ?? 'export.html',
    })

    if (canceled || !filePath) {
      return err({ code: 'CANCELLED', message: '已取消导出 HTML' })
    }

    await writeFile(filePath, payload.html, 'utf-8')
    return ok({ filePath })
  } catch (error) {
    return err(toAppError(error, '导出 HTML 失败'))
  }
}

export async function exportPdfDocument(
  payload: ExportDocumentPayload,
  owner?: AbortSignal,
): Promise<Result<ExportDocumentResult, AppError>> {
  let exportWindow: BrowserWindow | null = null

  const isCancelled = () => owner?.aborted || weavonRuntime.stopping
  const cancelled = () => err({ code: 'CANCELLED', message: '已取消导出 PDF' } as const)
  try {
    if (isCancelled()) return cancelled()
    const { canceled, filePath } = await resolveExportSavePath({
      title: '导出 PDF',
      filters: PDF_DIALOG_FILTERS,
      defaultPath: payload.suggestedName ?? 'export.pdf',
    })

    if (canceled || !filePath || isCancelled()) return cancelled()

    const weavonPdf = await maybeExportWeavonPdf(payload.html, owner)
    if (isCancelled()) return cancelled()
    if (weavonPdf) {
      await writeFile(filePath, weavonPdf)
      return ok({ filePath })
    }

    exportWindow = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
      },
    })

    const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(payload.html)}`
    await exportWindow.loadURL(dataUrl)
    await exportWindow.webContents.executeJavaScript(
      'document.fonts ? document.fonts.ready.then(() => true) : true',
    )

    const pdfBuffer = await exportWindow.webContents.printToPDF({
      printBackground: true,
      landscape: false,
      pageSize: 'A4',
      preferCSSPageSize: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    })

    if (isCancelled()) return cancelled()
    await writeFile(filePath, pdfBuffer)
    return ok({ filePath })
  } catch (error) {
    return err(toAppError(error, '导出 PDF 失败'))
  } finally {
    exportWindow?.destroy()
  }
}

export async function exportMarkdownDocument(
  payload: ExportMarkdownPayload,
): Promise<Result<ExportDocumentResult, AppError>> {
  try {
    const { canceled, filePath } = await resolveExportSavePath({
      title: payload.title ?? '导出 Markdown',
      filters: payload.filters ?? markdownFilters,
      defaultPath: payload.suggestedName ?? 'export.md',
    })

    if (canceled || !filePath) {
      return err({ code: 'CANCELLED', message: payload.title ? `已取消${payload.title}` : '已取消导出 Markdown' })
    }

    await writeFile(filePath, payload.content, 'utf-8')
    return ok({ filePath })
  } catch (error) {
    return err(toAppError(error, '导出 Markdown 失败'))
  }
}
