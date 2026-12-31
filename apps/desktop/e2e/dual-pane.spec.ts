import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, test } from '@playwright/test'
import { launchBuiltApp } from './helpers/launch-app'

test.describe('双屏对照（顶栏开关 + 右键在副屏打开）', () => {
  test('顶栏图标开关与文件树右键打开副屏，支持独立编辑保存、预览、主副互换与关闭', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'montree-e2e-dual-pane-'))
    const primaryPath = join(workspace, 'source.md')
    const secondaryPath = join(workspace, 'notes.md')
    await writeFile(primaryPath, '# Source Article\n\nPrimary body text.\n', 'utf8')
    await writeFile(secondaryPath, '# Reading Notes\n\nInitial note.\n', 'utf8')

    const app = await launchBuiltApp({ E2E_AUTO_OPEN_PATH: workspace })
    try {
      const window = await app.firstWindow()
      await window.getByRole('button', { name: '更多操作', exact: true }).click()
      await window.getByRole('menuitem', { name: /打开文件夹/ }).click()

      // 1. 先在主屏打开 source.md
      await window.getByRole('button', { name: 'source.md', exact: true }).click()
      await expect(window.getByTestId('secondary-document-pane')).toHaveCount(0)

      // 2. 顶栏双屏图标按钮默认关闭且仅展示图标，点击可打开空副屏并再次点击关闭
      const dualToggle = window.getByTestId('titlebar-dual-pane-toggle')
      await expect(dualToggle).toBeVisible()
      await expect(dualToggle).toHaveAttribute('aria-pressed', 'false')
      await dualToggle.click()
      await expect(dualToggle).toHaveAttribute('aria-pressed', 'true')
      await expect(window.getByTestId('secondary-document-pane')).toBeVisible()
      await expect(window.getByTestId('secondary-document-pane')).toContainText('双屏对照 · 副屏')
      await dualToggle.click()
      await expect(window.getByTestId('secondary-document-pane')).toHaveCount(0)

      // 3. 文件树右键 notes.md -> 点击「在副屏打开」，主屏保持 source.md 不变
      const notesRow = window.getByRole('button', { name: 'notes.md', exact: true })
      await notesRow.click({ button: 'right' })
      const contextMenu = window.getByRole('menu', { name: '文件操作' })
      await expect(contextMenu.getByRole('menuitem', { name: '在副屏打开', exact: true })).toBeVisible()
      await contextMenu.getByRole('menuitem', { name: '在副屏打开', exact: true }).click()

      const secondaryPane = window.getByTestId('secondary-document-pane')
      await expect(secondaryPane).toBeVisible()
      await expect(secondaryPane.getByTestId('secondary-pane-file-picker')).toContainText('notes.md')
      await expect(secondaryPane.locator('.cm-content')).toContainText('Initial note.')

      // 4. 在副屏编辑并 Ctrl+S 独立保存，不污染主屏文件
      const secondaryEditor = secondaryPane.locator('.cm-content')
      await secondaryEditor.click()
      await window.keyboard.press('End')
      await window.keyboard.type('\nAdded in secondary pane.')
      await expect(secondaryPane.getByRole('button', { name: '保存副屏文档' })).toBeVisible()
      await window.keyboard.press('Control+s')
      await expect(secondaryPane.getByRole('button', { name: '保存副屏文档' })).toHaveCount(0)

      const savedNote = await readFile(secondaryPath, 'utf8')
      expect(savedNote).toContain('Added in secondary pane.')
      const savedPrimary = await readFile(primaryPath, 'utf8')
      expect(savedPrimary).toContain('Primary body text.')

      // 窄窗口中保存提示会遮住副屏工具栏，悬停还会暂停自动消失。
      const saved = window.getByText('已保存', { exact: true })
      await expect(saved).toBeVisible()
      await window.mouse.move(1, 1)
      await expect(saved).toBeHidden({ timeout: 10_000 })

      // 5. 切换副屏预览模式与主副屏互换
      await secondaryPane.getByRole('button', { name: '副屏预览模式' }).click()
      await expect(secondaryPane.getByText('Added in secondary pane.')).toBeVisible()

      await secondaryPane.getByRole('button', { name: '主副屏互换' }).click()
      await expect(secondaryPane.getByTestId('secondary-pane-file-picker')).toContainText('source.md')

      // 6. 关闭副屏恢复单栏布局
      await secondaryPane.getByRole('button', { name: '关闭副屏' }).click()
      await expect(window.getByTestId('secondary-document-pane')).toHaveCount(0)
      await expect(dualToggle).toHaveAttribute('aria-pressed', 'false')
    } finally {
      await app.close()
    }
  })
})
