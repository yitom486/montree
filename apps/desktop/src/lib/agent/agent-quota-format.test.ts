import { describe, expect, it } from 'vitest'
import type { AcpAgentQuota } from '@yitom/acp-client'
import {
  formatQuotaResetText,
  formatQuotaShortWindowLabel,
  pickBadgeQuotaWindow,
  resolveQuotaBadgeSummary,
} from './agent-quota-format'

const NOW = Date.parse('2026-12-03T15:00:00Z')

describe('agent-quota-format', () => {
  it('picks earliest-resetting window in normal state (e.g. 5h over weekly)', () => {
    const quota: AcpAgentQuota = {
      runtimeId: 'codex-native',
      updatedAt: NOW,
      primaryWindow: {
        label: 'Weekly limit',
        percentLeft: 70,
        windowDurationMins: 10_080,
        resetsAt: '2026-12-08T00:00:00Z',
      },
      secondaryWindow: {
        label: '5h limit',
        percentLeft: 82,
        windowDurationMins: 300,
        resetsAt: '2026-12-03T17:15:00Z',
      },
    }
    const summary = resolveQuotaBadgeSummary(quota, NOW)
    expect(summary?.pillText).toBe('5h 82%')
    expect(summary?.severity).toBe('normal')
    expect(summary?.isAlert).toBe(false)
  })

  it('switches to urgent weekly window when weekly quota is critically low', () => {
    const quota: AcpAgentQuota = {
      runtimeId: 'codex-native',
      updatedAt: NOW,
      primaryWindow: {
        label: '5h limit',
        percentLeft: 95,
        windowDurationMins: 300,
        resetsAt: '2026-12-03T18:00:00Z',
      },
      secondaryWindow: {
        label: 'Weekly limit',
        percentLeft: 8,
        windowDurationMins: 10_080,
        resetsAt: '2026-12-07T00:00:00Z',
      },
    }
    const summary = resolveQuotaBadgeSummary(quota, NOW)
    expect(summary?.pillText).toBe('周 8%')
    expect(summary?.severity).toBe('warning')
    expect(summary?.isAlert).toBe(true)
  })

  it('formats countdown + clock for future timestamps and preserves preformatted strings', () => {
    const text2h = formatQuotaResetText('2026-12-03T17:15:00Z', NOW)
    expect(text2h).toMatch(/^2小时15分后重置 \(\d{2}:\d{2}\)$/)

    const textDays = formatQuotaResetText('2026-12-06T18:00:00Z', NOW)
    expect(textDays).toMatch(/^3天3小时后重置 \(\d{2}\/\d{2} \d{2}:\d{2}\)$/)

    expect(formatQuotaResetText('18:05', NOW)).toBe('重置时间：18:05')
  })

  it('formats credits-only runtimes like DeepSeek cleanly', () => {
    const quota: AcpAgentQuota = {
      runtimeId: 'deepseek',
      updatedAt: NOW,
      credits: { balance: 18.5, currency: 'CNY' },
    }
    const summary = resolveQuotaBadgeSummary(quota, NOW)
    expect(summary?.pillText).toBe('¥18.5')
    expect(summary?.severity).toBe('normal')
  })

  it('handles short labels and window tie-breaks cleanly', () => {
    expect(formatQuotaShortWindowLabel({ label: '5h limit', percentLeft: 50 })).toBe('5h')
    expect(formatQuotaShortWindowLabel({ label: 'Weekly limit', percentLeft: 50 })).toBe('周')
    expect(pickBadgeQuotaWindow([], NOW)).toBeUndefined()
  })

  it('hides unavailable runtimes silently without showing an error pill', () => {
    const quota: AcpAgentQuota = {
      runtimeId: 'opencode',
      status: 'unavailable',
      message: '未检测到 OpenCode 登录凭证',
      updatedAt: NOW,
    }
    expect(resolveQuotaBadgeSummary(quota, NOW)).toBeNull()
  })

  it('renders status=ok usage-only messages neutrally instead of false alert pills', () => {
    const okStats: AcpAgentQuota = {
      runtimeId: 'opencode',
      status: 'ok',
      message: '累计已用量: 120.5K Tokens · 估算费用: $1.20',
      updatedAt: NOW,
    }
    expect(resolveQuotaBadgeSummary(okStats, NOW)).toEqual({
      pillText: '用量',
      isAlert: false,
      severity: 'normal',
      windows: [],
    })

    const unauthorized: AcpAgentQuota = {
      runtimeId: 'opencode',
      status: 'unauthorized',
      message: 'OpenCode 认证失效 (HTTP 401)，请重新登录',
      updatedAt: NOW,
    }
    expect(resolveQuotaBadgeSummary(unauthorized, NOW)).toEqual({
      pillText: '配额异常',
      isAlert: true,
      severity: 'warning',
      windows: [],
    })
  })

  it('formats OpenCode Go 3-window quota (5h, weekly, monthly) and multi-pool Antigravity windows', () => {
    const goQuota: AcpAgentQuota = {
      runtimeId: 'opencode',
      status: 'ok',
      updatedAt: NOW,
      primaryWindow: { label: '5h limit', percentLeft: 92, windowDurationMins: 300, resetsAt: '2026-12-03T16:00:00Z' },
      secondaryWindow: { label: 'Weekly limit', percentLeft: 36, windowDurationMins: 10_080 },
      extraWindows: [{ label: 'Monthly limit', percentLeft: 34, windowDurationMins: 43_200 }],
    }
    const goSummary = resolveQuotaBadgeSummary(goQuota, NOW)
    expect(goSummary?.pillText).toBe('5h 92%')
    expect(goSummary?.windows).toHaveLength(3)

    const agyQuota: AcpAgentQuota = {
      runtimeId: 'antigravity-cli',
      status: 'ok',
      updatedAt: NOW,
      primaryWindow: {
        label: '5h limit',
        group: 'Gemini Models',
        percentLeft: 97,
        windowDurationMins: 300,
        resetsAt: '2026-12-03T17:00:00Z',
      },
      secondaryWindow: {
        label: 'Weekly limit',
        group: 'Gemini Models',
        percentLeft: 35,
        windowDurationMins: 10_080,
      },
      extraWindows: [
        { label: '5h limit', group: 'Claude and GPT models', percentLeft: 100, windowDurationMins: 300 },
        { label: 'Weekly limit', group: 'Claude and GPT models', percentLeft: 50, windowDurationMins: 10_080 },
      ],
    }
    const agySummary = resolveQuotaBadgeSummary(agyQuota, NOW)
    expect(agySummary?.pillText).toBe('Gemini 5h 97%')
    expect(agySummary?.windows).toHaveLength(4)
  })
})
