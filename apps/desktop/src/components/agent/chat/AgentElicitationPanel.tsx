import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ExternalLink, ShieldAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import { useAcpUiStore } from '@/stores/acp-ui-store'
import { useElicitationStore, type ElicitationReceipt, type PendingElicitation } from '@/stores/acp/elicitation-store'
import { openElicitationUrl, respondToElicitation } from '@/hooks/agent/useAcpElicitationIngest'
import {
  elicitationOptions,
  validateElicitationContent,
  type ElicitationContent,
  type ElicitationField,
  type ElicitationOption,
  type ElicitationResponse,
  type FormElicitationRequest,
  type UrlElicitationRequest,
} from '../../../../contracts/acp-elicitation'

type PendingFormElicitation = FormElicitationRequest & { threadId: string; runtimeId: string; submitting: boolean }
type PendingUrlElicitation = UrlElicitationRequest & { threadId: string; runtimeId: string; submitting: boolean }

function initialContent(request: PendingFormElicitation): ElicitationContent {
  return Object.fromEntries(
    Object.entries(request.schema.properties ?? {}).flatMap(([key, field]) =>
      field.default == null ? [] : [[key, field.default]],
    ),
  )
}

function ElicitationUrlCard({ request }: { request: PendingUrlElicitation }) {
  const id = useId()
  const [opened, setOpened] = useState(false)
  const [error, setError] = useState<string>()
  const [errorFocusNonce, setErrorFocusNonce] = useState(0)
  const errorRef = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    if (errorFocusNonce > 0 && error) {
      errorRef.current?.focus()
    }
  }, [error, errorFocusNonce])
  let origin = request.url
  try {
    origin = new URL(request.url).origin
  } catch {
    // Keep raw url fallback if malformed.
  }

  const handleOpen = async () => {
    setError(undefined)
    try {
      await openElicitationUrl(request.id)
      setOpened(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法打开链接，请重试')
      requestAnimationFrame(() => errorRef.current?.focus())
    }
  }

  const respond = async (response: ElicitationResponse) => {
    setError(undefined)
    try {
      await respondToElicitation(request.id, response)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '提交失败，请重试')
      requestAnimationFrame(() => errorRef.current?.focus())
    }
  }

  return (
    <Card className="min-w-0 gap-3 rounded-xl py-4 shadow-sm" aria-labelledby={`${id}-title`}>
      <CardHeader className="gap-2 px-4">
        <div className="flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
          <ShieldAlert className="size-3.5 shrink-0" />
          <span>外部链接授权确认 · {origin}</span>
        </div>
        <CardTitle id={`${id}-title`} className="text-sm font-semibold leading-relaxed whitespace-pre-wrap break-words">
          {request.message}
        </CardTitle>
        <CardDescription className="text-xs leading-relaxed">
          请确认来源可信后再在系统浏览器中打开；完成后点击确认或等待 Agent 自动回调。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 px-4">
        <div className="rounded-md border border-border/70 bg-muted/40 px-2.5 py-2 font-mono text-xs break-all select-all">
          {request.url}
        </div>
        {error ? (
          <p ref={errorRef} tabIndex={-1} role="alert" className="rounded-sm text-sm text-destructive outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {error}
          </p>
        ) : null}
      </CardContent>
      <CardFooter className="flex flex-wrap gap-2 px-4">
        <Button
          type="button"
          size="sm"
          variant={opened ? 'outline' : 'default'}
          disabled={request.submitting}
          onClick={() => void handleOpen()}
        >
          <ExternalLink className="size-3.5" />
          在浏览器中打开
        </Button>
        <Button
          type="button"
          size="sm"
          variant={opened ? 'default' : 'secondary'}
          disabled={request.submitting}
          onClick={() => void respond({ action: 'accept' })}
        >
          {request.submitting ? '确认中…' : '已完成 / 同意继续'}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={request.submitting} onClick={() => void respond({ action: 'decline' })}>
          拒绝
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={request.submitting} onClick={() => void respond({ action: 'cancel' })}>
          取消
        </Button>
      </CardFooter>
    </Card>
  )
}

