// Deterministic Codex App Server JSON-RPC peer for Playwright Electron E2E.
// No model or external network calls.
const readline = require('node:readline')
const { appendFileSync, existsSync } = require('node:fs')

const logFile = process.env.E2E_CODEX_LOG_FILE?.trim() || ''
function recordIncoming(method, params) {
  if (!logFile || !method) return
  try {
    appendFileSync(logFile, `${JSON.stringify({ method, params: params ?? null })}\n`, 'utf8')
  } catch {}
}

function send(frame) {
  process.stdout.write(`${JSON.stringify(frame)}\n`)
}

function extractLastInputText(input) {
  if (!Array.isArray(input)) return ''
  for (let i = input.length - 1; i >= 0; i -= 1) {
    const block = input[i]
    if (block && typeof block.text === 'string' && block.text.trim()) {
      return block.text.trim()
    }
  }
  return input
    .map((block) => (block && typeof block.text === 'string' ? block.text : ''))
    .join('')
    .trim()
}

function inputHasKeyword(input, keyword) {
  if (!Array.isArray(input)) return false
  return input.some((block) => block && typeof block.text === 'string' && block.text.includes(keyword))
}

let rateLimitCalls = 0
let turnSeq = 0
let activePendingTurn = null

function handle(message) {
  const { id, method, params = {} } = message
  if (typeof method !== 'string') return

  recordIncoming(method, params)

  if (method === 'initialize') {
    send({
      id,
      result: {
        serverInfo: { name: 'codex-app-server', version: '0.173.0-mock' },
      },
    })
    return
  }

  if (method === 'initialized') {
    return
  }

  if (method === 'model/list') {
    send({
      id,
      result: {
        data: [
          {
            model: 'gpt-5.3-codex',
            displayName: 'GPT-5.3 Codex',
            supportedReasoningEfforts: ['low', 'medium', 'high'],
            isDefault: true,
          },
        ],
      },
    })
    return
  }

  if (method === 'account/read') {
    send({
      id,
      result: {
        account: { email: 'e2e@montree.test', planType: 'plus' },
        requiresOpenaiAuth: true,
      },
    })
    return
  }

  if (method === 'account/rateLimits/read') {
    rateLimitCalls += 1
    if (rateLimitCalls === 1) {
      send({
        id,
        result: {
          rateLimits: {
            limitId: 'codex',
            limitName: '5h limit',
            primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1800000000 },
            secondary: { usedPercent: 25, windowDurationMins: 10080, resetsAt: 1800500000 },
          },
        },
      })
    } else {
      send({
        id,
        result: {
          rateLimits: {
            limitId: 'codex',
            limitName: '5h limit',
            primary: { usedPercent: 92, windowDurationMins: 300, resetsAt: 1800000000 },
            secondary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: 1800500000 },
          },
        },
      })
    }
    return
  }

  if (method === 'thread/start') {
    send({
      id,
      result: {
        thread: { id: 'thr-1' },
        model: 'gpt-5.3-codex',
        effort: 'medium',
      },
    })
    return
  }

  if (method === 'turn/start') {
    const threadId = typeof params.threadId === 'string' && params.threadId ? params.threadId : 'thr-1'
    const turnId = `turn-${++turnSeq}`
    const input = params.input

    send({ id, result: { turn: { id: turnId } } })
    send({
      method: 'turn/started',
      params: { threadId, turn: { id: turnId } },
    })

    if (inputHasKeyword(input, 'bg-stream-demo')) {
      activePendingTurn = { threadId, turnId }
      send({
        method: 'item/agentMessage/delta',
        params: {
          threadId,
          delta: '后台任务开始… ',
        },
      })
      const gateFile = process.env.E2E_CODEX_GATE_FILE?.trim() || ''
      const finishTurn = () => {
        send({
          method: 'item/agentMessage/delta',
          params: {
            threadId,
            delta: '后台任务已完成！',
          },
        })
        send({
          method: 'turn/completed',
          params: { threadId, turn: { id: turnId, status: 'completed' } },
        })
        activePendingTurn = null
      }
      if (!gateFile) {
        setTimeout(finishTurn, 300)
        return
      }
      const timer = setInterval(() => {
        if (existsSync(gateFile)) {
          clearInterval(timer)
          finishTurn()
        }
      }, 40)
      return
    }

    if (inputHasKeyword(input, 'steer-demo')) {
      activePendingTurn = { threadId, turnId }
      send({
        method: 'item/started',
        params: {
          threadId,
          item: {
            id: 'sub-1',
            type: 'collabAgentToolCall',
            prompt: '检索章节目录',
            status: 'in_progress',
          },
        },
      })
      send({
        method: 'account/rateLimits/updated',
        params: {
          threadId,
          message: '5 小时配额接近上限',
        },
      })
      send({
        method: 'item/agentMessage/delta',
        params: {
          threadId,
          delta: '正在分析… ',
        },
      })
      return
    }

    const userText = extractLastInputText(input)
    send({
      method: 'item/agentMessage/delta',
      params: {
        threadId,
        delta: `THREAD:${threadId}|ECHO:${userText}`,
      },
    })
    send({
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'completed' } },
    })
    return
  }

  if (method === 'turn/steer') {
    const threadId =
      typeof params.threadId === 'string' && params.threadId
        ? params.threadId
        : (activePendingTurn?.threadId ?? 'thr-1')
    const turnId = activePendingTurn?.turnId ?? `turn-${turnSeq}`
    const steeredText = Array.isArray(params.input)
      ? params.input
          .map((block) => (block && typeof block.text === 'string' ? block.text : ''))
          .join('')
          .trim()
      : ''

    send({ id, result: {} })

    send({
      method: 'item/completed',
      params: {
        threadId,
        item: {
          id: 'sub-1',
          type: 'collabAgentToolCall',
          prompt: '检索章节目录',
          status: 'completed',
        },
      },
    })
    send({
      method: 'item/agentMessage/delta',
      params: {
        threadId,
        delta: `已按引导收敛：${steeredText}`,
      },
    })
    send({
      method: 'thread/tokenUsage/updated',
      params: {
        threadId,
        tokenUsage: {
          modelContextWindow: 200_000,
          last: {
            inputTokens: 1200,
            outputTokens: 300,
            cachedInputTokens: 900,
            totalTokens: 1500,
          },
        },
      },
    })
    send({
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'completed' } },
    })
    activePendingTurn = null
    return
  }

  if (method === 'thread/compact/start') {
    send({ id, result: {} })
    return
  }

  if (method === 'thread/fork') {
    send({
      id,
      result: {
        thread: { id: 'thr-forked' },
        model: 'gpt-5.3-codex',
        effort: 'high',
      },
    })
    return
  }

  if (method === 'thread/turns/list') {
    send({
      id,
      result: {
        data: [{ id: 'turn-1' }],
        nextCursor: null,
      },
    })
    return
  }

  if (method === 'thread/revert') {
    const threadId = typeof params.threadId === 'string' && params.threadId ? params.threadId : 'thr-forked'
    send({
      id,
      result: {
        thread: { id: threadId },
      },
    })
    return
  }

  if (method === 'thread/unsubscribe') {
    send({ id, result: {} })
    return
  }

  if (id !== undefined) {
    send({ id, result: {} })
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  try {
    handle(JSON.parse(trimmed))
  } catch (error) {
    process.stderr.write(`[mock-codex-app-server] parse error: ${String(error)}\n`)
  }
})
