import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { launchBuiltApp } from './helpers/launch-app'

async function waitForChromeWindow(app: ElectronApplication, slotId: string): Promise<Page> {
  let matched: Page | undefined
  await expect
    .poll(() => {
      matched = app
        .windows()
        .find(
          (win) =>
            win.url().includes('montreeMode=resource-browser') && win.url().includes(`slotId=${slotId}`),
        )
      return Boolean(matched)
    }, { timeout: 15_000 })
    .toBe(true)
  return matched!
}

test.describe('外部资源槽位与受控浏览 E2E', () => {
  test('固定槽位与持久化分区解耦入口域名、入口失败恢复、Cookie 持久化、落点记忆及下载直通阅读器', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'montree-resource-slots-e2e-'))
    const page2Cookies: string[] = []

    const server = http.createServer((req, res) => {
      const urlPath = req.url?.split('?')[0] ?? '/'
      if (urlPath === '/home') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Set-Cookie': 'slot_session=persisted_ok; Path=/',
        })
        res.end('<!doctype html><html><head><title>Resource Home</title></head><body><h1>Home OK</h1></body></html>')
        return
      }
      if (urlPath === '/page2') {
        page2Cookies.push(String(req.headers.cookie ?? ''))
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<!doctype html><html><head><title>Resource Page 2</title></head><body><h1>Page 2</h1></body></html>')
        return
      }
      if (urlPath === '/download/sample-book.md') {
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': 'attachment; filename="Demo Book (Z-Library).md"',
        })
        res.end('# Downloaded Book\n\nMontree Resource Slot E2E OK\n')
        return
      }
      res.writeHead(404)
      res.end('Not found')
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Failed to start local resource test server')
    }
    const baseUrl = `http://127.0.0.1:${address.port}`

    const app = await launchBuiltApp({ E2E_AUTO_OPEN_PATH: workspace })

    try {
      const mainWindow = await app.firstWindow()
      await mainWindow.waitForLoadState('domcontentloaded')
      await expect(mainWindow.getByRole('button', { name: '阅读馆' })).toBeVisible({ timeout: 15_000 })

      // 1. 打开阅读馆 -> 外部资源 Tab -> 新建“入口故意失效”的槽位
      await mainWindow.getByRole('button', { name: '阅读馆' }).click()
      await mainWindow.getByRole('tab', { name: /外部资源/ }).click()
      await mainWindow.getByRole('button', { name: '创建第一个资源槽位' }).click()

      await mainWindow.getByPlaceholder('例如：我的个人书库 / arXiv').fill('测试书源')
      await mainWindow.getByPlaceholder('https://example.org').fill('http://127.0.0.1:1/unreachable')
      await mainWindow.getByRole('button', { name: '保存槽位', exact: true }).click()

      const slotCard = mainWindow.locator('[data-slot="resource-slot-card"]').first()
      await expect(slotCard).toContainText('测试书源')
      const slotId = await slotCard.getAttribute('data-slot-id')
      expect(slotId).toBeTruthy()
      const partitionBadge = await slotCard.locator('span[title*="Session"]').innerText()
      expect(partitionBadge).toBe(`persist:resource-${slotId}`)

      // 2. 打开受控资源浏览窗，验证入口失效降级卡出现，并直接在恢复卡替换入口 URL
      await slotCard.getByRole('button', { name: '打开浏览' }).click()
      const browserWin1 = await waitForChromeWindow(app, slotId!)
      await browserWin1.waitForLoadState('domcontentloaded')
      await expect(browserWin1.getByTestId('resource-browser-recovery')).toBeVisible({ timeout: 15_000 })
      await expect(browserWin1.getByText('无法访问当前入口地址')).toBeVisible()

      await browserWin1.getByLabel('新入口地址').fill(`${baseUrl}/home`)
      await browserWin1.getByRole('button', { name: '保存入口并重试' }).click()

      await expect(browserWin1.getByTestId('resource-browser-recovery')).toBeHidden({ timeout: 15_000 })
      const urlInput1 = browserWin1.getByLabel('当前浏览地址')
      await expect(urlInput1).toHaveValue(`${baseUrl}/home`, { timeout: 15_000 })

      // 主窗槽位固定分区未变，但入口地址已更新为新的可用 URL
      await expect(slotCard).toContainText(partitionBadge)
      await expect(slotCard).toContainText(`${baseUrl}/home`)

      // 3. 导航到 /page2 验证 Set-Cookie 已写入并记忆落点地址，关窗重开后 Cookie 与落点均恢复
      await urlInput1.click()
      await urlInput1.fill(`${baseUrl}/page2`)
      await urlInput1.press('Enter')
      await expect.poll(() => page2Cookies.length).toBeGreaterThanOrEqual(1)
      await expect(slotCard).toContainText(`记忆落点：${baseUrl}/page2`, { timeout: 10_000 })

      const prevCount = page2Cookies.length
      await browserWin1.close()
      await expect
        .poll(() =>
          app.windows().some(
            (win) =>
              win.url().includes('montreeMode=resource-browser') && win.url().includes(`slotId=${slotId}`),
          ),
        )
        .toBe(false)

      await slotCard.getByRole('button', { name: '打开浏览' }).click()
      const browserWin2 = await waitForChromeWindow(app, slotId!)
      await browserWin2.waitForLoadState('domcontentloaded')
      await expect(browserWin2.getByLabel('当前浏览地址')).toHaveValue(`${baseUrl}/page2`, {
        timeout: 15_000,
      })
      await expect
        .poll(() => page2Cookies.slice(prevCount).some((c) => c.includes('slot_session=persisted_ok')))
        .toBe(true)

      // 4. 在不退出槽位的前提下切换设置浮层（验证 WebContentsView 隐藏不遮挡），然后触发下载并一键在阅读器打开
      await browserWin2.getByRole('button', { name: /槽位设置/ }).click()
      await expect(browserWin2.getByTestId('resource-browser-settings')).toBeVisible()
      await browserWin2.getByRole('button', { name: '返回网页' }).click()
      await expect(browserWin2.getByTestId('resource-browser-settings')).toBeHidden()

      const urlInput2 = browserWin2.getByLabel('当前浏览地址')
      await urlInput2.click()
      await urlInput2.fill(`${baseUrl}/download/sample-book.md`)
      await urlInput2.press('Enter')

      const downloadBar = browserWin2.getByTestId('resource-browser-download-bar')
      await expect(downloadBar).toBeVisible({ timeout: 15_000 })
      await expect(downloadBar).toContainText('Demo Book.md')
      await expect(downloadBar).toContainText('已下载', { timeout: 15_000 })

      await downloadBar.getByRole('button', { name: '在阅读器打开' }).click()
      await expect(mainWindow.locator('body')).toContainText('Montree Resource Slot E2E OK', {
        timeout: 15_000,
      })
    } finally {
      await app.close().catch(() => {})
      server.close()
      rmSync(workspace, { recursive: true, force: true })
    }
  })
})
