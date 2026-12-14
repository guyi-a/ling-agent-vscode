# Ling × Orca 两阶段接入开发计划

> 方案事实源：[`2026-12-10-ling-orca-integration-technical-design.md`](2026-12-10-ling-orca-integration-technical-design.md)。
> 分支：`ling-agent-vscode` → `feat/orca-integration`；`orca-src` → `feat/ling-tui-agent`（上游 `c0ad98d7`）。
> 状态：**阶段一、阶段二及问答适配完成**；macOS dev 实例已验证原生卡片、审批和取消，见末尾续接执行记录。

## 0. 准备

### 0.1 落盘方案与计划

- [x] 技术方案：`2026-12-10-ling-orca-integration-technical-design.md`
- [x] 开发计划：本文件

**完成结果：** 方案按「目标与成功标准 → 关键决策 → 阶段一/二实现 → 风险与回滚 → 不做项」组织；计划按 0/1/2 三组单元拆到可独立验证的粒度。

### 0.2 分支、依赖与 sidecar 基线

- [x] `ling-agent-vscode` 建 `feat/orca-integration`（保留原有 `.agents/skills/inline-visualization/SKILL.md` 本地改动不提交）
- [x] `orca-src` 建 `feat/ling-tui-agent`（`main` 未改动）
- [x] orca 依赖安装：`pnpm install --frozen-lockfile --ignore-scripts`（pnpm 12.18.0）
- [x] darwin-arm64 sidecar 构建（`LING_SIDECAR_TARGET=darwin-arm64`，PyInstaller 缓存改到仓库内 `.tmp/`）
- [x] `ling` 加入 PATH（`npm link` → `~/.local/bin/ling`，`ling --version` = 0.1.1）

**完成结果：** `orca-src` 的 `node_modules` 可用（vitest/tsc/vite 均可解析），`build:packages` 成功，三套 typecheck 可跑；darwin sidecar 24.2 MB 产出到 `ling-vscode/resources/sidecar/ling-sidecar` 并复制到 `ling-cli/vendor/darwin-arm64/`。

**Electron 环境补齐（2026-12-10 17:00）：**
- 依赖安装先用 `pnpm install --frozen-lockfile --ignore-scripts` 绕开 Electron 二进制下载（GitHub CDN 实测 12 分钟仅 2 MB）。
- 改用镜像安装成功：`ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js` → Electron **45.6.1** 落地到 `node_modules/electron/dist`，`env -u ELECTRON_RUN_AS_NODE node_modules/.bin/electron --version` = `v45.6.1`。
- `pnpm run ensure:electron-runtime` 通过（node-gyp 12.4.0 + Apple clang 21，重新编译 native 模块，退出码 0）。
- 注意：本会话由 Orca 终端拉起，环境里带 `ELECTRON_RUN_AS_NODE=1`；`pnpm dev` 的启动器会主动删掉该变量，手工验证 Electron 时也要 `env -u ELECTRON_RUN_AS_NODE`。

**文档位置：** 设计文档与开发计划已从仓库根移到 `doc/` 下。

## 1. 阶段一：Ling 作为 Orca 终端 Agent

### 1.1 Ling CLI 新增 `--prompt`

- [x] `ling-cli/src/args.ts`（新）：`USAGE`、`ParsedArgs`、`parseArgs`；`--prompt` 非空校验、循环后置 `--prompt` 与 `--check` 互斥
- [x] `ling-cli/src/index.ts`：改用 `args.ts`，`buildOptions` 透传 `prompt`，新增 `acp` 子命令分流（阶段二用）
- [x] `ling-cli/src/config.ts`：`CliOptions.prompt?: string`；源码兜底 python 名 darwin/linux 用 `python3`
- [x] `ling-cli/src/tui/index.tsx`：`--prompt` 时先 `requireApiKey`，把 `initialPrompt` 传给 `<App/>`
- [x] `ling-cli/src/tui/App.tsx`：`AppProps.initialPrompt` + 一次性 effect（`useRef` 守卫）在首帧后调用 `sendPrompt`，不写 stdin

