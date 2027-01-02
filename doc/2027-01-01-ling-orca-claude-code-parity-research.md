# Ling 在 Orca 中对比 Claude Code 的能力调研

> 日期：2027-01-01  
> 范围：在 Orca 1.4.329 中使用 Claude Code（Orca 原生 Claude structured lane）与 Ling（自定义 ACP agent）的体验/能力差异；以及 Ling 的 `.ling` / `.agents` 目录现状和统一方向。  
> 实施状态：2027-01-01 阶段 1 已落地共享目录/配置收口，最新路径与信任规则以
> [`2027-01-01-ling-orca-claude-parity-technical-design.md`](2027-01-01-ling-orca-claude-parity-technical-design.md) 第 3.4 节为准；本文第 5 节保留调研基线。  
> 本文只记录调研结论，不包含代码改动。

## 1. 结论摘要

1. **Orca 对 Claude Code 是原生深度集成，对 Ling 是通用 ACP 集成。** Claude 有专属的 structured adapter、tool/journal 翻译、能力声明和 UI 分支；Ling 走 `custom ACP -> GENERIC_ACP_DIALECT`，只能使用 Orca 通用 ACP 层暴露的能力。
2. **1.4.329 已解决昨天遇到的 Orca 会话历史崩溃**：包含 PR `#97243`，自定义 ACP 会话进入 AI Vault 的 workspace/project 扫描不会再因 `undefined.kind` 崩溃。Claude 的 AI Vault 解析、命名、用量等仍更完整。
3. **Ling 的工具链本身并不弱，反而有不少 Claude Code 没有的能力**：多 provider 模型、运行时切模、语义代码检索、文档提取、持久记忆、浏览器桥接、Windows 桌面控制、后台命令/子任务、SQLite 会话历史和跨 TUI/VS Code/Orca 复用。
4. **主要差距集中在 ACP 数据/协议表达和 Orca UI 打通**：图片输入、MCP host servers、Skills/commands 菜单、Plan/Todo UI、子代理 UI、上下文用量、会话标题、实时命令输出、审批 diff 预览等，很多不是 Ling 没有底层能力，而是没有通过 ACP 暴露给 Orca。
5. **目录方面，Ling 其实已经基本迁到 `.agents`**：workspace 的 skills/memory/plans/settings/attachments/spills/background/code-index 都在 `.agents`；`.ling` 只剩兼容映射和 `.ling-skills.json` 名称。真正还不统一的是**全局 memory、MCP 配置、manifest 名称**，以及 Orca/Claude 的 skill 目录约定差异。

## 2. 架构差异

| 维度 | Claude Code in Orca | Ling in Orca |
|---|---|---|
| Orca 接入方式 | `ClaudeStructuredSessionAdapter`，Claude Agent SDK / stream-json 原生结构化适配 | 自定义 ACP connector，`AcpStructuredSessionAdapter` + `GENERIC_ACP_DIALECT` |
| 工具事件 | Claude 原生 tool_use/tool_result 被 Orca 专属翻译（edit patch、后台任务、子代理、审批等） | ACP `tool_call` / `tool_call_update`，按通用字段渲染 |
| 能力声明 | `capabilities` 明确声明 rewind/fork/compact/mcpServers/contextUsage/imagePrompts/steering/background 等 | 由 `acpStructuredAgentDefinition` 统一声明，缺少的部分要靠 ACP 协议更新或受 Orca 限制 |
| 指令注入 | Claude 原生 SDK/CLI 配置；`CLAUDE.md` | 自定义 ACP 启动时由 Orca 把说明写入 `AGENTS.md`（每次启动）；Ling 读取 `AGENTS.md` + `.agents/memory` |
| Skills | `.claude/skills`（Orca 明确标记 Claude `skipsSharedSkillFolders`） | Ling 自己读取 `.agents/skills`（workspace/global），Orca 没有 custom agent 的 skill profile |
| MCP | Orca 原生 MCP/Apps，`mcpServers` capability + `/mcp` 面板 | Orca 会把 host MCP servers 放进 `session/new`/`resume`，但 Ling 当前忽略；Ling 只读用户级 `Ling/mcp.json`，没有 `/mcp` 面板 |
| 历史与恢复 | Claude 原生 transcript/AI Vault、checkpoint fork/rewind、自动命名 | Ling 自建 SQLite 历史 + ACP `session/resume`（我们刚补）；Orca 1.4.329 已修复 custom ACP 扫描 |

