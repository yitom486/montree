import type { ReaderUnitText } from '@/lib/agent/context/reader-content-registry'
import type {
  WebDocBrowserHeading,
  WebDocBrowserSection,
  WebDocBrowserSnapshot,
} from '../../../../contracts/web-doc'

const VIEWPORT_FALLBACK_PREVIEW_CHARS = 4_000

function normalizeSingleLine(raw: string | undefined, maxLen = 160): string {
  const cleaned = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned
}

function buildMetaLine(
  prefix: string,
  snapshot: Pick<WebDocBrowserSnapshot, 'title' | 'url'>,
  fallbackUrl: string,
  stats: string,
): string {
  const title = normalizeSingleLine(snapshot.title, 120) || '未命名网页'
  const url = normalizeSingleLine(snapshot.url || fallbackUrl, 240)
  return `[${prefix}] 标题：${title}${url ? ` | URL：${url}` : ''} | ${stats}`
}

/** 为原网页整页正文附带紧凑元信息头，防止 Agent 混淆页面身份并提前掌握体量与分节数。 */
export function formatWebDocBrowserCurrentText(
  snapshot: WebDocBrowserSnapshot | null,
  fallbackUrl: string,
): string {
  if (!snapshot) return ''
  const body = snapshot.text.trim()
  const sectionCount = snapshot.sections?.length ?? 0
  const sectionHint = sectionCount >= 2 ? ` | 分节：${sectionCount}（可先 scope=toc 查看各节/各轮再 scope=chapter 精准读取）` : ''
  if (!body) {
    return buildMetaLine(
      '原网页',
      snapshot,
      fallbackUrl,
      '未提取到可见正文（页面可能仍在加载、需要登录或处于空白状态）',
    )
  }
  const header = buildMetaLine('原网页', snapshot, fallbackUrl, `全文：${body.length} 字${sectionHint}`)
  return `${header}\n\n${body}`
}

/** 为原网页视口正文附带元信息头；未命中可见块时诚实返回有限开头预览，绝不静默伪造 20,000 字视口。 */
export function formatWebDocBrowserViewportText(
  snapshot: WebDocBrowserSnapshot | null,
  fallbackUrl: string,
): string {
  if (!snapshot) return ''
  const viewport = snapshot.viewportText.trim()
  const full = snapshot.text.trim()
  if (viewport) {
    const stats = full
      ? `视口：${viewport.length} 字（全文 ${full.length} 字）`
      : `视口：${viewport.length} 字`
    return `${buildMetaLine('原网页·当前视口', snapshot, fallbackUrl, stats)}\n\n${viewport}`
  }
  if (full) {
    const preview = full.slice(0, VIEWPORT_FALLBACK_PREVIEW_CHARS)
    const truncatedNote = full.length > preview.length ? `，展示前 ${preview.length} 字` : ''
    const header = buildMetaLine(
      '原网页·视口未命中可见块，返回正文开头预览',
      snapshot,
      fallbackUrl,
      `全文：${full.length} 字${truncatedNote}`,
    )
    return `${header}\n\n${preview}`
  }
  return buildMetaLine(
    '原网页·当前视口',
    snapshot,
    fallbackUrl,
    '未提取到可见正文（页面可能仍在加载、需要登录或被浮层暂避）',
  )
}

export function resolveWebDocBrowserUnits(
  sections: readonly WebDocBrowserSection[],
  headings: readonly WebDocBrowserHeading[],
  fallbackTitle: string,
  fallbackUrl: string,
): Array<{ label: string; level: number; href?: string }> {
  if (sections.length >= 2) {
    return sections.map((sec) => ({
      label: sec.label,
      level: sec.level,
      ...(sec.href ? { href: sec.href } : {}),
    }))
  }
  if (headings.length > 0) {
    return headings.map((h) => ({
      label: h.label,
      level: h.level,
      ...(h.href ? { href: h.href } : {}),
    }))
  }
  return [{ label: fallbackTitle || fallbackUrl, level: 1, href: fallbackUrl }]
}

function findHeadingOffset(text: string, label: string, fromIndex = 0): number {
  if (!label) return -1
  const markdownPos = text.indexOf(`# ${label}`, fromIndex)
  if (markdownPos >= 0) {
    const lineStart = text.lastIndexOf('\n', markdownPos)
    return lineStart >= fromIndex ? lineStart + 1 : markdownPos
  }
  return text.indexOf(label, fromIndex)
}

