# Ling × Orca 两阶段接入技术方案

> 状态：已实施并完成 dev 实例联调验收（A1–A4 主路径通过；交互式审批/Esc 取消待人工补验）。实施进度、任务勾选与验证证据见
> [`2026-12-10-ling-orca-integration-development-plan.md`](2026-12-10-ling-orca-integration-development-plan.md)。
>
> 范围：让 Ling 先以终端 Agent 形态接入 Orca 的终端 Pane，再以 ACP Structured Agent 形态接入 Orca 原生 Chat。

## 0. 目标与成功标准

**总目标**：让 Ling（`/Users/guyi/ling-agent-vscode`）成为 Orca（`/Users/guyi/orca-src`）的一等 Agent，分两阶段交付：先以 TUI Agent 形态跑在 Orca 终端 Pane 里，再以 ACP Structured Agent 形态接入 Orca 原生 Chat。

**仓库分工**：所有代码由我（DSH 会话）在两个仓库分别改，无并发写。
- `ling-agent-vscode`：从 `main` 拉 `feat/orca-integration`，新增 CLI 能力与 ACP 适配器。
- `orca-src`：从 `c0ad98d7` 拉 `feat/ling-tui-agent`，注册 agent 与 ACP spec，不动 `main`。

**成功标准**

| 编号 | 标准 | 证据 |
|---|---|---|
| A1 | `ling --prompt "<task>"` 在不模拟键盘输入的前提下把任务交给 Ling，TUI 正常流式输出并回到 idle | 终端录屏/日志 + `ling-cli` 新单测 |
| A2 | Orca Agent 选择器出现 Ling，选中后在当前 worktree 的 Pane 里启动 `ling`，启动命令里带 `--prompt`，任务真实开跑 | `pnpm dev` 实际操作 + Orca 终端输出 |
| A3 | Orca 能识别 Ling 的进程与空闲状态（标题/状态不卡在 running） | Orca 侧状态显示 + `expectedProcess` 命中 |
| A4 | Orca 原生 Chat 里能与 Ling 对话：文本流式、工具卡片、审批卡片可批准/拒绝、可取消 | `pnpm dev` 操作 + ACP 往返日志 |
| A5 | 两个仓库各自的门禁（tsc/vitest/node --test）全绿 | 命令输出 |

---

## 1. 已锁定的关键决策