## 3. Orca 能力声明对比

来自 Orca 源码：

- Claude：`src/main/claude/structured/claude-structured-agent-definition.ts`
- 自定义 ACP：`src/main/acp/session/acp-structured-agent-definitions.ts` + `src/main/acp/launch/custom-acp-launch-spec.ts`

| 能力 | Claude Code | Ling（自定义 ACP） | 现状说明 |
|---|---|---|---|
| `rewind` | 原生 rewind | `rewind: true, portableRewind: true` | ACP 用 portable rewind（Orca 新建/接管会话并注入历史语义），不是 Claude 原生 checkpoint |
| `fork` | `checkpoint` 原生复制到某个已完成 turn | `portable` | ACP 没有原生 checkpoint fork；依赖 Orca 的 portable fork |
| `compact` | `true`（`/compact`） | `spec.compaction` 未设置 → `false` | Ling 只做内部自动压缩；Orca 不为 custom ACP 提供 `/compact` |
| `compactInstructions` | `true` | `false` | Ling 不支持 Orca 的 `/compact` 指令参数 |
| `compactBesideBackgroundTasks` | `true` | 无 | Claude 压缩可与后台任务并行 |
| `mcpServers` | `true`（`/mcp` 面板） | 未声明 | Orca 的 `/mcp` 面板不显示；host `mcpServers` 虽由 session/new 传入，Ling 当前不消费 |
| `contextUsage` | `true` | 声明 `true`，但 Ling 不发 usage | Orca 可显示上下文用量环；Ling 目前没有发 `usage_update`，所以实际拿不到 |
| `imagePrompts` | `true` | 声明 `true`，但被 Ling 的 ACP capability 收窄 | Ling `promptCapabilities.image: false`，Orca 把图片降级为文件路径文本；Ling 内部附件/vision 路径没有接到 ACP |
| `steering` | `inject`（运行中可注入） | `queue`（通用 ACP 默认） | Orca 排队消息到 turn 结束；Ling bridge 同时只允许一个 prompt 在跑；`inject` 需要 Orca dialect 支持，当前只改 Ling 难以启用 |
| `approvalEnforcement` | `provider` | `orca` | Ling 的审批请求由 Orca 展示/回答；底层审批策略仍是 Ling 的 manual/accept-write/auto/plan |
| `wakesOnBackgroundExit` | `guaranteed` | 未声明 | Claude 后台退出可自动唤醒；Ling 后台任务/通知未打通到 Orca |
| 自动命名 / prompt suggestions | 原生支持 | custom ACP 无 | Ling 无 `session_info_update`；Orca `keepsEverySession` 不为 custom ACP 跑 naming task |

## 4. 工具与能力对比

### 4.1 Ling 现有工具（`ling/ling_agent/prompt.py` / `tools/`）

