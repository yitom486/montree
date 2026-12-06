// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { buildMontreePromptPrefix } from './build-prompt-prefix'
import {
  MONTREE_GENERATIVE_UI_OFF_GUIDANCE,
  MONTREE_INTERACTIVE_GUIDANCE,
  MONTREE_RENDER_HINT_REFRESH,
  MONTREE_STATIC_SKILL,
  MONTREE_TOOL_OVERVIEW,
} from './montree-static-skill'
import { resetRenderHintRefresh } from './render-hint-refresh'
import { resetTurnContextTracker, takeTurnContextDecision } from './should-attach-turn-context'
import {
  clearOwnedCardUiContext,
  ensureOwnedChatThread,
  updateOwnedCardUiContext,
} from '@/lib/agent/chat-session-authority'
import { resetOwnedChatSessionStoreForTests } from '@/lib/agent/chat-session-owner'

function joined(blocks: { type: string; text?: string }[]): string {
  return blocks.map((b) => b.text ?? '').join('\n')
}

describe('buildMontreePromptPrefix 会话模式', () => {
  it('compatibility 缺省：首轮静态 Skill 与每轮工具概览都在', () => {
    const blocks = buildMontreePromptPrefix('prefix-compat-default')
    const text = joined(blocks)
    expect(text).toContain(MONTREE_STATIC_SKILL.slice(0, 60))
    expect(text).toContain(MONTREE_TOOL_OVERVIEW.slice(0, 60))
    expect(text).toContain(MONTREE_INTERACTIVE_GUIDANCE.slice(0, 60))
  })

  it('compatibility 显式：行为与缺省一致', () => {
    const blocks = buildMontreePromptPrefix('prefix-compat-explicit', { mode: 'compatibility' })
    expect(joined(blocks)).toContain(MONTREE_STATIC_SKILL.slice(0, 60))
  })

  it('native：静态三块全省，只可能剩动态 turn-context', () => {
    const blocks = buildMontreePromptPrefix('prefix-native-quiet', { mode: 'native' })
    const text = joined(blocks)
    expect(text).not.toContain(MONTREE_STATIC_SKILL.slice(0, 60))
    expect(text).not.toContain(MONTREE_TOOL_OVERVIEW.slice(0, 60))
    expect(text).not.toContain(MONTREE_INTERACTIVE_GUIDANCE.slice(0, 60))
    expect(text).not.toContain('<montree-bootstrap>')
  })

  it('native：动态 turn-context 照常附加（只减静态，不减动态）', () => {
    const tid = 'prefix-native-dynamic'
    // 先种一次文档状态，使本轮判定为 documentChanged → attach
    takeTurnContextDecision(tid, 'doc-a')
    const blocks = buildMontreePromptPrefix(tid, { mode: 'native' })
    const text = joined(blocks)
    expect(text).toContain('<montree-turn-context>')
    expect(text).not.toContain(MONTREE_STATIC_SKILL.slice(0, 60))
    expect(text).not.toContain(MONTREE_TOOL_OVERVIEW.slice(0, 60))
  })

  it('includeBootstrap=false 仍保留每轮工具概览（旧语义锁死）', () => {
    const blocks = buildMontreePromptPrefix('prefix-no-bootstrap', { includeBootstrap: false })
    const text = joined(blocks)
    expect(text).not.toContain(MONTREE_STATIC_SKILL.slice(0, 60))
    expect(text).toContain(MONTREE_TOOL_OVERVIEW.slice(0, 60))
  })

  it('generativeUiEnabled=false 在 compat 与 native 模式下关闭通用 UI 提示并同步 turn-context 信号', () => {
    const compatId = 'prefix-genui-off-compat'
    const nativeId = 'prefix-genui-off-native'
    try {
      for (let i = 0; i < 10; i += 1) {
        const blocks = buildMontreePromptPrefix(compatId, {
          mode: 'compatibility',
          includeBootstrap: i === 0,
          generativeUiEnabled: false,
        })
        const text = joined(blocks)
        expect(text).toContain(MONTREE_GENERATIVE_UI_OFF_GUIDANCE)
        expect(text).not.toContain(MONTREE_INTERACTIVE_GUIDANCE)
        expect(text).not.toContain(MONTREE_RENDER_HINT_REFRESH)
        if (i === 0) {
          expect(text).toContain('<montree-turn-context>')
          expect(text).toContain('"generativeUi":false')
        }
      }

      const nativeFirst = joined(buildMontreePromptPrefix(nativeId, {
        mode: 'native',
        generativeUiEnabled: false,
      }))
      expect(nativeFirst).toContain('<montree-turn-context>')
      expect(nativeFirst).toContain('"generativeUi":false')

      // Mid-session toggle back ON emits fresh turn-context with generativeUi:true
      const nativeResumed = joined(buildMontreePromptPrefix(nativeId, {
        mode: 'native',
        generativeUiEnabled: true,
      }))
      expect(nativeResumed).toContain('<montree-turn-context>')
      expect(nativeResumed).toContain('"generativeUi":true')
      expect(nativeResumed).not.toContain('"generativeUi":false')

      // First-turn native mode with generativeUiEnabled: true also declares generativeUi:true
      const nativeOnId = 'prefix-genui-on-native'
      try {
        const nativeOnFirst = joined(buildMontreePromptPrefix(nativeOnId, {
          mode: 'native',
          generativeUiEnabled: true,
        }))
        expect(nativeOnFirst).toContain('<montree-turn-context>')
        expect(nativeOnFirst).toContain('"generativeUi":true')
      } finally {
        resetRenderHintRefresh(nativeOnId)
        resetTurnContextTracker(nativeOnId)
      }
    } finally {
      resetRenderHintRefresh(compatId)
      resetRenderHintRefresh(nativeId)
      resetTurnContextTracker(compatId)
      resetTurnContextTracker(nativeId)
    }
  })

  it('存在交互卡片轻状态时在 native 与 compatibility 模式（含非首轮无 turn-context）均注入 <montree-ui-context>', () => {
    const tid = 'prefix-ui-ctx-thread'
    resetOwnedChatSessionStoreForTests()
    try {
      ensureOwnedChatThread({ id: tid, title: 'UI 上下文测试' })
      updateOwnedCardUiContext(tid, {
        cardId: 'present-gen-ui-demo',
        kind: 'gen-ui',
        title: '压测预算卡',
        state: { qps: 500, region: 'eu' },
        updatedAt: Date.now(),
      })

      const compatFirst = joined(buildMontreePromptPrefix(tid, { mode: 'compatibility' }))
      expect(compatFirst).toContain('<montree-ui-context>')
      expect(compatFirst).toContain('[ui-context]')
      expect(compatFirst).toContain('present-gen-ui-demo')
      expect(compatFirst).toContain('qps=500')

      // 第二轮未切文档/无新选区：turn-context 不再附着，但 ui-context 仍独立注入（native 模式亦同）
      const nativeSecond = joined(buildMontreePromptPrefix(tid, { mode: 'native' }))
      expect(nativeSecond).not.toContain('<montree-turn-context>')
      expect(nativeSecond).toContain('<montree-ui-context>')
      expect(nativeSecond).toContain('[/ui-context]')
    } finally {
      clearOwnedCardUiContext(tid)
      resetOwnedChatSessionStoreForTests()
      resetRenderHintRefresh(tid)
      resetTurnContextTracker(tid)
    }
  })

  it('native 模式在开启生成式 UI 时前 9 轮静默，第 10 轮保留轻量渲染速览刷新；关闭时始终不发', () => {
    const onId = 'prefix-native-refresh-on'
    const offId = 'prefix-native-refresh-off'
    try {
      for (let turn = 1; turn <= 10; turn += 1) {
        const text = joined(buildMontreePromptPrefix(onId, { mode: 'native', generativeUiEnabled: true }))
        expect(text).not.toContain(MONTREE_STATIC_SKILL.slice(0, 60))
        expect(text).not.toContain(MONTREE_TOOL_OVERVIEW.slice(0, 60))
        if (turn < 10) {
          expect(text).not.toContain('<montree-bootstrap>')
          expect(text).not.toContain(MONTREE_RENDER_HINT_REFRESH)
        } else {
          expect(text).toContain('<montree-bootstrap>')
          expect(text.split(MONTREE_RENDER_HINT_REFRESH).length - 1).toBe(1)
        }

        const offText = joined(buildMontreePromptPrefix(offId, { mode: 'native', generativeUiEnabled: false }))
        expect(offText).not.toContain(MONTREE_RENDER_HINT_REFRESH)
        expect(offText).not.toContain('<montree-bootstrap>')
      }
    } finally {
      resetRenderHintRefresh(onId)
      resetRenderHintRefresh(offId)
      resetTurnContextTracker(onId)
      resetTurnContextTracker(offId)
    }
  })
})
