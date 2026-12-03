# src/components/shared

跨编辑器 / 阅读器复用的对话框与错误边界。

| 文件 | 功能 |
|------|------|
| `SettingsDialog` / `.test.ts` / `AboutDialog` / `UpdatePromptHost` | 左侧分类栏 + 右侧内容区两栏设置弹窗（`initialTab` 直达指定分类：通用与外观、编辑器、阅读与 OCR、语音朗读、AI 与 Agent、云同步、诊断与调试；仅在对应分类打开时按需探测 AI/OCR）；关于、更新提示 |
| `AppearanceSettingsSection` / `AppBackgroundLayer` | `通用与外观` 分类内的分组主题下拉（10 套内置浅/深色预设，已取消旧版羊皮纸）与实时背景工坊（内置氛围/本地图片上传、透明度/模糊度滑块、按住透视主界面、阅读区作用域开关）及底层固定背景图层 |
| `AgentSettingsSection` / `SettingsPrimitives` | `AI 与 Agent` 分类中的 Agent 默认运行时（含 supportTier/verifiedVersions）、MCP 编排模式、Codex 自定义 API 入口与子进程代理配置及通用设置行/开关原语 |
| `InlineCompletionProviderSettings` | 行内补全专用 provider：API Key/OpenAI 兼容接口或 ChatGPT OAuth 登录、预设/Base URL/模型/Key、按接口动态获取模型 id，支持清除配置恢复跟随 Agent 与本地空 Key |
| `SyncSettingsSection` | WebDAV 云同步配置与状态管理面板 |
| `TtsSettingsSection` | 语音朗读（TTS）配置：Google Gemini / 微软 Azure Speech / Local OpenAI / 服务默认切换、双 Key 容灾、Region/音色选择、试听与本地缓存管理 |
| `QuickOpenDialog` | 全局快速切换文件对话框（Ctrl+P） |
| `UnsavedChangesDialog` / `DraftRecoveryDialog` | 未保存确认、草稿恢复 |
| `BinaryDocumentOpenStatus.tsx` | 二进制文档打开确认、读取进度与失败重试 |
| `ErrorLogDialog` / `ErrorBanner` | 错误日志与横幅 |
| `AppErrorBoundary` / `PaneErrorBoundary` | 应用级 / 分栏级错误边界 |
| `AnchoredSurface` | BeUI Morph 风格浮层壳：Radix 虚拟锚点、碰撞避让、焦点与关闭管理，供阅读标记预览和操作共用 |