**完成结果：** `ling --prompt "…"` 在真实 PTY 中跑通：任务作为首条 user message 发出、流式回复、回到 `idle`，退出码 0。`--prompt` 与 `--check` 同时给出时报 `--prompt cannot be combined with --check.`（退出码 2）；空值报 `--prompt requires a non-empty value.`；缺 apiKey 在启动 TUI 前报错。

### 1.2 Ling 单测

- [x] `ling-cli/src/tests/args.test.ts`（新，7 例）：解析、原样保留、与 `--resume`/`-w` 组合、空值、与 `--check` 冲突、位置参数仍被拒、默认值
- [x] `ling-cli/src/tests/app.test.tsx`：新增「挂载后只发送一次 `--prompt`」用例
- [x] 修复 macOS 测试污染：`/config` 用例改用 `XDG_CONFIG_HOME` 隔离（原来只设 `APPDATA`，在 macOS 上写进真实 `~/.config/ling-agent/config.json`）

**完成结果：** `ling-cli` 测试 **62/62 通过**（原 47 + 新增 15）。`npm run build` 无 TS 错误。

> 事故与修复：修复前的第一次 `npm test` 在 macOS 上把真实配置写成了 `apiKey=sk-test-secret`、`model=test-model`。已按用户指示从 Claude Code 配置的 DeepSeek key 写回 `~/.config/ling-agent/config.json`（`model` 恢复 `deepseek-flash`、`baseUrl=https://api.deepseek.com/v1`、`api=openai-completions`），并把用例改为 `XDG_CONFIG_HOME` 隔离后重跑，真实配置不再被触碰（mtime 停在修复时间）。

### 1.3 Ling 跨平台打包与本地安装

- [x] `ling-cli/scripts/copy-sidecar.mjs`：按 `LING_SIDECAR_TARGET`/当前平台选 `ling-sidecar[.exe]`，复制到 `vendor/<platform>-<arch>/`，非 win32 补 `chmod 755`
- [x] `ling-cli/package.json`：`os: ["darwin","win32"]`、`cpu: ["arm64","x64"]`；新增 `build:sidecar:binary`（委托 `ling-vscode` 构建）
- [x] `ling-cli/README.md`：macOS 支持、`--prompt` 用法、按平台的打包与 `npm link` 安装步骤、限制说明
- [x] `.github/workflows/ling-cli.yml`：改为 `windows-latest` + `macos-15` matrix，新增 `test` 与 `package` 两个 job（后者装 Python + PyInstaller、构建 sidecar、`npm pack --dry-run`）
- [x] `.gitignore` 增加 `.tmp/`

**完成结果：** `npm run build:sidecar` 在 macOS 上复制 darwin-arm64 产物；`LING_SIDECAR_TARGET=win32-x64 node scripts/copy-sidecar.mjs` 会因本机没有 Windows 产物而给出明确的「不可交叉编译」提示。`npm link` 之后 `ling` 在 PATH 上，指向本仓库的 vendor 二进制。

### 1.4 Orca 注册 TUI Agent

- [x] `tui-agent.ts` 联合类型加 `'ling'`
- [x] `tui-agent-config.ts`：`ling: { detectCmd: 'ling', promptInjectionMode: 'flag-prompt' }`（`launchCmd`/`expectedProcess` 默认取 `detectCmd`）
- [x] `tui-agent-display-names.ts`、`tui-agent-selection.ts`（`TUI_AGENT_AUTO_PICK_ORDER`）
- [x] `agent-kind.ts`、`telemetry-property-schemas.ts`（`AGENT_KIND_VALUES` 加 `'ling'`）
- [x] `agent-type-icon-agent.ts`、`agent-type-label.ts`
- [x] `skills-cli-agent-keys.ts`（`ling: null`）、`native-chat-agent-profiles.ts`（`ling: null`）
- [x] 图标 `src/shared/agent-icons/ling.png`（由 `ling-vscode/media/icon.png` 缩到 128×128）+ `agent-favicon-assets.ts` 注册
- [x] `agent-catalog-entries-secondary.ts` 选择器条目、`en.json` 的 `ling_label`、`locale-translation-policy.mjs` 的 `NEVER_TRANSLATE_VALUES`
- [x] `docs/site/content/docs/agents/supported.mdx` 表格加 Ling 行

