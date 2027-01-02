# Ling 在 Orca 中对齐并超越 Claude Code 技术方案

> 状态：待实施。
>
> 调研事实源：
> [`2027-01-01-ling-orca-claude-code-parity-research.md`](2027-01-01-ling-orca-claude-code-parity-research.md)。
>
> 开发任务、依赖、状态与验证方式见
> [`2027-01-01-ling-orca-claude-parity-development-plan.md`](2027-01-01-ling-orca-claude-parity-development-plan.md)。
>
> 约束：**只允许修改 `/Users/guyi/ling-agent-vscode`，不修改 Orca 源码、安装包或数据。** 目标是通过 Ling 侧的 ACP 协议实现、工具映射、共享目录和命令机制，在使用体验上达到或超过 Claude Code；受 Orca custom ACP 实现限制、仅靠 Ling 无法获得的能力，必须在文档中明确标注并提供可行的 Ling 侧近似或记录为限制。
>
> 基线：当前工作区包含未提交的 ACP `session/resume` 与工具卡片对齐改动；本方案沿用其协议方向，不重复实现已有功能。

## 0. 背景与总体策略

Claude Code 在 Orca 中走原生 structured lane，Ling 走 custom ACP + `GENERIC_ACP_DIALECT`。两者的差距主要不在模型能力，而在协议能力声明、上下文/元数据更新、Orca 对工具/命令/子代理的识别，以及 Ling 自身仍分散在平台目录和旧 `.ling` 兼容代码中的配置路径。

总体策略：

1. **把 ACP 标准能力用满**：图片输入、`usage_update`、`session_info_update`、`available_commands_update`、`plan`、`compaction_update`、`session/delete` 等。
2. **让 Ling 的工具和命令落入 Orca 已有识别规则**：扩展工具映射，`todo_write`、`spawn_subagent`、`mcp_*` 等对齐 Orca 名称/输入约定；技能通过 ACP 命令暴露。
3. **共享 `.agents` 作为统一事实源**：workspace 与全局 skills/memory/MCP 配置尽量收口到 `.agents`，旧路径只读兼容并带迁移；清理 `.ling` 尾巴。
4. **只做 Ling 侧可验证的改动**：无法由 Ling 单独实现的 Orca UI 能力不伪造协议字段；优先提供命令、文本或 portable 机制等近似，并单独列出边界。
5. **保持多端兼容**：不破坏 TUI、VS Code webview、非 Orca ACP 客户端和已有会话数据。

## 1. 目标与非目标

### 目标

- Orca 中发送图片时，Ling 能实际读取图片内容并在需要时附带工作区附件；模型不支持 vision 时给出明确提示而非静默失败。
- Orca host 和 Ling 的 MCP server 都能在 Ling 会话中使用；共享配置路径清晰，工具卡片和工具名符合 Orca 的 MCP 识别约定。
- `.agents/skills`、全局技能、内置命令、`/skill-name` 和手动 `/compact` 能通过 Orca slash 菜单/输入使用；配置目录统一到 `.agents`。
- Orca 显示上下文用量环、会话标题、计划/任务清单、子代理行和尽量完整的工具卡片/审批信息。
- 工具执行期间能实时更新命令输出；终态保留完整命令、输出、退出码、错误和状态。
- Orca 可发现并使用 Ling 的 session delete/管理能力，恢复、fork/rewind 等现有会话流程正常。
- 文档、测试和构建产物同步更新，所有约定和 Orca 侧限制可追踪。

### 非目标 / 仅改 Ling 无法完整获得的能力

- 不修改 Orca 渲染器、ACP adapter、自定义 agent profile、安装包或数据。
- Orca custom ACP 的 `steering: inject`、`/mcp` 面板、Build/Plan 交互模式选择器、host `/compact` + `compactInstructions`、prompt suggestions、原生 Claude checkpoint fork/rewind、hooks/plugins/MCP apps、账号 usage/limit 等不能完整复刻；只能做 Ling 侧近似或明确标记限制。
- 不要求 Ling 特有工具（如 `browser_bridge`、`computer_*`、`memory_*`）拥有 Claude 同款专属卡片；优先保证结构清晰、参数真实、不误导。
- 不在本方案内重构 Ling 的模型供应商/凭据体系，也不破坏 TUI/VS Code 现有交互。

## 2. 总体架构与改动面

主要改动面：

| 层 | 位置 | 职责 |
|---|---|---|
| Python sidecar | `ling/ling_agent/*`、`ling/ling_rpc/*` | 图片附件、usage/context 数据、会话标题、压缩命令与事件、MCP 配置合并、子代理/后台事件、plan/todo 数据 |
| ACP server/bridge | `ling-cli/src/acp/*` | ACP capabilities、prompt block 转换、`session/update` 通知、`session/*` 方法、slash 命令分发、Orca surface 映射 |
| CLI/配置 | `ling-cli/src/config.ts`、`ling-cli/src/types.ts` | attachments、models/vision、命令、mcpServers 参数与类型 |
| VS Code 扩展 | `ling-vscode/*` | 目录迁移、附件/技能/配置路径一致性、webview 兼容 |
| 测试/文档 | `ling/tests`、`ling-cli/src/tests`、`ling-vscode`、`doc/` | 协议回放、真实 sidecar 冒烟、迁移说明与验收记录 |

已确认的 Orca 1.4.329 关键契约（作为设计依据）：

- custom ACP 没有 skill profile / `skillRoots`，但会采纳 ACP `available_commands_update` 作为会话命令；命令选择器会展示 agent 上报的命令。
- Orca composer 在 host 未拥有 `compact` 命令时，如果 agent 在 `sessionCommands` 中声明了 `compact`，会把 `/compact` 作为普通 prompt 文本发给 agent（`isAgentOwnedCompact`）。因此 Ling 可以通过“命令 + prompt 分发”实现手动压缩，而不需要伪造 host compact capability。
- Orca 的 at-rest 命令发现和 at-rest 模型发现要求 agent 声明 `sessionCapabilities.delete`（不声明且没有 disposable storage 时不会启动探测会话）；实现 `session/delete` 可解锁这两项能力并清理探测会话。
- Orca 支持处理标准 ACP `usage_update`、`session_info_update`、`plan`、`available_commands_update`、`compaction_update`；`plan` 在 generic dialect 下可作为计划文档展示，`compaction_update` 至少进入 provider frame。
- Orca generic dialect 通过 `orca/session/child_update` 通知支持子代理进度；工具名 `Task`/`Agent`、`TodoWrite`/`todowrite`、`mcp__<server>__<tool>` 等属于 Orca 已有识别约定。
- Orca 1.4.329 的审批卡 diff 预览读取 detail 中的统一 diff 文本；当前 custom ACP 权限 detail 来自 rawInput JSON，不能自动得到红绿 diff。后续实现必须以保留真实操作参数为前提。

## 3. 共享目录与配置决策

### 3.1 规范路径

| 数据 | 规范路径 | 兼容/迁移策略 |
|---|---|---|
| Workspace skills | `<workspace>/.agents/skills/<name>/SKILL.md` | 已是现状；继续优先于其他来源 |
| Global skills | `~/.agents/skills` | 已是现状；内置技能镜像与 manifest 保持在 `.agents/skills` 内，manifest 名 `.ling-skills.json` 保留一段时间避免破坏已有同步状态 |
| Workspace memory | `<workspace>/.agents/memory/*.md` | 已是现状 |
| Global memory | `~/.agents/memory` | 从 macOS `~/Library/Application Support/Ling/memory`、Windows `%APPDATA%\Ling\memory` 等旧目录非破坏性迁移（复制，不删除旧目录）；新目录优先，env 覆盖保持最高优先级 |
| Workspace MCP | `<workspace>/.agents/mcp.json` | 新增支持；用于项目级共享配置，需按配置读取与安全策略处理 |
| Global MCP | `~/.agents/mcp.json` | 作为共享规范位置；如果不存在，只读回退到旧的 `Ling/mcp.json`；首次迁移采用复制并保留旧文件，`LING_MCP_CONFIG` 覆盖保持最高优先级 |
| Plans | `<workspace>/.agents/plans` | 已是现状 |
| Attachments | `<workspace>/.agents/attachments` | 已是现状；ACP 图片也写入此处或受控子目录 |
| Local settings | `<workspace>/.agents/settings.local.json` | 已是现状 |
| Spills/background/index | `<workspace>/.agents/{spills,background,code-index}` | 已是现状 |
| 旧 `.ling` 路径 | 不再写入 | 保留有限只读兼容/迁移提示；清理 `workspace.py`、`changes.py`、`attachments.py`、VS Code attachments store、测试和 `.vscodeignore` 中的遗留 |

### 3.2 Skills 共享策略

- `.agents/skills` 为事实源；workspace 与 global 同名时沿用现有优先级（需要在该项实施时用测试固化，并明确 builtin 镜像不可被 workspace 覆盖的规则）。
- `~/.agents/skills` 可能同时存在 Orca/其他 agent 的技能。Ling 必须提供可配置的过滤/启用策略，避免把不相关技能全部注入 prompt 或误触发；默认策略在实现前先做一次本机/仓库技能清单核对，文档化选项（例如 allowlist/denylist 或 source/owner 前缀）。
- `.claude/skills` 作为可选兼容来源：默认不自动混入，提供显式开关或迁移建议；不要求用户复制文件才能被 Ling 使用。
- Skill frontmatter 兼容 Orca/Claude 常见字段：忽略未知字段；正确支持 `description`、`disable-model-invocation` / 手动触发类字段、参数占位（如命令参数）等；具体支持矩阵在实现时写入文档。

### 3.3 指令与 memory

- Orca 会把 standing instructions 写入 `AGENTS.md`（带 managed block）；Ling 继续读取 `AGENTS.md`，不破坏用户文本和 Orca managed 内容。
- 可增加 `CLAUDE.md` 兼容读取（优先级和去重规则需固定），便于用户在 Claude/Ling 间共享规则；不与 `AGENTS.md` 冲突时合并，冲突时以显式优先级文档为准。
- Global/workspace memory 的读取、提示注入和路径迁移必须在 TUI/VS Code/ACP 三个入口一致。

### 3.4 阶段 1 落定决策（共享目录与配置）

- **`.ling` 清理**：`Workspace.resolve` 与 `changes.normalize_change_path` 不再把 `.ling` 重写到 `.agents`；Ling 运行时不再把任何新数据写入 `.ling`，`.vscodeignore` 移除 `.ling/**`。仅保留旧会话附件元数据的只读归一化（`UserAttachment.__post_init__` 与 VS Code `resolveAttachmentFile` 将 `.ling/attachments/...` 解析为 `.agents/attachments/...`），新附件始终写入 `.agents/attachments`。
- **全局 memory**：默认统一为 `~/.agents/memory`（所有平台）；`LING_GLOBAL_MEMORY_ROOT` 最高优先级。首次解析默认路径且目标目录不存在时，将旧平台目录（macOS `~/Library/Application Support/Ling/memory`、Windows `%APPDATA%/Ling/memory`）**复制**到新目录，保留旧目录；复制失败不影响当前加载，并通过 memory diagnostics 返回诊断。目标目录已存在时以新目录为准，不合并旧目录。
- **Skills 事实源与 manifest**：`~/.agents/skills` 为唯一全局共享技能目录；内置技能镜像仍在同步时覆盖未本地修改的托管副本。`.ling-skills.json` manifest 名保留在 `~/.agents/skills` 内，兼容已有安装的增量更新状态；不会触碰用户修改或未标记 `source: ling` 的目录。
- **共享全局技能过滤**：默认加载 `~/.agents/skills` 中全部非 `source: ling` 技能（保持共享 `.agents` 语义，避免静默隐藏用户共享技能，例如 `run-ci-test-submit`、`code-review`）。可通过 `LING_GLOBAL_SKILLS_ALLOW` 与 `LING_GLOBAL_SKILLS_DENY`（逗号/分号/换行分隔，支持 `fnmatch` 通配符）控制；allow 非空时先限定范围，deny 始终排除；过滤只作用于全局来源，不影响 workspace 技能。VS Code 技能列表使用相同过滤规则。
- **可选 `.claude/skills`**：默认关闭，只有 `LING_CLAUDE_SKILLS=1|true|yes|on`（或 `load_skills(include_claude=True)`）时读取全局 `~/.claude/skills` 与 workspace `<workspace>/.claude/skills`。优先级固定为：builtin > 全局 `.agents/skills` > 全局 `.claude/skills` > 工作区 `.agents/skills` > 工作区 `.claude/skills`；只有启用时对应 `.claude` 根才加入 `SkillLoadResult.roots` 并允许 `read_file` 读取技能引用文件。
- **指令文件**：`AGENTS.md` 优先；仅当工作区不存在 `AGENTS.md` 时回退读取 `CLAUDE.md`；两者同时存在时不合并，避免重复/冲突。Ling 只读 `AGENTS.md`，Orca 写入的 managed block 按原样注入，不修改文件。
- **MCP 路径与迁移**：规范全局路径为 `~/.agents/mcp.json`，workspace 为 `<workspace>/.agents/mcp.json`；`LING_MCP_CONFIG` 仍是最高优先级覆盖。未设置覆盖且规范文件不存在时，首次加载/写入会把旧平台 `mcp.json`（`default_config_root()/mcp.json`）以 0600 权限复制到规范路径并保留旧文件；复制失败则只读回退加载旧文件并在 issues 中报告。规范文件已存在时以规范文件为准。
- **MCP workspace 信任边界**：workspace `.agents/mcp.json` 默认**不加载**，避免打开仓库时自动启动未信任的 MCP 命令。用户可按工作区显式信任：在本地且不提交的 `.agents/settings.local.json` 写入 `{"mcp":{"workspaceConfig":true}}`，或用环境变量 `LING_WORKSPACE_MCP=1` 全局/进程级启用（`0/false/no/off` 强制关闭）。启用后合并顺序为：旧平台/全局配置 → workspace 配置；同名 server 由 workspace 覆盖（可 `enabled:false` 禁用全局项）；后续阶段 4 的 ACP session 注入将作为最高优先级会话级配置。workspace 定义的 server 对 `mcp_add_server`/`mcp_set_enabled`/`mcp_remove_server` 为只读，管理工具会明确提示编辑 workspace 配置文件，避免静默写错层级。
- **验证结果**：Python 全量 `565 passed, 3 skipped`（阶段 1 新增 19 项测试）；`ling-cli`/`ling-vscode` 回归与构建见开发计划执行记录。

### 3.5 Orca surface 的浏览器与桌面能力来源

- 依据 `LING_SURFACE=orca`（Orca 自定义 ACP initialize 的 `clientInfo.name == "orca"`）做能力隔离：
  - 不注册 Ling 自带的 `browser_bridge` 和 `computer_*` 工具；即使 `BrowserBridge` / `ComputerService` 被传入，Orca surface 也不向模型暴露。
  - 从系统提示技能索引与 `load_skill` 可见技能中隐藏 Ling 自带的 `browser-bridge`、`computer-use`（以及既有的非 VS Code `inline-visualization` 规则不变）。
  - 不注入 Ling 的 `BROWSER_POLICY` / `COMPUTER_POLICY`；Orca 下 `WEB_POLICY` 改为指向 `orca-cli` 技能和 Orca 内嵌浏览器。
  - `ORCA_CONTEXT` 明确要求浏览器任务使用共享 `~/.agents/skills` 中的 `orca-cli` 技能与 `orca` CLI（含 Orca 内嵌浏览器），桌面 GUI 任务使用 `orca-computer-use` 技能与 `orca computer`，不要使用 Ling 的 `browser_bridge` / `computer_*`。
- 非 Orca 入口（VS Code、TUI、通用 ACP）保持原有 Ling 自带浏览器/电脑工具与技能，不受影响；共享全局技能过滤仍适用于 `orca-cli` / `orca-computer-use`，若用户显式过滤掉它们，则 Orca 中相应能力不可用，而不是回退到 Ling 自研工具。
- 验证：`LING_SURFACE=orca` 下真实技能集合可见 11 个技能（含 `orca-cli`、`orca-computer-use`，不含 `browser-bridge`、`computer-use`、`inline-visualization`），技能索引/`load_skill` 均不暴露被替换的 Ling 技能，`BROWSER_POLICY`/`COMPUTER_POLICY` 不出现；Python 全量 `568 passed, 3 skipped`。

## 4. ACP 能力与协议设计

### 4.1 图片输入与附件

- `initialize` 返回 `promptCapabilities.image = true`（在 ACP 协议能力允许的范围内）。
- `session/prompt` 解析 `image` content block（base64 + mimeType）：
  - 校验数量上限（与 Ling `UserAttachment` 上限一致，默认最多 4 个）和单张/总大小限制；
  - 校验 MIME 类型并安全映射扩展名，文件名使用内容哈希/UUID，避免路径穿越与覆盖；
  - 写入 workspace `.agents/attachments`（或该目录下的受控 ACP 子目录，具体目录在实现中固定并测试），以相对路径传给 sidecar `attachments`；
  - 与文本 block、后续工具调用共存；同一消息多个图片保持顺序；
  - 失败时返回明确 ACP prompt 错误或友好降级，不把二进制写入日志。
- 模型 vision 能力：
  - 将 `supportsVision` 等模型能力从配置/模型解析链路传到 sidecar/ACP 的提示与校验层；
  - 若当前模型不支持 vision，明确提示用户切换模型或改用文本/文件方式，不静默丢弃图片；
  - 模型切换后应以当前模型能力判断，不沿用旧状态。
- 兼容 Orca 图片文件路径/`image-ref` 回退文本：已有文本路径继续可用；若 Orca 发送其他文件/资源 block（如 `resource_link` / embedded context），先核对实际 ACP schema 与 Orca 发送行为，再决定是否解析或按原文本传递。
- 附件清理：会话级临时附件与用户持久附件区分；至少保证文件名安全、权限合理、不会无限增长；清理策略与既有 `.agents/attachments` 规则一致。

**阶段 2 落定实现（2027-01-01）：**

- `initialize` 返回 `promptCapabilities: { image: true, audio: false, embeddedContext: false }`；具体由 `ling-cli/src/acp/protocol.ts` 的 `ACP_PROMPT_CAPABILITIES` 统一提供。
- `session/prompt` 解析：`text` 拼接为文本；`image` 提取 `data` + `mimeType`（字段缺失时追加 `[Invalid image content block omitted.]`）；`resource_link` 转为 `Referenced resource: <path/uri>` 文本（`file:` URI 转为本地路径）；嵌入式 `resource` 的文本内容转为文本，图片 blob（`mimeType` 以 `image/` 开头）按图片处理，其余给省略提示；`audio` 与未知 block 追加简短安全提示，不抛未捕获异常、不输出原始载荷。文本-only 调用方继续使用 `promptText()`。
- ACP 图片写入前统一校验（全部通过后才落盘）：每消息最多 4 张、每张最多 4 MB；支持 PNG/JPEG（`image/jpg` 归一化为 `image/jpeg`）/WebP/GIF/BMP；base64 去除空白后要求长度/字符集/解码字节数合法且非空；文件名内容寻址 `orca-<sha256 前16位><扩展名>`，固定写入 `<workspace>/.agents/attachments/`，校验目标目录位于 workspace 内，以 `wx` + `0600` 写入，同内容已存在则复用；给 sidecar `session.start` 的 `attachments` 仅传相对路径、名称、MIME 与 `kind: "image"`，不传 base64。
- 失败清理与隐私：写文件失败或 `session.start` 失败时，bridge 只删除本次新建的图片文件，并尝试移除变空的 `.agents/attachments` 目录；错误文本只包含位置/原因，不回显 base64。sidecar 的 `UserMessageCommitted` 持久化会剥离 `ImageContent` block（保留附件元数据），SQLite 不保存图片 base64；`CodingAgent.resume` 按 committed event 的附件相对路径通过 `workspace.read_image` 重新水合 `ImageContent`（支持纯图片消息，缺失文件在文本中标注；旧数据中已存的图片 block 仍可读取）。ACP 失败快照会在 `refusal` 前通过 `agent_message_chunk` 输出错误文本。
- Vision 能力：TS 配置的 `supportsVision` 经 `ModelSelection` 传递到 ACP bridge 并发为 `LING_SUPPORTS_VISION`（`"1"`/`"0"`，未配置时清除该 env），Python 侧落到 `Model.supports_vision: bool | None`；`session.setModel` 接受可选布尔/`null` 的 `supportsVision` 并更新对应模型。`false` 时 ACP bridge 与 sidecar `CodingAgent.prompt` 都在调用模型前拒绝并返回明确提示；`true` 允许；`null`/未知时允许尝试，由 provider 返回的错误经 `friendly_provider_error` 映射为可操作提示。切换模型后按新模型值重新判断；非 Orca 客户端（VS Code/TUI/通用 ACP）的既有附件行为保持兼容。
- 真实 sidecar 协议冒烟（本地假 provider，无外部 API）：确认 ACP 声明图片能力、图片经 bridge 写入 `.agents/attachments` 后由 sidecar 读出并以 `data:image/png;base64,...` 发给模型、session 存储无图片二进制/base64、切到非 vision 模型后图片 prompt 在调用 provider 前被拒绝、非法 base64 报错不回显载荷。

