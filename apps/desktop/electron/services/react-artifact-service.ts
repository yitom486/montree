import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { REACT_ARTIFACT_MOUNT_TOKEN } from '@yitom/contracts'

const SOURCE_LIMIT = 96 * 1024
let runtimePromise: Promise<string> | undefined

/** 仅转换源码，绝不在主进程执行。运行时所有 require 仅能获得预置浏览器库。 */
export async function transpileReactArtifact(source: unknown): Promise<string> {
  if (typeof source !== 'string' || !source.trim() || Buffer.byteLength(source) > SOURCE_LIMIT) throw new Error('React 源码须为非空文本且不超过 96KiB')
  // 独立懒块避免编译器示例注释被 electron-vite 误认作主入口 ESM import。
  const { transform } = await import('sucrase')
  const { code } = transform(source, { transforms: ['typescript', 'jsx', 'imports'], jsxRuntime: 'automatic', production: true, filePath: 'Artifact.tsx' })
  for (const match of code.matchAll(/require\(["']([^"']+)["']\)/g)) {
    if (!['react', 'react/jsx-runtime', 'react-dom/client', 'lucide-react'].includes(match[1]!)) {
      throw new Error(`不支持依赖 ${match[1]}，仅可导入 react、react/jsx-runtime、react-dom/client、lucide-react`)
    }
  }
  return code
}

export async function compileReactArtifact(payload: unknown): Promise<string> {
  if (!payload || typeof payload !== 'object') throw new Error('React 编译参数非法')
  const { source, css } = payload as { source?: unknown; css?: unknown }
  const compiled = await transpileReactArtifact(source)
  if (css !== undefined && (typeof css !== 'string' || Buffer.byteLength(css) > 16 * 1024)) throw new Error('CSS 须为不超过 16KiB 的文本')
  runtimePromise ??= readFile(join(__dirname, 'react-artifact-runtime.js'), 'utf8')
  const runtime = await runtimePromise.catch(error => { runtimePromise = undefined; throw error })
  return buildReactWrapper({ runtime, compiled, css: typeof css === 'string' ? css : '' })
}

const REACT_ARTIFACT_BASE_CSS =
  ':root,[data-theme="light"]{color-scheme:light;--bg:#ffffff;--fg:#18181b;--card:#fafafa;--muted:#f4f4f5;--muted-fg:#71717a;--border:#e4e4e7;--primary:#2563eb;--primary-fg:#ffffff;--radius:10px;--chart-1:#2563eb;--chart-2:#10b981;--chart-3:#f59e0b;--chart-4:#8b5cf6;--chart-5:#ec4899}' +
  '[data-theme="dark"]{color-scheme:dark;--bg:#09090b;--fg:#f4f4f5;--card:#18181b;--muted:#27272a;--muted-fg:#a1a1aa;--border:#27272a;--primary:#60a5fa;--primary-fg:#09090b;--chart-1:#60a5fa;--chart-2:#34d399;--chart-3:#fbbf24;--chart-4:#a78bfa;--chart-5:#f472b6}' +
  '[data-theme="sepia"]{color-scheme:light;--bg:#f8f3e8;--fg:#2d261e;--card:#f2ead9;--muted:#ebe0ca;--muted-fg:#736757;--border:#dfd4be;--primary:#9a5b13;--primary-fg:#fffdf8;--chart-1:#9a5b13;--chart-2:#2f7d57;--chart-3:#c27803;--chart-4:#6d4c9c;--chart-5:#b83b5e}' +
  '*{box-sizing:border-box}body{margin:0;padding:16px;font:13.5px/1.55 system-ui,-apple-system,sans-serif;color:var(--fg);background:var(--bg)}' +
  'button,input,select,textarea{font:inherit;color:inherit}' +
  'button{cursor:pointer;border:1px solid var(--border);background:var(--card);border-radius:8px;padding:6px 12px;transition:opacity .15s,border-color .15s}button:hover{border-color:var(--primary)}button:disabled{opacity:.5;cursor:not-allowed}' +
  'input,select,textarea{border:1px solid var(--border);background:var(--bg);border-radius:8px;padding:6px 10px}' +
  'table{width:100%;border-collapse:collapse;font-size:12.5px}th,td{padding:6px 10px;border-bottom:1px solid var(--border);text-align:left}th{color:var(--muted-fg);font-weight:600}' +
  '.card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:12px}.btn-primary{background:var(--primary);color:var(--primary-fg);border-color:var(--primary)}.badge{display:inline-flex;align-items:center;border:1px solid var(--border);border-radius:999px;padding:2px 8px;font-size:11px;color:var(--muted-fg)}'

/** 纯包装层（可单测）：运行库 + 编译产物 + 渲染确认信号组装为单文档内联脚本体 */
export function buildReactWrapper(parts: { runtime: string; compiled: string; css: string }): string {
  const { runtime, compiled, css } = parts
  const escapeScript = (code: string) => code.replace(/<\/script/gi, '<\\/script')
  const styles = typeof css === 'string' ? css.replace(/<\/style/gi, '<\\/style') : ''
  // 渲染确认：首次 commit 后（双 rAF 近似绘制完成）上报带挂载 ID 的 react-ready；
  // 宿主只认同 mountId 的确认，未替换占位（离线导出文件）的确认无监听者、无害。
  // 同步抛错走 catch → 文本 + rethrow → 宿主桥接 artifact-error；异步交互错误同理。
  const readySignal = `requestAnimationFrame(function(){requestAnimationFrame(function(){try{parent.postMessage({mountId:"${REACT_ARTIFACT_MOUNT_TOKEN}",type:"artifact-react-ready",value:1},"*")}catch(e){}})});`
  return `<html><head><style>${REACT_ARTIFACT_BASE_CSS}${styles}</style></head><body><div id="root"></div><script>${escapeScript(runtime)}</script><script>(function(){try{var modules=globalThis.__artifactModules;if(!globalThis.montreeArtifact)globalThis.montreeArtifact=Object.freeze({requestAnalysis:function(){return false}});var module={exports:{}};function require(name){if(!Object.hasOwn(modules,name))throw new Error("不支持依赖 "+name);return modules[name]}(function(require,module,exports){${escapeScript(compiled)}\n})(require,module,module.exports);var App=module.exports.default;if(typeof App!=="function")throw new Error("请 export default 一个 React 函数组件");function reportError(error){parent.postMessage({mountId:"${REACT_ARTIFACT_MOUNT_TOKEN}",type:"artifact-error",value:String(error&&error.message||error).slice(0,200)},"*")}function MountedApp(){modules.react.useEffect(function(){${readySignal}},[]);return modules.react.createElement(App)}modules["react-dom/client"].createRoot(document.getElementById("root"),{onUncaughtError:reportError}).render(modules.react.createElement(MountedApp));}catch(error){document.getElementById("root").textContent="运行失败："+error.message;throw error}})();</script></body></html>`
}
