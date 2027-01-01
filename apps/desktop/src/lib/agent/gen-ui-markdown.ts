import type { PresentGenUi } from '@yitom/contracts'
import {
  collectInitialGenUiState,
  evaluateGenUiComputedDetailed,
  evaluateGenUiCondition,
  resolveGenUiValue,
} from '@yitom/genui-core'
import { hostProps, MONTREE_GEN_UI_LIBRARY } from '../../../contracts/gen-ui'

type Obj = Record<string, unknown>

function str(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return fallback
}

function num(v: unknown, fallback: number): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim()) {
    const parsed = Number(v)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

function rStr(v: unknown, scope: Obj, fallback = ''): string {
  return str(resolveGenUiValue(v, scope), fallback)
}

function rNum(v: unknown, scope: Obj, fallback: number): number {
  return num(resolveGenUiValue(v, scope), fallback)
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function heading(level: number, text: string): string {
  const clamped = Math.min(6, Math.max(1, level))
  return `${'#'.repeat(clamped)} ${text.trim()}`
}

function quoteBlock(text: string): string {
  return text
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n')
}

interface RenderCtx {
  elements: PresentGenUi['spec']['elements']
  state: Obj
  scope: Obj
  visited: Set<string>
}

function renderChildren(
  childIds: string[] | undefined,
  ctx: RenderCtx,
  headingLevel: number,
): string[] {
  if (!Array.isArray(childIds) || childIds.length === 0) return []
  const blocks: string[] = []
  for (const childId of childIds) {
    const block = renderElement(childId, ctx, headingLevel)
    if (block) blocks.push(block)
  }
  return blocks
}

function resolveDataRows(value: unknown, scope: Obj): Obj[] {
  const rows = resolveGenUiValue(value, scope)
  return Array.isArray(rows)
    ? rows.filter((row): row is Obj => !!row && typeof row === 'object' && !Array.isArray(row))
    : []
}

function renderMarkdownTable(
  headers: Array<{ key: string; label: string }>,
  rows: Obj[],
  scope: Obj,
  caption?: string,
): string {
  if (headers.length === 0) return ''
  const lines: string[] = []
  if (caption) lines.push(`**${caption}**`, '')
  lines.push(`| ${headers.map((h) => escapeCell(h.label)).join(' | ')} |`)
  lines.push(`| ${headers.map(() => '---').join(' | ')} |`)
  for (const row of rows) {
    const cells = headers.map((h) => {
      const resolved = resolveGenUiValue(row[h.key], scope)
      return escapeCell(str(resolved, '—'))
    })
    lines.push(`| ${cells.join(' | ')} |`)
  }
  return lines.join('\n')
}

function renderElement(id: string, ctx: RenderCtx, headingLevel: number): string {
  if (!id || ctx.visited.has(id)) return ''
  const el = ctx.elements[id]
  if (!el) return ''
  if (!evaluateGenUiCondition(el.visibleWhen ?? el.props?.visibleWhen, ctx.scope)) {
    return ''
  }

  ctx.visited.add(id)
  try {
    const props = (el.props ?? {}) as Obj
    const scope = ctx.scope

    switch (el.type) {
      case 'Stack':
      case 'Grid': {
        return renderChildren(el.children, ctx, headingLevel).join('\n\n')
      }

      case 'Card': {
        const parts: string[] = []
        const eyebrow = rStr(props.eyebrow, scope).trim()
        const title = rStr(props.title, scope).trim()
        const desc = rStr(props.description, scope).trim()
        const detail = rStr(props.detail, scope).trim()
        const tags = Array.isArray(props.tags)
          ? props.tags.map((item) => rStr(item, scope).trim()).filter(Boolean)
          : []
        if (title) {
          parts.push(heading(headingLevel, eyebrow ? `${eyebrow} · ${title}` : title))
        } else if (eyebrow) {
          parts.push(`*${eyebrow}*`)
        }
        if (desc) parts.push(desc)
        if (tags.length > 0) parts.push(`标签：${tags.map((tag) => `\`${tag}\``).join(' ')}`)
        if (detail) parts.push(detail)
        const childHeading = title ? headingLevel + 1 : headingLevel
        parts.push(...renderChildren(el.children, ctx, childHeading))
        return parts.join('\n\n')
      }

      case 'Tabs': {
        const rawTabs = Array.isArray(props.tabs) ? props.tabs : []
        const children = Array.isArray(el.children) ? el.children : []
        if (rawTabs.length === 0) {
          return renderChildren(children, ctx, headingLevel).join('\n\n')
        }
        const sections: string[] = []
        rawTabs.forEach((rawTab, idx) => {
          const label =
            typeof rawTab === 'string'
              ? rawTab
              : rStr((rawTab as Obj | null)?.label, scope, `标签 ${idx + 1}`)
          const childId = children[idx]
          const childBody = childId ? renderElement(childId, ctx, headingLevel + 1) : ''
          const lines = [heading(headingLevel, label)]
          if (childBody) lines.push(childBody)
          sections.push(lines.join('\n\n'))
        })
        return sections.join('\n\n')
      }

      case 'Accordion': {
        const rawItems = Array.isArray(props.items) ? props.items : []
        const children = Array.isArray(el.children) ? el.children : []
        const sections: string[] = []
        rawItems.forEach((rawItem, idx) => {
          const obj = (rawItem ?? {}) as Obj
          const title = rStr(obj.title, scope, `第 ${idx + 1} 项`)
          const badge = rStr(obj.badge, scope)
          const subtitle = rStr(obj.subtitle, scope)
          const content = rStr(obj.content ?? obj.text, scope)
          const headerText = badge ? `${title} [${badge}]` : title
          const parts: string[] = [heading(headingLevel, headerText)]
          if (subtitle) parts.push(`*${subtitle}*`)
          if (content) parts.push(content)
          const childId = children[idx]
          const childBody = childId ? renderElement(childId, ctx, headingLevel + 1) : ''
          if (childBody) parts.push(childBody)
          sections.push(parts.join('\n\n'))
        })
        return sections.join('\n\n')
      }

      case 'Stepper': {
        const rawSteps = Array.isArray(props.steps) ? props.steps : []
        const children = Array.isArray(el.children) ? el.children : []
        const sections: string[] = []
        rawSteps.forEach((rawStep, idx) => {
          const obj = (rawStep ?? {}) as Obj
          const title = rStr(obj.title, scope, `步骤 ${idx + 1}`)
          const badge = rStr(obj.badge, scope)
          const subtitle = rStr(obj.subtitle, scope)
          const desc = rStr(obj.description ?? obj.content, scope)
          const headerText = `${idx + 1}. ${title}${badge ? ` [${badge}]` : ''}`
          const parts: string[] = [heading(headingLevel, headerText)]
          if (subtitle) parts.push(`*${subtitle}*`)
          if (desc) parts.push(desc)
          const childId = children[idx]
          const childBody = childId ? renderElement(childId, ctx, headingLevel + 1) : ''
          if (childBody) parts.push(childBody)
          sections.push(parts.join('\n\n'))
        })
        return sections.join('\n\n')
      }

      case 'Separator': {
        const label = rStr(props.label, scope).trim()
        return label ? `---\n\n**${label}**` : '---'
      }

      case 'Text': {
        const content = rStr(props.content ?? props.text, scope).trim()
        if (!content) return ''
        const variant = str(props.variant, 'body')
        if (variant === 'title') return heading(headingLevel, content)
        if (variant === 'subtitle') return heading(headingLevel + 1, content)
        if (variant === 'muted' || variant === 'caption') return `*${content}*`
        return content
      }

      case 'Badge': {
        const label = rStr(props.label ?? props.text, scope).trim()
        return label ? `\`${label}\`` : ''
      }

      case 'Callout': {
        const title = rStr(props.title, scope).trim()
        const content = rStr(props.content ?? props.text, scope).trim()
        const childBlocks = renderChildren(el.children, ctx, headingLevel + 1)
        const inner = [
          title ? `**${title}**` : '',
          content,
          ...childBlocks,
        ]
          .filter(Boolean)
          .join('\n\n')
        return inner ? quoteBlock(inner) : ''
      }

      case 'Progress': {
        const label = rStr(props.label, scope) || '进度'
        const valueFrom = typeof props.valueFrom === 'string' ? props.valueFrom.trim() : ''
        const rawValue = valueFrom && valueFrom in scope ? scope[valueFrom] : props.value
        const value = rNum(rawValue, scope, 0)
        const max = Math.max(1, rNum(props.max, scope, 100))
        const pct = Math.min(100, Math.max(0, Math.round((value / max) * 100)))
        return `- **${label}**: ${pct}% (${value}/${max})`
      }

      case 'Metric': {
        const label = rStr(props.label, scope)
        const valueFrom = typeof props.valueFrom === 'string' ? props.valueFrom.trim() : ''
        const rawValue = valueFrom && valueFrom in scope ? scope[valueFrom] : props.value
        const value = rStr(rawValue, scope, '—')
        const delta = rStr(props.delta ?? props.change, scope)
        const hint = rStr(props.hint, scope)
        const suffixes = [delta ? `(${delta})` : '', hint ? `— ${hint}` : ''].filter(Boolean).join(' ')
        return `- **${label || '指标'}**: ${value}${suffixes ? ` ${suffixes}` : ''}`
      }

      case 'KeyValue': {
        const rawItems = Array.isArray(props.items) ? props.items : []
        const lines: string[] = []
        for (const rawItem of rawItems) {
          const obj = (rawItem ?? {}) as Obj
          const label = rStr(obj.label ?? obj.key, scope)
          const val = rStr(obj.value, scope, '—')
          const hint = rStr(obj.hint, scope)
          lines.push(`- **${label}**: ${val}${hint ? ` *(${hint})*` : ''}`)
        }
        return lines.join('\n')
      }

      case 'FlipCard': {
        const rawCards = Array.isArray(props.cards)
          ? props.cards
          : props.front !== undefined || props.back !== undefined
            ? [props]
            : []
        const lines: string[] = []
        for (const rawCard of rawCards) {
          const obj = (rawCard ?? {}) as Obj
          const front = rStr(obj.front, scope).trim()
          const back = rStr(obj.back, scope).trim()
          const tag = rStr(obj.tag, scope).trim()
          const hint = rStr(obj.hint, scope).trim()
          const prefix = tag ? `[${tag}] ` : ''
          const line = `- **${prefix}${front}**${back ? `：${back}` : ''}${hint ? ` *(${hint})*` : ''}`
          lines.push(line)
        }
        return lines.join('\n')
      }

      case 'Table': {
        const rawCols = Array.isArray(props.columns) ? props.columns : []
        const rawRows = resolveDataRows(props.rows, scope)
        const headers =
          rawCols.length > 0
            ? rawCols.map((c) => {
                if (typeof c === 'string') return { key: c, label: c }
                const obj = (c ?? {}) as Obj
                const key = str(obj.key)
                return { key, label: str(obj.label ?? obj.key) }
              })
            : rawRows[0]
              ? Object.keys(rawRows[0]).map((k) => ({ key: k, label: k }))
              : []
        const caption = rStr(props.caption, scope).trim() || undefined
        return renderMarkdownTable(headers, rawRows, scope, caption)
      }

      case 'Chart': {
        const title = rStr(props.title, scope).trim()
        const rawData = resolveDataRows(props.data, scope)
        const series = Array.isArray(props.series) ? (props.series as Obj[]) : []
        const xKey = str(props.xKey).trim()
        if (rawData.length === 0 && props.value !== undefined) {
          const val = rStr(props.value, scope).trim()
          const maxVal = rStr(props.max, scope).trim()
          const unit = rStr(props.unit, scope).trim()
          const label = title || '指标'
          return `- **${label}**: ${val}${unit}${maxVal ? ` / ${maxVal}${unit}` : ''}`
        }
        let headers: Array<{ key: string; label: string }> = []
        if (rawData[0]) {
          const yKey = str(props.yKey).trim()
          if (yKey || series.length > 0) {
            const keys = new Set<string>()
            if (xKey) {
              keys.add(xKey)
              headers.push({ key: xKey, label: xKey })
            }
            if (yKey && !series.length && !keys.has(yKey)) {
              headers.push({ key: yKey, label: yKey })
            }
            for (const s of series) {
              const key = str(s?.key).trim()
              if (key && !keys.has(key)) {
                keys.add(key)
                headers.push({ key, label: str(s?.label, key) })
              }
            }
          }
          if (headers.length === 0) {
            headers = Object.keys(rawData[0]).map((k) => ({ key: k, label: k }))
          }
        }
        const table = renderMarkdownTable(headers, rawData, scope)
        if (!title) return table
        return table ? `${heading(headingLevel, title)}\n\n${table}` : heading(headingLevel, title)
      }

      case 'Math': {
        const formula = rStr(props.content ?? props.latex ?? props.tex ?? props.formula, scope).trim()
        if (!formula) return ''
        const display = props.display !== false && props.block !== false
        const label = rStr(props.label, scope).trim()
        const caption = rStr(props.caption, scope).trim()
        const parts: string[] = []
        if (label) parts.push(`**${label}**`)
        parts.push(display ? `$$\n${formula}\n$$` : `$${formula}$`)
        if (caption) parts.push(`*${caption}*`)
        return parts.join('\n\n')
      }

      case 'Compare': {
        const columns = Array.isArray(props.columns) ? (props.columns as Obj[]) : []
        if (columns.length > 0) {
          return columns
            .map((col, idx) => {
              const title = rStr(col.title ?? col.label, scope, `方案 ${idx + 1}`).trim()
              const summary = rStr(col.summary ?? col.description, scope).trim()
              const pts = Array.isArray(col.points)
                ? col.points.map((p) => `- ${rStr(p, scope).trim()}`).filter((l) => l !== '- ')
                : []
              return [heading(headingLevel, title), summary, pts.join('\n')].filter(Boolean).join('\n\n')
            })
            .join('\n\n')
        }
        const items = Array.isArray(props.items)
          ? (props.items as Obj[])
          : Array.isArray(props.rows)
            ? (props.rows as Obj[])
            : []
        if (items.length === 0) return ''
        const leftLabel = rStr(props.leftLabel ?? props.beforeLabel, scope, '方案 A')
        const rightLabel = rStr(props.rightLabel ?? props.afterLabel, scope, '方案 B')
        const rows = items.map((item, idx) => ({
          aspect: rStr(item.aspect ?? item.label ?? item.key, scope, `#${idx + 1}`),
          left: rStr(item.left ?? item.before, scope, '—'),
          right: rStr(item.right ?? item.after, scope, '—'),
          note: rStr(item.note, scope),
        }))
        return renderMarkdownTable(
          [
            { key: 'aspect', label: '维度' },
            { key: 'left', label: leftLabel },
            { key: 'right', label: rightLabel },
            ...(rows.some(row => row.note) ? [{ key: 'note', label: '说明' }] : []),
          ],
          rows,
          scope,
        )
      }

      case 'Matrix': {
        const quadrants = Array.isArray(props.quadrants) ? (props.quadrants as Obj[]) : []
        if (quadrants.length > 0) {
          return quadrants
            .map((q, idx) => {
              const title = rStr(q.title ?? q.label, scope, `象限 ${idx + 1}`).trim()
              const items = Array.isArray(q.items)
                ? q.items.map((it) => `- ${rStr(it, scope).trim()}`).filter((l) => l !== '- ')
                : []
              return [heading(headingLevel, title), items.join('\n')].filter(Boolean).join('\n\n')
            })
            .join('\n\n')
        }
        const rows = Array.isArray(props.rows) ? props.rows.map((r) => rStr(r, scope)) : []
        const columns = Array.isArray(props.columns) ? props.columns.map((c) => rStr(c, scope)) : []
        const cells = Array.isArray(props.cells) ? (props.cells as unknown[][]) : []
        if (rows.length === 0 || columns.length === 0) return ''
        const tableRows = rows.map((rowLabel, ri) => {
          const obj: Obj = { __row: rowLabel }
          columns.forEach((_, ci) => {
            const rawCell = cells[ri]?.[ci]
            const cell = rawCell && typeof rawCell === 'object' ? rawCell as Obj : null
            const value = cell ? cell.label ?? cell.text ?? cell.value : rawCell
            const detail = cell ? rStr(cell.detail ?? cell.note, scope) : ''
            obj[`c${ci}`] = rStr(value, scope, '—') + (detail ? `（${detail}）` : '')
          })
          return obj
        })
        return renderMarkdownTable(
          [{ key: '__row', label: [rStr(props.yAxis, scope), rStr(props.xAxis, scope)].filter(Boolean).join(' / ') }, ...columns.map((c, ci) => ({ key: `c${ci}`, label: c }))],
          tableRows,
          scope,
        )
      }

      case 'Tree': {
        const renderBranch = (raw: unknown, depth: number): string[] => {
          if (!Array.isArray(raw) || depth > 8) return []
          const lines: string[] = []
          const indent = '  '.repeat(depth)
          for (const item of raw) {
            if (typeof item === 'string') {
              lines.push(`${indent}- ${rStr(item, scope).trim()}`)
              continue
            }
            if (!item || typeof item !== 'object') continue
            const obj = item as Obj
            const label = rStr(obj.label ?? obj.title ?? obj.name, scope).trim()
            const detail = rStr(obj.detail ?? obj.description, scope).trim()
            if (label) lines.push(`${indent}- **${label}**${detail ? `：${detail}` : ''}`)
            lines.push(...renderBranch(obj.children ?? obj.items, depth + 1))
          }
          return lines
        }
        return renderBranch(props.items ?? props.nodes, 0).join('\n')
      }

      case 'Quiz': {
        const title = rStr(props.title, scope).trim()
        const questions = Array.isArray(props.questions)
          ? (props.questions as Obj[])
          : Array.isArray(props.items)
            ? (props.items as Obj[])
            : []
        if (questions.length === 0) return ''
        const parts: string[] = []
        if (title) parts.push(heading(headingLevel, title))
        questions.forEach((q, idx) => {
          const prompt = rStr(q.prompt ?? q.question, scope).trim()
          const opts = Array.isArray(q.options)
            ? q.options.map((o) =>
                typeof o === 'string' ? o : rStr((o as Obj | null)?.label ?? (o as Obj | null)?.value, scope),
              )
            : []
          const explanation = rStr(q.explanation, scope).trim()
          const lines = [`${idx + 1}. ${prompt}`]
          opts.forEach((o) => lines.push(`   - ${o}`))
          if (explanation) lines.push(`   - *解析*：${explanation}`)
          parts.push(lines.join('\n'))
        })
        return parts.join('\n\n')
      }

      case 'Evidence': {
        const fields = MONTREE_GEN_UI_LIBRARY.resolveProps('Evidence', hostProps('Evidence', props), scope)
        if (!fields?.excerpt.trim()) return ''
        const excerpt = fields.excerpt.trim()
        const chapter = fields.chapterLabel?.trim() || fields.chapterKey?.trim()
        const note = fields.note?.trim()
        const lines: string[] = []
        if (chapter) lines.push(`> **${chapter}**`)
        lines.push(...excerpt.split(/\r?\n/).map((line) => `> ${line}`))
        if (note) lines.push('', note)
        return lines.join('\n')
      }

      case 'DocPatchPreview': {
        const fields = MONTREE_GEN_UI_LIBRARY.resolveProps('DocPatchPreview', hostProps('DocPatchPreview', props), scope)
        if (!fields?.after.trim()) return ''
        const title = fields.title?.trim()
        const after = fields.after.trim()
        const parts: string[] = []
        if (title) parts.push(heading(headingLevel, title))
        parts.push(after)
        return parts.join('\n\n')
      }

      case 'Diagram': {
        const rawCode = rStr(props.code ?? props.mermaid ?? props.source, scope)
        const cleanCode = rawCode
          .replace(/^```(?:mermaid)?[\r\n]*/i, '')
          .replace(/[\r\n]*```\s*$/, '')
          .trim()
        if (!cleanCode) return ''
        const title = rStr(props.title, scope).trim()
        const caption = rStr(props.caption, scope).trim()
        const parts: string[] = []
        if (title) parts.push(heading(headingLevel, title))
        parts.push(`\`\`\`mermaid\n${cleanCode}\n\`\`\``)
        if (caption) parts.push(`*${caption}*`)
        return parts.join('\n\n')
      }

      case 'SvgVisual': {
        const rawSvg = rStr(props.svg ?? props.code ?? props.markup ?? props.content, scope).trim()
        const title = rStr(props.title, scope).trim()
        const caption = rStr(props.caption, scope).trim()
        if (!rawSvg && !title && !caption) return ''
        const parts: string[] = []
        if (title) parts.push(heading(headingLevel, title))
        parts.push(title ? `[矢量图解：${title}]` : '[矢量图解]')
        if (caption) parts.push(`*${caption}*`)
        return parts.join('\n\n')
      }

      case 'Timeline': {
        const items = Array.isArray(props.items) ? (props.items as Obj[]) : []
        return items
          .map((item) => {
            if (!item) return ''
            const title = rStr(item.title, scope)
            const time = rStr(item.time, scope)
            const subtitle = rStr(item.subtitle, scope)
            const desc = rStr(item.description, scope)
            const head = `- **${time ? `[${time}] ` : ''}${title}**${subtitle ? ` — ${subtitle}` : ''}`
            return desc ? `${head}\n  ${desc}` : head
          })
          .join('\n')
      }

      case 'CodeBlock': {
        const code = str(props.code).trimEnd()
        if (!code) return ''
        const language = str(props.language).trim()
        const title = str(props.title).trim()
        const parts: string[] = []
        if (title) parts.push(`**${title}**`)
        parts.push(`\`\`\`${language}\n${code}\n\`\`\``)
        return parts.join('\n\n')
      }

      case 'Select':
      case 'Segmented': {
        const fieldId = str(props.id, id)
        const label = str(props.label, fieldId)
        const rawOptions = Array.isArray(props.options) ? props.options : []
        const optionLabelMap = new Map<string, string>()
        for (const opt of rawOptions) {
          if (typeof opt === 'string') optionLabelMap.set(opt, opt)
          else if (opt && typeof opt === 'object') {
            const obj = opt as Obj
            const value = str(obj.value ?? obj.label)
            optionLabelMap.set(value, str(obj.label ?? obj.value))
          }
        }
        const current = ctx.state[fieldId] ?? props.defaultValue
        if (Array.isArray(current)) {
          const labels = current.map((v) => optionLabelMap.get(str(v)) ?? str(v)).filter(Boolean)
          return `- **${label}**: ${labels.length > 0 ? labels.join('、') : '未选择'}`
        }
        const valStr = str(current)
        const display = valStr ? (optionLabelMap.get(valStr) ?? valStr) : '未选择'
        return `- **${label}**: ${display}`
      }

      case 'Switch': {
        const fieldId = str(props.id, id)
        const label = str(props.label, fieldId)
        const checked =
          typeof ctx.state[fieldId] === 'boolean'
            ? ctx.state[fieldId]
            : props.defaultValue === true
        return `- **${label}**: ${checked ? '开启' : '关闭'}`
      }

      case 'Slider': {
        const fieldId = str(props.id, id)
        const label = str(props.label, fieldId)
        const min = num(props.min, 0)
        const unit = str(props.unit)
        const val = num(ctx.state[fieldId], num(props.defaultValue, min))
        return `- **${label}**: ${val}${unit}`
      }

      case 'Input': {
        const fieldId = str(props.id, id)
        const label = str(props.label, fieldId)
        const val = str(ctx.state[fieldId], str(props.defaultValue))
        return `- **${label}**: ${val || '—'}`
      }

      case 'Checklist': {
        const fieldId = str(props.id, id)
        const label = str(props.label).trim()
        const rawItems = Array.isArray(props.items) ? props.items : []
        const checked = Array.isArray(ctx.state[fieldId]) ? (ctx.state[fieldId] as unknown[]).map(String) : []
        const lines: string[] = []
        if (label) lines.push(`**${label}**`, '')
        rawItems.forEach((it, idx) => {
          const itemId =
            typeof it === 'string'
              ? String(idx)
              : str((it as Obj | null)?.id ?? (it as Obj | null)?.label, String(idx))
          const itemLabel =
            typeof it === 'string' ? it : str((it as Obj | null)?.label)
          const note =
            typeof it === 'string' ? '' : str((it as Obj | null)?.note)
          const mark = checked.includes(itemId) ? 'x' : ' '
          lines.push(`- [${mark}] ${itemLabel}${note ? ` *(${note})*` : ''}`)
        })
        return lines.join('\n')
      }

      case 'Button':
        return ''

      case 'ActionChips': {
        const stateKey = str(props.stateKey)
        if (!stateKey) return ''
        const label = rStr(props.label, scope).trim() || stateKey
        const current = str(ctx.state[stateKey], str(props.defaultValue))
        return current ? `- **${label}**: ${current}` : ''
      }

      default: {
        const title = rStr(props.title, scope).trim()
        const content = rStr(props.content ?? props.text, scope).trim()
        const parts: string[] = []
        if (title) parts.push(heading(headingLevel, title))
        if (content) parts.push(content)
        parts.push(...renderChildren(el.children, ctx, title ? headingLevel + 1 : headingLevel))
        return parts.join('\n\n')
      }
    }
  } finally {
    ctx.visited.delete(id)
  }
}

/**
 * 将 `PresentGenUi`（`montree_render_ui` 输出）序列化为结构化 Markdown，供复制、写入当前文档或存为知识卡片。
 * 若传入实时交互状态 `currentState`，表达式与勾选清单将按当前状态求值。
 */
export function buildMarkdownFromGenUi(
  result: PresentGenUi,
  currentState?: Record<string, unknown>,
): string {
  const state: Obj = { ...collectInitialGenUiState(result.spec), ...currentState }
  const { scope, diagnostics } = evaluateGenUiComputedDetailed(result.spec.computed, state)
  const parts: string[] = []

  const title = result.title?.trim()
  const summary = result.summary?.trim()
  if (title) parts.push(`# ${title}`)
  const limits = result.spec.truncations ?? []
  if (limits.length) {
    for (const message of new Set(limits.map(issue => issue.message))) {
      parts.push(`> 数据不完整。${message}`)
    }
  }
  if (diagnostics.length) parts.push('> 部分指标暂时无法计算，请检查输入后重新导出。')
  if (summary && summary !== title) parts.push(`> ${summary}`)

  const body = renderElement(
    result.spec.root,
    {
      elements: result.spec.elements,
      state,
      scope,
      visited: new Set<string>(),
    },
    title ? 2 : 1,
  )
  if (body) parts.push(body)

  return parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()
}