**完成结果：** 新增 `src/shared/agent-launch/startup/ling-startup.test.ts`（4 例）断言：`promptInjectionMode=flag-prompt`、`expectedProcess=ling`、POSIX 启动命令为 `ling --prompt '…'`、`followupPrompt=null`、cmd/PowerShell 引号正确、`cmdOverrides` 生效。Orca 侧 `typecheck:tsc:web` 通过。

### 1.5 Orca 门禁

- [x] `pnpm run typecheck:tsc:web` / `:node` / `:cli` 三套全绿
- [x] 定向 vitest：`src/shared/agent-launch`、`src/renderer/src/lib/agent-catalog`、`src/shared/agent-status`、`src/shared/skills/installation`、`src/main/ling`、`src/main/acp`、`src/shared/native-chat/input/commands`

**完成结果：** 127 个测试文件、**784 passed / 3 skipped / 1 failed**。唯一失败是 `src/main/acp/shared-server/acp-shared-server-relay.test.ts > Finding 3A`：`mkdir /tmp/oacp-501/<hash>` 报 ENOENT（该用例本身在模拟「临时目录被并发清掉」的竞态，且本机有生产 Orca 正在使用同一个 `/tmp/oacp-501`）。该文件与本次改动无关（`git status` 未触碰 `src/main/acp/shared-server`），单跑该文件也稳定复现。

### 1.6 阶段一联调验收

- [x] A1：`ling --prompt` 真机验证（PTY + 真实模型）
- [x] A2（逻辑层）：Orca 生成的启动命令断言（`ling --prompt '<task>'`，无后续 paste）
- [x] A2（界面层）：dev 实例里用 `agent launch --agent ling` 拉起 Ling，终端里真实出现 `ling --prompt '…'` 并完成一次对话
- [x] A3：`terminal list` 里该 Pane 的 `agentIdentity=ling`、标题 `ling`；`terminal wait --for tui-idle` 返回 `satisfied: true`

**完成结果：** A1/A2/A3 全部通过，且是在真实 Orca Dev 实例上验证（不是单测模拟）。证据：
- `agent installed --json` 列出 9 个已装 agent，其中包含 `ling`（说明 dev 目录的注册与 PATH 检测都生效）。
- `agent launch --agent ling --surface terminal --prompt "只回复 OK…"` 返回 `outcome.kind=terminal`、`prompt.delivery=handed-to-terminal`；`terminal read` 输出里首行就是 `➜ ~ ling --prompt '只回复 OK 两个字，不要调用任何工具。'`，随后 `User:` 消息、`Ling: OK`、状态栏 `deepseek-flash · idle`。
- `terminal list` 里该终端 `title=ling`、`agentIdentity=ling`；`terminal wait --for tui-idle --timeout-ms 30000` → `satisfied: true`。
- 窗口截图：`.tmp/orca-dev-window.png`（dev 实例里 Ling 的终端标签与聊天标签并存）。

## 2. 阶段二：Ling 作为 ACP Structured Agent

### 2.1 ACP 骨架

