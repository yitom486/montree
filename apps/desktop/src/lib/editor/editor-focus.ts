/** 判断当前焦点是否位于 CodeMirror 编辑器内，供阅读器选区工具条等场景避让。 */
export function isMarkdownEditorFocused(): boolean {
  const active = document.activeElement
  if (!active) return false
  return active.closest('.cm-editor') !== null
}