| 类别 | Ling 工具 | Orca 中当前表现 / 备注 |
|---|---|---|
| 文件读写 | `read_file`, `list_files`, `write_file`, `edit_file` | 昨天已映射为 Orca 可识别的 `read_file`/`list`/`Write`/`Edit`，文件编辑可显示 diff 卡片；覆盖写按 `previousContent` 区分，失败/截断有降级 |
| 搜索 | `grep`, `glob`, `search_codebase` | `grep`/`glob` 已映射；`search_codebase` 映射为 Orca `search`，但语义检索/RAG 是 Ling 独有能力 |
| 命令 | `run_command` | 已映射为 `run_command`，显示 description 和完整 command；支持 foreground/background、timeout、detach、命令白名单/破坏性策略 |
| 文档 | `extract_document_text` | PDF/DOCX/PPTX 文本提取；Claude 的 Read 也支持部分文档/图片，但 Ling 是独立结构化工具；Orca 目前是通用工具卡 |
| Web | `web_search`, `web_fetch` | 依赖 DeepSeek 端点或显式 `LING_WEB_BASE_URL`；已映射 Orca 分类 |
| 技能 | `load_skill` | 从 `.agents/skills` 加载 `SKILL.md`；模型通过工具调用，Orca 没有 slash/skill 选择器集成 |
| 用户提问 | `ask_user` | 通过 ACP `elicitation/create` 表单在 Orca 显示，已验证单选、多选、自由输入 |
| 子代理 | `spawn_subagent` | 只有只读 `explore` 子代理，可前台/后台；Orca 只看到普通工具卡，trace 未桥接，未显示 Claude 风格子代理树/进度 |
| 计划/任务 | `create_plan`, `update_plan`, `todo_write` | 计划写入 `.agents/plans`；`todo_write` 名称目前不在 Orca 任务列表识别表（`todowrite`/`update_plan`），Orca 任务清单 UI 未打通 |
| 记忆 | `memory_list`, `memory_write`, `memory_delete` | 读写 `.agents/memory` 和全局 memory；Orca 中为通用工具卡，Claude 没有等价的一等公民 memory 工具 |
| 浏览器 | `browser_bridge` | 通过 Kro/Edge 扩展控制真实浏览器；跨平台但依赖用户连接扩展；Orca 中未映射专门分类 |
| 桌面控制 | `computer_list`, `computer_observe`, `computer_screenshot`, `computer_launch`, `computer_focus`, `computer_act`, `computer_stop` | **仅 Windows 启用**；当前 macOS Orca 环境不会注册这些工具 |
| MCP | `mcp_*` 管理工具 + 动态 MCP tools | Ling 使用用户级 `Ling/mcp.json`（严格忽略项目 `.agents/mcp.json`）；工具名是 `mcp_<server>__<tool>`，Orca 识别的是 `mcp__<server>__<tool>`；Orca host MCP servers 未消费 |
| 其他 | 代码索引、`spawn_subagent` trace、后台任务、运行变化回滚、session 列表/搜索/删除等 | 多见于 TUI/VS Code/侧车 RPC；未通过 ACP 暴露给 Orca |

### 4.2 Claude Code 的工具/能力（Orca 实际观察）

Claude 的工具集由 Claude Code CLI/SDK 提供，并随版本/配置变化。Orca 源码与 fixture 中能看到的核心能力包括：

- 文件/命令：`Bash`（含 `description`、`run_in_background`、超时）、`Read`、`Write`、`Edit`、`Glob`/`Grep`（不同版本/配置下）、`NotebookEdit` 等。
- 交互/计划：`AskUserQuestion`（选项/多选/预览/备注等字段）、`ExitPlanMode`/plan 审批、`TodoWrite`。
- 代理与扩展：`Agent`/`Task`（多类型子代理、模型/effort、worktree 隔离等）、`Skill`、`SlashCommand`、`Workflow`、`ToolSearch`、`ScheduleWakeup`、`ReportFindings` 等（实际列表随 Claude 版本/Orca 配置变化）。
- Web/MCP：`WebFetch`、`WebSearch`、MCP tools（`mcp__*`）、Orca MCP apps/skills、Claude hooks/plugins。
- Orca 原生 UI：编辑 diff 卡片、审批卡 diff 预览、实时命令输出、上下文用量、usage/账号、prompt suggestions、命名、checkpoint rewind/fork、后台任务/子代理 UI 等。

### 4.3 Ling 相对 Claude Code 的优势

- **模型/provider 自由**：DeepSeek、Sub2API/GPT 等 OpenAI-compatible/Anthropic provider；支持自定义 base URL、headers、API key、effort、context window，并可在运行期切模。
- **独有/增强工具**：语义代码检索 `search_codebase`（BM25+向量 RRF）、文档提取、持久 memory、浏览器桥接、Windows 桌面控制、后台命令/子任务、`.agents/plans` 计划文件。
- **本地可控**：Python sidecar 开源、可快速加工具/改逻辑；配置、历史 SQLite、审批策略、压缩策略都可本地调整；跨 VS Code/TUI/Orca 复用。
- **审批/策略细节**：manual / accept-write / auto / plan；破坏性命令识别、命令 allow 规则、会话级审批模式、运行变化回滚等。
- **历史与管理 RPC**：session list/search/delete、编辑/重生成、历史恢复、消息附件等（部分尚未接 ACP）。
- **共享目录基础好**：workspace 已经使用 `.agents/skills`、`.agents/memory`、`.agents/plans` 等。

### 4.4 Ling 当前在 Orca 中的主要差距

