# Ling — 项目说明

Ling 是一套本地运行的 agent harness，通过 VS Code 扩展交付。它负责工具、审批、技能和上下文，让用户留在编辑器里继续工作。仓库由两半组成：
TypeScript 扩展是 VS Code 前端，Python sidecar 是 harness 本体，负责 agent、工具、检索与持久化。

- `ling-vscode/`：VS Code 扩展（`extension.ts`）+ React 19 webview + 打包脚本。
- `ling-cli/`：TypeScript/Node 终端客户端（npm 包 `ling-agent`，命令 `ling`），用 Ink 8 渲染，通过 stdio JSON-RPC 复用 sidecar；发布时随包带当前平台的 sidecar（`ling-sidecar.exe` / `ling-sidecar`）。
- `ling/`：Python 包（sidecar）。**没有 pyproject / ruff / mypy 配置**，依赖在 `requirements.txt`，包括 `httpx`、`mcp`、`pypdf`、`websockets`。
- `.agents/skills/`：内置技能的**唯一源**（`pdf`、`pptx`、`docx`、`inline-visualization`、`browser-bridge`、`frontend-design`、`computer-use`），构建时复制到 `ling-vscode/resources/skills/`（该目录被 gitignore）。
- `.agents/{memory,code-index,plans,attachments}/`：运行时状态，只有 `skills`、`commands` 和 `memory` 应纳入版本控制；`.agents/mcp.json` 是可选项目 MCP 配置，只有本地信任后才加载。旧 `.ling` 路径不再重定向，仅旧会话附件元数据保留只读归一化。
- 记忆分两级：**工作区记忆**在 `.agents/memory/*.md`（随仓库走，当前为空），**全局记忆**在 `~/.agents/memory/*.md`（`LING_GLOBAL_MEMORY_ROOT` 可覆盖；首次启动从旧的平台目录非破坏性复制迁移）。跨项目的稳定偏好放全局，项目约定放工作区，同名以工作区为准。
- `~/.agents/skills/`：用户共享全局技能库（与 Orca 等共用）。插件启动时把内置技能同步到这里（SKILL.md 标 `source: ling`），manifest 为 `.ling-skills.json`，升级只覆盖未本地修改的托管技能，移除的内置技能会清理未本地修改的托管副本；加载优先级为内置 > Orca 打包 > 全局无来源 > 工作区。`LING_GLOBAL_SKILLS_ALLOW` / `LING_GLOBAL_SKILLS_DENY` 可过滤共享全局技能；`LING_CLAUDE_SKILLS=1` 才额外读取全局/工作区 `.claude/skills`。Orca surface 下 CLI 从 `ORCA_CLI_COMMAND` 推导 `LING_ORCA_SKILLS_ROOT`（`native-chat-visuals/skills`）并从 `ORCA_USER_DATA_PATH` + `ORCA_AGENT_SESSION_ID` 推导 `ORCA_CHAT_SCRATCH_DIR`；`CodingAgent` 仅在两者可用且 skill 存在时把该 chat scratch 目录加入 `Workspace` 额外可写根（`write_file`/`edit_file` 仍走审批，scratch 写入不进入工作区 diff），并在提示词注入 Orca visuals 策略与 `::orca-visual` 契约。
- 指令文件优先读取 `AGENTS.md`；仅当工作区不存在 `AGENTS.md` 时回退到 `CLAUDE.md`。不要改写或合并 Orca 写入的 `AGENTS.md` managed block。
- 自定义命令：工作区 `<workspace>/.agents/commands/*.md` 与全局 `~/.agents/commands/*.md`（`LING_GLOBAL_COMMANDS_ROOT` 可覆盖全局根）；同名工作区覆盖全局。仅平铺 Markdown，文件名为小写 kebab-case 命令名（≤64 字符），frontmatter 支持 `description`（缺省取正文首行）与 `argument-hint`；正文必填，支持 `$ARGUMENTS`/`${ARGUMENTS}`/`$1` 占位符。命令只是显式触发的 prompt 模板，不执行 shell、不改变审批约束；保留名（help/compact/plan/context/rename/…）跳过，非法文件写诊断并忽略。显式 `/name args` 优先级：内置命令 > 自定义命令 > 同名技能；TUI/ACP 菜单通过 sidecar `commands.list` 加载，ACP 展开走 `commands.load`，TUI/VS Code 由 sidecar `CodingAgent.prompt` 统一展开一次（ACP bridge 不重复展开）。实现见 `ling/ling_agent/commands.py`。
- Orca surface（`LING_SURFACE=orca`）不暴露 Ling 自带的 `browser_bridge` / `computer_*` 工具及 `browser-bridge` / `computer-use` 技能，浏览器与桌面操作改用共享 `~/.agents/skills` 中的 `orca-cli` / `orca-computer-use` 技能和 `orca` CLI；Orca 打包的 `orca-chat-visuals` 仅在 skill root 与 chat scratch 均可用时加载，Orca 视觉写入限定在 chat scratch；其他 Orca linked project skills 不走 custom ACP。VS Code、TUI 与通用 ACP 保留 Ling 自带能力。
- ACP 会话：`initialize` 声明 `resume`/`delete`/`close`/`list`/`fork`；`session/list` 列 Ling 工作区历史；`session/fork` 复制已提交历史到新会话（不复制运行中后台任务）；`session/close` 关闭父会话时取消当前工作并释放但不删历史，子会话关闭仍用于停止子代理；Orca portable fork/rewind 新会话不覆盖既有标题；无 ACP session ID 映射的旧聊天不可自动 resume，不做 SQLite 迁移。
- ACP 图片输入：`initialize` 声明 `promptCapabilities.image = true`；bridge 校验图片（每消息最多 4 张、每张最多 4 MB，PNG/JPEG/WebP/GIF/BMP）后以 `orca-<sha256前16位>.<ext>`（0600）写入 `.agents/attachments`，sidecar 只接收相对路径。模型 `supportsVision=false` 时在 ACP bridge 与 sidecar 两层拒绝图片并给出明确提示；模型能力未知时允许尝试，provider 的图像错误映射为可操作提示。会话 SQLite 只保存附件元数据、不保存图片 base64；恢复会话时按路径重新读取图片。

