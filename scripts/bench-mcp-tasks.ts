/**
 * P1 真实任务基准与 MCP 2.0 / 运行时能力实测脚本：
 * 1) 对比「选区解释 / 跨章节找证据 / 可审阅修改提议」三条固定任务的 P50/P95 延迟、MCP 往返次数、上行负荷与定位准确度；
 * 2) 验证 MCP 2.0 目录裁剪、outputSchema + structuredContent、resources/templates/prompts、tools/list_changed 与进度/取消；
 * 3) 可选 `--probe-opencode [path]` 拉起真实 OpenCode ACP + 本地模拟模型，实测工具发现、直接调选区及热切换刷新情况。
 */
import { createServer } from 'node:http'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { connectSdkClient, sdkRequest } from '@yitom/acp-client/internal'
import type { MontreeMcpCodeMode } from '../apps/desktop/contracts/acp'
import { forgetAcpContext, getAcpContext, runInAcpContext } from '../apps/desktop/electron/services/acp/acp-context'
import { acpState } from '../apps/desktop/electron/services/acp/acp-state'
import { createScopedToolServer } from '../apps/desktop/electron/services/acp/mcp/montree-mcp-server'
import { currentSnapshotCallOptions } from '../apps/desktop/electron/services/acp/mcp/snapshot-call-context'
import { startWindowMcpServer, stopWindowMcpServers } from '../apps/desktop/electron/services/acp/mcp/stdio-server'

interface ChapterFixture {
  index: number
  title: string
  href: string
  page: number
  text: string
}

function buildFixture() {
  const chapters: ChapterFixture[] = Array.from({ length: 12 }, (_, index) => {
    const title = `第 ${index + 1} 章 制度演变与权责划分`
    const filler = `第 ${index + 1} 节讨论了早期地方组织、档案整理与文书流转机制，重点分析基层执行边界与职责追溯方法。`.repeat(18)
    const targetHit = index === 2 || index === 7 || index === 10
      ? ` 在本章第 ${index + 1} 节中，监督机制通过「双轨核查与版本留痕」确保所有修订都可回溯到原始卷宗与页码。`
      : ''
    return {
      index,
      title,
      href: `chapter-${index + 1}.xhtml`,
      page: (index + 1) * 14,
      text: `${title}\n\n${filler}${targetHit}`,
    }
  })

  const selection = {
    selection: '双轨核查与版本留痕',
    excerpt: '监督机制通过「双轨核查与版本留痕」确保所有修订都可回溯到原始卷宗与页码。',
    expanded: true,
    selectionLength: 9,
    target: { kind: 'text', documentPath: '/workspace/notes.md', revision: 4, selectionId: 'sel-4' },
  }

  let markdownRevision = 4
  const markdownDoc = [
    '# 监督机制读书笔记',
    '',
    '监督机制通过双轨核查与版本留痕确保所有修订可回溯。',
    '',
  ].join('\n')

  const readSnapshot = async (resource: string, args?: Record<string, unknown>): Promise<string> => {
    const callOptions = currentSnapshotCallOptions()
    callOptions?.signal?.throwIfAborted()
    if (resource === 'toc.json') {
      return JSON.stringify({
        chapterCount: chapters.length,
        entries: chapters.map(({ index, title, href }) => ({ index, label: title, href })),
      })
    }
    if (resource === 'selection') {
      return JSON.stringify(selection)
    }
    if (resource === 'viewport.txt') {
      return chapters[0]!.text.slice(0, 600)
    }
    if (resource === 'chapter.txt') {
      return chapters[0]!.text
    }
    if (resource === 'chapter') {
      const idx = typeof args?.flatIndex === 'number' ? args.flatIndex : 0
      const ch = chapters[idx]
      if (!ch) throw new Error(`未找到章节 index=${String(idx)}`)
      return JSON.stringify({ label: ch.title, flatIndex: ch.index, href: ch.href, text: ch.text })
    }
    if (resource === 'search') {
      const query = String(args?.query ?? '').trim()
      const limit = typeof args?.limit === 'number' ? args.limit : 20
      const hits: Array<Record<string, unknown>> = []
      let totalMatches = 0
      for (let i = 0; i < chapters.length; i += 1) {
        callOptions?.signal?.throwIfAborted()
        const ch = chapters[i]!
        callOptions?.onProgress?.({ progress: i + 1, total: chapters.length, message: `正在检索：${ch.title}` })
        if (args?.slowMs && typeof args.slowMs === 'number') {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, args.slowMs as number)
            callOptions?.signal?.addEventListener('abort', () => {
              clearTimeout(timer)
              reject(new Error('Montree 快照请求已取消'))
            }, { once: true })
          })
        }
        const at = ch.text.indexOf(query)
        if (at >= 0) {
          hits.push({
            label: ch.title,
            flatIndex: ch.index,
            page: ch.page,
            href: ch.href,
            offset: at,
            count: 1,
            snippet: ch.text.slice(Math.max(0, at - 24), at + query.length + 24),
          })
          totalMatches += 1
          if (hits.length >= limit) break
        }
      }
      return JSON.stringify({ query, hits, totalMatches, truncated: false, source: 'memory', preciseTotal: false })
    }
    if (resource === 'text-read') {
      return JSON.stringify({
        documentPath: '/workspace/notes.md',
        revision: markdownRevision,
        lineCount: 4,
        length: markdownDoc.length,
        text: markdownDoc,
      })
    }
    if (resource === 'text-propose') {
      if (args?.revision !== markdownRevision) {
        throw new Error(`文档版本已过期（当前 revision=${markdownRevision}，收到 ${String(args?.revision)}）`)
      }
      return JSON.stringify({
        status: 'proposal_created',
        proposalId: 'prop-1',
        documentPath: args.documentPath,
        revision: markdownRevision,
      })
    }
    if (resource === 'marks') {
      return JSON.stringify({ documentPath: '/workspace/notes.md', filter: args?.filter ?? 'all', count: 0, marks: [] })
    }
    return JSON.stringify({ ok: true })
  }

  return { chapters, selection, readSnapshot, bumpRevision: () => { markdownRevision += 1 } }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Number(sorted[idx]!.toFixed(2))
}