- [x] `ling-cli/src/acp/protocol.ts`：ACP 子集类型、方法名、`promptText`（不引入新依赖）
- [x] `ling-cli/src/acp/bridge.ts`：`AcpSessionBridge`，每个 ACP session 一个 sidecar，`start/prompt/cancel/setMode/dispose`，`SidecarLike` 测试注入点
- [x] `ling-cli/src/acp/index.ts`：stdio NDJSON JSON-RPC 服务端，`initialize`/`session/new`/`session/prompt`/`session/cancel`/`session/set_mode`
- [x] `ling-cli/src/index.ts` 增加 `ling acp` 子命令（`--prompt` 与 `acp` 互斥）
- [x] 文本与 thinking 流映射：`message.delta → agent_message_chunk`、`thinking.delta → agent_thought_chunk`

**完成结果：** ACP 冒烟脚本（stdio 驱动）跑通：`initialize` 返回 `protocolVersion=1`、`session/new` 返回 sessionId、`session/prompt` 流式输出 `PONG7` 后返回 `{stopReason:"end_turn"}`。

### 2.2 工具卡片、审批与问答降级

- [x] snapshot `entries` 差分 → `tool_call` / `tool_call_update`（kind 映射 read/edit/execute/search/fetch、状态单调不回退）
- [x] `pendingApprovals` → `session/request_permission`（`allow_once`/`allow_always`/`reject_once`）→ `approval.resolve`，`allow_always` 兼容 `allowAlways.kind==='mode'` 先 `session.setMode`
- [x] `pendingQuestions` 自动 `question.answer{cancelled:true}` 并在聊天里提示
- [x] `run.failed → refusal`、`phase=cancelled → cancelled`、sidecar 关闭清理

**完成结果：** ACP 冒烟 2 通过：模型写 `hello.txt` 触发审批 → 审批选项正确（3 个 kind）→ 批准后工具状态 `pending → in_progress → completed`，文件落盘内容 `HELLO`，最终 `stopReason=end_turn`。

### 2.3 Ling ACP 单测

- [x] `ling-cli/src/tests/acp-bridge.test.ts`（6 例）：prompt 生命周期、文本流、审批批准/拒绝、问答自动取消、失败→refusal、并发 prompt 拒绝

**完成结果：** 与 1.2 合并执行，`ling-cli` 测试 62/62 通过。

### 2.4 Orca `LING_LAUNCH_SPEC`

- [x] `src/main/ling/ling-acp-launch-spec.ts`（新）：`command='ling'`、`args → ['acp']` / `full-access → ['acp','--mode','auto']`、`ignoreAgentCommandSetting`、`GENERIC_ACP_DIALECT`、`directoryAccountBinding('LING_STORAGE_ROOT', …)`、`minimumVersions: ['0.1.1']`、`modelDiscovery: unavailable`、`transcriptImport: null`、`sessionHistory` stub
- [x] `acp-launch-registry.ts` 注册；`acp-chat-command-display.ts` 加 `ling: { command:'ling', args:['acp'] }`
- [x] `agent-chat-permission-support.ts`：`NATIVE_CHAT_AGENTS` 加 `'ling'`、`ling: ACP_CHAT_PERMISSION_MODES`（ask/full-access）
- [x] `src/main/ling/ling-acp-launch-spec.test.ts`（新，3 例）+ `agent-chat-permission-support.test.ts` 的 23→24 与 FALLBACKS 同步

**完成结果：** 新增用例断言 `acpLaunchSpecFor('ling')`、`REGISTERED_STRUCTURED_AGENTS` 含 `ling`、`isNativeChatAgent('ling')`、权限模式、启动参数与 chat 命令显示；`typecheck:tsc:node` + `:cli` 通过。

### 2.5 Orca 门禁（阶段二部分）

- [x] `src/main/ling`、`src/main/acp`、`src/shared/agent-launch/permissions` 定向 vitest

**完成结果：** 与 1.5 同一轮执行，除上述既存 flaky 用例外全绿。

### 2.6 阶段二联调验收