| 编号 | 决策 | 理由 / 影响 |
|---|---|---|
| D1 | Ling 只新增 `--prompt <text>`，**不支持位置参数 prompt** | 对应 Orca `promptInjectionMode: 'flag-prompt'`（`flag-prompt-startup.ts:30-37` 拼 `--prompt "<quoted>"`），零 paste 竞态；现有"位置参数即报错"的行为保留，不引入歧义 |
| D2 | `--prompt` 在 App 挂载后由一次性 `useEffect` 调用 `sendPrompt`，**不写 stdin** | 写 stdin 会撞 Ink 8 raw-mode/解析器重置丢字节（`tui-smoke.mjs` 都要 delay 300ms）；App 内注入还能复用 readOnly 拦截与错误提示 |
| D3 | `--prompt` 启动前 fail fast：`--check` 与 `--prompt` 互斥报错；缺 apiKey 直接报配置错误 | 否则会变成"sidecar 起来了但模型调用失败"的 `run.failed`（`sessions.py:1550`） |
| D4 | 阶段一只改 TypeScript，**不改 Python RPC 契约** | `session.start` 已接受 `prompt/workspaceRoot/approvalMode/reasoning`（`server.py:326-390`） |
| D5 | 阶段一不做 npm 发布；只交付"本机能安装、能被 Orca 拉起"+ 可生成本地产物 | 发布涉及双平台二进制合并/平台包拆分与 registry 限制，与验收目标无关，列入延后 |
| D6 | macOS 上用**真实 darwin sidecar 二进制**验收（`vendor/darwin-arm64/ling-sidecar`），不依赖 `LING_SIDECAR_PATH` | Orca 从自己的环境拉进程，env 不可控；`resolveSidecar` 已按 `${platform}-${arch}` 查找（`config.ts:322-337`） |
| D7 | ACP 服务端用 **TypeScript 在 `ling-cli` 内实现**（`ling acp`），不用 Python 重写 | 复用现成 `SidecarClient`/`ui.event`；sidecar 已暴露完整会话、审批、问答面；Python 侧零改动 |
| D8 | 每个 ACP session 独占一个 sidecar 进程（懒创建，`Map<sessionId, SidecarClient>`） | ACP 允许一个进程多会话，而 Ling sidecar 一次只持有一个活动会话；Orca 默认也要每 chat 一个 ACP 进程，语义一致 |
| D9 | ACP v1 只实现 `initialize / session/new / session/prompt / session/cancel / session/update / session/request_permission`，**不广告 `loadSession`，不实现 fs/terminal client 能力** | Orca 的 `clientCapabilities` 明确 `fs=false, terminal=false`（`acp-session-runtime.ts:104-112`），Ling 自己读写文件、自己跑命令，正好吻合 |
| D10 | ACP v1 不广告 modes/configOptions/model；权限模式用 `ask/full-access` 两档，`full-access` 通过 argv `--mode auto` 落地 | 避免两套权限真值源（Orca 的权限下拉 vs Ling 的 `session.setMode`）；`--mode auto` 时 Ling 仍对 destructive 命令拦截，符合"Ling 掌握最终执行权" |
| D11 | 问答（`question.requested`）在 v1 自动 `question.answer {cancelled:true}` 并在聊天里提示；`elicitation/create` 放 2.x | Orca 只在 dialect 打开 elicitation 时才发表单，v1 不做可避免大块 UI 语义工作量 |
| D12 | 文档（设计文档 + 开发计划）只放 Ling 仓库根目录，Orca 仓库只放代码 | `orca-src` 是上游 shallow clone，加文档只会污染 rebase；单一事实源在 Ling 库 |
| D13 | 不采用 Orca 插件路线 | `agentHarnesses` 被 schema 强制为空数组（`plugin-contribution-points.ts:90-127`），必须改 Orca 源码 |

---

## 2. 阶段一：Ling 作为 Orca 终端 Agent

### 2.1 公共接口变更（Ling CLI）

新增可选参数，默认行为不变：

```text
--prompt TEXT      以该任务启动会话（启动后保持 TUI 运行）
```

- 与 `--check` 互斥：两者同时出现 → `ling: --prompt cannot be combined with --check.` 退出码 2。
- 与 `--resume` 组合允许：先打开最近会话，再注入任务。
- 缺 `apiKey` → 启动前报 `No API key configured. Run ling once and use /config, or set LING_API_KEY.`（复用 `requireApiKey`），不启动 TUI。
- prompt 原文透传（不去首尾空白以外的加工），允许以 `-` 开头（`value()` 直接取下一 token）。

改动点：
- `ling-cli/src/index.ts`：`ParsedArgs`/`USAGE`/`parseArgs` 加分支；`--check + --prompt` 校验；导出 `parseArgs` 供测试。
- `ling-cli/src/config.ts`：`CliOptions` 加可选 `prompt?: string`（保持可选，避免动现有测试工厂 `config.test.ts:18-30`）；源码兜底 python 名 darwin 下改 `python3`（`config.ts:352-353`）。
- `ling-cli/src/tui/index.tsx`：`options.prompt` 作为 `initialPrompt` 传入 `<App/>`；prompt 模式先 `requireApiKey`。
- `ling-cli/src/tui/App.tsx`：`AppProps` 加可选 `initialPrompt?: string`；在 `sendPrompt`（`:1314`）定义之后加一次性 effect（`useRef` 守卫），等首帧 `initialSnapshot` 就绪后 `sendPrompt(initialPrompt, [])`；失败走 `setNotice` 而非退出；超时沿用 30s（若实测冷启动卡边缘，改为 60s 并在计划里记录）。

### 2.2 跨平台打包与本地安装（Ling）

