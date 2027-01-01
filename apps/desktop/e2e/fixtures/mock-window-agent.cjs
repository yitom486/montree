// Deterministic ACP peer. No model/network calls except this window's local MCP endpoint.
const readline = require('node:readline')
const { existsSync, readFileSync } = require('node:fs')
const { Client, StreamableHTTPClientTransport } = require('@modelcontextprotocol/client')
const { StdioClientTransport } = require('@modelcontextprotocol/client/stdio')
async function mcpRequest(mcp, method, params) {
  const mode = process.env.E2E_MCP_MODERN === '1' || mcp.type === 'http' ? { pin: '2026-07-28' } : 'legacy'
  const client = new Client({ name: 'mock-window-agent', version: '1' }, { versionNegotiation: { mode } })
  const transport = mcp.type === 'http'
    ? new StreamableHTTPClientTransport(new URL(mcp.url), { requestInit: { headers: Object.fromEntries(mcp.headers.map(({ name, value }) => [name, value])) } })
    : new StdioClientTransport({ command: mcp.command, args: mcp.args, env: { ...process.env, ...Object.fromEntries(mcp.env.map(({ name, value }) => [name, value])) } })
  try {
    await client.connect(transport, { timeout: 10000 })
    return { result: method === 'tools/list' ? await client.listTools() : await client.callTool(params) }
  } finally {
    await client.close()
  }
}
const sessions = new Map()
const permissions = new Map()
const waiting = new Map()
let sequence = 0, requestSequence = 1000
let formElicitation = false
const terminalAuthMarkerPath = () =>
  require('node:path').join(process.env.E2E_AUTO_OPEN_PATH || process.cwd(), '.acp-term-auth-ok')
