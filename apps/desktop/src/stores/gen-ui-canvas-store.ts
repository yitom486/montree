import { create } from 'zustand'
import type { GenerativeSubmitPayload } from '@yitom/chat-core'
import type { PresentGenUi } from '@yitom/contracts'

export interface GenUiCanvasCard {
  cardId: string
  threadId: string
  result: PresentGenUi
  onSubmit?: (payload: GenerativeSubmitPayload) => void | Promise<void>
}

interface GenUiCanvasState {
  activeCard: GenUiCanvasCard | null
  openCard: (card: GenUiCanvasCard) => void
  toggleCard: (card: GenUiCanvasCard) => void
  syncCardResult: (
    cardId: string,
    threadId: string,
    result: PresentGenUi,
    onSubmit?: (payload: GenerativeSubmitPayload) => void | Promise<void>,
  ) => void
  closeCard: () => void
}

/**
 * 主工作区 GenUI 并排画布状态（仅驻内存，不落盘）。
 * 允许把窄聊天侧栏里的复杂声明式卡片展开到主文档区宽画布，同时保持右侧对话实时交互与 patch 同步。
 */
export const useGenUiCanvasStore = create<GenUiCanvasState>()((set) => ({
  activeCard: null,
  openCard: (card) => set({ activeCard: card }),
  toggleCard: (card) =>
    set((state) =>
      state.activeCard?.cardId === card.cardId && state.activeCard.threadId === card.threadId
        ? { activeCard: null }
        : { activeCard: card },
    ),
  syncCardResult: (cardId, threadId, result, onSubmit) =>
    set((state) => {
      const current = state.activeCard
      if (!current || current.cardId !== cardId || current.threadId !== threadId) {
        return state
      }
      if (current.result === result && (onSubmit === undefined || current.onSubmit === onSubmit)) {
        return state
      }
      return {
        activeCard: {
          ...current,
          result,
          ...(onSubmit !== undefined ? { onSubmit } : {}),
        },
      }
    }),
  closeCard: () => set((state) => (state.activeCard === null ? state : { activeCard: null })),
}))