async function measureRuns<T>(runs: number, fn: () => Promise<T>) {
  const times: number[] = []
  let last!: T
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now()
    last = await fn()
    times.push(performance.now() - start)
  }
  const sorted = [...times].sort((a, b) => a - b)
  return { p50Ms: percentile(sorted, 50), p95Ms: percentile(sorted, 95), last }
}

async function runMcpBenchmark() {
  const fixture = buildFixture()
  let mode: MontreeMcpCodeMode = 'read-only'
  const { factory, notifyToolListChanged } = createScopedToolServer(
    'bench',
    { readSnapshot: fixture.readSnapshot as any },
    'full',
    { getCodeMode: () => mode },
  )
  const server = factory()
  const client = new Client({ name: 'montree-bench', version: '1.0' })
  const [ct, st] = InMemoryTransport.createLinkedPair()
  await server.connect(st)
  await client.connect(ct)

  try {
    const catalogSizes: Record<string, { tools: number; bytes: number }> = {}
    for (const candidate of ['off', 'read-only', 'full'] as const) {
      mode = candidate
      const listed = await client.listTools()
      catalogSizes[candidate] = {
        tools: listed.tools.length,
        bytes: Buffer.byteLength(JSON.stringify(listed.tools)),
      }
    }
    mode = 'read-only'

    const RUNS = 15
    const task1Direct = await measureRuns(RUNS, async () => {
      const res = await client.callTool({ name: 'montree_get_selection' })
      return {
        bytes: Buffer.byteLength(JSON.stringify(res.content)),
        structuredOk: Boolean((res.structuredContent as { selection?: string } | undefined)?.selection),
      }
    })
    const task1Codemode = await measureRuns(RUNS, async () => {
      const res = await client.callTool({
        name: 'montree_codemode',
        arguments: { code: 'return await tools.montree_get_selection();' },
      })
      const text = (res.content[0] as { text: string }).text
      return { bytes: Buffer.byteLength(text), parsedOk: Boolean(JSON.parse(text).selection) }
    })

    const task2Direct = await measureRuns(RUNS, async () => {
      const tocRes = await client.callTool({ name: 'montree_read', arguments: { scope: 'toc' } })
      const searchRes = await client.callTool({ name: 'montree_read', arguments: { scope: 'search', query: '双轨核查' } })
      const searchData = JSON.parse((searchRes.content[0] as { text: string }).text) as {
        hits: Array<{ flatIndex: number; offset: number; label: string }>
      }
      const chReads = await Promise.all(
        searchData.hits.map(hit => client.callTool({ name: 'montree_read', arguments: { scope: 'chapter', flatIndex: hit.flatIndex } })),
      )
      const payloadBytes =
        Buffer.byteLength(JSON.stringify(tocRes.content)) +
        Buffer.byteLength(JSON.stringify(searchRes.content)) +
        chReads.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item.content)), 0)
      return {
        rounds: 3,
        calls: 2 + searchData.hits.length,
        payloadBytes,
        jumpValid: searchData.hits.every(hit => typeof hit.flatIndex === 'number' && typeof hit.offset === 'number'),
      }
    })

    const task2Codemode = await measureRuns(RUNS, async () => {
      const res = await client.callTool({
        name: 'montree_codemode',
        arguments: {
          code: `
            const search = JSON.parse(await tools.montree_read({ scope: 'search', query: '双轨核查' }));
            const chapters = await Promise.all(
              search.hits.map(hit => tools.montree_read({ scope: 'chapter', flatIndex: hit.flatIndex }))
            );
            return search.hits.map((hit, i) => ({
              label: hit.label,
              flatIndex: hit.flatIndex,
              page: hit.page,
              offset: hit.offset,
              excerptLen: JSON.parse(chapters[i]).text.length,
            }));
          `,
        },
      })
      const text = (res.content[0] as { text: string }).text
      const evidence = JSON.parse(text) as Array<{ flatIndex: number; offset: number; label: string }>
      return {
        rounds: 1,
        calls: 1,
        payloadBytes: Buffer.byteLength(text),
        hitsCount: evidence.length,
        jumpValid: evidence.length === 3 && evidence.every(item => fixture.chapters[item.flatIndex]?.title === item.label),
      }
    })

    const task3Propose = await measureRuns(RUNS, async () => {
      const readRes = await client.callTool({ name: 'montree_text_read', arguments: { documentPath: '/workspace/notes.md' } })
      const meta = JSON.parse((readRes.content[0] as { text: string }).text) as { revision: number }
      const propRes = await client.callTool({
        name: 'montree_text_propose',
        arguments: {
          documentPath: '/workspace/notes.md',
          revision: meta.revision,
          expectedCount: 1,
          edits: [{ from: 15, to: 19, expectedText: '双轨核查', text: '双向核查' }],
        },
      })
      const prop = JSON.parse((propRes.content[0] as { text: string }).text) as { status: string }
      return { rounds: 2, status: prop.status }
    })

    fixture.bumpRevision()
    const staleReject = await client.callTool({
      name: 'montree_text_propose',
      arguments: {
        documentPath: '/workspace/notes.md',
        revision: 4,
        expectedCount: 1,
        edits: [{ from: 15, to: 19, expectedText: '双轨核查', text: '双向核查' }],
      },
    })

    let listChangedEvents = 0
    client.setNotificationHandler('notifications/tools/list_changed', () => {
      listChangedEvents += 1
    })
    mode = 'full'
    const notifiedClients = await notifyToolListChanged()

    const { resources } = await client.listResources()
    const { resourceTemplates } = await client.listResourceTemplates()
    const { prompts } = await client.listPrompts()

    const progressUpdates: Array<{ progress: number; total?: number }> = []
    await client.callTool(
      { name: 'montree_read', arguments: { scope: 'search', query: '双轨核查' } },
      { onprogress: (p) => progressUpdates.push({ progress: p.progress, total: p.total }) },
    )

    return {
      catalogSizes,
      tasks: {
        explainSelection: {
          directTopLevel: { p50Ms: task1Direct.p50Ms, p95Ms: task1Direct.p95Ms, rounds: 1, ...task1Direct.last },
          quickjsCodemode: { p50Ms: task1Codemode.p50Ms, p95Ms: task1Codemode.p95Ms, rounds: 1, ...task1Codemode.last },
        },
        crossChapterEvidence: {
          directSequential: { p50Ms: task2Direct.p50Ms, p95Ms: task2Direct.p95Ms, ...task2Direct.last },
          quickjsCodemode: { p50Ms: task2Codemode.p50Ms, p95Ms: task2Codemode.p95Ms, ...task2Codemode.last },
        },
        reviewableProposal: {
          readThenPropose: { p50Ms: task3Propose.p50Ms, p95Ms: task3Propose.p95Ms, ...task3Propose.last },
          staleRevisionRejected: Boolean(staleReject.isError),
        },
      },
      mcp20Capabilities: {
        resourcesCount: resources.length,
        resourceTemplatesCount: resourceTemplates.length,
        promptsCount: prompts.length,
        listChangedNotified: notifiedClients,
        listChangedReceived: listChangedEvents,
        progressEventsCount: progressUpdates.length,
      },
    }
  } finally {
    await client.close()
    await server.close()
  }
}

