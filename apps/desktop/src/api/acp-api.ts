import type { AppError } from '@montree/contracts'
import { err, ok, type Result } from '@montree/contracts'
import type { ElectronAPI } from '@montree/contracts'
import type {
  AcpAgentQuotaView,
  AcpAvailableCommandItem,
  AcpDisconnectRuntimePayload,
  AcpForkMode,
  AcpForkSessionResult,
  AcpLiveRuntimeSnapshot,
  AcpRecoverPresentOutputItem,
  AcpRecoveredPresentOutput,
  AcpReplaySessionEventsPayload,
  AcpReplaySessionEventsResult,
  AcpRuntimeDiscoverySnapshot,
  AcpSessionModesState,
  AcpSessionPage,
  AcpSnapshotCancelEvent,
  AcpSnapshotProgressPayload,
  AcpSteeringMode,
  AcpTerminalOutputSnapshot,
  AcpV1Capabilities,
  MontreeMcpCodeMode,
  MontreeMcpDocumentProfile,
} from '../../contracts/acp'
import type { AcpSnapshotRequestEvent, AcpSnapshotResponsePayload } from '@montree/contracts'
import type {
  AcpAuthPreflightPayload,
  AcpAuthPreflightResult,
  AcpAuthenticatePayload,
  AcpCancelPayload,
  AcpConnectPayload,
  AcpConnectResult,
  AcpLoadSessionPayload,
  AcpPermissionRequestEvent,
  AcpPermissionResponsePayload,
  AcpPromptPayload,
  AcpPromptResult,
  AcpRuntimeInfo,
  AcpSessionNewPayload,
  AcpSessionNewResult,
  AcpSessionUpdateEvent,
  AcpSetConfigOptionPayload,
  AcpSetConfigOptionResult,
  AcpProviderSavePayload,
  AcpProviderStatus,
  AcpProxySettings,
  AcpStatusChangedEvent,
  AgyCliStatus,
} from '@yitom/contracts'

function requireElectronAPI(): Result<ElectronAPI, AppError> {
  if (!window.electronAPI) {
    return err({
      code: 'API_UNAVAILABLE',
      message: 'Electron API 不可用，请重启应用后重试',
    })
  }
  return ok(window.electronAPI)
}

/** Local extension until @yitom/contracts exposes session-level code mode. */
export type AcpConnectPayloadWithCodeMode = AcpConnectPayload & {
  codeMode?: boolean
  mcpCodeMode?: MontreeMcpCodeMode
  generativeUiEnabled?: boolean
  antigravityTrustMontreeMcp?: boolean
  autoApproveAllTools?: boolean
}
export type AcpConnectResultWithCodeMode = AcpConnectResult & {
  runtimeCommand?: string
  codeModeSupported?: boolean
  logoutSupported?: boolean
  listSessionsSupported?: boolean
  deleteSessionSupported?: boolean
  setSessionTitleSupported?: boolean
  archiveSessionSupported?: boolean
  steeringMode?: AcpSteeringMode
  compactionSupported?: boolean
  compactionInstructionsSupported?: boolean
  forkMode?: AcpForkMode
  rewindSupported?: boolean
  quotaSupported?: boolean
  modes?: AcpSessionModesState
  availableCommands?: AcpAvailableCommandItem[]
}

/** preload 未热更新时，旧 electronAPI 缺少 ACP 方法；避免 TypeError 炸整页 */
function hasAcpBridge(api: ElectronAPI): boolean {
  return (
    typeof api.onAcpPermissionRequest === 'function' &&
    typeof api.onAcpSessionUpdate === 'function' &&
    typeof api.onAcpStatusChanged === 'function' &&
    typeof api.acpConnect === 'function'
  )
}

function requireAcpBridge(): Result<ElectronAPI, AppError> {
  const api = requireElectronAPI()
  if (!api.ok) return api
  if (!hasAcpBridge(api.value)) {
    return err({
      code: 'API_UNAVAILABLE',
      message: 'ACP 桥接未就绪（请完全重启 bun run dev，勿仅刷新页面）',
    })
  }
  return api
}