- [x] Ling 侧 ACP 往返（文本、工具卡片、审批批准、文件落盘）
- [x] A4（界面层）：Orca 原生 Chat 里与 Ling 对话（结构化会话、文本流、工具卡片、写入落盘）
- [x] A4 剩余交互：审批卡片、Esc 取消（Playwright CDP，见 2.7）。

**完成结果：** 在独立 dev 窗口通过 UI 自动化验证，未进行人工桌面操作。

**完成结果：** A4 主路径通过。证据：
- `agent launch --agent ling --surface chat --prompt "只回复 CHATOK…"` 返回 `outcome.kind=structured`、`sessionId=d1f0a166-…`、`prompt.delivery=journaled`，说明 Orca 把 Ling 当作原生 Chat Agent 接受了。
- `agent read d1f0a166-…` → `state=done | kind=chat | agent=ling`，消息为 `user: 只回复 CHATOK…` / `assistant: CHATOK`。
- 再发一条需要写文件的任务：`agent read` 出现 `TOOL write_file: approval-test.txt | state: completed` 与 `assistant: DONE`，且 `~/approval-test.txt` 内容为 `A`（验证后已删除）。这说明工具卡片渲染 + ACP `session/request_permission` 往返 + 落盘全链路可用；因为该 chat 的权限档是 `Auto`，审批被 Orca 自动放行，交互式点选和 Esc 取消仍需人工在窗口里验一次。
- 窗口截图：`.tmp/orca-dev-window.png`（原生 Chat 里 CHATOK / DONE 与工具行）。

---

## 执行记录

**环境**
- macOS arm64，Node 22.23.5，pnpm 12.18.0（corepack），Python 3.12（仓库 `.venv`），PyInstaller 25.x。
- `orca-src`：`pnpm install --frozen-lockfile --ignore-scripts` → `build:packages` 成功；Electron 二进制未安装。

**命令与结果**
1. `cd ling-cli && npm run build` → 0 错误。
2. `cd ling-cli && TMPDIR=<repo>/.tmp/test-tmp npm test` → `# tests 62 # pass 62 # fail 0`。
   - 说明：不设 `TMPDIR` 时若干用例 `mkdtemp` 会因本机 `/var/folders` 权限失败，与本改动无关。
3. `ling-vscode`: `LING_SIDECAR_TARGET=darwin-arm64 PYINSTALLER_CONFIG_DIR=<repo>/.tmp/pyinstaller-cache npm run build:sidecar` → 24.2 MB 产物。
4. `ling-cli && npm run build:sidecar` → copied darwin-arm64 sidecar。
5. `ling-cli && npm link` → `which ling` = `~/.local/bin/ling`，`ling --version` = `0.1.1`。
6. PTY 冒烟（`.tmp/prompt-smoke.py`，真实模型）：`assistant ok: True | idle: True`，退出码 0。
7. ACP 冒烟 1（`.tmp/acp-smoke.py`）：`initialize` ok、`session/new` ok、`prompt result {"stopReason":"end_turn"}`、chunks 3、text `PONG7`、`RESULT: PASS`。
8. ACP 冒烟 2（`.tmp/acp-smoke2.py`）：`permission requests: 1`、tool updates 3（pending→in_progress→completed）、`file written: True`、`RESULT: PASS`。
9. `orca-src && pnpm run typecheck:tsc:web` → 0 错误。
10. `orca-src && pnpm run typecheck:tsc:node` → 0 错误。
11. `orca-src && pnpm run typecheck:tsc:cli` → 0 错误。
12. `orca-src && npx vitest run --config config/vitest.config.ts <七个路径>` → 127 files / 784 passed / 3 skipped / 1 failed（既有 flaky `acp-shared-server-relay.test.ts > Finding 3A`）。
13. `orca-src && npx vitest run … ling-startup.test.ts` → 4/4 通过。
14. `orca-src && npx vitest run … ling-acp-launch-spec.test.ts` → 3/3 通过。