### 4.2 上下文用量、标题与压缩

**用量 `usage_update`**

- sidecar 暴露：
  - 当前模型上下文窗口大小（来自模型配置/元数据；模型切换后更新）；
  - 最近一次 assistant `Usage` 或 token 估算得到的已用 token；
  - 压缩后的估算值和状态；必要时应注明估算口径。
- bridge 在以下时机发送 ACP `usage_update`（`{used, size}`，可选 `cost`）：
  - 会话创建/恢复并在拿到有效模型与 usage 后；
  - 每轮 assistant 输出/工具轮次结束或 usage 变化时；
  - 模型切换后（size 变化）；
  - 压缩完成/失败后。
- 数值必须满足非负整数；未知窗口或未知用量时不要发送欺骗性的 0/固定值（可省略或保留上次有效值，具体在实现中测试）。

**阶段 3.1 落定实现（2027-01-01）：**

- sidecar 新增查询 RPC `session.contextUsage`（无参数，返回当前活动会话的用量；`session.open` 恢复但尚未启动的会话从持久化 committed events 计算；无活动会话时返回当前配置窗口、已用 0、无压缩）。本阶段仅提供 sidecar 查询接口，ACP `usage_update` 由 3.2 bridge 映射。
- 返回结构（camelCase）：
  - `contextWindowTokens`：当前生效窗口，由 `CompactionConfig` 的 `window_nominal_tokens` 经 `effective_window_tokens()` 得出（默认 1,000,000 名义窗口按 95% 得到 950,000；模型切换后立即更新）；
  - `usedTokens`：已用 token；`usedTokensSource` 为 `assistant_usage`（使用最近一条 assistant `Usage.total_tokens` 作为锚点并加上锚点后的粗略估算）或 `estimate`（无可用 usage 时按消息文本/图片标记与 `chars_per_token` 粗略估算）；`usedTokensEstimated` 标明结果是否含粗略估算；
  - `thresholdTokens`：当前压缩触发阈值，便于后续 UI/调试对照；
  - `compaction`：`active`、`state`（`none`/`compacted`）、`compactionId`、`replacedCount`、`estimatedBeforeTokens`（压缩记录保存的压缩前估算值）与 `summaryTokens`（活动摘要粗略 token）。
- 计算口径：复用 compaction 的 `rows_from_messages` / `active_rows` / `estimate_usage`；存在活动压缩时只统计 `through_message_id` 之后的活跃消息，并在无 usage 锚点时计入活动摘要 token，因此压缩后的 `usedTokens` 会回落到压缩后的估算值。当前估算不包含 system prompt 与工具定义；`assistant_usage` 锚点/`estimated` 布尔值用于说明口径。
- 非负整数约束：`ContextUsage` 与 `ContextCompactionUsage` 对窗口、used/threshold、压缩计数/估算值全部校验为非负 `int`（拒绝 `bool`、负数与非整数），RPC 返回同构字段。

**阶段 3.2 落定实现（2027-01-01）：**

- bridge 查询 sidecar `session.contextUsage`，把 `usedTokens` 映射为 ACP `usage_update.used`、`contextWindowTokens` 映射为 `size`（本阶段不发送 `cost`；`cost` 留给 9.4 核对实际可用数据后再加）。
- 发送时机：
  - 新建/恢复会话：`AcpSessionBridge.start()` 默认完成初始 `reportUsage()`；`AcpServer` 在 `createSession`/`resumeSession` 传 `reportUsage: false`，并在 `session/new`/`session/resume` 响应写出后再触发 `bridge.reportUsage()`，避免在客户端登记会话前发送通知。恢复时从 `session.open` 快照 seed 已有 assistant 消息 ID 与压缩 ID，避免历史条目触发重复刷新。
  - 模型切换：`setModel` 在 `session.setModel` 成功后刷新；窗口变化反映到 `size`。
  - 轮次结束：活动 prompt 收到 `idle`/`cancelled`/`failed` 快照时，在 `finishPrompt` 前刷新，保证 prompt 返回前发送最新用量。
  - 运行中变化：快照出现新的 assistant 消息 ID 或新的 compression ID 时刷新（覆盖每轮 assistant 输出、压缩完成）；恢复基线不重放历史。
  - 连续相同的 `(used, size)` 去重，不重复发送；并发刷新用请求序号丢弃过期响应，dispose 后不再发送。
- 无有效数据保护：仅当 `usedTokens`、`contextWindowTokens` 都是非负安全整数且 `contextWindowTokens > 0` 时发送；缺失字段、负数、小数、字符串、0 窗口等一律忽略；sidecar 不支持该 RPC 或调用失败时静默跳过（日志最多记录一次），不影响 prompt/模型切换；`emitUpdate` 异常也不会破坏轮次结束流程。

**会话标题 `session_info_update`**

- sidecar 暴露当前 session 标题/首次用户消息摘要/重命名动作，持久化到会话记录。
- bridge 在创建/恢复后发送已有标题；首条用户消息生成标题后发送更新；收到 `/rename <title>`（若由 Orca 作为 prompt 发送到 Ling）时更新并回发 `session_info_update`。
- 标题截断、空标题和多语言字符按 Orca 字段约束安全处理。

**压缩**

- 保留 Ling 自动压缩，但把状态变化暴露给 bridge：
  - 压缩开始时记录并映射为 ACP `compaction_update`（`in_progress`）；
  - 完成/失败/取消时发送对应状态与可选 summary/error（按 Orca schema 和实际展示效果决定发送粒度）；
  - 压缩后刷新 `usage_update`。
- 手动压缩：
  - 在 `available_commands_update` 中声明 `compact`（描述简洁，无参数为主）；
  - bridge 识别用户 prompt 为 `/compact`（以及允许的空白）时，调用 sidecar 的压缩 RPC，不把该命令原样送给模型；
  - 返回结果/错误；Orca 1.4.329 会将该命令作为 agent-owned prompt 发送（已核对 `isAgentOwnedCompact`）。
- 不在 ACP 中声明 host compact capability；不把 `compactInstructions` 伪装成可传递能力。

**阶段 3.3 / 3.4 落定实现（2027-01-01）：**

- 标题持久化与暴露：新增 `ling_agent/titles.py`（`normalize_session_title` 折叠空白/控制字符、上限 200 字符；`derive_session_title` 依次取 `display_text`、用户消息文本、附件名、selection label、workspace 名）。`Session.start_run` 在提交首条 `UserMessageCommitted` 之前写入自动标题（已有显式标题不覆盖）；`Session.set_title` 与 `SQLiteSessionStore.set_session_title` 持久化重命名；RPC `session.rename`（可选 `sessionId`）支持 active/历史会话；`snapshot_to_ui`/`RpcEventSink` 输出 `title`，`session.open` 恢复旧会话时若无存储标题可从首条用户消息派生。
- bridge 标题：`announceSession()` 在 `session/new`/`session/resume` 响应后发送恢复标题/可用命令/用量；`applySnapshot` 发现标题变化时发 `session_info_update` 并去重；`/rename|/name|/title <title>` 由 bridge 直接调用 `session.rename` 并回发 `session_info_update`，空标题返回提示且不调用模型；`displayText` 取用户最后一个文本 block，避免 Orca prepended context 污染自动标题/历史展示。
- 手动压缩：sidecar RPC `session.compact`（可选 `instructions` ≤4000 字符）创建后台任务并立即返回 `{accepted: true, compactionId}`；无活动会话返回 `{accepted: false, reason: "no_session"}`；活动 run 或已有压缩任务时抛出明确错误。`CodingAgent.compact` 串行持有 `_prompt_lock`，以 `force=True, keep_last_user_turns=0` 折叠当前活跃历史，可选指令加入 summarizer prompt；失败/取消可被 `agent.cancel()` 通过取消事件竞速中止；成功后经 `Session.commit_manual_compaction` 以合成 run id 持久化 `CompactionApplied` 并更新 `active_compaction`。
- 压缩事件：`attempt_compaction` 区分 `skipped`（`empty`/`disabled`/`below_threshold`/`nothing_to_compact`）、`failed`、`completed`；`CodingAgent` 通过 `compaction_sink` 发出 `compaction.update` 事件（`compactionId`、`status`: `in_progress`/`completed`/`failed`/`cancelled`/`skipped`、`mode`: `auto`/`manual`、`summary`、`error`、`reason`、`replacedCount`、`estimatedBeforeTokens`、`estimatedAfterTokens`）。自动压缩复用同一路径且失败不阻塞模型回合；手动压缩失败/取消不写入 `CompactionApplied`；bridge 对 `in_progress`/`completed`/`failed`/`cancelled` 发 ACP `compaction_update`（`summary` 转 ContentBlock[]，`failed` 带 `error`），`skipped` 仅提示“Nothing to compact.”，`completed` 后刷新 `usage_update`。
- bridge `/compact`：大小写不敏感、允许前后空白，可选参数作为压缩 focus 传给 sidecar；不调用 `session.start`/模型；通过 `compactionTerminals` 缓存处理 RPC 响应前已到达的终态事件；完成/跳过返回 `end_turn`，失败返回 `refusal` 并附错误提示，取消返回 `cancelled`。未声明 ACP host compact capability。

**阶段 3.5 落定实现（2027-01-01）：**

- sidecar 新增 `skills.list` 与 `skills.load` RPC：复用 `load_skills(builtin, workspace, global)` 与 surface 过滤（Orca 下隐藏 `browser-bridge`/`computer-use`）；`skills.load` 使用与 `load_skill` 工具相同的 `skill_to_payload`（含 `skill_path`/`scripts_path`/截断标记），缺失技能返回 `{ok: false, message, available}`。
- bridge 新增 `ling-cli/src/acp/commands.ts`：内置命令 `compact`（无参数）与 `rename`（`input.hint = "<title>"`），合并 sidecar 技能（`input.hint = "[arguments]"`）；命令名要求 kebab-case/≤64、描述非空且折叠空白并截断 1024，保留名（`compact`、`rename`、`clear`、`new`、`mcp`、`model`、`effort`、`name`、`title`）及重复名过滤。`announceSession` 在会话建立响应后发 `available_commands_update`；每次 `prompt` 前刷新技能列表，内容变化才重发（`refreshAvailableCommands` 可显式调用）。
- slash 分发：先匹配 `compact`，再匹配 `rename/name/title`，再按技能名（大小写不敏感但保留 canonical 名）调用 `skills.load` 并展开为包含描述、skill/scripts 路径、用户参数与正文的提示词（保留 prepended context 前缀和图片）；未知命令、同名前缀（如 `/skill-extra`）和未注册命令原样透传模型；技能加载失败返回 `refusal` 且不调用模型。

### 4.3 `available_commands_update` 与 slash 命令

- 在 `session/new`、`session/resume` 建立后以及技能列表变化时发送 `available_commands_update`。
- 命令来源（按优先级/去重规则需固定）：
  - `.agents/skills` / 全局技能（技能名 + description + 可选参数 hint）；
  - Ling 内置命令：`compact`；视实现决定是否提供 `rename` 之外的命令（如 `plan` 在 Plan 模式项中单独设计）；
- 命令名必须符合 ACP/Orca 约束（kebab-case、非空、唯一，不与保留命令冲突；具体校验在实现中测试）。
- `session/prompt` 的 slash 分发：
  - 精确匹配 `/<skill-name>` 开头时，加载该 skill 并按约定展开参数/内容，保留用户参数与原始上下文；
  - `/compact` 调用压缩流程；
  - 未匹配的命令作为普通用户文本透传（保持与模型/现有 behavior 一致），不导致请求失败。
- 技能命令在 TUI/VS Code 仍保持既有行为；ACP 的 `available_commands_update` 和 slash 分发不得改变非 Orca 客户端的已注册命令语义。

### 4.4 Session 管理能力

- 实现 ACP `sessionCapabilities.delete` 与 `session/delete`：
  - 删除对应 Ling session 记录/索引与活动 agent 资源；不删除 workspace 文件或用户附件（除非 session 临时资源且有明确规则）；
  - 对未知/已删除 session 幂等返回；
  - 解锁 Orca at-rest 命令/模型探测，并确保探测会话被正确清理。
- 评估并实现 `sessionCapabilities.list` / `session/list`、`sessionCapabilities.close` / `session/close`、`sessionCapabilities.fork` / `session/fork`：
  - `list` 映射 sidecar 会话列表（含 title/updatedAt，字段按 ACP schema）；
  - `close` 用于释放/取消会话（子会话或被 Orca shared server 关闭时），不破坏后续 `resume` 的持久化数据；
  - `fork` 仅在语义可保证时声明（复制会话历史/新 session ID/标题策略），否则不要虚假声明；Orca 原生 fork 路径是否采用还需确认。
- 保留 `resume` 能力与现有 `session/resume` 实现；为旧会话无 ACP ID 映射的情况提供可理解的错误/文档说明，不做破坏性迁移。

**阶段 3.6 落定实现（2027-01-01）：**

- 阶段 3.6 当时 `initialize` 的 `sessionCapabilities` 仅声明 `resume: {}` 与 `delete: {}`（`ACP_SESSION_CAPABILITIES`），不声明 `additionalDirectories`/`list`/`close`/`fork`；后续 7.4 补齐 `close`（子代理停止），阶段 8.3 补齐 `list`/`fork` 与父会话 `close`，见第 10 节。
- `AcpServer` 处理 `session/delete`：校验 `sessionId`，已打开的 bridge 调用 `bridge.deleteSession()`，未知/已删除会话直接返回 `{}`（幂等）。
- `AcpSessionBridge.deleteSession`：活动 prompt/压缩时先请求 sidecar cancel；随后调用 sidecar `session.delete` 删除 SQLite 会话记录与后台任务并释放活动资源；将 “Unknown session”/`-32004` 视为幂等成功，其他错误先 dispose 再抛出；最后关闭 sidecar 并清掉本地状态。不删除 workspace 文件或 `.agents` 附件；Orca at-rest 命令/模型探测会话（`session/new` 后直接 `session/delete`）因 sidecar 尚未创建 DB 记录会命中 unknown 幂等路径并正常释放进程。

### 4.5 Prompt 上下文与工作区目录（阶段 3.7）

**阶段 3.7 落定实现（2027-01-01）：**

- `parsePromptContent` 保留 `segments`（按 content block 拆分的文本段），与拼接后的 `text` 同时交付 bridge；Orca 的 prepended context block 与用户文本均会到达 sidecar，不丢用户文本；`@path` 文件提及保持原文本，`resource_link`/内嵌文本资源按既有规则转为可读路径文本。
- slash 命令定位先匹配完整 prompt，再检查最后一个非空 segment（覆盖 context blocks 在前、用户命令在后的情况）；技能展开时保留前置 context 前缀。`displayText` 取最后一个非空 segment，避免上下文进入会话标题/历史摘要。
- 附加目录评估：不声明 `sessionCapabilities.additionalDirectories`。Ling 的 `Workspace` 沙箱、审批 effect 路径与变更回滚均以单一 workspace root 为边界，跨目录写权限/审批 UI 需要整体改造；Orca 在未声明能力时不会传入该字段，bridge 对请求中可能出现的额外字段保持忽略且不报错。后续如支持多工作区，需先扩展 Workspace/审批模型再声明能力。

### 4.6 Claude Code 预算口径对齐与 `/context` 明细（2027-01-01 追加）

- 阈值口径对齐：`CompactionConfig` 默认值调整为 `window_usable_ratio=0.95`、`reserved_output_tokens=0`、`buffer_tokens=33_000`，新增 `effective_window_tokens(config) = max(1, floor(nominal * usable_ratio) - reserved_output_tokens)`；默认 1M 模型对应 950k 生效窗口、33k 自动压缩缓冲、`threshold_tokens = 917k`（即 950k 窗口的约 96.5%，1M 名义窗口的 91.7%）。`threshold_tokens` 与 `build_context_usage` 均改用该口径；ACP `usage_update.size` 现在上报 950k 等生效窗口，与 Claude Code 截图中的 950k 分母一致。
- 分类明细来源：`PromptAssembly` 增加 `component_chars`（`system_prompt`/`memory_files`/`skills`）；`CodingAgent` 在构建 prompt/tools 时记录 prompt 各段字符数及工具定义 JSON 字符数（动态 `mcp_*__*` 归入 `mcp_tools`，其余归入 `system_tools`）。`build_context_breakdown()` 复用 `chars_per_token` 估算 overhead；当 `used_tokens_source=assistant_usage` 时把 provider 总 token 与 overhead 对齐（overhead 超出时按比例缩放到 used，余量归 `Messages`），无 provider usage 时使用 overhead + 消息估算；输出 `ContextCategory` 行（`messages`/`system_prompt`/`system_tools`/`memory_files`/`skills`/`mcp_tools`/`mcp_instructions`/`custom_agents`/`autocompact_buffer`/`free_space`）、`thresholdTokens`、`autocompactBufferTokens`、`freeSpaceTokens`（`free = max(0, threshold - used)`）。
- sidecar 接口：新增 RPC `session.contextBreakdown`（活动会话/恢复会话/无会话返回同构结构）；保留 `session.contextUsage` 供 `usage_update`。
- `/context` 命令：`available_commands_update` 增加内置 `context`（保留名，技能不可覆盖），并按 Orca custom ACP opt-in 约定携带 `_meta: {"orca/context-report": "omp-v1"}`；bridge 拦截 `/context` 调用 `session.contextBreakdown`，不调用模型，输出 OMP `/context` 文本格式（`Context window: <window> tokens (<pct>% used)` + 每行 `  <Label> [████░░░░] <pct>% <tokens> tokens`；`Autocompact buffer` 用 OMP 标签 `Auto-compact buf`、`Free space` 用 `Free`），可直接被 Orca `readOmpContextReport` 解析。报告以单条 `agent_message_chunk`、按顺序返回并以 `end_turn` 结束，符合 Orca 隐藏回复处理器对单消息回复的契约（拆分 chunk 会导致前一块漏到聊天且无法解析）。当前 Orca custom ACP 固定 `GENERIC_ACP_DIALECT` 且无 `contextReport`，已向上游提交 issue #100757；Orca PR #100971 通过 `_meta` 标记为 custom agent 启用 OMP reader，合入后同一回复即可驱动原生悬停面板的完整分类、自动压缩缓冲与剩余空间。

### 4.7 Skills、Commands、Instructions 与 Memory 共享体验（阶段 5 落定）

- **Skill frontmatter 支持矩阵**：
  - `name` / `description`：沿用必需校验（name 匹配目录、kebab-case ≤64；description 非空 ≤1024）；`source` 为 Ling 内部来源标记。
  - `disable-model-invocation`（bool，默认 false）：true 时从系统提示技能索引和模型 `load_skill` 工具可用列表中隐藏，但手动 `/skill-name` 仍可调用。
  - `user-invocable`（bool，默认 true）：false 时不出现在 slash 命令菜单，显式 `/name` 被拒绝（ACP bridge 返回 refusal 提示、TUI 不列出、sidecar 报 `not user-invocable`），但模型仍可自动加载（除非同时禁止模型调用）。
  - `argument-hint`：折叠空白并截断到 120 字符；通过 `skills.list` 的 `argumentHint` 暴露，ACP `available_commands_update` 用作 `input.hint`（缺省仍为 `[arguments]`），TUI 命令菜单追加显示。
  - `allowed-tools`：支持逗号分隔/flow list（`[Read, Grep]`）和 YAML 块列表（`- Read`），按顶层分隔符解析并保留括号/引号（如 `Bash(git status:*)`），去重后存入 `Skill.allowed_tools`，经 `skills.load` 的 `allowed_tools` 和技能展开前缀 `Allowed tools: ...` 暴露。当前只做格式兼容与提示透传，不解释 Claude 工具权限表达式；Ling 的工具可用性与审批仍由 approval mode / effect policy 决定。
  - 未知字段（`metadata`、`license`、未来扩展键等）保持忽略；布尔值非法、`allowed-tools` 括号/引号不平衡时写入诊断并跳过该技能，不影响其他技能和内置同步。
- **参数占位符**：技能正文支持 `$ARGUMENTS`/`${ARGUMENTS}`（全部参数）以及 `$1`/`${1}` 等位置参数；位置参数按 shell-like 空白/引号切分，缺失位置为空串。正文出现占位符时替换并省略 `User arguments:` 段；没有占位符时保留原有 `User arguments:\n...` 回退格式。`format_skill_prompt`（Python，sidecar 手动调用）与 `formatSkillPrompt`（TS，ACP bridge）行为对齐，正文截断仍为 50k 字符并追加 `[truncated]` / `[skill body truncated]`。
- **发现优先级与 Prompt 预算**：
  - 优先级固定为 builtin > 全局 `.agents/skills` > 全局 `.claude/skills`（仅 `LING_CLAUDE_SKILLS` 开启）> workspace `.agents/skills` > workspace `.claude/skills`（仅开启）；内置镜像 `source: ling` 不重复加载，全局共享过滤（`LING_GLOBAL_SKILLS_ALLOW`/`DENY`）只作用于全局来源。
  - 系统提示技能索引排除 `disable-model-invocation`，描述折叠空白并截断至 240 字符，最多 64 个技能，总字符上限 12,000（按技能名排序的确定性截断）。
