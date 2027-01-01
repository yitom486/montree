import { mkdtemp, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test, expect, type Page } from '@playwright/test'
import { launchBuiltApp } from './helpers/launch-app'
import { writeReaderSmokeWorkspace } from './helpers/ebook-fixture'

/**
 * PDF Agent 正文回归（E2E_PDF_STRUCTURE 门控）：
 * 1. 主进程 inspector 整档解析真实链路（status ready，source inspector）；
 * 2. Agent 当前页正文内容正确（页码头 + fixture 正文）。
 * WASM 静默回退逻辑由单测与代码审查覆盖，此处锁定主链路。
 */

async function openViaQuickOpen(window: Page, fileName: string, query: string): Promise<void> {
  await window.keyboard.press('Control+p')
  const dialog = window.getByRole('dialog', { name: '快速打开文件' })
  await expect(dialog).toBeVisible({ timeout: 10_000 })
  await dialog.getByPlaceholder('搜索工作区文件或电子书...').fill(query)
  await expect(dialog.getByText(fileName).first()).toBeVisible({ timeout: 10_000 })
  await window.keyboard.press('Enter')
  await expect(dialog).toBeHidden({ timeout: 10_000 })
}

test.describe('PDF Agent 正文（主进程 inspector）', () => {
  test('打开文档时显示罗盘检查点，继续入库后显示完整索引', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'montree-e2e-rosetta-checkpoint-'))
    const { pdfName } = await writeReaderSmokeWorkspace(workspace)
    const filePath = join(workspace, pdfName)
    const fileFingerprint = `${filePath}|${(await stat(filePath)).size}`
    const app = await launchBuiltApp({ E2E_AUTO_OPEN_PATH: workspace })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      const cancelled = await window.evaluate(async ({ filePath, fileFingerprint, pdfName }) => {
        const api = window.electronAPI!
        const pending = api.importBookToRosetta({
          filePath,
          fileFingerprint,
          title: pdfName,
          format: 'pdf',
          pageCount: 1,
          toc: [{ title: '第 1 页', realPage: 1, level: 0 }],
          preferNative: true,
        })
        api.cancelRosettaImport()
        return pending
      }, { filePath, fileFingerprint, pdfName })
      expect(cancelled).toMatchObject({ ok: false, error: { code: 'CANCELLED' } })

      await window.getByRole('button', { name: '更多操作', exact: true }).click()
      await window.getByRole('menuitem', { name: /打开文件夹/ }).click()
      await openViaQuickOpen(window, pdfName, pdfName)
      const resume = window.getByRole('button', { name: '继续入库 0/1' })
      await expect(resume).toBeVisible()
      // A cached checkpoint can arrive before PDF.js has reported the page count.
      expect(await resume.evaluate((button) =>
        button.matches(':disabled') || document.querySelector('#main')?.textContent?.includes('1 / 1'),
      )).toBe(true)
      await resume.click()
      const indexed = window.getByText('已入库', { exact: true })
      const importError = window.locator('[data-sonner-toast][data-type="error"]').filter({ hasText: /罗盘/ })
      await expect(indexed.or(importError).first()).toBeVisible({ timeout: 25_000 })
      expect(await importError.allTextContents()).toEqual([])
      await expect(indexed).toBeVisible()
    } finally {
      await app.close()
      await rm(workspace, { recursive: true, force: true })
    }
  })

  test('生产包解析整档且 Agent 正文走 inspector 路径', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'montree-e2e-pdf-structure-'))
    const { pdfName } = await writeReaderSmokeWorkspace(workspace)
    const app = await launchBuiltApp({
      E2E_AUTO_OPEN_PATH: workspace,
      E2E_PDF_STRUCTURE: '1',
    })

    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      await expect(window.getByRole('button',   { name: '更多操作', exact: true })).toBeVisible({
        timeout: 15_000,
      })
      await window.getByRole('button',   { name: '更多操作', exact: true }).click()
      await window.getByRole('menuitem', { name: /打开文件夹/ }).click()
      await expect(window.getByText(pdfName).first()).toBeVisible({ timeout: 15_000 })

      await openViaQuickOpen(window, pdfName, 'smoke-sample.pdf')

      const panel = window.locator('#main')
      await expect(panel.getByText('1 / 1').first()).toBeVisible({ timeout: 20_000 })
      await expect(panel.locator('canvas').first()).toBeVisible({ timeout: 10_000 })

      const result = await window.evaluate(async () => {
        const hook = window.__montreeE2ePdfStructure
        if (!hook) return null
        return {
          read: await hook.readCurrentPage(),
          status: hook.inspectorStatus(),
        }
      })

      expect(result, 'E2E 钩子未挂载（门控未生效？）').not.toBeNull()
      expect(result!.status.status).toBe('ready')
      expect(result!.read.source).toBe('inspector')
      expect(result!.read.prefix).toContain('【PDF 第 1/1 页】')
      expect(result!.read.prefix).toContain('Montree E2E minimal PDF paragraph.')
    } finally {
      await app.close()
    }
  })
})