## 分层

Python 侧从下往上：

1. `ling_ai/` — 模型无关的 `types.py`、`events.py`、`stream.py`；两个 provider 适配器：`adapters/openai_completions.py`（OpenAI Chat Completions，默认 `deepseek-flash`）与 `adapters/anthropic_messages.py`（Anthropic Messages，默认 `deepseek-flash`）。协议由 `LING_API_PROTOCOL` 选择，默认 `openai-completions`。
2. `ling_core/` — 通用 `Agent` 循环（可选 `max_steps`，默认无步数上限；并行工具、`hooks.py` 的 pre/post tool hooks、`tools.py` 的 `ToolRegistry`）。不含任何产品逻辑。
3. `ling_agent/` — 产品层：`session.py` 开会话并提交事件、`approvals.py` 审批策略、`tools/*`（files / search / commands / documents / computer / browser / web / subagents / skills / memory / plan / spill）、`computer/` Windows 桌面控制服务与 helper（统一 observation、UIA、截图、输入、启动、控制 overlay、审计）、`command_process.py` 命令进程、输出与超时提示、`command_calls.py` 命令前台/后台状态机（模型侧 `background: true` 与手动转后台）、`background_tasks.py` 后台任务调度、`compaction/` 上下文压缩、`storage.py` SQLite 历史、`workspace.py` 路径沙箱。
4. `ling_rpc/` — stdio 上的 NDJSON JSON-RPC（`PROTOCOL_VERSION = 1`）。`server.py` 按 method 字符串分发：`initialize` `ping` `shutdown` `session.*` `changes.*` `mcp.*` `background.*` `tool.background` `approval.resolve` `question.answer` `memory.*` `comment.generate` `index.*`；`ui_events.py` 把事件推给前端。
5. 侧挂模块：`ling_retrieval/`（BM25 + 向量 RRF，带 `eval.py` 与评测报告）、`ling_comment/`（docstring / JSDoc 生成）、`ling_eval/`（headless 评测与 SWE-bench 适配，不属于 sidecar 运行时）。

