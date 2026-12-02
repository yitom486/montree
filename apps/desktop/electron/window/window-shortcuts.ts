type ShortcutInput = Pick<Electron.Input, 'type' | 'key' | 'code' | 'control' | 'meta' | 'shift' | 'alt'>

/**
 * 主进程接收含 iframe 在内的窗口按键：
 * - Ctrl/Cmd+B（开关侧栏）、Ctrl/Cmd+`（开关终端）、Ctrl/Cmd+Shift+A（开关 AI 面板）
 *   对齐 VS Code 全局优先；
 * - Ctrl/Cmd+Shift+B（Markdown 加粗）、Ctrl/Cmd+I/K 留给编辑器处理。
 */
export function resolveWindowShortcut(input: ShortcutInput): string | undefined {
  if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return
  const key = input.code?.startsWith('Key') ? input.code.slice(3).toLowerCase() : input.key.toLowerCase()
  if (input.shift) {
    return ({ n: 'new-window', o: 'open-folder', s: 'save-as', i: 'devtools', a: 'toggle-agent' } as Record<string, string>)[key]
  }
  if (input.code === 'Comma' || key === ',') return 'settings'
  if (input.code === 'Backquote' || key === '`') return 'toggle-terminal'
  return ({ o: 'open-file', s: 'save', p: 'quick-open', f: 'find', h: 'replace', b: 'toggle-sidebar' } as Record<string, string>)[key]
}
