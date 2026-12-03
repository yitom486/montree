/**
 * LPT（Longest Processing Time）Playwright E2E 均衡分片器与执行器。
 *
 * 按历史实测耗时把 spec 分配到 N 个并行 shard，避免按字母顺序分片时
 * `agent-*` 重型用例扎堆或长尾分片拖慢整条 CI 流水线。
 *
 * Usage:
 *   bun run scripts/e2e-shard.ts --summary --total 6
 *   bun run scripts/e2e-shard.ts --shard 1/6
 *   bun run scripts/e2e-shard.ts --shard 1/6 --run [-- ...playwrightArgs]
 */
import { spawnSync } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 来自 GitHub Actions master Run 47031400896 的实测 Linux E2E 单文件耗时（秒） */
export const SPEC_DURATION_HINTS_SEC: Readonly<Record<string, number>> = {
  'apps/desktop/e2e/agent-generative-ui.spec.ts': 66.4,
  'apps/desktop/e2e/annotations-react-docs.spec.ts': 42.9,
  'apps/desktop/e2e/agent-tool-timeline.spec.ts': 33.9,
  'apps/desktop/e2e/agent-streamdown.spec.ts': 32.5,
  'apps/desktop/e2e/web-doc-smoke.spec.ts': 30.7,
  'apps/desktop/e2e/agent-rich-result.spec.ts': 29.5,
  'apps/desktop/e2e/reader-translation.spec.ts': 26.9,
  'apps/desktop/e2e/typst-editor.spec.ts': 23.5,
  'apps/desktop/e2e/markdown-live-preview.spec.ts': 18.6,
  'apps/desktop/e2e/document-tools.spec.ts': 18.4,
  'apps/desktop/e2e/markdown-preview-cards.spec.ts': 15.4,
  'apps/desktop/e2e/reader-foliate-marks.spec.ts': 15.3,
  'apps/desktop/e2e/agent-window-isolation.spec.ts': 14.2,
  'apps/desktop/e2e/window-width-stability.spec.ts': 13.3,
  'apps/desktop/e2e/agent-panel.spec.ts': 13.0,
  'apps/desktop/e2e/ppt-tools-integration.spec.ts': 12.4,
  'apps/desktop/e2e/ppt-advanced-tools.spec.ts': 11.1,
  'apps/desktop/e2e/workspace-render-isolation.spec.ts': 10.8,
  'apps/desktop/e2e/text-tools-integration.spec.ts': 10.1,
  'apps/desktop/e2e/react-dev-sandbox.spec.ts': 9.4,
  'apps/desktop/e2e/typst-runtime-download.spec.ts': 9.2,
  'apps/desktop/e2e/agent-resources.spec.ts': 9.1,
  'apps/desktop/e2e/html-preview-isolation.spec.ts': 8.7,
  'apps/desktop/e2e/ppt-slideshow.spec.ts': 8.7,
  'apps/desktop/e2e/agent-bubble-scrollbar.spec.ts': 8.5,
  'apps/desktop/e2e/agent-details-anchor.spec.ts': 8.1,
  'apps/desktop/e2e/agent-mermaid.spec.ts': 8.1,
  'apps/desktop/e2e/reader-pdf-structure.spec.ts': 8.0,
  'apps/desktop/e2e/agent-details-expand.spec.ts': 7.7,
  'apps/desktop/e2e/ai-edit-proposals.spec.ts': 7.6,
  'apps/desktop/e2e/workspace-companion-panel.spec.ts': 7.6,
  'apps/desktop/e2e/ai-edit-review-tools.spec.ts': 7.3,
  'apps/desktop/e2e/ai-edit-lifecycle.spec.ts': 7.2,
  'apps/desktop/e2e/chat-links.spec.ts': 6.5,
  'apps/desktop/e2e/agent-terminal-approval.spec.ts': 6.0,
  'apps/desktop/e2e/agent-epipe.spec.ts': 5.9,
  'apps/desktop/e2e/reader-pdf-ocr.spec.ts': 5.8,
  'apps/desktop/e2e/agent-rich-check.spec.ts': 5.7,
  'apps/desktop/e2e/ime-composition.spec.ts': 5.7,
  'apps/desktop/e2e/agent-elicitation.spec.ts': 5.5,
  'apps/desktop/e2e/app-smoke.spec.ts': 5.3,
  'apps/desktop/e2e/reader-visual-context.spec.ts': 5.0,
  'apps/desktop/e2e/quick-open.spec.ts': 4.9,
  'apps/desktop/e2e/web-doc-rendering.spec.ts': 4.7,
  'apps/desktop/e2e/reader-footer-nav.spec.ts': 4.5,
  'apps/desktop/e2e/reader-foliate.spec.ts': 4.4,
  'apps/desktop/e2e/reader-smoke.spec.ts': 4.3,
  'apps/desktop/e2e/markdown-frontmatter-outline.spec.ts': 4.2,
  'apps/desktop/e2e/markdown-mermaid-stability.spec.ts': 3.9,
  'apps/desktop/e2e/ai-edit-multiwindow.spec.ts': 3.8,
  'apps/desktop/e2e/inline-completion-settings.spec.ts': 3.6,
  'apps/desktop/e2e/terminal.spec.ts': 3.5,
  'apps/desktop/e2e/internal-document-links.spec.ts': 3.3,
  'apps/desktop/e2e/html-reader-content.spec.ts': 2.9,
  'apps/desktop/e2e/sync-webdav.spec.ts': 2.6,
  'apps/desktop/e2e/reader-foliate-sections.spec.ts': 2.2,
  'apps/desktop/e2e/web-doc-xss.spec.ts': 1.8,
  'apps/desktop/e2e/export-pdf.spec.ts': 1.7,
  'apps/desktop/e2e/agent-wsl-opencode.spec.ts': 1.0,
}

