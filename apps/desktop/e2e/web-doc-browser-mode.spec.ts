import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { test, expect } from '@playwright/test'
import { launchBuiltApp } from './helpers/launch-app'
import { welcomeWebDocUrlField } from './helpers/web-doc-fixture'
import { postMcp } from './helpers/mcp'

const MOCK_ENV = {
  E2E_ACP_WINDOW_TEST: '1',
  E2E_ACP_COMMAND: process.execPath,
  E2E_ACP_FIXTURE: resolve('apps/desktop/e2e/fixtures/mock-window-agent.cjs'),
}

interface McpEndpoint {
  url: string
  authToken: string
}

test.describe('在线文档原网页模式与提取回流', () => {
  test('403 降级切换原网页 → MCP 只读正文与视口截图 → 一键提取到阅读器', async () => {
    test.setTimeout(90_000)

    const server = createServer((req, res) => {
      if (req.url === '/protected') {
        const ua = String(req.headers['user-agent'] ?? '')
        if (ua.includes('Montree/')) {
          res.writeHead(403, { 'content-type': 'text/html; charset=utf-8' }).end('<h1>403 Forbidden</h1>')
          return
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html>
          <html lang="zh-CN">
            <head><meta charset="utf-8"><title>受保护测试文章</title></head>
            <body>
              <article>
                <h1>受保护测试文章</h1>
                <p>这段正文在真实 Chromium 原网页视图中可见，用于验证 403 后切换原网页并提取回阅读器。</p>
                <div id="spa-root"></div>
              </article>
              <script>
                document.getElementById('spa-root').innerHTML = '<p>由浏览器脚本动态渲染的段落内容。</p>';
              </script>
            </body>
          </html>`)
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolveListen) => server.listen(0, 'localhost', resolveListen))
    const address = server.address()
    if (!address || typeof address === 'string') {
      server.close()
      throw new Error('本机测试服务未监听')
    }
    const targetUrl = `http://localhost:${address.port}/protected`

    const app = await launchBuiltApp({ E2E_DOCUMENT_TOOLS: '1', ...MOCK_ENV })
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')

      // 1. 阅读模式打开被 403 拒绝的站点，展示错误提示与「切换到原网页」按钮
      await welcomeWebDocUrlField(window).fill(targetUrl)
      await welcomeWebDocUrlField(window).press('Enter')

      await expect(
        window.getByTestId('workspace-document-area').getByText(/站点拒绝访问（HTTP 403）/),
      ).toBeVisible({ timeout: 15_000 })
      const switchBtn = window.getByRole('button', { name: '切换到原网页', exact: true })
      await expect(switchBtn).toBeVisible()

      // 2. 切换到原网页模式，验证真实 WebContentsView 加载成功
      await switchBtn.click()
      await expect(window.getByTestId('web-doc-browser-mode')).toBeVisible()
      await expect(window.getByText('受保护测试文章')).toBeVisible({ timeout: 15_000 })

      // 3. 在原网页模式下验证只读 MCP（montree_read 与 montree_capture_viewport）
      const connected = await window.evaluate(() =>
        (window as any).electronAPI.acpConnect({ runtimeId: 'mock-window' }),
      )
      expect(connected.ok, JSON.stringify(connected)).toBe(true)
      const endpoint = (await app.evaluate(
        async () => (globalThis as any).__montreeE2eMcpEndpoint(),
      )) as McpEndpoint

      const readRes = await postMcp(endpoint, 'tools/call', {
        name: 'montree_read',
        arguments: { scope: 'viewport' },
      })
      expect(readRes.ok).toBe(true)
      const readJson = (await readRes.json()) as {
        result?: { content?: Array<{ text?: string }> }
      }
      const readText = readJson.result?.content?.[0]?.text ?? ''
      expect(readText).toContain('受保护测试文章')
      expect(readText).toContain('由浏览器脚本动态渲染的段落内容')

      const shotRes = await postMcp(endpoint, 'tools/call', {
        name: 'montree_capture_viewport',
        arguments: {},
      })
      expect(shotRes.ok).toBe(true)
      const shotJson = (await shotRes.json()) as {
        result?: { content?: Array<{ type?: string; mimeType?: string; data?: string }> }
      }
      const imagePart = shotJson.result?.content?.find((item) => item.type === 'image')
      expect(imagePart?.mimeType).toBe('image/png')
      expect((imagePart?.data?.length ?? 0)).toBeGreaterThan(100)

      // 4. 点击「提取到阅读器」：切换回纯净阅读模式并直接渲染已提取正文（不重新触发 403）
      await window.getByRole('button', { name: '提取到阅读器', exact: true }).click()
      await expect(window.getByRole('button', { name: '阅读', exact: true })).toHaveAttribute('aria-pressed', 'true')
      const frame = window.frameLocator('.web-doc-viewer-host iframe')
      await expect(frame.getByRole('heading', { name: '受保护测试文章' })).toBeVisible({ timeout: 15_000 })
      await expect(frame.getByText('由浏览器脚本动态渲染的段落内容。')).toBeVisible()
    } finally {
      await app.close()
      server.close()
    }
  })
})