1. **输入能力**：ACP 声明 `image: false`；Orca 会把图片附件转成文件路径文字，不会把图片内容发给 Ling。Ling sidecar/VS Code 已有图片附件与 vision 支持，但 ACP 没接。
2. **MCP**：
   - Ling 忽略 Orca `session/new`/`resume` 传入的 `mcpServers`；
   - Orca custom ACP 未声明 `mcpServers` capability，没有 `/mcp` 面板；
   - Ling 只读用户级 `Ling/mcp.json`，项目 `.agents/mcp.json` 被显式忽略；
   - Ling MCP 工具名 `mcp_...` 与 Orca 的 `mcp__...` 分类约定不一致。
3. **Skills/commands 菜单**：
   - Orca 没有 custom ACP agent 的 skill profile，不会扫描 `.agents/skills` 作为 Ling 的 skill 选择器；
   - Orca 的 `skillRoots` 也没有配置给 custom ACP，因此 Orca 自带 visuals skill / linked project skills 不会通过 skillRoots 送给 Ling；
   - Ling 不发 `available_commands_update`，Orca slash 菜单看不到 Ling 技能/命令；
   - `~/.agents/skills` 现有 Orca/用户技能会被 Ling 全局加载（因为 Ling 只跳过 `source: ling` 的镜像），可能带来额外 prompt 体积/误触发。
4. **Plan/Todo/子代理/后台任务 UI**：
   - Orca `PLAN_MODE_AGENTS` 是固定内置集合，custom ACP 没有 `interactionModes`，Plan/Build 选择器不出现；
   - `todo_write` 名称/格式未对齐 Orca 任务清单；`create_plan`/`update_plan` 的输入格式与 Orca `update_plan` 任务数组不同；
   - `spawn_subagent` 没有映射为 Orca 的 `Task`/`Agent`，也没有发 `orca/session/child_update`，所以看不到 Claude 式子代理行/进度；
   - 后台命令/子任务通过 sidecar 有数据和通知，但 ACP bridge 忽略 `background.*` 事件，也没有把后台状态映射为 Orca 后台任务。
5. **上下文/压缩/用量**：
   - Ling sidecar 记录每条 assistant message 的 `Usage`，但 snapshot/A CP bridge 没发 `usage_update`；Orca 上下文用量环无数据；
   - Orca custom ACP `compact` 能力为 false，`/compact` 不出现；Ling 只有内部自动压缩，且压缩条目在 ACP bridge 中被忽略；
   - 没有成本/缓存 token 统计/账号配额等 Claude 原生信息。
6. **会话/命名/建议**：
   - Ling 未发 `session_info_update`；Orca 对 custom ACP 不自动跑命名任务；
   - 没有 Claude 的 prompt suggestions / 账号 usage / 原生 checkpoint rewind/fork；
   - 已有 `session/resume`，但旧历史会话在修复前没有 ACP ID 映射，无法自动恢复。
7. **工具输出/审批细节**：
   - 缺少 Claude 的实时命令输出（`tool_call_update` 增量内容 / command live output）；Ling `command_process` 结束才提交结果，bridge 没有输出增量事件；
   - Orca 1.4.329 的审批卡 diff 预览主要按 Claude/Codex/OpenCode 的 detail 文本格式解析；Ling ACP 权限请求的 `detail` 是原始参数 JSON，自定义 ACP 还不会得到红绿 diff 预览；
   - `mcp_*`、`load_skill`、`ask_user`、`extract_document_text`、`memory_*`、`browser_bridge`、`computer_*` 等仍是通用工具卡，未充分利用 Orca 分类/视觉；
   - `search_codebase`/`grep`/`glob`、读取图片等与 Claude 的 Read/文本结果表现仍有差异。
8. **Orca 侧限制（只改 Ling 无法完全获得）**：
   - `steering: inject`（需要 Orca custom ACP dialect 开启）
   - `/compact` host 命令和 `compactInstructions`
   - `/mcp` 面板、MCP apps
   - Build/Plan 交互模式选择器（`PLAN_MODE_AGENTS` / `interactionModes`）
   - Claude 原生 checkpoint fork/rewind、hooks/plugins、账号 usage/limit、prompt suggestions 等专属 lane 能力
   - 这些如果不改 Orca，最多只能通过 Ling 侧协议近似（例如命令文本、portable 机制、usage_update、session_info_update、子代理/后台事件）或接受限制。

## 5. `.ling` / `.agents` 与 Skills/Memory 目录现状

### 5.1 Ling 当前实际路径