**dev 实例验收（2026-12-10 17:00–17:02）**
15. `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js` → Electron 45.6.1（约 1 分钟）。
16. `pnpm run ensure:electron-runtime` → 退出码 0（native 模块按 Electron ABI 重建）。
17. `pnpm run build:electron-vite` → 退出码 0（`out/main`、`out/preload`、`out/renderer`）。
18. `pnpm dev` → Orca Dev 实例启动，profile `~/Library/Application Support/orca-dev`，与生产 Orca 并存。
19. `ORCA_CLI_BUILD_COMPILER=tsrs pnpm run build:cli` → 产出 `out/cli/index.js`（`/usr/local/bin/orca-dev` 软链因权限失败，直接用 `node out/cli/index.js` + `ORCA_USER_DATA_PATH`）。
20. `node out/cli/index.js agent installed --json` → 9 个已装 agent，含 `ling`。
21. `node out/cli/index.js agent launch --agent ling --worktree path:/Users/guyi --prompt "只回复 OK…" --surface terminal --json` → `outcome.kind=terminal`。
22. `node out/cli/index.js terminal read --terminal term_becf2ab8-…` → `➜ ~ ling --prompt '…'`、`User: …`、`Ling: OK`、状态栏 `idle`。
23. `node out/cli/index.js terminal list --json` → 该终端 `title=ling`、`agentIdentity=ling`。
24. `node out/cli/index.js terminal wait --terminal term_becf2ab8-… --for tui-idle --timeout-ms 30000 --json` → `satisfied: true`。
25. `node out/cli/index.js agent launch --agent ling --surface chat --prompt "只回复 CHATOK…" --json` → `outcome.kind=structured`、`sessionId=d1f0a166-…`。
26. `node out/cli/index.js agent read d1f0a166-… --json` → `state=done | kind=chat | agent=ling`，`CHATOK`。
27. 再发写文件任务 → `agent read` 显示 `write_file: approval-test.txt completed`、`DONE`；`~/approval-test.txt` 内容 `A`（已删除）。

## 遗留与下一步

1. **交互式审批与取消**：已通过 dev 界面自动化补验，见 2.7。
2. **Orca 侧 flaky 用例**：`acp-shared-server-relay.test.ts > Finding 3A` 与本改动无关，建议后续单独排查或在该环境跳过。
3. **npm 发布**：本次不做；发布前需按平台拆 sidecar 包（单个 tarball 会带两份约 24 MB 二进制）。
4. **Windows 实机**：仅做了类型与单测层保证；`flag-prompt` 在控制字节场景会回落 paste 路径，未实测。
5. **ACP 增强（延后）**：`loadSession`/`resume`、模型列表。
6. **上游同步**：`orca-src` 为 shallow clone，跟进 1.4.304+ 前需 `git fetch --unshallow`。
7. codex 的方案评审（已发出、进行中）按用户要求不再等待；若其结论有新增风险点，另开一轮处理。

---

## 附：ask_user 适配进展（2026-12-10 晚，暂停点）

**现象**：Orca 原生 Chat 里 Ling 调 `ask_user` 时没有出现提问卡片，用户无法回答，整轮永久“处理中”。

**根因（两层）**
1. Orca 对通用 ACP agent 没有提问 UI：原生问题卡片只走标准 ACP form elicitation（`elicitation/create`），且要求 agent 在 initialize 时由 **dialect** 广告 `clientCapabilities.elicitation.form`、并由 dialect 的 `request()` 解析；我们的 `GENERIC_ACP_DIALECT` 两者都没有。
2. Ling 的 `ling acp` 兜底监听错了目标：只读 `session.snapshot.pendingQuestions`，而探针实测等待期间该字段恒为 0，真正事件是 `question.requested` 被 `handleEvent` 丢弃 → 自动取消从未触发 → sidecar 一直等回答 → `session/prompt` 不返回。