TypeScript 侧：`src/extension.ts` 是入口，`src/sidecar/SidecarClient.ts` 拉起 Python 并收发 RPC，`src/diffController.ts` 负责原生 diff 审批，`webview/src/state/timelineReducer.ts` 是前端唯一的状态机。webview 构建产物在 `ling-vscode/media/webview/`（gitignore）。

终端侧：`ling-cli/src/index.ts` 是 CLI 入口，`config.ts` 读写 Ling 配置并构建 sidecar env，`rpc.ts` 是 NDJSON 客户端，`tui/App.tsx` 是 Ink 界面（消息、流式输出、审批/问题、历史/队列/后台），`tui/markdown.tsx` 渲染 Markdown，`tui/detail.tsx` 渲染 diff/io/审批详情。`ling --check` 只握手不调用模型；`scripts/tui-smoke.mjs` 用真实 sidecar 做发布前冒烟。

## 命令

Python（在 `ling/` 目录下执行，需要 `python` 在 PATH，或设 `LING_PYTHON_PATH`）：

```powershell
cd ling
python -W error -m tests.test_ling_agent_approvals   # 单文件：每个测试文件都能直接运行
python -m pytest tests -q                            # 全量（pytest 已可用）
$env:LING_LIVE_ANTHROPIC="1"; python -m pytest tests/test_anthropic_live.py -q -s  # DeepSeek Anthropic 实网，需 key
```

测试文件有两类写法，都要保持可用：多数文件是模块级 `test_*` 函数 + `if __name__ == "__main__":` 逐个调用；`test_ling_rpc*.py`、`test_ling_comment.py` 用 `unittest.TestCase`，因为 `npm test` 只用标准库 `unittest` 跑这几个 RPC/comment 模块。

扩展（在 `ling-vscode/` 下执行）：

```powershell
npm install
npm run typecheck      # tsc --noEmit（扩展 + webview 两套 tsconfig）
npm run build          # typecheck + esbuild 扩展 + vite webview
npm test               # typecheck + 多个 esbuild 测试脚本 + build，末尾会跑 Python RPC/comment 测试
npm run build:sidecar  # PyInstaller --onefile -> resources/sidecar/ling-sidecar[.exe]（需 pip install pyinstaller）
npm run package:vsix   # 当前平台；或 -- --target win32-x64 / darwin-arm64
npm run sync:skills    # .agents/skills -> resources/skills（vscode:prepublish 自动执行）
```

调试扩展：用 VS Code 打开 `ling-vscode/`，按 `F5` 启动 Extension Development Host。

终端客户端（在 `ling-cli/` 目录下执行，需要 Node >= 22）：

```powershell
npm install
npm run build
node bin/ling.js --check          # 启动 sidecar、握手、snapshot，不调用模型
node bin/ling.js --workspace E:\some-workspace
npm test                          # 全量测试：Ink/交互 + Markdown + config + rpc + ACP 回放
node scripts/tui-smoke.mjs        # 真实 sidecar 冒烟（会调用模型）
npm run build:sidecar             # 复制当前平台 sidecar 到 vendor/<platform>-<arch>/
npm pack --dry-run                # 检查 npm 包内容
```

VS Code 扩展支持 Windows x64 与 Apple Silicon macOS（`darwin-arm64`）；终端客户端同样支持 Windows x64 与 Apple Silicon macOS（`darwin-arm64`）。`vendor/` 是构建产物，gitignore。npm 包 `ling-agent` 尚未发布。

## 约定