- **`/skill-name args` 三端一致**：
  - ACP：`skills.list` → `available_commands_update`（`user-invocable` 过滤、`argument-hint` 提示、保留名/重复名过滤）；bridge 拦截 `/skill-name args`（含 prepended context 前缀）调用 `skills.load` 并展开正文，不调用模型；显式隐藏技能返回 refusal；未知命令/同名前缀透传。
  - TUI：启动时 `skills.list` 合并到 `/` 命令菜单（过滤本地命令、保留名与 `userInvocable:false`），选择/输入可见技能后发送原始 `/skill args` 到 `session.start`，由 sidecar 统一展开；普通命令行为不变。
  - VS Code：composer 仍将原始文本交给 `session.start`，sidecar 在 `CodingAgent.prompt` 中识别并展开一次（`expand_skill_command`），保留原始 `/skill args` 作为 `displayText`/标题来源；保留名与未知 slash 原样透传，`user-invocable:false` 拒绝，已展开文本不会二次展开或重复注入正文。
- **Orca visuals / linked project skills 边界**：只读核对 Orca 源码确认 `buildCustomAcpLaunchSpec` 不设置 `skillRoots`、`instructionsInWorkspace: true` 使 `visualsByInstructions(spec)` 为 false、`canLoadAcpVisuals` 对 custom ACP 为 false，且 custom agent 不在 `native-chat-agent-profiles`；因此 Orca 不会通过 `skillRoots` 把 packaged/linked skills 送给 Ling。**2027-01-02 追加实现**：Ling CLI 已从 `ORCA_CLI_COMMAND` 推导 `LING_ORCA_SKILLS_ROOT` 并从 `ORCA_USER_DATA_PATH` + `ORCA_AGENT_SESSION_ID` 推导 `ORCA_CHAT_SCRATCH_DIR`，sidecar 加载 `orca-chat-visuals` 并把 chat scratch 作为唯一额外写根；linked project skills 仍不自动注入。其余共享技能仍走 `.agents/skills`（workspace/global）与 `available_commands_update`（Orca surface 过滤 `browser-bridge`/`computer-use`）；不修改 Orca。详见第 24 节。
- **Memory 工具卡与迁移**：sidecar `memory_list` 目标按 scope 显示 `memory inventory` / `workspace memories` / `global memories`，`memory_write`/`memory_delete` 目标为 `<scope>:<name>`（缺省 scope 按 workspace）；Orca surface 工具调用标题为 `Write global memory style` / `Delete global memory style` / `List workspace memories`，写/删审批标题为 `Write global memory "style"?` / `Delete global memory "style"?`，保留原始 `name`、`rawInput` 与结构化 detail。全局 memory 仍按 `~/.agents/memory` 优先、旧平台目录非破坏性复制迁移与动态 prompt 注入。

### 4.8 自动代码索引工具（规划，2027-01-01 追加）

- **目标**：给模型一个主动建立/刷新代码索引的工具，使得 `search_codebase` 需要的 BM25/向量索引无需用户手动执行 `/index` 或 VS Code 按钮即可自动补齐；ACP、TUI、VS Code 共享同一 sidecar 工具。
- **现状**：`search_codebase` 搜索时会自动同步 BM25 并按 `EMBED_BUDGET_PER_SEARCH = 2000` 懒补齐部分向量，但模型没有查看索引状态或触发完整 `CodeIndex.build` 的工具；完整构建仅经 RPC `index.build`、TUI `/index`、VS Code `ling.buildIndex`。
- **规划接口**：新增单个索引工具（建议 `code_index`，通过 `action: "status" | "build"` 或等效单工具参数区分），返回 `files`/`totalFiles`/`chunks`/`vectors`/`indexedFiles`/`percent`/`model`，以及 `build` 的 `embedded`/`error` 和构建前后状态；无 embedder 时仍构建 BM25 并明确 `model: null`/词法模式。`search_codebase` 在无结果或索引/向量不完整时返回可行动提示，引导模型按需调用该工具。
- **边界**：工具只写 `.agents/code-index` 缓存，按 MetaEffect/本地缓存处理并保持既有并发锁、嵌入预算/超时与错误隔离；不修改源码、不要求用户审批（是否在 Plan 模式允许 build 在实现时确认）。输出与工具卡保持可读（如 action=Index/target=code index），避免大段进度污染上下文。
- **验证**：Python 单测覆盖 status/build 增量、无 embedder 回退、预算截断/错误、并发锁与无索引提示；sidecar RPC/工具清单与 Orca 工具卡协议测试；三端手工验收自动建索引流程。

## 5. 提示词系统、简洁表达与 ling-self 下线（2027-01-02 追加，规划）

### 5.1 背景与用户要求

- 用户指出提示词是当前遗漏的重要部分，并要求单独围绕提示词优化。
- 用户明确偏好：**简洁高效**。自我介绍、解释、执行过程和最终回答都应先给结论或关键进展，少铺陈、不营销、不主动罗列全部能力、不复述已知信息；需要细节时再展开。
- `ling-self` 带来负面作用：内容接近完整产品手册、触发范围偏宽，模型加载后容易长篇介绍或逐条背诵能力；同时存在打包副本与源文件不一致、旧口径残留的问题。用户明确决定不保留该技能：Ling 不应一下子把所有能力告诉用户，自我介绍/解释由稳定核心的简洁表达规则处理；8.5.4 改为下线与清理。
- 本轮先补设计和计划；运行时代码、提示词和技能内容在对应任务实施前不改。

### 5.2 外部调研事实（2027-01-02）

使用本地 mock 接口与独立配置捕获实际请求（虚拟 key，无真实外部请求；动态环境、skills、MCP 会随实际会话变化）：

- **Claude Code 2.1.358**（`claude-opus-5-6`，Orca entrypoint）：主 `system` 7,069 字符；动态 `role=system` 消息 11,026 字符（环境、模型信息、deferred tools、agent types、skills、权限提示、日期）；12 个工具描述合计 18,263 字符，工具 schema JSON 约 31.4k 字符。Agent、Bash、Skill、Workflow 等工具描述承担大量点对点行为规则。
- **Codex CLI 0.180.0**（`gpt-6.2-astra`，捕获时为 read-only/on-request/low）：base developer 25,933 字符（嵌入模板约 17.7k–25.9k，GPT-6 与 GPT-5 模板不同）；`additional_tools` 约 20.7k 字符（工具描述 14,699，`exec` 10,399）；skills、权限、multi-agent role/mode 分属独立 developer message；`AGENTS.md` 与 `environment_context` 在 user message。
- **Ling（8.5.1 重构前基线见 5.3，8.5.2 后见 5.8）**：重构前干净 Orca 主提示词 11,700 字符、26 个工具（含 8 个 MCP 管理工具；MCP 配置为空，无动态 MCP 调用工具），工具描述 4,591 字符、参数 JSON 6,438 字符、定义 JSON 12,572 字符；所有内容拼成一个 `system_prompt`，且每轮运行重建。（早期仅直接调用 `build_system_prompt` 的简化测量为 10,537 字符/15 工具，未包含 `ask_user`、Web 工具、MCP 管理工具及实际 fixture 路径。）

可借鉴原则：分层（稳定核心 / 工具描述 / 动态上下文 / 模式与权限）；工具点对点规则放在工具描述中；写通用工作原则而不是历史任务补丁；准确反映当前工具和宿主；明确用户、项目指令、skill、memory 的优先级；为 prompt cache 保持稳定前缀。不照搬：Codex 的强模型风格约束、Claude/Codex 的产品专属段落和篇幅，这些绑定各自模型与功能。

### 5.3 资产盘点与基线（8.5.1，2027-01-02）

> 本节记录 8.5.2 重构前的基线；8.5.2 重构后的分层、稳定前缀和字符数见 5.8，8.5.3 工具描述/条件策略整理后的基线见 5.9，8.5.4 下线 `ling-self` 后的基线见 5.10，8.5.5 预算/诊断后的基线见 5.11。

可复现脚本：`ling/ling_eval/prompt_baseline.py`（只读盘点/基线，不修改运行时代码）。

```bash
cd ling
.venv/bin/python -m ling_eval.prompt_baseline
# 可选：--workspace /tmp/ling-prompt-baseline-fixture --output /tmp/prompt-baseline.json
```

本机 2027-01-02 在固定工作区 `/private/tmp/ling-prompt-baseline-fixture` 下连续运行两次输出字节一致；本节记录的重构前快照 JSON SHA-256 为 `9c8b3cb106e11243cbb018a6832375285360c622450e0916128f55dee8f55d68`（8.5.2 重构后为 `0a92ea1dff3a5454b55fed9ba192be81e06abcebf39eccd640e431b75ecb7468`，见 5.8；8.5.3 后为 `3186e62e195e3567b95c44597620b6026358d8647c97f47d83cb3342c6587b43`，见 5.9；绝对哈希随仓库路径/日期变化，字符数按相同路径与日期复现）。fixture 使用真实工具工厂：`ask_user`、Web 工具、VS Code 的 `browser_bridge` 和 8 个 MCP 管理工具；MCP 配置为空；skills fixture 只加载仓库内置 `.agents/skills`，不读取用户 `~/.agents/skills`。

#### 5.3.1 主提示词常量清单

`ling/ling_agent/prompt.py` 中全部模型可见常量（行号, 原始模板字符数；动态占位符按模板计）：

```text
IDENTITY(56,166) CORE_RULES(77,2234) DURABLE_MEMORY_POLICY(115,1028)
ORCA_CONTEXT(62,761) MCP_POLICY(260,714) TOOL_POLICY(139,2641)
PLAN_MODE_POLICY(274,1088) SUBAGENT_POLICY(185,625)
BROWSER_POLICY(198,919) COMPUTER_POLICY(217,1009)
WEB_POLICY(235,590) ORCA_WEB_POLICY(247,635)
SKILL_POLICY(304,470) INLINE_VISUALIZATION_POLICY(315,771)
MEMORY_POLICY(330,434) USER_CONTEXT_POLICY(340,368)
ASK_POLICY(349,373) COMMUNICATION_POLICY(358,652)
COMPLETION_POLICY(373,233) SAFETY_POLICY(380,296)
```

#### 5.3.2 主提示词 fixture 基线

| 场景 | surface | system prompt | 组成（system/memory_files/skills） | 工具数 | 工具描述 | 参数 JSON | 工具定义 JSON | 相对 clean 增量 |
|---|---|---:|---|---:|---:|---:|---:|---:|
| clean | Orca | 11,700 | 11,700 / 0 / 0 | 26 | 4,591 | 6,438 | 12,572 | — |
| clean | VS Code | 11,816 | 11,816 / 0 / 0 | 27 | 5,135 | 7,249 | 13,988 | +116 |
| agents | Orca | 11,825 | 11,702 / 123 / 0 | 26 | 4,591 | 6,438 | 12,572 | +125 |
| agents | VS Code | 11,941 | 11,818 / 123 / 0 | 27 | 5,135 | 7,249 | 13,988 | +125 |
| memory | Orca | 12,567 | 12,138 / 429 / 0 | 26 | 4,591 | 6,438 | 12,572 | +867 |
| memory | VS Code | 12,683 | 12,254 / 429 / 0 | 27 | 5,135 | 7,249 | 13,988 | +867 |
| skills | Orca | 13,406 | 12,174 / 0 / 1,232 | 26 | 4,591 | 6,438 | 12,572 | +1,706 |
| skills | VS Code | 14,914 | 13,063 / 0 / 1,851 | 27 | 5,135 | 7,249 | 13,988 | +3,098 |
| plan | Orca | 12,797 | 12,797 / 0 / 0 | 26 | 4,584 | 6,340 | 12,470 | +1,097 |
| plan | VS Code | 12,913 | 12,913 / 0 / 0 | 27 | 5,128 | 7,151 | 13,886 | +1,097 |

- 工具参数 JSON 与定义 JSON 使用默认 `json.dumps(..., ensure_ascii=False)` 口径；工具定义 JSON 为 `{name, description, parameters}`。
- clean Orca 的 section 字符分布（按 `build_system_prompt` 拼装顺序，不含 `\n\n` 分隔符 26）：`identity` 184、`core_rules` 2,234、`durable_memory_policy` 1,028、`environment` 573、`mcp_policy` 714、`orca_context` 761、`tool_policy` 2,998、`subagent_policy` 625、`web_policy` 635、`user_context_policy` 368、`ask_policy` 373、`communication_policy` 652、`completion_policy` 233、`safety_policy` 296；合计 11,674 + 26 = 11,700。
- clean VS Code 相比 Orca 少 `orca_context`、使用 `WEB_POLICY`，多出 `browser_policy` 与 `browser_bridge` 工具；skills fixture 中 Orca 可见 5 个技能（`docx`、`frontend-design`、`ling-self`、`pdf`、`pptx`），VS Code 可见 8 个（另含 `browser-bridge`、`computer-use`、`inline-visualization`，并增加 `inline_visualization_policy`）。
- memory fixture 为 workspace `.agents/memory/concise.md` + global memory `updates.md` 两条 `alwaysApply` 记忆；agents fixture 的 AGENTS.md 为脚本内固定文本。

#### 5.3.3 工具描述清单

全部可能注册的工具共 36 个（描述合计 7,940 字符；参数 JSON 合计 11,665；定义 JSON 合计 21,756）；Orca 标准运行时有 26 个（其中含 8 个 MCP 管理工具；MCP 配置为空，无动态 MCP 调用工具），VS Code 当前 macOS 环境为 27 个（多 `browser_bridge`）。按源文件列出工具名与描述字符数：

```text
files.py     read_file 134, list_files 48, write_file 130, edit_file 102
search.py    search_codebase 251, glob 94, grep 118
commands.py  run_command 789
documents.py extract_document_text 161
questions.py ask_user 139
skills.py    load_skill 102
plan.py      create_plan 154, update_plan 71, todo_write 140
subagents.py spawn_subagent 441
memory.py    memory_list 102, memory_write 202, memory_delete 100
web.py       web_search 246, web_fetch 249
browser.py   browser_bridge 544
computer.py  computer_list 305, computer_observe 232, computer_screenshot 324,
             computer_focus 353, computer_launch 496, computer_act 754, computer_stop 116
mcp/tools.py mcp_list_servers 90, mcp_reload 111, mcp_test_server 119,
             mcp_add_server 279, mcp_remove_server 58, mcp_set_enabled 95,
             mcp_authorize_server 203, mcp_revoke_server_auth 88
```

动态 MCP 调用工具（`mcp_<server>__<tool>`）来自 `ling/ling_agent/mcp/tools.py`，描述模板为 `{descriptor.description}\n\nProvided by MCP server {server.name!r} as tool {descriptor.remote_name!r}.`；仅在配置了 MCP server 时出现。Plan mode 用 `create_plan`/`update_plan` 替换 `write_file`/`edit_file`；computer 工具只有在 Windows + Computer Use 启用时注册。

#### 5.3.4 子提示词、用户上下文与工具反馈

- **explore 子代理**（`ling/ling_agent/subagents.py:56-72`）：系统提示词 523 字符（fixture 任务）；仅注入 5 个只读工具（`read_file`、`list_files`、`search_codebase`、`glob`、`grep`），工具描述合计 645、参数 JSON 1,031；不注入 AGENTS/memory/skills。
- **compaction**（`ling/ling_agent/compaction/prompt.py`）：`summary_instructions` 2,042 字符；`trigger_prompt` 223；`wrap_summary` 样例 720；`wrap_prior_summary` 样例 215；手动压缩前缀 `Manual compaction focus from the user:\n`；工具结果前缀 `[tool result: read_file]\n`；100k 字符工具结果截断样例 16,050 字符（保留首尾各 8,000 并插入截断标记）；摘要作为 `<compacted-summary>` 用户消息回放。
- **文档评论**（`ling/ling_comment/prompt.py`）：Python 系统提示词 739 字符、TypeScript 799；固定样例用户提示词 372 字符。
- **用户上下文包装**（`ling/ling_agent/agent.py:138-158`、`agent.py` attachment 拼装）：选区样例 `Selected context (quoted by the user):\n\n--- ... ---` 103 字符；附件文件前缀 `Attached files (use extract_document_text for PDF/DOCX/PPTX, or other tools/commands as needed):\n`；图片不可用占位 `[image attachment unavailable: <path>]`。
- **斜杠技能展开**（`ling/ling_agent/skills.py:625-662`，ACP 侧 `ling-cli/src/acp/commands.ts:498-545` 镜像同模板）：样例 199 字符；包含 `The user invoked the skill ...`、描述、skill/scripts 路径、允许工具、用户参数和 `Skill instructions:`；两边都带 `[skill body truncated]`。
- **Orca portable 上下文**（`ling-cli/src/acp/orca-context.ts`）：Ling 只检测不生成，模型可见的外部上下文标记共 5 个常量：`Continue work...` 66、`The saved chat history...` 87、`The prior provider session...` 76、`[Conversation context carried over...` 70、`[End of prior conversation context.` 35 字符。
- **工具反馈与后台通知**（模型可见文本）：

| 项 | 来源 | 样例长度/内容 |
|---|---|---:|
| 未读先改 | `ling/ling_agent/file_state.py` | 83 字符：`File has not been read in this session: notes.txt. Use read_file before editing it.` |
| 读取后磁盘变化 | 同上 | 80 字符：`File changed on disk since it was read: notes.txt. Read it again before editing.` |
| 技能不存在 | `ling/ling_agent/tools/skills.py` | 72 字符 JSON |
| `ask_user` 取消 | `ling/ling_agent/tools/questions.py` | 168 字符 JSON（含“Proceed with a sensible default... do not repeat...”） |
| 后台命令启动回执 | `ling/ling_agent/command_process.py` | 313 字符（`mode: background`、task_id、log_path、继续工作说明） |
| 前台命令超时 | 同上 | 260 字符（含进程树终止、文件可能不完整提示） |
| 后台完成通知 | `ling/ling_agent/background_tasks.py` | 382 字符 `<background-tasks-finished>` 消息（含“Continue the original user request now...”） |
| 大输出 spill 提示 | `ling/ling_agent/tools/spill.py` | 147 字符（spill 路径、行数/字节数、`Use read_file...`） |
| 编辑文本未找到 | `ling/ling_agent/workspace.py` | 34 字符：`Text not found in edit-fixture.txt` |
| 审批拒绝/超时/取消 | `ling/ling_agent/approvals.py` | `Permission denied`、`Approval timed out`、`Approval cancelled`、`User denied the tool call: <feedback>` |
| Orca 后台完成通知 | `ling-cli/src/acp/background-tasks.ts` | 用户可见助手消息，非模型提示词；输出尾部上限 4,000 字符，字段含状态/任务/错误/输出尾部/日志路径 |

#### 5.3.5 `ling-self` 资产现状

| 文件 | 字符 | 字节 | 行 | SHA-256（前 12） | 特征 |
|---|---:|---:|---:|---|---|
| `.agents/skills/ling-self/SKILL.md` | 4,795 | 9,439 | 121 | `7a4a3033b8df` | 无“四种审批”/“Plan 限制”/“Marketplace 仅 Windows”；仍含 `Edit automatically` 与 `Tasks 面板` 文案 |
| `ling-vscode/resources/skills/ling-self/SKILL.md` | 4,291 | 8,683 | 119 | `417f3890ca57` | 旧版：含“四种审批”“Plan 限制”“Marketplace 仅 Windows”、`Edit automatically`、`Tasks 面板` |

- 源文件与打包副本内容不一致；触发描述为“Ling 自身的产品说明、能力边界、运行方式与总体迭代方式。当用户询问 Ling 是什么、能做什么、如何工作、数据存在哪里、如何版本迭代时使用。”
- 两个版本都包含完整定位/组成/工作方式/能力/边界/数据/技能/迭代/回答原则章节；需要 8.5.4 收缩、收窄触发并同步。

**基线结论（供 8.5.2–8.5.4 使用）：** 干净 Orca 主提示词 11,700 字符中，`core_rules`、`tool_policy`、`durable_memory_policy`、`orca_context`、`mcp_policy` 合计 7,735 字符，占主提示词约 66%；工具描述 4,591 字符而 schema 参数 JSON 6,438 字符；AGENTS/记忆/技能/Plan 各自的增量已可量化。`ling-self` 源与打包副本不一致且打包副本明显过期；提示词与工具反馈文本已全部可定位到源码行/文件。注意运行时即使没有配置 MCP server，也会注册 8 个 MCP 管理工具，因此 `MCP_POLICY` 并非“无工具仍出现”；但 `TOOL_POLICY` 中的 Web/Browser 路由文本仍固定出现，MCP/动态能力与当前可用工具的精确对应需在 8.5.3 处理。

### 5.4 当前问题

> 以下为 8.5.1 重构前的问题清单；主提示词分层/过拟合/优先级/简洁行为已在 8.5.2 处理，工具描述/条件策略/子提示词已在 8.5.3 处理，剩余项由 8.5.4–8.5.6 继续处理。

Ling 主提示词（`ling/ling_agent/prompt.py` 等）：