- `ling-cli/scripts/copy-sidecar.mjs`：删除硬编码 `ling-sidecar.exe`/`win32-x64`；按 `LING_SIDECAR_TARGET ?? ${process.platform}-${process.arch}` 选择 `ling-sidecar[.exe]`，从 `ling-vscode/resources/sidecar/` 复制到 `ling-cli/vendor/<target>/`；目标不支持时报错列出 `win32-x64 | darwin-arm64`（复刻 `platform-target.mjs` 的 TARGETS）。
- `ling-cli/package.json`：`os: ["win32","darwin"]`、`cpu: ["x64","arm64"]`；`build:sidecar` 支持 target；`pack:win` / `pack:mac` 保留；`prepack` 保持 `build + build:sidecar + build:skills`（用 `LING_SIDECAR_TARGET` 指定目标）。
- `ling-cli/README.md`：补 macOS 支持、`--prompt` 用法、`ling acp` 占位说明、"先构建 sidecar 再 `npm link`"的本地安装步骤。
- `.github/workflows/ling-cli.yml`：改为 `windows-latest` + `macos-15` matrix；加 `setup-python 3.12`、`pip install -r ling/requirements.txt pyinstaller`、构建 sidecar、`npm test`。**不加 publish 步骤**。
- 本地安装（验收路径）：
  ```bash
  cd ling-vscode && LING_PYTHON_PATH=<repo>/.venv/bin/python \
    LING_SIDECAR_TARGET=darwin-arm64 npm run build:sidecar
  cd ../ling-cli && npm install && npm run build && npm run build:sidecar && npm link
  ```
  （`<repo>/.venv` 已含 httpx/mcp/pypdf；需 `pip install pyinstaller` + `-r ling/requirements.txt`）

### 2.3 Orca 侧注册清单（TUI Agent）

按 `reasonix` 的最小足迹逐项落地：

| 文件 | 改动 |
|---|---|
| `src/shared/agent-launch/catalog/tui-agent.ts` | 联合类型末尾加 `\| 'ling'`（末尾插入以减少上游冲突） |
| `src/shared/agent-launch/catalog/tui-agent-config.ts` | 加一行 `ling: { detectCmd: 'ling', promptInjectionMode: 'flag-prompt' }`（`expectedProcess`/`launchCmd` 默认取 `detectCmd`） |
| `src/shared/agent-launch/catalog/tui-agent-display-names.ts` | `ling: 'Ling'` |
| `src/shared/agent-launch/catalog/tui-agent-selection.ts` | `'ling'` 加入 `TUI_AGENT_AUTO_PICK_ORDER`（放在 dsh/reasonix 段之后，与 catalog 顺序保持一致） |
| `src/shared/agent-status/identity/agent-kind.ts` | `ling: 'ling'`（`satisfies Record<TuiAgent, ConcreteAgentKind>`） |
| `src/shared/telemetry/schemas/telemetry-property-schemas.ts` | `AGENT_KIND_VALUES` 加 `'ling'`（否则 zod enum 运行期丢弃事件） |
| `src/shared/agent-status/presentation/agent-type-icon-agent.ts` | `ling: true`（`ICONABLE_AGENT_TYPES` 是精确 Record） |
| `src/shared/agent-status/presentation/agent-type-label.ts` | `ling: 'Ling'`（`Record<string,string>`，不强制但补上） |
| `src/shared/skills/installation/skills-cli-agent-keys.ts` | `ling: null`（精确 `satisfies Record<TuiAgent, string\|null>`） |
| `src/shared/agent-icons/ling.png`（新增） | 从 `ling-vscode/media/icon.png` 复制并裁成 128px |
| `src/renderer/src/components/agent/icons/agent-favicon-assets.ts` | import png + 注册 `ling` |
| `src/renderer/src/lib/agent-catalog/agent-catalog-entries-secondary.ts` | 加 `{ id:'ling', label: translate('auto.lib.agent.catalog.ling_label','Ling'), cmd:'ling', homepageUrl:'https://github.com/guyi-a/ling-agent-vscode' }` |
| `src/renderer/src/i18n/locales/en.json` | 加 `ling_label: "Ling"`（该前缀属 `ENGLISH_ONLY_KEY_PREFIXES`，无需改其它 locale）；`locale-translation-policy.mjs` 的 `NEVER_TRANSLATE_VALUES` 加 `'Ling'` |
| `docs/site/content/docs/agents/supported.mdx` | 表格加 Ling 行 |