/**
 * 表单内直选控件：单选点一下即选中（可随时改选，非必填可再次点击或点「清除」取消）；
 * 多选直接勾选/取消，无需额外「确认选择 + 重新选择」二段锁定摩擦。
 */
function DirectOptionPicker({
  options,
  multiple,
  required,
  disabled,
  labelId,
  descriptionId,
  minItems,
  maxItems,
  selectedIds,
  onChange,
}: {
  options: ElicitationOption[]
  multiple: boolean
  required: boolean
  disabled: boolean
  labelId: string
  descriptionId?: string
  minItems?: number | null
  maxItems?: number | null
  selectedIds: string[]
  onChange: (nextIds: string[]) => void
}) {
  const max = multiple && maxItems != null ? maxItems : options.length
  const min = multiple && minItems != null ? minItems : 0

  const handleToggle = (optionId: string) => {
    if (disabled) return
    if (!multiple) {
      if (selectedIds[0] === optionId) {
        if (!required) onChange([])
      } else {
        onChange([optionId])
      }
      return
    }
    if (selectedIds.includes(optionId)) {
      onChange(selectedIds.filter((item) => item !== optionId))
      return
    }
    if (selectedIds.length >= max) return
    onChange([...selectedIds, optionId])
  }

  return (
    <div className="space-y-1.5">
      <div
        role="group"
        data-slot="option-list"
        aria-labelledby={labelId}
        aria-describedby={descriptionId}
        data-testid="elicitation-option-picker"
        className="flex flex-col gap-1.5 rounded-xl border border-border/70 bg-card p-1.5"
      >
        {options.map((option) => {
          const isSelected = selectedIds.includes(option.const)
          const atLimit = multiple && !isSelected && selectedIds.length >= max
          return (
            <button
              key={option.const}
              type="button"
              {...(multiple
                ? { role: 'checkbox' as const, 'aria-checked': isSelected }
                : { 'aria-pressed': isSelected })}
              disabled={disabled || atLimit}
              onClick={() => handleToggle(option.const)}
              className={cn(
                'flex w-full cursor-pointer items-start gap-2.5 rounded-lg border px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45',
                isSelected
                  ? 'border-primary/60 bg-muted text-foreground'
                  : 'border-transparent bg-card text-foreground hover:border-border hover:bg-accent/50',
              )}
            >
              <span
                aria-hidden
                className={cn(
                  'mt-0.5 flex size-4 shrink-0 items-center justify-center border transition-colors',
                  multiple ? 'rounded-[4px]' : 'rounded-full',
                  isSelected
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-muted-foreground/40 bg-background',
                )}
              >
                {isSelected ? (
                  multiple ? (
                    <Check className="size-3" />
                  ) : (
                    <span className="size-1.5 rounded-full bg-primary-foreground" />
                  )
                ) : null}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-sm font-medium leading-5 break-words">{option.title}</span>
                {option.description ? (
                  <span className="text-xs leading-4 text-secondary-foreground break-words">
                    {option.description}
                  </span>
                ) : null}
              </span>
            </button>
          )
        })}
      </div>
      <div className="flex items-center justify-between gap-2 px-0.5 text-[11px] text-muted-foreground">
        <span>
          {multiple
            ? `已选 ${selectedIds.length} 项${min > 0 ? ` · 至少 ${min} 项` : ''}${maxItems != null ? ` · 最多 ${maxItems} 项` : ''}`
            : selectedIds.length > 0
              ? '点其他选项可直接切换'
              : '点击选项立即选择'}
        </span>
        {!required && selectedIds.length > 0 ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange([])}
            className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
          >
            清除
          </button>
        ) : null}
      </div>
    </div>
  )
}