- **Workspace 级（已经是 `.agents`）**：
  - `.agents/skills/<name>/SKILL.md`：workspace skills（`ling/ling_agent/skills.py:39`）
  - `.agents/memory/*.md`：workspace durable memory（`ling/ling_agent/memory.py:16`）
  - `.agents/plans/`：计划文件（`ling/ling_agent/plans.py:9`）
  - `.agents/settings.local.json`：审批/命令本地设置（`ling/ling_agent/local_settings.py:11`）
  - `.agents/attachments/`：用户附件（`ling/ling_agent/attachments.py`、TUI/VS Code）
  - `.agents/spills/`、`.agents/background/`、`.agents/code-index/` 等
- **Global 级**：
  - `~/.agents/skills`：全局技能库（`skills.py:43`）；内置 Ling skills 会镜像到这里，manifest 名为 `.ling-skills.json`（`skill_sync.py:19`）
  - `~/Library/Application Support/Ling/memory`（macOS）/ `%APPDATA%\Ling\memory`（Windows）：全局 memory 仍是平台 app 目录（`memory.py:43`）；Linux fallback 才是 `~/.agents/memory`
  - `~/Library/Application Support/Ling/mcp.json`（macOS）/ `%APPDATA%\Ling\mcp.json`（Windows）：MCP 配置（`paths.py`）
- **`.ling` 仅剩兼容/历史痕迹**：
  - `workspace.py:98`、`changes.py:51`、`attachments.py:59`、VS Code `attachments/store.ts:96` 把 `.ling/...` 重写为 `.agents/...`
  - 测试中仍有 `.ling/attachments`、`.ling/spills` 旧路径用例
  - `ling-vscode/.vscodeignore` 仍有 `.ling/**`
  - 仓库/本机没有 `~/.ling` 实际目录
  - 结论：**不需要再做大迁移，重点是清理 `.ling` 兼容尾巴、统一全局目录和 manifest 名称**。

### 5.2 Orca / Claude 的 Skills 约定

- Orca 的共享技能规范目录是 `.agents/skills`（全局/workspace）；`SKILL_INSTALL_PROVIDERS` 中 Codex、Gemini、Droid、Muse 等使用 canonical `.agents/skills`；Claude 明确使用 `.claude/skills`（Orca composer profile `claude.skipsSharedSkillFolders: true`）。
- Orca 的 custom ACP agent 没有进入 `native-chat-agent-profiles`，也不配置 `skillRoots`；因此 Orca 不会为 Ling 扫描/展示 `.agents/skills` 选择器，也不会把 Orca visuals skill 通过 skillRoots 加载给 Ling。
- 本机 `~/.agents/skills` 同时放着 Ling 技能、Orca/用户技能（如 `orca-cli`、`orchestration`、`run-ci-test-submit` 等）；Ling 目前会加载其中非 `source: ling` 的全部技能到 prompt（可能包含不需要的 Orca 技能）。
- 因此“共用 `.agents`”的目标有三层：
  1. Ling 自身 workspace/global skills 统一到 `.agents/skills`（已基本完成）；
  2. 全局 memory、MCP 配置、manifest 也统一/收口到 `.agents` 或明确迁移策略；
  3. 与 Orca/Claude 共享 skill 内容：Ling 可继续读 `.agents/skills`，可选兼容/导入 `.claude/skills`；若要 Orca 的 skill 选择器显示 Ling skills，需要在 Ling ACP 里发 `available_commands_update`（Orca 会把 custom agent 的命令显示为 slash 命令）或让 Orca 支持 custom ACP skill profile（后者需要改 Orca）。

## 6. 仅改 Ling 可落地的改进优先级（待讨论）

### P0（高收益、Ling 侧即可做）

1. **ACP 图片输入**：`promptCapabilities.image: true`；把 Orca 传来的 base64 image block 保存为 `.agents/attachments/...` 并作为 sidecar attachments 发送；结合模型 `supportsVision` 做能力提示/降级。
2. **Orca MCP 接入**：读取 `session/new`/`resume` 的 `mcpServers` 并与 Ling trace 配置合并（同时决定是否支持项目 `.agents/mcp.json` 共享）；把 `mcp_<server>__<tool>` 在 Orca surface 映射为 `mcp__...` 显示约定；评估 `/mcp` 面板受 Orca capability 限制。
3. **Skills/commands 与共享目录收口**：
   - 梳理 `.ling` 兼容尾巴，统一 manifest、全局 memory 到 `.agents`（带迁移/备份）；
   - 发 `available_commands_update` 暴露 `.agents/skills`/内置命令，支持 `/skill-name` 调度；
   - 处理 `~/.agents/skills` 中 Orca/其他 agent 技能：是否过滤、命名空间或保留共享。