async function probeOpenCodeRuntime(executable: string) {
  const stdioEntry = resolve('out/main/mcp-stdio.js')
  if (!existsSync(stdioEntry)) {
    return { skipped: true, reason: '缺少 out/main/mcp-stdio.js，请先执行 bun run build' }
  }
  const fixture = buildFixture()
  const root = await mkdtemp(join(tmpdir(), 'montree-mcp2-probe-'))
  const workspace = join(root, 'workspace')
  await mkdir(workspace)

  interface TurnProbeStats {
    toolDeliveryMode: 'none' | 'direct' | 'opencode-execute-codemode'
    montreeToolCount: number
    hasSelection: boolean
    hasCodemode: boolean
  }
  const turnStats = new Map<number, TurnProbeStats>()
  let activeTurn = 0
  let stepCalledTool = false
  let selectionPayloadReceived = false

  const modelServer = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[{"id":"probe"}]}')
      return
    }
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw) as {
      tools?: Array<{ name?: string; function?: { name?: string; parameters?: { properties?: Record<string, unknown> } } }>
      messages?: Array<{ role?: string; content?: unknown }>
    }
    const tools = body.tools ?? []
    const toolNames = tools.map(t => t.function?.name ?? t.name ?? '').filter(Boolean).sort()
    const directMontreeTools = toolNames.filter(name => name.includes('montree'))
    const serializedMessages = JSON.stringify(body.messages ?? [])

    if (tools.length > 0) {
      const executeTool = tools.find(t => (t.function?.name ?? t.name) === 'execute')
      const countMatch = serializedMessages.match(/- montree \((\d+) tools/)
      const promptCount = countMatch ? Number.parseInt(countMatch[1]!, 10) : 0
      const isExecuteCodemode = directMontreeTools.length === 0 && Boolean(executeTool) && promptCount > 0
      turnStats.set(activeTurn, {
        toolDeliveryMode: directMontreeTools.length > 0
          ? 'direct'
          : isExecuteCodemode
            ? 'opencode-execute-codemode'
            : 'none',
        montreeToolCount: directMontreeTools.length > 0 ? directMontreeTools.length : promptCount,
        hasSelection: directMontreeTools.some(n => n.endsWith('montree_get_selection')) || serializedMessages.includes('tools.montree.montree_get_selection'),
        hasCodemode: directMontreeTools.some(n => n.endsWith('montree_codemode')) || serializedMessages.includes('tools.montree.montree_codemode'),
      })
    }

    const toolMsgs = (body.messages ?? []).filter(m => m.role === 'tool')
    if (toolMsgs.length > 0 && JSON.stringify(toolMsgs).includes('双轨核查与版本留痕')) {
      selectionPayloadReceived = true
    }

    let delta: Record<string, unknown> = { role: 'assistant', content: 'PROBE_TURN_DONE' }
    let finish = 'stop'

    const selectionTool = toolNames.find(name => name.endsWith('montree_get_selection'))
    const executeDef = tools.find(t => (t.function?.name ?? t.name) === 'execute')
    if (activeTurn === 1 && !stepCalledTool && toolMsgs.length === 0 && tools.length > 0) {
      if (selectionTool) {
        stepCalledTool = true
        delta = {
          role: 'assistant',
          tool_calls: [{ index: 0, id: 'call_sel_1', type: 'function', function: { name: selectionTool, arguments: '{}' } }],
        }
        finish = 'tool_calls'
      } else if (executeDef) {
        stepCalledTool = true
        const paramKey = Object.keys(executeDef.function?.parameters?.properties ?? {})[0] ?? 'code'
        delta = {
          role: 'assistant',
          tool_calls: [{
            index: 0,
            id: 'call_exec_sel_1',
            type: 'function',
            function: {
              name: 'execute',
              arguments: JSON.stringify({ [paramKey]: 'return await tools.montree.montree_get_selection();' }),
            },
          }],
        }
        finish = 'tool_calls'
      }
    } else if (toolMsgs.length > 0) {
      delta = { role: 'assistant', content: JSON.stringify(toolMsgs.at(-1)?.content ?? '') }
    }

    const common = { id: 'local-mcp-probe', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'probe' }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: finish }]) {
      res.write(`data: ${JSON.stringify({ ...common, choices: [{ index: 0, ...choice }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`)
    }
    res.end('data: [DONE]\n\n')
  })
  await new Promise<void>(resolveListen => modelServer.listen(0, '127.0.0.1', resolveListen))
  const modelPort = (modelServer.address() as { port: number }).port

  const env = { ...process.env }
  for (const kind of ['CONFIG', 'DATA', 'CACHE', 'STATE'] as const) {
    env[`XDG_${kind}_HOME`] = join(root, kind.toLowerCase())
    await mkdir(env[`XDG_${kind}_HOME`]!)
  }
  delete env.OPENCODE_CONFIG
  delete env.OPENCODE_CONFIG_DIR
  delete env.OPENCODE_CONFIG_CONTENT

  const config = {
    model: 'local-probe/probe',
    providers: {
      'local-probe': {
        package: '@opencode/ai/providers/openai-compatible',
        settings: { baseURL: `http://127.0.0.1:${modelPort}/v1`, apiKey: 'local-test-only' },
        models: { probe: { capabilities: { tools: true, input: ['text'], output: ['text'] } } },
      },
    },
  }
  await mkdir(join(env.XDG_CONFIG_HOME!, 'opencode'))
  await writeFile(join(env.XDG_CONFIG_HOME!, 'opencode', 'opencode.jsonc'), JSON.stringify(config))
  await writeFile(join(workspace, 'opencode.jsonc'), JSON.stringify(config))

  const ctx = getAcpContext('bench-opencode-probe')
  let child: ChildProcess | undefined
  try {
    const mcpHandle = await runInAcpContext(ctx, () => {
      acpState.mcpCodeMode = 'read-only'
      return startWindowMcpServer({ readSnapshot: fixture.readSnapshot as any }, 'full')
    })

    child = spawn(executable, ['acp'], { cwd: workspace, env, windowsHide: true, stdio: 'pipe' })
    const connected = connectSdkClient(child, (app) => {
      app.onRequest('session/request_permission', async (permCtx: any) => {
        const option = permCtx.params.options?.find((opt: any) => opt.kind === 'allow_once')
        return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } }
      })
      app.onNotification('session/update', async () => {})
    }, 'opencode')

    const init = await sdkRequest(connected.connection.agent, 'initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'montree-bench-probe', version: '1.0' },
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true },
    }, 15_000)

    const session = await sdkRequest(connected.connection.agent, 'session/new', {
      cwd: workspace,
      mcpServers: [{
        name: 'montree',
        command: 'node',
        args: [stdioEntry],
        env: [
          { name: 'MONTREE_MCP_PIPE', value: mcpHandle.url },
          { name: 'MONTREE_MCP_TOKEN', value: mcpHandle.authToken },
        ],
      }],
    }, 20_000)

    await sdkRequest(connected.connection.agent, 'session/set_config_option', {
      sessionId: session.sessionId,
      configId: 'model',
      value: 'local-probe/probe',
    }, 10_000)

    activeTurn = 1
    const turn1 = await sdkRequest(connected.connection.agent, 'session/prompt', {
      sessionId: session.sessionId,
      prompt: [{ type: 'text', text: 'Call montree_get_selection now.' }],
    }, 25_000)

    // Hot-switch Code Mode off and notify the running OpenCode MCP client, then inspect Turn 2 catalog.
    await runInAcpContext(ctx, async () => {
      acpState.mcpCodeMode = 'off'
      await mcpHandle.notifyToolListChanged?.()
    })

    activeTurn = 2
    await sdkRequest(connected.connection.agent, 'session/prompt', {
      sessionId: session.sessionId,
      prompt: [{ type: 'text', text: 'List available Montree tools.' }],
    }, 25_000)

    const turn1Stats = turnStats.get(1) ?? { toolDeliveryMode: 'none', montreeToolCount: 0, hasSelection: false, hasCodemode: false }
    const turn2Stats = turnStats.get(2) ?? { toolDeliveryMode: 'none', montreeToolCount: 0, hasSelection: false, hasCodemode: false }
    const serverHasSaveAfterSwitch = Boolean(mcpHandle.health?.hasListedTool('montree_document_save'))
    const discoveriesRecorded = mcpHandle.health?.discoveries ?? 0
    await runInAcpContext(ctx, () => stopWindowMcpServers())
    forgetAcpContext(ctx)

    return {
      agentInfo: init.agentInfo,
      toolDeliveryMode: turn1Stats.toolDeliveryMode,
      turn1StopReason: turn1.stopReason,
      turn1DiscoveredSelection: turn1Stats.hasSelection,
      turn1DiscoveredCodemode: turn1Stats.hasCodemode,
      turn1SelectionCalled: stepCalledTool,
      turn1SelectionPayloadReceived: selectionPayloadReceived,
      turn1MontreeToolCount: turn1Stats.montreeToolCount,
      turn2MontreeToolCount: turn2Stats.montreeToolCount,
      hotListChangedReflectedInTurn2: turn2Stats.montreeToolCount > turn1Stats.montreeToolCount,
      serverHasSaveAfterSwitch,
      discoveriesRecorded,
    }
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    try { child?.kill('SIGKILL') } catch {}
    await new Promise<void>(resolveClose => modelServer.close(() => resolveClose()))
    await rm(root, { recursive: true, force: true }).catch(() => undefined)
  }
}

const args = process.argv.slice(2)
const probeFlagIndex = args.indexOf('--probe-opencode')
const bench = await runMcpBenchmark()
const opencodeProbe = probeFlagIndex >= 0
  ? await probeOpenCodeRuntime(args[probeFlagIndex + 1] ?? '/home/tty123/.opencode/bin/opencode')
  : undefined

console.log(JSON.stringify({ bench, ...(opencodeProbe ? { opencodeProbe } : {}) }, null, 2))
