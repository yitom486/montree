import { resolve } from 'path'
import { fileURLToPath } from 'node:url'
import { builtinModules } from 'node:module'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { Plugin } from 'vite'
import { copyPdfjsAssetsPlugin } from './electron/vite-plugins/copy-pdfjs-assets'
import { shikiThemesPlugin } from './electron/vite-plugins/shiki-themes'
import { reactArtifactRuntimePlugin } from './electron/vite-plugins/react-artifact-runtime'
import { foliatePaginatorGuardPlugin } from './electron/vite-plugins/foliate-paginator-guard'

const appDir = fileURLToPath(new URL('.', import.meta.url))

const foliateAlias = {
  '@foliate': resolve(appDir, '../../third-party/foliate-js'),
}

const workspaceAlias: Array<{ find: string | RegExp; replacement: string }> = [
  // 聊天 SDK（@yitom/contracts、chat-core、chat-ui、chat-session）经 node_modules 正常解析。
  // Montree 本地 workspace 包直接映射至源码入口。
  { find: /^@montree\/contracts\/types\/(.+)$/, replacement: resolve(appDir, '../../packages/contracts/src/types/$1.ts') },
  { find: /^@montree\/contracts$/, replacement: resolve(appDir, '../../packages/contracts/src/index.ts') },
  ...Object.entries({
    '@montree/reader-core': resolve(appDir, '../../packages/reader-core/src/index.ts'),
    '@montree/annotations': resolve(appDir, '../../packages/annotations/src/index.ts'),
    '@montree/pdf': resolve(appDir, '../../packages/pdf/src/index.ts'),
    '@montree/ocr-core': resolve(appDir, '../../packages/ocr-core/src/index.ts'),
    '@montree/web-doc': resolve(appDir, '../../packages/web-doc/src/index.ts'),
    '@montree/workspace-core': resolve(appDir, '../../packages/workspace-core/src/index.ts'),
    '@montree/remote-server': resolve(appDir, '../../packages/remote-server/src/index.ts'),
  }).map(([find, replacement]) => ({ find, replacement })),
]

/** file:// 协议下 crossorigin 会导致 JS/CSS 静默加载失败（生产黑屏） */
function removeCrossOriginPlugin(): Plugin {
  return {
    name: 'remove-crossorigin',
    enforce: 'post',
    transformIndexHtml(html) {
      return html.replace(/ crossorigin/g, '')
    },
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['sucrase'] }), reactArtifactRuntimePlugin(resolve(appDir, 'src/components/agent/generative/react-artifact-runtime.ts'))],
    resolve: {
      alias: [...workspaceAlias],
    },
    build: {
      lib: {
        entry: {
          main: resolve(appDir, 'electron/main.ts'),
          'mcp-stdio': resolve(appDir, 'electron/mcp-stdio.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: [...workspaceAlias],
    },
    build: {
      lib: {
        entry: resolve(appDir, 'electron/preload.ts'),
        // 沙盒渲染器只能加载 CJS preload（ESM import 会报 Cannot use import statement）
        formats: ['cjs'],
      },
      rollupOptions: {
        // 沙盒 preload 只能 require 沙盒暴露的模块：electron 与 node 内建保持外部，
        // 其余一律打进包（CJS 下 externalize 插件曾把 electron/index.js 内联进来，
        // 导致 child_process 在沙盒里炸掉）。
        external: ['electron', ...builtinModules, ...builtinModules.map((name) => `node:${name}`)],
        output: {
          entryFileNames: 'preload.cjs',
        },
      },
    },
  },
  renderer: {
    root: resolve(appDir, 'src'),
    base: './',
    build: {
      minify: true,
      modulePreload: { polyfill: false },
      rollupOptions: {
        input: resolve(appDir, 'src/index.html'),
      },
    },
    resolve: {
      alias: [
        // Official web bundle retains common programming languages without shipping every grammar.
        { find: /^shiki$/, replacement: 'shiki/bundle/web' },
        ...Object.entries({ '@': resolve(appDir, 'src'), ...foliateAlias })
          .map(([find, replacement]) => ({ find, replacement })),
        ...workspaceAlias,
      ],
    },
    optimizeDeps: {
      // Vite 8 可零配置处理该包的 WASM；显式排除以免 dev 预打包改写 import.meta.url
      exclude: ['@silurus/ooxml'],
    },
    plugins: [
      react(),
      tailwindcss(),
      removeCrossOriginPlugin(),
      foliatePaginatorGuardPlugin(),
      copyPdfjsAssetsPlugin(),
      shikiThemesPlugin(),
    ],
  },
})
