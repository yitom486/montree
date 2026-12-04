# Montree CI/CD 性能优化记录

参考 Moab 工程团队博客 **《Subminute CI》**（高并行、LPT 均衡分片、多级缓存、消除串行阻塞）对 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) 进行改造的诊断依据与工程经验沉淀。

---

## 一、优化前基线剖析（GitHub Actions `master` Run `47031400896`）

该次 `master` push 总耗时 **14m49s**（889 秒），各 Job 及关键步骤耗时如下：

| Job | 总耗时 | 关键步骤耗时拆解 |
|---|---:|---|
| `类型检查与单元测试` (`quality`) | **2m27s** (147s) | 检出 4s、装 Bun 2s、`bun install` 15s、`typecheck` 6s、Vitest **113s**（404 passed / 5 skipped） |
| `Electron E2E` (Ubuntu) | **12m17s** (737s) | 等 `quality` **+147s** → `bun install` 13s、构建 5s、字体 `apt-get` 11s、`playwright install-deps` 26s、**E2E 串行 11.1m (666s)**（58/59 spec，126 passed / 3 skipped） |
| `Windows E2E (1x)` | **8m30s** (510s) | 等 `quality` **+147s** → `bun install` **86s**、构建 8s、10 个关键路径 E2E **2.4m (144s)**、**NSIS 打包 202s**、打包版冒烟 30s |
| `Windows E2E (1.5x)` | **3m57s** (237s) | 等 `quality` **+147s** → `bun install` **72s**、构建 8s、10 个 E2E **2.1m (125s)** |

### 暴露出的六大核心根因

1. **`needs: quality` 人为制造 147s 关键路径阻塞**：所有 Linux / Windows E2E 都必须等 `quality` 跑完才能开始检出和 `bun install`。实际上静态检查 / Vitest 与前端构建 / E2E 彼此独立。
2. **Linux E2E 在单机串行跑完 59 个 spec（11.1 分钟）**：
   - [`apps/desktop/playwright.config.ts`](../apps/desktop/playwright.config.ts) 固定 `workers: 1`，因为部分 spec（如 `markdown-live-preview.spec.ts`、`web-doc-rendering.spec.ts`）通过 Electron 主进程真实读写 **共享系统剪贴板**，同一 X11 显示下并发多个 worker 会相互污染剪贴板；但每个 `launchBuiltApp()` 都会新建独立 `--user-data-dir` 且 mock server 全部使用随机端口 `port: 0`，**跨 VM 跑分片 100% 隔离安全**。
   - 全套 E2E 共有 **179 处 `launchBuiltApp` 调用**，单机串行拉起/关闭 Electron 进程导致 58 个 spec 累计消耗 661.8 秒。
3. **跨 Job 重复零缓存安装与 Electron 下载**：4 个 Job（改造前）/ 10 个 Job（改造后）如果每次重跑 `bun install --frozen-lockfile`，Windows 单次安装就要 **72–86s**（其中重新下载解压 Electron 占大头）。而且需要注意：**`node_modules/electron/install.js` 读取的是小写环境变量 `electron_config_cache`**，只配大写 `ELECTRON_CACHE` 对安装期缓存无效。
4. **Linux 系统依赖存在盲区重拉**：原 Job 先运行一遍 `sudo apt-get update && install fonts-noto-cjk`（11s），接着跑 `bunx playwright install-deps`（默认同时拉取 Firefox/WebKit 依赖，26s），随后又执行了一次 `sudo apt-get update && install xvfb`。
5. **Windows 202s 的 NSIS 安装包打包串行堵在 E2E 之后**：`Windows E2E (1x)` 在跑完 E2E 后还要等 202s 打包 NSIS `.exe` 并做 30s 冒烟，连带拖慢每次 PR。
6. **PR 缺少 `concurrency` 取消机制**：同一 PR 连续 push 提交时旧运行仍在排队空耗并发配额。

---

## 二、本次落地的优化架构

### 1. Moab LPT 均衡分片（取代朴素字母序分片）
- 为什么不用 Playwright 内置按字母平均分片：`agent-*` 重型用例按字母全排在前面（例如 `agent-generative-ui.spec.ts` 66.4s、`annotations-react-docs.spec.ts` 42.9s、`agent-tool-timeline.spec.ts` 33.9s、`agent-streamdown.spec.ts` 32.5s），按文件名机械切片会导致首片显著长尾。
- 落地实现：[`scripts/e2e-shard.ts`](../scripts/e2e-shard.ts) + [`scripts/e2e-shard.test.ts`](../scripts/e2e-shard.test.ts)
  - 内置来自 Run `47031400896` 的全部实测耗时权重；新增未记录的 spec 按文件体积确定性估算兜底权重。
  - 采用 **LPT（Longest Processing Time，最长处理时间优先）** 贪心装箱将 59 个 spec 分进 6 个并行分片：每个分片测试本体预算压到 **~110–113 秒**（分片极差 `< 3 秒`），消除长尾等待。

### 2. 全 Job 并行 + 共享初始化 Composite Action
- 新增 [`.github/actions/setup-montree/action.yml`](../.github/actions/setup-montree/action.yml) 统一各平台初始化：
  - 启用 `actions/cache@v6` 按 `bun.lock` 缓存 `${{ runner.temp }}/bun-cache` 与 `${{ runner.temp }}/electron-cache`，并在 `bun install --frozen-lockfile --cache-dir "$BUN_CACHE_DIR"` 时同时注入小写 `electron_config_cache` 与大写 `ELECTRON_CACHE`（**Windows 跨 Job 用环境变量传递 `${{ runner.temp }}` 以规避 Bash 反斜杠转义问题**）。
  - 按需开启 `prepare-typst` 与 `apps/desktop/resources/typst` 缓存、`build` 开关。
