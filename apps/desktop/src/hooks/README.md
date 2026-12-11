# src/hooks

渲染进程 React Hook。按产品域分子目录；组件通过 `@/hooks/<域>/useXxx` 引用。  
**不要**在根目录再堆新文件。IPC 封装在 `src/api/`，本地 UI 状态在 `src/stores/`，本目录只放「把数据接到组件」的胶水。

| 目录 | 管什么 |
|------|--------|
| `editor/` | Markdown 编辑：预览、草稿、自动保存、导出、粘贴图、滚动同步 |
| `preview/` | 预览 DOM 增强：代码块复制、hljs 主题、Mermaid（预览与 Agent 气泡共用） |
| `reader/` | EPUB / PDF / MOBI：二进制加载、侧栏、书签批注、高亮浮层、OCR/罗盘 |
| `workspace/` | 工作区壳：打开/保存文件、文件树、侧栏折叠、全局错误 |
| `quiz/` | AI 测验历史读取（TanStack Query） |
| `sync/` | 云同步配置/状态（配置种子 + 状态推送写回） |
| `agent/` | ACP Agent 会话（协议/传输/认证/MCP 纯逻辑已独立至 `@yitom/acp-client`） |

---

## editor/

| 文件 | 功能 |
|------|------|
| `useMarkdownPreview` | 把 Markdown debounce 渲染成消毒后的 HTML（含本地图片转 data URL） |
| `useTypstSession` / `.test.ts` | Typst 本机编辑会话：未保存正文同步、LSP 请求、诊断推送；同文件异步打开/关闭按序，覆盖 StrictMode 与清理竞态；异常退出自动恢复至多一次，失败可手动重启；正文不为预览自动落盘 |
| `useTextDocumentTools` / `.test.ts` | Markdown/TXT/**Typst** 当前缓冲区 MCP 注册、精确选区与文本编辑；Typst 共享 CodeMirror 文本/撤销模型，另存为保留历史并更新注册路径 |
| `useScrollSync` | 编辑器 ↔ 预览滚动同步，并记住各文件滚动位置 |
| `usePasteImage` | 粘贴图片写入文档旁目录，返回 Markdown 相对路径 |
| `useExportDocument` | 当前文档导出 HTML / PDF |
| `useAutoSave` | 按设置间隔对已保存且 dirty 的文件自动保存 |
| `useDraftPersistence` | dirty 内容 debounce 写入本地草稿；`clearDraftForFile` 保存后清草稿 |
| `useDraftRecovery` | 启动时检测可恢复草稿（`useDraftRecoveryPrompt`） |

## preview/

| 文件 | 功能 |
|------|------|
| `useCodeBlockCopy` | 容器内 `.code-block-copy` 点击复制代码 |
| `useHighlightTheme` | 随亮/暗色切换 highlight.js 样式（预览与 Agent 共用） |
| `useMermaidInContainer` | 在容器内 hydrate `.mermaid` 节点。当前预览/Agent 已改独立块，此 Hook **暂无引用** |

## reader/

| 文件 | 功能 |
|------|------|
| `useReaderBinary` | TanStack Query 读电子书二进制 |
| `useReadingMarks` | 当前文档书签 / 高亮 / 批注的 list + create/update/delete |
| `useDeferredReaderLayout` | 等待 iframe 排版稳定后合并执行标记几何重算 |
| `useReadingMarkInspector` | 点击高亮后的浮层：命中栈、当前标记、位置 |
| `useMarkdownPreviewMarks` | Markdown 预览选区与引用快照、持久卡片、原文定位、CSS Highlight、Agent 标记 provider；按路径隔离并拒绝过期选区写入 |
| `useReaderSidePanels` | 正文目录侧栏开关（标记统一进入外壳卡片区） |
| `useReaderSelectionActions` | 三阅读器划选工具条共享动作：复制/批注/高亮/翻译/加入对话/问 Agent |
| `useReaderTranslation` / `.test.ts` | Zustand 按文档暂存翻译卡、浮窗位置与在途任务（重挂载继续接收结果、显式关闭删除）；OCR 回退、独立 Agent 配置、译文流式输出后补充语言/短语/术语、复制/重试/关闭；锁定原选区保存完整翻译批注、防重复写入与保存失败重试，丢弃过期结果 |
| `useTranslationConfig` | 设置页用 TanStack Query 读取翻译独立连接的模型/思考候选，按翻译 Agent、模型和思考偏好隔离；不依赖主聊天连接，提供独立认证 mutation，只准备配置、不发送翻译请求 |
| `useReaderExportMenu` | 三阅读器笔记与 Anki 导出菜单共享外壳（toc/当前章由各家传入） |
| `usePdfPageOcr` / `.test.ts` | PDF 单页 OCR 域：强制识别返回带几何的页缓存、在途去重、缺失/损坏文字层按需恢复、全书导入互斥及切书隔离 |
| `useOcrComponent` | OCR 组件状态（初始 invoke + 推送写回 Query 缓存、下载/取消） |
| `useRosettaImport` | 按 PDF 指纹显示实时进度、可续跑的检查点或已完成索引。书信息经 Query 缓存，支持纯本地目录重建。 |
| `useReaderWheelNavigation` | 滚轮到顶/底翻页。逻辑已抽出，Viewer 里仍有内联调用，此 Hook **暂无引用** |
| `useSyncProgressBridge` | 阅读进度 Store 与主进程云同步双向桥接 |

## quiz/

| 文件 | 功能 |
|------|------|
| `useQuizSessions` | TanStack Query 按书籍路径读取测验历史（JSONL 仓储）；`invalidateQuizSessions` 供落库后失效 |

## sync/

| 文件 | 功能 |
|------|------|
| `useSyncConfigStatus` | 云同步：`useSyncConfig`（配置表单种子）+ `useSyncStatus`（状态快照，`onStatusChanged` 推送经 `setQueryData` 写回缓存） |

## workspace/

| 文件 | 功能 |
|------|------|
| `useFileOperations` | 打开/保存/另存、工作区扫描、外部文件打开（工作区切到文件所在目录）；正文 `content` / `filePath` 的源头。另导出 `useAppMeta`；B2 经宿主读写（revision 冲突检查）、外部修改提示（重载/覆盖，P1 冲突基线保护 + 静默保存不打扰）、远端另存为；P1 远端绑定下经 `toHostTextRef` 直达远端会话 |
| `useFileTreeActions` | 文件树新建、重命名、删除、复制粘贴、导出；B2 跨工作区剪贴明确拒绝 |
| `useSidebarPanelSync` | 布尔可见性 ↔ `react-resizable-panels` 折叠（`useCollapsiblePanelSync`） |
| `useGlobalErrorHandlers` | 捕获未处理 Promise / `window.error`，并同步 verbose 日志开关 |
| `useGitStatus` | 工作区 Git 状态、领先/落后 commit、分支名与一键 Push / Commit 操作（TanStack Query 自动缓存与刷新）；B3 加 `useGitDiff` / `useGitBranches` 独立查询（远端经 Ubuntu 执行） |
| `useWindowFileDrop` / `.test.ts` | 窗口级外部文件/文件夹拖放打开（文件夹切工作区、文件直开不改现有工作区，自动避让聊天附件区/树拖拽/弹窗） |

## agent/

`useAgentInspection.ts`：按线程/会话/运行时隔离 TanStack Query；MCP 弹窗每 3 秒刷新健康记录，Skills 列表与正文按需加载，不在 MCP 轮询时扫描文件；瞬时失败自动重试一次，后台轮询失败不清空上一次成功结果。

| 文件 | 功能 |
|------|------|
| `useAcpSession` / `.test.ts` | ACP 连接/认证/产品提示与配置；发送/取消通过包 `createChatTurnController` 编排，窗口内实例共享单 flight，并按线程/运行时/会话代际丢弃迟到结果；含并发、失败重试与切换竞态回归 |
| `useAcpRuntimeDiscovery` | 探测本机 CLI/SDK 可用性，结合兼容偏好构建动态分组运行时目录，并在未显式选定且空会话时优先采用「ChatGPT 原生」（`codex-native`） |
| `useAcpPermissionIngest` / `.test.ts` | App 根订阅权限请求 → 宿主审批槽与包权威 feed，工具仅写一次；断开/出错清未决；覆盖订阅清理与单次归约 |
| `useAcpElicitationIngest` / `.test.ts` | App 根接收表单/URL 提问并按 `(runtimeId, sessionId)` 精确路由绑定归属线程；切换线程或 Agent 运行时保持待答队列持久不误取消，同步领取回答避免重复提交，仅在归属运行时断连/报错或该线程取消/清空/删除及卸载时收尾，保留临时回答回执 |
| `useMontreeSnapshotHost` | App 根应答主进程快照请求（MCP 工具 / `fs/read .montree/agent/*`） |
| `useDocumentReader` | 新格式统一正文/单元读取、搜索、图片与 DOM 选区；表格/PPT 使用结构化选区 |
| `useAcpStreamHost` | App 根 ACP 流式推送宿主（生命周期跟应用走，不跟面板挂载走；双面板曾致复读） |
| `useAnnotationAgentAssist` | 批注对话框：独立 ACP session；意图/写成批注 → 不进右侧时间线 |

---

新 Hook：先对号入座再新建文件。跨域共用的预览 DOM 行为放 `preview/`，不要复制一份到 `agent/`。  
各子目录另有短 README，文件表以**本文件**为准。
