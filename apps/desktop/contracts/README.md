# Desktop contracts

`gen-ui.ts` declares the Evidence and DocPatchPreview fields shared by MCP instructions and the React renderer. It also maps historical field names before validation.

`acp-elicitation.ts` defines standard ACP form & URL elicitation IPC, request/reply types (`mode?: 'form'` | `mode: 'url'`), `openUrl` / `elicitation/complete` events and shared schema/content/URL validation (`https:` or loopback `http:`). Only renderer-opaque request IDs cross IPC to trigger `shell.openExternal`. The bridge stays local until the published contracts package exposes it.

`translation.ts` defines the dedicated translation Agent IPC and preload bridge: connection/authentication, model configuration, sessions/prompts, and isolated status/stream events. The main process scopes these by trusted window and translation runtime, independently of the chat connection.

`agent-inspection.ts` defines window-scoped Agent resource inspection IPC: observed MCP health/tool schemas, locally discovered Skill metadata/full instructions, and revealing a discovered Skill file. It never transports MCP tokens or runtime credentials.

`html-preview.ts` defines the isolated local HTML preview: the `montree-html` scheme, register/update/release/resolve-link IPC, and the postMessage bridge messages between the preview page and the host (page messages are untrusted and only trigger restricted actions).

`acp.ts` defines the renderer-side synthetic ACP prompt-complete update (`MONTREE_PROMPT_COMPLETE_KIND`), the Montree MCP Code mode configuration (`MontreeMcpCodeMode`: `'off' | 'read-only' | 'full'`, with `DEFAULT_MONTREE_MCP_CODE_MODE` defaulting to `'read-only'`) and `DEFAULT_MONTREE_GENERATIVE_UI_ENABLED` / `setGenerativeUiEnabled`, the desktop ACP v1 control-plane IPC (`ACP_V1_IPC` / `AcpV1API` for `discoverRuntimes`, `getCapabilities`, `logout`, `setSessionMode`, `listSessions`, `deleteSession`, quota, steer/compact/fork/rewind, `recoverPresentOutputs`), and local runtime discovery snapshot types (`AcpRuntimeDiscoverySnapshot` / `AcpRuntimeDiscoveryEntry`). `terminal.ts` defines app-specific terminal IPC messages; `inline-completion.ts` defines the editor ghost-text completion IPC shared by main, preload and renderer (including document/heading/block hints); `inline-completion-provider.ts` defines the dedicated completion provider config IPC, auth mode, ChatGPT login status, model list and dynamic `/models` listing; `web-doc.ts` extends the published online-document fetch contract with an optional Markdown source, defines the bounded image-resource fallback IPC (`montreeWebDocImages`), the live browser-mode `WebContentsView` IPC (`WEB_DOC_BROWSER_IPC` / `WebDocBrowserAPI`, including `captureBackdrop` for zero-flash overlay transitions), and pure history/view-mode URL helpers (`isTransientWebDocAuthUrl`, `sanitizeWebDocHistoryUrl`, `WebDocDefaultViewMode`, `resolveDefaultWebDocViewMode`); `hn.ts` defines the real Hacker News feed contract (channel, story shape, cache metadata) and the `montreeHn` preload bridge; `feed.ts` defines the generic multi-source feed registry (Hacker News / Lobsters / RSS / arXiv / AI 前沿 / Linux.do), authenticated-source metadata and the `montreeFeed` / `montreeFeedAuth` bridges. Generic published contracts remain provided by `@yitom/contracts`; no local package substitution is used.

`rosetta.ts` 扩展罗盘索引查询结果，携带当前文档的待续跑进度。

`resource-slots.ts` defines the External Resource Slots IPC (`RESOURCE_SLOTS_IPC` / `ResourceSlotsAPI`), decoupled `ResourceSlot` configuration (immutable `id` & `persist:resource-<id>` partition vs mutable `entryUrl`), per-slot proxy/download-target settings, browser view chrome commands, download tracking, and pure URL/filename helpers.

`file-drop.ts` defines desktop file/folder drag-and-drop IPC (`file-drop:classify-path`), `DroppedPathKind` (`'file' | 'directory'`), and the `FileDropAPI` preload bridge (`getPathForFile` / `classifyPath`).

`window-zoom.ts` defines the clamped application zoom IPC (`app:adjust-zoom`), `AppZoomDirection` (`'in' | 'out' | 'reset'`), bounds `[0.8, 1.5]`, `AppZoomResult`, and the `WindowZoomAPI` preload bridge (`montreeWindowZoom`).
