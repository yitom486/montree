import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronUp, Loader2, Wrench, X } from 'lucide-react'
import type { InlineGenUiRenderProps } from '@yitom/chat-ui'
import { DEFAULT_GEN_UI_CATALOG, GenUiCard } from '@yitom/chat-ui/gen-ui'
import { GenUiSource } from '@yitom/genui-react'
import { Button } from '@/components/ui/button'
import { analyzeInlineGenUiHealth, buildGenUiRepairPayload } from '@/lib/agent/gen-ui-repair'
import { useGenUiCanvasStore } from '@/stores/gen-ui-canvas-store'
import { GenUiPersistActions } from './GenUiPersistActions'
import { MONTREE_GEN_UI_HOST_CATALOG } from './montree-gen-ui-catalog'

const KNOWN_MONTREE_GEN_UI_TYPES: ReadonlySet<string> = new Set([
  ...Object.keys(DEFAULT_GEN_UI_CATALOG),
  ...Object.keys(MONTREE_GEN_UI_HOST_CATALOG),
])

/**
 * Montree 内联 ` ```gen-ui ` 流式卡片宿主包装：
 * 1. 透传宿主扩展目录（`Evidence` / `DocPatchPreview`）与头部持久化/宽画布操作；
 * 2. 当卡片在主工作区画布打开时，将 `montree_patch_ui` 等更新实时同步到宽画布；
 * 3. 在闭合且非流式态识别解析失败或局部降级（跳过行 / 未注册组件），提供一键「让 Agent 修复」。
 */
