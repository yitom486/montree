import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useReaderNavTitles } from '@/stores/reader-navigation-store'

interface ReaderFooterNavProps {
  ready?: boolean
  onPrevious?: () => void
  onNext?: () => void
}

export function ReaderFooterNav({
  ready = true,
  onPrevious,
  onNext,
}: ReaderFooterNavProps) {
  const {
    currentTitle,
    previousTitle,
    nextTitle,
    previousDisabled,
    nextDisabled,
  } = useReaderNavTitles()

  return (
    <footer className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 border-t border-border/60 bg-sidebar/80 px-3 py-1.5">
      <Button
        variant="ghost"
        size="sm"
        className="h-auto min-h-8 justify-start gap-1 px-2 py-1 text-left"
        title={previousTitle ? `上一单元：${previousTitle}` : '上一单元'}
        disabled={!ready || previousDisabled}
        onClick={onPrevious}
      >
        <ChevronLeft className="size-4 shrink-0" />
        <span className="min-w-0">
          <span className="sr-only">上一单元</span>
          <span className="block truncate text-xs">{previousTitle}</span>
        </span>
      </Button>

      <div
        className="px-2 text-center"
        title={currentTitle ? `当前单元：${currentTitle}` : '当前单元'}
      >
        <span className="sr-only">当前单元</span>
        <span className="block max-w-44 truncate text-xs font-medium">{currentTitle}</span>
      </div>

      <Button
        variant="ghost"
        size="sm"
        className="h-auto min-h-8 justify-end gap-1 px-2 py-1 text-right"
        title={nextTitle ? `下一单元：${nextTitle}` : '下一单元'}
        disabled={!ready || nextDisabled}
        onClick={onNext}
      >
        <span className="min-w-0">
          <span className="sr-only">下一单元</span>
          <span className="block truncate text-xs">{nextTitle}</span>
        </span>
        <ChevronRight className="size-4 shrink-0" />
      </Button>
    </footer>
  )
}