export const acpApi = {
  async listRuntimes(): Promise<Result<AcpRuntimeInfo[], AppError>> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    return api.value.listAcpRuntimes()
  },

  async authPreflight(
    payload?: AcpAuthPreflightPayload,
  ): Promise<Result<AcpAuthPreflightResult, AppError>> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    if (typeof api.value.acpAuthPreflight !== 'function') {
      return err({
        code: 'API_UNAVAILABLE',
        message: 'ACP auth preflight 未就绪（请完全重启 bun run dev）',
      })
    }
    return api.value.acpAuthPreflight(payload)
  },

  async connect(payload: AcpConnectPayloadWithCodeMode): Promise<Result<AcpConnectResultWithCodeMode, AppError>> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    return api.value.acpConnect(payload) as Promise<Result<AcpConnectResultWithCodeMode, AppError>>
  },

  async authenticate(
    payload: AcpAuthenticatePayload & { runtimeId?: string },
  ): Promise<Result<Extract<AcpConnectResultWithCodeMode, { phase: 'ready' }>, AppError>> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    if (typeof api.value.acpAuthenticate !== 'function') {
      return err({
        code: 'API_UNAVAILABLE',
        message: 'ACP authenticate 未就绪（请完全重启 bun run dev）',
      })
    }
    return api.value.acpAuthenticate(payload) as Promise<
      Result<Extract<AcpConnectResultWithCodeMode, { phase: 'ready' }>, AppError>
    >
  },

  async loadSession(payload: AcpLoadSessionPayload & { runtimeId?: string }): Promise<Result<AcpSessionNewResult, AppError>> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    if (typeof api.value.acpLoadSession !== 'function') {
      return err({
        code: 'API_UNAVAILABLE',
        message: 'ACP loadSession 未就绪（请完全重启 bun run dev）',
      })
    }
    return api.value.acpLoadSession(payload)
  },

  async disconnect(payload?: AcpDisconnectRuntimePayload): Promise<Result<void, AppError>> {
    if (
      payload &&
      typeof window !== 'undefined' &&
      typeof window.montreeAcpV1?.disconnectRuntime === 'function'
    ) {
      return window.montreeAcpV1.disconnectRuntime(payload)
    }
    const api = requireAcpBridge()
    if (!api.ok) return api
    return api.value.acpDisconnect()
  },

  async sessionNew(payload: AcpSessionNewPayload & { runtimeId?: string }): Promise<Result<AcpSessionNewResult, AppError>> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    return api.value.acpSessionNew(payload)
  },

  async prompt(
    payload: AcpPromptPayload & { runtimeId?: string },
  ): Promise<Result<AcpPromptResult, AppError>> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    return api.value.acpPrompt(payload)
  },

  async cancel(payload: AcpCancelPayload & { runtimeId?: string }): Promise<Result<void, AppError>> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    return api.value.acpCancel(payload)
  },

  async setConfigOption(
    payload: AcpSetConfigOptionPayload & { runtimeId?: string },
  ): Promise<Result<AcpSetConfigOptionResult, AppError>> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    return api.value.acpSetConfigOption(payload)
  },

  async getProvider(): Promise<Result<AcpProviderStatus, AppError>> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    if (typeof api.value.getAcpProvider !== 'function') {
      return err({
        code: 'API_UNAVAILABLE',
        message: '自定义 API 配置接口未就绪（请完全重启 bun run dev）',
      })
    }
    return api.value.getAcpProvider()
  },

  async saveProvider(
    payload: AcpProviderSavePayload,
  ): Promise<Result<AcpProviderStatus, AppError>> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    if (typeof api.value.saveAcpProvider !== 'function') {
      return err({
        code: 'API_UNAVAILABLE',
        message: '自定义 API 配置接口未就绪（请完全重启 bun run dev）',
      })
    }
    return api.value.saveAcpProvider(payload)
  },

  async clearProvider(): Promise<Result<void, AppError>> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    if (typeof api.value.clearAcpProvider !== 'function') {
      return err({
        code: 'API_UNAVAILABLE',
        message: '自定义 API 配置接口未就绪（请完全重启 bun run dev）',
      })
    }
    return api.value.clearAcpProvider()
  },

  async getProxySettings(): Promise<Result<AcpProxySettings, AppError>> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    if (typeof api.value.getAcpProxySettings !== 'function') {
      return err({
        code: 'API_UNAVAILABLE',
        message: 'ACP 代理设置接口未就绪（请完全重启 bun run dev）',
      })
    }
    return api.value.getAcpProxySettings()
  },

  async saveProxySettings(
    payload: AcpProxySettings,
  ): Promise<Result<AcpProxySettings, AppError>> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    if (typeof api.value.saveAcpProxySettings !== 'function') {
      return err({
        code: 'API_UNAVAILABLE',
        message: 'ACP 代理设置接口未就绪（请完全重启 bun run dev）',
      })
    }
    return api.value.saveAcpProxySettings(payload)
  },

  respondPermission(payload: AcpPermissionResponsePayload): Result<void, AppError> {
    const api = requireAcpBridge()
    if (!api.ok) return api
    api.value.acpRespondPermission(payload)
    return ok(undefined)
  },

  onSessionUpdate(callback: (event: AcpSessionUpdateEvent & { runtimeId?: string; seq?: number }) => void): () => void {
    const api = requireAcpBridge()
    if (!api.ok) return () => undefined
    return api.value.onAcpSessionUpdate(callback as (event: AcpSessionUpdateEvent) => void)
  },

  onStatusChanged(callback: (event: AcpStatusChangedEvent) => void): () => void {
    const api = requireAcpBridge()
    if (!api.ok) return () => undefined
    return api.value.onAcpStatusChanged(callback)
  },

  onPermissionRequest(
    callback: (event: AcpPermissionRequestEvent & { runtimeId?: string; summary?: string }) => void,
  ): () => void {
    const api = requireAcpBridge()
    if (!api.ok) return () => undefined
    return api.value.onAcpPermissionRequest(callback)
  },

  onSnapshotRequest(callback: (event: AcpSnapshotRequestEvent) => void): () => void {
    const api = requireAcpBridge()
    if (!api.ok || typeof api.value.onAcpSnapshotRequest !== 'function') return () => undefined
    return api.value.onAcpSnapshotRequest(callback)
  },

  respondSnapshot(payload: AcpSnapshotResponsePayload): void {
    const api = requireAcpBridge()
    if (!api.ok || typeof api.value.acpRespondSnapshot !== 'function') return
    api.value.acpRespondSnapshot(payload)
  },

  async probeAgyCli(): Promise<Result<AgyCliStatus, AppError>> {
    const api = requireElectronAPI()
    if (!api.ok) return api
    if (typeof api.value.probeAgyCli !== 'function') {
      return err({
        code: 'API_UNAVAILABLE',
        message: 'Antigravity CLI 探测接口未就绪（请完全重启应用）',
      })
    }
    return api.value.probeAgyCli()
  },

  async installAgyCli(): Promise<Result<AgyCliStatus, AppError>> {
    const api = requireElectronAPI()
    if (!api.ok) return api
    if (typeof api.value.installAgyCli !== 'function') {
      return err({
        code: 'API_UNAVAILABLE',
        message: 'Antigravity CLI 安装接口未就绪（请完全重启应用）',
      })
    }
    return api.value.installAgyCli()
  },

  async discoverRuntimes(): Promise<Result<AcpRuntimeDiscoverySnapshot, AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.discoverRuntimes !== 'function') {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP 运行时探测接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.discoverRuntimes()
  },

  async getV1Capabilities(payload?: { runtimeId?: string }): Promise<Result<AcpV1Capabilities, AppError>> {
    if (typeof window === 'undefined' || !window.montreeAcpV1) {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP v1 能力桥接未就绪，请重启应用' })
    }
    return window.montreeAcpV1.getCapabilities(payload)
  },

  async getRuntimeStates(): Promise<Result<AcpLiveRuntimeSnapshot[], AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.getRuntimeStates !== 'function') {
      return ok([])
    }
    return window.montreeAcpV1.getRuntimeStates()
  },

  async replaySessionEvents(payload: AcpReplaySessionEventsPayload): Promise<Result<AcpReplaySessionEventsResult, AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.replaySessionEvents !== 'function') {
      return ok({
        runtimeId: payload.runtimeId,
        sessionId: payload.sessionId,
        events: [],
        lastSeq: payload.sinceSeq ?? 0,
        truncated: false,
        runState: 'idle',
      })
    }
    return window.montreeAcpV1.replaySessionEvents(payload)
  },

  async disconnectRuntime(payload?: AcpDisconnectRuntimePayload): Promise<Result<void, AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.disconnectRuntime !== 'function') {
      return acpApi.disconnect()
    }
    return window.montreeAcpV1.disconnectRuntime(payload)
  },

  async setActiveRuntime(runtimeId: string): Promise<Result<void, AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.setActiveRuntime !== 'function') {
      return ok(undefined)
    }
    return window.montreeAcpV1.setActiveRuntime(runtimeId)
  },

  async logout(payload?: { runtimeId?: string }): Promise<Result<void, AppError>> {
    if (typeof window === 'undefined' || !window.montreeAcpV1) {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP logout 接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.logout(payload)
  },

  async setSessionMode(payload: { runtimeId?: string; sessionId: string; modeId: string }): Promise<Result<void, AppError>> {
    if (typeof window === 'undefined' || !window.montreeAcpV1) {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP set_mode 接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.setSessionMode(payload)
  },

  async listSessions(payload?: { runtimeId?: string; cwd?: string; cursor?: string; archived?: boolean }): Promise<Result<AcpSessionPage, AppError>> {
    if (typeof window === 'undefined' || !window.montreeAcpV1) {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP session/list 接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.listSessions(payload)
  },

  async deleteSession(payload: { runtimeId?: string; sessionId: string }): Promise<Result<void, AppError>> {
    if (typeof window === 'undefined' || !window.montreeAcpV1) {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP session/delete 接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.deleteSession(payload)
  },

  async setSessionTitle(payload: { runtimeId?: string; sessionId: string; title: string }): Promise<Result<{ title: string }, AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.setSessionTitle !== 'function') {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP session/set_title 接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.setSessionTitle(payload)
  },

  async archiveSession(payload: { runtimeId?: string; sessionId: string }): Promise<Result<void, AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.archiveSession !== 'function') {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP session/archive 接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.archiveSession(payload)
  },

  async unarchiveSession(payload: { runtimeId?: string; sessionId: string }): Promise<Result<void, AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.unarchiveSession !== 'function') {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP session/unarchive 接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.unarchiveSession(payload)
  },

  async steerSession(payload: { runtimeId?: string; sessionId: string; prompt: AcpPromptPayload['prompt'] }): Promise<Result<void, AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.steerSession !== 'function') {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP session/steer 接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.steerSession(payload)
  },

  async compactSession(payload: { runtimeId?: string; sessionId: string; instructions?: string }): Promise<Result<void, AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.compactSession !== 'function') {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP session/compact 接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.compactSession(payload)
  },

  async forkSession(payload: {
    runtimeId?: string
    sessionId: string
    cwd?: string
    upToMessageId?: string
    lastTurnId?: string
    beforeTurnId?: string
  }): Promise<Result<AcpForkSessionResult, AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.forkSession !== 'function') {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP session/fork 接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.forkSession(payload)
  },

  async rewindSession(payload: {
    runtimeId?: string
    sessionId: string
    numTurns?: number
    userMessageId?: string
    checkpointId?: string
    beforeTurnId?: string
    dryRun?: boolean
  }): Promise<Result<void, AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.rewindSession !== 'function') {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP session/rewind 接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.rewindSession(payload)
  },

  async getQuota(payload?: { sessionId?: string; runtimeId?: string; force?: boolean }): Promise<Result<AcpAgentQuotaView | null, AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.getQuota !== 'function') {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP 配额查询接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.getQuota(payload)
  },

  async setAntigravityMcpWriteTrust(enabled: boolean): Promise<Result<void, AppError>> {
    if (typeof window === 'undefined' || !window.montreeAcpV1?.setAntigravityMcpWriteTrust) {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP MCP 审批设置接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.setAntigravityMcpWriteTrust(enabled)
  },

  async setAutoApproveAllTools(enabled: boolean): Promise<Result<void, AppError>> {
    if (typeof window === 'undefined' || !window.montreeAcpV1?.setAutoApproveAllTools) {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP 全自动审批接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.setAutoApproveAllTools(enabled)
  },

  async setMcpCodeMode(mode: MontreeMcpCodeMode): Promise<Result<{ notified: number }, AppError>> {
    if (typeof window === 'undefined' || !window.montreeAcpV1?.setMcpCodeMode) {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP Code Mode 热切换接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.setMcpCodeMode(mode)
  },

  async setMcpDocumentProfile(profile: MontreeMcpDocumentProfile): Promise<Result<{ notified: number }, AppError>> {
    if (typeof window === 'undefined' || !window.montreeAcpV1?.setMcpDocumentProfile) {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP 文档档位同步接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.setMcpDocumentProfile(profile)
  },

  async setGenerativeUiEnabled(enabled: boolean): Promise<Result<{ notified: number }, AppError>> {
    if (typeof window === 'undefined' || !window.montreeAcpV1?.setGenerativeUiEnabled) {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP 生成式 UI 开关接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.setGenerativeUiEnabled(enabled)
  },

  async recoverPresentOutputs(
    items: AcpRecoverPresentOutputItem[],
  ): Promise<Result<AcpRecoveredPresentOutput[], AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.recoverPresentOutputs !== 'function') {
      return ok([])
    }
    return window.montreeAcpV1.recoverPresentOutputs(items)
  },

  async readTerminalOutput(payload: {
    terminalId: string
    runtimeId?: string
  }): Promise<Result<AcpTerminalOutputSnapshot, AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.readTerminalOutput !== 'function') {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP 终端输出接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.readTerminalOutput(payload)
  },

  async killTerminal(payload: {
    terminalId: string
    runtimeId?: string
  }): Promise<Result<void, AppError>> {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.killTerminal !== 'function') {
      return err({ code: 'API_UNAVAILABLE', message: 'ACP 终端终止接口未就绪，请重启应用' })
    }
    return window.montreeAcpV1.killTerminal(payload)
  },

  onSnapshotCancel(callback: (event: AcpSnapshotCancelEvent) => void): () => void {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.onSnapshotCancel !== 'function') {
      return () => undefined
    }
    return window.montreeAcpV1.onSnapshotCancel(callback)
  },

  reportSnapshotProgress(payload: AcpSnapshotProgressPayload): void {
    if (typeof window === 'undefined' || typeof window.montreeAcpV1?.reportSnapshotProgress !== 'function') {
      return
    }
    window.montreeAcpV1.reportSnapshotProgress(payload)
  },
}