export function MontreeInlineGenUiCard(props: InlineGenUiRenderProps) {
  const { cardId, raw, closed, streaming, patches, threadId = '', prompting, onSubmit } = props
  const [showRaw, setShowRaw] = useState(false)
  const [dismissedDegraded, setDismissedDegraded] = useState(false)
  const [repairing, setRepairing] = useState(false)
  const [repairSent, setRepairSent] = useState(false)

  const isCanvasOpen = useGenUiCanvasStore(
    (s) => s.activeCard?.cardId === cardId && s.activeCard?.threadId === threadId,
  )

  const health = useMemo(
    () =>
      analyzeInlineGenUiHealth({
        cardId,
        raw,
        closed,
        streaming,
        patches,
        knownTypes: KNOWN_MONTREE_GEN_UI_TYPES,
      }),
    [cardId, raw, closed, streaming, patches],
  )

  // 当原始片段或补丁刷新时，允许再次展示降级提示与修复按钮
  const patchCount = patches?.length ?? 0
  useEffect(() => {
    setDismissedDegraded(false)
    setRepairSent(false)
  }, [raw, patchCount])

  // 若本卡已在主工作区宽画布打开，收到 patch / 重新解析结果时实时同步到宽画布
  useEffect(() => {
    if (health.status === 'healthy' || health.status === 'degraded') {
      useGenUiCanvasStore.getState().syncCardResult(cardId, threadId, health.present, onSubmit)
    }
  }, [cardId, threadId, health, onSubmit])

  const triggerRepair = async () => {
    if (!onSubmit || !threadId || prompting || repairing) return
    if (health.status !== 'failed' && health.status !== 'degraded') return
    const payload =
      health.status === 'failed'
        ? buildGenUiRepairPayload({
            mode: 'inline-failed',
            cardId,
            threadId,
            title: health.title,
            diagnostics: health.diagnostics,
            raw,
          })
        : buildGenUiRepairPayload({
            mode: 'inline-degraded',
            cardId,
            threadId,
            title: health.present.title,
            diagnostics: health.diagnostics,
            unknownTypes: health.unknownTypes,
            raw,
          })
    setRepairing(true)
    try {
      await Promise.resolve(onSubmit(payload))
      setRepairSent(true)
    } finally {
      setRepairing(false)
    }
  }

  if (health.status === 'failed') {
    const firstDiagnostics = health.diagnostics.slice(0, 2)
    return (
      <div
        role="status"
        data-testid="gen-ui-inline-error"
        className="space-y-2 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground/90">
            <AlertTriangle className="size-3.5 shrink-0 text-destructive" />
            <span className="truncate">
              暂时无法渲染交互卡片{health.title && health.title !== '交互视图' ? `「${health.title}」` : ''}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {onSubmit && threadId ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={Boolean(prompting) || repairing}
                onClick={() => void triggerRepair()}
                data-testid="gen-ui-repair-button"
                className="h-6 cursor-pointer gap-1 px-2 text-[11px]"
              >
                {repairing ? (
                  <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
                ) : (
                  <Wrench className="size-3" />
                )}
                <span>{repairing ? '发送修复中…' : repairSent ? '已请求修复' : '让 Agent 修复'}</span>
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-expanded={showRaw}
              onClick={() => setShowRaw((prev) => !prev)}
              className="h-6 cursor-pointer gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {showRaw ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
              <span>{showRaw ? '收起片段' : '查看原始片段'}</span>
            </Button>
          </div>
        </div>
        {firstDiagnostics.length > 0 ? (
          <ul className="space-y-0.5 text-[11px] leading-relaxed text-muted-foreground">
            {firstDiagnostics.map((diag, idx) => (
              <li key={`${diag.path}-${idx}`} className="break-words [overflow-wrap:anywhere]">
                <span className="font-mono text-[10px] text-foreground/75">{diag.path}</span>：{diag.message}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[11px] text-muted-foreground">
            未解析出有效组件元素，可一键让 Agent 修正并重新生成。
          </p>
        )}
        {showRaw ? (
          <pre
            data-testid="gen-ui-inline-raw"
            className="max-h-40 overflow-auto rounded-lg border border-border/50 bg-background/80 p-2 font-mono text-[10px] leading-relaxed text-muted-foreground whitespace-pre-wrap break-all"
          >
            {raw.trim() || '（空片段）'}
          </pre>
        ) : null}
      </div>
    )
  }

  const degradedSummary =
    health.status === 'degraded'
      ? [
          health.diagnostics.length > 0 ? `${health.diagnostics.length} 处内容异常` : '',
          health.unknownTypes.length > 0 ? `未注册组件 ${health.unknownTypes.join(' / ')}` : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : ''

  return (
    <div className="min-w-0 space-y-1.5">
      <GenUiSource cardId={cardId} raw={raw} closed={closed} patches={patches} autoRepair>
        {(present) => (
          <GenUiCard
            result={present}
            threadId={threadId}
            streaming={!closed && streaming}
            prompting={prompting}
            onSubmit={onSubmit}
            chrome={present.chrome ?? 'minimal'}
            strictComputed
            zoomable={false}
            catalog={MONTREE_GEN_UI_HOST_CATALOG}
            renderHeaderActions={!closed && streaming ? undefined : ({ result, state }) => (
              <GenUiPersistActions
                result={result}
                state={state}
                isCanvasOpen={isCanvasOpen}
                onOpenInCanvas={() =>
                  useGenUiCanvasStore.getState().toggleCard({ cardId: result.id, threadId, result, onSubmit })
                }
              />
            )}
          />
        )}
      </GenUiSource>
      {health.status === 'degraded' && !dismissedDegraded ? (
        <div
          role="status"
          data-testid="gen-ui-inline-degraded"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/8 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle className="size-3 shrink-0" />
            <span className="truncate">部分片段解析异常（{degradedSummary}）</span>
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {onSubmit && threadId ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={Boolean(prompting) || repairing}
                onClick={() => void triggerRepair()}
                data-testid="gen-ui-repair-button"
                className="h-6 cursor-pointer gap-1 border-amber-500/40 bg-background/60 px-2 text-[10.5px] text-foreground hover:bg-background"
              >
                {repairing ? (
                  <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
                ) : (
                  <Wrench className="size-3" />
                )}
                <span>{repairing ? '发送修复中…' : repairSent ? '已请求修复' : '让 Agent 修复'}</span>
              </Button>
            ) : null}
            <button
              type="button"
              aria-label="忽略异常提示"
              onClick={() => setDismissedDegraded(true)}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-current/70 hover:bg-amber-500/15 hover:text-current"
            >
              <X className="size-3" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
