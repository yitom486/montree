import type { AcpAgentQuota, AcpQuotaLimitWindow } from '@yitom/acp-client'

export type QuotaSeverity = 'normal' | 'warning' | 'critical'

export interface QuotaBadgeSummary {
  /** 顶栏单枚紧凑文案，如 `5h 82%`、`周 12%`、`¥18.5` */
  pillText: string
  /** 是否处于低配额或异常告警态 */
  isAlert: boolean
  severity: QuotaSeverity
  selectedWindow?: AcpQuotaLimitWindow
  windows: AcpQuotaLimitWindow[]
}

/** 将 Unix 秒/毫秒或 ISO 时间串解析为毫秒时间戳；已格式化的自然文案返回 null */
export function parseQuotaResetTimestamp(resetsAt: string | number | undefined): number | null {
  if (typeof resetsAt === 'number' && Number.isFinite(resetsAt) && resetsAt > 0) {
    return resetsAt < 1e12 ? Math.round(resetsAt * 1000) : Math.round(resetsAt)
  }
  if (typeof resetsAt !== 'string') return null
  const trimmed = resetsAt.trim()
  if (!trimmed) return null
  if (/^\d{10,13}$/.test(trimmed)) {
    const n = Number(trimmed)
    return n < 1e12 ? n * 1000 : n
  }
  // 仅解析包含日期/ISO 结构的字符串，避免把 "18:05" 等短文案误当非法日期
  if (!/\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(trimmed)) return null
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

/** 为顶栏紧凑胶囊提取极短窗口标签（5h / 周 / 月 / 日） */
export function formatQuotaShortWindowLabel(win: AcpQuotaLimitWindow): string {
  const mins = win.windowDurationMins
  if (typeof mins === 'number' && Number.isFinite(mins) && mins > 0) {
    if (mins <= 360) return `${Math.max(1, Math.round(mins / 60))}h`
    if (mins <= 1500) return '日'
    if (mins <= 11_000) return '周'
    return '月'
  }
  const label = win.label.trim()
  if (/5\s*h|5\s*小时|five.?hour/i.test(label)) return '5h'
  if (/week|7\s*d|周/i.test(label)) return '周'
  if (/month|30\s*d|月/i.test(label)) return '月'
  if (/day|daily|24\s*h|日|天/i.test(label)) return '日'
  const hourMatch = label.match(/(\d+)\s*h/i)
  if (hourMatch) return `${hourMatch[1]}h`
  return label.slice(0, 4) || '额度'
}

export function formatQuotaShortGroupPrefix(group?: string): string {
  const trimmed = group?.trim()
  if (!trimmed) return ''
  if (/^gemini/i.test(trimmed)) return 'Gemini'
  if (/claude/i.test(trimmed) && /gpt/i.test(trimmed)) return 'Claude/GPT'
  return trimmed.replace(/\s+models?$/i, '').trim()
}

/** 将窗口标签本地化为悬浮卡标题（如 5 小时额度 / 周额度 / 月额度） */
export function formatQuotaWindowTitle(win: AcpQuotaLimitWindow): string {
  const mins = win.windowDurationMins
  if (typeof mins === 'number' && Number.isFinite(mins) && mins > 0) {
    if (mins === 300) return '5 小时额度'
    if (mins === 10_080) return '周额度'
    if (mins >= 40_000 && mins <= 45_000) return '月额度'
    if (mins < 1440) return `${Math.round(mins / 60)} 小时额度`
    if (mins <= 11_000) return `${Math.round(mins / 1440)} 天额度`
  }
  const label = win.label.trim()
  if (/^5\s*h(\s*limit)?$/i.test(label)) return '5 小时额度'
  if (/^week(ly)?(\s*limit)?$|^7\s*d(\s*limit)?$/i.test(label)) return '周额度'
  if (/^month(ly)?(\s*limit)?$/i.test(label)) return '月额度'
  if (/^sonnet\s+weekly$/i.test(label)) return 'Sonnet 周额度'
  if (/^opus\s+weekly$/i.test(label)) return 'Opus 周额度'
  if (/^extra\s+usage$/i.test(label)) return '额外用量'
  return label || '使用额度'
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 格式化悬浮卡里的重置时间（倒计时 + 时刻，例如 `2小时15分后重置 (01:25)`） */
export function formatQuotaResetText(
  resetsAt: string | number | undefined,
  nowMs = Date.now(),
): string | null {
  if (resetsAt === undefined || resetsAt === null) return null
  const ts = parseQuotaResetTimestamp(resetsAt)
  if (ts === null) {
    const raw = String(resetsAt).trim()
    return raw ? `重置时间：${raw}` : null
  }
  const diffMs = ts - nowMs
  const target = new Date(ts)
  const hhmm = `${pad2(target.getHours())}:${pad2(target.getMinutes())}`
  const md = `${pad2(target.getMonth() + 1)}/${pad2(target.getDate())}`
  if (diffMs <= 60_000) {
    return `即将重置 (${hhmm})`
  }
  const totalMins = Math.round(diffMs / 60_000)
  const days = Math.floor(totalMins / (60 * 24))
  const hours = Math.floor((totalMins % (60 * 24)) / 60)
  const mins = totalMins % 60
  if (days >= 1) {
    const countdown = hours > 0 ? `${days}天${hours}小时后重置` : `${days}天后重置`
    return `${countdown} (${md} ${hhmm})`
  }
  if (hours >= 1) {
    const countdown = mins > 0 ? `${hours}小时${mins}分后重置` : `${hours}小时后重置`
    return `${countdown} (${hhmm})`
  }
  return `${mins}分钟后重置 (${hhmm})`
}

export function collectQuotaWindows(quota: AcpAgentQuota): AcpQuotaLimitWindow[] {
  const list: AcpQuotaLimitWindow[] = []
  if (quota.primaryWindow) list.push(quota.primaryWindow)
  if (quota.secondaryWindow) list.push(quota.secondaryWindow)
  if (Array.isArray(quota.extraWindows)) {
    for (const extra of quota.extraWindows) {
      if (extra) list.push(extra)
    }
  }
  return list
}

function windowResetRank(win: AcpQuotaLimitWindow, nowMs: number): number {
  const ts = parseQuotaResetTimestamp(win.resetsAt)
  if (ts !== null && ts > nowMs) return ts - nowMs
  if (typeof win.windowDurationMins === 'number' && Number.isFinite(win.windowDurationMins) && win.windowDurationMins > 0) {
    return win.windowDurationMins * 60_000
  }
  if (/5\s*h|5\s*小时/i.test(win.label)) return 300 * 60_000
  if (/day|24\s*h|日/i.test(win.label)) return 1440 * 60_000
  if (/week|7\s*d|周/i.test(win.label)) return 10_080 * 60_000
  if (/month|30\s*d|月/i.test(win.label)) return 43_200 * 60_000
  return Number.POSITIVE_INFINITY
}

/**
 * 顶栏单枚徽章的窗口选择策略：
 * 1. 若存在紧急窗口（剩余 ≤ 15%），优先显示剩余比例最低的瓶颈窗口（如周额度快耗尽时立刻醒目露出）；
 * 2. 正常状态下，优先显示最早到期/重置的窗口（如 5h 窗口早于周窗口重置，则显示 5h）。
 */
export function pickBadgeQuotaWindow(
  windows: readonly AcpQuotaLimitWindow[],
  nowMs = Date.now(),
): AcpQuotaLimitWindow | undefined {
  if (windows.length === 0) return undefined
  if (windows.length === 1) return windows[0]

  const urgent = windows.filter((w) => w.percentLeft <= 15)
  if (urgent.length > 0) {
    return [...urgent].sort((a, b) => {
      if (a.percentLeft !== b.percentLeft) return a.percentLeft - b.percentLeft
      return windowResetRank(a, nowMs) - windowResetRank(b, nowMs)
    })[0]
  }

  return [...windows].sort((a, b) => windowResetRank(a, nowMs) - windowResetRank(b, nowMs))[0]
}

export function formatQuotaCreditsPill(credits: NonNullable<AcpAgentQuota['credits']>): string {
  if (credits.unlimited) return '无限'
  const raw = credits.balance
  if (raw === undefined || raw === null || raw === '') return '余额'
  const num = typeof raw === 'number' ? raw : Number(raw)
  const formatted = Number.isFinite(num) ? (num >= 100 ? String(Math.round(num)) : num.toFixed(1).replace(/\.0$/, '')) : String(raw)
  const cur = (credits.currency ?? '').trim().toUpperCase()
  if (cur === 'CNY' || cur === 'RMB') return `¥${formatted}`
  if (cur === 'USD') return `$${formatted}`
  return cur ? `${formatted} ${cur}` : formatted
}

export function resolveQuotaBadgeSummary(
  quota: AcpAgentQuota | null | undefined,
  nowMs = Date.now(),
): QuotaBadgeSummary | null {
  if (!quota) return null
  const windows = collectQuotaWindows(quota)
  if ((quota.status === 'unavailable' || quota.status === 'unknown') && windows.length === 0 && !quota.credits) {
    return null
  }
  const selectedWindow = pickBadgeQuotaWindow(windows, nowMs)
  const hasAlertStatus =
    quota.status === 'warning' ||
    quota.status === 'exhausted' ||
    quota.status === 'banned'
  const minPercent = windows.length > 0 ? Math.min(...windows.map((w) => w.percentLeft)) : null
  const isAlert = hasAlertStatus || (minPercent !== null && minPercent <= 10)

  let severity: QuotaSeverity = 'normal'
  if (quota.status === 'exhausted' || quota.status === 'banned' || (minPercent !== null && minPercent <= 5)) {
    severity = 'critical'
  } else if (quota.status === 'warning' || (minPercent !== null && minPercent <= 20)) {
    severity = 'warning'
  }

  if (selectedWindow) {
    const distinctGroups = new Set(windows.map((w) => w.group?.trim()).filter(Boolean))
    const groupPrefix = distinctGroups.size > 1 ? formatQuotaShortGroupPrefix(selectedWindow.group) : ''
    const shortLabel = formatQuotaShortWindowLabel(selectedWindow)
    const pct = Math.max(0, Math.min(100, Math.round(selectedWindow.percentLeft)))
    return {
      pillText: groupPrefix ? `${groupPrefix} ${shortLabel} ${pct}%` : `${shortLabel} ${pct}%`,
      isAlert,
      severity,
      selectedWindow,
      windows,
    }
  }

  if (quota.credits) {
    return {
      pillText: formatQuotaCreditsPill(quota.credits),
      isAlert,
      severity,
      windows: [],
    }
  }

  if (isAlert || quota.message) {
    return {
      pillText: quota.status === 'exhausted' ? '额度耗尽' : '配额异常',
      isAlert: true,
      severity: severity === 'normal' ? 'warning' : severity,
      windows: [],
    }
  }

  return null
}
