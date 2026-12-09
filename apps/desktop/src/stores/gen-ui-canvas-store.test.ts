import { beforeEach, describe, expect, it } from 'vitest'
import type { PresentGenUi } from '@yitom/contracts'
import { useGenUiCanvasStore } from './gen-ui-canvas-store'

function makeCard(id: string, title: string): PresentGenUi {
  return {
    schemaVersion: 1,
    kind: 'gen-ui',
    id,
    title,
    spec: {
      root: 'r',
      elements: { r: { type: 'Text', props: { text: title } } },
    },
  }
}

describe('gen-ui-canvas-store', () => {
  beforeEach(() => {
    useGenUiCanvasStore.getState().closeCard()
  })

  it('支持 toggleCard 展开与收起，并在同卡同线程下实时同步 patch 结果', () => {
    const cardA = makeCard('c1', '旧标题')
    useGenUiCanvasStore.getState().toggleCard({ cardId: 'c1', threadId: 't1', result: cardA })
    expect(useGenUiCanvasStore.getState().activeCard?.result.title).toBe('旧标题')

    // 异卡/异线程同步不影响当前已打开画布
    useGenUiCanvasStore.getState().syncCardResult('c2', 't1', makeCard('c2', '干扰'))
    useGenUiCanvasStore.getState().syncCardResult('c1', 't2', makeCard('c1', '跨线程'))
    expect(useGenUiCanvasStore.getState().activeCard?.result.title).toBe('旧标题')

    // 同卡同线程 patch 实时刷新
    const cardPatched = makeCard('c1', '补丁后新标题')
    useGenUiCanvasStore.getState().syncCardResult('c1', 't1', cardPatched)
    expect(useGenUiCanvasStore.getState().activeCard?.result.title).toBe('补丁后新标题')

    // 再次 toggle 同卡收起
    useGenUiCanvasStore.getState().toggleCard({ cardId: 'c1', threadId: 't1', result: cardPatched })
    expect(useGenUiCanvasStore.getState().activeCard).toBeNull()
  })
})