- 单块 `system_prompt` 混合稳定原则、环境、项目指令、memory、skills、工具规则、模式与安全；动态内容插在中间，稳定前缀不友好。
- `CORE_RULES` 混入下载/校验/wheel/proxy 等历史任务补丁，且测试锁定这些句子；缺少自主推进、对已授权操作不重复询问、steering、压缩后继续、最终回答自包含/披露假设等通用规则。
- `TOOL_POLICY`、`SUBAGENT_POLICY`、`SKILL_POLICY`、`ASK_POLICY`、`BROWSER_POLICY`、`COMPUTER_POLICY` 与工具描述或 skill 重复；工具描述本身偏薄。
- MCP 策略无条件注入（运行时默认有 8 个 MCP 管理工具，但无 server 时也没有动态 MCP 调用工具）；`TOOL_POLICY` 中的 Web/Browser 路由文本固定出现，未按当前工具可用性过滤；Orca 场景残留 “Tasks panel”“Run in background on the tool card”等 VS Code 文案。
- memory 写入与普通文件编辑两条路径表述重叠；用户当前指令/项目指令/memory/skill 的优先级不够明确；项目指令只读工作区根目录一个文件。
- 超长时直接截断尾部并缩放统计，可能丢掉 Safety/Communication/Completion；缺少 section 预算和诊断。
- 子提示词未统一审计：explore、compaction、Plan、`ask_user` 取消反馈、工具错误/后台通知、`ling_comment/prompt.py`；测试主要断言包含字符串和长度，缺少分层、重复、宿主泄漏与场景评测。

`ling-self` 相关：

- `.agents/skills/ling-self/SKILL.md` 当前 4,795 字符/121 行，覆盖定位、组成、工作方式、能力、边界、数据、技能体系、发布迭代和回答原则，接近完整产品手册；回答原则没有长度/范围约束，用户问 Ling 自身时容易触发长自我介绍和全量能力罗列。
- `ling-vscode/resources/skills/ling-self/SKILL.md` 是旧版（4,291 字符/119 行），含四种审批模式（含 Plan 作为审批模式）、仅 VS Code/Windows 视角及旧路径文案，与 `.agents` 源不一致；`~/.agents/skills/ling-self` 是托管同步副本，不同入口或安装可能加载旧内容。
- 技能触发描述覆盖“产品说明、能力边界、运行方式、总体迭代方式”，应只服务用户明确询问 Ling 自身，不应影响普通编码任务。

### 5.5 目标契约

1. **主提示词分层与顺序**
   - 稳定核心：身份、通用工作原则、安全/权限、简洁沟通、完成与验证、上下文/steering。
   - 工具描述：工具何时用/不用、参数边界、失败处理、宿主相关说明放在工具定义中；主提示词只保留探索路由等通用原则。
   - 动态上下文：环境、项目指令、memory、skills 索引、工具/模式可用性和 Plan mode；只在实际可用/适用时注入。
   - 为兼容现有 provider，逻辑层默认仍拼成单一 `system_prompt`，但稳定段在前、动态段在后；若 provider 支持独立上下文消息，可在不改变契约的前提下拆分。
2. **简洁高效表达规范**
   - 默认先给结论/结果，短段落和必要列表；不复述任务、不写营销语或空泛总结、不主动倾倒全部能力与实现细节。
   - 自我介绍：只回答被问到的部分，先 1 段概述，必要时最多几条关键点；用户追问再展开。
   - 任务执行：只报告关键发现、决定、阻塞和最终改动/验证；不逐工具播报，不重复已有信息。
   - 最终回答：简洁但自包含，包含改动位置、验证证据、阻塞/未验证项和关键假设；不以简洁为由隐瞒风险或失败。
3. **优先级与冲突**
   - 统一为：安全/权限边界 > 用户当前明确指令 > 项目指令（AGENTS.md/CLAUDE.md，更具体目录优先） > 持久 memory > skill 流程细化 > 默认风格。
   - skill 不得削弱安全/项目/用户约束，memory 不得覆盖项目指令；冲突时明确采用哪条并说明影响。
4. **工具、memory 与宿主**
   - 工具规则迁入工具描述并去重；策略按当前工具和 surface 条件生成。
   - 宿主文案中性或按 surface 生成，Orca 不出现 VS Code 专属入口；工具不可用时对应提示也不出现。
   - 明确 memory 与 AGENTS/CLAUDE 边界：项目稳定约定走项目指令（正常可见 diff 编辑），跨任务持久知识走 memory 工具；用户明确要求记住时走对应路径，不静默持久化；全局 memory 写入是工作区写入边界的明确例外。
5. **预算、截断与缓存**
   - 核心/安全段不可被截断；项目指令、memory、skills、MCP 等设独立上限并在诊断中标记；超限按优先级处理，不静默丢弃关键规则。
   - 稳定前缀保持字节稳定，动态上下文变化只影响后缀；记录 prompt section/字符数/来源/是否截断的诊断，供测试和 `/context` 类展示使用。
6. **`ling-self` 下线**
   - `ling-self` 是产品说明而不是任务 playbook；为回答“你是谁”注入长手册会让模型倾倒全部能力。最终决定删除内置技能，不保留精简版，也不把产品手册塞回系统提示。
   - 删除 `.agents/skills/ling-self`、`ling-vscode/resources/skills/ling-self` 与 `sync-skills.mjs` 注册项；同步逻辑清理未本地修改的旧全局托管副本，保留用户手改版本。
   - 自我介绍由稳定核心 `IDENTITY` + `COMMUNICATION_POLICY` 处理：只答所问、默认简短、不主动罗列完整能力；具体产品细节不在上下文中时不要编造，可指向 README/当前工具/不确定说明。
7. **子提示词与工具反馈**
   - 审计并统一 explore、compaction、Plan、`ask_user` 取消反馈、工具错误/后台通知、`ling_comment` 的优先级与简洁表达，只给当前角色必需内容。
   - explore 输出要求简短结论、路径/行号与不确定性；compaction 保留用户原话/决定/待办/文件/验证证据；Plan 保留现有开发计划格式（用户明确约定）。
8. **模型/供应商边界**
   - 不预设模型专用强风格规则；如果后续 DeepSeek/GPT 评测显示需要，再增加可配置、可回退的表达 profile，且不改变工具与行为契约。

### 5.6 测试与验收

- 确定性测试：按 surface/工具可用性断言 section 包含或不包含（无 MCP/Web 不注入对应策略；Orca 无 VS Code 文案）；检查无重复规则；验证优先级、memory/项目指令、超长截断保护核心；验证稳定前缀 hash 在动态上下文变化时的行为；验证 `ling-self` 不再是内置技能、托管旧副本只在未修改时清理、用户手改副本保留。
- 场景评测/人工：DeepSeek 与 GPT 各跑同一组提示（自我介绍、简单解释、编码任务、失败/拒绝、Plan、skills、memory、子代理），观察回答长度、是否先结论、是否啰嗦/编造/重复询问/漏验证；至少在 Orca 新会话验收一次“你是谁/Ling 是什么”和一次普通任务。
- 回归：Python、`ling-cli`、`ling-vscode` 相关测试；改 sidecar/skill 时按既有流程同步产物并记录哈希。
- 文档：README、AGENTS、CHANGELOG、技能清单/清理说明与实际一致；不写入真实 key 或隐私。

### 5.7 风险与限制

- “简洁”可能被模型理解成省略验证或风险，因此规范写明简洁但自包含，并纳入评测。
- 提示词行为变化必须经过模型评测和人工验收，不能只靠单测；DeepSeek 与 GPT 表现可能不同。
- 旧 `resources`/全局托管副本的同步要遵守用户本地修改保护，不能覆盖用户手工修改的技能。
- 若 provider 不支持多条 system/developer 消息，仍使用单消息稳定前缀方案，不假设 Claude/Codex 的多消息结构。

### 5.8 8.5.2 主提示词分层重构（已实现，2027-01-02）

- **分层顺序**：`build_system_prompt` 明确拆为三层，仍以单一 `system_prompt` 输出以兼容现有 provider：
  1. **稳定核心**（与工作区/宿主/工具/skill/memory/模式无关，位于最前）：`identity`、`operating_principles`、`precedence_policy`、`durable_memory_policy`、`communication_policy`、`completion_policy`、`safety_policy`。
  2. **动态上下文**：`environment`（新增 `Surface`，项目指令说明简化）、项目指令（AGENTS/CLAUDE）、memory、skills 索引、`tool_policy`（动态工具名）。
  3. **模式/host/feature 层**：Orca native chat、Plan mode、Subagent、Browser、Computer、Web、MCP、Inline visualization、User-provided context、Asking the user。
- **内容重构**：删除旧 `CORE_RULES` 中的下载/checksum/wheel/proxy/mirror 等历史任务补丁；新增 `OPERATING_PRINCIPLES`（先调查、证据与诚实、最小改动与复用、仓库约定/测试、自主推进、已授权不重复询问、拒绝后调整、steering、压缩后续作、验证与失败披露）与 `PRECEDENCE_POLICY`（安全/权限 > 当前用户指令 > 项目指令 > durable memory > skill 工作流 > 默认风格），并更新 `COMMUNICATION_POLICY` 明确简洁高效、自我介绍只答所问、不营销/不倾倒能力、进展只报关键节点、最终回答简洁但自包含。
- **不变范围**：工具描述、条件策略、子提示词、`ling-self` 仍留给 8.5.3/8.5.4；`IDENTITY` 改为 surface-neutral，宿主只通过动态 `Surface`/host policy 表达。
- **重构后基线**（`prompt_baseline.py`，2027-01-02）：稳定前缀 5,708 字符，在所有 fixture（Orca/VS Code × clean/agents/memory/skills/plan）字节一致，SHA-256 `30cad14fe5d4551a5e7571d829e3bde6c6fe27179128c03e90d3897259abc9b5`；clean Orca 12,572 字符（比重构前 +872），clean VS Code 12,688；AGENTS +125、memory +867、skills Orca +1,706（5 技能）/VS Code +3,098（8 技能）、Plan +1,097；工具描述/参数 JSON/定义 JSON 不变（Orca 4,591 / 6,438 / 12,572）。总字符暂时上升是新增通用行为/简洁表达规则；8.5.3 去重与 8.5.5 预算会继续收敛。
- **验证**：Python 全量 `636 passed, 3 skipped`；新增/更新 `test_ling_agent_prompt.py` 覆盖新分层顺序、稳定前缀（含跨 surface/AGENTS/memory/skills/Plan）、过拟合规则移除、优先级、简洁行为、steering/压缩/授权并保留既有 surface/Plan/computer/inline/browser/Orca 测试。sidecar 重建并同步 `ling-vscode/resources/sidecar/ling-sidecar` 与 `ling-cli/vendor/darwin-arm64/ling-sidecar`（SHA-256 `dc7d0af7833f536bbe1238bf75d0b60f6bd1aa441bdd5bc78c48c20207caf969`）。

### 5.9 8.5.3 工具描述、条件策略与子提示词整理（已实现，2027-01-02）

- **提示词策略去重与条件注入**（`ling/ling_agent/prompt.py`）：
  - `TOOL_POLICY` 只保留通用工具使用原则与探索路由（2,641 → 912 字符），不再重复 memory/web/文件/命令规则；`MCP_POLICY` 改为仅当当前工具名含 `mcp_` 时注入（在线运行时默认有 8 个 MCP 管理工具，因此仍会注入；无 MCP 工具的单测/客户端不再看到 MCP 策略）。
  - 精简并条件化 `SUBAGENT_POLICY`（163）、`BROWSER_POLICY`（507）、`COMPUTER_POLICY`（670）、`WEB_POLICY`/`ORCA_WEB_POLICY`（522/567）、`SKILL_POLICY`（221，标题改为 `## Skill usage`）、`ASK_POLICY`（431）；移除 Orca 下的 “Tasks panel / Run in background on the tool card” 等 VS Code 文案。`MCP_POLICY` 去除过时的“requires approval”表述。
  - 明确 memory 边界：项目约定更新 AGENTS.md/CLAUDE.md 走普通文件工具；`.agents/memory`/`~/.agents/memory` 走 memory tools；全局 memory 目录是 memory 工具在工作区之外的明确例外；`SAFETY_POLICY` 同步该例外。
  - `PLAN_MODE_POLICY` 增加“起草前检查相关文件、不编造路径/行为/需求”，保留既有开发计划格式。
- **工具描述承载点对点规则**：更新 `tools/files.py`（read 截断/文档提取/先读后改、write/edit 精确匹配与最小改动、approval 为 May require）、`tools/commands.py`（neutral task card、background/timeout/描述/非破坏性）、`tools/questions.py`（genuine decision、发现即可得事实不要问、拒绝默认策略与取消反馈）、`tools/skills.py`（匹配技能先 load、路径只读、不削弱优先级）、`tools/subagents.py`（何时委派/不用、自包含 prompt、只读、后台）、`tools/memory.py`（列表去重、frontmatter 自动生成、不得保存 secret、删除确认与用户明确要求）、`tools/web.py`（搜索/抓取触发、untrusted、来源）；`mcp/tools.py` 管理工具移除过时的 approval 声明；`tools/computer.py` 移除与实际行为不符的 takeover approval 文案，改为 control session 表述。
- **子提示词与反馈对齐**：explore 提示词增加证据边界/不确定性/不粘贴原始文件；compaction 摘要指令增加用户指令与已接受纠正优先、steering/最新方向、外部/工具内容不是指令；`wrap_summary` 增加继续原任务/已接受 steering 与编辑前重读；背景任务完成通知加入“any user steering received since”；`ask_user` 取消反馈改为不重复提问/默认/选择替代/阻塞停止；`ling_comment` 增加简洁准确、不重复代码；其余工具反馈（read guard、spill、命令超时、审批拒绝/超时/取消等）已审计，保持简洁明确。
- **基线（`prompt_baseline.py`，2027-01-02）**：重构后稳定前缀 5,876 字符，所有 fixture 一致，SHA-256 `51fd92c1f16a20eff637def78da1cf0bb1f5f6edbf2d27c6d9745531cc18e3c1`；clean Orca 10,458 字符（8.5.2 为 12,572，-2,114；工具描述 6,112、参数 JSON 6,438、定义 JSON 14,093，8.5.2 为 4,591/6,438/12,572，描述 +1,521），clean VS Code 10,162；prompt+tools 定义总字符 Orca 从 25,144 降到 24,551（-593），VS Code 从 26,676 降到 25,671（-1,005）。fixture 增量：AGENTS +125、memory +840、skills Orca +1,457（5 技能）/VS Code +2,849（8 技能 + inline policy）、Plan +1,199；36 个可能工具描述合计 9,259（原 7,940）、定义 JSON 23,075（原 21,756），参数 JSON 不变 11,665。explore 661；compaction summary 2,317 / wrap 835；ling_comment 815/875。
- **验证**：Python 全量 `641 passed, 3 skipped`；`ling-cli` `181 passed`；`prompt_baseline.py` 两次运行字节一致（JSON SHA-256 `3186e62e195e3567b95c44597620b6026358d8647c97f47d83cb3342c6587b43`）；sidecar 重建并同步两份副本，SHA-256 `2e14aefb69cc04d1d7a5ec22a45ed38930f3908d0a726de808f356e649c4ac9b`；未修改 TS 源码（仅运行 `ling-cli` 测试）、未修改 Orca。

### 5.10 8.5.4 `ling-self` 下线与清理（已实现，2027-01-02）

- **决策**：按用户确认，直接下线 `ling-self`，不保留精简版；目标不是让 Ling 一次性介绍全部能力，而是只答所问、默认简短。`IDENTITY`/`COMMUNICATION_POLICY` 已包含该规则，不再需要产品手册技能。
- **仓库清理**：
  - 删除 `.agents/skills/ling-self` 与 `ling-vscode/resources/skills/ling-self`，从 `ling-vscode/scripts/sync-skills.mjs` 移除 `ling-self`。
  - 内置技能现为 7 个：`pdf`、`pptx`、`docx`、`inline-visualization`、`browser-bridge`、`frontend-design`、`computer-use`。
  - 更新 `README.md`、`AGENTS.md`、`ling-vscode/README.md`（移除 self-description 与技能清单中的 `ling-self`，补充移除技能的托管副本清理说明）；将 UI 测试中作为占位名的 `ling-self` 改为 `sample-skill`；保留 `CHANGELOG.md` 历史记录。
  - `prompt_baseline.py` 的 `ling_self` 报告新增 `removed: true`，内置 skills 列表随之变为 7 个。
- **托管副本清理**（`ling/ling_agent/skill_sync.py`）：新增 `SkillSyncResult.removed`；对 manifest 中已不存在于内置源的技能，仅当仍是 `source: ling` 且 tree hash 与 manifest 一致时删除并移除 manifest；用户手改版本（hash 不一致）保留并记录 diagnostic，未标记为用户技能的路径不动。新增单测覆盖“未修改旧托管副本清理”和“本地修改副本保留”。
  - 本机实际同步验证：`removed=['ling-self']`，`inline-visualization` 因本地修改被跳过保留，manifest 已无 `ling-self`，`~/.agents/skills/ling-self` 已移除。
- **基线（`prompt_baseline.py`，2027-01-02）**：skills fixture 可见技能 Orca 4 个（`docx`、`frontend-design`、`pdf`、`pptx`）/VS Code 7 个（另含 `browser-bridge`、`computer-use`、`inline-visualization` + inline policy）；skills Orca 提示词 11,824（8.5.3 为 11,915，-91）、VS Code 12,920（-91）；clean/agents/memory/plan 字符数不变（clean Orca 10,458/VS Code 10,162）；稳定前缀 5,876、hash `51fd92c1f16a20eff637def78da1cf0bb1f5f6edbf2d27c6d9745531cc18e3c1` 不变；快照 JSON SHA-256 `fa6c4c21e9d07110ec892d934355b6eabcbeac1315339f985e793b5284202316`。
- **验证**：Python 全量 `644 passed, 3 skipped`；`ling-cli` `181 passed`；`ling-vscode` 全量测试/typecheck/build 通过（含 reducer、sidecar、91 个 Python RPC 测试）；sidecar 重建并同步两份副本，SHA-256 `58c78923ddc6f454e2f95d73237db5ea4a54b8080eb275ac2a6e07dbc66f3d7c`；未修改 Orca。Orca 新会话人工确认“你是谁/Ling 是什么”不再加载自身说明技能、回答简短一事待用户创建新会话验收。

### 5.11 8.5.5 提示词预算、截断、缓存与诊断（已实现，2027-01-02）

- **Section 预算与优先级**（`ling/ling_agent/prompt.py`）：
  - 移除旧的“超过 `prompt_max_chars` 就从尾部硬切并缩放 component_chars”实现，改为 `PromptSectionInfo` / `PromptDiagnostic` / `PromptAssembly.report()` 的 section 级组装。
  - 稳定核心永远保留（7 个 stable section：identity、operating_principles、precedence_policy、durable_memory_policy、communication_policy、completion_policy、safety_policy）；即使 `prompt_max_chars` 小于稳定核心，也保持核心/安全完整并记录 `core_exceeds_budget` 诊断，不再切掉 Safety/Completion。
  - 单 section 上限：AGENTS/CLAUDE `20,000`、memories `12,000`、skills index `12,000`（沿用 `MAX_PROMPT_SKILL_INDEX_CHARS`）、tool policy `8,000`、MCP policy `4,000`；超限加 `[... truncated]` 标记并记录 `section_truncated`。`format_skills_index` 增加可选统计，技能数省略或描述缩短时记录 `skills_index_truncated`。
  - 全局预算按优先级分配：稳定核心 → 环境/工具/模式/host/feature 策略 → 项目指令 → memory → skills index；剩余预算不足 200 字符时整段丢弃并记录 `section_dropped`，足够时按剩余预算截断并记录 `section_truncated`。最终保持 section 原顺序拼接，component 统计保持 `system_prompt`/`memory_files`/`skills` 口径。
  - 稳定核心去除对可选工具名的硬编码（`write_file`/`edit_file`/`run_command`/`memory_*`），真正做到与工具集/宿主无关，稳定前缀 5,800 字符、所有 fixture 一致，SHA-256 `6f68cef4cffe1a0995093acaebf5619e037f1cd4760ddf03dc6c4e62e78399fb`。
- **Prompt 组成报告与 `/context` 兼容**：
  - `PromptAssembly.report()` 输出 `maxChars`、`totalChars`、`truncated`、`components`、`sections`（name/layer/component/chars/originalChars/truncated）与 `diagnostics`（code/section/message）。
  - `CodingAgent.prompt_report()` 保存最新报告；`session.contextBreakdown` 在原有字段上增量返回 `prompt` 对象；`/context` 的 OMP 文本格式与 category 列表未改，CLI 忽略新增字段，保持 Orca `/context` 兼容。