export function resolveWebDocBrowserUnitByIndex(
  snapshot: WebDocBrowserSnapshot | null,
  flatIndex: number,
  fallbackHeadings: readonly WebDocBrowserHeading[],
  fallbackUrl: string,
): ReaderUnitText | null {
  if (!snapshot) return null
  const activeUrl = snapshot.url || fallbackUrl

  if (snapshot.sections && snapshot.sections.length >= 2) {
    const target = snapshot.sections[flatIndex]
    if (!target) return null
    const header = buildMetaLine(
      `原网页·第 ${flatIndex + 1}/${snapshot.sections.length} 节`,
      snapshot,
      fallbackUrl,
      `本节：${target.text.length} 字`,
    )
    return {
      label: target.label || snapshot.title || activeUrl,
      flatIndex,
      text: `${header}\n\n${target.text}`,
      href: target.href || activeUrl,
    }
  }

  const headings = snapshot.headings.length > 0 ? snapshot.headings : fallbackHeadings
  if (headings.length === 0) {
    if (flatIndex !== 0) return null
    return {
      label: snapshot.title || activeUrl,
      flatIndex: 0,
      text: formatWebDocBrowserCurrentText(snapshot, fallbackUrl),
      href: activeUrl,
    }
  }

  const target = headings[flatIndex]
  if (!target) return null
  const nextSibling = headings.slice(flatIndex + 1).find((h) => h.level <= target.level)
  const startPos = findHeadingOffset(snapshot.text, target.label, 0)
  let sectionText = snapshot.text
  if (startPos >= 0) {
    const endPos = nextSibling?.label
      ? findHeadingOffset(snapshot.text, nextSibling.label, startPos + target.label.length)
      : -1
    sectionText =
      endPos > startPos ? snapshot.text.slice(startPos, endPos).trim() : snapshot.text.slice(startPos).trim()
  }
  const body = sectionText || snapshot.text
  const header = buildMetaLine(
    '原网页·章节',
    snapshot,
    fallbackUrl,
    `${target.label}（${body.length} 字）`,
  )
  return {
    label: target.label || snapshot.title || activeUrl,
    flatIndex,
    text: `${header}\n\n${body}`,
    href: target.href || activeUrl,
  }
}

export function buildWebDocBrowserSearchUnits(
  snapshot: WebDocBrowserSnapshot | null,
  fallbackUrl: string,
): ReaderUnitText[] {
  if (!snapshot) return []
  const activeUrl = snapshot.url || fallbackUrl
  if (snapshot.sections && snapshot.sections.length >= 2) {
    return snapshot.sections.map((sec, idx) => ({
      label: sec.label,
      flatIndex: idx,
      text: sec.text,
      href: sec.href || activeUrl,
    }))
  }
  if (!snapshot.text.trim()) return []
  return [
    {
      label: snapshot.title || activeUrl,
      flatIndex: 0,
      text: snapshot.text,
      href: activeUrl,
    },
  ]
}

export interface EmbeddedGoogleAuthBlockedInfo {
  /** 可直接跳回的原站点登录页或来源域名（避免后退陷入 Google 重定向循环） */
  returnUrl: string | null
  /** 交给系统默认浏览器打开的目标地址（优先原站点而非 rejected 错误页） */
  externalUrl: string
  /** 来源站点域名（用于横幅提示） */
  siteHost: string | null
}

export function isGoogleAccountsUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).hostname.toLowerCase() === 'accounts.google.com'
  } catch {
    return false
  }
}

/** 判断是否为跳往第三方 OAuth 的瞬态中转地址，避免「返回原站点」后再次自动重定向到 Google。 */
export function isTransientOAuthBounceUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    const path = parsed.pathname.toLowerCase()
    if (/\/(?:oauth\d?|authorize|sso|social|federat\w*|callback)(?:\/|$)/.test(path)) {
      return true
    }
    const connection = (parsed.searchParams.get('connection') || parsed.searchParams.get('provider') || '').toLowerCase()
    if (connection.includes('google')) {
      return true
    }
    return false
  } catch {
    return false
  }
}

function parseSafeNonGoogleHttpUrl(raw: string | null | undefined): string | null {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    if (parsed.hostname.toLowerCase() === 'accounts.google.com') return null
    return parsed.toString()
  } catch {
    return null
  }
}

/**
 * 识别 Google 拒绝嵌入式浏览器登录的落地页（如 `accounts.google.com/v3/signin/rejected`），
 * 提取可一键返回改用邮箱/验证码登录的原站点 URL 与外部浏览器打开目标。
 */
export function detectEmbeddedGoogleAuthBlocked(
  rawUrl: string,
  lastNonGoogleUrl?: string | null,
): EmbeddedGoogleAuthBlockedInfo | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.hostname.toLowerCase() !== 'accounts.google.com') return null
    const path = parsed.pathname.toLowerCase()
    const isRejected =
      /\/(?:v\d+\/)?signin(?:\/v\d+)?\/rejected(?:\/|$)/.test(path)
      || /\/o\/oauth2\/.*rejected/.test(path)
    if (!isRejected) return null

    const candidateLast = parseSafeNonGoogleHttpUrl(lastNonGoogleUrl)
    const usableLast = candidateLast && !isTransientOAuthBounceUrl(candidateLast) ? candidateLast : null
    const fromAppDomain = parseSafeNonGoogleHttpUrl(parsed.searchParams.get('app_domain'))
    const fromContinue = parseSafeNonGoogleHttpUrl(parsed.searchParams.get('continue'))
    const usableContinue = fromContinue && !isTransientOAuthBounceUrl(fromContinue) ? fromContinue : null
    const returnUrl = usableLast ?? fromAppDomain ?? usableContinue ?? null
    const externalUrl = returnUrl ?? parsed.toString()
    let siteHost: string | null = null
    if (returnUrl) {
      try {
        siteHost = new URL(returnUrl).host
      } catch {
        siteHost = null
      }
    }
    return { returnUrl, externalUrl, siteHost }
  } catch {
    return null
  }
}
