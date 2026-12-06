import { describe, expect, it } from 'vitest'
import { buildReactWrapper, transpileReactArtifact } from './react-artifact-service'

describe('React artifact 离线编译', () => {
  it('转换 JSX/TSX（含 lucide-react），不执行源码，拒绝未授权依赖和越界输入', async () => {
    const importReact = ['import {useState}', 'from', JSON.stringify('react')].join(' ')
    const importLucide = ['import {Check, Sparkles}', 'from', JSON.stringify('lucide-react')].join(' ')
    const code = await transpileReactArtifact(`${importReact}; ${importLucide}; export default function App(){const [n,setN]=useState<number>(0);return <button onClick={()=>setN(n+1)}><Check /><Sparkles />{n}</button>}`)
    expect(code).toContain('react/jsx-runtime')
    expect(code).toContain('lucide-react')
    expect(code).toContain('exports.default')
    expect(code).not.toContain('useState<number>')
    await expect(transpileReactArtifact('import x from "node:fs"; export default ()=>x')).rejects.toThrow(/不支持依赖/)
    await expect(transpileReactArtifact('export default function(')).rejects.toThrow(/修正提示/)
    await expect(transpileReactArtifact('const App = () => <div/>')).rejects.toThrow(/缺少默认导出.*修正提示/)
    await expect(transpileReactArtifact('x'.repeat(96 * 1024 + 1))).rejects.toThrow(/96KiB/)
    await expect(transpileReactArtifact('throw new Error("不能在宿主执行"); export default ()=>null')).resolves.toBeTruthy()
  })

  it('buildReactWrapper 注入 light/dark/sepia 主题 CSS 变量令牌与窄屏排版助手类', () => {
    const html = buildReactWrapper({ runtime: '', compiled: 'exports.default=()=>null', css: '' })
    expect(html).toContain('[data-theme="dark"]')
    expect(html).toContain('[data-theme="sepia"]')
    expect(html).toContain('--primary')
    expect(html).toContain('--surface')
    expect(html).toContain('--accent')
    expect(html).toContain('--success')
    expect(html).toContain('--chart-1')
    expect(html).toContain('.grid-2')
    expect(html).toContain('@media (max-width:420px)')
    expect(html).toContain('hostAction:function')
    expect(html).toContain('callTool:function')
    expect(html).toContain('updateModelContext:function')
    expect(html).toContain('openLink:function')
  })
})
