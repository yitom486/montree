import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { transformFoliateRendererSource } from './foliate-paginator-guard'

const FOLIATE_DIR = resolve(process.cwd(), 'third-party/foliate-js')

describe('foliate-paginator-guard Vite transform', () => {
  it('injects theme-aware scrollbar rules and retains all null guards on paginator.js', () => {
    const id = resolve(FOLIATE_DIR, 'paginator.js')
    const source = readFileSync(id, 'utf8')
    const patched = transformFoliateRendererSource(source, id)

    expect(patched).not.toBeNull()
    expect(patched).toContain('if (!el?.style) return')
    expect(patched).toContain('if (!this.#view || !this.#view.document?.documentElement) return')
    expect(patched).toContain('if (!doc?.documentElement || !doc?.body) return')
    expect(patched).toContain('requestAnimationFrame(() => this.render())')
    expect(patched).toContain('#container::-webkit-scrollbar')
    expect(patched).toContain('--montree-foliate-scrollbar-thumb')
    expect(patched).toContain('--montree-foliate-scrollbar-thumb-hover')

    const injectedStart = patched!.indexOf('#container::-webkit-scrollbar')
    const injectedSlice = patched!.slice(injectedStart, injectedStart + 600)
    expect(injectedSlice).not.toContain('!important')
  })

  it('injects theme-aware scrollbar rules on fixed-layout.js', () => {
    const id = resolve(FOLIATE_DIR, 'fixed-layout.js')
    const source = readFileSync(id, 'utf8')
    const patched = transformFoliateRendererSource(source, id)

    expect(patched).not.toBeNull()
    expect(patched).toContain(':host::-webkit-scrollbar')
    expect(patched).toContain('--montree-foliate-scrollbar-thumb')
    expect(patched).toContain('--montree-foliate-scrollbar-thumb-hover')
  })

  it('returns null for unrelated modules and throws if style anchor is missing', () => {
    expect(transformFoliateRendererSource('export const x = 1', '/app/src/index.ts')).toBeNull()
    expect(() => transformFoliateRendererSource('export const x = 1', '/foliate-js/paginator.js')).toThrow(
      /missing <\/style> anchor/,
    )
    expect(() => transformFoliateRendererSource('export const x = 1', '/foliate-js/fixed-layout.js')).toThrow(
      /missing sheet\.replaceSync anchor/,
    )
  })
})
