---
name: verify-montree
description: "用本仓库的真实测试命令证明 Montree 行为。在 Deep Path、需要行为证据，或用户要求验证/钉住行为时显式加载。不要在普通小改动上自动启用。"
disable-model-invocation: true
---

# verify-montree

证明行为用本仓库已有命令，不另起一套。类型检查和 lint 不是行为证明。本技能禁止模型自动调用，只由 `AGENTS.md` 的 Deep Path 路由或用户显式要求加载。

包管理只用 **Bun**（禁用 npm / yarn / pnpm）。单测需要 **Node >= 22.13**（推荐 `.node-version` 中的 24）。

## 什么算证明

按改动范围从窄到宽取证，能用窄的就不要跑全量：

1. **针对改动的 Vitest 单测**（首选钉）。已有测试能覆盖该契约且改坏会失败时，直接跑这些文件。缺口则先补特征测试、快照或等价检查，再动结构。
2. **相关渲染/主进程类型检查**，只作为编译信号，不能单独当作证明。
3. **对应的 Playwright E2E**，用来证明真实 Electron 里的用户路径。须先满足启动前提；跑不起来就如实说明，不要把「环境缺依赖」说成「功能已验证」。
4. **真实产物抽查**（损坏/加密 PDF、大表等）若单测和 E2E 都覆盖不到，应在报告里标明未验证，而不是用 lint 填空。

`bun run lint:docs`、`bun run lint:deps`、`bun run check:bundle` 只检查文档一致性、依赖边界和体积白名单，不是功能证明。

## 环境体检

改 E2E、终端或 Typst 之前，或对当前机器是否能跑测试没把握时，先跑：

```bash
bun run doctor
```

它会检查 Node 版本、Linux 上的 `make`/`g++`（`node-pty` 无预编译包时需要）、`node-pty` 原生模块、Electron 二进制、Typst 运行时，以及 Linux 下的 `xvfb-run`。失败项会打印修复命令。不要在 doctor 失败时强行宣称 E2E 已通过。

## 单测

```bash
bun run test                                          # 全部 Vitest
bun run test -- path/to/file.test.ts                  # 单个文件
bun run test -- path/to/dir                           # 某目录下匹配的测试
```

收录范围见根目录 `vitest.config.ts`：`apps/desktop/src/**/*.test.ts`、`apps/desktop/electron/**/*.test.ts`、`scripts/**/*.test.ts`、`packages/**/*.test.ts`。环境是 Node，不是 jsdom。

## 类型检查

```bash
bunx tsc --noEmit -p tsconfig.web.json    # 渲染进程与相关包
bunx tsc --noEmit -p tsconfig.node.json   # 主进程、E2E helper、workspace/remote 等
bun run typecheck                         # 上面两项按顺序都跑
```

`tsconfig.node.json` 会检查引用 `node-pty` 的主进程终端代码。若本机缺少 `make` 或未执行 `bunx electron-rebuild -f -o node-pty`，完整 `typecheck` 可能在此处失败。须把这种环境问题与本次改动引入的类型错误分开写；不要用「typecheck 失败」一笔带过，也不要在只改渲染逻辑时把预先存在的 `node-pty` 环境失败当成回归。

## E2E（真实 Electron）

Playwright 驱动的是**已构建**的应用，入口为 `out/main/main.js`（见 `apps/desktop/e2e/helpers/launch-app.ts`）。每次启动使用临时 `--user-data-dir`，应用关闭时删除该目录。默认 `workers: 1`。

```bash
bun run doctor
bun run build
bun run test:e2e                                            # 全部 E2E
bun run test:e2e -- apps/desktop/e2e/reader-smoke.spec.ts   # 单个用例
bun run test:e2e:web-doc                                    # 在线文档 fixture 冒烟
```

Linux 通常还需要 `xvfb-run`（doctor 会查）。终端相关用例需要可用的 `node-pty`（`bunx electron-rebuild -f -o node-pty`）。Typst 相关用例需要 `bun run prepare:typst`。需要跑已打包二进制时，设置 `E2E_PACKAGED_EXE`。高 DPI 回归用 `E2E_DEVICE_SCALE_FACTOR=1.25` 或 `1.5`。

细则、用例清单和截图约定见 `apps/desktop/e2e/README.md`。截图用 `helpers/screenshot.ts` 的 `screenshotWithoutToasts`（用样式隐藏 toast，**不要删除 toast DOM**）。打开设置的离线用例用 `helpers/mock-agent.ts`，避免启动真实 Agent 或走外网登录。

不要在未 `build`、缺 `out/main/main.js`、doctor 未通过，或未安装 Playwright/Electron 依赖时硬跑 E2E。不要为了验证去杀同名进程；只清理本次启动的实例和它的临时 user-data 目录。证明材料（测试输出、允许保留的截图）不要当临时文件删掉。

`bun run test:all` 会串行跑 `typecheck`、全部单测、`build` 和全部 E2E，成本高，默认不要用它代替针对性验证。

## 报告

写明：跑了哪些命令、针对哪几个测试文件、通过或失败、哪些检查因环境未跑、因此哪些用户路径仍未验证。禁止把类型检查或 lint 写成「行为已证明」。
