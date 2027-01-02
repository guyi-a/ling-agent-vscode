# ling-agent

Ling 的终端客户端（TUI）。它通过 stdio JSON-RPC 连接 Ling sidecar，在终端里对话、查看工具调用、处理审批和 `ask_user` 问题。

## 状态

- 版本 `0.1.1`，通过 GitHub Release 分发；**尚未发布到 npm**。
- 支持 Windows x64 与 macOS arm64，要求 Node.js >= 22。
- 复用 Ling 的配置和会话历史：Windows 是 `%APPDATA%\Ling\config.json` + `%LOCALAPPDATA%\ling-agent\sessions.db`，macOS 是 `~/.config/ling-agent/config.json` + `~/Library/Application Support/ling-agent/sessions.db`。
- sidecar 以 `vendor/<platform>-<arch>/ling-sidecar[.exe]` 随包分发，用户不需要安装 Python。

## 开发

```powershell
cd ling-cli
npm install
npm run build
node bin/ling.js --check
node bin/ling.js --workspace E:\some-workspace
node bin/ling.js --prompt "列出当前目录"   # 启动即发送一条任务
```

`npm run dev -- --workspace /path/to/workspace` 可以直接用 `tsx` 跑源码。

测试：

```powershell
npm test
```

真实 sidecar 的冒烟测试（会调用模型）：

```powershell
npm run build
node scripts/tui-smoke.mjs
```

## 使用

工作区目录下：

```powershell
ling                 # 新建会话
ling --continue      # 继续该工作区最近一次会话
ling --prompt "任务"  # 启动后立即把该任务发给 Ling，TUI 保持运行
ling --check         # 只握手并打印 snapshot，不进入 TUI
ling acp             # 由 Orca 等 ACP 客户端通过 stdio 启动
ling --help
```

Orca 原生聊天通过 `ling acp` 显示工具、审批和 `ask_user` 卡片；在 Orca surface 下会从 `ORCA_CLI_COMMAND` 定位并加载打包的 `orca-chat-visuals` 技能，并从 `ORCA_USER_DATA_PATH` / `ORCA_AGENT_SESSION_ID` 推导 `ORCA_CHAT_SCRATCH_DIR`（文件写入限定在该 chat scratch 且仍遵循当前审批模式），以支持 `::orca-visual` 页面；审批模式为 `manual` / `accept-write` / `auto`（Orca 权限菜单分别对应 Ask / Accept edits / Full access），命令白名单保存在工作区 `.agents/settings.local.json`，按钮“以后不再问”会自动写入。支持表单的客户端可提交选项或自定义回答；未声明表单能力时，Ling 会取消该次提问并提示在聊天中回答。ACP 客户端可发送图片输入：bridge 会校验并保存到工作区 `.agents/attachments/`，再把相对路径交给 sidecar；当前模型标记为不支持图片时会明确拒绝并提示切换模型。ACP 的上下文用量通过 `usage_update` 通知同步到客户端（会话新建/恢复、轮次结束、模型切换与压缩变化时刷新）；会话标题通过 `session_info_update` 同步并支持 `/rename <title>`；可用命令通过 `available_commands_update` 暴露内置 `compact`/`rename`/`context`/`plan`、自定义命令（`<workspace>/.agents/commands/*.md` 与 `~/.agents/commands/*.md`，支持 `description`/`argument-hint` 与 `$ARGUMENTS`/`$1` 占位，优先级内置 > 自定义 > 技能，非法/保留文件名跳过并诊断）与技能，`/command-name [args]` 通过 `commands.load` 展开为 prompt，`/skill-name [args]` 会加载并展开技能（支持 frontmatter 的 `disable-model-invocation`、`user-invocable`、`argument-hint`、`allowed-tools` 与 `$ARGUMENTS`/`$1` 参数占位；隐藏技能不出现在菜单中），`/compact` 触发手动压缩；`/context` 输出上下文分类明细（与 Orca OMP context report 文本格式兼容，并在命令广告中携带 `_meta: {"orca/context-report": "omp-v1"}` 以支持 Orca 自动请求隐藏报告）；在 Orca surface 下，动态 MCP 工具名 `mcp_<server>__<tool>` 会映射为 Orca 识别的 `mcp__<server>__<tool>`（管理工具与真实参数/输出保持不变）；`todo_write` 会映射为 Orca 原生任务清单识别的 `TodoWrite`（保留真实 `todos` 与状态，含空列表清空）；`session/delete` 支持幂等清理会话；ACP 会话能力还声明 `session/resume`、`session/list`、`session/fork` 与 `session/close`：`session/list` 按 cwd 列出 Ling 历史会话；`session/fork` 复制会话历史到新会话 ID（不复制运行中的后台任务）；`session/close` 关闭活动父会话时取消当前工作并释放资源但不删除历史，之后仍可 resume，子会话关闭继续用于停止子代理。Orca portable fork/rewind 首轮不会覆盖既有聊天标题；修复前没有 ACP session ID 映射的旧聊天无法自动 resume，会在错误中提示到 Ling VS Code/TUI 历史打开。Orca/ACP 还提供 `/plan` 开发计划模式：`/plan <task>` 进入并开始规划，裸 `/plan` 切换进入/退出（Orca custom ACP 无法显示 Claude 的 `× 规划` chip，因此用同一命令切换）；Plan 模式注入 `create_plan`/`update_plan`，只隐藏 `write_file`/`edit_file`，其余工具保留，计划保存到 `.agents/plans/`；计划创建/更新成功时 bridge 会向 Orca 发送标准 ACP `plan` 更新，把开发计划任务及状态展示为计划文档卡片。Orca 子代理通过 `orca/session/child_update` 上报状态、trace 进度、摘要和错误；ACP `sessionCapabilities.close` 与 `session/close` 支持 Orca 停止后台子代理（sidecar `subagent.stop` 同时支持按 callId 取消前台子代理）。终端直接运行 `ling` 仍使用 TUI，TUI 会把自定义命令和可手动调用的技能合并进 `/` 命令菜单（自定义命令在前、技能在后），并把 `/command-name args`、`/skill-name args` 转给 sidecar 统一展开；VS Code 发送的 `/command-name args`、`/skill-name args` 同样由 sidecar 展开一次。旧 sidecar 没有 `commands.list` 时 ACP 与 TUI 自动降级，仅显示内置命令和技能。