- **基线（`prompt_baseline.py`，2027-01-02）**：clean Orca 10,382 / VS Code 10,086；agents 10,507 / 10,211；memory 11,222 / 10,926；skills 11,748 / 12,844；plan 11,581 / 11,285；稳定前缀 5,800 字符（hash 同上）；基线 JSON SHA-256 `af7f69332eef7f89b6839c171cfc6a33ab04f7b87e8ee64461f2313ebb65b849`。
- **验证**：Python 全量 `649 passed, 3 skipped`（新增 section 上限/全局优先级/核心超预算保护/技能索引诊断/报告/RPC `contextBreakdown.prompt` 测试）；`ling-cli` 回归通过；`prompt_baseline.py` 两次运行一致；sidecar 重建并同步两份副本，SHA-256 `288710a50c459b448a0b0f621bcc9239addd39d582ce296f4690408221c3e9c5`；未修改 Orca。

### 5.12 8.5.6 提示词评测、文档与验收（已实现，2027-01-02）

- **评测资产**：
  - `ling/ling_eval/prompt_eval.py`：离线 10 个 fixture 场景（`self_intro`、`concise_explanation`、`read_before_edit`、`verification`、`refusal_blocker`、`plan_mode`、`skills`、`memory`、`subagent`、`no_tools`），对 system prompt、工具描述、稳定前缀、条件策略和子提示词做确定性检查；另提供可选 `--live` 轻量 DeepSeek/GPT 场景评测，读取本机 Ling 配置中的 provider/model/key，不打印或写入 key，支持 `--model`、`--scenario`、`--max-tokens`、`--timeout`、`--output`。
  - `ling/tests/test_ling_agent_prompt_evals.py`：校验全部离线场景通过，以及 live 响应启发式（简洁/不倾倒能力/无工具不编造）边界。
- **离线结果**：10/10 场景全部通过（`allPassed: true`）；`no_tools` 确认只列出 `read_file`、不注入可选策略且不出现不可用工具名；`skills` 确认无 `ling-self`；`plan_mode`/`memory`/`subagent`/`refusal_blocker` 均按新契约检查。
- **live 结果（DeepSeek/GPT，2027-01-02）**：
  - `deepseek/deepseek-flash` 4 个场景全部通过：自我介绍 75 字符（无营销词、未倾倒能力）、简洁解释 67 字符（覆盖先读后改/验证）、Plan 315 字符（含开发计划格式与复选框）、无工具场景 185 字符（承认无 `web_search` 且不编造结果）。
  - `sub2api/gpt-5.6-sol` 在 25s/45s 超时（`TimeoutError`）未取得响应，记录为环境/服务超时；未伪造结果，也未因 GPT 未测而添加模型表达 profile。未来可在配置连通后通过 `--live --model ...` 重跑对比。
  - 改前没有保留模型响应基线；提示词基线从 8.5.1 的 clean Orca 11,700 字符收敛到 8.5.5 的 10,382 字符（约 -11.3%），并记录本次 DeepSeek 响应长度作为后续对比基线。
- **文档同步**：更新 `README.md`、`AGENTS.md`、`ling-vscode/README.md`、`ling-vscode/CHANGELOG.md`（Unreleased）、`ling/ling_eval/README.md` 与设计第 5 章；说明 `ling-self` 已下线、提示词分层/预算/报告与评测命令。未修改 Orca。
- **验证**：Python 全量 `649 passed, 3 skipped`；`ling-cli` `181 passed`；`ling-vscode` 全量测试/typecheck/build 通过（见执行记录）；离线 `prompt_eval.py` exit 0；sidecar 沿用 SHA-256 `288710a50c459b448a0b0f621bcc9239addd39d582ce296f4690408221c3e9c5`；Orca 新会话人工行为验收仍待用户执行。

## 6. MCP 设计

**当前范围决策（2027-01-01）：** 本机 Orca 未配置 MCP server（`orca mcp list` 返回空），阶段 4 仅实现 4.3 的 Orca MCP 工具名/卡片映射；4.1/4.2/4.4/4.5 暂缓，待实际使用 Orca host MCP、插件或 Bot 注入工具时再评估。Ling 自有 MCP 配置与工具能力保持现有实现。

### 6.1 配置来源与优先级

建议合并顺序（低 → 高）：

1. 旧平台配置 `Ling/mcp.json`（仅当新规范路径不存在时只读回退，或作为迁移来源）；
2. 全局共享 `~/.agents/mcp.json`；
3. workspace `.agents/mcp.json`（项目级开关/信任策略需明确）；
4. Orca/ACP `session/new` / `session/resume` 传入的 `mcpServers`（会话级，仅内存生效，不写入用户配置文件；同名时优先，确保 Orca bot/会话注入工具可用）。

实现时必须：

- 支持 ACP MCP server 描述中的 stdio（`command`/`args`/`env`）与 HTTP/SSE（`url`/`headers` 等）形式，按 ACP schema 解析；`env`/`headers` 可能是数组或对象形式，需同时兼容并测试；
- 不把 env/headers/API key 写入日志、会话记录或错误文本；
- 会话结束时释放临时 MCP 连接；`resume` 时按请求重新注入服务器；
- 配置冲突/无法启动时给出可读诊断，不能阻塞普通非 MCP 工具。
- workspace `.agents/mcp.json` 可能启动本地命令，需评估安全边界（至少文档说明风险；如沿用现有 workspace 信任/审批机制，应在实现时验证）。

### 6.2 MCP 工具名与 UI

- Ling sidecar 当前工具名形如 `mcp_<server>__<tool>`；Orca 识别 `mcp__<server>__<tool>`（双下划线前缀）用于 MCP 分类/图标/展示。
- 在 Orca surface 映射中，将动态 MCP 工具名转换为 `mcp__<server>__<tool>`，同时保留真实 toolCallId、rawInput、输出与错误；`mcp_*` 管理工具（如列表/安装/启停）不伪装成 MCP server 工具，按通用管理工具展示或映射为清晰标题。
- 已实现（阶段 4.3）：仅在 `surface === "orca"` 时把匹配 `mcp_<server>__<tool>` 的名称映射为 `mcp__<server>__<tool>`（排除已有 `mcp__` 前缀、无完整 `__` 分隔或空 server/tool、含空白的名称）；覆盖普通工具更新和权限请求，`rawInput`、`toolCallId`、输出、错误保持不变；非 Orca surface 保留 Ling 原始名。`mcp_list_servers`/`mcp_add_server` 等 `mcp_*` 管理工具不映射。
- Orca custom ACP 未声明 `mcpServers` capability，`/mcp` 面板不会出现；不尝试伪造面板。可提供 Ling 侧的工具/命令查看 MCP 状态（若与 Orca 命令保留名冲突则避免占用 `/mcp`）。
- 验证 Orca bots 注入的 MCP 工具（如 Orca 会话工具）能通过 `mcpServers` 被 Ling 加载并在工具卡中显示。

### 6.3 MCP resources / prompts / apps 评估（2027-01-02，跳过）

- **实测结论**：Ling 自有 MCP 当前只有两个：`techspec`（HTTP，3 个工具）与 `confluence`（`mcp-atlassian` stdio，20 个工具）。通过 MCP 客户端实测两者的 `initialize` capabilities、`list_tools`、`list_resources`、`list_resource_templates`、`list_prompts`：resources、resource templates、prompts 均为 0；`confluence` 声明 `io.modelcontextprotocol/ui` 扩展能力但未提供 `ui://` resource 或工具 UI `_meta`，实际没有 MCP Apps；`techspec` 无资源/提示内容。
- **决策（2027-01-02 用户确认）**：9.3 跳过实现，不改运行时代码。原因：当前 Ling 自有 MCP 只有 tools 使用场景；MCP prompts 与既有 skills / `.agents/commands` 功能重叠；MCP Apps 在 Orca custom ACP 与 TUI 没有渲染宿主，投入产出不匹配。
- **未来触发条件**：若后续接入的 MCP server 实际提供有价值的 resources 或 prompts，再评估以 Ling 工具（如资源读取）或斜杠命令（命令模板）方式轻量接入；MCP Apps 继续记录为宿主限制，优先把结果降级为文本/工具输出。

## 7. Orca surface 工具映射扩展

在已有 `tool-call.ts` 映射基础上扩展；所有映射只影响 Orca surface，非 Orca 客户端保留 Ling 原始工具名/参数。

| Ling 工具 | Orca surface 名称/字段 | 说明 |
|---|---|---|
| `todo_write` | `TodoWrite`（阶段 7.1 已实现） | `rawInput` 保留 `todos`（`id`/`content`/`status`/可选 `activeForm`）；Orca `normalizeNativeChatTaskList` 识别 `TodoWrite`/`todowrite`，`cancelled` 显示为 skipped，空数组清空列表 |
| `spawn_subagent` | `Task`（阶段 7.3.1 已实现） | `rawInput` 保留 `description`、`prompt`、`subagent_type`（缺省补 `explore`）、后台标记等；完成摘要/失败错误塑造成可读 content 供 Orca subagent 行使用；旧 sidecar 缺参数时从 `detail` 补齐 description/subagent_type |
| `mcp_<server>__<tool>` | `mcp__<server>__<tool>` | 动态 MCP 工具；见 6.2 |
| `load_skill` | `Skill`（阶段 6.1） | `rawInput` 保留 `name`，增加 `description` 作为 Orca 预览；`kind=read`，标题 `Load skill: <name>`；不构造伪造文件 diff |
| `extract_document_text` | `Read`（阶段 6.1） | 复用只读文件语义；`rawInput` 保留 `path`/`page_from`/`page_to`，Orca 显示路径目标；`kind=read`，标题 `Extract text: <basename>`；不伪造 diff |
| `memory_list` / `memory_write` / `memory_delete` | 保留原始名，优化 title/target/description（阶段 5.5/6.1） | `list`/`delete` 缺少可读预览时补充 display `description`，`write` 保留真实 memory `description`；`kind` 分别为 read/edit/delete；不伪装成文件 Edit |
| `ask_user` | Orca surface 映射为 `AskUserQuestion`，其他 surface 保留 `ask_user`（阶段 6.1/7.6.1） | `rawInput` 保留原始 `questions` 并补 display `description`；Orca 以原生 elicitation 问题卡展示，名称映射触发 Orca 按问题文本去重隐藏重复工具行；其他客户端表单与工具名不变 |
| `browser_bridge`、`computer_*` | 保留原始名，友好 title/description（阶段 6.1） | Orca surface 默认隐藏这些工具，映射仍保留并在旧会话/意外出现时给出可读摘要；`kind` 只读操作为 read、其余 other；macOS computer 支持另行评估 |
| `create_plan` / `update_plan` | `CreatePlan` / `UpdatePlan`（阶段 6.1 过渡映射） | 避免直接触发 Orca `update_plan` 的 todoList schema；`rawInput` 保留 `plan` 并增加首行 display `description`；ACP `plan` 更新展示在 7.2 再完善 |
| `web_search` / `web_fetch` | 保留原名（Orca 已识别 web 分类） | 保留 `query`/`url` real rawInput；标题为 `Search: <query>` / `Fetch: <url>`；`kind` 为 search/fetch |
| `run_command` | `run_command`（已实现） | 继续保证 description/command/output/exitCode/background 与实时更新 |

**阶段 6.1 落定（2027-01-01）：** `tool-call.ts` 对剩余工具统一做 Orca surface 名称/title/kind 映射，并在缺少 Orca 可直接预览的参数时仅向工具卡 `rawInput` 增加 display `description`（保留全部真实参数与 `toolCallId`/输出/错误；审批请求仍使用真实参数）。空名称工具保持省略 name，旧 sidecar 缺 `arguments` 时使用 `detail`/`target` 回退，未知工具保持原名与结构化输入；MCP 映射仍按 4.3 处理，不重复映射 `mcp_*` 管理工具。
| 既有 read/list/search/web 工具 | 已完成部分，回归验证 | 新增字段不得破坏已有映射 |

原则：**展示映射不得篡改真实操作参数到审批人看不到的程度**；审批请求仍以真实 rawInput 为准。

## 8. Todo、Plan、子代理、后台与交互

### 8.1 Todo 与 Plan

- `todo_write` 映射到 Orca 任务清单 schema：验证 `content`/`status`/`id` 等字段与 Orca `todowrite` 解析一致；空列表/取消状态有测试。
- 已实现（阶段 7.1）：仅 `surface === "orca"` 时把 `todo_write` 映射为 `TodoWrite`（非 Orca 客户端保留原始名）；`rawInput` 原样保留 `todos`（含 `id`、`content`、`status`、可选 `activeForm`），Orca `normalizeNativeChatTaskList` 按 `todowrite` 解析并把 `cancelled` 显示为 skipped。Ling 工具允许 `todos: []` 清空列表，要求 `id` / `content` 非空且至多一个 `in_progress`；`activeForm` 为可选展示字段。已存在会话的旧 Orca journal 行仍记录为 `todo_write`，无法仅靠 Ling 改写历史记录；新会话或新调用会使用新映射。
- Ling `create_plan`/`update_plan` 仍在 Plan 模式下写入 `.agents/plans` 开发计划 Markdown，文件名 `YYYY-MM-DD-<slug>-development-plan.md`，保留 `status`/`created`/`updated`/`session`/`run` frontmatter；恢复会话时会按前一个计划文件的 `session:` 记录恢复当前计划路径，后续 `update_plan` 复用该文件。
  - 已实现（阶段 7.2）：`ling-cli/src/acp/plan.ts` 把开发计划 Markdown 转为 ACP `PlanEntry[]`（优先复选框任务，`[x]`/`[~]`/`[ ]` 映射 `completed`/`in_progress`/`pending`；无任务时回退二级标题/首行；最多 100 条）。bridge 仅在 Orca surface 于 `create_plan`/`update_plan` 完成时发送标准 `session/update` `sessionUpdate: "plan"`（`entries: [{content, priority, status}]`），失败/运行中不发送，同一 toolCallId 去重、恢复基线历史不重放；解析为空时保留现有 `CreatePlan`/`UpdatePlan` 工具卡作为降级，不误用 Orca `update_plan` 的数组 schema。Orca generic dialect 将该更新渲染为 plan-document 卡片（entries 转为 checklist 行）。

### 8.2 子代理

- **已实现（阶段 7.3.1）**：仅 Orca surface 把 `spawn_subagent` 映射为 `Task`（`kind=other`），title 为 `Subagent: <description>`；`rawInput` 保留真实 `description`/`prompt`/`run_in_background` 等并确保 `subagent_type`（缺省 `explore`，显式自定义类型原样保留）；旧 sidecar 无 `arguments` 时从 `detail` 补出 `description`/`subagent_type`。结果塑形：foreground 完成用 `detail.summary`（回退解析 `output` JSON 的 `summary`）作为 content 文本，失败/取消优先用 error/错误摘要；空摘要不伪造结果；background 启动返回可读的 `Started background subagent (...)` 状态文本。非 Orca surface 保持原始 `spawn_subagent` 名称、参数和 JSON output。
  - 已用 Orca 1.4.329 `genericToolSubagents` 离线验证：运行中输出 `working` + description label，完成输出 `completed` + summary reply，失败输出 `failed` + error，旧参数/空结果降级正常。
  - 限制：背景子代理的工具调用立即返回，因此 Orca 原生 Task tool-call 子代理行会先显示完成；持续进度/后台结果依赖 7.3.2 的 `orca/session/child_update` 与后台任务映射。
- **已实现（阶段 7.3.2 + 7.4，Orca 优先）**：
  - **通知契约**：新增 `ling-cli/src/acp/child-updates.ts` 把 sidecar `subagent.trace`（assistant 文本/thinking、tool_call、tool_result）转换为 Orca `orca/session/child_update` 的 `type: "update"` 帧，工具调用 ID 按 `${childSessionId}:${callId}` 隔离，消息 ID 同样加 child 前缀。
  - **前台 explore 子代理**：仍由 `Task` 工具调用承载运行/完成/失败与结果摘要（Orca `genericToolSubagents`）；bridge 额外把 trace 进度以 `child_update` update 帧挂到同一 childSessionId（`spawn_subagent` 的 toolCallId）；若 trace 早于工具快照到达会先临时排队再按原顺序 flush。Orca 对 tool-call 子代理固定 `stoppable: false`，这是 Orca 限制；Ling 父级取消会经 `SubagentRunner` 的 cancel 转发中断子代理，Ling RPC 也可按 callId 单独取消。
  - **后台 explore 子代理**：`BackgroundTaskManager` 新增 `on_trace`，后台 runner 的 trace 实时转发为 `subagent.trace`（callId=toolCallId）。bridge 为每个后台子代理用 task.id 作为独立 childSessionId：pending/running 发 `{type:"status", state:"running", started:true, label}`，trace 按 toolCallId→task.id 映射后发 update 帧；completed 时若尚未有 assistant trace 文本则先发 summary chunk 再发 `completed`；failed 发 error；cancelled/interrupted 发 `stopped`。Orca 侧打开的子代理为 `stoppable: true`。
  - **停止能力联动**：ACP `sessionCapabilities` 增加 `close: {}` 并处理 `session/close`；`AcpServer` 把关闭请求路由到 bridge `closeChildSession(childId)`，调用 sidecar 新增 `subagent.stop` RPC。sidecar `SessionService.stop_subagent` 优先按 task.id/tool_call_id 停止后台 subagent，否则调用 `CodingAgent.cancel_subagent`→`SubagentRunner.cancel(callId)` 取消前台子代理；bridge 确认后发送 `stopped` 状态。Orca 用户 Stop 关闭 live 子代理、或子代理行 Stop 均走此链路。
  - **能力边界**：`spawn_subagent` 仍只支持只读 `explore` 且继承父会话模型（不扩展自定义模型/类型）；trace 限额保持 `TRACE_OUTPUT_CHARS=4000`、`MAX_TRACE_ENTRIES=200`、后台 `MAX_TRACE_BYTES=64 KiB`（新增截断测试）；默认同步子代理语义不变；后台命令任务仍走既有 `background.updated`/`background.stop`，不在本次 child_update 映射范围。
  - **验证**：用 Orca 1.4.329 `AcpTimelineTranslator` + `GENERIC_ACP_DIALECT` 离线回放 Ling child_update 序列，后台子代理得到 `state:"working", stoppable:true`、trace 工具操作、完成 reply、失败 error、停止 outcome cancelled；前台 Task 子代理 trace update 被接受且保持 `stoppable:false`。真实 `ling acp` 冒烟确认 `sessionCapabilities.close` 与 `session/close` 返回 `{}`。
- `spawn_subagent` 工具卡映射为 Orca `Task`/`Agent` 可识别输入，让 Orca 生成子代理行并展示运行/完成/失败状态。
- 将 sidecar 的 `subagent.trace`、工具调用、完成/错误信息转换为 ACP `orca/session/child_update` 通知：
  - 遵循 Orca generic dialect 的 Report 结构（`rootSessionId`、`childSessionId`、状态/标签/结果等实际字段以 Orca 源码为准）；
  - 至少覆盖运行中、完成、失败与结果摘要；更细的 trace 更新在协议可表达时逐步补齐；
  - 与 `session/close` 结合评估 Orca 停止子代理的能力。
- 评估子代理能力增强（后台 explore、模型/类型、取消/停止、输出上限），区分 Ling 可改和 Orca 展示限制。

### 8.3 后台任务

- **已实现（阶段 7.5.1，Orca 优先）**：
  - **Orca generic ACP 契约核对**：`GENERIC_ACP_DIALECT` 仅提供 `clientCapabilities`、`childSessionStop`、generic 子代理 `notification`/`toolSubagents`，没有 `toolBackgroundTasks`、`toolReceiptRunning`、`backgroundTaskStop`、`reactiveWakeups`、`canOutliveTurn`、`inTurnBackgroundExecute`、`agentTaskKill` 等后台任务 hook。Orca `AcpToolTimeline` 在 `end_turn` 后由 journal 将仍 running 的工具调用结算为 failed，已终态工具调用的迟到更新会被 `item-settled` 丢弃；因此纯改 Ling 无法生成原生 `NativeChatBackgroundTaskBlock`/Tasks 面板行或可停止的后台任务。离线回放 Orca 源码的 `AcpTimelineTranslator` + `GENERIC_ACP_DIALECT` 验证：turn 结束后的 `agent_message_chunk` 会被接受为 thread-scope assistant message，而已结算工具的 `tool_call_update` 不会改变 item。
  - **启动映射**：Orca surface 的后台 `run_command` 启动工具卡仍为 completed（启动调用本身已完成），标题加 `Background: ` 前缀，保留真实 `rawInput`/`rawOutput`（`mode: background`、`taskId`、`logPath`、`status: running`）与 sidecar 可读输出，明确区分“后台启动回执”与任务最终完成。
  - **终态通知**：新增 `ling-cli/src/acp/background-tasks.ts`；bridge 跟踪 `backgroundCommands` 与 `notifiedBackgroundCommands`，消费 `background.updated`、快照 `backgroundTasks` 及 `task-notification` 条目。终端状态（`completed`/`failed`/`cancelled`/`interrupted`）在 Orca surface 发送稳定 `messageId: background-task:<taskId>` 的 `agent_message_chunk`（thread-scoped assistant 消息），包含描述、task id、exit code、错误、输出尾部（上限 4000 字符）和日志路径；同一任务只通知一次；非 Orca surface 保持原行为。
  - **跨轮次与恢复**：通知不依赖活动 prompt，可在轮次结束后到达；恢复时以 `session.open` 快照中的 `task-notification` 条目作为已通知基线，不重放历史；仍在运行的后台命令继续跟踪并在后续终态事件通知；离线期间已终态但无持久通知记录的任务（如 sidecar 崩溃中断）在 `announceSession` 后补发一次终态通知。
  - **能力边界**：后台 explore 子代理已由 7.3.2/7.4 的 `orca/session/child_update` 映射为可停止 child session；普通后台命令在 Orca generic ACP 下没有原生后台任务行与 Stop 按钮，停止仍通过 Ling `background.stop` RPC/其他客户端；命令输出不逐帧流式推送，终态提供日志路径与输出尾部（与 8.1 边界一致）。不伪造不存在的 Orca 能力。
  - 验证：Python RPC 后台任务生命周期测试（running→completed、取消事件、恢复快照 `backgroundTasks`）与既有 manager 测试；`ling-cli` 新增 `acp-background-tasks.test.ts` 及 bridge 测试覆盖启动卡、成功/失败/取消/中断通知、快照/`task-notification` 补偿、恢复基线与活动任务、重复去重、非 Orca 不变；真实 `ling acp` + 真实 sidecar（本地假 OpenAI provider）冒烟收到成功/失败两条终端通知、对应工具卡标题/任务元数据和续跑消息；Orca 源码离线回放确认 thread-scoped assistant 消息被接受。Orca UI 人工验收待重启/新会话后进行。