let terminalAuthVerified = false
let authenticated = false
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const result = (id, value) => send({ id, result: value })
const text = (sessionId, value) => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } } } })
const config = (value = 'default') => process.env.E2E_ACP_TRANSLATION_CONFIG_TEST === '1' ? [
  { id: 'language-model', name: 'Model', category: 'model', type: 'select', currentValue: 'large', options: [{ value: 'large', name: 'Large model' }, { value: 'small', name: 'Small model' }] },
  { id: 'thinking-level', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'max', options: [{ value: 'max', name: 'Max' }, { value: 'low', name: 'Low' }] },
] : process.env.E2E_ACP_COMPOSER_TEST === '1' ? [
  { id: 'fast_mode', name: 'Fast mode', type: 'boolean', currentValue: false },
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'auto', options: [{ value: 'auto', name: 'Auto review' }, { value: 'manual', name: 'Manual review' }] },
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gpt-test', options: [{ value: 'gpt-test', name: '6 Luna' }] },
  { id: 'reasoning_effort', name: 'Reasoning effort', category: 'thought_level', type: 'select', currentValue: 'medium', options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
] : [{ id: 'mode', name: 'Mode', type: 'select', currentValue: value, options: [{ value: 'default', name: 'Default' }, { value: 'alternate', name: 'Alternate' }] }]
const request = (method, params) => new Promise((resolve) => {
  const id = ++requestSequence
  permissions.set(id, resolve)
  send({ id, method, params })
})
async function handle(message) {
  const { id, method, params = {} } = message
  if (!method) { permissions.get(id)?.(message.result ?? { __error: message.error }); permissions.delete(id); return }
  if (method === 'initialize') {
    formElicitation = params.clientCapabilities?.elicitation?.form != null
    terminalAuthVerified = params.clientCapabilities?.auth?.terminal === true
    const agentCapabilities = {
      loadSession: true,
      mcpCapabilities: { http: true },
      promptCapabilities: process.env.E2E_ACP_V1_FULL_CAPS === '1'
        ? { image: true, audio: true, embeddedContext: true }
        : { image: true },
      ...(process.env.E2E_ACP_V1_FULL_CAPS === '1'
        ? {
            sessionCapabilities: {
              list: {},
              fork: {},
              compact: { instructions: true },
              rewind: {},
              resume: {},
            },
          }
        : {}),
    }
    if (process.env.E2E_ACP_NO_PTC !== '1') agentCapabilities._meta = { toolsMode: { values: ['native', 'ptc'] } }
    const authMethods = process.env.E2E_ACP_TERMINAL_AUTH === '1'
      ? [{
          id: 'cli-login',
          name: 'CLI 终端登录',
          type: 'terminal',
          args: [
            '-e',
            "require('node:fs').writeFileSync(process.env.E2E_AUTH_MARKER,'ok');console.log('AUTH_TERM_'+'EXECUTED_OK')",
          ],
          env: { E2E_AUTH_MARKER: terminalAuthMarkerPath() },
          description: '在内置终端运行登录命令',
        }]
      : []
    result(id, { protocolVersion: 1, agentInfo: { name: 'mock-window', version: '1' }, agentCapabilities, authMethods })
  } else if (method === 'authenticate') {
    if (process.env.E2E_ACP_TERMINAL_AUTH === '1' && params.methodId === 'cli-login') {
      send({ id, error: { code: -32602, message: 'ACP v1 violation: terminal auth method MUST NOT be passed to authenticate' } })
      return
    }
    authenticated = true
    result(id, { ok: true })
  } else if (method === 'session/new' || method === 'session/load' || method === 'session/resume') {
    if (process.env.E2E_ACP_TERMINAL_AUTH === '1') {
      if (!terminalAuthVerified) {
        send({ id, error: { code: -32000, message: 'Client did not advertise auth.terminal' } })
        return
      }
      if (!existsSync(terminalAuthMarkerPath()) && !authenticated) {
        send({ id, error: { code: -32000, message: 'Authentication required' } })
        return
      }
    }
    const sessionId = params.sessionId || `mock-${process.pid}-${++sequence}`
    sessions.set(sessionId, { cwd: params.cwd, mcp: params.mcpServers?.[0], meta: params._meta, configOptions: config() })
    const recoveryFile = process.env.E2E_ACP_TOOL_RECOVERY_FILE
    const ids = params._meta?.toolOutputRecovery?.toolCallIds
    const outputs = recoveryFile && existsSync(recoveryFile) && Array.isArray(ids) ? JSON.parse(readFileSync(recoveryFile, 'utf8')).filter(row => ids.includes(row.toolCallId)) : []
    result(id, { sessionId, configOptions: config(), ...(outputs.length ? {_meta:{toolOutputRecovery:{outputs}}} : {}) })
  } else if (method === 'session/list') {
    const cwd = params.cwd || process.cwd()
    if (!params.cursor) {
      result(id, {
        sessions: [
          { sessionId: 'remote-page-1-a', cwd, title: '远端第一页会话', updatedAt: '2026-12-10T10:00:00Z' },
        ],
        nextCursor: 'cursor-page-2',
      })
    } else if (params.cursor === 'cursor-page-2') {
      result(id, {
        sessions: [
          { sessionId: 'remote-page-2-b', cwd, title: '远端第二页会话', updatedAt: '2026-12-09T10:00:00Z' },
        ],
        nextCursor: null,
      })
    } else {
      result(id, { sessions: [], nextCursor: null })
    }
  } else if (method === 'session/compact') {
    const sid = params.sessionId
    const instructions = typeof params.instructions === 'string' ? params.instructions : ''
    send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'compaction_update', compactionId: 'cmp-1', status: 'in_progress' } } })
    send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'compaction_summary_chunk', compactionId: 'cmp-1', content: { type: 'text', text: instructions ? `已按指令压缩：${instructions}` : '已完成默认上下文压缩' } } } })
    send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'compaction_update', compactionId: 'cmp-1', status: 'completed' } } })
    result(id, {})
  } else if (method === 'session/fork') {
    const forkedId = `forked-${process.pid}-${++sequence}`
    sessions.set(forkedId, { cwd: params.cwd, configOptions: config(), forkedFrom: params.sessionId, upToMessageId: params.upToMessageId || null })
    result(id, { sessionId: forkedId, configOptions: config() })
  } else if (method === 'session/rewind') {
    result(id, { rewound: true, numTurns: params.numTurns ?? 1, userMessageId: params.userMessageId ?? null })
  } else if (method === 'session/prompt') {
    const sessionId = params.sessionId
    // 产品 sendPrompt 会在用户块前拼接 bootstrap/turn-context 块（真实模型透明）；
    // mock 取最后一个非空文本块作命令，避免前缀污染精确匹配。
    const blocks = Array.isArray(params.prompt) ? params.prompt : []
    let command = ''
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      const text = blocks[i] && blocks[i].text
      if (typeof text === 'string' && text.trim()) {
        command = text.trim()
        break
      }
    }
    if (!command) command = blocks.map((block) => block.text || '').join('') || ''
    if (command === 'elicit-form') {
      if (!formElicitation) throw new Error('Client did not advertise elicitation.form')
      const toolCallId = `question-${sessionId}`
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId, title: 'question', status: 'in_progress' } } })
      const answer = await request('elicitation/create', { mode: 'form', sessionId, toolCallId, message: '请选择克隆方式并补充配置', requestedSchema: {
        type: 'object', properties: {
          strategy: { type: 'string', title: '克隆方式', oneOf: [{ const: 'clone', title: '完整克隆', description: '保留可工作的检出目录' }, { const: 'mirror', title: '裸镜像' }] },
          extras: { type: 'array', title: '附加内容', items: { anyOf: [{ const: 'docs', title: '文档' }, { const: 'tests', title: '测试' }] }, minItems: 1 },
          note: { type: 'string', title: '补充说明', minLength: 2 },
          count: { type: 'integer', title: '副本数量', minimum: 1, maximum: 5, default: 1 },
          keep: { type: 'boolean', title: '保留记录', default: false },
        }, required: ['strategy', 'extras'],
      } })
      text(sessionId, `ELICITATION:${JSON.stringify(answer)}`)
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' } } })
      result(id, { stopReason: 'end_turn' })
      return
    }
    if (command === 'pid') {
      // EPIPE E2E：测试据此直接杀掉 Agent 进程
      text(sessionId, `PID:${process.pid}`)
      waiting.set(sessionId, id)
      return
    }
    if (command === 'wait') {
      waiting.set(sessionId, id)
      text(sessionId, `WAIT:${sessionId}`)
      return
    }
    let output = command
    if (command === 'recover-empty-tool') {
      send({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call',toolCallId:'agy-t1-s17',title:'Call Mcp Tool',status:'in_progress'}}})
      send({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call_update',toolCallId:'agy-t1-s17',status:'completed',content:[]}}})
      output = 'EMPTY_TOOL_SAVED'
    }
    // 智能制卡 / AI 笔记：确定性卡片 JSON（摘取原文首句作标题来源，便于断言）
    if (command.startsWith('你是读书卡片助手')) {
      const excerpt = (command.split('<原文>\n')[1] || '').split('\n</原文>')[0].trim()
      output = JSON.stringify({ title: 'MOCK卡:' + excerpt.slice(0, 12), category: 'concept', aiSummary: 'MOCK摘要：' + excerpt.slice(0, 60), keyPoints: ['要点一：' + excerpt.slice(0, 20), '要点二'] })
    }
    const translationGate = async (stage) => {
      if (!process.env.E2E_TRANSLATION_GATE_DIR) return
      const file = require('node:path').join(process.env.E2E_TRANSLATION_GATE_DIR, stage)
      const until = Date.now() + 30000
      while (!existsSync(file)) {
        if (Date.now() > until) throw new Error('translation gate timed out: ' + stage)
        await new Promise(resolve => setTimeout(resolve, 40))
      }
    }
    if (command.includes('Translate the following text into')) {
      const target = (command.match(/Translate the following text into ([^.]+)\./) || [])[1] || ''
      const excerpt = (command.split('<text>\n')[1] || '').split('\n</text>')[0].trim()
      const configPrefix = process.env.E2E_ACP_TRANSLATION_CONFIG_TEST === '1'
        ? 'CONFIG:' + sessions.get(sessionId).configOptions.map(option => option.currentValue).join('|') + ' ' : ''
      const fullTranslationJson = JSON.stringify(`[${target}] ${configPrefix}MOCK译:${excerpt}`)
      const headCut = fullTranslationJson.indexOf('MOCK译:') + 'MOCK译:'.length + 1
      const translationHead = `{"translation":${fullTranslationJson.slice(0, headCut)}`
      const remainingTranslation = fullTranslationJson.slice(headCut)
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'PRIVATE_THOUGHT: Translating text and formatting JSON.' } } } })
      text(sessionId, 'UNWANTED_PREAMBLE: Translating text to simplified Chinese.\n')
      text(sessionId, translationHead)
      await translationGate('translation-tail')
      const midBody = `${remainingTranslation},"sourceLanguage":"英语","phrases":[`
      for (let index = 0; index < midBody.length; index += 4) {
        text(sessionId, midBody.slice(index, index + 4))
        await new Promise(resolve => setTimeout(resolve, 12))
      }
      await translationGate('phrase')
      if (excerpt.includes('primitive types')) {
        text(sessionId, JSON.stringify({
          text: 'primitive types',
          meaning: '基本类型，指语言内置的基础数据类型。'.repeat(process.env.E2E_TRANSLATION_GATE_DIR ? 8 : 1),
        }))
      }
      await translationGate('term')
      text(sessionId, '],"terms":[')
      if (excerpt.includes('Rust')) {
        text(sessionId, JSON.stringify({ text: 'Rust', meaning: '文中提到的编程语言名称' }))
      } else if (/sicp/i.test(excerpt)) {
        text(sessionId, JSON.stringify({ text: excerpt.match(/sicp/i)[0], meaning: '原文中的教材缩写，此处保留原文名称' }))
      }
      await translationGate('done')
      text(sessionId, ']}')
      output = ''
    }
    if (command.includes('[react-artifact-submit ') || command.includes('[react-artifact-repair ')) output = `ARTIFACT_REPLY:${sessionId}|${command}`
    if (command === 'identity') {
      output = `IDENTITY:${sessionId}|${sessions.get(sessionId).cwd}`
    } else if (command === 'inspect-prefix') {
      const prefixText = blocks.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n')
      const bootstrapCount = (prefixText.match(/<montree-bootstrap>/g) || []).length
      const clientCount = (prefixText.match(/<montree-client>/g) || []).length
      const turnMatch = /<montree-turn-context>\s*([\s\S]*?)\s*<\/montree-turn-context>/.exec(prefixText)
      let turnCtx = null
      if (turnMatch) {
        try { turnCtx = JSON.parse(turnMatch[1]) } catch {}
      }
      output = `PREFIX:${JSON.stringify({
        sessionId,
        bootstrapCount,
        clientCount,
        documentChanged: turnCtx ? Boolean(turnCtx.documentChanged) : null,
        generativeUi: turnCtx && typeof turnCtx.generativeUi === 'boolean' ? turnCtx.generativeUi : null,
      })}`
    } else if (command === 'codemode-audit') {
      const { mcp } = sessions.get(sessionId)
      const catalog = await mcpRequest(mcp, 'tools/list')
      const codemodeTool = (catalog.result?.tools || []).find((tool) => tool.name === 'montree_codemode')
      const desc = codemodeTool?.description || ''
      const invalidCall = await mcpRequest(mcp, 'tools/call', {
        name: 'montree_codemode',
        arguments: {
          code: "try { await tools.montree_cross_reference({ query: 'test' }); return 'UNEXPECTED'; } catch (e) { return e.message; }",
        },
      })
      const invalidError = invalidCall.result?.content?.[0]?.text || ''
      output = `CODEMODE_AUDIT:${JSON.stringify({
        hasCrossRefSig: desc.includes('montree_cross_reference({entityName, maxPerChapter?})'),
        hasInspectSig: desc.includes('montree_inspect_content({query, limit?})'),
        invalidError,
      })}`
    } else if (command === 'translation-config') {
      output = 'CONFIG:' + sessions.get(sessionId).configOptions.map(option => option.currentValue).join('|')
    } else if (command === 'code-mode-meta') {
      output = `CODE_MODE:${sessions.get(sessionId).meta?.toolsMode ?? 'none'}`
    } else if (command.startsWith('diagram:') || command === 'inline-diagram') {
      const diagramType = command === 'inline-diagram' ? 'flowchart' : command.slice('diagram:'.length)
      const { mcp } = sessions.get(sessionId)
      const guide = await mcpRequest(mcp, 'tools/call', { name: 'montree_diagram_guide', arguments: { diagramType } })
      if (guide.result?.isError) throw new Error('diagram guide failed')
      // 模拟模型输出纯参数；MCP 生成 HTML/SVG 的链路与生产一致。
      let nodes = diagramType === 'flowchart' ? [
        { id: 'start', label: '开始', kind: 'start', layer: 0 },
        { id: 'check', label: '内容已准备好？', kind: 'decision', layer: 1, details: '检查文档与工具是否就绪' },
        { id: 'done', label: '展示图解', kind: 'end', layer: 2 },
        { id: 'retry', label: '重新加载', layer: 2 },
      ] : [
        { id: 'reader', label: '读者', details: '</script><script>window.injected=1</script>' },
        { id: 'agent', label: '助手' }, { id: 'host', label: 'Montree' },
      ]
      let edges = diagramType === 'flowchart' ? [
        { from: 'start', to: 'check', label: '读取' }, { from: 'check', to: 'done', label: '是' },
        { from: 'check', to: 'retry', label: '否' }, { from: 'retry', to: 'check', label: '重试' },
      ] : [{ from: 'reader', to: 'agent', label: '请求图解' }, { from: 'agent', to: 'host', label: '提交参数' }, ...(diagramType === 'sequence' ? [{ from: 'host', to: 'agent', label: '返回 SVG', reply: true }] : [])]
      let lanes
      if (diagramType === 'mindmap') {
        nodes.push({ id: 'reading', label: '阅读方法' }, { id: 'notes', label: '批注整理' })
        edges = [{ from: 'reader', to: 'agent' }, { from: 'reader', to: 'host' }, { from: 'agent', to: 'reading' }, { from: 'agent', to: 'notes' }]
      } else if (diagramType === 'swimlane') {
        lanes = [{ id: 'user', label: '用户' }, { id: 'system', label: '软件' }]
        nodes = nodes.map((node, i) => ({ ...node, lane: i === 0 ? 'user' : 'system', layer: i }))
      } else if (diagramType === 'timeline') {
        nodes = nodes.map((node, i) => ({ ...node, when: ['第一阶段', '第二阶段', '第三阶段'][i] }))
      } else if (diagramType === 'cycle') {
        edges.push({ from: 'host', to: 'reader', label: '反馈学习' })
      } else if (diagramType === 'fishbone') {
        nodes.push({ id: 'method', label: '阅读方法' }, { id: 'practice', label: '持续练习' })
        edges = [{ from: 'reader', to: 'host' }, { from: 'agent', to: 'host' }, { from: 'method', to: 'reader' }, { from: 'practice', to: 'agent' }]
      } else if (diagramType === 'er') {
        nodes = nodes.map((node, i) => ({ ...node, fields: [{ name: 'id', type: 'UUID', key: 'PK', details: '实体唯一标识' }, ...(i ? [{ name: i === 1 ? 'reader_id' : 'agent_id', type: 'UUID', key: 'FK' }] : [{ name: 'name', type: 'TEXT' }])] }))
        edges = edges.map((edge, i) => ({ ...edge, fromCardinality: '1', toCardinality: '0..*', fromField: 'id', toField: i === 0 ? 'reader_id' : 'agent_id' }))
      }
      const toolCallId = `diagram-${sessionId}-${++sequence}`
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId, title: 'mcp.montree.montree_present', kind: 'execute', status: 'in_progress' } } })
      const rpc = await mcpRequest(mcp, 'tools/call', { name: 'montree_present', arguments: { kind: 'preset', preset: 'diagram', diagramType, title: `内置${diagramType}`, nodes, edges, ...(lanes ? { lanes } : {}) } })
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId, status: rpc.result?.isError ? 'failed' : 'completed', rawOutput: { result: rpc.result, error: null } } } })
      if (command === 'inline-diagram') {
        const payload = JSON.parse(rpc.result.content[0].text)
        text(sessionId, ['正文前段：先理解整体流程。', '', '```montree-present', payload.id, '```', '', '正文后段：然后查看节点详情。', '', '```montree-present', payload.id, '```'].join('\n'))
        if (process.env.E2E_ACP_STREAM_GATE) {
          const deadline = Date.now() + 30000
          while (!existsSync(process.env.E2E_ACP_STREAM_GATE)) {
            if (Date.now() > deadline) throw new Error('inline gate timeout')
            await new Promise(resolve => setTimeout(resolve, 20))
          }
        }
        output = ''
      } else output = `SVG:${sessionId}|${diagramType}`
    } else if (command.startsWith('echo-md:')) {
      output = command.slice('echo-md:'.length)
    } else if (command.startsWith('mcp-call:')) {
      // 像真实 Agent 一样经本窗口 MCP 调工具，并把结果作为工具卡片回放到时间线
      const rest = command.slice('mcp-call:'.length)
      const name = rest.slice(0, rest.indexOf(':'))
      const args = JSON.parse(rest.slice(rest.indexOf(':') + 1))
      const toolCallId = `mcp-${sessionId}-${++sequence}`
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId, title: name, kind: 'other', status: 'in_progress', rawInput: args } } })
      const rpc = await mcpRequest(sessions.get(sessionId).mcp, 'tools/call', { name, arguments: args })
      const resultText = rpc.result?.content?.[0]?.text ?? JSON.stringify(rpc.error ?? rpc.result)
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId, status: rpc.result?.isError ? 'failed' : 'completed', content: [{ type: 'content', content: { type: 'text', text: resultText } }], rawOutput: rpc.result } } })
      output = `MCP_CALLED:${name}`
    } else if (command === 'tools') {
      const { mcp } = sessions.get(sessionId)
      const catalog = await mcpRequest(mcp, 'tools/list')
      const names = catalog.result.tools.map((tool) => tool.name)
      output = `TOOLS:${sessionId}|${names.join(',')}`
      if (names.includes('montree_codemode')) {
        const signature = await mcpRequest(mcp, 'tools/call', {
          name: 'montree_codemode',
          arguments: { code: "return await describeTool('montree_read')" },
        })
        output += !signature.result.isError && signature.result.content[0].text.includes('montree_read(args:')
          ? '|SIGNATURE_OK'
          : '|SIGNATURE_FAILED'
      }
    } else if (command === 'read') {
      const { mcp, cwd } = sessions.get(sessionId)
      const rpc = await mcpRequest(mcp, 'tools/call', { name: 'montree_read', arguments: { scope: 'viewport' } })
      output = `READ:${sessionId}|${cwd}|${rpc.result?.content?.[0]?.text}`
    } else if (command.startsWith('terminal:')) {
      // ACP terminal/create → wait_for_exit → output（客户端审批拦截时返回错误）
      const spec = JSON.parse(command.slice('terminal:'.length))
      const created = await request('terminal/create', { sessionId, command: spec.command, args: spec.args || [] })
      if (created.__error) {
        output = `TERMINAL:denied|${created.__error.message}`
      } else {
        await request('terminal/wait_for_exit', { sessionId, terminalId: created.terminalId })
        const out = await request('terminal/output', { sessionId, terminalId: created.terminalId })
        await request('terminal/release', { sessionId, terminalId: created.terminalId })
        output = `TERMINAL:ok|${String(out.output || '').trim()}`
      }
    } else if (command === 'plan-interactive') {
      const cwd = sessions.get(sessionId)?.cwd || process.cwd()
      const sep = cwd.includes('\\') ? '\\' : '/'
      const guideFile = `${cwd.replace(/[/\\]+$/, '')}${sep}guide.md`
      const planFile = `${cwd.replace(/[/\\]+$/, '')}${sep}plan-notes.md`
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'plan-tool-1',
            title: '读取核心文档',
            kind: 'read',
            status: 'in_progress',
            locations: [{ path: guideFile, line: 42 }],
          },
        },
      })
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'plan-tool-1',
            status: 'completed',
            locations: [{ path: guideFile, line: 42 }],
            content: [{ type: 'content', content: { type: 'text', text: '已核对 guide.md 第 42 行' } }],
          },
        },
      })
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'plan_update',
            plan: {
              type: 'items',
              planId: 'main-plan',
              _meta: { title: '版本重构实施计划' },
              entries: [
                {
                  content: '核对指南文档',
                  status: 'completed',
                  priority: 'high',
                  _meta: { id: 'step-1', toolCallIds: ['plan-tool-1'] },
                },
                {
                  content: '编译校验失败',
                  status: 'pending',
                  priority: 'high',
                  _meta: { id: 'step-2', status: 'failed', detail: '需要重新执行构建验证' },
                },
                {
                  content: '发布收尾',
                  status: 'pending',
                  priority: 'medium',
                  _meta: { id: 'step-3' },
                },
              ],
            },
          },
        },
      })
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'plan_update',
            plan: {
              type: 'markdown',
              planId: 'md-plan',
              _meta: { title: 'Markdown 实施草案' },
              content: '# 实施草案\n\n- 核对文件\n- 运行端到端验证',
              path: planFile,
            },
          },
        },
      })
      output = 'PLAN_READY'
    } else if (command === 'multi-permission') {
      const p1 = request('session/request_permission', {
        sessionId,
        toolCall: { toolCallId: `mp-a-${sessionId}`, title: '写入 alpha.md' },
        options: [
          { optionId: 'allow-a', name: '允许写入', kind: 'allow_once' },
          { optionId: 'reject-a', name: '拒绝写入', kind: 'reject_once' },
        ],
      })
      const p2 = request('session/request_permission', {
        sessionId,
        toolCall: { toolCallId: `mp-b-${sessionId}`, title: '删除 beta.md' },
        options: [
          { optionId: 'allow-b', name: '允许删除', kind: 'allow_once' },
          { optionId: 'reject-b', name: '拒绝删除', kind: 'reject_once' },
        ],
      })
      const [a1, a2] = await Promise.all([p1, p2])
      output = `MULTI_PERM:${a1.outcome.optionId || a1.outcome.outcome}|${a2.outcome.optionId || a2.outcome.outcome}`
    } else if (command === 'embedded-terminal-live') {
      const created = await request('terminal/create', {
        sessionId,
        command: process.execPath,
        args: ['-e', 'console.log("LIVE_TICK_READY"); setTimeout(() => {}, 30000)'],
      })
      if (created.__error) {
        output = `EMBED_TERM:denied|${created.__error.message}`
      } else {
        const toolCallId = `embed-live-${++sequence}`
        send({
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId,
              title: '运行长驻终端任务',
              kind: 'execute',
              status: 'in_progress',
              content: [{ type: 'terminal', terminalId: created.terminalId }],
            },
          },
        })
        const exited = await request('terminal/wait_for_exit', { sessionId, terminalId: created.terminalId })
        send({
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId,
              status: 'completed',
              content: [{ type: 'terminal', terminalId: created.terminalId }],
            },
          },
        })
        await request('terminal/release', { sessionId, terminalId: created.terminalId })
        output = `EMBED_LIVE_DONE:${exited.signal || exited.exitCode}`
      }
    } else if (command === 'embedded-terminal-done') {
      const created = await request('terminal/create', {
        sessionId,
        command: process.execPath,
        args: ['-e', 'console.log("RELEASED_SNAPSHOT_OK")'],
      })
      if (created.__error) {
        output = `EMBED_DONE:denied|${created.__error.message}`
      } else {
        const toolCallId = `embed-done-${++sequence}`
        send({
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId,
              title: '短命令终端回执',
              kind: 'execute',
              status: 'in_progress',
              content: [{ type: 'terminal', terminalId: created.terminalId }],
            },
          },
        })
        await request('terminal/wait_for_exit', { sessionId, terminalId: created.terminalId })
        send({
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId,
              status: 'completed',
              content: [{ type: 'terminal', terminalId: created.terminalId }],
            },
          },
        })
        await request('terminal/release', { sessionId, terminalId: created.terminalId })
        output = 'EMBED_SNAPSHOT_DONE'
      }
    } else if (command === 'v1-signals') {
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'session_info_update',
            title: '重构后的会话标题',
            updatedAt: new Date().toISOString(),
          },
        },
      })
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'usage_update',
            used: 85000,
            size: 100000,
            cost: { amount: 0.12, currency: 'USD' },
          },
        },
      })
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'subagent_update',
            sessionId: 'sub-session-99',
            title: '代码审计员',
            description: '等待确认接口变更',
            state: { state: 'requires_action' },
          },
        },
      })
      text(sessionId, '第一段输出已到达上限位置。')
      result(id, { stopReason: 'max_tokens' })
      return
    } else if (command === 'shared-scope-and-rich') {
      const card1 = [
        '```gen-ui',
        JSON.stringify({ title: '视角控制', sharedScope: 'view', state: { mode: 'brief' } }),
        JSON.stringify({
          type: 'Segmented',
          props: {
            id: 'mode',
            label: '切换视图',
            options: [
              { value: 'brief', label: '概览视角' },
              { value: 'arch', label: '架构视角' },
            ],
          },
        }),
        '```',
      ].join('\n')
      const card2 = [
        '```gen-ui',
        JSON.stringify({ title: '联动详情', sharedScope: 'view', state: { mode: 'brief' } }),
        JSON.stringify({
          type: 'Callout',
          props: {
            tone: 'info',
            title: '概览说明',
            content: '当前处于概览视角',
          },
          visibleWhen: "mode == 'brief'",
        }),
        JSON.stringify({
          type: 'Callout',
          props: {
            tone: 'success',
            title: '架构深潜详情已联动',
            content: '跨卡片 0ms 状态联动生效',
          },
          visibleWhen: "mode == 'arch'",
        }),
        '```',
      ].join('\n')
      text(sessionId, `先选择视角：\n\n${card1}\n\n下方卡片实时联动：\n\n${card2}`)
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'resource_link',
              uri: 'file:///workspace/spec.md',
              name: 'spec.md',
              title: '架构规范文档',
              description: 'ACP v1 富媒体资源链接',
            },
          },
        },
      })
      output = ''
    } else if (command === 'permission') {
      const answer = await request('session/request_permission', { sessionId, toolCall: { toolCallId: `tool-${sessionId}`, title: `Permission ${sessionId}` }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] })
      output = `PERMISSION:${sessionId}|${answer.outcome.outcome}|${answer.outcome.optionId || ''}`
    } else if (command.startsWith('present-raw-echo:')) {
      const result = JSON.parse(command.slice('present-raw-echo:'.length))
      const toolCallId = `present-${sessionId}-${++sequence}`
      // codex-acp 2.2.2：开始含标题，完成仅在 rawOutput.result 返回 MCP 原始结果。
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId, title: 'mcp.montree.montree_present', kind: 'execute', status: 'in_progress' } } })
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', rawOutput: { result, error: null } } } })
      output = `RAW_ECHO:${sessionId}`
    } else if (command.startsWith('present-echo:')) {
      // 回放一次真实工具结果（由测试经 MCP tools/call 取得）：只做透传，不编造。
      const payload = JSON.parse(command.slice('present-echo:'.length))
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: `present-${sessionId}`, title: 'montree_present', kind: 'other', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: JSON.stringify(payload) } }] } } })
      output = `ECHO:${sessionId}|${payload.id}`
    } else if (command === 'worklog') {
      for (const [toolCallId, title, kind] of [['worklog-a', 'read_text_file', 'read'], ['worklog-b', 'search', 'search']]) {
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId, title, kind, status: 'in_progress' } } })
      }
      const deadline = Date.now() + 30000
      while (process.env.E2E_WORKLOG_GATE && !existsSync(process.env.E2E_WORKLOG_GATE)) {
        if (Date.now() > deadline) throw new Error('worklog gate timeout')
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      for (const toolCallId of ['worklog-a', 'worklog-b']) {
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' } } })
      }
      output = `WORKLOG:${sessionId}|done`
    } else if (command === 'history-tool-pressure') {
      const update = update => send({ method: 'session/update', params: { sessionId, update } })
      for (let i = 0; i < 140; i++) {
        update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '思' } })
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      for (let i = 0; i < 24; i++) {
        update({
          sessionUpdate: i ? 'tool_call_update' : 'tool_call', toolCallId: 'history-tool',
          status: i === 23 ? 'completed' : 'in_progress', title: '检查进度',
          rawOutput: { delta: '测试' + i },
          content: [{ type: 'content', content: { type: 'text', text: '测试' + i } }],
        })
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      output = '工具压力测试完成'
    } else if (command === 'stream-history-pressure') {
      for (let i = 0; i < 817; i++) {
        text(sessionId, String.fromCharCode(0x4e00 + i))
        if (i % 5 === 0) await new Promise(resolve => setTimeout(resolve, 20))
      }
      output = '长历史流式完成'
    } else if (command === 'stream' || command === 'stream-paced') {
      const waitForStream = async suffix => {
        const gate = process.env.E2E_ACP_STREAM_GATE
        const deadline = Date.now() + 30000
        while (gate && !existsSync(gate + suffix)) {
          if (Date.now() > deadline) throw new Error('stream gate timeout: ' + suffix)
          await new Promise(resolve => setTimeout(resolve, 20))
        }
      }
      const parts = ['# 流式报告\n\n首段中文正文。\n\n', '表格如下：\n\n| 甲 | 乙 |\n|---|---|\n| 1 | 2 |\n\n', '```ts\nconst answer = 42\n```\n\n', '公式 $2x+1$ 与 [链接](https://example.com/a)。\n\n', '```mermaid\ngraph TD; A-->B\n```\n\n尾段收束。脚注[^1]\n\n[^1]: 脚注证据内容']
      for (const part of parts) {
        await new Promise((resolve) => setTimeout(resolve, 200))
        text(sessionId, part)
        if (part === parts[0] && process.env.E2E_ACP_STREAM_GATE) {
          // 首段中间态由测试确认后再续流，避免慢 CI 的懒加载吞掉观察窗口。
          if (command === 'stream-paced') {
            await waitForStream('-paced')
            text(sessionId, '逐步显示的正文'.repeat(12))
            await waitForStream('-reduced')
            text(sessionId, '\n\n减少动态效果的正文' + '应当立即完整显示'.repeat(12) + '\n\n')
          }
          await waitForStream('')
        }
      }
      output = `STREAM:${sessionId}|done`
    } else if (command === 'agy-status-flow') {
      const update = value => send({ method: 'session/update', params: { sessionId, update: value } })
      const gate = async suffix => {
        const path = process.env.E2E_ACP_STREAM_GATE
        const deadline = Date.now() + 30000
        while (path && !existsSync(path + suffix)) {
          if (Date.now() > deadline) throw new Error('agy status gate timeout: ' + suffix)
          await new Promise(resolve => setTimeout(resolve, 20))
        }
      }
      // Same ACP payload fields as agy-acp-map: thought chunks and call_mcp_tool rawInput.
      update({ sessionUpdate: 'agent_thought_chunk', messageId: 'msg_thought_agy_1', content: { type: 'text', text: '先梳理登录步骤。' } })
      await gate('-thought')
      update({ sessionUpdate: 'tool_call', toolCallId: 'agy-t1-s2', title: 'Call Mcp Tool', name: 'call_mcp_tool', kind: 'other', status: 'in_progress',
        rawInput: { tool_name: 'montree_present', arguments: JSON.stringify({ kind: 'preset', preset: 'diagram', diagramType: 'sequence', title: '登录过程' }) } })
      await gate('-tool')
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'agy-t1-s2', title: 'Call Mcp Tool', name: 'call_mcp_tool', status: 'completed' })
      await gate('-complete')
      output = 'AGY_STATUS_DONE'
    } else if (command === 'status-flow') {
      // 给状态 UI 一个可观察的等待窗口；思考只来自此真实协议事件。
      await new Promise((resolve) => setTimeout(resolve, 2000))
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先检查当前文档证据。' } } } })
      await new Promise((resolve) => setTimeout(resolve, 1600))
      text(sessionId, '已完成证据核对。')
      output = `STATUS:${sessionId}|done`
    } else if (command === 'rich-check') {
      // 富文本核验单：高亮/上标/脚注/公式/折叠/任务列表/kbd，一次回放，不编造。
      text(sessionId, '高亮 ==标记== 与 ^上标^。\n\n注脚[^7]\n\n[^7]: 注脚正文\n\n行内公式 $E=mc^2$。\n\n<details><summary>点我展开</summary>里面是细节</details>\n\n- [x] 已做\n- [ ] 待做\n\n按 <kbd>Ctrl</kbd>+<kbd>K</kbd>')
      output = `RICH:${sessionId}|done`
    } else if (command === 'details-anchor') {
      // 折叠锚定回归：折叠块在消息末尾，贴底点开展示长内容，summary 不得被跟滚顶走。
      const body = Array.from({ length: 12 }, (_, i) => `展开后的第${i + 1}段详细内容，文字足够多以产生显著的高度变化。`).join('\n\n')
      text(sessionId, `首段引言。\n\n<details><summary>点击展开查看详细分析过程</summary>\n\n${body}\n\n</details>\n\n尾段收束。`)
      output = `ANCHOR:${sessionId}|done`
    } else if (command === 'details-expand') {
      // 展开宽度回归：长历史 + 原生 details 块，展开前后消息列宽不得抖动，且胎内 markdown 已解析。
      const before = Array.from({ length: 30 }, (_, i) => `第${i + 1}段铺垫正文，用于把视口撑满，确保纵向滚动条本就存在。`).join('\n\n')
      const body = Array.from({ length: 12 }, (_, i) => `展开后的第${i + 1}段详细内容，包含足够多的文字以产生显著的高度变化。`).join('\n\n')
      const after = Array.from({ length: 10 }, (_, i) => `尾部第${i + 1}段收束正文。`).join('\n\n')
      text(sessionId, `${before}\n\n<details><summary>点击展开查看详细分析过程</summary>\n\n${body}\n\n</details>\n\n${after}`)
      output = `EXPAND:${sessionId}|done`
    }
    text(sessionId, output)
    result(id, { stopReason: 'end_turn' })
  } else if (method === 'session/cancel') {
    const pending = waiting.get(params.sessionId)
    if (pending != null) { waiting.delete(params.sessionId); result(pending, { stopReason: 'cancelled' }) }
  } else if (method === 'session/set_config_option') {
    if (process.env.E2E_ACP_TRANSLATION_CONFIG_TEST === '1') {
      const options = sessions.get(params.sessionId).configOptions
      const option = options.find(option => option.id === params.configId)
      if (!option?.options.some(item => item.value === params.value)) {
        send({ id, error: { code: -32602, message: 'Unsupported translation config' } })
        return
      }
      option.currentValue = params.value
      if (params.configId === 'language-model' && params.value === 'small') {
        options[1] = { ...options[1], currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'minimal', name: 'Minimal' }] }
      }
      result(id, { configOptions: options })
      return
    }
    result(id, { configOptions: config(params.value) })
  } else if (id != null) {
    send({ id, error: { code: -32601, message: method } })
  }
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  try { void handle(JSON.parse(line)).catch((error) => { process.stderr.write(error.stack + '\n'); process.exitCode = 1 }) }
  catch (error) { process.stderr.write(error.stack + '\n') }
})
