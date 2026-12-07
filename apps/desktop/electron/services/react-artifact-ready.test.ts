import { describe, expect, it } from 'vitest'
import { REACT_ARTIFACT_MOUNT_TOKEN } from '@yitom/contracts'
import { buildReactWrapper } from './react-artifact-service'
import { runInNewContext } from 'node:vm'

describe('React artifact 渲染确认信号', () => {
  it('包装层在首次 commit 后上报带占位的 react-ready，同步抛错保留文本与 rethrow', () => {
    const html = buildReactWrapper({ runtime: '/*rt*/', compiled: 'exports.default=function App(){return null}', css: '' })
    // 挂载占位以 JSON 字面量形态发出，渲染端按本次 mountId 替换
    expect(html).toContain(`"${REACT_ARTIFACT_MOUNT_TOKEN}"`)
    expect(html).toContain('artifact-react-ready')
    const effects: Array<() => void> = []
    const frames: Array<() => void> = []
    const messages: Array<{ type: string }> = []
    let tree!: { type: () => unknown }
    let onError!: (error: Error) => void
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)![1]!
    runInNewContext(script, {
      __artifactModules: {
        react: { createElement: (type: unknown) => ({ type }), useEffect: (effect: () => void) => effects.push(effect) },
        'react-dom/client': { createRoot: (_node: unknown, options: { onUncaughtError: typeof onError }) => {
          onError = options.onUncaughtError
          return { render: (element: typeof tree) => { tree = element } }
        } },
      },
      document: { getElementById: () => ({}) },
      parent: { postMessage: (message: { type: string }) => messages.push(message) },
      requestAnimationFrame: (callback: () => void) => frames.push(callback),
    })
    expect(messages).toHaveLength(0)
    tree.type()
    expect(messages).toHaveLength(0)
    effects[0]!()
    frames.shift()!()
    expect(messages).toHaveLength(0)
    frames.shift()!()
    expect(messages[0]?.type).toBe('artifact-react-ready')
    onError(new Error('render failed'))
    expect(messages[1]?.type).toBe('artifact-error')
    expect(html).toContain('运行失败')
  })

  it('隐藏 iframe 下 rAF 被浏览器暂停时通过 setTimeout 兜底确认，且不与后续 rAF 重复上报', () => {
    const html = buildReactWrapper({ runtime: '/*rt*/', compiled: 'exports.default=function App(){return null}', css: '' })
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)![1]!

    // 场景 A：rAF 被挂起，由 120ms 定时器兜底上报，随后 rAF 恢复执行时不再重复发送
    const effectsA: Array<() => void | (() => void)> = []
    const framesA: Array<() => void> = []
    const timersA = new Map<number, { fn: () => void; delay: number }>()
    const messagesA: Array<{ type: string }> = []
    let treeA!: { type: () => unknown }
    let nextTimerId = 1

    runInNewContext(script, {
      __artifactModules: {
        react: {
          createElement: (type: unknown) => ({ type }),
          useEffect: (effect: () => void | (() => void)) => effectsA.push(effect),
        },
        'react-dom/client': {
          createRoot: () => ({ render: (element: typeof treeA) => { treeA = element } }),
        },
      },
      document: { getElementById: () => ({}) },
      parent: { postMessage: (message: { type: string }) => messagesA.push(message) },
      requestAnimationFrame: (callback: () => void) => framesA.push(callback),
      setTimeout: (fn: () => void, delay: number) => {
        const id = nextTimerId++
        timersA.set(id, { fn, delay })
        return id
      },
      clearTimeout: (id: number) => {
        timersA.delete(id)
      },
    })

    treeA.type()
    const cleanupA = effectsA[0]!()
    expect(framesA).toHaveLength(1)
    expect(timersA.size).toBe(1)
    expect([...timersA.values()][0]?.delay).toBe(120)
    expect(messagesA).toHaveLength(0)

    // 触发 120ms 定时器兜底
    ;[...timersA.values()][0]!.fn()
    expect(messagesA).toHaveLength(1)
    expect(messagesA[0]?.type).toBe('artifact-react-ready')

    // 若之后页面恢复可见导致 rAF 回调补跑，幂等守卫应阻止二次发送
    while (framesA.length > 0) framesA.shift()!()
    expect(messagesA).toHaveLength(1)
    if (typeof cleanupA === 'function') cleanupA()

    // 场景 B：双 rAF 正常先完成时清除 120ms 定时器，同样只发送一次
    const effectsB: Array<() => void | (() => void)> = []
    const framesB: Array<() => void> = []
    const timersB = new Map<number, () => void>()
    const messagesB: Array<{ type: string }> = []
    let treeB!: { type: () => unknown }
    let tidB = 10

    runInNewContext(script, {
      __artifactModules: {
        react: {
          createElement: (type: unknown) => ({ type }),
          useEffect: (effect: () => void | (() => void)) => effectsB.push(effect),
        },
        'react-dom/client': {
          createRoot: () => ({ render: (element: typeof treeB) => { treeB = element } }),
        },
      },
      document: { getElementById: () => ({}) },
      parent: { postMessage: (message: { type: string }) => messagesB.push(message) },
      requestAnimationFrame: (callback: () => void) => framesB.push(callback),
      setTimeout: (fn: () => void) => {
        const id = tidB++
        timersB.set(id, fn)
        return id
      },
      clearTimeout: (id: number) => {
        timersB.delete(id)
      },
    })

    treeB.type()
    effectsB[0]!()
    expect(timersB.size).toBe(1)
    framesB.shift()!()
    framesB.shift()!()
    expect(messagesB).toHaveLength(1)
    expect(timersB.size).toBe(0)
  })
})