明确不改：`agent-headless-command.ts`（Ling 无 headless 子命令）、`skill-install-providers.ts`（Ling 暂不接 Orca skills 安装，非必需）、`draft-paste-ready-scanner.ts`（flag 模式不需要 composer marker；Windows 控制字节回落路径的稳定性列为风险 R4）。

### 2.4 数据流（阶段一）

```text
Orca renderer  →  terminal spawn: `ling --prompt "<task>"`
                       ↓ (PTY)
                 ling-cli: parseArgs(--prompt) → 校验 apiKey
                       ↓
                 App mount → effect → session.start{prompt, workspaceRoot, approvalMode}
                       ↓ (stdio NDJSON)
                 Python sidecar: 起 agent run → ui.event 流 → TUI 渲染
                       ↓
                 Orca: expectedProcess=ling 识别 Pane 归属；标题/状态由 PTY 输出推断
```

### 2.5 边界与失败模式（阶段一）

| 场景 | 行为 |
|---|---|
| `--prompt` 同时给 `--check` | 退出码 2，明确报错 |
| 无 apiKey | 启动前报错，不渲染 TUI、不 spawn sidecar |
| prompt 为空字符串 | `--prompt ""` → 报 `--prompt requires a non-empty value.` |
| 任务执行失败（模型/网络） | TUI 内显示错误 entry，进程不退出（Ling 现有行为） |
| 会话已在运行（重启注入） | 不适用：每次启动是独立进程 |
| Windows cmd/PowerShell + prompt 含控制字节 | Orca 自动回落 `stdin-after-start` paste 路径（`tui-agent-startup.ts:113-116`），使用默认 `render-quiet-after-bracketed-paste`；若实测 paste 落空，追加 `ling-composer-prompt` marker（单列后续单元，不在本次验收内） |
| 非 TTY 启动 | 保持现有 `runTui` 抛错（Orca 一定用 PTY） |
| Orca resize / 连续拖拽 | Ling 已知 Ink 底部叠帧问题，不阻塞注入，记录为体验债 |

### 2.6 测试与验收（阶段一）

**Ling**
- 新增 `ling-cli/src/tests/index.test.ts`：`--prompt` 解析、`--prompt` 与 `--check` 冲突、空值、`-` 开头 prompt、`--` 后的处理（若实现）。
- `ling-cli/src/tests/app.test.tsx`：新增"挂载后自动发送 initialPrompt"用例（FakeClient 断言 `session.start` 的 `prompt/workspaceRoot/approvalMode`），并断言仅发送一次。
- `npm test`（47 → 50+）全绿；`npm run build` 无 TS 错误。
- 手工：`cd /tmp/scratch && ling --prompt "列出当前目录"` → 流式输出后回到 idle，Ctrl-C 正常退出。

**Orca**
- 前置：`corepack enable && pnpm install --frozen-lockfile`。
- `pnpm run typecheck:tsc:web`、`pnpm run typecheck:tsc:node`、`pnpm run typecheck:tsc:cli` 三 project 全绿。
- `pnpm vitest run --config config/vitest.config.ts src/shared/agent-launch src/renderer/src/lib/agent-catalog src/shared/agent-status src/shared/skills/installation` 全绿（重点用例：`agent-catalog-entries.test.ts` 的 `lists every agent once…`）。
- `pnpm dev` 手工：新建 worktree → Agent 选择器见 Ling → 选 Ling 派发任务 → 终端出现 `ling --prompt` 命令行、Ling TUI 启动并开跑 → Pane 状态正确。

**验收判定**：A1–A3 全部满足，且上述命令输出留档。

---

## 3. 阶段二：Ling 作为 ACP Structured Agent

### 3.1 Ling 侧新增模块（TypeScript，无新依赖）

