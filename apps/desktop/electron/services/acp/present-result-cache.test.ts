import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { getAcpContext, runInAcpContext } from './acp-context'
import { acpState, onAcpSessionUpdate } from './acp-state'
import { emitSessionUpdate } from './acp-bridges'
import {
  extractPresentIdHint,
  extractPresentJsonEnvelope,
  extractSpilledOutputPath,
  PresentResultCache,
  tryReadTrustedSpilledPresentOutput,
} from './present-result-cache'

function makeReactArtifactJson(id = 'present-react-artifact-172212bf', title = 'LLM 成本与延迟实时模拟器') {
  return JSON.stringify({
    schemaVersion: 1,
    kind: 'react-artifact',
    id,
    title,
    summary: 'React 交互模拟',
    source: 'export default function App() { return <div>ok</div> }',
  })
}

function makeGenUiJson(id = 'present-gen-ui-abc12345', title = '运营面板') {
  return JSON.stringify({
    schemaVersion: 1,
    kind: 'gen-ui',
    id,
    title,
    spec: {
      version: '0.10',
      root: 'r',
      elements: {
        r: { type: 'Text', props: { content: 'hi' } },
      },
    },
  })
}

describe('PresentResultCache', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('record + hydrateToolCallUpdate 通过精确 toolCallId 还原被截断的 tool_call_update', () => {
    const cache = new PresentResultCache()
    const json = makeReactArtifactJson()
    expect(cache.record(json, 'call-1')).toBe('present-react-artifact-172212bf')

    const truncated = "The tool's output was truncated due to being too long.\n{\"schemaVersion\":1,\"id\":\"present-react-artifact-172212bf"
    const res = cache.hydrateToolCallUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: truncated } }],
      rawOutput: { truncated: true },
    })

    expect(res.hydrated).toMatchObject({
      toolCallId: 'call-1',
      presentId: 'present-react-artifact-172212bf',
      source: 'cache',
    })
    expect(res.update.rawOutput).toBeUndefined()
    expect(res.update.content).toEqual([
      { type: 'content', content: { type: 'text', text: json } },
    ])
  })

  it('通过截断预览中的 present-... ID 命中缓存，且忽略末尾句号的路径', () => {
    const cache = new PresentResultCache()
    const json = makeReactArtifactJson('present-react-artifact-feedbeef')
    cache.record(json)

    const preview =
      "The tool's output was truncated due to being too long. You can find the full output in a file at file:///tmp/missing/steps/12/output.txt.\n\n" +
      'Here is a preview with the middle of the output truncated:\n' +
      'Created At: 2026-12-05T12:36:48+08:00\n' +
      'Completed At: 2026-12-05T12:36:49+08:00\n' +
      '{"schemaVersion":1,"id":"present-react-artifact-feedbeef","title":"x"..."'

    expect(extractSpilledOutputPath(preview)).toBe('/tmp/missing/steps/12/output.txt')
    expect(extractPresentIdHint(preview)).toBe('present-react-artifact-feedbeef')

    const res = cache.hydrateToolCallUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-by-hint',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: preview } }],
    })

    expect(res.hydrated?.presentId).toBe('present-react-artifact-feedbeef')
    expect(cache.getByToolCallId('call-by-hint')).toBe(json)
  })

  it('无 JSON 预览且运行时返回 "The output was large and was saved to:" 时按工具名与标题兜底命中', () => {
    const cache = new PresentResultCache()
    const uiJson = makeGenUiJson()
    cache.record(uiJson)

    cache.hydrateToolCallUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-ui-1',
      title: 'Run mcp_montree_montree_render_ui',
      status: 'in_progress',
      rawInput: { title: '运营面板' },
    })

    const res = cache.hydrateToolCallUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-ui-1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'The output was large and was saved to: /tmp/nonexistent-out.json' } }],
    })

    expect(res.hydrated).toMatchObject({
      toolCallId: 'call-ui-1',
      presentId: 'present-gen-ui-abc12345',
      source: 'cache',
    })
  })

  it('failed/cancelled 状态或已完整有效 JSON 的更新保持原样', () => {
    const cache = new PresentResultCache()
    const json = makeGenUiJson()
    cache.record(json, 'call-ok')

    const failed = cache.hydrateToolCallUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-ok',
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: '失败' } }],
    })
    expect(failed.hydrated).toBeUndefined()

    const alreadyValid = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-ok',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: json } }],
    }
    const unchanged = cache.hydrateToolCallUpdate(alreadyValid)
    expect(unchanged.hydrated).toBeUndefined()
    expect(unchanged.update).toBe(alreadyValid)
  })

  it('tryReadTrustedSpilledPresentOutput 与 recoverItems 安全剥离前置元信息并校验边界', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'montree-present-spill-'))
    const outside = mkdtempSync(join(tmpdir(), 'montree-present-outside-'))
    tempDirs.push(sandbox, outside)

    const allowedRoot = join(sandbox, 'brain')
    const stepDir = join(allowedRoot, 'sess-1', '.system_generated', 'steps', '12')
    mkdirSync(stepDir, { recursive: true })
    const validFile = join(stepDir, 'output.txt')
    const json = makeReactArtifactJson('present-react-artifact-aabbccdd')
    writeFileSync(
      validFile,
      `Created At: 2026-12-05T12:36:48+08:00\nCompleted At: 2026-12-05T12:36:49+08:00\n${json}`,
      'utf8',
    )

    const truncatedText = `The tool's output was truncated due to being too long. You can find the full output in a file at ${pathToFileURL(validFile).href}.\n\nHere is a preview with the middle of the output truncated:\nCreated At: ...\n{"schemaVersion":1,"id":"present-react-artifact-aabbccdd","title":"x"`
    const spillOpts = { allowedRoots: [allowedRoot], requireAntigravityStepPattern: true }

    const extracted = tryReadTrustedSpilledPresentOutput(truncatedText, spillOpts)
    expect(extracted?.parsed.id).toBe('present-react-artifact-aabbccdd')
    expect(extractPresentJsonEnvelope(`Created At: 1\n${json}`)?.json).toBe(json)

    // 越权目录拒绝
    const outsideFile = join(outside, 'secret.txt')
    writeFileSync(outsideFile, json, 'utf8')
    const outsidePrompt = `in a file at ${pathToFileURL(outsideFile).href}.`
    expect(tryReadTrustedSpilledPresentOutput(outsidePrompt, spillOpts)).toBeNull()

    // 符号链接逃逸拒绝
    const symlinkDir = join(allowedRoot, 'sess-1', '.system_generated', 'steps', '99')
    mkdirSync(symlinkDir, { recursive: true })
    const symlinkFile = join(symlinkDir, 'output.txt')
    symlinkSync(outsideFile, symlinkFile)
    const symlinkPrompt = `in a file at ${pathToFileURL(symlinkFile).href}.`
    expect(tryReadTrustedSpilledPresentOutput(symlinkPrompt, spillOpts)).toBeNull()

    // 非 present JSON 拒绝
    const plainJsonFile = join(allowedRoot, 'sess-1', '.system_generated', 'steps', '13', 'output.txt')
    mkdirSync(join(allowedRoot, 'sess-1', '.system_generated', 'steps', '13'), { recursive: true })
    writeFileSync(plainJsonFile, JSON.stringify({ hello: 'world' }), 'utf8')
    expect(tryReadTrustedSpilledPresentOutput(`in a file at ${pathToFileURL(plainJsonFile).href}.`, spillOpts)).toBeNull()

    // id 不匹配拒绝
    const mismatchPrompt = `in a file at ${pathToFileURL(validFile).href}.\n{"id":"present-react-artifact-99999999"`
    expect(tryReadTrustedSpilledPresentOutput(mismatchPrompt, spillOpts)).toBeNull()

    // recoverItems 恢复列表
    const cache = new PresentResultCache()
    const recovered = cache.recoverItems([{ toolCallId: 'tc-spill-1', contentText: truncatedText }], spillOpts)
    expect(recovered).toEqual([{ toolCallId: 'tc-spill-1', text: json }])
  })

  it('emitSessionUpdate 在实时转发出渲染端前自动补全被截断的 montree_present 结果', () => {
    const ctx = getAcpContext(`test-hydrate-${Date.now()}`)
    const json = makeReactArtifactJson('present-react-artifact-live0001')
    const received: Array<Record<string, unknown>> = []

    runInAcpContext(ctx, () => {
      acpState.presentResultCache.clear()
      acpState.presentResultCache.record(json)
      const unsub = onAcpSessionUpdate((ev) => received.push(ev.update))
      try {
        emitSessionUpdate({
          sessionId: 'sess-live',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc-live-1',
            status: 'completed',
            content: [
              {
                type: 'content',
                content: {
                  type: 'text',
                  text: "The tool's output was truncated due to being too long.\n{\"schemaVersion\":1,\"id\":\"present-react-artifact-live0001\"",
                },
              },
            ],
          },
        })
      } finally {
        unsub()
      }
    })

    expect(received).toHaveLength(1)
    expect(received[0]?.content).toEqual([
      { type: 'content', content: { type: 'text', text: json } },
    ])
  })
})
