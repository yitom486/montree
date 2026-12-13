// Layout reference: beui.dev/components/agents/prompt-input (MIT © 2026 Saurabh Chauhan), see LICENSE.beui.
import { PromptInput, PromptInputTextarea, PromptInputFooter, PromptInputSubmit, PromptInputAttachmentBridge, PromptInputAttachments, PromptInputAttachment } from '@/components/ai-elements/prompt-input'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useChatComposerController } from '@yitom/chat-ui'
import { useAcpUiStore, type AcpQueuedPrompt } from '@/stores/acp-ui-store'
import { fileApi } from '@/api/file-api'
import { getDroppedFilePath } from '@/api/file-drop-api'
import { extractClipboardImage } from '@/lib/editor/codemirror-paste-image'
import {
  ACP_MAX_AUDIO_BYTES,
  ACP_MAX_EMBEDDED_TEXT_BYTES,
  ACP_MAX_IMAGE_BYTES,
  toFileUri,
  attachmentToMessageMeta,
  blobToBase64,
  buildAcpPromptBlocks,
  dataTransferHasWorkspacePaths,
  fileNameFromPath,
  isAudioMimeType,
  isEmbeddableTextMimeType,
  isImageMimeType,
  isPathInsideWorkspace,
  mimeFromFileName,
  newAttachmentId,
  normalizePathForCompare,
  readWorkspacePathsFromDataTransfer,
  type AcpMessageAttachment,
  type ComposerAttachment,
} from '@/lib/agent/acp-composer'
import { cn } from '@/lib/utils'
import { isOk } from '@montree/contracts'
import type { AcpContentBlock, AcpPromptCapabilities } from '@yitom/contracts'
import { toast } from 'sonner'
import { ArrowUp, CornerDownLeft, ListPlus, Loader2, Pencil, Square, X, Zap } from 'lucide-react'
import { AgentContextMenu } from '@/components/agent/chat/AgentContextMenu'
import type { AcpAvailableCommandItem } from '../../../contracts/acp'
import {
  applySlashCommand,
  filterAvailableCommands,
  matchSlashCommandQuery,
} from '@/lib/agent/acp-slash-commands'

export interface AgentComposerSubmitPayload {
  text: string
  prompt: AcpContentBlock[]
  messageAttachments: AcpMessageAttachment[]
}

interface AgentComposerProps {
  disabled: boolean
  prompting: boolean
  canSteer?: boolean
  canQueue?: boolean
  canInterruptSteer?: boolean
  workspaceRoot?: string
  promptCapabilities: AcpPromptCapabilities
  availableCommands?: readonly AcpAvailableCommandItem[]
  queuedPrompts?: readonly AcpQueuedPrompt[]
  draft: string
  onDraftChange: (value: string) => void
  onSubmit: (payload: AgentComposerSubmitPayload) => void
  onSteer?: (payload: AgentComposerSubmitPayload) => boolean | void | Promise<boolean | void>
  onQueue?: (payload: AgentComposerSubmitPayload) => boolean | void
  onPromoteQueued?: (id: string) => boolean | void | Promise<boolean | void>
  onEditQueued?: (id: string) => void
  onRemoveQueued?: (id: string) => void
  onClearQueued?: () => void
  onCancel: () => void
  toolbarStart: ReactNode
}