- 移除 `needs: quality`：
  - `quality`（类型检查 + lint + Vitest）
  - `linux-verify`（构建验证 + built MCP 协议测试 + `fonts-noto-cjk` + `typst-live` + `check:bundle`）
  - `e2e-linux`（6 路 LPT 分片，仅安装 `playwright install-deps chromium` + `xvfb`）
  - `e2e-windows`（`1x` / `1.5x`，built MCP 仅在 `1x` 跑一次）
  - `windows-package-smoke`（拆出 `e2e-windows`，缓存 `electron-builder-cache`）
  以上 Job **同步并发启动**；[`release.yml`](../.github/workflows/release.yml) 通过 `needs: ci` 会等待所有 CI Job 通过后再发版，安全性零降级。

### 3. PR vs `master` / Release 分层与 `concurrency`
- **PR 触发**：跑齐 `quality`、`linux-verify`、`e2e-linux (6 shards)`、`e2e-windows (1x & 1.5x)`，跳过 202s 的 NSIS `.exe` 安装包打包，同时开启 `cancel-in-progress: true` 取消过期提交的排队运行。
- **`master` push 与 `workflow_call`（Release）**：完整并行运行 `windows-package-smoke`（NSIS `.exe` + `win-unpacked` 打包版冒烟），完整守住发布闸门。

---

## 三、预期耗时对比与线上实测跟踪表

> PR 预期端到端墙上耗时由 **14m49s → ~3–3.5m**，`master` 完整流水线已在首次**冷缓存**运行（Run `47056710473`）实测降至 **4m13s（253s，提速约 3.5 倍）**：

| 阶段 / 指标 | 优化前基线（Run `47031400896`） | 改造后理论预算（热缓存） | 线上实测记录（Run [`47056710473`](https://github.com/yitom486/montree/actions/runs/47056710473)，首次冷缓存） |
|---|---:|---:|---|
| 总墙上耗时 (`master`) | `14m49s` (889s) | `~3m - 4m` | **`4m13s` (253s)**（全 Job 并发，首次冷缓存构建并写入各缓存键） |
| 总墙上耗时 (`pull_request`) | `~14m` | `~2.5m - 3.5m` | 预计 `~3.5m`（PR 跳过 `windows-package-smoke`） |
| `quality` | `2m27s` (147s) | `~2m00s`（不再挡 E2E） | **`2m07s` (127s)**（Vitest 92s） |
| `linux-verify` | 原串行在 E2E 内 | `~45s` | **`55s`**（构建 + MCP + 字体 + Typst + bundle check） |
| `e2e-linux` 分片（`1/6`..`6/6`） | `12m17s`（单机 E2E `11.1m`） | `~2.5m - 3m`（E2E `~1m52s`） | **6 分片 `2m33s`–`3m09s`**（E2E 本体仅 **`108s–124s`**，完整跑齐 `126 passed / 3 skipped`） |
| `e2e-windows (1x)` / `(1.5x)` | `8m30s` / `3m57s` | `~3m - 3.5m` | **`4m06s`**（E2E `2m24s`） / **`4m12s`**（E2E `2m22s`），首次冷缓存安装耗时 `61–66s` |
| `windows-package-smoke` | 串行在 `1x` 内（`~3m52s`） | 独立并行 `~3.5m` | **`4m06s` (246s)**（NSIS 打包 `133s` + 安装包冒烟 `28s`） |

**首轮实测观察**：
1. **LPT 分片极其均衡**：6 片 E2E 本体实际耗时落在 `108s–124s`（极差仅 16s），6 片合计 `126 passed / 3 skipped` 与改造前完全一致，零漏测。
2. **下轮热缓存预期**：本轮同时承担了新 cache key（Bun/Electron/Typst/`electron-builder`）的首次写入，后续命中缓存后 Windows 初始化（61–66s）与 Linux 安装有望再省 30–50s，`master` 墙上时间可望落入 3.5 分钟内。
3. **当前新关键路径**：Linux 已压缩到 2.5–3 分钟，当前由 `e2e-windows (1.5x)` 与 `windows-package-smoke`（4m06s–4m12s）封顶。

---

## 四、下一步可继续下探的提速空间

1. **减少单测/E2E 进程冷启次数**：全套 E2E 中 `launchBuiltApp` 共 179 处。对只读渲染/文档切换类用例，同文件内共享只读窗口或将纯逻辑/Schema/IPC 校验下沉至 Vitest，可进一步把总计算量砍半。
2. **自定义容器 / 16 vCPU 持久化 Runner**：若后续需要进一步压进 1–2 分钟，可参考 Moab 方案，在 Linux 侧使用预装 `xvfb` / `fonts-noto-cjk` / Playwright Chromium 系统库的 Docker 镜像（免去每轮 ~25–30s 的 `apt-get`），或为高并发 PR 引入带持久化盘缓存的高核 Runner。
3. **定期校准 `SPEC_DURATION_HINTS_SEC`**：随着 E2E 用例增删，定期用 `gh api` 拉取最新 `e2e-linux` 分片耗时更新 [`scripts/e2e-shard.ts`](../scripts/e2e-shard.ts) 中的权重映射，保持分片均衡。
