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
  let code: string
  try {
    ;({ code } = transform(source, { transforms: ['typescript', 'jsx', 'imports'], jsxRuntime: 'automatic', production: true, filePath: 'Artifact.tsx' }))
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err)
    throw new Error(
      `React 语法编译失败：${rawMsg}。修正提示：检查 JSX 标签闭合、TS 泛型或未闭合括号；确保文件末尾包含 export default function App() { ... }。`,
    )
  }
  for (const match of code.matchAll(/require\(["']([^"']+)["']\)/g)) {
    if (!['react', 'react/jsx-runtime', 'react-dom/client', 'lucide-react'].includes(match[1]!)) {
      throw new Error(`不支持依赖 ${match[1]}，仅可导入 react、react/jsx-runtime、react-dom/client、lucide-react`)
    }
  }
  if (!/\bexports\.\s*default\b/.test(code)) {
    throw new Error(
      'React 组件缺少默认导出（export default）。修正提示：请在组件末端声明 export default function App() { ... }，勿仅写命名导出或裸函数。',
    )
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
  ':root,[data-theme="light"]{color-scheme:light;--bg:#ffffff;--fg:#18181b;--surface:#f9fafb;--card:#fafafa;--muted:#f4f4f5;--muted-fg:#71717a;--border:#e4e4e7;--primary:#2563eb;--primary-fg:#ffffff;--accent:#eff6ff;--accent-fg:#1d4ed8;--success:#059669;--warning:#d97706;--danger:#dc2626;--radius:10px;--chart-1:#2563eb;--chart-2:#10b981;--chart-3:#f59e0b;--chart-4:#8b5cf6;--chart-5:#ec4899}' +
  '[data-theme="dark"]{color-scheme:dark;--bg:#09090b;--fg:#f4f4f5;--surface:#121216;--card:#18181b;--muted:#27272a;--muted-fg:#a1a1aa;--border:#27272a;--primary:#60a5fa;--primary-fg:#09090b;--accent:#172554;--accent-fg:#93c5fd;--success:#34d399;--warning:#fbbf24;--danger:#f87171;--chart-1:#60a5fa;--chart-2:#34d399;--chart-3:#fbbf24;--chart-4:#a78bfa;--chart-5:#f472b6}' +
  '[data-theme="sepia"]{color-scheme:light;--bg:#f8f3e8;--fg:#2d261e;--surface:#f4ecdc;--card:#f2ead9;--muted:#ebe0ca;--muted-fg:#736757;--border:#dfd4be;--primary:#9a5b13;--primary-fg:#fffdf8;--accent:#f5e6cc;--accent-fg:#7c470b;--success:#2f7d57;--warning:#b45309;--danger:#b91c1c;--chart-1:#9a5b13;--chart-2:#2f7d57;--chart-3:#c27803;--chart-4:#6d4c9c;--chart-5:#b83b5e}' +
  '*{box-sizing:border-box}html,body{max-width:100%;overflow-x:hidden}body{margin:0;padding:12px 14px;font:13.5px/1.55 system-ui,-apple-system,sans-serif;color:var(--fg);background:var(--bg);overflow-wrap:anywhere}' +
  'pre,code{max-width:100%;overflow-x:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}' +
  'button,input,select,textarea{font:inherit;color:inherit;max-width:100%}' +
  'button{cursor:pointer;border:1px solid var(--border);background:var(--card);border-radius:8px;padding:6px 12px;transition:opacity .15s,border-color .15s,background-color .15s}button:hover{border-color:var(--primary)}button:disabled{opacity:.5;cursor:not-allowed}' +
  'input,select,textarea{border:1px solid var(--border);background:var(--bg);border-radius:8px;padding:6px 10px}' +
  'table{width:100%;border-collapse:collapse;font-size:12.5px}th,td{padding:6px 10px;border-bottom:1px solid var(--border);text-align:left}th{color:var(--muted-fg);font-weight:600}' +
  '.table-wrap{width:100%;overflow-x:auto;border:1px solid var(--border);border-radius:var(--radius);background:var(--surface)}' +
  '.stack{display:flex;flex-direction:column;gap:10px;min-width:0}.row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}' +
  '.grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}' +
  '@media (max-width:420px){body{padding:10px}.grid-2{grid-template-columns:1fr}}' +
  '.card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:12px;min-width:0}' +
  '.kpi{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:10px 12px;min-width:0}' +
  '.divider{height:1px;background:var(--border);border:0;margin:8px 0}' +
  '.btn-primary{background:var(--primary);color:var(--primary-fg);border-color:var(--primary)}.btn-ghost{background:transparent;border-color:transparent;color:var(--muted-fg)}.btn-ghost:hover{background:var(--muted);color:var(--fg);border-color:transparent}' +
  '.badge,.pill{display:inline-flex;align-items:center;gap:4px;border:1px solid var(--border);border-radius:999px;padding:2px 8px;font-size:11px;color:var(--muted-fg);background:var(--surface)}' +
  '.eyebrow{font-size:10.5px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--muted-fg)}' +
  '.subtle-card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:10px 12px;min-width:0}' +
  '.stat-bar{height:6px;border-radius:999px;background:var(--muted);overflow:hidden}.stat-bar>i{display:block;height:100%;border-radius:999px;background:var(--primary)}' +
  'html[data-chrome="bare"] body{padding:4px 2px;background:transparent}'

/** 纯包装层（可单测）：运行库 + 编译产物 + 渲染确认信号组装为单文档内联脚本体 */
export function buildReactWrapper(parts: { runtime: string; compiled: string; css: string }): string {
  const { runtime, compiled, css } = parts
  const escapeScript = (code: string) => code.replace(/<\/script/gi, '<\\/script')
  const styles = typeof css === 'string' ? css.replace(/<\/style/gi, '<\\/style') : ''
  // 渲染确认：首次 commit 后上报带挂载 ID 的 react-ready；
  // 正常可见帧通过双 rAF（~32ms）完成绘制后立即上报；若处于隐藏/折叠 iframe，Chromium 会暂停 rAF，
  // 因此并行挂设 120ms setTimeout 兜底（useEffect 仅在 React commit 后运行）并做幂等去重，避免 30s 假超时。
  // 宿主只认同 mountId 的确认，未替换占位（离线导出文件）的确认无监听者、无害。
  // 同步抛错走 catch → 文本 + rethrow → 宿主桥接 artifact-error；异步交互错误同理。
  const readySignal = `var sent=false,timer=null;function sendReady(){if(sent)return;sent=true;if(timer!=null&&typeof clearTimeout==="function"){clearTimeout(timer);timer=null}try{parent.postMessage({mountId:"${REACT_ARTIFACT_MOUNT_TOKEN}",type:"artifact-react-ready",value:1},"*")}catch(e){}}if(typeof requestAnimationFrame==="function"){requestAnimationFrame(function(){requestAnimationFrame(sendReady)})}if(typeof setTimeout==="function"){timer=setTimeout(sendReady,120)}return function(){sent=true;if(timer!=null&&typeof clearTimeout==="function"){clearTimeout(timer);timer=null}};`
  return `<html><head><style>${REACT_ARTIFACT_BASE_CSS}${styles}</style></head><body><div id="root"></div><script>${escapeScript(runtime)}</script><script>(function(){try{var modules=globalThis.__artifactModules;if(!globalThis.montreeArtifact)globalThis.montreeArtifact=Object.freeze({requestAnalysis:function(){return false},hostAction:function(){return false},callTool:function(){return Promise.reject(new Error("离线导出不支持 callTool"))},updateModelContext:function(){return false},openLink:function(){return false}});var module={exports:{}};function require(name){if(!Object.hasOwn(modules,name))throw new Error("不支持依赖 "+name);return modules[name]}(function(require,module,exports){${escapeScript(compiled)}\n})(require,module,module.exports);var App=module.exports.default;if(typeof App!=="function")throw new Error("请 export default 一个 React 函数组件");function reportError(error){parent.postMessage({mountId:"${REACT_ARTIFACT_MOUNT_TOKEN}",type:"artifact-error",value:String(error&&error.message||error).slice(0,200)},"*")}function MountedApp(){modules.react.useEffect(function(){${readySignal}},[]);return modules.react.createElement(App)}modules["react-dom/client"].createRoot(document.getElementById("root"),{onUncaughtError:reportError}).render(modules.react.createElement(MountedApp));}catch(error){document.getElementById("root").textContent="运行失败："+error.message;throw error}})();</script></body></html>`
}
