import { afterEach, describe, expect, it, vi } from 'vitest'
import { agent, client, RequestError } from '@agentclientprotocol/sdk'
import type { AcpPermissionOutcome, AcpSessionUpdateEvent } from '@yitom/contracts'
import type { RuntimeDialectCapability } from '@yitom/acp-client/plugin'
import { getRuntimePlugin } from '@yitom/acp-client/plugin'
import { AcpTerminalManager } from '@yitom/acp-client/internal'

vi.mock('electron', () => ({
  app: {
    getVersion: () => '0.4.12',
    getAppPath: () => process.cwd(),
    getPath: () => '/tmp/montree-dialect-test',
  },
  shell: { openExternal: vi.fn() },
}))

import { forgetAcpContext, getAcpContext, runInAcpContext } from './acp-context'
import { getAcpCompactCommand, getAcpState, onAcpSessionUpdate, releaseAcpSession } from './acp-state'
import { registerAcpClientHandlers } from './client-handlers'
import { emitPromptResponseUsage, emitSessionUpdate, handlePermissionRequest, pickAutoApproveOptionId } from './acp-bridges'
import {
  parseSessionConfigOptions,
  resolveDialectConfigOptionWrite,
  updateTrackedModelVariantSelection,
  VIRTUAL_MODEL_EFFORT_CONFIG_ID,
} from './config-options'
import { respondElicitation, setElicitationBridge } from './elicitation'

const livePeers: Array<{ close: () => void }> = []
const createdScopes: ReturnType<typeof getAcpContext>[] = []

function freshScope(id: string) {
  const scope = getAcpContext(id)
  createdScopes.push(scope)
  return scope
}

afterEach(() => {
  while (livePeers.length > 0) {
    try {
      livePeers.pop()?.close()
    } catch {
      // ignore close race
    }
  }
  for (const scope of createdScopes.splice(0)) {
    forgetAcpContext(scope)
  }
})

function setupDialectPeer(
  dialect: RuntimeDialectCapability | null,
  overrides: {
    activeSessionId?: string | null
    onPermission?: Parameters<typeof registerAcpClientHandlers>[1]['onPermission']
    onSessionUpdate?: Parameters<typeof registerAcpClientHandlers>[1]['onSessionUpdate']
  } = {},
) {
  const updates: Array<Record<string, unknown>> = []
  const permissionCalls: Array<{
    sessionId?: string
    params: Record<string, unknown>
    normalized?: unknown
  }> = []

  const appClient = client({ name: 'montree-dialect-test' })
  registerAcpClientHandlers(appClient, {
    getWorkspaceRoot: () => process.cwd(),
    terminals: new AcpTerminalManager(),
    readSnapshot: async () => '',
    dialect,
    getActiveSessionId: () => overrides.activeSessionId ?? 'sess-default',
    onPermission: async (payload) => {
      permissionCalls.push({
        sessionId: payload.sessionId,
        params: payload.params as unknown as Record<string, unknown>,
        normalized: payload.normalized,
      })
      if (overrides.onPermission) return overrides.onPermission(payload)
      return { outcome: 'cancelled' }
    },
    onSessionUpdate: (params) => {
      updates.push(params as unknown as Record<string, unknown>)
      overrides.onSessionUpdate?.(params)
    },
  })

  const appAgent = agent({ name: 'fake-agent' })
  const agentConn = appAgent.connect(appClient)
  livePeers.push(agentConn)
  return { agentConn, updates, permissionCalls }
}