export interface E2eSpecWeight {
  path: string
  weightSec: number
}

export interface E2eShardAssignment {
  shard: number
  totalWeightSec: number
  specs: string[]
}

function toPosixPath(value: string): string {
  return value.replaceAll('\\', '/')
}

/**
 * 扫描 `dir` 下所有 `*.spec.ts`，附带实测耗时或基于文件体积的兜底权重。
 */
export function discoverE2eSpecs(repoRoot: string, dir = 'apps/desktop/e2e'): E2eSpecWeight[] {
  const rootAbs = resolve(repoRoot)
  const startDir = resolve(rootAbs, dir)
  const collected: E2eSpecWeight[] = []

  const walk = (currentDir: string) => {
    const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )
    for (const entry of entries) {
      const abs = join(currentDir, entry.name)
      if (entry.isDirectory()) {
        walk(abs)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.spec.ts')) continue
      const relPath = toPosixPath(relative(rootAbs, abs))
      const hinted = SPEC_DURATION_HINTS_SEC[relPath]
      const weightSec =
        typeof hinted === 'number'
          ? hinted
          : Math.max(3, Math.round((statSync(abs).size / 1200) * 10) / 10)
      collected.push({ path: relPath, weightSec })
    }
  }

  walk(startDir)
  return collected.sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * 使用 LPT（Longest Processing Time）贪心算法将 spec 均衡分配到 `total` 个分片。
 */
export function assignE2eShards(
  specs: ReadonlyArray<E2eSpecWeight>,
  total: number,
): E2eShardAssignment[] {
  if (!Number.isInteger(total) || total < 1) {
    throw new Error(`分片总数必须是正整数，收到: ${total}`)
  }

  const bins: E2eShardAssignment[] = Array.from({ length: total }, (_, index) => ({
    shard: index + 1,
    totalWeightSec: 0,
    specs: [],
  }))

  const sorted = [...specs].sort((a, b) => b.weightSec - a.weightSec || a.path.localeCompare(b.path))
  for (const spec of sorted) {
    let target = bins[0]!
    for (let i = 1; i < bins.length; i += 1) {
      const candidate = bins[i]!
      if (candidate.totalWeightSec < target.totalWeightSec) {
        target = candidate
      }
    }
    target.specs.push(spec.path)
    target.totalWeightSec = Math.round((target.totalWeightSec + spec.weightSec) * 10) / 10
  }

  return bins
}

/**
 * 解析 `<shard>/<total>` 参数并校验边界。
 */
export function parseShardSpec(raw: string): { shard: number; total: number } {
  const match = /^(\d+)\/(\d+)$/.exec(raw.trim())
  if (!match) {
    throw new Error(`无效的 --shard 格式 "${raw}"，应为 <index>/<total>（例如 1/6）`)
  }
  const shard = Number(match[1])
  const total = Number(match[2])
  if (!Number.isInteger(total) || total < 1 || !Number.isInteger(shard) || shard < 1 || shard > total) {
    throw new Error(`分片范围无效 "${raw}"，需满足 1 <= shard <= total 且 total >= 1`)
  }
  return { shard, total }
}

function main(): number {
  const rawArgs = process.argv.slice(2)
  const separatorIndex = rawArgs.indexOf('--')
  const ownArgs = separatorIndex >= 0 ? rawArgs.slice(0, separatorIndex) : rawArgs
  const extraPlaywrightArgs = separatorIndex >= 0 ? rawArgs.slice(separatorIndex + 1) : []

  let shardArg: string | undefined
  let summary = false
  let summaryTotal = 6
  let run = false

  for (let i = 0; i < ownArgs.length; i += 1) {
    const arg = ownArgs[i]!
    if (arg === '--summary') {
      summary = true
      continue
    }
    if (arg === '--run') {
      run = true
      continue
    }
    if (arg === '--shard') {
      shardArg = ownArgs[++i]
      if (!shardArg) throw new Error('--shard 缺少参数')
      continue
    }
    if (arg.startsWith('--shard=')) {
      shardArg = arg.slice('--shard='.length)
      continue
    }
    if (arg === '--total') {
      const next = ownArgs[++i]
      summaryTotal = Number(next)
      continue
    }
    if (arg.startsWith('--total=')) {
      summaryTotal = Number(arg.slice('--total='.length))
      continue
    }
    throw new Error(`未知参数: ${arg}`)
  }

  const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
  const specs = discoverE2eSpecs(repoRoot)

  if (summary) {
    const bins = assignE2eShards(specs, summaryTotal)
    for (const bin of bins) {
      console.log(
        `shard ${bin.shard}/${summaryTotal}: ${bin.specs.length} specs, ~${bin.totalWeightSec.toFixed(1)}s`,
      )
    }
    return 0
  }

  if (!shardArg) {
    throw new Error('请指定 --shard <index>/<total> 或 --summary')
  }

  const { shard, total } = parseShardSpec(shardArg)
  const assigned = assignE2eShards(specs, total)[shard - 1]!

  if (!run) {
    for (const specPath of assigned.specs) console.log(specPath)
    return 0
  }

  if (assigned.specs.length === 0) {
    console.log(`shard ${shard}/${total} 无分配用例，跳过执行。`)
    return 0
  }

  console.log(
    `[e2e-shard] Running shard ${shard}/${total}: ${assigned.specs.length} specs (est. ${assigned.totalWeightSec.toFixed(1)}s)`,
  )
  const result = spawnSync(
    'bunx',
    [
      'playwright',
      'test',
      '--config',
      'apps/desktop/playwright.config.ts',
      ...extraPlaywrightArgs,
      ...assigned.specs,
    ],
    {
      cwd: repoRoot,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    },
  )
  if (result.error) throw result.error
  return result.status ?? 1
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
