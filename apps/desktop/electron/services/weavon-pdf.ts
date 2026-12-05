import { readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, isAbsolute, join } from 'node:path'
import { weavonRuntime } from './weavon-runtime'
const LIMIT = 4 * 1024 * 1024
const MAX_FONT_SIZE = 32 * 1024 * 1024
const MAX_PDF_SIZE = 32 * 1024 * 1024
const FONT_EXTENSIONS = new Set(['.ttf', '.otf'])
// The HTML reader may flatten unsupported elements without a diagnostic.
const COMPLEX_HTML = /<(?:a|img|picture|table|svg|math|figure|ol|ul|dl|video|audio|iframe|canvas|object|embed)\b|\bclass\s*=\s*["'][^"']*\bkatex\b/i
const CJK_TEXT = /\p{Script=Han}/u
const CJK_FONT = /noto.?sans.?(?:sc|cjk)|source.?han|droid.?sans.?fallback|wenquanyi|simhei|simsun|simkai|simfang|(?:^|[/\\])deng\./i

function fontPath(path: string): boolean {
  return isAbsolute(path) && FONT_EXTENSIONS.has(extname(path).toLowerCase())
}

async function fontPaths(run: (program: string, args: string[], timeoutMs?: number) => Promise<{ stdout: string }>): Promise<string[]> {
  if (process.platform === 'linux') {
    const { stdout } = await run('/usr/bin/fc-list', [':lang=zh-cn', '-f', '%{file}\\n'], 1500).catch(() => ({ stdout: '' }))
    const common = '/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf'
    return [...new Set([common, ...stdout.split('\n').filter(fontPath)])]
  }

  const root = process.env.WINDIR || 'C:\\Windows'
  const dirs = process.platform === 'win32'
    ? [join(root, 'Fonts'), ...(process.env.LOCALAPPDATA
      ? [join(process.env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts')]
      : [])]
    : process.platform === 'darwin'
      ? ['/Library/Fonts', join(homedir(), 'Library', 'Fonts'), '/System/Library/Fonts/Supplemental']
      : []
  const entries = await Promise.all(dirs.filter(isAbsolute).map(async dir =>
    (await readdir(dir).catch((): string[] => [])).map(name => join(dir, name))))
  return entries.flat().filter(path => fontPath(path) && CJK_FONT.test(path))
}

async function isUsableFont(path: string): Promise<boolean> {
  if (!fontPath(path)) return false
  const info = await stat(path).catch(() => undefined)
  return !!info?.isFile() && info.size > 0 && info.size <= MAX_FONT_SIZE
}

type AstNode = { t: string; c?: unknown }
const PLAIN = new Set(['Space', 'SoftBreak', 'LineBreak'])
const INLINE_FORMAT = new Set(['Emph', 'Strong', 'Strikeout', 'Superscript', 'Subscript', 'SmallCaps'])
const EMPTY_ATTR = ['', [], []] as const

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function list(value: unknown, fn: (node: unknown) => AstNode): AstNode[] {
  if (!Array.isArray(value)) throw new Error('Unsupported Weavon document')
  return value.map(fn)
}

export function normalizeWeavonTextDocument(input: string): string | undefined {
  try {
    const doc = record(JSON.parse(input))
    // Pin the normalized AST shape to the release used for this opt-in.
    if (!doc || JSON.stringify(doc['pandoc-api-version']) !== '[1,23,1,2]') return
    let hasCjk = false
    const text = (value: unknown): string => {
      if (typeof value !== 'string') throw new Error('Unsupported text')
      hasCjk ||= CJK_TEXT.test(value)
      return value
    }
    const inline = (value: unknown): AstNode => {
      const node = record(value)
      const t = node?.t
      const c = node?.c
      if (typeof t !== 'string') throw new Error('Unsupported inline')
      if (t === 'Str') return { t, c: text(c) }
      if (PLAIN.has(t)) return { t }
      if (INLINE_FORMAT.has(t)) return { t, c: list(c, inline) }
      if (t === 'Code' && Array.isArray(c)) return { t, c: [EMPTY_ATTR, text(c[1])] }
      if (t === 'Span' && Array.isArray(c)) return { t, c: [EMPTY_ATTR, list(c[1], inline)] }
      // Never forward links, images, raw markup, or executable metadata
      // to the render process; use Chromium for such documents instead.
      throw new Error('Unsupported inline')
    }
    const block = (value: unknown): AstNode => {
      const node = record(value)
      const t = node?.t
      const c = node?.c
      if (t === 'Para' || t === 'Plain') return { t, c: list(c, inline) }
      if (t === 'BlockQuote') return { t, c: list(c, block) }
      if (t === 'Header' && Array.isArray(c) && Number.isInteger(c[0]) && c[0] >= 1 && c[0] <= 6) {
        return { t, c: [c[0], EMPTY_ATTR, list(c[2], inline)] }
      }
      if (t === 'Div' && Array.isArray(c)) return { t, c: [EMPTY_ATTR, list(c[1], block)] }
      throw new Error('Unsupported block')
    }
    const blocks = list(doc.blocks, block)
    return hasCjk && blocks.length
      ? JSON.stringify({ 'pandoc-api-version': [1, 23, 1, 2], meta: {}, blocks })
      : undefined
  } catch {
    return undefined
  }
}

function noDiagnostics(stderr: string): boolean {
  try {
    const diagnostics: unknown = JSON.parse(stderr)
    return Array.isArray(diagnostics) && diagnostics.length === 0
  } catch {
    return false
  }
}

/**
 * Developer opt-in: an absolute path to a trusted Weavon 0.2.0 binary in
 * MONTREE_WEAVON_BIN, read from the main process environment, never IPC.
 * No fonts are installed or fetched. Unsupported input or a font warning
 * returns undefined, so the caller uses its existing Chromium exporter.
 */
export async function maybeExportWeavonPdf(html: string, owner?: AbortSignal): Promise<Buffer | undefined> {
  const executable = process.env.MONTREE_WEAVON_BIN?.trim()
  if (!executable || !isAbsolute(executable) || typeof html !== 'string' || Buffer.byteLength(html) > LIMIT || COMPLEX_HTML.test(html)) return
  return weavonRuntime.run(async ({ directory: dir, signal, execute }) => {
    const fonts = (await fontPaths(execute)).filter(fontPath)
    if (!fonts.length) return
    const { stdout: version } = await execute(executable, ['--version'], 1500)
    if (!/^weavon 0\.2\.0\r?$/m.test(version)) return
    const base = ['--no-config', '--data-dir', dir, '--diagnostics=json']
    await writeFile(join(dir, 'input.html'), html)
    // Parse caller HTML only inside Weavon's sandbox. That sandbox also
    // denies font reads; the second process receives only our own text AST.
    const { stderr } = await execute(executable, [...base, '--sandbox', '-f', 'html', '-t', 'json',
      'input.html', '-o', 'parsed.json'], 5000)
    const parsed = join(dir, 'parsed.json')
    if (!noDiagnostics(stderr) || (await stat(parsed)).size > LIMIT) return
    const ast = normalizeWeavonTextDocument(await readFile(parsed, 'utf8'))
    if (!ast) return
    await writeFile(join(dir, 'text.json'), ast)
    const out = join(dir, 'result.pdf')
    for (const font of (await Promise.all(fonts.slice(0, 32).map(async path =>
      await isUsableFont(path) ? path : undefined))).filter((path): path is string => !!path).slice(0, 4)) {
      signal.throwIfAborted()
      await rm(out, { force: true })
      const result = await execute(executable, [...base, '-f', 'json', 'text.json',
        '--pdf-engine=embedded', '-V', 'pdf-font=' + font, '-o', 'result.pdf'], 5000).catch(() => undefined)
      if (!result || !noDiagnostics(result.stderr)) continue
      const info = await stat(out).catch(() => undefined)
      if (!info?.isFile() || info.size > MAX_PDF_SIZE) continue
      const pdf = await readFile(out)
      if (pdf.subarray(0, 5).toString() === '%PDF-' && pdf.subarray(-64).includes('%%EOF')) return pdf
    }
  }, owner)
}