```text
ling-cli/src/acp/
  index.ts      runAcp()：标准输入 NDJSON JSON-RPC 循环、方法路由、生命周期
  protocol.ts   手写 ACP 类型与校验（不引入 zod，保持 4 个运行时依赖不变）
  bridge.ts     SessionBridge：每个 ACP session 一个 SidecarClient，负责映射与状态机
  update.ts     snapshot/ui.event → session/update 的差分器
```

入口：`ling acp`（`index.ts` 识别首个子命令，剩余参数复用现有 options：`-w/--workspace`、`--mode`、`--model`、`--effort`、`--python`、`--debug-log`）。`--prompt` 与 `acp` 子命令互斥。

### 3.2 ACP 方法实现与映射表

| ACP（Orca → Ling） | Ling 侧 | 备注 |
|---|---|---|
| `initialize` | 校验 `protocolVersion`，返回 `{protocolVersion:1, agentCapabilities:{loadSession:false, promptCapabilities:{image:false, audio:false, embeddedContext:false}}, authMethods:[]}` | 不 ad 认证方法 → Orca 不显示登录项 |
| `session/new` `{cwd, mcpServers}` | 生成 ACP `sessionId`；spawn `SidecarClient` → `initialize` → `session.new`；`cwd` 覆盖 `--workspace` | `mcpServers` v1 忽略（Ling 用自身 MCP 配置），记录限制 |
| `session/prompt` `{sessionId, prompt}` | 拼 text 块 → `session.start{prompt, workspaceRoot, approvalMode, reasoning}`；等 `session.snapshot.phase` 由 running 回落到 idle/cancelled/failed | 返回值 `{stopReason:'end_turn' \| 'cancelled' \| 'refusal'}`；busy 时返回 JSON-RPC error |
| `session/cancel` | `session.cancel`；pending permission 一律按 cancelled 收尾 | |
| `session/update`（通知） | `message.delta`→`agent_message_chunk`；`thinking.delta`→`agent_thought_chunk`；snapshot `entries` 差分→`tool_call`/`tool_call_update` | 工具 kind 映射：写文件→`edit`、读→`read`、命令→`execute`、检索→`search`、其它→`other` |
| `session/request_permission`（Ling → Orca） | snapshot `pendingApprovals` 新增项 → 发请求；响应 option：`allow_once`→`approval.resolve{approved:true,remember:false}`；`allow_always`→若 `allowAlways.kind==='mode'` 先 `session.setMode` 再 resolve，否则 `remember:true`；`reject_once/always`→`approved:false`（Ling 无持久 deny，`reject_always` 退化为 once） | `effectDigest` 原样回传 |
| `session/set_mode` | 若收到，映射到 `session.setMode`（manual/accept-write/auto/plan） | v1 不主动广告 modes，仅兼容 |
| stdin 关闭 / `shutdown` | 关闭全部 `SidecarClient`，退出码 0 | 进程级清理 |

`question.requested` → v1 立即 `question.answer{callId, cancelled:true}`，同时发一条 `agent_message_chunk` 说明"Ling 需要交互式提问，Orca 暂不支持"。

### 3.3 Orca 侧 ACP 接入

| 文件 | 改动 |
|---|---|
| `src/main/ling/ling-acp-launch-spec.ts`（新增，照 auggie 46 行最小式） | `agent:'ling'`、`command:'ling'`、`args:({fullAccess}) => fullAccess ? ['acp','--mode','auto'] : ['acp']`、`ignoreAgentCommandSetting: true`、`env:{}`、`dialect: GENERIC_ACP_DIALECT`、`loginCommand: []`、`account: directoryAccountBinding('LING_HOME', home => join(home,'.config','ling-agent'))`、`installDirectories: () => []`、`minimumVersions: ['0.1.1']`（发布后按实际版本抬高）、`modelDiscovery: {kind:'unavailable', reason:'Ling 的模型由本机配置决定，ACP 不暴露模型列表'}`、`transcriptImport: null`、`sessionHistory: {rowAgents: [], rowSessionId: l => l.handle.nativeId, parseResumeArgs: () => null}`、`keepsEverySession: true` |
| `src/main/acp/launch/acp-launch-registry.ts` | import + 加入 `ACP_LAUNCH_SPECS` |
| `src/shared/agent-launch/catalog/acp-chat-command-display.ts` | 加 `ling: { command: 'ling', args: ['acp'] }`（Chat 命令与终端命令不同，配合 `ignoreAgentCommandSetting`） |
| `src/shared/agent-launch/permissions/agent-chat-permission-support.ts` | `NATIVE_CHAT_AGENTS` 加 `'ling'`；`AGENT_CHAT_PERMISSION_MODES_BY_AGENT.ling = ACP_CHAT_PERMISSION_MODES`（ask/full-access） |
| `src/shared/agent-launch/permissions/agent-chat-permission-support.test.ts` | 硬编码 `23` 改 `24`，`agentsWithoutModes`/fallbacks 表同步 |
| `src/main/ling/ling-acp-launch-spec.test.ts`（新增，仿 `qoder-cn-acp-launch-spec.test.ts:79-87`） | 断言 `acpLaunchSpecFor('ling')` 存在、`isNativeChatAgent('ling')` 为 true、`command/args` 形状 |
| `src/shared/agent-launch/startup/readiness/draft-paste-ready-scanner.test.ts` | 不动（未新增 marker） |