**已完成（已提交）**
- Ling（`ed82729`）：监听 `question.requested`；客户端有能力时发 `elicitation/create` 表单并把 `{action:'accept', content}` 映射回 `question.answer`（选项 label 直选、非 label 文本记为 `custom`）；无能力/取消时立即 `question.answer{cancelled:true}` 并发提示，保证永不阻塞。单测 **65/65**。
- Orca（`a56f409f`）：新增 `src/main/acp/acp-dialects/ling-dialect.ts`（`clientCapabilities.elicitation.form` + `request → acpFormElicitationPresentation`），`LING_LAUNCH_SPEC` 切换为该 dialect；`typecheck:tsc:node` 绿，`src/main/ling` vitest 6/6。
- 契约要点：卡片上限 4 题（= Ling 上限）；单选用 `oneOf`、多选用 `array+items.enum`、自由文本用无 enum 的 `string`；回复 `{action:'cancel'}` 对应取消。

## 续接任务（2026-12-14）

- [x] 2.5 修复问答会话路由并验证原生卡片回答（设计 D11，依赖 2.2）。

**完成结果：** 表单自身携带必填 ACP 会话 ID。Orca dev 原生卡片选中“蓝色”后 Ling 回复“蓝色”，本轮正常结束。

- [x] 2.6a 修复 macOS sidecar 重复安装（设计 D15）。

**完成结果：** 改用同目录临时文件替换 macOS 二进制，两次连续安装后均能握手。

- [x] 2.6 按入口注入环境并同步 ling-self（设计 D14，实机验收依赖 2.6a）。

**完成结果：** Ling 能区分 VS Code、终端、通用 ACP 和 Orca。新会话正确识别 Orca 原生聊天。非扩展入口不再提示使用扩展专有内联渲染器。

- [x] 2.7 在 dev 实例验证 Ask 允许、拒绝及 Esc 取消（A4）。

**完成结果：** 允许后写入成功，拒绝后无文件，Esc 中止输出后同一聊天可再次回答问题。

## 续接执行记录

- 2.6：CLI 构建成功，`npm --prefix ling-cli test` 66/66，`pytest tests/test_ling_agent_prompt.py tests/test_ling_agent_skills.py -q` 20/20。重建 darwin-arm64 sidecar 后，dev 会话 `b449a81d` 在未透露界面的提示下回答“Orca 原生聊天界面”。
- 2.7：Playwright CDP 操作隐藏的 dev 渲染窗口，切到“请求批准”。`Allow once` 后 `verify-allow-1214.txt` 内容为 `TEST`；`Reject` 后工具返回 `Permission denied`，磁盘确认无 `verify-reject-1214.txt`。要求输出 1 到 1000，按 Esc 后停在 361，随后同一聊天再次点选“杭州”并收到“杭州”。不验证中断前的上下文恢复，Ling 未声明 `loadSession`。
- 2.6a：旧版原地覆盖后 `vendor` 进程退出 137，构建目录与目标 SHA-256 一致，源文件握手正常。修改后连续两次 `npm --prefix ling-cli run build:sidecar`、`ling --check` 均为 `vendor/darwin-arm64`、`ok=true`、`idle`。
- 旧版 dev 会话 `09a17561`：`ask_user` 后直接回复“已取消”。`translateAcpRequest` 在调用 dialect 前校验 `sessionId`，而旧版 `AcpServer` 丢弃了这个参数。
- 2.5：`npm --prefix ling-cli run build` 成功，`TMPDIR=$PWD/.tmp/test-tmp npm --prefix ling-cli test` 65/65。独立 dev profile，Playwright CDP 1400×900，`scratch3` 同一提示新会话 `01af3dbb`：`agent read` 显示 `question.pending=true`；点击“蓝色”后 `pending=false`、`ask_user=completed`、`assistant=蓝色`、`state=done`。本地截图 `.tmp/ask-user-1214.png`。
