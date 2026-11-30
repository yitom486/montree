import type { AcpChatMessage } from '@/stores/acp-ui-store'

function extractFileRefSuffix(url: string): { basename: string; lineRange: string | null } {
  const hashIdx = url.indexOf('#')
  const rawPath = hashIdx >= 0 ? url.slice(0, hashIdx) : url
  const hash = hashIdx >= 0 ? url.slice(hashIdx + 1) : ''

  const lineMatch = /^L(\d+)(?:-L?(\d+))?$/i.exec(hash)
  const lineRange = lineMatch
    ? lineMatch[2]
      ? `${lineMatch[1]}-${lineMatch[2]}`
      : lineMatch[1]
    : null

  const stripped = rawPath.replace(/^file:\/\//i, '').replace(/\/+$/, '')
  const lastSegment = stripped.split('/').pop() ?? ''
  let basename = lastSegment
  try {
    basename = decodeURIComponent(lastSegment)
  } catch {
    // 保留原始片段，避免非法转义抛错
  }
  return { basename, lineRange }
}

function formatFileLink(label: string, url: string): string {
  const cleanLabel = label.trim().replace(/^`+|`+$/g, '')
  const { basename, lineRange } = extractFileRefSuffix(url)
  if (!cleanLabel) {
    if (!basename) return ''
    return `\`${lineRange ? `${basename}:${lineRange}` : basename}\``
  }

  const looksLikePath = !/\s/.test(cleanLabel) && /[./\\]/.test(cleanLabel)
  if (looksLikePath) {
    const hasLineAlready = /(?::\d+|#L\d+)/i.test(cleanLabel)
    const suffix = lineRange && !hasLineAlready ? `:${lineRange}` : ''
    return `\`${cleanLabel}${suffix}\``
  }

  if (basename) {
    return `${cleanLabel} (\`${lineRange ? `${basename}:${lineRange}` : basename}\`)`
  }
  return cleanLabel
}

/**
 * 将代码围栏与行内代码之外的本地 `file://` Markdown 链接转为清爽的行内代码引用，
 * 避免 Streamdown 内置 `rehype-harden` 拦截非 HTTP 协议后在页面拼出 `[blocked]`。
 */
export function formatLocalFileLinksOutsideCode(md: string): string {
  if (!md || !/file:\/\//i.test(md)) return md
  const lines = md.split(/\r?\n/)
  const out: string[] = []
  let inFence = false
  let fenceChar = '`'
  let fenceLen = 3

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      if (!inFence) {
        inFence = true
        fenceChar = marker[0]!
        fenceLen = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false
      }
      out.push(line)
      continue
    }

    if (inFence || !/file:\/\//i.test(line)) {
      out.push(line)
      continue
    }

    const withBacktickedFileLinks = line.replace(
      /(?<!!)\[(`[^`\n]+`)\]\((file:\/\/[^)\s]+)\)/gi,
      (_full, label: string, url: string) => formatFileLink(label, url),
    )

    const parts = withBacktickedFileLinks.split(/(`[^`]*`)/g)
    const transformed = parts
      .map((part, idx) => {
        if (idx % 2 === 1) return part
        return part.replace(
          /(?<!!)\[([^\]]+)\]\((file:\/\/[^)\s]+)\)/gi,
          (_full, label: string, url: string) => formatFileLink(label, url),
        )
      })
      .join('')
    out.push(transformed)
  }

  return out.join('\n')
}

/**
 * 仅供聊天展示层使用：不改写原始 store 数据，也不影响右键复制原始 Markdown。
 * 若消息列表不含 `file://` 链接则原样返回原引用，零额外重渲染开销。
 */
export function formatDisplayChatMessages(messages: AcpChatMessage[]): AcpChatMessage[] {
  let changed = false
  const next = messages.map((message) => {
    if (
      (message.role !== 'agent' && message.role !== 'thought') ||
      !message.text ||
      !/file:\/\//i.test(message.text)
    ) {
      return message
    }
    const formatted = formatLocalFileLinksOutsideCode(message.text)
    if (formatted === message.text) return message
    changed = true
    return { ...message, text: formatted }
  })
  return changed ? next : messages
}