### 3.4 数据流（阶段二）

```text
Orca main: spawn `ling acp`（stdio ACP JSON-RPC，protocolVersion=1）
   ↓ session/new{cwd}
ling acp: spawn sidecar → initialize → session.new → 返回 {sessionId}
   ↓ session/prompt{text}
ling acp: session.start → 订阅 ui.event/session.snapshot
   ├→ message.delta / thinking.delta  ⇒ session/update(agent_message_chunk / agent_thought_chunk)
   ├→ entries 差分为 tool_call / tool_call_update
   └→ pendingApprovals 新增 ⇒ session/request_permission ⇄ Orca 用户决策 ⇒ approval.resolve
   ↓ run 结束（phase=idle/cancelled/failed）
ling acp ⇒ session/prompt 返回 {stopReason}
```

### 3.5 边界与失败模式（阶段二）

| 场景 | 行为 |
|---|---|
| Orca 的 `mcpServers` | v1 忽略；在聊天侧提示"Ling 使用自身 MCP 配置" |
| 图片/资源块 | 忽略非 text 块并发一条提示（`promptCapabilities.image=false`） |
| sidecar 崩溃 | `session/prompt` 返回 JSON-RPC error（`-32603`），关闭该 session 的 client |
| 审批时用户取消 run | 先把 pending permission 以 cancelled 回复 Orca，再 `session.cancel` |
| 同一 session 并发两次 prompt | 直接返回 error `prompt already in progress`（Orca 按序发送，正常不会触发） |
| 长时间任务 | 无限等待 phase 回落，不做超时（Orca 自己支持 cancel） |
| 会话恢复 / loadSession | v1 不广告；Orca 不调用 |
| 模型/effort 切换 | v1 不暴露；由 Ling 本机配置决定 |

### 3.6 测试与验收（阶段二）

**Ling**
- `SessionBridge` 用可注入的 `SidecarLike`（`call/onEvent/close`）做单测：`src/tests/acp-bridge.test.ts`（prompt 生命周期、取消、审批 option 映射、tool_call 差分）。
- 协议层单测：`src/tests/acp-server.test.ts`（initialize 能力、未知方法 `-32601`、session/new 两会话隔离）。
- 集成测试：用 `rpc.test.ts` 的 fake-sidecar 模式（`src/tests/rpc.test.ts:10-48`）起一个假 sidecar，`LING_SIDECAR_PATH` 指向它，真实跑 `ling acp` 走完 new→prompt→update→end_turn。
- `npm test` 全绿。

**Orca**
- `pnpm run typecheck:tsc:node` + `:web` + `:cli` 全绿。
- `pnpm vitest run --config config/vitest.config.ts src/main/acp src/shared/agent-launch/permissions src/main/ling` 全绿。
- `pnpm run verify:acp-protocol` 无变更（未改生成协议）。
- `pnpm dev` 手工：新建 Chat → 选 Ling → 发消息 → 文本流式出现 → 工具卡片出现 → 触发写文件审批 → 批准/拒绝各验一次 → Ctrl-C 取消返回 cancelled。