- Python：4 空格缩进，`from __future__ import annotations`，Google 风格 docstring，中文只在面向用户的提示里出现。
- TypeScript：prettier 风格（双引号、行尾逗号、100 列左右），无 lint 步骤，靠 `npm run typecheck` 把关。
- `ling-cli`：ESM + NodeNext，相对 import 带 `.js`；JSX 用 `react-jsx`；测试用 `node:test` + `ink-testing-library`，不引入 vitest/jest。
- 用户可见文案（README、CHANGELOG、UI 字符串）用中文；代码注释用英文。
- Hooks：`.agents/hooks.json` 可按 `session_start` / `user_prompt_submit` / `pre_tool_use` / `post_tool_use` / `stop` / `session_end` 配置命令；工作区 hooks 必须先在 `.agents/settings.local.json` 写 `{"hooks":{"enabled":true}}` 或设 `LING_WORKSPACE_HOOKS=1` 才执行，`LING_HOOKS_ENABLED=0` 全部禁用。命令经 `run_command_process` 在 workspace cwd 运行（sanitized env、默认超时 5s/上限 30s、失败/超时 fail-open），stdin 为事件 JSON；日志写 gitignored `.agents/hooks.log`，仅记录元数据和脱敏错误摘要，禁止记录原始 prompt/tool input/output。实现见 `ling/ling_agent/hooks.py`，`pre_tool_use` 可在审批前拒绝，`stop` 可返回一次 continue。
- `@file` 提及：用户原始文本（优先 `displayText`，否则 slash 展开前的 prompt）中的 `@path` / `@"path with spaces"` 由 sidecar `mentions.py` 解析为工作区内已存在文件，最多 8 个，去重并忽略邮箱、行内/围栏代码、缺失和越界路径；解析结果作为 `Referenced files` 块加入用户消息（含相对/绝对路径，提示文本用 `read_file`、PDF/DOCX/PPTX 用 `extract_document_text`），同时加入 `active_paths`，不改变 `displayText` 与标题。Orca generic ACP 不发送 `resource_link`，因此该逻辑对 Orca/TUI/VS Code 统一生效。
- 提示词分层：稳定核心（不可截断、无可选工具名硬编码）→ 工具描述（点对点规则）→ 动态上下文（环境/项目指令/memory/skills/工具可用性）→ 模式/host/feature 策略；`ling/ling_agent/prompt.py` 用 section 预算与优先级截断并输出诊断，不要恢复尾部硬切。`ling/ling_eval/prompt_baseline.py` 记录提示词/工具基线，`ling/ling_eval/prompt_eval.py` 跑离线 fixture 与可选 DeepSeek/GPT 轻量场景评测（`--live` 只读本机 Ling 配置，不输出 key）；`ling/ling_eval/perf_benchmark.py` 跑 timeline/prompt/MCP 懒启动/附件性能基准；`ling/ling_eval/acp_smoke.py` 用真实 `ling acp` + sidecar + 本地假 provider 跑 ACP 协议冒烟（需先构建 `ling-cli`）。
- 任何写文件 / 执行命令都必须经过 `ling_agent/approvals.py` 的策略，不要在工具里直接落盘。
- 模型循环默认无步数上限（`HarnessConfig.agent_max_steps = None`、`subagent_max_steps = None`，`Agent(max_steps=None)`）；CLI/VS Code 已移除 `maxSteps` 配置与设置项并清除/忽略旧值。`LING_MAX_STEPS` 仅保留为显式环境/评测参数（未设置或 ≤0 视为不限）。
- 命令白名单在 `.agents/settings.local.json`（本地、gitignored）；审批 UI 的“以后不再问”写入 `permissions.allowCommands`。不预设任何默认免审批命令，所有命令一视同仁，只有匹配工作区白名单才在 manual / accept-write 下自动放行；复杂命令保留精确规则兜底。
- 修改已有文件前必须先 `read_file`；`edit_file` 和覆盖已有文件的 `write_file` 会校验会话内读取记录和文件 mtime/size，外部修改后要求重读。
- 工具输出上限：超过 12,000 字符写入 `.agents/spills/`，单条结果上限 50,000 字符。
- `run_command` 默认前台，受 Command timeout 限制（默认 3600 秒）。长任务用 `background: true`，并始终传 `description` 作为任务标签；后台命令返回 task id 和 `.agents/background/<task-id>.log`，完成时自动通知并续接会话。只有结果出现 `mode: background` 才能说命令在后台运行。
- 版本号同时更新 `ling-vscode/package.json` 和 `CHANGELOG.md`。

## 容易踩的坑

