import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { AppErrorBoundary } from '@/components/shared/AppErrorBoundary'
import { QueryProvider } from '@/providers/QueryProvider'
import { ThemeProvider } from '@/providers/ThemeProvider'
import 'streamdown/styles.css'
import './styles/globals.css'

const ResourceBrowserApp = lazy(() => import('@/components/resource-browser/ResourceBrowserApp'))

function resolveResourceBrowserSlotId(): string | null {
  if (typeof window === 'undefined') return null
  const params = new URLSearchParams(window.location.search)
  if (params.get('montreeMode') !== 'resource-browser') return null
  const slotId = params.get('slotId')?.trim()
  return slotId || null
}

const resourceBrowserSlotId = resolveResourceBrowserSlotId()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <QueryProvider>
        <ThemeProvider>
          {resourceBrowserSlotId ? (
            <Suspense
              fallback={
                <div className="flex h-screen w-screen items-center justify-center bg-background text-xs text-muted-foreground">
                  正在初始化外部资源浏览环境…
                </div>
              }
            >
              <ResourceBrowserApp slotId={resourceBrowserSlotId} />
            </Suspense>
          ) : (
            <App />
          )}
        </ThemeProvider>
      </QueryProvider>
    </AppErrorBoundary>
  </StrictMode>,
)
