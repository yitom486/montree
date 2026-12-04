import type { InkdownMcpToolDefinition } from './inkdown-mcp-tools'
import type { MontreeSnapshotArgs, MontreeSnapshotResource, ReaderViewportImage } from '@montree/contracts'
import type { WebDocBrowserDiagnosticsOptions } from '../../../../contracts/web-doc'

export interface ReaderVisualToolContext {
  readSnapshot: (resource: MontreeSnapshotResource, args?: MontreeSnapshotArgs) => Promise<string>
  readBrowserDiagnostics?: (args?: WebDocBrowserDiagnosticsOptions) => Promise<string>
}

export const READER_VISUAL_TOOLS: readonly InkdownMcpToolDefinition[] = [
  {
    name: 'montree_list_images',
    description: '列出当前文档/章节或视口里的图片引用（最多20项）：地址、alt、图注、加载/可见状态。Markdown/PDF无法精确筛选视口时返回scope=current并说明范围。链接不是图片像素，blob仅当前应用有效；PDF只统计当前页栅格图片绘制，矢量图可能不计入。读图可调用 montree_capture_viewport。',
    inputSchema: { type: 'object', properties: { scope: { type: 'string', enum: ['current', 'viewport'] } }, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'montree_capture_viewport',
    description: '按需获取当前文档阅读区的PNG截图，直接返回图片内容及文档定位。只包含当前可见区域，不翻页、不截图其他应用、不写文件。可用于图表、矢量图、扫描页或排版问题；不能据此推断屏幕外内容。需要支持视觉输入的模型。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'montree_browser_diagnostics',
    description: '只读获取当前窗口「原网页模式」本地开发站点（仅限 http://localhost:* / 127.0.0.1:*）的 DevTools 诊断信息：控制台日志（console warning/error/info）、失败网络请求（4xx/5xx/断网，已脱敏不含 Cookie）以及网页可选挂载的 window.__MONTREE_DEBUG__ 结构化调试快照（如 TanStack Query 缓存或状态树）。不点击、不修改网页、不对公网站点启用。',
    inputSchema: {
      type: 'object',
      properties: {
        includeConsole: { type: 'boolean', description: '是否返回控制台日志（默认 true）' },
        includeNetwork: { type: 'boolean', description: '是否返回失败网络请求（默认 true）' },
        includeDebugHook: { type: 'boolean', description: '是否读取 window.__MONTREE_DEBUG__ 快照（默认 true）' },
        limit: { type: 'number', description: '每类日志最多返回条数（1-80，默认 40）' },
        clear: { type: 'boolean', description: '读取后是否清空已缓冲的控制台与网络错误日志（默认 false）' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
]

export async function callReaderVisualTool(name: string, context: ReaderVisualToolContext, args?: Record<string, unknown>) {
  if (name === 'montree_list_images') {
    if (args?.scope !== undefined && args.scope !== 'current' && args.scope !== 'viewport') throw new Error('scope 只能是 current 或 viewport')
    return { content: [{ type: 'text' as const, text: await context.readSnapshot('visual-context', { scope: args?.scope ?? 'current' }) }] }
  }
  if (name === 'montree_browser_diagnostics') {
    if (!context.readBrowserDiagnostics) {
      throw new Error('当前环境未启用原网页本地调试诊断接口')
    }
    const opts: WebDocBrowserDiagnosticsOptions = {
      ...(typeof args?.includeConsole === 'boolean' ? { includeConsole: args.includeConsole } : {}),
      ...(typeof args?.includeNetwork === 'boolean' ? { includeNetwork: args.includeNetwork } : {}),
      ...(typeof args?.includeDebugHook === 'boolean' ? { includeDebugHook: args.includeDebugHook } : {}),
      ...(typeof args?.limit === 'number' && Number.isFinite(args.limit) ? { limit: args.limit } : {}),
      ...(typeof args?.clear === 'boolean' ? { clear: args.clear } : {}),
    }
    return { content: [{ type: 'text' as const, text: await context.readBrowserDiagnostics(opts) }] }
  }
  if (name !== 'montree_capture_viewport') throw new Error('未知阅读视觉工具')
  const image = JSON.parse(await context.readSnapshot('viewport-image', { scope: 'viewport' })) as ReaderViewportImage
  if (image.mimeType !== 'image/png' || !image.data || !image.documentPath) throw new Error('阅读区截图返回无效')
  return { content: [
    { type: 'text' as const, text: JSON.stringify({ documentPath: image.documentPath, width: image.width, height: image.height, scope: 'visible-reading-viewport' }) },
    { type: 'image' as const, mimeType: image.mimeType, data: image.data },
  ] }
}