function ElicitationForm({ request }: { request: PendingFormElicitation }) {
  const id = useId()
  const [content, setContent] = useState(() => initialContent(request))
  const [error, setError] = useState<string>()
  const [errorFocusNonce, setErrorFocusNonce] = useState(0)
  const errorRef = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    if (errorFocusNonce > 0 && error) {
      errorRef.current?.focus()
    }
  }, [error, errorFocusNonce])
  const setValue = (key: string, value: ElicitationContent[string] | undefined) => {
    setContent((previous) => {
      const next = { ...previous }
      if (value === undefined) delete next[key]
      else Object.defineProperty(next, key, { value, enumerable: true, writable: true, configurable: true })
      return next
    })
    setError(undefined)
  }
  const respond = async (response: ElicitationResponse) => {
    if (response.action === 'accept') {
      const invalid = validateElicitationContent(request.schema, response.content)
      if (invalid) {
        setError(invalid)
        setErrorFocusNonce((n) => n + 1)
        return
      }
    }
    try {
      await respondToElicitation(request.id, response)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '提交失败，请重试')
    }
  }
  const renderField = (key: string, field: ElicitationField, index: number) => {
    const fieldId = `${id}-${index}`
    const options = elicitationOptions(field)
    const value = content[key]
    const required = Boolean(request.schema.required?.includes(key))
    const selectedIds = Array.isArray(value)
      ? value
      : typeof value === 'string'
        ? [value]
        : []
    return (
      <div key={key} className="min-w-0 space-y-2">
        <Label id={`${fieldId}-label`} htmlFor={fieldId} className="text-sm font-medium">
          {field.title || key}{required ? '（必填）' : ''}
        </Label>
        {field.description ? (
          <p id={`${fieldId}-description`} className="text-sm text-secondary-foreground">
            {field.description}
          </p>
        ) : null}
        {options ? (
          <DirectOptionPicker
            options={options}
            multiple={field.type === 'array'}
            required={required}
            disabled={request.submitting}
            labelId={`${fieldId}-label`}
            descriptionId={field.description ? `${fieldId}-description` : undefined}
            minItems={field.minItems}
            maxItems={field.maxItems}
            selectedIds={selectedIds}
            onChange={(ids) => {
              if (field.type === 'array') {
                setValue(key, ids.length > 0 || required ? ids : undefined)
              } else {
                setValue(key, ids[0])
              }
            }}
          />
        ) : field.type === 'boolean' ? (
          <div className="flex items-center gap-2">
            <Checkbox
              id={fieldId}
              checked={value === true}
              disabled={request.submitting}
              onCheckedChange={(checked) => setValue(key, checked === true)}
            />
            <Label htmlFor={fieldId} className="text-sm">是</Label>
            {value === undefined ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={request.submitting}
                onClick={() => setValue(key, false)}
              >
                选择否
              </Button>
            ) : null}
          </div>
        ) : (
          <Input
            id={fieldId}
            name={key}
            autoComplete="off"
            spellCheck={field.format === 'email' || field.format === 'uri' ? false : undefined}
            aria-describedby={field.description ? `${fieldId}-description` : undefined}
            aria-required={required}
            className="h-9 text-sm"
            type={
              field.type === 'number' || field.type === 'integer'
                ? 'number'
                : field.format === 'email'
                  ? 'email'
                  : field.format === 'date'
                    ? 'date'
                    : field.format === 'uri'
                      ? 'url'
                      : 'text'
            }
            step={field.type === 'integer' ? 1 : 'any'}
            min={field.minimum ?? undefined}
            max={field.maximum ?? undefined}
            minLength={field.minLength ?? undefined}
            maxLength={field.maxLength ?? undefined}
            placeholder={field.format === 'date-time' ? '例如 2026-11-08T12:00:00+08:00…' : undefined}
            value={typeof value === 'string' || typeof value === 'number' ? value : ''}
            disabled={request.submitting}
            onChange={(event) =>
              setValue(
                key,
                event.target.value === ''
                  ? required && field.type === 'string' && !field.minLength
                    ? ''
                    : undefined
                  : field.type === 'number' || field.type === 'integer'
                    ? Number(event.target.value)
                    : event.target.value,
              )
            }
          />
        )}
      </div>
    )
  }
  return (
    <Card className="min-w-0 gap-4 rounded-xl py-4 shadow-sm" aria-labelledby={`${id}-title`}>
      <CardHeader className="gap-2 px-4">
        <CardTitle id={`${id}-title`} className="text-sm font-semibold leading-relaxed whitespace-pre-wrap break-words">
          {request.message}
        </CardTitle>
        {request.schema.title ? <CardDescription className="text-sm">{request.schema.title}</CardDescription> : null}
        {request.schema.description ? <CardDescription className="text-sm">{request.schema.description}</CardDescription> : null}
      </CardHeader>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void respond({ action: 'accept', content })
        }}
      >
        <CardContent className="space-y-4 px-4">
          <fieldset disabled={request.submitting} className="min-w-0 space-y-4">
            {Object.entries(request.schema.properties ?? {}).map(([key, field], index) =>
              renderField(key, field, index),
            )}
          </fieldset>
          {error ? (
            <p
              ref={errorRef}
              tabIndex={-1}
              role="alert"
              className="rounded-sm text-sm text-destructive outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {error}
            </p>
          ) : null}
        </CardContent>
        <CardFooter className="mt-4 flex flex-wrap gap-2 px-4">
          <Button type="submit" size="sm" disabled={request.submitting}>
            {request.submitting ? '提交中…' : '提交回答'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={request.submitting}
            onClick={() => void respond({ action: 'decline' })}
          >
            拒绝回答
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={request.submitting}
            onClick={() => void respond({ action: 'cancel' })}
          >
            取消
          </Button>
        </CardFooter>
      </form>
    </Card>
  )
}