**验收判定**：A4 满足，且上述命令输出留档。

---

## 4. 实施单元与顺序

实施单元的编号、依赖顺序、勾选状态与每个单元的验证证据，统一维护在开发计划
[`2026-12-10-ling-orca-integration-development-plan.md`](2026-12-10-ling-orca-integration-development-plan.md)，
本文只保留方案事实源，不重复任务状态。

## 5. 风险与回滚

| 编号 | 风险 | 缓解 / 回滚 |
|---|---|---|
| R1 | `orca-src` 是 **shallow clone（仅 1 个 commit）**，当前无法 rebase 上游 | 本次不做 rebase；如后续要跟上游，先 `git fetch --unshallow`。改动全部集中在特性分支，可整分支丢弃 |
| R2 | `pnpm install` 体量大且带 26 个 `patchedDependencies` + `minimumReleaseAge`，可能失败 | 先 `--frozen-lockfile`；失败则记录错误并按 pnpm 提示逐项处理，不擅自改 lockfile |
| R3 | `tui-agent-config.ts` 已贴近 `max-lines 300` ratchet 阈值，加一行可能触发 lint 门禁 | 首次提交用单行紧凑配置；若越线，把 ling 配置拆到 `tui-agent-config-ling.ts` 再在聚合处合并，并在计划里记录 |
| R4 | Windows 控制字节场景回落 paste 路径，Ink 8 对 bracketed paste 的剥离未实测 | 本次验收只在 macOS；Windows 只做类型/单测保证，实机验证列为后续单元 |
| R5 | Orca 侧改动点全是上游高频冲突热点 | 改动压到最少：配置 1 行 + 若干精确 Record 补 key；分支隔离，提交信息用 `feat(ling): …` 便于 `git apply` 复用 |
| R6 | ACP 适配器依赖 snapshot 差分推断工具状态，可能漏事件 | 以 `session.snapshot` 全量为事实源做幂等差分（记录已发 toolCallId → 状态），不依赖事件到达顺序 |
| R7 | Ling 首轮 `message.delta` 在注入时机上可能丢失 | 注入点放在 App 内 effect（已有事件订阅），并加"首轮消息以 snapshot 补齐"的兜底断言；单测覆盖 |
| R8 | 本机 `.venv` 缺 pyinstaller/websockets 导致 sidecar 构建失败 | 先 `pip install -r ling/requirements.txt pyinstaller`；失败则用 `LING_PYTHON_PATH=.venv/bin/python` + 源码 sidecar 做临时验证，但验收仍要求真实二进制 |

**回滚**：Ling 侧三项改动（`--prompt`、打包、ACP）相互独立，可单个 revert；`--prompt`/`acp` 都是新增入口，默认路径行为不变。Orca 侧全部是"新增成员/加一行"，回滚只需删除 `'ling'` 并同步清测试，`main` 未被触碰。

---

## 6. 本期不做（延后）

1. npm 正式发布与双平台单包/平台包拆分（D5）。
2. Orca 插件路线（D13）。
3. ACP `loadSession`/`session/resume`、会话历史与 transcript 导入（`sessionHistory` 先 stub）。
4. ACP 模型列表/effort 选择器（`modelDiscovery: unavailable`）。
5. ACP 问答表单（`elicitation/create`）与 Orca `skillRoots`/`instructions` 注入。
6. Windows 实机验收、Linux 支持。
7. `ling-composer-prompt` marker 与 Windows paste 稳定性加固（视 R4 实测决定）。
8. Orca 上游 PR。

---

## 7. 假设

1. 验收平台是本机 macOS arm64；Windows 仅保证类型与单测层正确。
2. Ling 的 API key/模型已配置（`~/.config/ling-agent/config.json` 存在），阶段一启动注入不需要额外配置页面。
3. Orca 用源码 `pnpm dev` 验证，不打包、不签名。
4. 允许在 Orca 仓库建本地分支并保留未推送提交；不做 fork。
5. 本会话文件策略可能为只读，写文档/改代码时会逐次请求授权，不影响方案执行。