export function AgentComposer({
  disabled,
  prompting,
  canSteer = false,
  canQueue = false,
  canInterruptSteer = false,
  workspaceRoot,
  promptCapabilities,
  availableCommands = [],
  queuedPrompts = [],
  draft,
  onDraftChange,
  onSubmit,
  onSteer,
  onQueue,
  onPromoteQueued,
  onEditQueued,
  onRemoveQueued,
  onClearQueued,
  onCancel,
  toolbarStart,
}: AgentComposerProps) {
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([])
  const [cancelling, setCancelling] = useState(false)
  const [steering, setSteering] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const attachmentsRef = useRef(attachments)
  attachmentsRef.current = attachments
  const steeringRef = useRef(false)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const composerFocusNonce = useAcpUiStore((state) => state.composerFocusNonce)

  useEffect(() => {
    if (!prompting) setCancelling(false)
  }, [prompting])

  const submitPayload = useCallback(() => {
    const prompt = buildAcpPromptBlocks({
      text: draft,
      attachments,
      promptCapabilities,
    })
    if (prompt.length === 0) {
      toast.error('没有可发送的内容')
      return false
    }

    onSubmit({
      text: draft.trim(),
      prompt,
      messageAttachments: attachments.map(attachmentToMessageMeta),
    })
    // previewUrl 交给气泡展示，此处不 revoke
    setAttachments([])
  }, [
    attachments,
    draft,
    onSubmit,
    promptCapabilities,
  ])

  const hasDraftContent = draft.trim().length > 0 || attachments.length > 0

  const hasSteerableDraft =
    prompting &&
    canSteer &&
    !disabled &&
    !steering &&
    Boolean(onSteer) &&
    hasDraftContent

  const hasInterruptSteerableDraft =
    prompting &&
    !canSteer &&
    canInterruptSteer &&
    !disabled &&
    !steering &&
    Boolean(onSteer) &&
    hasDraftContent

  const hasQueueableDraft =
    prompting &&
    canQueue &&
    !disabled &&
    !steering &&
    Boolean(onQueue) &&
    hasDraftContent

  const submitQueue = useCallback(() => {
    if (!onQueue || disabled || steeringRef.current) return false
    const submittedDraft = draft
    const submittedAttachments = attachments
    const prompt = buildAcpPromptBlocks({
      text: submittedDraft,
      attachments: submittedAttachments,
      promptCapabilities,
    })
    if (prompt.length === 0) return false
    const result = onQueue({
      text: submittedDraft.trim(),
      prompt,
      messageAttachments: submittedAttachments.map(attachmentToMessageMeta),
    })
    if (result !== false) {
      if (draftRef.current === submittedDraft) onDraftChange('')
      if (submittedAttachments.length > 0) {
        const ids = new Set(submittedAttachments.map((a) => a.id))
        setAttachments((prev) => prev.filter((a) => !ids.has(a.id)))
      }
    }
    return result !== false
  }, [attachments, disabled, draft, onDraftChange, onQueue, promptCapabilities])

  const submitSteer = useCallback(() => {
    if (!onSteer || disabled || steeringRef.current) return false
    const submittedDraft = draft
    const submittedAttachments = attachments
    const prompt = buildAcpPromptBlocks({
      text: submittedDraft,
      attachments: submittedAttachments,
      promptCapabilities,
    })
    if (prompt.length === 0) return false
    const clearSubmittedSteer = () => {
      for (const att of submittedAttachments) {
        if (att.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(att.previewUrl)
      }
      if (!mountedRef.current) return
      if (draftRef.current === submittedDraft) onDraftChange('')
      if (submittedAttachments.length > 0) {
        const ids = new Set(submittedAttachments.map((a) => a.id))
        setAttachments((prev) => prev.filter((a) => !ids.has(a.id)))
      }
    }
    const result = onSteer({
      text: submittedDraft.trim(),
      prompt,
      messageAttachments: submittedAttachments.map(attachmentToMessageMeta),
    })
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      steeringRef.current = true
      setSteering(true)
      void Promise.resolve(result)
        .then((ok) => {
          if (ok !== false) clearSubmittedSteer()
        })
        .finally(() => {
          steeringRef.current = false
          if (mountedRef.current) setSteering(false)
        })
      return true
    }
    if (result !== false) {
      clearSubmittedSteer()
    }
    return true
  }, [attachments, disabled, draft, onDraftChange, onSteer, promptCapabilities])

  const { canSend, submit, stop, textareaRef, focusEnd: focusComposerEnd } = useChatComposerController({
    value: draft,
    onValueChange: onDraftChange,
    disabled,
    running: prompting,
    hasAttachments: attachments.length > 0,
    onSubmit: submitPayload,
    onStop: onCancel,
  })

  useEffect(() => {
    if (composerFocusNonce === 0) return
    focusComposerEnd()
  }, [composerFocusNonce, focusComposerEnd])

  const [slashIndex, setSlashIndex] = useState(0)
  const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null)
  const slashQuery = useMemo(() => matchSlashCommandQuery(draft), [draft])
  const slashMatches = useMemo(() => {
    if (slashQuery === null || availableCommands.length === 0) return []
    return filterAvailableCommands(availableCommands, slashQuery)
  }, [availableCommands, slashQuery])
  const slashMenuOpen =
    !disabled &&
    slashQuery !== null &&
    slashDismissedFor !== draft &&
    slashMatches.length > 0

  useEffect(() => {
    setSlashIndex(0)
    if (slashQuery === null) {
      setSlashDismissedFor(null)
    }
  }, [slashQuery, slashMatches.length])

  const handleSelectSlashCommand = useCallback(
    (command: AcpAvailableCommandItem) => {
      setSlashDismissedFor(null)
      onDraftChange(applySlashCommand(command))
      focusComposerEnd()
    },
    [focusComposerEnd, onDraftChange],
  )


  useEffect(() => {
    return () => {
      for (const att of attachmentsRef.current) {
        if (att.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(att.previewUrl)
      }
    }
  }, [])

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => {
      const target = prev.find((a) => a.id === id)
      if (target?.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(target.previewUrl)
      return prev.filter((a) => a.id !== id)
    })
  }, [])

  const addAttachments = useCallback(
    (next: ComposerAttachment[]) => {
      if (next.length === 0) return
      setAttachments((prev) => {
        const seen = new Set(
          prev
            .map((a) => a.absolutePath)
            .filter((p): p is string => Boolean(p))
            .map(normalizePathForCompare),
        )
        const merged = [...prev]
        for (const att of next) {
          const key = att.absolutePath ? normalizePathForCompare(att.absolutePath) : ''
          if (key && seen.has(key)) {
            if (att.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(att.previewUrl)
            continue
          }
          if (key) seen.add(key)
          merged.push(att)
        }
        return merged
      })
      focusComposerEnd()
    },
    [focusComposerEnd],
  )

  const maybeReadEmbeddedText = useCallback(
    async (absolutePath: string, mimeType: string, sizeHint?: number): Promise<string | undefined> => {
      if (promptCapabilities.embeddedContext !== true || !isEmbeddableTextMimeType(mimeType)) {
        return undefined
      }
      if (typeof sizeHint === 'number' && sizeHint > ACP_MAX_EMBEDDED_TEXT_BYTES) {
        return undefined
      }
      try {
        const res = await fileApi.readFile(absolutePath)
        if (!isOk(res)) return undefined
        if (new TextEncoder().encode(res.value.content).byteLength > ACP_MAX_EMBEDDED_TEXT_BYTES) {
          return undefined
        }
        return res.value.content
      } catch {
        return undefined
      }
    },
    [promptCapabilities.embeddedContext],
  )

  const ingestWorkspacePaths = useCallback(
    async (paths: string[]) => {
      if (!workspaceRoot?.trim()) {
        toast.error('请先打开工作区后再附加文件')
        return
      }

      const next: ComposerAttachment[] = []
      for (const absolutePath of paths) {
        if (!isPathInsideWorkspace(absolutePath, workspaceRoot)) {
          toast.error(`文件须在工作区内：${fileNameFromPath(absolutePath)}`)
          continue
        }
        const name = fileNameFromPath(absolutePath)
        const mime = mimeFromFileName(name)
        const embeddedText = await maybeReadEmbeddedText(absolutePath, mime)
        next.push({
          id: newAttachmentId(),
          kind: isImageMimeType(mime) ? 'image' : 'file',
          name,
          mimeType: mime,
          absolutePath,
          ...(embeddedText !== undefined ? { embeddedText } : {}),
        })
      }
      addAttachments(next)
    },
    [addAttachments, maybeReadEmbeddedText, workspaceRoot],
  )

  const ingestImageBlob = useCallback(
    async (blob: Blob, mimeType: string, nameHint?: string) => {
      if (!isImageMimeType(mimeType)) {
        toast.error('不支持的图片格式')
        return
      }
      if (blob.size > ACP_MAX_IMAGE_BYTES) {
        toast.error('图片过大（上限 8MB）')
        return
      }

      const base64 = await blobToBase64(blob)
      const previewUrl = URL.createObjectURL(blob)
      const name = nameHint ?? `paste-${Date.now()}.${mimeType.split('/')[1] ?? 'png'}`
      const canImage = promptCapabilities.image === true

      let absolutePath: string | undefined
      if (!canImage) {
        if (!workspaceRoot?.trim()) {
          URL.revokeObjectURL(previewUrl)
          toast.error('请先打开工作区后再附加图片')
          return
        }
        const saved = await fileApi.savePastedImage({
          workspaceRoot,
          base64,
          mimeType,
        })
        if (!isOk(saved)) {
          URL.revokeObjectURL(previewUrl)
          toast.error(saved.error.message)
          return
        }
        absolutePath = saved.value.absolutePath
      }

      addAttachments([
        {
          id: newAttachmentId(),
          kind: 'image',
          name,
          mimeType,
          size: blob.size,
          previewUrl,
          base64: canImage ? base64 : undefined,
          absolutePath,
        },
      ])
    },
    [addAttachments, promptCapabilities.image, workspaceRoot],
  )

  const ingestDroppedFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList)
      if (files.length === 0) return

      for (const file of files) {
        const path = getDroppedFilePath(file)
        const mime = file.type || mimeFromFileName(file.name)

        if (isImageMimeType(mime)) {
          if (file.size > ACP_MAX_IMAGE_BYTES) {
            toast.error(`${file.name} 过大（上限 8MB）`)
            continue
          }
          if (
            promptCapabilities.image !== true &&
            path &&
            workspaceRoot?.trim() &&
            isPathInsideWorkspace(path, workspaceRoot)
          ) {
            addAttachments([
              {
                id: newAttachmentId(),
                kind: 'image',
                name: file.name,
                mimeType: mime,
                absolutePath: path,
                size: file.size,
                previewUrl: URL.createObjectURL(file),
              },
            ])
            continue
          }
          await ingestImageBlob(file, mime, file.name)
          continue
        }

        if (isAudioMimeType(mime) && promptCapabilities.audio === true) {
          if (file.size > ACP_MAX_AUDIO_BYTES) {
            toast.error(`${file.name} 过大（音频上限 16MB）`)
            continue
          }
          const base64 = await blobToBase64(file)
          addAttachments([
            {
              id: newAttachmentId(),
              kind: 'file',
              name: file.name,
              mimeType: mime,
              ...(path && workspaceRoot?.trim() && isPathInsideWorkspace(path, workspaceRoot)
                ? { absolutePath: path }
                : {}),
              size: file.size,
              base64,
            },
          ])
          continue
        }

        if (!path) {
          toast.error(`无法获取 ${file.name} 的本地路径`)
          continue
        }
        if (!workspaceRoot?.trim()) {
          toast.error('请先打开工作区后再附加文件')
          continue
        }
        if (!isPathInsideWorkspace(path, workspaceRoot)) {
          toast.error(`文件须在工作区内：${file.name}`)
          continue
        }

        const embeddedText = await maybeReadEmbeddedText(path, mime, file.size)
        addAttachments([
          {
            id: newAttachmentId(),
            kind: 'file',
            name: file.name,
            mimeType: mime,
            absolutePath: path,
            size: file.size,
            ...(embeddedText !== undefined ? { embeddedText } : {}),
          },
        ])
      }
    },
    [
      addAttachments,
      ingestImageBlob,
      maybeReadEmbeddedText,
      promptCapabilities.audio,
      promptCapabilities.image,
      workspaceRoot,
    ],
  )


  return (
    <div className="space-y-1.5">
      {queuedPrompts.length > 0 ? (
        <div
          data-slot="agent-queued-prompts"
          aria-label="待发送队列"
          className="rounded-xl border border-border/70 bg-muted/30 px-2.5 py-1.5 text-[11px]"
        >
          <div className="mb-1 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1.5 font-medium text-foreground/85">
              <span>待发送队列（{queuedPrompts.length}）</span>
              <span className="font-normal text-muted-foreground">
                {prompting ? '当前回复结束后自动发送' : '已暂停 · 可手动发送'}
              </span>
            </span>
            {queuedPrompts.length > 1 && onClearQueued ? (
              <button
                type="button"
                onClick={onClearQueued}
                className="cursor-pointer rounded px-1 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                清空
              </button>
            ) : null}
          </div>
          <div className="max-h-32 space-y-1 overflow-y-auto">
            {queuedPrompts.map((item, idx) => {
              const preview =
                item.text.trim() ||
                (item.messageAttachments.length > 0
                  ? `[${item.messageAttachments.length} 个附件]`
                  : '（空消息）')
              const promoteTitle = prompting
                ? canSteer
                  ? '立即插队：从队列摘出并注入当前回合'
                  : '立即插队：从队列摘出、打断当前回合并立即发送'
                : '立即发送此排队消息'
              return (
                <div
                  key={item.id}
                  data-queued-id={item.id}
                  className="flex items-center justify-between gap-1.5 rounded-lg border border-border/50 bg-background/80 px-2 py-1"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                      #{idx + 1}
                    </span>
                    <span className="truncate text-[11px] text-foreground" title={preview}>
                      {preview}
                    </span>
                    {item.text.trim() && item.messageAttachments.length > 0 ? (
                      <span className="shrink-0 rounded bg-muted px-1 py-0.2 text-[9.5px] text-muted-foreground">
                        +{item.messageAttachments.length} 附件
                      </span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {onPromoteQueued ? (
                      <button
                        type="button"
                        disabled={disabled || steering}
                        aria-label={prompting ? '插队此消息' : '立即发送此消息'}
                        title={promoteTitle}
                        onClick={() => void onPromoteQueued(item.id)}
                        className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-primary transition-colors hover:bg-primary/10 disabled:pointer-events-none disabled:opacity-40"
                      >
                        <Zap className="size-2.5" />
                        <span>{prompting ? '插队' : '发送'}</span>
                      </button>
                    ) : null}
                    {onEditQueued ? (
                      <button
                        type="button"
                        aria-label="编辑排队消息"
                        title="退回输入框编辑"
                        onClick={() => onEditQueued(item.id)}
                        className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <Pencil className="size-2.5" />
                      </button>
                    ) : null}
                    {onRemoveQueued ? (
                      <button
                        type="button"
                        aria-label="移除排队消息"
                        title="从队列移除"
                        onClick={() => onRemoveQueued(item.id)}
                        className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
                      >
                        <X className="size-3" />
                      </button>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      ) : null}
    <AgentContextMenu textareaRef={textareaRef} onDraftChange={onDraftChange}>
    <PromptInput onSubmit={() => { submit() }}
      data-slot="agent-composer"
      className={cn(
        'relative min-w-0 [&_[data-slot=input-group]]:rounded-2xl [&_[data-slot=input-group]]:border-border/70 [&_[data-slot=input-group]]:bg-card/75 [&_[data-slot=input-group]]:shadow-sm',
        dragOver && 'border-emerald-500/60 ring-2 ring-emerald-500/20',
      )}
      onDragEnter={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (disabled) return
        const hasWorkspace = dataTransferHasWorkspacePaths(e.dataTransfer)
        const hasFiles = e.dataTransfer.types.includes('Files')
        if (hasWorkspace || hasFiles) setDragOver(true)
      }}
      onDragOver={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (disabled) return
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(e) => {
        e.preventDefault()
        if (e.currentTarget.contains(e.relatedTarget as Node)) return
        setDragOver(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        setDragOver(false)
        if (disabled) return
        const workspacePaths = readWorkspacePathsFromDataTransfer(e.dataTransfer)
        if (workspacePaths.length > 0) {
          ingestWorkspacePaths(workspacePaths)
          focusComposerEnd()
          return
        }
        void ingestDroppedFiles(e.dataTransfer.files).finally(() => {
          focusComposerEnd()
        })
      }}
    >
      {dragOver ? (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-emerald-500/10 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
          松开以附加文件引用
        </div>
      ) : null}

      <PromptInputAttachmentBridge
        files={attachments.map(att => ({ id: att.id, type: 'file' as const, filename: att.name, mediaType: att.mimeType, url: att.previewUrl ?? (att.absolutePath ? toFileUri(att.absolutePath) : '') }))}
        add={files => { void ingestDroppedFiles(Array.from(files)) }}
        remove={removeAttachment}
        clear={() => attachments.forEach(att => removeAttachment(att.id))}
      >
        <PromptInputAttachments className="gap-1.5 px-2 py-1">
          {att => <PromptInputAttachment data={att} className="max-w-full" />}
        </PromptInputAttachments>
      {slashMenuOpen ? (
        <div
          role="listbox"
          aria-label="可用斜杠命令"
          className="absolute right-0 bottom-full left-0 z-30 mb-1.5 max-h-52 overflow-y-auto rounded-xl border border-border/70 bg-popover p-1 shadow-lg"
        >
          {slashMatches.map((cmd, idx) => {
            const active = idx === Math.min(slashIndex, slashMatches.length - 1)
            return (
              <button
                key={cmd.name}
                type="button"
                role="option"
                aria-selected={active}
                onMouseEnter={() => setSlashIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault()
                  handleSelectSlashCommand(cmd)
                }}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
                  active
                    ? 'bg-accent text-accent-foreground'
                    : 'text-foreground hover:bg-muted/70',
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="font-mono font-medium">/{cmd.name}</span>
                  {cmd.input?.hint ? (
                    <span className="truncate rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                      {cmd.input.hint}
                    </span>
                  ) : null}
                </span>
                {cmd.description ? (
                  <span className="max-w-[55%] truncate text-[11px] text-muted-foreground">
                    {cmd.description}
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      ) : null}

      <div
        className="w-full"
        onKeyDownCapture={(e) => {
          if (e.nativeEvent.isComposing) return
          if (!slashMenuOpen) {
            if (e.key === 'Enter' && !e.shiftKey) {
              if (hasSteerableDraft) {
                if ((e.altKey || e.ctrlKey || e.metaKey) && hasQueueableDraft) {
                  e.preventDefault()
                  e.stopPropagation()
                  submitQueue()
                } else {
                  e.preventDefault()
                  e.stopPropagation()
                  submitSteer()
                }
              } else if (hasInterruptSteerableDraft && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                e.stopPropagation()
                submitSteer()
              } else if (hasQueueableDraft) {
                e.preventDefault()
                e.stopPropagation()
                submitQueue()
              }
            }
            return
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            e.stopPropagation()
            setSlashIndex((prev) => (prev + 1) % slashMatches.length)
            return
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault()
            e.stopPropagation()
            setSlashIndex((prev) => (prev - 1 + slashMatches.length) % slashMatches.length)
            return
          }
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            setSlashDismissedFor(draft)
            return
          }
          if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
            const picked = slashMatches[Math.min(slashIndex, slashMatches.length - 1)]
            if (!picked) return
            e.preventDefault()
            e.stopPropagation()
            handleSelectSlashCommand(picked)
          }
        }}
      >
      <PromptInputTextarea
        ref={textareaRef}
        className="min-h-16 max-h-40 w-full resize-none overflow-y-auto bg-transparent px-3 py-2.5 text-[13px] leading-relaxed outline-none placeholder:text-muted-foreground/60 disabled:opacity-50"
        aria-label="输入消息，Enter 发送，Shift+Enter 换行"
        placeholder={
          disabled
            ? '暂不可发送（等待连接或认证完成）'
            : prompting && canSteer
              ? canQueue
                ? '正在回复中… Enter 中途引导，Alt+Enter 排队发送，或点击右侧停止'
                : '正在回复中… 输入内容按 Enter 可中途补充引导，或点击右侧停止'
              : prompting && canQueue
                ? '正在回复中… Enter 加入排队，Ctrl+Enter 立即插队，或点击右侧停止'
                : workspaceRoot?.trim()
                  ? availableCommands.length > 0
                    ? '发送消息… 输入 / 查看命令，可拖入文件或粘贴图片'
                    : '发送消息… 可拖入文件或粘贴图片'
                  : '发送消息… 可直接提问当前网页'
        }
        value={draft}
        disabled={disabled}
        onChange={(e) => onDraftChange(e.target.value)}
        onPaste={(e) => {
          const image = extractClipboardImage(e.clipboardData?.items)
          if (!image) return
          e.preventDefault()
          void ingestImageBlob(image.blob, image.mimeType).finally(() => {
            focusComposerEnd()
          })
        }}
      />
      </div>

      <PromptInputFooter className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 px-2 py-2">
        {/* 控件不可溢出到发送按钮上（Windows 1x 窄聊天栏时下拉触发器曾盖住发送键） */}
        <div data-slot="agent-composer-controls" className="flex min-w-0 flex-wrap items-center gap-1 overflow-hidden">{toolbarStart}</div>
        <div className="flex items-center gap-1 self-end">
          {hasQueueableDraft ? (
            <button
              type="button"
              aria-label="排队发送"
              title={canSteer ? '加入待发送队列 (Alt+Enter)' : '加入待发送队列 (Enter)'}
              onClick={submitQueue}
              className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-border/70 bg-background text-muted-foreground transition-all active:scale-95 motion-reduce:active:scale-100 hover:bg-muted hover:text-foreground"
            >
              <ListPlus className="size-3.5" />
            </button>
          ) : null}
          {hasSteerableDraft ? (
            <button
              type="button"
              aria-label="中途引导"
              title="向当前回合注入补充引导 (Enter)"
              onClick={submitSteer}
              className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-border/70 bg-background text-foreground transition-all active:scale-95 motion-reduce:active:scale-100 hover:bg-muted"
            >
              <CornerDownLeft className="size-3.5" />
            </button>
          ) : hasInterruptSteerableDraft ? (
            <button
              type="button"
              aria-label="插队发送"
              title="打断当前回合并立即插队发送 (Ctrl+Enter)"
              onClick={submitSteer}
              className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-primary/40 bg-primary/10 text-primary transition-all active:scale-95 motion-reduce:active:scale-100 hover:bg-primary/20"
            >
              <Zap className="size-3.5" />
            </button>
          ) : null}
          <PromptInputSubmit
            type={prompting ? 'button' : 'submit'}
            status={prompting ? 'streaming' : 'ready'}
            aria-label={prompting ? (cancelling ? '正在停止' : '停止') : '发送'}
            title={prompting ? (cancelling ? '正在停止…' : '停止') : '发送'}
            aria-busy={prompting && cancelling ? true : undefined}
            className="relative z-10 size-8 shrink-0 cursor-pointer rounded-lg bg-foreground text-background transition-all active:scale-95 motion-reduce:active:scale-100 hover:bg-foreground/85 disabled:opacity-30 disabled:active:scale-100 motion-reduce:transition-none"
            disabled={prompting ? cancelling : !canSend}
            onClick={
              prompting
                ? () => {
                    if (cancelling) return
                    setCancelling(true)
                    stop()
                  }
                : undefined
            }
          >
            {prompting ? (
              cancelling ? (
                <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
              ) : (
                <Square className="size-3.5" />
              )
            ) : (
              <ArrowUp className="size-4" />
            )}
          </PromptInputSubmit>
        </div>
      </PromptInputFooter>
      </PromptInputAttachmentBridge>
    </PromptInput>
    </AgentContextMenu>
    </div>
  )
}
