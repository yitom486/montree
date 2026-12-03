import { useEffect } from 'react'
import { resolveMontreeMcpDocumentProfile, type MontreeMcpDocumentProfile } from '../../../contracts/acp'
import { acpApi } from '@/api/acp-api'
import { acpDevLog } from '@/lib/agent/acp-dev-log'
import { collectActiveDocument } from '@/lib/agent/context/collect-turn-context'
import {
  markProposalArgPreview,
  markProposalDevFail,
  markProposalDevLog,
} from '@/lib/agent/context/mark-proposal-dev-log'
import { resolveMontreeSnapshot } from '@/lib/agent/context/virtual-fs-resolver'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import { useActiveDocumentStore } from '@/stores/active-document-store'
import { useAnnotationAgentStore } from '@/stores/annotation-agent-store'
import { useAppSettingsStore } from '@/stores/app-settings-store'
import { useReaderHudUiStore } from '@/stores/acp/reader-hud-store'
import { useWebDocStore } from '@/stores/web-doc-store'

/**
 * 挂在 App 根：应答主进程对 Montree 内存快照的请求。
 * MCP 工具调用与 Agent `fs/read .montree/agent/*` 最终都落在这里。
 */
export function useMontreeSnapshotHost(): void {
  useEffect(() => {
    let lastProfile: MontreeMcpDocumentProfile | null = null
    const syncDocumentProfile = () => {
      const next = resolveMontreeMcpDocumentProfile(collectActiveDocument()?.kind)
      if (next === lastProfile) return
      lastProfile = next
      void acpApi.setMcpDocumentProfile(next)
    }
    syncDocumentProfile()
    const unsubDoc = useActiveDocumentStore.subscribe(syncDocumentProfile)
    const unsubSurface = useAppSettingsStore.subscribe(syncDocumentProfile)
    const unsubWeb = useWebDocStore.subscribe(syncDocumentProfile)
    const unsubLibrary = useReaderHudUiStore.subscribe(syncDocumentProfile)
    return () => {
      unsubDoc()
      unsubSurface()
      unsubWeb()
      unsubLibrary()
    }
  }, [])

  useEffect(() => {
    const inFlight = new Map<number, AbortController>()
    const unsubscribeCancel = acpApi.onSnapshotCancel(({ requestId }) => {
      inFlight.get(requestId)?.abort()
    })
    const unsubscribeRequest = acpApi.onSnapshotRequest((event) => {
      const controller = new AbortController()
      inFlight.set(event.requestId, controller)
      void (async () => {
        const started = performance.now()
        const isMarkProposal =
          event.resource === 'propose-mark' ||
          event.resource === 'propose-note' ||
          event.resource === 'create-note'
        if (isMarkProposal) {
          markProposalDevLog('snapshot:start', {
            resource: event.resource,
            requestId: event.requestId,
            ...markProposalArgPreview(event.args),
          })
        }
        try {
          const content = await resolveMontreeSnapshot(event.resource, event.args, {
            signal: controller.signal,
            onProgress: (update) => {
              if (!controller.signal.aborted) {
                acpApi.reportSnapshotProgress({ requestId: event.requestId, ...update })
              }
            },
          })
          if (controller.signal.aborted) return
          if (isMarkProposal) {
            markProposalDevLog('snapshot:ok', {
              resource: event.resource,
              requestId: event.requestId,
              ms: Math.round(performance.now() - started),
              chars: content.length,
            })
            // codex-acp 仅显示 MCP 工具名，不会在 session/update 回传 result.content。
            // 在快照响应的源头绑定 JSON，回合结束时即可挂到最终 Agent 回复。
            if (!useAnnotationAgentStore.getState().capturing) {
              useAcpUiStore.getState().attachMarkProposalsFromSnapshot(content)
            }
          } else {
            acpDevLog('snapshot served', { resource: event.resource, chars: content.length })
          }
          acpApi.respondSnapshot({ requestId: event.requestId, ok: true, content })
        } catch (error) {
          if (controller.signal.aborted) return
          if (isMarkProposal) {
            markProposalDevFail('snapshot:fail', error, {
              resource: event.resource,
              requestId: event.requestId,
              ms: Math.round(performance.now() - started),
              ...markProposalArgPreview(event.args),
            })
          }
          acpApi.respondSnapshot({
            requestId: event.requestId,
            ok: false,
            message: error instanceof Error ? error.message : '快照生成失败',
          })
        } finally {
          inFlight.delete(event.requestId)
        }
      })()
    })
    return () => {
      unsubscribeCancel()
      unsubscribeRequest()
      for (const controller of inFlight.values()) controller.abort()
      inFlight.clear()
    }
  }, [])
}