### 8.4 `ask_user` 与交互

- **已实现（阶段 7.6.1，Orca 优先）**：
  - **Orca 表单映射**：仅 Orca surface 使用增强表单。问题 `title` 直接使用 Ling `question` 文本（不把 `header` 拼入 `description`，保持与 Orca tool-call 问题去重键一致；Orca 卡片以问题文本作为标题，`header` 不单独呈现）；单选用 `oneOf`、多选用 `items.anyOf`，选项保留 `title`/`description`；选项值使用不透明 `o1`/`o2`… 解码，避免与 Orca 自定义答案哨兵 `other` 冲突。每个带选项问题追加 `{const: "other", title: "Other"}` 与可选 `<key>_other` 文本伴生字段，使 Orca generic ACP（`writeIns=false`）也能显示自定义输入框；纯文本问题使用 `type: string` + `minLength: 1` 保证必填非空。请求携带 `toolCallId` 关联当前 `ask_user` 调用。非 Orca surface 的现有 ACP 表单结构与答案解析保持原样。
  - **答案映射**：`answersFromElicitation` 按表单字段解码 `oN` 为原始选项标签、忽略 `other` 哨兵并读取 `<key>_other` 作为 `custom`，同时兼容旧的直接标签/自定义文本输入；多选可同时返回已选标签与自定义文本；纯文本问题映射为 `custom`。
  - **重复工具行**：Orca surface 把 `ask_user` 工具名映射为 `AskUserQuestion`，Orca `isAskUserQuestionTool` 识别后在 transcript 投影中按问题文本键隐藏与问题卡匹配的 tool-call 行；表单标题文本与工具输入问题文本一致，保证去重命中。其他客户端保持 `ask_user` 名称与原有工具记录。
  - **取消与并发**：bridge 为每个待回答问题创建 `AbortController`；`question.resolved`、`cancel()`、`dispose()` 会 abort 挂起的 elicitation 请求，ACP server 通过 `$/cancel_request` 撤回 Orca 问题卡；用户关闭/取消表单仍调用 `question.answer {cancelled: true}`；移除了 `question.resolved` 过早清理 `answeredQuestions` 的竞态，重复快照/事件只发一次表单。问题表单与工具审批通过独立请求并发处理；`ask_user` 本身没有独立超时配置，保持等待直到回答或取消/停止，取消路径已覆盖。
  - 验证：`ling-cli` 新增 4 项 bridge 测试（Orca 表单形状/描述/多选/自定义/自由文本/标签 `other`、重复去重与 sidecar 独立 resolve abort、`cancel()` abort、与工具审批并发）并更新工具名映射断言；Python 新增 RPC 多问题/选项描述/多选/自定义答案 round-trip 测试；真实 `ling acp` + 真实 sidecar（本地假 OpenAI provider）冒烟验证 Orca 表单被接受、模型收到 `Pretty`/`Cover`/`Glossary`/`Keep it short`，以及 `session/cancel` 时 Ling 发送 `$/cancel_request` 撤回挂起表单；用 Orca 源码 `acpFormElicitationPresentation`、`structuredQuestionCard`、`structuredQuestionAnswers`、`createStructuredQuestionProjection` 离线回放确认选项/自定义往返、问题键匹配且匹配的问题卡会隐藏 `AskUserQuestion` 工具行。其他客户端表单测试继续通过。Orca UI 人工验收待重启/新会话后进行。

### 8.5 Plan 模式（2027-01-01 重做，Orca 优先）

- **定位**：Plan 模式产出**开发计划**，不是技术方案；技术方案 skill 暂缓，后续按用户提供的方案样例再设计。Plan 模式独立于审批模式，不新增审批模式，不改变 `manual`/`accept-write`/`auto`。
- **入口与状态**：ACP bridge 通过 `available_commands_update` 暴露内置保留命令 `plan`，Orca 斜杠菜单显示“Enter Plan mode and create a development plan”；`/plan <task>` 开启 Plan 模式并直接发送任务，裸 `/plan` 在关闭时进入、开启时退出（动态描述改为“Exit plan mode”，不提供 `/plan off`）。Plan 状态按会话持久化到 `sessions.plan_mode`（SQLite additive column），`session.setPlanMode` RPC 更新，快照/恢复包含 `planMode`；新建会话默认关闭。
- **Orca 输入框 chip 限制**：只读核对 Orca 1.4.329：`NativeChatComposerPlanChip` 只在会话选项存在 `interactionMode=plan` 时渲染；该选项仅对声明 `interactionModes` 的内置方言生成。custom ACP 在 `custom-acp-launch-spec.ts` 固定使用 `GENERIC_ACP_DIALECT`（无 `interactionModes`），`customAcpAgents` 配置也没有开关，因此纯改 Ling 无法让 `× 规划` 出现；当前用 `/plan` 再次发送切换退出作为 Ling 侧替代，后续如需要可向 Orca 提 custom ACP interactionMode 支持。
- **工具与提示词**：Plan 模式只隐藏普通文件修改工具 `write_file`/`edit_file`，保留 `run_command`、MCP、web、读取/搜索、技能等（不限制访问云端方案）；注入 `create_plan`/`update_plan`，其余默认模式继续隐藏这两个工具。`PLAN_MODE_POLICY` 明确“开发计划而非技术方案”、基于已定技术方案、保存后停止等待反馈；格式模板采用 `1.`/`2.` 章节开头（不用 `0.1`），包含设计事实源/状态引用、复选框任务（`P01`/`F01` 等）、依赖与执行记录。
- **存储**：`PlanStore` 写 `.agents/plans/YYYY-MM-DD-<slug>-development-plan.md`（slug 支持 Unicode），frontmatter 保持 `status: ready`/`created`/`updated`/`session`/`run`，并支持按 session 恢复当前计划路径；`create_plan` 创建新文件，`update_plan` 更新当前文件。
- **验证**：Python 全量 `625 passed, 3 skipped`；ling-cli `145 passed`；真实 `ling acp` + sidecar 冒烟 `/plan` 进入/退出及动态命令描述生效；Orca UI 实机验收待新会话/重启后确认；未修改 Orca。

## 9. 工具输出、审批与工具元数据

### 9.1 实时命令输出

- sidecar 命令执行层把 stdout/stderr 增量暴露为事件/流式 RPC（现有只在结束时提交结果）。
- **已实现（阶段 6.2）**：
  - `ling_agent/events.py` 新增 `ToolOutputDelta(stdout, stderr)` 流式帧，`Session.publish_frame(..., call_id=...)` 写入 `StreamFrameBuffer` 并经 `RpcEventSink.emit_stream_frame` 发出 `{"type":"tool.output","toolCallId":...}`（只带非空 stdout/stderr）；`TimelineProjector` 累积运行中工具的部分 output，终态仍由 `ToolResultCommitted` 完整覆盖。
  - `command_process.py` 的 `CommandOutput.append()` 返回预算内选中文本；`_read_stream`/`start_command_process`/`run_command_process` 接受 `on_output(stream, text)` 回调，输出超出 `max_command_output_chars` 的部分不进入流式事件，终态截断标记保持一致。`create_command_tools(output_sink=...)` 用单一 asyncio 队列/worker 顺序转发 foreground 命令 chunk（background 不建 worker；detach/结束立即停流并 flush 队列），`CodingAgent` 通过当前 Session 发布 `ToolOutputDelta`。
  - ACP bridge 以 `TOOL_OUTPUT_FLUSH_INTERVAL_MS = 80` 节流合并 `tool.output`，部分输出按到达顺序累积并限制为尾部 `MAX_STREAMED_TOOL_OUTPUT_CHARS = 20_000`，发送运行中 `tool_call_update` 的 content（状态保持 running）；终态 snapshot 用完整 output/error/exitCode/rawOutput 覆盖 partial content，清理 timer/partial buffer；`emittedToolCalls.terminal` 与 baseline toolCallId 继续阻止迟到 partial 或旧历史工具覆盖终态。
  - 非 Orca 客户端不消费 `tool.output` 也可以继续使用原有最终 snapshot；TUI 轮询 snapshot 时可通过 projector 看到累计的部分输出。
- 后续边界：二进制/超大输出目前只按字符预算截断（无专门二进制检测）；后台命令流式 UI 仍以任务通知/log 为主，不在本项范围内。

### 9.2 审批卡 diff 预览

- 只读核对 Orca 1.4.329 的 `acpPermissionPresentation` 与 `readNativeChatApprovalChange`：
  - Orca 只有在权限请求的 `toolCall.title` 非空时才绕过 `rawInput` JSON detail；随后从 `content` 中读取 `type: "diff"` 块，用 `boundedPatch` 生成统一 diff，再由 `readNativeChatApprovalChange` 只在「单文件普通编辑」时渲染红绿预览。
  - 解析器拒绝多文件标签、`add/create/write/delete/remove/move/rename` 标签、` -> `、无旧行的整文件 hunk（`@@ -0,0` / `+0,0`）和截断/未知行；`title` 等于 `block.path` 时文件标签留空，卡片标题本身承担文件名。
  - 因此旧 custom ACP 路径无法同时保留 `rawInput` JSON detail 和 diff 预览；需要为可安全表达的编辑设置显式 `title` 并附带 diff 块，同时继续在 ACP 请求里保留真实 `rawInput`。
- **已实现（2027-01-01，仅 `edit_file` Orca surface）**：
  - `permissionToolCallFromApproval` 对 Orca surface 的 `edit_file`：保留 `name: "Edit"` 与真实 `rawInput`（`file_path`/`old_string`/`new_string`，来自 `path`/`old_text`/`new_text`），在 `content` 追加 `{type:"diff", path, oldText, newText}`，并设置 `title: "Edit"`；若 `path` 会命中 Orca 的标签改写/拒绝规则，则改用 `title: path` 让 Orca 省略标签。Orca 最终展示 `Edit` 标题、文件行（basename/目录/增删行数）与红绿 diff 预览，`rawInput` 仍保留在协议请求中供 tool card/其他客户端使用。
  - 仅当编辑可安全完整预览时才启用：`path` 非空且无换行，`old_text`/`new_text` 都非空且不同，两者 UTF-8 字节合计不超过 32 KiB，且不是仅空白/不可见字符变化。不满足时退回原有 `rawInput` JSON detail（无 `title`、无 diff 块），不展示可能误导的半截 diff。首尾换行变化不单独拒绝：模型追加内容时常用 `old_text: "hello"`、`new_text: "hello\n..."` 这类写法，若沿用 Orca Claude 侧对前导/尾随换行的严格限制，会导致正常追加场景无法出现 diff 预览。
  - 非 Orca surface 保持原样：保留 Ling 原始工具名、`rawInput` 与普通标题，不追加 diff 块。
  - `write_file` 暂不启用预览：新文件需要整文件 diff（被 Orca 当前解析器拒绝），覆盖写又缺少审批请求内的旧文件内容；没有伪造旧行，仍展示真实参数。后续再结合侧车能提供的审批上下文或上游 Orca 支持决定。
  - 已验证：用 Orca 1.4.329 的 `boundedPatch`、`fileChangeApprovalDetail`、`readNativeChatApprovalChange` 对 Ling 生成 payload 做离线回放，普通替换、增加行、删除行、多 hunk 与特殊标签路径均得到非空 `NativeChatApprovalChange`；ling-cli `139 passed` 并重建 `dist`。Orca UI 红绿预览人工验收待新会话触发 `edit_file` 后进行。

### 9.3 工具元数据与状态

- 确保所有工具终态更新包含完整 payload 与正确状态，保留 `exitCode`、错误、取消/超时、后台、截断标记等信息。
- **已实现（阶段 6.3）**：
  - sidecar `snapshot_to_ui/_tool_entry` 将 `mode`（foreground/background）、`timedOut`/`cancelled`/`truncated`（仅 true 时输出）、`taskId`/`logPath` 暴露到工具对象顶层，`_tool_detail(run_command)` 同步包含这些标志；`error == output` 时 `details` 行与 detail.error 去重，但顶层 `tool.error` 保留失败语义；后台命令 stdout 预算截断时增加 `[truncated]` 与 `truncated` metadata。
  - TS `TimelineEntry.tool` 增加对应字段；`toolRawOutput` 统一从顶层字段或旧 sidecar 的 `detail` 回退构造 ACP `rawOutput`：数字 `exitCode`（即使无 content 也保留）、`timedOut`/`cancelled`/`truncated`、`mode`、`taskId`、`logPath`、`detail.status`；`toolContent` 继续对相同 output/error 去重，failure/timeout/cancel 状态映射为 `failed`，流式 partial content 在终态被完整结果覆盖。
- 验证超长输出、空输出、失败且 output==error 去重、非零退出码、取消、恢复后历史工具不重复发送等回归场景。

### 9.4 审批超时、撤回与重复卡片

- 现象与根因（2027-01-01 Orca 实测）：编辑审批在 sidecar 等待超过默认 `approval_timeout_seconds = 120` 后超时；旧逻辑在 `finally` 取消 `present_task`，令 `SessionApprovalHandler` 以 `CancelledError` 路径提交 `interrupted` 工具结果，模型误判为可重试错误并再次调用同一工具，产生第二张审批卡。同时 sidecar 已自动拒绝但 ACP bridge 没有撤回已发给 Orca 的 `session/request_permission`，旧卡仍可点击并显示“已允许”，形成“两次同意、两次已允许但首次无效”。
- **已实现（2027-01-01）**：
  - sidecar：`ApprovalManager.wait_with_reason()` 区分 `timed_out`/`cancelled` 与普通拒绝；`create_approval_hook` 把超时/取消原因传给 `SessionApprovalHandler`（可选 `set_cancel_reason`），超时记 `Approval timed out`、显式取消记 `Approval cancelled`，不再写成 `interrupted`；工具结果与 hook 拒绝原因保持一致，避免模型把超时当作瞬时故障自动重试。
  - ACP bridge：为每个进行中的审批保存 `AbortController`；当 snapshot 的 `pendingApprovals` 不再包含该审批（超时、取消或其他端已解决），或 bridge `cancel()`/`dispose()` 时 abort 对应 client 请求；abort 后 `resolveApproval` 直接返回，不发送过期的 `approval.resolve`，避免旧卡响应污染结果。
  - ACP server：`sendClientRequest` 支持 `AbortSignal`；abort 时移除 pending 请求、向客户端发送标准 `$/cancel_request` 通知（`{"requestId": <id>}`）并忽略后续迟到响应。Orca 收到该通知会撤回未回答的审批卡，超时后旧卡不再可点击。
  - 验证：Python `622 passed, 3 skipped`；ling-cli `141 passed`；真实 `ling acp` + fake sidecar 协议冒烟收到 `$/cancel_request` 且 `requestId` 与 `session/request_permission` 的 id 一致、未发送 `approval.resolve`、prompt 正常 `end_turn`。sidecar 已重建并同步，SHA-256 `143494f4ade75a4cd76c47f779ffd732501f63831f96d0af317e4885b5d0da14`。
  - 仍需注意：审批默认超时仍为 120 秒；如需更长等待时间应通过配置调整。Orca UI 中“旧卡撤回/超时提示不重试”的人工验收需在新会话加载新 dist 与新 sidecar 后进行。

### 9.5 审批模型重写（2027-01-01 用户追加）

- 背景：旧审批按 effect 类型耦合出多种规则，且存在 Plan 第四模式，无法满足“文件编辑看 diff、常用命令按仓库白名单放行”的日常习惯；用户决定将其重写为更简单的三模式 + 仓库命令白名单。
- **已实现（2027-01-01）**：
  - 审批模式仅保留 `manual` / `accept-write` / `auto`；`ApprovalMode.PLAN`、Plan 模式提示、Plan 工具过滤与 `plan_mode_denial` 移除（`create_plan` / `update_plan` 暂不暴露，`todo_write` 保留，Plan 工作流后续单独重写）。旧 SQLite 会话里的 `plan` 兼容降级为 `manual`。
  - 只有 `write_file` / `edit_file` 与 `run_command` 走审批。`manual` 下文件编辑询问（Orca `edit_file` 继续带 diff 预览）、命令仅白名单放行否则询问；`accept-write` 下文件编辑（含敏感文件）直接放行，命令与 `manual` 相同；`auto` 对所有工具和操作不做审批。浏览器、computer、MCP、memory、web、文件读取、subagent 等不再请求审批；computer service 的 hard deny（`deny_checker`）仍保留。
  - 命令白名单继续存放在仓库本地、gitignored 的 `.agents/settings.local.json` 的 `permissions.allowCommands`，文件不存在视为空白名单，不预设任何默认免审批命令（`ls` 等 harmless 命令也不再隐式放行）；`auto` 完全绕过审批与白名单。
  - 规则匹配：支持精确规则与前缀规则（`cmd:*`、`cmd *`；按 token 边界匹配），`*` 匹配普通命令；组合命令按 `&&`、`||`、`;`、`|`、`|&`、`&`、换行拆分为子命令，每个子命令都需匹配才放行；无法安全表达的复杂命令（重定向、`$()`、反引号、括号、超过 5 段或解析失败）不套用前缀规则，需精确规则匹配完整命令。危险命令不再特殊排除，用户显式写规则或点击“以后不再问”即可放行。
  - 审批卡“以后不再问”对 `run_command` 始终提供：普通命令按子命令生成独立前缀规则（最多 5 条），复杂命令生成一条精确规则；`SessionService.resolve_approval(remember=true)` 自动写入 JSON。文件审批仍保留“allow all edits this session”（切换 `accept-write`）。destructive/compound/复杂命令均复用同一机制。
  - 三端同步：TUI/CLI `/mode`、Shift+Tab、启动参数、VS Code ModePicker/Shift+Tab/消息校验、ACP `configOptions` 均移除 `plan`，仅暴露 `manual` / `accept-write` / `auto`；Orca 现有 `ask → manual`、`accept-edits → accept-write`、`full-access → auto` 映射与三模式语义完全对齐。
- 验证：Python `620 passed, 3 skipped`（覆盖三模式矩阵、非文件/命令工具不审批、敏感文件 accept-write 直放、无默认命令放行、前缀/组合/复杂命令规则、精确兜底、RPC 规则写入与 allowAlways 元数据、旧 plan 会话降级）；ling-cli `141 passed`；ling-vscode `npm test` 通过（85 个 Python RPC 测试、脚本测试、typecheck 与 extension/webview build）；`ling acp` 假 sidecar 冒烟确认 `session/new.configOptions.mode.options` 仅有 `manual/accept-write/auto`。sidecar 重建并复制一致，SHA-256 `bcaa888e099c741b13a559873d6600255ee14085fdf514dbde0ddf362d7dd639`。
- 未完成/限制：Plan 工作流后续重写；`write_file` 在 Orca 审批卡仍无 diff 预览（已知限制）；Orca 新会话人工验收待进行。

## 10. 会话生命周期与恢复