常用斜杠命令：

```text
/help   /new   /status   /quit
/mode [manual|accept-write|auto]
/effort [low|medium|high|xhigh|max]
/history [query]      # ↑/↓ 选择，Enter 打开
/config               # 编辑 Ling 配置
/tasks                /stop-task <taskId>
/details [n]          /last
/attach <path>        /detach
/mcp                  /index
/index-status         /changes [runId]
```

界面支持：

- assistant 输出的 Markdown（标题、粗体、列表、代码块、链接等）。纯文本回合 `Ling` 标签与回答首行同行；含工具的回合按 `runId` 归组，`Ling:` 作为标题，工具卡片和回答缩进在下面。列表按显示宽度预折行，CJK 不会把单个字符挤到最左侧。
- `type="renderer"` 的内联可视化代码块不打印源码，只显示 `[inline visualization · N lines · open in VS Code to view]` 占位。
- 用户消息用绿色 `User:` 标签，assistant 用青色 `Ling:` 标签；两个标签等宽，内容从同一列开始。
- 输入 `/` 弹出命令菜单：↑/↓ 选择，Tab 补全，Enter 执行，Esc 关闭；命令名和说明使用不同颜色。
- 已完成消息写入 scrollback；**底部动态区域在 Orca 连续拖拽 resize 时仍可能叠帧，这是已知未解问题**（用户暂缓处理）。
- 状态信息（mode/workspace/model/phase）在输入框内部；输入框边框颜色跟随审批模式；原生闪烁光标已隐藏。
- 输入框边框/标签颜色跟随审批模式：manual 蓝、accept-write 黄、auto 绿。
- 工具卡片、`/details`、`/last` 的 diff/io overlay。
- `Ctrl+Alt+T` 展开/收起最近一轮的 thinking 块；展开后思考内容和回答都缩进在 `Ling:` 回合内。
- `/attach <path>` 把文件或图片附到下一条消息，`/detach` 清空；图片会复制到 `.agents/attachments/`。终端只能传路径，不能直接粘贴剪贴板图片。
- `/mcp` 查看 MCP 服务器、工具数量和连接状态；`/index` 构建/刷新代码索引（会显示进度），`/index-status` 查看索引统计。
- `/changes [runId]` 查看最近一次 run（或指定 run）修改的文件和 `+added −removed`。
- 审批：仅文件写操作与命令执行；manual 文件编辑展示 diff、accept-write 文件直接放行、auto 不审批。命令白名单位于 `.agents/settings.local.json` 的 `permissions.allowCommands`，无默认放行；“以后不再问”自动写入规则（组合命令按子命令分别记录，复杂命令使用精确规则兜底）。卡片支持允许一次、allowAlways mode/command、拒绝、带反馈拒绝。
- `ask_user`：单选、多选、多问题、自定义回答；Esc 中断当前 run。
- 运行中发送的消息在对话下方显示为 `Queued · N`（最新在上）；按 Esc 中断当前 run 并 promote 顶部（最新）消息。
- 历史、后台任务使用 overlay；`/history` 里用 ↑/↓ 选中某条记录后按 Enter 直接恢复会话。
- `/config` 在输入框里编辑 Ling 配置：↑/↓ 选字段，Enter 编辑，Esc 取消/关闭；API Key 显示为 `set/unset`，输入时用 `*` 遮挡。保存后需要重启 `ling` 生效。