- **路径大小写**：`vite.config.ts` 里对 `__dirname` 做首字母大写处理不是多余代码 —— 混用 `e:/` 和 `E:/` 会让 Rollup 打进两份 React，直接白屏。
- **测试里的路径断言**：CI 同时跑 Windows 和 macOS，比较路径前两边都要 `resolve()`，并避免依赖平台大小写或分隔符。
- **文档读取**只支持 PDF / DOCX / PPTX，不支持 `.doc` / `.ppt` / `.xlsx`，也没有 OCR。
- **`run_command` 的改动不产生 diff**，只有 `write_file` / `edit_file` 走审批 diff。
- **长任务失败不等于网络不通**：前台超时会终止进程树并可能留下未写完的文件；重试前先检查已有产物（大小、源站 Content-Length/hash、上次日志），再决定是否换代理或镜像。
- `.agents/` 是点目录，`glob` / `grep` 之类的检索工具可能跳过它，看这些文件用 `read_file` 或 `run_command`。
- **`memory_write` 自己会写 frontmatter**：`name` / `description` / `alwaysApply` / `globs` 由工具生成，`content` 里再带一遍 `---` 块会让文件出现两份 frontmatter。只传正文。
- 审批模式（Manual / Edit automatically / Auto）按会话保存；只有 `write_file` / `edit_file` 和 `run_command` 走审批。manual 下文件编辑询问并展示 diff、命令按白名单；accept-write 下文件编辑直接放行、命令仍按白名单；auto 不审批。没有独立 Plan 模式或 `/plan` 切换；`create_plan`/`update_plan` 与 `write_file`/`edit_file` 始终可用，代理在用户要求写开发计划时按项目/全局记忆约定保存到 `.agents/plans/`。
- MCP 全局配置在 `~/.agents/mcp.json`（`LING_MCP_CONFIG` 可覆盖）。旧的 `%APPDATA%\Ling\mcp.json` / `~/Library/Application Support/Ling/mcp.json` 会在首次加载时以 0600 权限复制到新路径并保留旧文件；复制失败则只读回退旧文件并报告诊断。项目 `.agents/mcp.json` 默认不加载，需在工作区 `.agents/settings.local.json` 写入 `{"mcp":{"workspaceConfig":true}}` 或设置 `LING_WORKSPACE_MCP=1`；合并时同名项目项覆盖全局项。工具清单缓存和 OAuth 状态仍在对应平台的 `ling-agent` 应用状态目录。MCP 支持 stdio、Streamable HTTP、SSE fallback、静态 headers 和 PKCE OAuth；Windows 凭证使用 DPAPI，macOS 使用 Keychain 保存 AES-GCM 密钥并加密本地凭据文件。
- **终端客户端与 VS Code 共享历史库，但不共享运行态**：不要同时用两边继续同一个活动会话。TUI 默认复用 `%LOCALAPPDATA%\ling-agent\sessions.db`，传 `--storage-root` 会让历史分叉。
- **`ling-cli` 的测试产物在 `dist-tests/`**，不随 npm 包发布；`dist/` 只放运行时。`prepack` 会先清空 `dist/`，避免旧测试文件被打进包。CI 在 `.github/workflows/ling-cli.yml`，只跑 `npm ci` + `npm test`，不调用模型。
- **TUI 已完成内容必须走 Ink `<Static>`**：不要把历史消息重新放回动态区域，否则终端 resize 会重复渲染。**底部动态区域（状态/输入框）在 Orca 连续拖拽时仍会叠帧，这是已知未解问题**；曾尝试自定义 resize clear，但与 Ink 自身处理抢时序，已撤回。队列在对话下方内联显示（最新在上），Esc 中断当前 run 并 promote 顶部（最新）消息；不要再通过 `/queue` 命令查看队列。
- **npm 包附带当前平台的 sidecar（Windows `ling-sidecar.exe` / macOS `ling-sidecar`）**：`vendor/` 是构建产物，不提交；`npm pack` 前先 `npm run build:sidecar`。sidecar 是 `--onefile`，运行时解压到系统临时目录。**不要复用旧的 `ling-vscode/resources/sidecar/` 二进制**：它可能落后于当前 Python 源码（曾在含未完成工具调用的历史会话上触发 HTTP 400）；发布前必须按目标平台重新构建。