function renderReceiptStatus(receipt: ElicitationReceipt): string {
  if (receipt.request.mode === 'url') {
    if (receipt.completed) return '已完成外部验证'
    if (receipt.response?.action === 'accept') return '已同意外部链接交互'
    if (receipt.response?.action === 'decline') return '已拒绝外部链接'
    return '链接请求已取消或结束'
  }
  const schema = receipt.request.schema
  if (receipt.response?.action === 'accept') {
    const entries = Object.entries(receipt.response.content ?? {}).map(([key, value]) => {
      const field = schema.properties?.[key]
      const options = field ? elicitationOptions(field) : undefined
      const label = (text: string) => options?.find((option) => option.const === text)?.title ?? text
      return `${field?.title || key}：${
        Array.isArray(value)
          ? value.map(label).join('、')
          : typeof value === 'boolean'
            ? value
              ? '是'
              : '否'
            : label(String(value))
      }`
    })
    return `已回答：${entries.join('；')}`
  }
  return receipt.response?.action === 'decline' ? '已拒绝回答' : '提问已取消或结束'
}

/** Shared by docked and floating chat; one host-owned request can only settle once. */
export function AgentElicitationPanel() {
  const threadId = useAcpUiStore((state) => state.activeThreadId)
  const requests = useElicitationStore((state) => state.pending)
  const receipts = useElicitationStore((state) => state.receipts)
  const pending = requests.filter((item) => item.threadId === threadId)
  const receipt = receipts.findLast((item) => item.request.threadId === threadId)
  if (!pending.length && !receipt) return null
  return (
    <section aria-label="助手提问" className="max-h-96 shrink overflow-y-auto px-3 py-2">
      <div className="mx-auto w-full max-w-prose space-y-3">
        {pending.length > 1 ? (
          <div className="flex items-center justify-between px-1 text-[11px] font-medium text-muted-foreground">
            <span>当前对话有 {pending.length} 项待回答提问</span>
          </div>
        ) : null}
        {pending.map((request: PendingElicitation) =>
          request.mode === 'url' ? (
            <ElicitationUrlCard key={request.id} request={request} />
          ) : (
            <ElicitationForm key={request.id} request={request} />
          ),
        )}
        {!pending.length && receipt ? (
          <Card className="gap-2 rounded-xl p-4 shadow-sm">
            <p className="text-sm font-medium break-words">{receipt.request.message}</p>
            <p role="status" className="text-sm text-secondary-foreground break-words">
              {renderReceiptStatus(receipt)}
            </p>
          </Card>
        ) : null}
      </div>
    </section>
  )
}