- **已实现（阶段 8，Orca 优先）**：
  - **Resume 与历史工具基线回归（8.1）**：保留 `session/resume` 链路并固化回归：sidecar 重启后可恢复历史与续聊；恢复基线登记历史工具 ID，首轮及后续快照不把历史工具重发为新的 `tool_call`/`tool_call_update`；提示/元信息按恢复基线去重；缺失/未知 session ID 与不同 workspace 明确失败；恢复后标题、审批模式、Plan 模式、后台任务基线正常。
  - **Portable fork / rewind（8.2）**：只读核对 Orca 源码确认 custom ACP 的 `fork`/`rewind` 使用 `portable` 机制：Orca 复制自己的 journal 行并在首次发送时启动新的 Ling `session/new`，把保留的历史作为独立前置文本块（`NEXT_MESSAGE_OPENING` + `READ_ONLY_LINE`，或 provider handoff 的 `[Conversation context carried over...]` 块）放在用户消息之前；不会调用 Ling 原生 checkpoint，也不会复用旧 Ling session。Ling 侧新增 `ling-cli/src/acp/orca-context.ts` 识别该前置上下文，bridge 在新会话首轮吸收一次自动标题 snapshot，不向 Orca 发送会让克隆/回退聊天改名的 `session_info_update`；`displayText` 仍取最后用户文本块，显式 `/rename` 仍可改名。新会话工具基线天然为空，不会重放历史工具调用。`.agents/plans` 计划文件保留在 workspace，但新 Ling session 不绑定旧计划（`PlanStore` 按 session 隔离，旧计划不被覆盖，新计划另建文件）；`.agents/attachments` 文件保留，catch-up 文本只携带 `[image] path` 等历史路径引用、不重新上传二进制；Plan 模式属于 Ling SQLite 会话状态，Orca portable 新会话默认关闭，需再次 `/plan` 开启。原生 checkpoint fork/rewind 仍不做虚假声明。
  - **ACP 会话管理能力（8.3）**：`initialize.agentCapabilities.sessionCapabilities` 现声明 `resume`、`delete`、`close`、`list`、`fork`。
    - `session/list`：通过一次性 sidecar 调用 `session.list`（按 `cwd`/`workspaceRoot` 过滤），映射为标准 `{sessions: [{sessionId, cwd, title?, updatedAt(ISO)}], nextCursor: null}`；校验 `cursor` 类型；未知/空结果返回空数组。
    - `session/close`：先处理自身 sessionId（取消活动 prompt/压缩并 dispose，不删除 SQLite 历史，之后可重新 `session/resume`）；否则沿用子代理停止路径调用 `closeChildSession`；未知 ID 幂等返回 `{}`。
    - `session/fork`：sidecar 新增 `session.fork` RPC 与 `SQLiteSessionStore.fork_session`，在事务内复制源会话记录和已提交事件到新 sessionId（复制标题/审批模式/Plan 模式/状态，事件分配新的全局唯一 `event_id`，保留 seq/turn/message/call 关系）；拒绝未知会话、workspace 不匹配、活动运行或状态为 `running` 的源会话；`AcpServer` 为 forked session 建立 bridge 并返回 `{sessionId, configOptions, models}`。不复制运行中的后台任务；计划文件仍为 workspace 级资源，fork 会话初始不绑定旧计划；不与 Orca 原生 checkpoint 混同（Orca custom ACP 仍走 portable fork/rewind；AI Vault 的 CLI fork 名单也不含 custom Ling）。
  - **旧历史会话兼容（8.4）**：修复前没有 ACP session ID 映射的旧聊天无法自动关联 Ling SQLite 会话；不做破坏性 SQLite 迁移，不修改旧会话记录。bridge 对 `session/resume` 的 `Unknown session` 返回可操作错误：说明会话可能已删除或属于不支持 ACP resume 的旧聊天，并提示到 Ling 的 VS Code/TUI 历史中打开；原 Ling 客户端仍可读取这些旧会话。
  - 验证：Python/TS 单测与真实 sidecar 冒烟（重启后 resume、历史工具不重发、workspace/未知 ID、list/fork/close 含活动关闭与幂等、fork 后历史与独立源会话、关闭后 resume、portable catch-up 标题抑制与显式 rename、plan/attachment 文件保留）通过；Orca 源码离线核对 portable fork/rewind/catch-up 格式；Orca UI 人工验收待重启/新建会话后进行。

## 11. Orca 侧限制与 Ling 近似对照

| 能力 | 仅改 Ling 的结论 | Ling 侧可行近似 |
|---|---|---|
| Steering inject | Orca generic custom ACP 不支持；bridge 继续 queue/等待 | 保持排队并在消息/状态中清晰反馈；不伪造 |
| `/mcp` 面板 | Orca 仅在 capability 允许时显示 | 提供 Ling 工具/状态命令或文档；不占用冲突命令 |
| Build/Plan 选择器 | `PLAN_MODE_AGENTS`/`interactionModes` 固定，custom ACP 固定 `GENERIC_ACP_DIALECT`，无法渲染 `NativeChatComposerPlanChip`（`× 规划`） | 不保留 Plan 模式或 `/plan`；`create_plan`/`update_plan` 始终可用，代理按用户/项目约定自然写开发计划（2027-01-02 追加） |
| Host `/compact` 与 `compactInstructions` | custom ACP 未声明 host compact | agent-owned `/compact` 命令 + sidecar 压缩（已确认 Orca 会透传） |
| Orca visuals / linked project skills | custom ACP 无 `skillRoots`/profile；`instructionsInWorkspace: true` 使 visuals 不经 instructions 下发 | 已由 Ling CLI/sidecar 桥接 Orca 打包的 `orca-chat-visuals` 与 per-chat scratch（`ORCA_CHAT_SCRATCH_DIR`），支持 `::orca-visual`；其他 Orca packaged/linked project skills 仍不自动加载；不改 Orca（见第 24 节） |
| Prompt suggestions / 自动命名任务 | custom ACP 无 Ling 自己的建议/命名协议通道；Orca 宿主可为 ACP 聊天提供 opt-in fallback 预测（默认关，使用其他已启用预测 agent） | `session_info_update` 提供标题；不实现 Ling 侧建议；用户可在 Orca 开启「为其他智能体建议下一条提示词」 |
| 原生 checkpoint fork/rewind | 依赖 Claude 原生 lane | 使用 Orca portable 机制 + Ling 会话持久化；验证并修复边界 |
| Hooks / plugins / MCP apps | Claude 原生生态能力 | 可选在 `.agents` 中设计 Ling 自己的 hooks/扩展；MCP apps 面板需 Orca 支持 |
| 账号 usage/limit/cost | 仅内置 provider 账号卡/API spend；ACP `usage_update.cost` 被 Orca 忽略；无 custom ACP 配额通道 | 发送真实上下文 token 用量，不伪造成本或账号配额；Ling 侧不实现账号用量展示 |
| 后台任务 UI | Orca generic ACP 无 `toolBackgroundTasks`/`backgroundTaskStop`/`reactiveWakeups` 等 hook，无法渲染原生 Tasks 行与 Stop | 后台子代理走 `orca/session/child_update`（可停止）；后台命令工具卡启动回执 + 终态 thread-scoped assistant 通知（摘要/日志/exit code）；限制已记录，不伪造 Orca 能力 |

## 12. 安全、兼容与性能

- 图片/附件：大小、数量、MIME 和路径校验；不写越界路径；日志不包含图片内容。
- MCP：`env`/`headers`/token 不进入日志、聊天记录或错误提示；配置路径迁移不覆盖用户文件；workspace 级 MCP 自动启动需有明确安全说明/信任策略。
- 命令输出增量：节流、截断、禁止无限缓冲；与现有输出限制一致。
- 共享配置迁移：默认复制不删除；旧路径兼容读取有明确优先级和诊断，避免沉默丢配置。
- 多端兼容：所有新字段对旧 sidecar/旧 ACP 客户端/旧会话数据降级；TUI、VS Code 现有测试保持通过。
- 性能：长历史、频繁工具更新、大图片、MCP 启动和实时输出不能造成明显卡顿；需要基准/回归测试。

## 13. 测试与验收

- Python 单测（sidecar RPC/会话/压缩/MCP/附件/标题/subagent/后台）。
- `ling-cli` TypeScript 单测（ACP 协议字段、命令、图片、usage/title/compaction、tool mapping、session methods、实时更新）。
- `ling-vscode` 全量测试与构建，确保目录/附件/技能迁移不回归。
- 协议级真实 sidecar 冒烟：通过 JSON-RPC 模拟 Orca 调用 `initialize`/`session/new`/`session/resume`/`session/prompt`/`session/delete`，断言实际通知与工具 payload；避免依赖手工 UI 即可验证大部分契约。
- Orca 1.4.329 人工验收仅在用户确认/合适时机执行；记录每项已验证内容与剩余限制（包括既有工具卡 0.4.2 验收）。
- 构建产物：修改 sidecar/CLI 后按既有流程重建 `ling-cli/dist`、`ling-vscode/resources/sidecar/ling-sidecar`、`ling-cli/vendor/darwin-arm64/ling-sidecar`，并记录哈希。

### 13.1 提示词与表达专项（设计第 5 章）

- 提示词组装单测覆盖分层顺序、surface/工具可用性条件注入、优先级、重复规则检查、预算与截断保护、稳定前缀测试。
- `ling-self` 已下线；测试确保其不再是内置技能、旧托管副本仅在未修改时清理、用户手改副本保留。
- 用 DeepSeek/GPT 做轻量场景评测：自我介绍简洁性、普通任务简洁性、先读后改、验证与阻塞、Plan、skills、memory、子代理；记录改前/改后结果。
- Orca 新会话人工验收“你是谁/Ling 是什么”和一次普通任务，确认不啰嗦、不逐条背诵能力。

## 14. 待确认与风险

1. 全局 MCP 配置改为 `~/.agents/mcp.json` 时，现有用户配置迁移/回退的边界与 workspace `.agents/mcp.json` 的信任策略。
2. 共享 `~/.agents/skills` 中 Orca 技能过滤默认值；是否默认加载 `.claude/skills` 需要避免 prompt 膨胀和技能冲突。
3. `supportsVision` 在 Python 模型配置中的真实来源与多供应商模型能力元数据是否完整。
4. Orca 对 `compaction_update`、`plan`、`orca/session/child_update` 的实际视觉表现需用 1.4.329 验证；协议存在不一定等于 UI 完整支持。
5. 审批卡 diff preview 是否能在仅改 Ling 且保留真实 rawInput 的条件下触达。
6. 后台任务/子代理在 generic ACP 下的可选表达通道和限制。
7. 实时输出对性能与现有 tool card 终态锁定逻辑的并发影响。

## 15. 可配置 Hooks（2027-01-02 追加，P2）

- **配置位置**：`<workspace>/.agents/hooks.json`（可随仓库提交）；只有本地显式信任后才执行：`.agents/settings.local.json` 写 `{"hooks":{"enabled":true}}`，或设置 `LING_WORKSPACE_HOOKS=1`。`LING_HOOKS_ENABLED=0` 全局禁用；配置内 `"enabled": false` 禁用该文件。未信任的仓库 hooks 不执行并记录 `untrusted` 诊断，避免 clone 仓库后自动运行任意命令。
- **配置格式**：
  ```json
  {
    "version": 1,
    "enabled": true,
    "default_timeout_seconds": 5,
    "hooks": {
      "session_start": [{"name": "init", "command": "python scripts/init.py"}],
      "user_prompt_submit": [{"command": "..."}],
      "pre_tool_use": [
        {"name": "guard", "matcher": "write_file|edit_file|run_command", "command": "...", "timeout_seconds": 3}
      ],
      "post_tool_use": [{"command": "..."}],
      "stop": [{"command": "..."}],
      "session_end": [{"command": "..."}]
    }
  }
  ```
  事件名大小写/下划线宽松兼容（如 `PreToolUse` 归一化为 `pre_tool_use`）；每事件最多 32 个 hook，命令上限 4,096 字符，单 hook 超时默认 5s、上限 30s；`matcher` 仅对工具事件生效（tool name 正则）。无效配置项逐条记录诊断并跳过，不影响其他 hook/会话。
- **事件、payload 与决策**：每个 hook 通过 stdin 接收 JSON（`event`、`sessionId`、`workspaceRoot`、`cwd`、`hook`、`source` 加事件字段），`run_command_process` 在 workspace cwd 执行并继承脱敏后的子进程环境（不继承模型/embedding API key）。
  - `session_start`（`surface`）/`session_end`（`reason`）：观察型；触发时机为 CodingAgent 创建/恢复 session 与 close。
  - `user_prompt_submit`（`prompt`）：观察型；在用户消息提交、`session.start_run` 前触发。
  - `pre_tool_use`（`toolName`、`toolInput`、`callId`）：可按 JSON `{"decision":"deny","reason":"..."}` 或退出码 2 拒绝（输出去敏/截断后作为工具错误反馈给模型）；其他非零/异常/超时 fail-open 并记录诊断。顺序在 read guard 之后、approval 之前，拒绝不会弹审批。
  - `post_tool_use`（`toolName`、`toolInput`、`callId`、`output`、`isError`）：观察型；在 spill 与 session 结果提交之后运行。
  - `stop`（`message`、`steps`、`stopReason`）：可返回 JSON `{"continue":"..."}` 触发一次续跑（`MAX_STOP_CONTINUATIONS=1`，防循环）；异常/超时忽略。每个事件内多个 hook 按配置声明顺序串行执行。
- **超时、失败隔离、日志脱敏**：每个 hook 经 `run_command_process` 独立超时并终止进程树；超时、取消、非零退出、无效 JSON、配置错误全部隔离，不抛出到 Agent 循环。运行日志写入 gitignored `<workspace>/.agents/hooks.log`（JSONL：timestamp/event/hook/source/status/exitCode/durationMs/detail），不记录原始 stdin/prompt/tool output；错误详情先经 `redact_sensitive_text` 脱敏（环境中的 key/token/secret 值、Bearer、`sk-`/`gh*_`、`api_key=`/`token=`/`password=`、URL 内凭据）并截断。
- **跨入口一致**：实现位于 sidecar `ling_agent/hooks.py` 并接入 `CodingAgent`，TUI、VS Code、ACP/Orca 共用同一 sidecar 生命周期；不需要修改 ACP 协议或 Orca。禁用在 workspace 未信任、配置 `enabled:false`、`LING_WORKSPACE_HOOKS=0`、`LING_HOOKS_ENABLED=0` 均生效。
- **验证**：新增 `ling/tests/test_ling_agent_hooks.py`（7 项）覆盖信任/环境信任/配置禁用/全局禁用、同一事件顺序、超时与失败隔离、日志脱敏、`pre_tool_use` JSON deny/exit 2/matcher、`stop` continue 上限、payload/事件顺序、CodingAgent 全生命周期与拒绝早于审批、SessionService 跨入口未信任/禁用/启用路径。Python 全量 `656 passed, 3 skipped`；`ling-cli` `181 passed`；`ling-vscode` 全量测试/typecheck/build 通过；sidecar 重建并同步两份副本，SHA-256 `26241420a8a15c3388549ee07fee7a7b32a7f6bdd594851b0563c6789c6ac415`；未修改 Orca。

## 16. 自定义命令 / 轻量 prompt 插件（2027-01-02 追加，P2）

- **定位**：自定义命令是显式触发的 prompt 模板，不是 shell 自动化、不是自动选择的 playbook。用户输入 `/name args` 时，把 Markdown 正文展开为一条模型指令；不执行命令/脚本，不改变工具审批、权限或 Plan 约束。
- **发现与优先级**：工作区 `<workspace>/.agents/commands/*.md` 与全局 `~/.agents/commands/*.md`（`LING_GLOBAL_COMMANDS_ROOT` 可覆盖全局根）；只加载目录下平铺的 `.md` 文件，文件名即命令名（小写 kebab-case，≤64 字符）。同名时工作区覆盖全局，命令结果按名称排序；缺失目录静默为空。保留内置/TUI 命令名（如 `help`、`compact`、`rename`、`context`、`plan`、`new`、`history`、`tasks`、`mode`、`effort`、`status`、`quit` 等）不能注册。
- **文件格式与诊断**：frontmatter 支持 `description`（缺省取正文首个非空行，移除 Markdown 标题/列表前缀、折叠空白、上限 240 字符）与 `argument-hint`（折叠空白、上限 120 字符）；正文必填。单文件上限 256 KB，正文读取上限 50,000 字符，超出截断并标记。非法文件名、保留名、空正文、超大、编码/读取错误均跳过并写入诊断，不影响其他命令。
- **参数与展开**：支持 `$ARGUMENTS`、`${ARGUMENTS}`、`$1`、`${1}`（引号分词，语义与技能一致）；无占位符时在展开文本中包含 `User arguments:`（空参数为 `(none)`）。展开文本包含 `The user invoked custom command \`<name>\`.`、可选 `Description:`、`Command instructions:` 与截断标记 `[command body truncated]`。显式 `/name args` 解析优先级为内置命令 > 自定义命令 > 同名技能；被自定义命令遮蔽的同名技能仍可由模型通过 `load_skill` 加载。
- **跨入口实现**：
  - sidecar 新增 `commands.list` / `commands.load` RPC（返回名称、描述、`argumentHint`、诊断；加载返回正文、`command_path`、截断标记与 `argument_hint`）；`CodingAgent.prompt` 在技能展开前加载并展开一次自定义命令，保留原始 `/name args` 作为 `displayText`，TUI 与 VS Code 共用。
  - ACP bridge `refreshAvailableCommands` 同时读取 `commands.list` 与 `skills.list`，自定义命令排在内置命令之后、技能之前；`/name args` 通过 `commands.load` 展开后发送并保留 prepended context；同名技能不进入 `skillNames`。旧 sidecar 没有 `commands` RPC 时记录一次日志并降级为内置命令 + 技能，不打断会话。
  - TUI `/` 菜单加载 `commands.list`，把自定义命令合并到本地命令之后、技能之前；选中或输入后发送原始 `/name args` 给 sidecar 展开；`commands.list` 不可用时仅显示技能。VS Code 不需要额外命令菜单，输入文本直接交给 `session.start`，由 sidecar 统一展开。
- **安全与兼容**：命令文件只作为 prompt 文本读取，不自动运行 shell、不读取命令文件之外的额外内容；保留名、非法文件和同名冲突均有确定性处理；旧 sidecar/缺失目录安全降级；不修改 Orca。
- **验证**：新增 `ling/tests/test_ling_agent_custom_commands.py` 覆盖发现/全局覆盖/frontmatter/占位符/截断/非法文件与环境覆盖；RPC 测试覆盖 `commands.list`/`commands.load`、`session.start` 展开与同名技能冲突；TS `acp-commands`/`acp-bridge` 覆盖优先级/展开/缺失/旧 RPC 降级；TUI 测试覆盖菜单、参数转发与降级；真实 ACP + sidecar 冒烟确认 `available_commands_update` 含自定义命令与 `input.hint`。Python 全量 `661 passed, 3 skipped`；`ling-cli` `188 passed`；`ling-vscode` 92 Python RPC 测试与 typecheck/build 通过；sidecar 重建并复制一致，SHA-256 `4ee40cc06e4bce3fca5fb3938cfad945f9738afa5bf5843d32575a6accdc79e2`。

## 17. Prompt suggestions / 账号用量 / 成本展示边界（2027-01-02，跳过）

- **Prompt suggestions**：Orca 1.4.329 对非 Claude/Codex 的 structured/ACP 聊天有宿主侧建议机制（`structured-prompt-suggestion-controller.ts`），但需同时开启「建议的提示词」与 opt-in `chat.promptSuggestionsForOtherAgents`（默认关闭），由已启用的预测 agent（`claude`/`codex`/`antigravity`/`opencode`/`grok`，默认 auto）额外发快速请求生成；Ling custom ACP 不能作为预测器，也没有 ACP 字段可自行上报建议，因此 Ling 侧不实现。用户需要时在 Orca 设置开启即可。
- **单会话成本**：ACP `UsageUpdate` schema 支持 `cost: {amount, currency}`，但 Orca `acpWindowUsage` 只读取 `used`/`size`，忽略 `cost`；`AgentSessionContextUsage` 也没有成本字段，没有单会话成本 UI。Ling 当前没有模型价格配置或可靠成本数据，不发送伪造 `cost`。
- **账号用量/配额**：Orca 会话内账号卡仅支持 `codex`/`claude`/`antigravity`，API spend 只覆盖固定内置 provider（如 `claude`/`codex`/`opencode-go`/`muse`），没有 custom ACP/Ling 的余额或配额注入通道，无法在 Orca 显示 Ling 的 DeepSeek/Sub2API 账号用量。
- **决策（2027-01-02 用户确认）**：9.4 完全跳过，不实现 `usage_update.cost`、账号 quota 通道或 Ling `/usage` 命令；仅保留上述限制记录。未修改运行时代码、测试与 sidecar；未修改 Orca。

## 18. Steering inject / background wakeup / 原生 checkpoint 边界（2027-01-02，只读核对）

