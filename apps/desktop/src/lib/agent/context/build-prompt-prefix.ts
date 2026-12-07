import type { AcpContentBlock, AcpPromptMode } from '@yitom/contracts'
import { collectActiveDocument, collectReaderLocationKey, collectReadingState, collectTocTopLevelForDocument } from './collect-turn-context'
import {
  getMontreeStaticSkill,
  MONTREE_BOOTSTRAP_CLOSE_TAG,
  MONTREE_BOOTSTRAP_OPEN_TAG,
  MONTREE_GENERATIVE_UI_OFF_GUIDANCE,
  MONTREE_INTERACTIVE_GUIDANCE,
  MONTREE_RENDER_HINT_REFRESH,
} from './montree-static-skill'
import { shouldRefreshRenderHint } from './render-hint-refresh'
import { beginPromptSelectionCycle } from './reader-selection-registry'
import { takeTurnContextDecision } from './should-attach-turn-context'
import {
  documentKey,
  formatTurnContextBlock,
  MONTREE_UI_CONTEXT_CLOSE_TAG,
  MONTREE_UI_CONTEXT_OPEN_TAG,
} from './turn-context'
import { getOwnedUiContextPrompt } from '@/lib/agent/chat-session-authority'
import { getReaderContentProvider } from './reader-content-registry'
import { getReaderViewportRect } from './reader-visual-context'

/**
 * 每次 session/prompt 的前缀：静态 Skill（按会话只发一次）+ 可选的状态变更提醒 + 动态 turn-context / ui-context。
 * 这些块不会进入本地聊天时间线，用户看不到。
 *
 * - `compatibility`：首轮（`includeBootstrap !== false`）仅注入一次对应开关状态的静态 Skill（不再叠加短概览块）；
 *   后续常规轮次保持静默，仅在会话内真实切换生成式 UI 开关时追加一次简短变更提示；
 * - `native`：省略首轮静态 Skill 与开关提示——由原生 `developer_instructions` 承载；
 * - 长会话开启生成式 UI 时，两种模式均保留每 10 轮一次的轻量渲染速览刷新。
 */
export function buildMontreePromptPrefix(
  threadId: string,
  options: { includeBootstrap?: boolean; mode?: AcpPromptMode; generativeUiEnabled?: boolean } = {},
): AcpContentBlock[] {
  const blocks: AcpContentBlock[] = []
  const native = options.mode === 'native'
  const generativeUiEnabled = options.generativeUiEnabled ?? true

  // 以发送时为准冻结选区，并判定本轮文档/位置/开关是否变更。
  const hasSelection = beginPromptSelectionCycle()
  const activeDocument = collectActiveDocument()
  const decision = takeTurnContextDecision(
    threadId,
    documentKey(activeDocument),
    undefined,
    hasSelection,
    collectReaderLocationKey(),
    options.generativeUiEnabled,
  )

  if (!native && options.includeBootstrap !== false) {
    // 外层再套 bootstrap 标记：cursor load 会把发过的内容原样重播为 user chunks，
    // 渲染端据此外层标记整段剥离（见 strip-replay-scaffolding）。
    blocks.push({
      type: 'text',
      text: `${MONTREE_BOOTSTRAP_OPEN_TAG}\n${getMontreeStaticSkill(generativeUiEnabled)}\n${MONTREE_BOOTSTRAP_CLOSE_TAG}`,
    })
  } else if (!native && decision.generativeUiToggled) {
    const guidance = generativeUiEnabled ? MONTREE_INTERACTIVE_GUIDANCE : MONTREE_GENERATIVE_UI_OFF_GUIDANCE
    blocks.push({
      type: 'text',
      text: `${MONTREE_BOOTSTRAP_OPEN_TAG}\n${guidance}\n${MONTREE_BOOTSTRAP_CLOSE_TAG}`,
    })
  }

  // 长会话渲染速览：每隔 N 轮重贴一次（回放清洗据外层标记剥离，不污染时间线）。
  // 与 turn-context 相互独立；计数按线程，见 render-hint-refresh。
  const refreshDue = shouldRefreshRenderHint(threadId)
  if (generativeUiEnabled && refreshDue) {
    blocks.push({
      type: 'text',
      text: `${MONTREE_BOOTSTRAP_OPEN_TAG}\n${MONTREE_RENDER_HINT_REFRESH}\n${MONTREE_BOOTSTRAP_CLOSE_TAG}`,
    })
  }

  if (decision.attach) {
    const tocTopLevel = collectTocTopLevelForDocument(activeDocument)
    const provider = getReaderContentProvider()
    const visual = provider?.filePath === activeDocument?.path ? {
      imageCount: provider?.getImageCount?.(), screenshotAvailable: Boolean(getReaderViewportRect()),
    } : undefined
    blocks.push({
      type: 'text',
      text: formatTurnContextBlock({
        documentChanged: decision.documentChanged,
        activeDocument,
        reading: collectReadingState(activeDocument),
        ...(hasSelection ? { hasSelection: true } : {}),
        ...(tocTopLevel ? { tocTopLevel } : {}),
        ...(visual ? { visual } : {}),
        ...(options.generativeUiEnabled !== undefined ? { generativeUi: options.generativeUiEnabled } : {}),
      }),
    })
  }

  const uiContextPrompt = getOwnedUiContextPrompt(threadId)
  if (uiContextPrompt) {
    blocks.push({
      type: 'text',
      text: `${MONTREE_UI_CONTEXT_OPEN_TAG}\n${uiContextPrompt}\n${MONTREE_UI_CONTEXT_CLOSE_TAG}`,
    })
  }
  return blocks
}