describe('ACP Wave 1 dialect wiring', () => {
  it('routes transformPermissionRequest, encodePermissionReply, extensionRequests and extensionNotifications', async () => {
    const scope = freshScope('dialect-handlers')
    const antigravity = getRuntimePlugin('antigravity-cli')
    const cursor = getRuntimePlugin('cursor-cli')

    // 1. Custom permission transform + custom reply encoding + unknown extension method -> -32601
    const customDialect: RuntimeDialectCapability = {
      ...cursor.dialect,
      extensionElicitationCompleteMethods: ['vendor/elicitation_done'],
      extensionNotifications: {
        ...antigravity.dialect?.extensionNotifications,
      },
      transformPermissionRequest(ctx) {
        return {
          kind: 'permission',
          nonAutoApprovable: true,
          params: {
            ...ctx.params,
            toolCall: { toolCallId: 'tc-1', title: 'Normalized permission title' },
          },
        }
      },
      encodePermissionReply(_params, outcome) {
        return { outcome, vendorEncoded: true }
      },
    }

    await runInAcpContext(scope, async () => {
      const { agentConn, updates, permissionCalls } = setupDialectPeer(customDialect, {
        activeSessionId: 'sess-ext',
        onPermission: async ({ params }) => {
          const first = (params.options as Array<{ optionId?: string }> | undefined)?.[0]?.optionId
          return first
            ? { outcome: 'selected', optionId: first }
            : { outcome: 'cancelled' }
        },
      })

      // Standard request_permission uses transformed params, nonAutoApprovable flag, and custom reply encoder
      const permResp = await agentConn.client.request<Record<string, unknown>, Record<string, unknown>>(
        'session/request_permission',
        {
          sessionId: 'sess-ext',
          toolCall: { toolCallId: 'tc-1', title: 'Raw title' },
          options: [{ optionId: 'opt-allow', name: 'Allow', kind: 'allow_once' }],
        },
      )
      expect(permResp).toEqual({
        outcome: { outcome: 'selected', optionId: 'opt-allow' },
        vendorEncoded: true,
      })
      expect((permissionCalls[0]?.params.toolCall as Record<string, unknown>).title).toBe(
        'Normalized permission title',
      )
      expect(permissionCalls[0]?.normalized).toMatchObject({
        kind: 'permission',
        nonAutoApprovable: true,
      })

      // Extension request: cursor/ask_question delegates via askQuestion with nonAutoApprovable question flag
      const askResp = await agentConn.client.request<Record<string, unknown>, Record<string, unknown>>(
        'cursor/ask_question',
        {
          sessionId: 'sess-ext',
          questions: [
            {
              id: 'q1',
              prompt: 'Pick one',
              options: [
                { id: 'a', label: 'Choice A' },
                { id: 'b', label: 'Choice B' },
              ],
            },
          ],
        },
      )
      expect(askResp).toEqual({
        outcome: {
          outcome: 'answered',
          answers: [{ questionId: 'q1', selectedOptionIds: ['a'] }],
        },
      })
      expect(permissionCalls[1]?.normalized).toEqual({
        kind: 'question',
        nonAutoApprovable: true,
      })

      // Extension request: cursor/create_plan emits plan_proposed via emitUpdate
      const planResp = await agentConn.client.request<Record<string, unknown>, Record<string, unknown>>(
        'cursor/create_plan',
        { plan: '1. Audit background\n2. Wire dialect' },
      )
      expect(planResp).toEqual({ outcome: { outcome: 'accepted' } })
      expect(updates).toContainEqual({
        sessionId: 'sess-ext',
        update: { sessionUpdate: 'plan_proposed', text: '1. Audit background\n2. Wire dialect' },
      })

      // Extension notification: antigravity/session/child_update maps to subagent_update
      await agentConn.client.notify('antigravity/session/child_update', {
        rootSessionId: 'sess-ext',
        childSessionId: 'sub-1',
        type: 'status',
        status: 'running',
        label: 'Researcher',
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(updates.some((u) => {
        const inner = u.update as Record<string, unknown> | undefined
        return inner?.sessionUpdate === 'subagent_update' && inner?.agentId === 'sub-1'
      })).toBe(true)

      // Unknown extension request returns JSON-RPC -32601 Method not found
      await expect(
        agentConn.client.request('cursor/unknown_method', { sessionId: 'sess-ext' }),
      ).rejects.toMatchObject({ code: RequestError.methodNotFound('cursor/unknown_method').code })
    })
  })

  it('supports extension elicit helper and custom elicitation completion methods', async () => {
    const scope = freshScope('dialect-elicit')
    const dialect: RuntimeDialectCapability = {
      extensionElicitationCompleteMethods: ['vendor/elicitation_complete'],
      extensionRequests: {
        'vendor/url_auth': async ({ elicit }) => {
          return await elicit({
            mode: 'url',
            elicitationId: 'elicit-123',
            url: 'https://example.com/auth',
            message: 'Sign in',
          })
        },
        'vendor/form_prompt': async ({ elicit }) => {
          return await elicit({
            mode: 'form',
            message: 'Enter token',
            requestedSchema: {
              type: 'object',
              properties: { token: { type: 'string' } },
              required: ['token'],
            },
          })
        },
      },
    }

    await runInAcpContext(scope, async () => {
      const requestedIds: string[] = []
      setElicitationBridge((ev) => {
        if (ev.kind === 'request') requestedIds.push(ev.request.id)
      })
      const { agentConn } = setupDialectPeer(dialect)

      const urlPromise = agentConn.client.request('vendor/url_auth', { sessionId: 's-url' })
      await new Promise((resolve) => setTimeout(resolve, 15))
      await agentConn.client.notify('vendor/elicitation_complete', { elicitationId: 'elicit-123' })
      await expect(urlPromise).resolves.toEqual({ action: 'accept' })

      const formPromise = agentConn.client.request('vendor/form_prompt', { sessionId: 's-form' })
      await new Promise((resolve) => setTimeout(resolve, 15))
      const formId = requestedIds[1]!
      respondElicitation({ id: formId, response: { action: 'accept', content: { token: 'ok' } } })
      await expect(formPromise).resolves.toEqual({ action: 'accept', content: { token: 'ok' } })
    })
  })

  it('normalizes tool calls, transforms updates (including suppressDefault), and preserves cached token usage', () => {
    const scope = freshScope('dialect-bridges')
    const antigravity = getRuntimePlugin('antigravity-cli')

    runInAcpContext(scope, () => {
      const state = getAcpState(scope)
      state.dialect = {
        ...antigravity.dialect,
        compactCommand: '/compress',
      }
      state.sessionId = 's-bridge'

      const received: AcpSessionUpdateEvent[] = []
      const unsub = onAcpSessionUpdate((ev) => received.push(ev))
      try {
        expect(getAcpCompactCommand()).toBe('/compress')

        // 1. normalizeToolCallUpdate (Antigravity CommandLine/combinedOutput/exit_code -> command/stdout/exitCode)
        emitSessionUpdate({
          sessionId: 's-bridge',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc-cmd',
            status: 'completed',
            rawInput: { CommandLine: 'ls -la', WorkingDirectory: '/repo' },
            rawOutput: { combinedOutput: 'ok\n', exit_code: 0 },
          },
        })
        expect(received[0]?.update).toMatchObject({
          toolCallId: 'tc-cmd',
          rawInput: { command: 'ls -la', cwd: '/repo' },
          rawOutput: { stdout: 'ok\n', exitCode: 0 },
        })

        // 2. transformSessionUpdate: Antigravity quota warning emits provider_notice while preserving default chunk
        emitSessionUpdate({
          sessionId: 's-bridge',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: '⚠ You have exhausted your capacity on this model. Resets in 10m.',
            },
          },
        })
        expect(received.some((e) => e.update.sessionUpdate === 'agent_message_chunk')).toBe(true)
        expect(received.some((e) => e.update.sessionUpdate === 'provider_notice' && e.update.kind === 'quota')).toBe(true)

        // 3. transformSessionUpdate with suppressDefault: true drops original update
        received.length = 0
        state.dialect = {
          transformSessionUpdate({ sessionId, raw }) {
            return {
              suppressDefault: true,
              events: [
                {
                  sessionId,
                  raw,
                  type: 'provider_notice',
                  kind: 'info',
                  message: 'Suppressed raw vendor notice',
                },
              ],
            }
          },
        }
        emitSessionUpdate({
          sessionId: 's-bridge',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'raw hidden' } },
        })
        expect(received).toHaveLength(1)
        expect(received[0]?.update).toEqual({
          sessionUpdate: 'provider_notice',
          kind: 'info',
          message: 'Suppressed raw vendor notice',
        })

        // 4. Restore normal dialect: live stream usage_update establishes real single-call context occupancy & cache (5000/200000),
        // then multi-step cumulative PromptResponse.usage preserves stream used=5000 & cachedReadTokens=3100 (never overwritten by cumulative cache).
        state.dialect = null
        received.length = 0
        emitSessionUpdate({
          sessionId: 's-bridge',
          update: { sessionUpdate: 'usage_update', used: 5000, size: 200000, cachedReadTokens: 3100, cachedWriteTokens: 400 },
        })
        emitPromptResponseUsage('s-bridge', {
          stopReason: 'end_turn',
          usage: {
            total_tokens: 260000,
            input_tokens: 8000,
            output_tokens: 1500,
            cache_read_input_tokens: 240000,
            cache_creation_input_tokens: 6000,
          },
        })
        const last = received.at(-1)
        expect(last?.update).toMatchObject({
          sessionUpdate: 'usage_update',
          used: 5000,
          size: 200000,
          cachedReadTokens: 3100,
          cachedWriteTokens: 400,
          _meta: {
            inputTokens: 8000,
            outputTokens: 1500,
            cachedReadTokens: 3100,
            cachedWriteTokens: 400,
          },
        })

        // 4b. Single-step PromptResponse (total <= used * 1.15) with no stream cache cleanly adopts single-call cache hit.
        received.length = 0
        emitSessionUpdate({
          sessionId: 's-single',
          update: { sessionUpdate: 'usage_update', used: 9500, size: 200000 },
        })
        emitPromptResponseUsage('s-single', {
          stopReason: 'end_turn',
          usage: {
            total_tokens: 9500,
            input_tokens: 8000,
            output_tokens: 1500,
            cache_read_input_tokens: 4200,
            cache_creation_input_tokens: 600,
          },
        })
        expect(received.at(-1)?.update).toMatchObject({
          sessionUpdate: 'usage_update',
          used: 9500,
          size: 200000,
          cachedReadTokens: 4200,
          cachedWriteTokens: 600,
        })
        releaseAcpSession('s-single')

        // 5. Silent auto-compaction: sharp drop in streaming usage_update (519k -> 47.6k) synthesizes compaction_update,
        // and subsequent PromptResponse.usage keeps post-compaction 47.6k and drops cumulative cachedReadTokens (1.16M > 47.6k).
        received.length = 0
        emitSessionUpdate({
          sessionId: 's-bridge',
          update: { sessionUpdate: 'usage_update', used: 519439, size: 1048576 },
        })
        emitSessionUpdate({
          sessionId: 's-bridge',
          update: { sessionUpdate: 'usage_update', used: 47650, size: 1048576 },
        })
        const synthesized = received.find((ev) => ev.update.sessionUpdate === 'compaction_update')
        expect(synthesized?.update).toMatchObject({
          sessionUpdate: 'compaction_update',
          status: 'completed',
        })
        expect(String(synthesized?.update.summaryText)).toContain('519.4k')
        expect(String(synthesized?.update.summaryText)).toContain('47.6k')

        emitPromptResponseUsage('s-bridge', {
          stopReason: 'end_turn',
          usage: { totalTokens: 1290303, inputTokens: 118090, outputTokens: 15030, cachedReadTokens: 1157183 },
        })
        expect(received.at(-1)?.update).toMatchObject({
          sessionUpdate: 'usage_update',
          used: 47650,
          size: 1048576,
          _meta: {
            turnTotalTokens: 1290303,
          },
        })
        expect(received.at(-1)?.update.cachedReadTokens).toBeUndefined()
        expect((received.at(-1)?.update._meta as Record<string, unknown> | undefined)?.cachedReadTokens).toBeUndefined()

        // 5c. Even a streaming context_usage with cumulative cachedReadTokens > used is sanitized out.
        received.length = 0
        emitSessionUpdate({
          sessionId: 's-bridge',
          update: { sessionUpdate: 'context_usage', usedTokens: 45000, maxTokens: 200000, cachedReadTokens: 450000 },
        })
        expect(received.at(-1)?.update).toMatchObject({
          sessionUpdate: 'usage_update',
          used: 45000,
          size: 200000,
        })
        expect(received.at(-1)?.update.cachedReadTokens).toBeUndefined()

        // 5b. Even without prior streaming usage_update, cumulative PromptResponse.usage exceeding known window size
        // must not overwrite context occupancy as a fake >100% fill.
        received.length = 0
        getAcpState().lastContextWindowSizeBySession.set('s-overflow', 200_000)
        emitPromptResponseUsage('s-overflow', {
          stopReason: 'end_turn',
          usage: { totalTokens: 1_250_000, inputTokens: 1_200_000, outputTokens: 50_000 },
        })
        expect(received).toHaveLength(0)
        releaseAcpSession('s-overflow')

        // 6. Legacy agent with NO streaming usage_update falls back to PromptResponse.usage totals.
        received.length = 0
        emitPromptResponseUsage('s-no-stream', {
          stopReason: 'end_turn',
          usage: { input_tokens: 8000, output_tokens: 1500 },
        })
        expect(received.at(-1)?.update).toMatchObject({
          sessionUpdate: 'usage_update',
          used: 9500,
        })
        releaseAcpSession('s-no-stream')

        // 7. provider_notice from Claude Native / OpenCode compaction normalizes into compaction_update,
        // and availableCommands resolves /compact dynamically.
        received.length = 0
        emitSessionUpdate({
          sessionId: 's-bridge',
          update: {
            sessionUpdate: 'provider_notice',
            kind: 'info',
            message: 'Context compaction completed.',
          },
        })
        expect(received.some((ev) => ev.update.sessionUpdate === 'compaction_update' && ev.update.status === 'completed')).toBe(true)

        emitSessionUpdate({
          sessionId: 's-bridge',
          update: {
            sessionUpdate: 'available_commands_update',
            availableCommands: [{ name: 'compact', description: 'Compact context' }],
          },
        })
        expect(getAcpCompactCommand()).toBe('/compact')
      } finally {
        unsub()
        releaseAcpSession('s-bridge')
      }
    })
  })

  it('collapses modelVariantFamilies and resolves family/effort writes back to wire model IDs', () => {
    const scope = freshScope('dialect-variants')
    const antigravity = getRuntimePlugin('antigravity-cli')

    runInAcpContext(scope, () => {
      const sessionId = 's-variant'
      const parsed = parseSessionConfigOptions(
        [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: 'claude-sonnet:medium',
            options: [
              { value: 'claude-sonnet:low', name: 'Claude Sonnet (Low)' },
              { value: 'claude-sonnet:medium', name: 'Claude Sonnet (Medium)' },
              { value: 'claude-sonnet:high', name: 'Claude Sonnet (High)' },
              { value: 'gemini-pro:low', name: 'Gemini Pro (Low)' },
              { value: 'gemini-pro:high', name: 'Gemini Pro (High)' },
            ],
          },
        ],
        { sessionId, dialect: antigravity.dialect },
      )

      expect(parsed).toHaveLength(2)
      expect(parsed[0]).toMatchObject({
        configId: 'model',
        category: 'model',
        currentValue: 'claude-sonnet',
      })
      expect(parsed[0]?.options?.map((o) => o.value)).toEqual(['claude-sonnet', 'gemini-pro'])
      expect(parsed[1]).toMatchObject({
        configId: VIRTUAL_MODEL_EFFORT_CONFIG_ID,
        category: 'thought_level',
        currentValue: 'medium',
      })
      expect(parsed[1]?.options?.map((o) => o.value)).toEqual(['low', 'medium', 'high'])

      // Switch virtual effort -> wire model option with resolved <family>:<level>
      expect(
        resolveDialectConfigOptionWrite(
          { sessionId, configId: VIRTUAL_MODEL_EFFORT_CONFIG_ID, value: 'high' },
          antigravity.dialect,
        ),
      ).toEqual({ configId: 'model', value: 'claude-sonnet:high' })

      // Simulate response omitting configOptions, then switch family keeping best effort
      updateTrackedModelVariantSelection(sessionId, 'model', 'claude-sonnet:high')
      expect(
        resolveDialectConfigOptionWrite(
          { sessionId, configId: 'model', value: 'gemini-pro' },
          antigravity.dialect,
        ),
      ).toEqual({ configId: 'model', value: 'gemini-pro:high' })

      releaseAcpSession(sessionId)
    })
  })

  it('autoApproveAllTools 开启时 handlePermissionRequest 无需审批桥接直接放行（优先 allow_once）', async () => {
    expect(
      pickAutoApproveOptionId([
        { optionId: 'deny', kind: 'reject_once' },
        { optionId: 'always', kind: 'allow_always' },
        { optionId: 'once', kind: 'allow_once' },
      ]),
    ).toBe('once')
    expect(
      pickAutoApproveOptionId([
        { id: 'always-id', kind: 'allow_always' },
        { id: 'deny-id', kind: 'reject_once' },
      ]),
    ).toBe('always-id')

    const scope = getAcpContext('auto-approve-test')
    try {
      await runInAcpContext(scope, async () => {
        const state = getAcpState(scope)
        state.permissionBridge = null
        state.autoApproveAllTools = true
        const outcome = await handlePermissionRequest('sess-auto', {
          toolCall: { title: 'Run shell command' },
          options: [
            { optionId: 'opt-reject', kind: 'reject_once' },
            { optionId: 'opt-allow', kind: 'allow_once' },
          ],
        })
        expect(outcome).toEqual({ outcome: 'selected', optionId: 'opt-allow' })
      })
    } finally {
      forgetAcpContext(scope)
    }
  })
})