- **背景**：Orca 1.4.329 custom ACP launch spec 固定使用 `GENERIC_ACP_DIALECT`（`custom-acp-launch-spec.ts`），而 generic dialect 只有 `clientCapabilities`、`childSessionStop`、`notification`、`toolSubagents`（`acp-dialect.ts`）；custom ACP 配置 schema 没有 dialect/feature 开关。因此以下能力均无法由 Ling 单方面协商启用。
- **Steering inject**：Orca 已有共享 ACP 扩展 `ACP_EXTENSION_SESSION_STEERING`（`acp-steering-dialect.ts`：`initialize._meta.steering.supported` + `_session/steering` 请求，返回 `injected|promptRequired|failed`），但仅 Copilot/OMP/OpenCode 等 dialect 接入，Antigravity 使用 `promptSteers`。generic dialect 没有 `sessionSteering`/`promptSteers`/`steerCommand`，Ling 即使实现并声明该扩展也不会被读取；Orca 判定 `steering: 'queue'`，不会向 Ling 发送并发 prompt/steering，继续排队到当前轮结束。**上游提案**：让 generic dialect 复用 `ACP_EXTENSION_SESSION_STEERING`（可 live 探测），或允许 custom ACP 配置声明 steering；届时 Ling 再实现 `_session/steering` server 侧与真实注入语义。
- **Background wakeup**：generic dialect 缺少 `reactiveWakeups`、`wakesOnBackgroundExit`、`toolBackgroundTasks`、`backgroundTaskStop`、`canOutliveTurn`、`inTurnBackgroundExecute`、`agentTaskKill` 等 hook；`wakesOnBackgroundExit` 为 `none`，Orca 在 turn 结束后将 running 工具结算，Ling 的后台完成 thread-scoped assistant 通知只显示为消息，不会开启新 turn、渲染原生后台任务行或 Stop 按钮。Ling 现有近似（启动回执 + 终态通知 + sidecar 续跑回复）已实现，不伪造 wake。**上游提案**：为 generic ACP 定义可协商的后台任务/反应式唤醒协议（或标准扩展），再让 bridge 把 sidecar `background.updated`/终态映射为 Orca 可识别事件。
- **原生 checkpoint fork/rewind**：Orca `acp-structured-agent-definitions.ts` 对所有 ACP agent 固定 `rewind: true`、`portableRewind: true`、`fork: 'portable'`（仅特定 transcript import 为 `tip`/`portableFork`），只有 Claude/Codex/Muse 等原生 structured lane 使用 `fork: 'checkpoint'`。ACP `session/fork` 已由 Ling 实现，Orca 在对话复制路径可按声明调用，但 custom ACP 的 fork/rewind UI 仍走 portable 新会话 + catch-up 文本，无 agent 声明可切换原生 checkpoint。**上游提案**：若 Orca 希望 ACP 使用原生 session fork/rewind，需要允许 `sessionCapabilities.fork` 参与 checkpoint 模式，或新增可协商的 checkpoint 能力；Ling 现有 `session/fork` 与 portable 边界可继续复用。
- **验证与决策（2027-01-02 用户确认跳过）**：只读核对 Orca 源码与 1.4.329 安装包（`GENERIC_ACP_DIALECT` 定义、共享 steering 扩展、`reactiveWakeups` gate、ACP capability 定义）；三项均跳过实现，不做不兼容 hack，不修改 Orca 或 Ling 运行时代码，仅保留限制与上游提案。

## 19. macOS computer use / 浏览器桥增强（2027-01-02，跳过）

- **决策（2027-01-02 用户确认）**：9.6 跳过实现。在 Orca 场景下，统一使用 Orca 提供的共享 `orca-cli` / `orca-computer-use` 技能与 CLI；Ling 在 `LING_SURFACE=orca` 下已隐藏自有 `browser_bridge` / `computer_*` 工具及 `browser-bridge` / `computer-use` 技能，因此不需要将 `computer_*` 扩展到 macOS，也不需要继续增强 `browser_bridge`。
- **范围**：VS Code / TUI 保留现有 browser/computer 能力，本轮不新增平台或功能；不修改运行时、测试、sidecar 或 Orca。

## 20. Prompt / 上下文体验增强（2027-01-02，9.7）

- **评估结论**：
  - `@file` 提及是当前最高价值缺口：Orca 仅在 `linksFileMentions` dialect（OpenCode/DSH/Gemini 等）发送 `resource_link`；custom ACP 固定 generic dialect，`@path` 只作为普通文本发送，Ling 此前不会解析。TUI/VS Code 同样没有统一的工作区文件提及解析。
  - 选区/当前文件上下文：VS Code 已发送 `selections`/`activePaths`，Orca prepended context 与已有 `resource_link` 文本保留，TUI 有 `/attach`，无需重复实现。
  - 大文档/PDF 提取：已有 `extract_document_text`（PDF/DOCX/PPTX）及 Orca `Read` 工具卡映射；本轮在提及提示中复用。
  - 图片理解：ACP image capability、vision 校验与 provider 友好错误已具备，保持现状。
  - 代码检索引用：`search_codebase`/`grep` 返回 path/line range 并映射为 Orca search 工具，保持现状。
- **`@file` 实现**：新增 `ling/ling_agent/mentions.py`；sidecar 从原始用户文本（优先 `displayText`，否则 slash 展开前 prompt）解析 `@path` 与 `@"path with spaces"`，去掉行内/围栏代码，忽略邮箱与不存在/越界路径，支持工作区内绝对路径与中英文标点截断，去重后最多 8 个；对存在的文件在用户消息后追加 `Referenced files (read text with read_file; use extract_document_text for PDF/DOCX/PPTX):` 块（相对路径 + 绝对路径），并加入 `active_paths`；不自动内联文件内容，保留 read-before-edit 与上下文预算，由模型用 `read_file`/`extract_document_text` 读取。`displayText` 与会话标题保持原始用户文本。
- **跨入口**：ACP bridge 已把原始用户文本作为 `displayText` 传给 sidecar，TUI 传原始 `displayText`，VS Code 无 `displayText` 时解析展开前 prompt；因此无需修改 ACP/TUI/VS Code 代码，旧 sidecar 无此能力时行为不变。
- **验证**：新增 `test_ling_agent_mentions.py` 与 RPC 测试覆盖解析过滤、引号空格、绝对/相对路径、上限/格式、普通 prompt 与 raw `displayText`、标题不变；Python 全量 `665 passed, 3 skipped`；`ling-cli` `188 passed`；`ling-vscode` 全量测试/typecheck/build 通过；sidecar 重建两份一致 SHA-256 `3f18114e6414d3986280983f15161fe6704201093faad2da7d3552491ede07c8`；未修改 Orca。

## 21. 性能与成本基准（2027-01-02，9.8）

- **基准脚本**：`ling/ling_eval/perf_benchmark.py`（固定、离线、无网络），测量：
  - timeline：400 轮（1600 committed events，1200 items）+ 2000 个 assistant stream delta，分别统计 push 与 snapshot 耗时；
  - prompt：100 个 alwaysApply memory（加 AGENTS.md，输出 27,863 字符）的 `build_system_prompt`、内置技能 `load_skills`、`_create_tools`；
  - MCP 懒启动：缓存 manifest 下 `McpManager.create_tools` 耗时与连接数；
  - 大附件：4 MB 图片 `Workspace.read_image` 读取与 base64 编码。
- **优化 1（长历史/实时输出）**：`TimelineProjector` 增加 `_items_by_id`/`_index_by_id` 映射，`_find`/`_upsert`/append 均 O(1)；`snapshot()` 用 `copy`/`replace` 按 item 类型复制，仅对 tool `arguments`/`details`、approval `request`、background `tasks` 等可变字段深拷贝，assistant `usage` 浅拷贝，保持快照隔离。长历史 push 31.9→11.0 ms（-65%），snapshot 16.8→6.5 ms（-61%）。
- **优化 2（prompt 构建）**：`memory.py` 为已解析 memory 文件增加 `(path, scope, workspace_root)` 缓存项，按 `mtime_ns`+`size` 命中/失效，上限 512；文件改动后自动重新解析。100 memories 的 prompt build 9.53→1.82 ms（-81%），输出字符不变。
- **未改动但已验证**：技能加载 ~0.87 ms、基础工具构建 ~0.026 ms、MCP 缓存 manifest 下 `create_tools` ~0.18 ms 且零连接（保持懒启动）、4 MB 图片读取/base64 ~8.5 ms（4 MB 上限不变）；均无显著退化。
- **边界测试与验证**：新增 timeline 400 条流项后的早期项更新/重复 id 替换测试、snapshot 可变嵌套字段隔离测试，memory 文件修改后的缓存失效测试；Python 全量 `668 passed, 3 skipped`；`ling-cli` `188 passed`；`ling-vscode` 全量测试/typecheck/build 通过；sidecar 重建两份一致 SHA-256 `610432dbfbcd4d7d62aceb3247b391c9e051e7923d4575926dd921b61d603821`；未修改 Orca。

## 22. ACP 协议回放与真实 sidecar 冒烟（2027-01-02，10.1）

- **Fixture replay 测试**：`ling-cli/src/tests/acp-replay.test.ts` + `ling-cli/src/tests/fixtures/acp-session-replay.json`。通过真实 `AcpServer` + 脚本化 sidecar 重放 snapshot、message delta、tool running/completed、usage/title、custom command、compaction update 与 session/delete，断言 ACP 输出的 `available_commands_update`、`session_info_update`、`agent_message_chunk`、`tool_call`/`tool_call_update`、`usage_update`、`compaction_update` 与删除调用。
- **真实 sidecar 冒烟**：`ling/ling_eval/acp_smoke.py` 启动真实 `ling acp` + 内置 sidecar + 本地假 OpenAI-compatible provider（不访问外部网络，不使用真实 key），在临时工作区验证 initialize、session/new、图片 prompt、工具更新、custom command + `@file` 提及、`/compact`、进程重启后的 session/resume 与 session/delete；可重复运行，命令见 `ling/ling_eval/README.md`。
- **验证**：`cd ling-cli && npm test` → `189 passed`；`cd ling && .venv/bin/python -m ling_eval.acp_smoke` → `ACP SMOKE PASSED`（commands/image_prompt/title_usage/tool_updates/custom_command_mention/compaction/resume/delete）。未修改 Orca。

## 23. Orca 1.4.329 人工 UI 验收记录（2027-01-02，10.2）

- **环境**：Orca 1.4.329，Ling 自定义 ACP 聊天（工作区 `geekseek-tong-flow`，DeepSeek Flash High）。
- **通过项**：
  - 工具卡：`read_file`、`TodoWrite`、`Task`、`CreatePlan`、`mcp_list_servers`、`run_command` 均显示并完成；
  - 图片输入：UI 粘贴 PNG 后发送，Ling 收到 `[Image #1]` 并返回 `IMAGE_UI_OK`；
  - 斜杠命令/技能：`/pdf`（`SKILL_OK`）、`/context`（OMP 格式）、`/rename 10.2 验收`、`/plan` 进入/退出、`/compact`；
  - usage/标题：截图底部 token 指标、`/context` 显示 `950000 tokens (2% used)`、标签页与 `agent list` 标题更新；
  - 任务清单/计划：TodoWrite 两项任务完成；Plan 模式 CreatePlan 保存开发计划并返回步骤，随后退出 Plan 并清理测试计划文件；
  - 子代理：`spawn_subagent` 映射 Task 并完成只读探索；
  - 审批展示：`run_command` 弹出 `允许 run_command？` 卡，点击 Allow once 后执行成功；
  - MCP：`mcp_list_servers` 返回 `confluence`、`techspec`。
- **本轮未人工执行的 UI 项**：会话恢复/删除/fork 菜单动作（避免删除/分叉当前用户聊天；10.1 协议冒烟与 8.x 自动化覆盖）；实时输出逐帧视觉（自动化桥接测试覆盖）。无失败项；未修改 Orca。

## 24. Orca 打包可视化 skill 适配（2027-01-02 追加，已实现）

- **问题与源码事实**：Orca 1.4.329 把 `orca-chat-visuals` 放在 `<Orca Resources>/native-chat-visuals/skills/orca-chat-visuals/SKILL.md`（`user-invocable: false`，正文要求把独立 HTML 写入 `ORCA_CHAT_SCRATCH_DIR` 后在回复单独一行输出 `::orca-visual{file="<name>.html" title="..."}`）。Orca 的 custom ACP 启动规格不提供 `skillRoots`，并会剥离 `ORCA_CHAT_SCRATCH_DIR`；但进程仍保留 `ORCA_CLI_COMMAND`、`ORCA_USER_DATA_PATH`、`ORCA_AGENT_SESSION_ID`。Orca 自身按 `sha256(sessionId).hex[:32]` 在 `$ORCA_USER_DATA_PATH/chat-scratch/` 下定位 per-chat scratch，并读取该目录中的 visual 文件。
- **CLI 推导（`ling-cli/src/config.ts`）**：仅 `surface === "orca"` 时，从 `ORCA_CLI_COMMAND`（含 realpath）向上查找 `native-chat-visuals/skills/orca-chat-visuals/SKILL.md`，设置 `LING_ORCA_SKILLS_ROOT`；从 `ORCA_USER_DATA_PATH` + `ORCA_AGENT_SESSION_ID` 计算 `chat-scratch/<sha256前32位>`，创建 0700 目录并设置 `ORCA_CHAT_SCRATCH_DIR`；其余 surface 清除这两个变量，避免 shell 残留。
- **Skill 与提示词**：`skills.py` 的 `load_skills` 增加 `orca_root`（优先级 builtin > Orca packaged > global > workspace），并支持 YAML 纯量多行 description；`skill_available_on_surface` 仅当 Orca surface 且 skill root + scratch 都有效时暴露 `orca-chat-visuals`（非 Orca 隐藏）。`prompt.py` 在该 skill 可见且非 Plan 模式时注入 `## Orca chat visuals` 策略，给出 scratch 绝对路径并重申 `load_skill`、`::orca-visual` 与禁止 `html type="renderer"`，模型无需运行 `printenv`。`inline-visualization` 在 Orca 继续隐藏。
- **写入沙箱与审批**：`Workspace` 新增 `extra_write_roots` 与 `resolve_write`（相对路径保持原沙箱；绝对路径仅允许落在 extra root，symlink 按 resolve 后校验）；`write_file`/`edit_file`、`_previous_content`/`_find_start_line`、`derive_effect`、`read_guard` 均改用 `resolve_write`，`write_text`/`replace_text` 对工作区外路径输出绝对路径。`read_file` 把 skill roots 与 scratch 加入 `extra_read_roots`；scratch 写入不进入工作区 change ledger，仍按当前审批模式（manual 弹 diff/路径审批、accept-write/auto 按原策略）。`orca.py` 仅接受绝对且存在的 scratch 目录，并要求 Orca packaged skill 文件存在才启用。
- **验证**：新增 Python `test_ling_agent_orca_visuals.py` 6 项（多行 frontmatter/加载优先级/技能可用性、scratch 写入与越界/符号链接拒绝、工具/effect、提示词条件注入、CodingAgent 与 SessionService 接线）；`ling-cli/src/tests/config.test.ts` 增加 Orca env 推导与 surface 隔离测试。未修改 Orca；真实 Orca UI 验收需新建 Ling 会话或重启以加载新 sidecar/CLI 进程。

## 25. 移除默认模型步数上限与 Windows CI 修复（2027-01-02 追加，已实现）

- **决策**：用户要求去掉默认的 50 步调用限制。主代理与 explore 子代理默认都不再设置步数上限，运行到模型自然停止或用户取消；仅保留显式高级/eval 入口（`Agent(max_steps=N)`、`HarnessConfig(agent_max_steps=N)` / `LING_MAX_STEPS=N`）。
- **实现**：
  - 核心：`ling_core/agent.py` 的 `max_steps` 改为 `int | None = None`，`None` 时循环无上限；显式正整数仍沿用 `AgentLoopLimitError` 行为。
  - 配置/sidecar：`HarnessConfig.agent_max_steps` 与 `subagent_max_steps` 默认 `None`（仅显式设置时校验 ≥1）；`ling_rpc/sessions.py` 将 `LING_MAX_STEPS` 解析为可选正整数（空/invalid/≤0 → `None`，不再限制上限 100）。
  - CLI：移除 `LingConfig.maxSteps`、`CONFIG_FIELDS.maxSteps`、`serializeConfigRecord` 字段及 `LING_MAX_STEPS` 注入；继续在 `CLEARED_ENV` 清除该环境变量。旧配置残留 `maxSteps` 被忽略。
  - VS Code：从 `LingSettings`/默认设置/规范化/序列化、`SettingsView`/`SettingsInput`、webview Settings 面板、`SidecarClient` env、transport 校验与扩展映射移除 `maxSteps`；`SidecarClient` 仍清除继承的 `LING_MAX_STEPS`。旧记录中的 `maxSteps` 被忽略。
  - 本地配置：清理 `~/.config/ling-agent/config.json` 中遗留的 `maxSteps: 50`。
- **Windows CI 修复**（同批次提交 `d63d673` 触发的 Linux/macOS 通过、Windows 3 项失败）：
  - `command_process.py` 的 PowerShell 包装在命令后传播 `$LASTEXITCODE`，使原生命令及 hook `exit 2` 退出码可靠返回；
  - 测试补齐 Windows `USERPROFILE` 隔离、路径 `.resolve()`/`.as_posix()` 跨平台比较、Windows 跳过 POSIX `0600` mode 断言。
- **验证**：新增 `test_agent_has_no_default_step_limit`（55 步后完成）、`test_harness_config_has_no_default_step_limit`；Python 全量 `676 passed, 3 skipped`；`ling-cli` `190 passed`；`ling-vscode` `Ran 94 tests OK` + typecheck/extension/webview build 通过；`ACP SMOKE PASSED`；sidecar 重建一致 SHA-256 `7e66fa7fce5d23d445651660fbeb7696a0b42106916be480e586dcad9c504c85`；`ling-cli/dist/config.js` SHA-256 `1a4164c4388c8a00f26416a345cc65b775d31f3f090a84459265de222fdfcf86`。未修改 Orca。

## 26. 预审批拒绝工具时间线收口（2027-01-02 追加，已实现）

- **问题**：`Session._pre_tool_hook` 在工具执行前已经提交 `ToolExecutionStarted`，但被 `read_guard`、工作区 `pre_tool_use` hook 或审批拒绝时，`ling_core.Agent._execute_tool` 直接返回错误 `ToolResultMessage` 且不触发 `PostToolUse`；`Session` 依赖 `PostToolUse` 提交 `ToolResultCommitted`，导致 timeline 中该工具永久停留在 `running`，Orca 工具卡显示「正在编辑 …」而不是失败态（如未先读文件的 `edit_file` 被 read guard 拒绝）。
- **实现**：`PostToolUse` 增加 `blocked: bool = False`；`Agent._execute_tool` 在 PreToolUse 拒绝或 PreToolUse hook 异常时向 hook registry 发送 `PostToolUse(blocked=True, is_error=True, output=错误文案)`，并忽略 post hook 对 blocked 输出的改写。`Session._post_tool_hook` 借助新增 `_tool_result_ids` 去重：审批拒绝/中断已由 `SessionApprovalHandler` 提交结果时不再重复提交，未提交过（read guard / 配置 pre hook）则补交失败 `ToolResultCommitted`。`create_spill_hook` 与 `ConfiguredHooks.post_tool_use` 跳过 blocked 事件，保持既有 post hook 语义；`Session` 在 run 开始/结束时清空结果 id 集合。
- **验证**：`ling_core` 测试确认 blocked PostToolUse 不改写拒绝错误；`CodingAgent` 集成测试确认未读文件 `edit_file` 被拒绝后 timeline 工具状态为 `failed` 且只提交一条 `ToolResultCommitted`；Python 全量 `676 passed, 3 skipped`；sidecar 重建一致 SHA-256 `e0885da34595f80e5fa899b7841bcb5f90630f6908e98a2df0c9c817fb320602`；未修改 Orca。

## 27. 移除 Plan 模式与 `/plan`（2027-01-02 追加，已实现）

- **决策**：用户实测认为独立 Plan 模式没有必要，代理已经了解其开发计划风格，不需要输入 `/plan` 才能规划。取消 Plan 模式及 `/plan` 入口，让代理在普通会话中按需使用 `create_plan`/`update_plan`（或普通文件工具）写开发计划。
- **实现**：
  - 提示词/代理：删除 `PLAN_MODE_POLICY`、`build_system_prompt` 的 `plan_mode` 参数及 `## Plan mode` 段落；`CodingAgent` 不再过滤 `write_file`/`edit_file`，也不再隐藏 `create_plan`/`update_plan`，计划工具与文件编辑工具始终同时可用；`create_plan`/`update_plan` 描述改为普通“用户要求写计划时保存/修订”的语义；Orca visuals 策略不再受 Plan 模式限制。
  - 会话/存储/RPC：删除 `SessionRecord.plan_mode`、`Session.set_plan_mode`、`SessionService._plan_mode`/`set_plan_mode`、`session.setPlanMode` RPC 及所有 snapshot/queued prompt/history 的 `planMode` 字段；旧数据库残留列忽略，新库不再创建该列。保留 `PlanStore`、`create_plan`/`update_plan` 工具、VS Code 计划文件 CodeLens 与 Orca 计划文档卡片更新。
  - ACP/CLI：删除内置 `/plan` 命令、`isPlanCommandName`、`planMode` 状态/恢复/处理与 `session.setPlanMode` 调用；`/plan` 输入不再被识别为内置命令（会作为普通 prompt 处理）。旧 sidecar 的 `planMode` 快照字段被忽略。
  - Eval/文档：移除 prompt baseline/eval 的 `plan_mode` fixture/场景，更新 README、AGENTS、ling-cli/ling-vscode README 与 CHANGELOG。
- **验证**：Python 全量 `675 passed, 3 skipped`；`ling-cli` `187 passed`；`ling-vscode` typecheck/extension/webview build 与 sidecar 测试通过；`prompt_eval` 离线全通过；`ACP SMOKE PASSED`；sidecar 重建一致 SHA-256 `43a04c6b01b1e3125bd51b25f8f078fb41fd5c36f4fd5fd1636cd83be8fcb6df`；未修改 Orca。