快捷键：Enter 发送，Shift+Tab 循环切换审批模式，Ctrl+Alt+T 展开/收起 thinking，Esc 中断/关闭，Ctrl+C 取消/退出，Ctrl+D 退出。

## 配置

配置文件和 VS Code 版共用：

- Windows：`%APPDATA%\Ling\config.json`
- macOS：`~/.config/ling-agent/config.json`（旧的 `~/Library/Application Support/Ling/config.json` 作为只读回退）
- 模型、API Key、Base URL、API 协议等都从该文件读取，CLI 参数可以覆盖模型/协议/Base URL。
- 没有配置文件时 TUI 仍能启动；在 TUI 里输入 `/config` 即可创建并编辑，保存后重启 `ling` 生效。
- shell 里的 `LING_*`、`DEEPSEEK_*`、`OPENAI_*` 会被清掉，避免旧值串进 sidecar。
- `/config` 只更新配置中对应的字段，保留未知字段；文件写入使用临时文件替换，并尝试设为 0600。
- API Key 不会出现在终端输出、日志或 `--debug-log` 中；`/config` 列表只显示 `set` / `unset`。

## 架构

```text
ling (Node/TypeScript + Ink)
  └─ NDJSON JSON-RPC over stdio
       └─ ling-sidecar[.exe] (PyInstaller, Python harness)
```

- `src/config.ts`：配置读取、CLI 覆盖、sidecar 环境与启动方式。
- `src/rpc.ts`：子进程 RPC 客户端。
- `src/tui/App.tsx`：Ink 界面、输入、流式事件、审批/问题、历史/队列/后台。
- `src/tui/markdown.tsx`：把 `marked` token 渲染成 Ink 组件。
- `src/tui/detail.tsx`：工具 diff/io 和审批命令/内容/diff。
- `src/tui/index.tsx`：启动 sidecar、初始化、渲染。

## 打包

```bash
cd ling-vscode
LING_PYTHON_PATH=../.venv/bin/python LING_SIDECAR_TARGET=darwin-arm64 npm run build:sidecar

cd ../ling-cli
npm run build
npm run build:sidecar   # 复制到 vendor/<platform>-<arch>/
npm run build:skills    # 复制 .agents/skills 到 skills/
npm pack --dry-run      # prepack 会自动再执行上面三步
```

- sidecar 不能交叉编译：在 macOS 上产 `darwin-arm64`，在 Windows 上产 `win32-x64`；用 `LING_SIDECAR_TARGET` 指定目标。
- `npm run build:sidecar:binary` 会调用 `ling-vscode` 的构建脚本（需要 Python 侧已装 `pyinstaller` 与 `ling/requirements.txt`）。
- 本地安装：`npm run build && npm run build:sidecar && npm link`，之后 `ling` 就在 PATH 上。
- `vendor/` 和 `skills/` 是构建产物，不提交到 git。

## 测试

```powershell
npm test
```

测试覆盖 Ink 交互、参数解析、Markdown、配置、RPC 与 ACP 会话桥接。CI 在 `.github/workflows/ling-cli.yml` 里跑 `npm ci` + `npm test`。

真实 sidecar 冒烟（调用模型）：`node scripts/tui-smoke.mjs`，覆盖聊天、审批、`/last` diff、`/history` 选择恢复。

## 限制

- 支持 Windows x64 与 macOS arm64；对外发布前建议拆出 `@ling/sidecar-<platform>-<arch>` 平台包，避免单个 tarball 同时带两份 sidecar。
- 输入仍是单行；Alt+Enter 多行输入待补。
- 已完成消息已用 `<Static>` 写入 scrollback；动态区域只保留当前 run 和输入控件。
- 不做图片内联；附件通过 `/attach` 按路径接入，代码索引未接。
- Ctrl+Alt+T 只能展开最近一轮的 thinking；更早的历史 thinking 已写入 scrollback，不能原地重排。
- 不要和 VS Code 同时操作同一个活动会话；历史库共享，运行态不共享。
