import { ArrowRight, Layers } from 'lucide-react'
import type { AcpChatMessage } from '@/stores/acp-chat-types'

interface MessageStepsBlockProps {
  steps: NonNullable<AcpChatMessage['steps']>
}

/** Montree 阅读器分步经纬流转卡（带正文章句锚点高亮定位）。 */
export function MessageStepsBlock({ steps }: MessageStepsBlockProps) {
  if (steps.length === 0) return null

  return (
    <div className="mt-3 space-y-2 border-t border-border/40 pt-2 font-serif">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
        <Layers className="size-3.5 text-primary" />
        <span>交互经纬流转</span>
      </div>
      <div className="space-y-1.5">
        {steps.map((step) => (
          <div
            key={step.num}
            className="flex items-start justify-between gap-2 rounded-xl border border-border/50 bg-muted/30 p-2.5 transition-all hover:border-border"
          >
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-1.5">
                <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-primary/10 font-serif text-[10px] font-bold text-primary">
                  {step.num}
                </span>
                <span className="truncate text-xs font-medium text-foreground">
                  {step.title}
                </span>
              </div>
              <p className="pl-5 text-[11px] leading-normal text-muted-foreground">
                {step.desc}
              </p>
            </div>

            {step.anchorId ? (
              <button
                type="button"
                onClick={() => {
                  try {
                    const escaped = CSS.escape(step.anchorId!)
                    const el = document.querySelector(`[data-anchor="${escaped}"]`)
                    if (el) {
                      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
                      el.classList.add('animate-anchor-glow')
                      setTimeout(() => el.classList.remove('animate-anchor-glow'), 2500)
                    }
                  } catch {
                    // ignore selector escape error
                  }
                }}
                className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-primary/20 bg-primary/10 px-2 py-1 text-[10px] text-primary transition-all hover:bg-primary hover:text-primary-foreground"
                title="在正文中对照此段章句"
              >
                <span>对应章句</span>
                <ArrowRight className="size-2.5" />
              </button>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  )
}