4. **上下文/会话元数据**：
   - 发送 ACP `usage_update`（上下文窗口/已用 tokens，来自 sidecar Usage/compaction 估算）；
   - 发送 `session_info_update` 标题（由 sidecar 会话标题/首条用户消息生成）；
   - 支持/映射 `todo_write` -> Orca `TodoWrite` 任务清单，评估 `plan` update/plan 工具展示。
5. **子代理与后台任务**：
   - `spawn_subagent` 映射为 Orca `Task`/`Agent` 可识别工具输入（`description/prompt/subagent_type`），并考虑将侧车 `subagent.trace` 转为 `orca/session/child_update`；
   - 把后台命令/任务/完成事件映射到 Orca ACP 后台任务/通知（如协议允许）。
6. **工具卡/审批/实时输出补强**：
   - 补齐 `mcp_*`、`todo_write`、`ask_user`、`load_skill`、`extract_document_text` 等 Orca 名称/字段映射；
   - 研究用统一 diff detail 文本或 ACP content diff 让 Orca 审批卡显示红绿 diff，同时保留真实参数可见；
   - 评估给 `run_command` 增加增量输出事件 -> `tool_call_update` content，实现接近 Claude 的 live command output。

### P1（需要更多设计或部分受 Orca 限制）

- **Plan/Build 模式**：Orca `PLAN_MODE_AGENTS`/`interactionModes` 当前不覆盖 custom ACP；Ling 侧可用命令/模式配置近似，但无法完全复刻 Claude 的 Build/Plan 选择器，除非改 Orca。
- **运行中 steer inject**：Orca generic custom ACP 默认 `queue`；Ling bridge 同时拒绝并行 prompt；不改 Orca 难以达到 Claude `inject`。
- **手动 `/compact`**：Orca custom ACP `compact` capability 为 false；可先做自动压缩 + 可选 `/compact` 文本命令，但 host 命令菜单需要 Orca 支持。
- **原生 checkpoint fork/rewind**：Ling 现有 ACP `session/resume` + Orca portable rewind/fork 可继续完善；原生 checkpoint 需 Orca/Ling 深度协议扩展。
- **Hooks/plugins/MCP apps/账号用量**：属于 Claude 原生生态能力，Ling 可采用自建 hooks/插件机制或 MCP 扩展，但短期难以完全对齐。
- **Computer use on macOS**：Ling 当前仅 Windows 注册 `computer_*`；macOS 上不构成对 Claude 的优势，可考虑后续平台支持。

## 7. 证据索引

- Orca Claude 能力：`/Users/guyi/orca-src/src/main/claude/structured/claude-structured-agent-definition.ts`
- Orca ACP/自定义 agent 能力：`src/main/acp/session/acp-structured-agent-definitions.ts`、`src/main/acp/launch/custom-acp-launch-spec.ts`、`src/main/acp/acp-dialects/acp-dialect.ts`
- Orca 图片/上下文/命令/技能：`src/main/acp/turns/acp-prompt-content.ts`、`src/main/acp/timeline/acp-session-update.ts`、`src/main/acp/discovery/acp-at-rest-commands.ts`、`src/shared/native-chat/input/commands/native-chat-agent-profiles.ts`
- Orca 审批卡 diff：`src/shared/native-chat/input/native-chat-approval-change.ts`、`src/main/acp/requests/acp-timeline-requests.ts`
- Ling 工具与 prompt：`/Users/guyi/ling-agent-vscode/ling/ling_agent/prompt.py`、`ling/ling_agent/tools/*`
- Ling skills/memory/MCP 路径：`ling/ling_agent/skills.py`、`memory.py`、`paths.py`、`mcp/config.py`、`mcp/manager.py`
- Ling ACP：`ling-cli/src/acp/bridge.ts`、`index.ts`、`protocol.ts`、`tool-call.ts`
- Orca 1.4.329 版本修复：PR `#97243`（`9b4f03ed59`，已包含在 v1.4.329）；custom ACP 模型/effort、切换、logo、workspace scanning PR `#97174 #96632 #97142 #97418 #97243`
