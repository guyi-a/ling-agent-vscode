# Ling 在 Orca 中对齐并超越 Claude Code 开发计划

> 对应设计文档：
> [`2027-01-01-ling-orca-claude-parity-technical-design.md`](2027-01-01-ling-orca-claude-parity-technical-design.md)。
>
> 调研事实源：
> [`2027-01-01-ling-orca-claude-code-parity-research.md`](2027-01-01-ling-orca-claude-code-parity-research.md)。
>
> 约束：**只修改 `/Users/guyi/ling-agent-vscode`，不修改 Orca。** 所有任务完成后必须更新对应任务状态和“完成结果”，并在执行记录中补充验证命令、测试统计和人工验收结果。涉及 Orca UI 的验收项在用户确认/重启 Orca 后执行，协议级测试不能替代或伪称已经完成 UI 验收。
>
> 基线：当前工作区已有未提交的 `session/resume`、工具卡片对齐改动和调研/设计文档；本计划在其上增量推进，不重复实现已完成项。

## 使用说明

- 按单元顺序推进；每个任务可独立实现和验证。用户未指定单元时，建议从 `1.1` 开始逐项完成，完成一项后再进入下一项。
- 优先级：`P0` 为对齐 Claude Code 的主要体验差距；`P1` 为明显增强或需要设计取舍；`P2` 为 Claude 专属生态能力、Ling 超越项或低优先级完善。
- 标有 **Orca 限制** 的任务只做 Ling 侧可行部分，并在完成结果中记录无法达到的部分；不得通过伪造协议字段或修改 Orca 绕过限制。
- 每完成一个任务：勾选复选框；在其下方另起不缩进段落写 `**完成结果：**`；将详细命令、测试统计、构建产物哈希写入“执行记录”。

## 阶段 1：共享目录、配置与旧兼容收口

### 1.1 `.ling` 兼容尾巴清理与只读兼容策略（P0）

- [x] `1.1.1` 盘点 `workspace.py`、`changes.py`、`attachments.py`、`ling-vscode` attachments store、`.vscodeignore`、测试和文档中所有 `.ling` 路径；确定“不再写入旧路径，必要时只读兼容/提示迁移”的规则并写入设计文档。

**完成结果：** 已盘点全部引用并写入设计文档 3.4。规则：`Workspace.resolve` 与 `changes.normalize_change_path` 不再把 `.ling` 重写到 `.agents`；Ling 运行时不再写入 `.ling`；仅旧会话附件元数据在 `UserAttachment` 与 VS Code `resolveAttachmentFile` 中保留只读归一化到 `.agents/attachments/`；`.ling-skills.json` manifest 仍位于 `~/.agents/skills` 内。

**验证：** 盘点清单、处理结论与设计 3.4 一致；未改动任何用户已有数据。

- [x] `1.1.2` 清理运行时代码与测试中的 `.ling` 写路径/过期兼容逻辑，保留必要的只读迁移提示；同步更新 `.vscodeignore` 和相关文档。

**完成结果：** 已移除 `workspace.py`/`changes.py` 的 `.ling` 重定向和 `.vscodeignore` 的 `.ling/**`；保留并注释附件元数据只读兼容；更新 `test_ling_agent_workspace.py`、`test_ling_agent_changes.py`、`test_ling_agent_attachments.py`、`test-attachments.ts`、AGENTS.md、README.md、ling-vscode/README.md。

**验证：** 新增/更新测试断言 `.ling` 不再被重定向；Python、`ling-cli`、`ling-vscode` 全量测试通过。

### 1.2 全局 memory 统一到 `~/.agents/memory`（P0）

- [x] `1.2.1` 将 `memory.py` 的默认全局 memory 目录改为 `~/.agents/memory`（各平台一致），保留 `LING_GLOBAL_MEMORY_ROOT` 覆盖；实现从旧平台目录到新目录的非破坏性首次迁移（复制不删除，失败可诊断），并保证新目录存在时优先使用新目录。

**完成结果：** `default_global_memory_root()` 改为 `~/.agents/memory`（env 覆盖优先）；新增 `legacy_global_memory_roots()`、`migrate_legacy_global_memory_root()`，通过临时目录复制后 `os.replace` 完成首次迁移，保留旧目录，目标已存在时直接使用新目录；复制失败返回诊断且不影响当前加载；`inspect_memories` 与 `MemoryStore` 触发迁移并透传诊断。

**验证：** 新增默认路径、成功迁移、新目录优先、迁移失败诊断测试；`test_ling_agent_memory.py` 与 `test_ling_agent_paths.py` 通过；旧目录保留且新目录不存在时迁移后内容可被加载。

- [x] `1.2.2` 更新 memory 相关提示词、工具行为、文档和路径测试，确认 workspace `.agents/memory` 与 global 新路径的加载顺序和提示注入不变。

**完成结果：** 更新 `prompt.py` 的 memory 路径说明、VS Code `memoryRoot()`、AGENTS/README/ling-vscode README/LING_TUI_DESIGN 文档；workspace 覆盖 global 的顺序和提示注入保持不变。

**验证：** memory/prompt/RPC 测试与 Python 全量 `565 passed, 3 skipped` 通过；文档路径与实现一致。

### 1.3 Skills 全局目录与 manifest 收口（P0）

- [x] `1.3.1` 核对 `/Users/guyi/.agents/skills` 与 Ling 内置技能镜像逻辑；确认 `.ling-skills.json` manifest 的保留/迁移策略，确保 `.agents/skills` 是唯一技能事实源，同时不覆盖用户修改的技能目录。

**完成结果：** 已核对本机 `~/.agents/skills`（8 个 `source: ling` 托管镜像 + 6 个共享非 Ling 技能）；确认全局目录已是 `.agents/skills`，`.ling-skills.json` manifest 保留在 `~/.agents/skills` 内用于兼容已有同步哈希，不覆盖用户未标记技能或本地修改；同步注释、测试和文档。

**验证：** `test_ling_agent_skill_sync.py` 覆盖 manifest 名称/路径、只安装托管技能、用户副本保护、本地修改保护与更新逻辑；全量 Python 通过。

### 1.4 MCP 配置路径统一与迁移（P0）

- [x] `1.4.1` 扩展 `paths.py`/`mcp/config.py`：规范位置支持全局 `~/.agents/mcp.json` 与 workspace `.agents/mcp.json`；保留 `LING_MCP_CONFIG` 最高优先级；实现旧 `Ling/mcp.json` 的只读回退/非破坏性迁移和诊断提示。

**完成结果：** `default_mcp_config_path()` 改为 `~/.agents/mcp.json`，新增 `legacy_mcp_config_path()`/`workspace_mcp_config_path()`；`load_effective_mcp_config()` 与 `McpConfigStore` 支持未设置覆盖时将旧平台配置以 0600 权限原子复制到规范路径并保留旧文件，规范文件已存在时优先，复制失败只读回退并写入迁移 issue，写入/ensure_file 也先迁移；VS Code 默认配置路径同步。`LING_MCP_CONFIG` 仍为最高优先级且覆盖时不触发旧路径迁移。

**验证：** `test_ling_agent_mcp.py` 16 passed（新增迁移成功/新文件优先/失败回退/ensure_file 迁移等）；`test_ling_agent_paths.py` 通过；非法 JSON、缺失文件、环境覆盖既有测试通过。

- [x] `1.4.2` 明确 workspace `.agents/mcp.json` 的读取/信任边界和冲突合并语义（与默认全局配置、后续 ACP session 注入的优先级），并补充测试。

**完成结果：** workspace `.agents/mcp.json` 默认不加载；需本地 `.agents/settings.local.json` 写入 `{"mcp":{"workspaceConfig":true}}` 或 `LING_WORKSPACE_MCP=1` 启用（`0/false/no/off` 强制关闭）。加载优先级为 旧平台/全局 → workspace；同名 workspace 覆盖全局（支持 `enabled:false` 禁用全局项）；后续阶段 4 的 ACP session 注入预留最高优先级。workspace 配置错误以 `Workspace MCP config:` 前缀报告且不影响全局 server；workspace 定义的 server 对 `mcp_add_server`/`mcp_set_enabled`/`mcp_remove_server` 只读并返回明确错误；RPC `mcp.status` 返回 `workspaceConfigPath`。

**验证：** 新增 workspace 默认忽略、本地/env 信任、同名覆盖、禁用覆盖、配置错误隔离、manager 拒绝修改 workspace server 测试；全部通过；设计文档 3.4 已记录。

### 1.5 共享全局技能的可见性策略（P1）

- [x] `1.5.1` 核对当前 `~/.agents/skills` 中包含 Orca/其他 agent 的技能；设计并实现可配置的加载范围（如 allowlist/denylist/命名空间/默认过滤非 Ling 技能），避免无关技能进入 Ling prompt 或误触发；记录默认策略的依据。

**完成结果：** 核对发现 6 个非 Ling 共享技能（`code-review`、`modern-web-guidance`、`orca-cli`、`orca-computer-use`、`orchestration`、`run-ci-test-submit`）。默认保留共享加载，避免静默隐藏用户放在共享 `.agents` 中的技能（如 `run-ci-test-submit`/`code-review`）；新增 `LING_GLOBAL_SKILLS_ALLOW` 与 `LING_GLOBAL_SKILLS_DENY`（逗号/分号/换行分隔，支持 `*`/`?` 等 `fnmatch` 匹配），allow 非空先限定、deny 最终排除，仅作用于全局来源；VS Code 技能列表应用相同规则；设计文档记录默认依据。

**验证：** 新增 allow/deny/通配符/workspace 不受过滤测试通过；技能列表与 prompt 使用同一 `load_skills` 结果，避免无提示注入无关全局技能。

### 1.6 可选 `.claude/skills` 兼容（P1）

- [x] `1.6.1` 设计并实现显式开关的 `.claude/skills` 读取兼容（workspace/全局，按需启用，默认不影响现有 `.agents/skills` 行为），并补充迁移/文档说明。

**完成结果：** 新增 `LING_CLAUDE_SKILLS` 开关（默认关闭）；启用后加载全局 `~/.claude/skills` 与 workspace `<workspace>/.claude/skills`；优先级 builtin > 全局 `.agents/skills` > 全局 `.claude/skills` > 工作区 `.agents/skills` > 工作区 `.claude/skills`；`SkillLoadResult.roots` 包含启用来源供 `read_file` 读取技能引用，VS Code skillStatuses 同步显示；未启用时不影响现有技能集合。文档已说明迁移与启用方式。

**验证：** 新增默认关闭、显式/include 参数启用、同名优先级、根路径暴露测试通过；全量 Python 与 VS Code typecheck/testing 通过。

### 1.7 指令来源与 Orca managed block（P1）

- [x] `1.7.1` 评估并实现 `CLAUDE.md` 兼容读取或迁移提示，明确与 `AGENTS.md` 的优先级/去重/冲突规则；确保 Orca 写入 `AGENTS.md` 的 managed block 不被破坏或重复注入。

**完成结果：** 规则确定为 `AGENTS.md` 优先，仅当工作区不存在 `AGENTS.md` 时回退读取 `CLAUDE.md`，两者不同时合并；`prompt.py` 更新环境说明与 memory 冲突顺序，只读 `AGENTS.md` 且不修改/重排 Orca managed block；文档补充规则。

**验证：** 新增仅 AGENTS、仅 CLAUDE、两者同时存在（AGENTS 胜出且不重复注入）、Orca managed block 原样保留测试；全量测试通过。

## 阶段 2：ACP 图片输入与附件

### 2.1 ACP 图片输入主链路（P0）

- [x] `2.1.1` 在 ACP `initialize` 声明 `promptCapabilities.image = true`；bridge 解析 `session/prompt` 中的 image content block（base64、mimeType），校验数量/大小/MIME，安全写入 `.agents/attachments` 受控目录，并把附件路径以 sidecar `attachments` 参数传入当前会话。

**完成结果：** `ling-cli/src/acp/protocol.ts` 新增 `ACP_PROMPT_CAPABILITIES`（`image: true`），`initialize` 返回该能力；`parsePromptContent` 解析文本与 image block；新增 `attachments.ts` 在写盘前统一校验每消息最多 4 张、每张最多 4 MB、PNG/JPEG/WebP/GIF/BMP（`image/jpg` 归一化为 `image/jpeg`）、严格 base64/非空/解码字节数，并校验目标目录位于 workspace 内；文件名按内容哈希生成 `orca-<sha256 前 16 位>.<ext>`，写入 `.agents/attachments/`（`wx` + `0600`，同内容复用已有文件）。bridge 通过 sidecar `session.start` 的 `attachments` 仅传相对路径/名称/MIME/`kind: "image"`；sidecar 用 `Workspace.read_image` 读取并构造 `ImageContent`，支持纯图片 prompt。非 ACP 客户端行为不变。

**验证：** `acp-images.test.ts` 覆盖能力、解析、合法/超限/非法 MIME/base64、多图顺序、与文本共存、文件名防穿越/复用；Python `test_rpc_session_start_with_image_attachment` 覆盖附件读取、纯图片与非法参数；真实 `ling acp` + 真实 sidecar（本地假 provider）冒烟确认图片被 sidecar 读出并作为 `data:image/png;base64,...` 发给模型。

- [x] `2.1.2` 为 ACP 图片附件补充大小上限、失败清理、会话残留处理与日志脱敏；确认不会把图片二进制写入会话记录/日志。

**完成结果：** 校验在写入前完成；写文件失败或 `session.start` 失败时只清理本次新建的图片文件，并尝试移除变空的 `.agents/attachments` 目录；同内容复用避免重复图片无限落盘；错误文本只含位置/原因，不回显 base64；失败快照通过 `agent_message_chunk` 输出错误后再 `refusal`。Python `storage._serialize_event` 对 `UserMessageCommitted` 剥离 `ImageContent` block（只保留附件元数据）；`CodingAgent.resume` 按 committed event 的相对路径重新水合图片（纯图片可用、缺失文件在文本中标注、旧数据中的图片 block 仍可读）。会话删除按现有用户附件策略保留附件文件，不删除历史图片。

**验证：** 失败清理/写入失败测试覆盖新文件与空目录清理；会话库字节扫描无 PNG 原始字节/base64；`test_coding_agent_resume_rehydrates_prompt_images` 验证恢复后模型上下文重新拿到图片；真实 ACP 冒烟确认 session 存储无图片数据、非法 base64 错误不回显载荷。

### 2.2 Vision 能力与模型切换（P0）

- [x] `2.2.1` 将模型 `supportsVision` 能力沿配置/模型解析链路传到 sidecar/ACP 校验层；模型不支持 vision 时返回清晰错误或明确降级提示，不静默丢图；切换模型后按新模型能力重新判断。

**完成结果：** TS `ProviderModelConfig.supportsVision` 经 `ModelSelection` 传到 ACP bridge，并在 `buildSidecarEnv` 映射为 `LING_SUPPORTS_VISION`（`1`/`0`，未配置时清除）；VS Code `SidecarSettings` 同步传递；Python `Model.supports_vision: bool | None` 由 `resolve_model_spec`/环境解析。`session.setModel` 接受可选布尔/`null` 并更新模型能力。`false` 时 ACP bridge 与 sidecar `CodingAgent.prompt` 均在调用模型前拒绝并返回明确提示；`true` 允许；`null`/未知时允许尝试，provider 的图像相关错误经 `friendly_provider_error` 映射为可操作提示。切换模型后重新判断，不沿用旧状态。

**验证：** `ling-cli` 配置/ACP 测试覆盖能力透传、env 设置/清除、支持/不支持/未知与模型切换；Python provider/session/agent 测试覆盖环境变量、`session.setModel` 校验与非法值 `-32602`、非 vision 模型拒绝；`ling-vscode` sidecar env 测试覆盖 set/clear/false；真实 ACP 冒烟验证从 vision 模型切换到 `supportsVision=false` 后图片 prompt 在 provider 调用前被拒绝。

### 2.3 其他文件/附件上下文兼容（P1）

- [x] `2.3.1` 核对 Orca 1.4.329 在图片 capability 开启后可能发送的图片/文件/资源 block 与回退文本形式；补齐不支持 block 的透传/提示，并验证已有图片路径文本仍可用。

**完成结果：** 按已核对的 Orca 1.4.329 generic ACP 行为保留图片路径/`image-ref` 文本回退兼容（文本原样进入 prompt）；`parsePromptContent` 补全 `resource_link`（`file:` URI 转本地路径）、嵌入式 `resource`（文本内容转文本、图片 blob 转图片）、`audio` 与未知 block 的安全提示；缺少 `data`/`mimeType` 的非法 image block 提供占位提示而不抛出未捕获异常，也不打印原始载荷；`promptText()` 文本调用方保持兼容。

**验证：** `acp-images.test.ts` 覆盖 `image`、文本、`resource_link`、嵌入式文本/图片 `resource`、`audio`、未知 block、非法 image block 不抛异常；既有文本 prompt 与附件测试全部通过。

## 阶段 3：ACP 上下文、标题、压缩与命令

### 3.1 Sidecar 上下文用量接口（P0）

- [x] `3.1.1` 为 sidecar 增加上下文窗口/已用 token/压缩状态的查询或事件接口，来源包括模型上下文窗口配置、assistant `Usage` 和压缩记录/估算；模型切换后更新窗口大小。

**完成结果：** 新增 RPC `session.contextUsage`（`JsonRpcServer` 分发 + `SessionService.context_usage`），支持活动 agent 会话与 `session.open` 的持久化恢复会话；无会话时返回配置窗口/0 用量/无压缩。返回字段包括 `contextWindowTokens`、`usedTokens`、`usedTokensSource`（`assistant_usage`/`estimate`）、`usedTokensEstimated`、`thresholdTokens` 与 `compaction`（`active`、`state`、`compactionId`、`replacedCount`、`estimatedBeforeTokens`、`summaryTokens`）。新增 `ling_agent/context_usage.py` 与 `compaction.estimate_usage`，复用消息行与活动压缩范围计算；`CodingAgent.context_usage` 读取当前模型配置与活跃压缩（`session.setModel` 更新窗口后立即反映）。所有数值在 `ContextUsage`/`ContextCompactionUsage` 构造时校验为非负 `int`（拒绝 `bool`/负数）。

**验证：** 新增 `test_ling_agent_context_usage.py` 覆盖空会话窗口、assistant usage、usage 锚点后尾部估算、无 usage 回退估算、压缩后 `usedTokens` 回落与压缩状态字段、压缩后新 usage 锚点、字段 `to_dict` 与非负整数校验；`test_ling_rpc_sessions.py` 覆盖 RPC 查询、模型切换窗口更新、估算回退、真实自动压缩后的数值以及关闭后重新 `session.open` 恢复一致；Python 全量通过。

### 3.2 ACP `usage_update`（P0）

- [x] `3.2.1` bridge 在会话新建/恢复、轮次完成、模型切换、压缩完成等时机发送 `usage_update`（`used`/`size`），无有效数据时不发虚假值；补充协议测试与 Orca UI 验证。

**完成结果：** `AcpSessionBridge` 新增 `reportUsage()`：查询 sidecar `session.contextUsage` 并把 `usedTokens`/`contextWindowTokens` 映射为 ACP `session/update` 的 `usage_update`（`used`/`size`，暂不发 `cost`）。在新建/恢复会话（`AcpServer` 在 `session/new`/`session/resume` 响应写出后触发，避免会话未登记时发通知）、模型切换后、活动 prompt 终态快照（在 `finishPrompt` 前）以及运行中出现新 assistant 消息 ID / 新压缩 ID 时刷新；恢复快照 seed 基线和消息/压缩 ID，避免重放历史；相同 `(used, size)` 去重并用请求序号防过期响应。缺失字段、负数、小数、字符串、`contextWindowTokens <= 0` 不发送；sidecar 不支持 RPC 或调用失败时跳过且不影响 prompt/模型切换；发送异常不影响轮次结束。

**验证：** `ling-cli` 新增 5 个 `acp-bridge` 测试覆盖新建/恢复初始通知与响应顺序、轮次结束、压缩/新 assistant 消息刷新与去重、模型切换 `size` 更新、非法/不可用 usage 不发虚假值且 prompt 正常结束；`cd ling-cli && npm test` → `110 passed`；真实 `ling acp` + 真实 sidecar（本地假 provider）冒烟收到 `session/new` 响应后的 `used=0,size=128000`、轮次完成后的 `used=17,size=128000` 以及切模型后的 `used=17,size=64000`，均无 `cost`。Orca UI 上下文用量环人工验收待重启/新会话后执行。

### 3.3 会话标题与重命名（P0）

- [x] `3.3.1` sidecar 持久化并暴露会话标题（首条用户消息/自动标题/重命名）；bridge 在新会话、恢复、标题变化时发送 `session_info_update`；处理 Orca 发来的 `/rename <title>` prompt（如适用）。

**完成结果：** 新增 `ling_agent/titles.py`（`normalize_session_title` 折叠空白/控制字符、上限 200 字符；`derive_session_title` 依次取 `display_text`、文本、附件名、selection、workspace 名）；`Session.start_run` 在首条 `UserMessageCommitted` 前写入自动标题且不覆盖显式标题；`Session.set_title` + `SQLiteSessionStore.set_session_title` 持久化；RPC `session.rename` 支持 active/历史（可选 `sessionId`）；`snapshot_to_ui`/`RpcEventSink` 输出 `title`，`session.open`/历史快照对旧记录可从首条用户消息派生。bridge `announceSession` 在会话响应后发恢复标题，`applySnapshot` 在标题变化时发 `session_info_update` 并去重；`/rename|/name|/title <title>` 直接调用 `session.rename` 并回发标题，空标题返回提示且不调用模型；`displayText` 取用户最后文本 block，避免 prepended context 污染标题。

**验证：** 新增 `test_ling_agent_titles.py` 与 RPC title 测试覆盖自动标题/显式标题保留/持久化/多语言/空白/控制字符/截断/空标题拒绝/历史重命名/恢复快照标题；bridge 测试覆盖恢复标题、标题变化去重与 `/rename`；真实 ACP+sidecar 冒烟验证首条带 prepended context 的 prompt 标题为 “hello”，`/rename  新的 标题` 发回 `session_info_update` 且不调用模型。Orca 标签/AI Vault UI 人工验收待重启后执行。

### 3.4 压缩状态与手动 `/compact`（P0）

- [x] `3.4.1` sidecar 提供手动压缩 RPC，并把自动/手动压缩的阶段与结果通过 RPC 事件暴露；bridge 发送合适的 `compaction_update`（或按 Orca 实际支持降级），压缩后刷新 usage。

**完成结果：** 新增 `session.compact` RPC（后台任务返回 `accepted`/`compactionId`，无会话返回 `no_session`，活动 run/并发压缩明确报错）；`CodingAgent.compact` 以 `force=True, keep_last_user_turns=0` 折叠当前活跃历史，支持 ≤4000 字 focus 指令、取消事件竞速与 `session.commit_manual_compaction` 合成 run 持久化；`attempt_compaction` 区分 skipped/failed/completed，自动/手动统一发出 `compaction.update`（`in_progress`/`completed`/`failed`/`cancelled`/`skipped`，含 mode、summary、error、reason、替换数、压缩前后估算）；自动失败不阻塞回合。bridge 将非 skipped 事件映射为 ACP `compaction_update`（summary→ContentBlock[]、failed→error），completed 刷新 usage；skipped 仅提示；失败/取消返回 `refusal`/`cancelled`。

**验证：** 新增 `test_ling_agent_manual_compaction.py`（7 项：手动成功/上下文重投影、空会话跳过、失败、取消、自动进度事件、自动失败事件、手动 focus 指令）与 RPC 测试（手动事件/并发拒绝/usage、活动 run 拒绝、失败/取消、自动压缩事件）；Python 全量 `597 passed, 3 skipped`；bridge 压缩事件/usage 测试与真实 ACP+sidecar 冒烟（`/compact` 产生 in_progress→completed、summary 与 usage 回落 0）通过。Orca UI 压缩展示人工验收待执行。

- [x] `3.4.2` 在 ACP 命令列表中声明 `compact`，bridge 将 `/compact` prompt 路由到 sidecar 压缩而非模型；利用 Orca 1.4.329 的 agent-owned compact 透传行为验证手动压缩入口。

**完成结果：** `available_commands_update` 内置命令包含 `compact`；bridge 解析 `/compact`（大小写不敏感、首尾空白、可选 focus 参数）后调用 `session.compact` 而非 `session.start`；使用 `compactionTerminals` 缓存处理响应前早到的终态事件，完整/跳过返回 `end_turn`、失败 `refusal`、取消 `cancelled`；不声明 host compact capability，也不伪装 `compactInstructions`。

**验证：** `acp-bridge` 测试覆盖 `/compact`、带空白、大小写、带指令参数、skipped/failed/cancelled/no_session、早到完成事件与 usage 刷新；真实 ACP+sidecar 协议冒烟发送 `/compact` 返回 `end_turn` 且只触发一次摘要模型调用；未直接操作 Orca UI，Orca 1.4.329 内输入 `/compact` 的人工验收待执行。

### 3.5 `available_commands_update` 与 slash 分发（P0）

- [x] `3.5.1` bridge 在会话建立后及技能列表变化时发送 `available_commands_update`，汇总 `.agents/skills`/全局技能与内置命令（`compact` 等）；命令名校验/去重/描述/hint 符合 ACP schema。

**完成结果：** sidecar 新增 `skills.list`/`skills.load` RPC（复用 `load_skills` 优先级与 surface 过滤，Orca 下隐藏 `browser-bridge`/`computer-use`；`skills.load` 复用 `skill_to_payload` 与 `load_skill` 工具一致）。新增 `ling-cli/src/acp/commands.ts`：内置 `compact`（无 input）与 `rename`（`hint: "<title>"`），技能 `hint: "[arguments]"`，校验 kebab-case/≤64、非空/折叠/截断描述 1024、保留命令与重复名过滤。`announceSession` 在 `session/new`/`session/resume` 响应后发送；每次 `prompt` 前调用 `refreshAvailableCommands` 检测技能变化，签名不变不重发，也提供公开刷新方法。

**验证：** 新增 `acp-commands.test.ts`（解析/校验/保留名/去重/提示/hint），bridge 测试覆盖无技能/多来源冲突/非法名过滤/刷新通知与去重；Python RPC 测试覆盖 `skills.list`/`skills.load`、surface 过滤、builtin 优先级、脚本路径与缺失技能；真实 ACP+sidecar 冒烟确认初始命令 15 个（含 `compact`/`rename`/`demo-skill`，不含 `browser-bridge`/`computer-use`），会话中途新增技能后在下一条 prompt 前发出刷新通知。Orca slash 菜单人工验收待执行。

- [x] `3.5.2` 实现 `/skill-name [args]` prompt 分发：加载对应技能并展开参数/正文，保持原消息上下文与普通文本消息行为；未知 slash 命令安全透传。

**完成结果：** `AcpSessionBridge.prompt` 按 compact → rename → skill 顺序分发；技能精确匹配（大小写不敏感但用 canonical 名），调用 `skills.load` 并用 `formatSkillPrompt` 展开名称、描述、`skill_path`/`scripts_path`、参数与正文（截断标记保留），支持多行/转义参数、图片与前置 context 前缀；同名前缀（如 `/skill-extra`）、未知命令原样透传模型；技能缺失返回 `refusal` 并提示且不调用模型；TUI/VS Code 的 `load_skill` 行为不变。

**验证：** `acp-commands` 与 `acp-bridge` 测试覆盖精确匹配、带参数、多行/转义、同名前缀、未知命令透传、前置 context 组合、缺失技能与 `skills.load` 参数；真实 ACP+sidecar 冒烟 `/demo-skill 请检查代码` 的模型请求包含技能正文、路径与用户参数；Orca UI slash 选择人工验收待执行。

### 3.6 `session/delete` 与 Orca 探测会话清理（P0）

- [x] `3.6.1` 在 ACP initialize 声明 `sessionCapabilities.delete`，实现 `session/delete` 并映射 sidecar 会话删除/活动资源释放；确认不删除 workspace 文件，幂等处理未知会话。

**完成结果：** `initialize` 声明 `sessionCapabilities: { resume: {}, delete: {} }`；`AcpServer.deleteSession` 对已打开 bridge 调用 `bridge.deleteSession()`，未知会话直接返回 `{}`；`bridge.deleteSession` 在活动 prompt/压缩时先 cancel，再调用 sidecar `session.delete` 删除 SQLite 会话/后台任务并释放资源，忽略 Unknown session/`-32004` 幂等错误，其他错误 dispose 后抛出，最后关闭 sidecar；不删除 workspace 文件或 `.agents` 附件；未声明 `list`/`close`/`fork`（留在 8.3）。

**验证：** bridge 测试覆盖正常删除、未知会话幂等、其他错误、活动 prompt 先取消再删除并关闭 sidecar；Python 既有 `delete_session` 活动/历史会话测试通过；真实 ACP+sidecar 冒烟验证 `session/delete` 首次与重复调用均返回 `{}`、SQLite sessions 计数归零、workspace 文件与 skills 保留。Orca at-rest 命令/模型发现 UI 人工验收待执行。

### 3.7 Prompt 上下文与工作区目录（P1）

- [x] `3.7.1` 核对并保留 Orca 传入的 prepended context、文件提及、workspace roots/additionalDirectories 等信息；评估 `sessionCapabilities.additionalDirectories` 是否可实现并补充测试。

**完成结果：** `parsePromptContent` 新增 `segments` 保留逐块文本段并把拼接 `text` 交给 sidecar；prepended context、用户文本、`@path` 文件提及与 `resource_link` 路径均保留不丢失；slash 定位支持 context blocks 在前、用户命令在后的最后非空 segment，并保留前缀到技能展开；`displayText` 取用户最后文本段避免上下文进入标题。评估决定不声明 `sessionCapabilities.additionalDirectories`：Ling `Workspace` 沙箱与审批/变更回滚仅支持单 workspace root，跨目录需整体改造；bridge 忽略请求中额外字段且不报错，设计文档 4.x 已记录后续条件。

**验证：** 新增 bridge 测试覆盖 prepended context 与 `@file` 保留、技能命令前置 context；`acp-commands` 覆盖 segments 定位；capability 测试断言仅声明 `resume`/`delete` 不含 `additionalDirectories`；真实 ACP+sidecar 冒烟带 context+用户文本 prompt 完整进入模型请求，且自动标题只取用户文本 “hello”。

### 3.8 Claude Code 预算口径对齐与 `/context` 明细（P0，用户追加）

- [x] `3.8.1` 将 Ling 压缩阈值/生效窗口对齐 Claude Code 截图口径（1M 名义窗口、950k 生效窗口、33k 自动压缩缓冲、917k 阈值）；提供 sidecar 分类明细与 `/context` 命令，输出可被 Orca OMP context report 解析的文本格式。

**完成结果：** `CompactionConfig` 默认改为 `window_usable_ratio=0.95`、`reserved_output_tokens=0`、`buffer_tokens=33_000`，新增 `effective_window_tokens()`；`ContextUsage.contextWindowTokens` 与 ACP `usage_update.size` 改为生效窗口（1M 模型显示 950k），`threshold_tokens` 为 917k。`PromptAssembly` 记录 `system_prompt`/`memory_files`/`skills` 字符数，`CodingAgent` 记录工具 schema 字符数并新增 `context_breakdown()`，`build_context_breakdown()` 生成分类估算与 `autocompact_buffer`/`free_space` 行；新增 RPC `session.contextBreakdown`。bridge 增加内置 `context` 命令并拦截 `/context`，输出 OMP 兼容文本（`Context window: ...` + `Messages`/`System prompt`/`System tools`/`Memory files`/`Skills`/`MCP tools`/`Auto-compact buf`/`Free` 行），不调用模型。Orca 侧原生面板仍需上游支持 generic/custom ACP `contextReport`（待提 issue）。

**验证：** Python 新增 `build_context_breakdown` 测试（生效窗口/阈值、provider usage 与 overhead 对齐、估算回退、缩放、字段校验）及 RPC `session.contextBreakdown` 测试；`cd ling && .venv/bin/python -m pytest tests -q` → `602 passed, 3 skipped`；`cd ling-cli && npm test` → `125 passed`（新增 context 命令内置/保留名校验、OMP 文本格式与 `/context` bridge 测试）；真实 ACP+sidecar 冒烟：初始/轮次 `usage_update.size=950000`，`/context` 输出 header `950000 tokens (2% used)`、分类行合计 `18800`、`Auto-compact buf 33000`、`Free 898200`，行均匹配 Orca OMP parser 正则且不触发模型调用。

### 3.9 Orca context report opt-in 声明（P1，2027-01-01 追加）

- [x] `3.9.1` 在 `available_commands_update` 的内置 `context` 命令上声明 Orca 约定的 `_meta: {"orca/context-report": "omp-v1"}`，保持单条 `agent_message_chunk` 报告契约，并补充测试。

**完成结果：** `AvailableCommand` 支持 `_meta`，内置 `context` 命令声明 `{"orca/context-report": "omp-v1"}` 并在构建命令列表时浅拷贝；`compact`/`rename` 与技能命令不携带该标记。`/context` 仍以单条 `agent_message_chunk` 顺序返回并 `end_turn`，不调用模型。Orca 侧 PR #100971（OPEN）将在看到该标记时为 custom ACP 启用 OMP context report 解析。

**验证：** `acp-commands.test.ts` 与 `acp-bridge.test.ts` 断言 `context` 命令包含 `_meta` 且其他内置命令不包含；`cd ling-cli && npm test` → `125 passed`；`npm --prefix ling-cli run build` 重建 `ling-cli/dist` 并确认包含 `orca/context-report` 标记。Orca PR 合入后的真实 UI 验收待执行。

## 阶段 4：MCP 完整接入

**范围决策（2027-01-01）：** 当前 Orca 未配置 MCP server（`orca mcp list` 返回空），按用户确认仅实施 4.3 的 Orca 工具名/卡片映射；4.1/4.2/4.4/4.5 暂缓，待实际使用 Orca host MCP、插件或 Bot 注入时再启用。

### 4.1 消费 ACP `mcpServers`（P0）

- [ ] `4.1.1` bridge 在 `session/new`/`session/resume` 读取请求中的 `mcpServers`，转换为 sidecar 可消费的会话级 MCP 配置（仅内存，不写配置文件）；支持 stdio 与 HTTP/SSE 字段及数组/对象形式的 env/headers。

**验证：** 类型/单测覆盖空列表、stdio、http/sse、非法 server、headers/env；协议测试确认 session 创建/恢复都会注入，结束时释放。

### 4.2 配置合并与优先级（P0）

- [ ] `4.2.1` 在 sidecar 合并全局/workspace MCP 配置与 Orca 会话注入服务器，按设计固定同名冲突优先级；暴露冲突/启动失败诊断，不泄露 env/headers/token。

**验证：** 同名冲突、禁用 server、无效配置、会话级优先、会话结束后不污染持久化配置的测试通过；Orca bots 注入的工具可用（协议/人工验收）。

### 4.3 Orca MCP 工具名与卡片（P0）

- [x] `4.3.1` 在 Orca surface 将 `mcp_<server>__<tool>` 映射为 `mcp__<server>__<tool>`（保持真实参数/输出/错误和 toolCallId），管理工具按通用/友好方式展示；补充边界名称测试。

**完成结果：** `ling-cli/src/acp/tool-call.ts` 新增 `mapMcpToolNameForOrca()`，仅在 `surface === "orca"` 时把匹配 `mcp_<server>__<tool>` 的名称插入一个下划线为 `mcp__<server>__<tool>`；排除 `mcp_*` 管理工具、已有 `mcp__` 前缀、空 server/tool 和含空白名称。普通工具调用（含无参数调用）和权限请求都应用映射，`rawInput`、`toolCallId`、输出/错误保持不变；非 Orca surface 保留原始名称。

**验证：** `acp-bridge.test.ts` 新增 MCP 名称映射测试（常规、下划线/连字符/多点、多 `__`、8 个管理工具、已有 `mcp__` 前缀、空/非法/含空白/未知前缀、无参数调用、权限请求、非 Orca surface 保持原名）；`cd ling-cli && npm test` → `127 passed`；`npm --prefix ling-cli run build` 重建 `ling-cli/dist`。Orca 工具卡人工验收待重启 Orca 后进行。

### 4.4 MCP 生命周期与安全（P1）

- [ ] `4.4.1` 验证 MCP 启动/工具列表刷新/重连/取消/失败隔离；确保 workspace 配置、临时 session 配置和长期全局配置的权限/敏感信息边界有文档和测试。

**验证：** 失败 server 不影响其他工具、取消/超时不挂起会话、日志脱敏测试通过。

### 4.5 MCP 状态入口与 Orca 限制说明（P1）

- [ ] `4.5.1` 评估并提供 Ling 侧查看 MCP 状态的命令或工具（避免与 Orca `/mcp` 保留命令冲突）；文档记录 custom ACP 无 `/mcp` 面板的 Orca 限制及替代方式。

**验证：** 命令/工具测试通过；文档与实际 Orca 行为一致。

## 阶段 5：Skills、Commands 与 Instructions 共享体验

### 5.1 Skill 格式兼容（P0）

- [x] `5.1.1` 对齐 Orca/Claude 共享技能的常见 frontmatter 字段和调用语义（`description`、手动触发/禁用模型自动触发、参数占位、`allowed-tools` 等），未知字段保持忽略；补充技能解析测试。

**完成结果：** `ling/ling_agent/skills.py` 新增 `user-invocable`、`argument-hint`、`allowed-tools` 解析与 `Skill` 字段；`disable-model-invocation` 同时隐藏于技能索引和模型 `load_skill` 工具，但手动 slash 仍可用；`user-invocable: false` 隐藏于 ACP/TUI 命令菜单并拒绝显式手动调用；`allowed-tools` 支持逗号/flow/YAML 块列表并保留括号参数，透传到 `skills.load` 与技能提示（不解释 Claude 权限表达式，审批仍由 Ling 策略决定）；`argument-hint` 折叠空白并截断 120 字符，透传到 ACP `input.hint` 与 TUI 菜单。支持 `$ARGUMENTS`/`${ARGUMENTS}` 与 `$1`/`${1}` 占位，无占位时保留 `User arguments:` 回退；非法布尔、括号/引号不平衡的 `allowed-tools` 写诊断并跳过该技能；未知字段忽略。

**验证：** `test_ling_agent_skills.py` 新增 frontmatter 字段、非法值、禁用/隐藏边界、占位符、`allowed-tools`、payload 元数据测试；`acp-commands.test.ts`/`acp-bridge.test.ts` 覆盖 hint、user-invocable、占位符与 allowed tools；Python 613 passed, 3 skipped；ling-cli 131 passed。

### 5.2 技能发现、优先级与 Prompt 预算（P0）

- [x] `5.2.1` 固化 workspace `.agents/skills`、全局 `~/.agents/skills`、内置技能及可选来源的优先级/同名覆盖规则；与 1.5 过滤策略联动，限制进入 prompt 的技能数量/描述长度并测试。

**完成结果：** 固化并测试优先级 builtin > 全局 `.agents/skills` > 全局 `.claude/skills`（opt-in）> workspace `.agents/skills` > workspace `.claude/skills`（opt-in），`source: ling` 镜像不重复加载，全局 allow/deny 过滤仅作用于全局来源。`format_skills_index` 增加确定性预算：排除 `disable-model-invocation`、描述折叠并截断 240 字符、最多 64 个技能、总长度 12,000 字符（技能名排序）。

**验证：** 新增空技能目录、长描述截断、数量/总字符预算测试；既有同名覆盖/过滤测试通过；`cd ling && .venv/bin/python -m pytest tests -q` → 613 passed, 3 skipped。

### 5.3 技能命令端到端（P1）

- [x] `5.3.1` 验证 `/skill-name args` 在 ACP、TUI、VS Code 中都能正确触发同一技能并传递参数；确保自动触发与手动触发边界正确，不重复加载技能正文。

**完成结果：** ACP bridge 继续通过 `skills.list`/`skills.load`、`available_commands_update` 与 slash 转发，新增占位符/隐藏技能校验与 `userInvocable` 过滤；TUI 启动时加载 `skills.list` 合并到 `/` 菜单（过滤本地命令、保留名、隐藏技能），选择或输入可见技能后把原始 `/skill args` 发送到 `session.start`；VS Code 保持原始文本交给 `session.start`。sidecar `CodingAgent.prompt` 通过 `expand_skill_command` 统一展开一次（手动技能可忽略 `disable-model-invocation`，拒绝 `user-invocable:false`，保留名与未知 slash 透传），保留原始 `/skill args` 作为 `displayText`，不重复注入正文。

**验证：** ACP bridge 覆盖带参数/占位符/隐藏技能/未知命令与前置 context；TUI 测试覆盖技能菜单与参数转发；RPC `session.start` 测试验证 sidecar 展开（正文仅一次、allowed tools 与标题）；`ling-cli` 131 passed，Python RPC 81 tests OK。

### 5.4 Orca visuals / linked project skills 边界（P1）

- [x] `5.4.1` 只读确认 Orca custom ACP 无 `skillRoots`/skill profile 的限制；评估 Ling 侧可行替代（共享 `.agents/skills`、命令暴露、文档指引），无法仅改 Ling 送达的 Orca visuals 技能记录为限制。

**完成结果：** 只读核对 Orca 源码：`custom-acp-launch-spec.ts` 不设置 `skillRoots`、`instructionsInWorkspace: true` 使 `visualsByInstructions(spec)` 为 false、`canLoadAcpVisuals` 对 custom ACP 为 false，且 `native-chat-agent-profiles.ts` 不含 custom agent；因此 Orca visuals/linked project skills 不会经 `skillRoots` 自动送到 Ling。Ling 侧替代为共享 `.agents/skills`（workspace/global）并通过 `skills.list` 和 `available_commands_update` 暴露（Orca surface 仍过滤 `browser-bridge`/`computer-use`）；Orca 原生视觉效果使用 `orca-chat-visuals`，不修改 Orca。设计文档 4.7 与第 11 节已记录。**后续（10.7）：** 已由 Ling CLI 推导 `LING_ORCA_SKILLS_ROOT` 与 `ORCA_CHAT_SCRATCH_DIR` 桥接 `orca-chat-visuals`；linked project skills 仍不自动注入。

**验证：** 只读源码核对记录；RPC 技能列表测试在 `LING_SURFACE=orca` 下验证共享技能可见、被替换技能隐藏；未修改 Orca。

### 5.5 Memory 体验与工具卡（P1）

- [x] `5.5.1` 优化 `memory_list`/`memory_write`/`memory_delete` 的 Orca 工具卡标题/target，验证全局 memory 迁移后的读写、删除和提示注入；补充必要测试和文档。

**完成结果：** sidecar `memory_list` target 按 scope 输出 `memory inventory`/`workspace memories`/`global memories`，`memory_write`/`memory_delete` target 为 `<scope>:<name>`（默认 workspace）；Orca surface 工具调用标题为 `Write global memory style`/`Delete global memory style`/`List workspace memories`，写/删审批标题为 `Write global memory "style"?`/`Delete global memory "style"?`，保留原始工具名、`rawInput` 和结构化 detail。全局 memory 迁移/读写/删除/动态 prompt 注入回归验证通过。

**验证：** `test_ling_tool_details.py` 增加 scope target 测试；`acp-bridge.test.ts` 增加 memory 工具卡与审批标题测试；`test_ling_agent_memory.py` 增加迁移后 prompt + `memory_list`/`memory_write`/`memory_delete` 集成测试；Python 613 passed, 3 skipped；ling-cli 131 passed；`ling-vscode` 全量测试（含 81 个 Python RPC 测试）通过。

## 阶段 6：工具卡片、审批与实时输出

### 6.1 其余工具映射补齐（P0）

- [x] `6.1.1` 为 `load_skill`、`extract_document_text`、`memory_*`、`ask_user`、`browser_bridge`、`computer_*`、网页工具、计划工具等补充 Orca surface 名称/title/target/kind 或明确保留通用展示；处理空名称、旧 sidecar 字段缺失和未知工具降级；注意 MCP 映射已在 4.3 覆盖。

**完成结果：** `ling-cli/src/acp/tool-call.ts` 增加 `ORCA_TOOL_NAMES`、Orca 标题/摘要/display description、工具 kind 映射：`load_skill→Skill`、`extract_document_text→Read`、`create_plan→CreatePlan`、`update_plan→UpdatePlan`；`web_search/web_fetch` 保留原名并由标题明确 Search/Fetch；`ask_user`、`browser_bridge`、`computer_*`、`memory_*` 保留原名，在缺少 Orca 直接预览参数时向工具卡 rawInput 增加 display `description`（原始参数、`toolCallId`、输出/错误不变，审批 rawInput 仍为真实参数）；`memory_list/write/delete` kind 为 read/edit/delete；空名称继续省略 name，旧 sidecar 缺 `arguments` 时使用 `detail`/`target` 回退，未知工具保持原名和结构化参数。

**验证：** `acp-bridge.test.ts` 新增 skill/document/ask/web/plan、browser/computer、legacy/missing 字段映射测试及 bridge 协议冒烟；`cd ling-cli && npm test && npm run build` → `135 passed`，`ling-cli/dist` 已重建。Python sidecar 未改动，无需重建 sidecar。Orca 中工具卡视觉效果人工验收待重启 Orca 后进行。

### 6.2 命令实时输出（P0）

- [x] `6.2.1` sidecar 命令执行层增加 stdout/stderr 增量事件/流式接口，保持终态完整结果；bridge 节流合并后发送运行中 `tool_call_update` content，终态用完整 payload 替换并保留既有终态锁定逻辑。

**完成结果：** sidecar 新增 `ToolOutputDelta` 流式帧、`RpcEventSink` `tool.output` 事件、`TimelineProjector` 部分输出累积；`CommandOutput/start_command_process/run_command_process` 支持预算内 stdout/stderr 增量回调，`create_command_tools` 用队列 worker 顺序转发 foreground chunk（background/detach/结束停流），`CodingAgent` 通过当前 Session 发布；ACP bridge 以 80ms 节流合并并限制 20,000 字符尾部，运行中发送 `tool_call_update` content，终态用完整 output/error/exitCode 覆盖并清理 timer/buffer，保留 terminal/baseline 锁定，忽略迟到 partial/旧 snapshot。

**验证：** Python 新增 `CommandOutput` 增量/预算、失败命令流式测试、命令工具 output sink 测试、RPC `tool.output` 先于终态并替换完整输出集成测试；全量 Python `618 passed, 3 skipped`；ling-cli 新增 `tool.output` 节流/终态覆盖/迟到 snapshot/output/20k 长输出合并测试，`137 passed` 并重建 `ling-cli/dist`；真实 sidecar 二进制 + 本地假 provider 冒烟收到 2 个 `tool.output`（`firstsecond`）且最终 `Completed exit_code: 0` 输出完整。Orca UI 人工验收待重启后进行。

### 6.3 工具终端元数据与状态（P0）

- [x] `6.3.1` 统一核对 exitCode、错误、取消/超时、后台标记、截断和大输出在流式与终态中的传递；补齐失败命令、空输出、output==error 去重、恢复后历史工具的回归测试。

**完成结果：** sidecar 工具对象/详情统一输出 `mode`、`timedOut`、`cancelled`、`truncated`、`taskId`、`logPath` 与 `exitCode`；`output == error` 时详情行/详情 error 去重但保留失败状态；后台预算截断输出带 `[truncated]`。TS `toolRawOutput` 支持顶层字段及旧 `detail` 回退，即使无 content 也保留 exitCode，并携带超时/取消/截断/后台元数据；失败/超时/取消映射为 `failed`，流式 partial 最终被完整 payload 覆盖；历史恢复继续按 baseline 跳过重放且保留元数据。

**验证：** Python 新增超时/取消/截断 tool entry 测试、非零退出/去重、RPC 失败+截断+历史快照、RPC 超时元数据、后台 detach 顶层元数据测试；全量 Python `621 passed, 3 skipped`；ling-cli 新增 failure/timeout/cancel/truncation/background/空输出/legacy detail 回归，`138 passed` 并重建 dist；真实 sidecar 二进制构建并做协议回归。Orca UI 人工验收待重启后进行。

### 6.4 审批卡 diff 预览（P1，可能受 Orca 限制）

- [ ] `6.4.1` 只读核对 Orca 1.4.329 `readNativeChatApprovalChange` 接受的 detail 格式与触发条件；在不隐藏真实 rawInput 的前提下评估 `edit_file` 等可安全生成 diff 的实现，并做协议测试；若不可兼容则记录限制与依据。

**当前进展（2027-01-01）：** 已先实现 `edit_file` 的 Orca surface diff 预览：设置显式 `title` 并附带 `diff` content 块，保留真实 `rawInput`；对空值、仅不可见变化、边界换行、整文件/超 32 KiB 等不可安全表达的情况退回 JSON detail；`write_file` 仍保持真实参数。已用 Orca 1.4.329 同款解析函数离线回放通过，ling-cli `139 passed` 并重建 `dist`，Python sidecar 未改动。任务暂不勾选：待在 Orca 新会话人工确认红绿 diff 效果，再决定是否处理 `write_file` 或记录为上游限制。

### 6.5 自动代码索引工具（P1，2027-01-01 用户追加）

- [ ] `6.5.1` 新增单个代码索引工具（建议 `code_index`，支持 `status`/`build` 或等效单工具接口），让模型可自动查看索引状态并增量构建/补齐 BM25 与向量；`search_codebase` 在无结果或索引不完整时给出调用提示；保持并发锁、嵌入预算/超时、无 embedder 回退与只写 `.agents/code-index` 缓存的安全边界，并补充三端协议/工具卡测试。

**验证：** Python 单测覆盖 status/build 增量、无 embedder 回退、预算截断/错误、并发锁与搜索提示；sidecar/ACP 工具清单与工具卡测试通过；ACP、TUI、VS Code 自动建索引流程人工验收。

**验证：** 只读分析记录；实现后协议测试覆盖真实参数可见和 diff 格式；人工验收红绿 diff 效果；不允许用假路径/丢参数换取预览。

### 6.6 审批模型重写（P0，2027-01-01 用户追加）

- [x] `6.6.1` 将审批模式简化为 `manual` / `accept-write` / `auto`（移除 Plan 审批模式），仅对文件写操作和 `run_command` 审批；实现仓库级 `.agents/settings.local.json` 命令白名单（无默认命令、前缀/精确/组合子命令匹配、复杂命令精确兜底），审批卡“以后不再问”自动写白名单，并同步三端与 ACP/Orca 映射。

**完成结果：** 审批模式收敛为三档并移除 Plan 审批模式与相关过滤（旧会话 plan 降级 manual，`create_plan`/`update_plan` 暂隐藏，`todo_write` 保留）；只有 `write_file`/`edit_file` 与 `run_command` 审批，其余工具与敏感文件策略按用户规则简化。命令白名单继续使用 `.agents/settings.local.json` 的 `permissions.allowCommands`，去除默认 harmless 放行和破坏性命令例外；组合命令按子命令前缀分别匹配/保存（聚合最多 5 条），复杂命令使用精确规则兜底，前缀按 token 边界匹配。TUI/CLI、VS Code、ACP configOptions 与 Orca 三档映射同步更新，文档与 README 已同步。

**验证：** Python 全量 `620 passed, 3 skipped`；ling-cli `141 passed`；ling-vscode `npm test` 通过（85 个 Python RPC 测试、脚本测试、typecheck 与 extension/webview build）；`ling acp` 假 sidecar 冒烟确认 `configOptions.mode` 仅 `manual/accept-write/auto`。sidecar 重建并复制一致，SHA-256 `bcaa888e099c741b13a559873d6600255ee14085fdf514dbde0ddf362d7dd639`；`ling-cli/dist` 已重建。

## 阶段 7：Todo、Plan、子代理、后台与问答

### 7.1 `todo_write` → Orca 任务清单（P0）

- [x] `7.1.1` 将 `todo_write` 映射为 Orca 识别的 `TodoWrite`/`todowrite`，保留 `todos` 的 `content`/`status` 等字段并处理状态标准化（含取消/空列表）；协议测试驱动 Orca 任务清单。

**完成结果：** `ling-cli/src/acp/tool-call.ts` 仅在 Orca surface 将 `todo_write` 映射为 `TodoWrite`、`kind=other`，`rawInput` 保留真实 `todos`（`id`/`content`/`status`/可选 `activeForm`）；非 Orca surface 保持原始名。Python `todo_write` 允许空数组清空列表，校验 `id` 与 `content` 非空、至多一个 `in_progress`，状态保留 `pending`/`in_progress`/`completed`/`cancelled`，并原样传递可选 `activeForm`。

**验证：** Python 全量 `622 passed, 3 skipped`（新增空列表、空内容/`activeForm` 校验与取消状态/`activeForm` 详情测试）；`ling-cli` `142 passed`（新增 Orca 映射、空列表、旧 sidecar `detail` 回退与 bridge 协议事件测试）；使用 Orca 源码 `normalizeNativeChatTaskList` 对 Ling 生成的 `TodoWrite` payload 离线回放，4 条状态任务得到 `completed`/`in_progress`（含 `activeForm`）/`pending`/`skipped`，空数组返回 `{ tasks: [] }`。Orca UI 任务清单显示/更新人工验收待新建会话或重启后确认；未修改 Orca。

### 7.2 Plan 工具展示（P0）

- [x] `7.2.1` 设计并实现 `create_plan`/`update_plan` 的 Orca surface：优先以 ACP `plan` 更新展示步骤/状态（或可读的路径/内容卡），避免与 Orca `update_plan` 数组 schema 冲突；保持 `.agents/plans` 落盘和模型行为不变。

**完成结果：** 新增 `ling-cli/src/acp/plan.ts`，将开发计划 Markdown 转成 ACP PlanEntry（优先复选框任务，状态 `[x]`/`[~]`/`[ ]` 映射 `completed`/`in_progress`/`pending`；无任务时回退二级标题或首行；最多 100 条，跳过 frontmatter）；`bridge.ts` 在 Orca surface 收到 `create_plan`/`update_plan` 完成结果时发送标准 ACP `plan` 更新（`entries` 含 `content`/`priority`/`status`），运行中/失败不发送，同一 toolCallId 去重且恢复基线历史不重放；无法解析为空时不发更新并保留原工具卡降级；`.agents/plans` 落盘与模型工具行为不变。

**验证：** 新增 `acp-plan.test.ts` 覆盖任务状态、标题/首行降级、旧 detail 回退与空文档；`acp-bridge.test.ts` 覆盖运行中不发送、完成发 plan 更新、重复快照去重、`update_plan` 二次更新、失败不发送；用 Orca 1.4.329 `SessionUpdateSchema` 校验 Ling 生成的 `sessionUpdate: "plan"` payload 通过；ling-cli `149 passed`，`ling-cli/dist` 重建；Python 未改动沿用 `625 passed, 3 skipped`。Orca 计划文档卡片人工验收待新会话/重启后进行；未修改 Orca。

### 7.3 子代理映射与进度（P0）

- [x] `7.3.1` 将 `spawn_subagent` 映射为 Orca `Task`/`Agent` 可识别输入（`description`/`prompt`/`subagent_type` 等），确保工具卡正确显示运行/完成/失败和结果摘要。

**完成结果：** `ling-cli/src/acp/tool-call.ts` 仅在 Orca surface 把 `spawn_subagent` 映射为 `Task`、`kind=other`，标题 `Subagent: <description>`；`rawInput` 保留原始参数并补齐默认 `subagent_type: "explore"`，显式自定义类型原样保留，`run_in_background` 等字段保留；旧 sidecar 缺 `arguments` 时从 `detail` 补 description/subagent_type。结果塑形：foreground 完成用 `detail.summary`（回退 `output` JSON 的 `summary`）作为 content 文本，失败/取消用 error/错误摘要，空摘要不生成伪造内容；background 启动输出可读的 `Started background subagent (...)`；非 Orca surface 保持原始 `spawn_subagent` 名称、参数和 JSON output。

**验证：** `acp-bridge.test.ts` 新增 Orca subagent 映射测试覆盖 explore 默认值、自定义类型、background、失败错误、空结果、旧 sidecar detail 降级和非 Orca 保持原样；用 Orca 1.4.329 `genericToolSubagents` 离线解析 Ling 生成的 running/completed/failed/empty/legacy 输出分别得到 `working`（label=description）、`completed`（reply=summary）、`failed`（error）、`completed`（无伪造结果）、`completed`（legacy summary）；ling-cli `150 passed`，`ling-cli/dist` 重建；Python 未改动沿用 `625 passed, 3 skipped`。Orca UI 子代理行人工验收待新会话/重启后进行；未修改 Orca。

- [x] `7.3.2` 将 sidecar `subagent.trace` 与状态事件转换为 ACP `orca/session/child_update` 通知（至少状态/结果/错误，按 Orca 字段契约）；补充协议冒烟和性能/顺序测试。

**完成结果：** 新增 `ling-cli/src/acp/child-updates.ts` 把 trace 条目映射为 ACP `agent_message_chunk`/`agent_thought_chunk`/`tool_call`/`tool_call_update`（工具调用与消息 ID 按 child 前缀隔离）；bridge 处理 `subagent.trace` 与 `background.updated`：前台 Task 子代理挂 trace update 帧（支持早到 trace 排队后按序 flush），后台子代理用 task.id 作为独立 childSessionId，按 pending/running→running(started)+label、trace→update、completed→summary+completed、failed→error、cancelled/interrupted→stopped 映射；仅 Orca surface 发送 `orca/session/child_update`，恢复基线不重放。

**验证：** `acp-child-updates.test.ts` 覆盖 assistant/thinking/tool_call/tool_result/error 与降级；`acp-bridge.test.ts` 新增前台 trace 缓冲/顺序、后台生命周期（running/completed/summary/failed/cancelled）、`session/close` 停止、多子代理并发隔离与 80 条交替 trace 性能/顺序测试；用 Orca 1.4.329 `AcpTimelineTranslator` 离线回放 Ling 的通知序列，后台 child 得到 `working` + `stoppable:true`、完成 reply、失败 error、停止 outcome cancelled，前台 Task 子代理 update 被接受且保持 `stoppable:false`；ling-cli `157 passed`。

### 7.4 子代理能力增强（P1）

- [x] `7.4.1` 评估并增强后台 explore、停止/取消、模型或类型、trace 输出上限等能力；与 `session/close` 和 Orca 子代理停止能力联动，区分 Ling 可改和 Orca 限制。

**完成结果：** `SubagentRunner` 新增按 callId 的活跃取消事件注册与 `cancel()`，后台 runner 通过 `BackgroundTaskManager.on_trace` 实时转发 `subagent.trace`；`CodingAgent.cancel_subagent`、`SessionService.stop_subagent` 与 RPC `subagent.stop` 支持按后台 task.id/toolCallId 或前台 callId 停止；ACP 增加 `sessionCapabilities.close`、`session/close` 路由和 bridge `closeChildSession`，Orca 子代理 Stop / 用户 Stop 触发停止并发送 `stopped` child 状态。trace 上限沿用 `TRACE_OUTPUT_CHARS=4000`/`MAX_TRACE_ENTRIES=200`/`MAX_TRACE_BYTES=64 KiB` 并补输出截断测试。未扩展自定义模型或子代理类型（仍为只读 explore + 继承父模型），记录为能力边界；默认同步子代理语义不变。

**验证：** Python 全量 `629 passed, 3 skipped`（新增 `SubagentRunner.cancel` 中断、trace 输出截断、后台 trace 转发、`stop_subagent` 停止后台任务/幂等/缺失测试）；ling-cli `157 passed`；真实 `ling acp` 冒烟确认 initialize 含 `close` capability 且 `session/close` 正常响应；Orca 协议离线回放验证 child_update 字段与 `stoppable`/结果/错误/取消语义一致。未执行 Orca UI 人工验收；未修改 Orca。

### 7.5 后台任务与通知（P1，可能受 Orca 限制）

- [x] `7.5.1` 核对 Orca generic ACP 的后台任务 handoff/解析规则；将 Ling 后台命令/任务的启动、输出、完成、失败、取消事件映射为可行的 ACP/Orca 后台状态或通知，避免终态丢失。

**完成结果：** 已只读核对 Orca 源码：`GENERIC_ACP_DIALECT` 缺少 `toolBackgroundTasks`、`toolReceiptRunning`、`backgroundTaskStop`、`reactiveWakeups`、`canOutliveTurn`、`inTurnBackgroundExecute`、`agentTaskKill` 等后台任务 hook；turn 结束后的 running 工具会被 journal 结算为 failed，已终态工具更新会被 `item-settled` 丢弃，因此无法在 Ling 侧表达 Orca 原生后台任务行/Stop，且不能通过保持工具未终态来绕过。实现可行的 Ling 映射：Orca 后台 `run_command` 启动工具卡标题加 `Background: ` 前缀并保留 `mode`/`taskId`/`logPath`/`status` 元数据；新增 `ling-cli/src/acp/background-tasks.ts` 格式化终态通知，bridge 消费 `background.updated`、快照 `backgroundTasks` 与 `task-notification`，在 Orca surface 以稳定 `messageId: background-task:<taskId>` 的 thread-scoped assistant 消息通知完成/失败/取消/中断（含 task id、exit code、错误、输出尾部 4000 字符上限与日志路径），同一任务去重一次；支持跨轮次到达、恢复时跳过历史通知基线、继续跟踪运行中任务，以及补发离线终态但无持久通知记录的提醒。后台子代理继续使用 7.3.2/7.4 的 child_update/停止链路；普通后台命令无 Orca Stop 按钮和逐帧输出，限制已写入设计文档 8.3，未伪造 Orca 能力。

**验证：** Python 全量 `631 passed, 3 skipped`（新增 RPC 后台命令事件生命周期/恢复快照与取消事件测试）；ling-cli `165 passed`（新增 `acp-background-tasks.test.ts` 3 项与 bridge 5 项生命周期/补偿/恢复/非 Orca 测试）；真实 `ling acp` + 真实 sidecar（本地假 OpenAI provider）冒烟收到成功与失败终端通知、`Background: ...` 启动卡、exit code/输出尾部/日志路径及续跑回复；Orca 源码离线回放确认 thread-scoped assistant 消息被接受、已终态工具迟到更新不改变状态。未执行 Orca UI 人工验收（需重启/新建会话）；仅改 TS 与测试，sidecar 二进制未变，`ling-cli/dist` 已重建；未修改 Orca。

### 7.6 `ask_user` 交互与重复卡片（P0）

- [x] `7.6.1` 回归并补强 Orca 问题表单：多问题、选项说明、多选、自定义输入、取消/超时、与工具审批并发；检查并处理问题表单与工具条重复展示问题。

**完成结果：** 仅增强 Orca surface 的 elicitation 表单：问题标题直接使用问题文本（不把 `header` 拼入 `description` 以保持与 Orca 问题去重键一致）；选项描述在单选 `oneOf` 与多选 `items.anyOf` 中保留；选项值改用 `o1`/`o2` 解码，追加 `other` 哨兵与 `<key>_other` 文本伴生字段使 Orca generic ACP（`writeIns=false`）支持自定义输入；纯文本问题加 `minLength: 1`；请求携带 `toolCallId`。答案解析支持解码选项、忽略 `other` 哨兵、读取伴生字段作为 `custom`，并兼容直接标签/自定义文本；多选可同时选标签与填写自定义；其他 ACP surface 表单结构和 `ask_user` 工具名保持不变。Orca surface 将 `ask_user` 映射为 `AskUserQuestion`，利用 Orca transcript 的问题键匹配隐藏重复工具行，真实调用记录与其他客户端不受影响。取消路径新增问题级 `AbortController`：`question.resolved`、`cancel()`、`dispose()` 会 abort 挂起请求并由 ACP 发送 `$/cancel_request` 撤回 Orca 问题卡；修复 `answeredQuestions` 过早清理竞态，重复快照/事件只显示一张表单；问题表单与工具审批并发互不阻塞。`ask_user` 无独立超时配置，保持等待至回答或取消/停止。

**验证：** Python 全量 `632 passed, 3 skipped`（新增 RPC 多问题/选项描述/多选/自定义答案 round-trip）；ling-cli `169 passed`（新增 4 项 Orca 表单/去重/取消/并发测试并更新工具名断言）；真实 `ling acp` + 真实 sidecar（本地假 OpenAI provider）冒烟确认表单被接受、模型收到 `Pretty`/`Cover`/`Glossary`/`Keep it short`，以及 `session/cancel` 时发送 `$/cancel_request` 撤回挂起表单；Orca 源码离线回放确认 `acpFormElicitationPresentation`/`structuredQuestionCard`/`structuredQuestionAnswers` 往返、问题键匹配、重复 `AskUserQuestion` 工具行被隐藏。未执行 Orca UI 人工验收（需重启/新建会话）；sidecar 二进制未变，`ling-cli/dist` 已重建；未修改 Orca。

### 7.7 Plan 模式近似（P1，受 Orca 限制）

- [x] `7.7.1` 评估通过 `available_commands_update` 暴露 `/plan`（或内部计划模式提示）实现 Build/Plan 的 Ling 侧近似；确保不与普通用户文本冲突、不破坏工具权限与审批；记录与 Claude Build/Plan 选择器的差异。

**完成结果：** 已实现最小 `/plan` 开发计划模式（Orca/ACP）：`commands.ts` 暴露保留内置命令 `plan` 并按状态动态描述（进入/退出 Plan mode）；`bridge.ts` 支持 `/plan <task>` 进入并发送任务、裸 `/plan` 切换进入/退出并提示状态；Plan 状态通过 `session.setPlanMode` 持久化到 `sessions.plan_mode`（SQLite additive column），快照/恢复包含 `planMode`；Plan 模式注入 `create_plan`/`update_plan`、仅隐藏 `write_file`/`edit_file`，其它工具（命令/MCP/web/技能等）保留；`PLAN_MODE_POLICY` 限定开发计划格式（`1.` 起章节、复选框任务、设计事实源/状态/执行记录）；`PlanStore` 文件名改为 `YYYY-MM-DD-<slug>-development-plan.md` 并支持按 session 恢复当前计划。已核对 Orca 1.4.329 custom ACP 固定使用无 `interactionModes` 的 `GENERIC_ACP_DIALECT`，无法显示输入框 `× 规划` chip，记录为 Orca 限制；技术方案 skill 暂缓。

**验证：** Python 全量 `625 passed, 3 skipped`（工具裁剪、Plan prompt 格式、PlanStore 恢复、SQLite 迁移/持久化、RPC `session.setPlanMode` 校验）；ling-cli `145 passed`（`/plan` 切换/任务发送/恢复与 dynamic available_commands）；真实 `ling acp` + sidecar 冒烟确认 `/plan` 进入/退出通知与命令描述切换。Orca UI 人工验收待新会话/重启后进行；未修改 Orca。

## 阶段 8：会话生命周期、恢复与历史

### 8.1 Resume 与历史工具基线回归（P0）

- [x] `8.1.1` 回归现有 `session/resume`：重启 sidecar 恢复、历史工具不重发、缺失/错误 session ID、不同 workspace 隔离；补充端到端测试并记录旧会话无映射的限制。

**完成结果：** 已回归并固化现有 `session/resume`：bridge 恢复时登记历史工具/后台/标题/usage 基线，不将历史工具重发成新 `tool_call`/`tool_call_update`；恢复上下文、审批模式、Plan 模式和续聊正常。新增缺失/未知 session 错误测试并给出可操作错误；保留 sidecar 对 workspace 不匹配的明确拒绝；不同 workspace 的 `session.resume` 与 `session.list` 过滤已验证。真实 `ling acp` + 真实 sidecar 冒烟覆盖进程重启后 resume、历史工具不重发、标题恢复、错误 workspace/未知 ID，以及旧聊天无 ACP session ID 映射的文档限制（不迁移、不修改 SQLite）。**验证：** Python 全量 `634 passed, 3 skipped`；ling-cli `181 passed`；真实 Stage 8 sidecar 冒烟 `RESUME_OK`。Orca UI 人工验收待重启/新建会话后进行；未修改 Orca。

### 8.2 Portable fork / rewind 验证与修复（P0）

- [x] `8.2.1` 在 Orca 中验证 Ling 的 portable fork/rewind 行为，检查恢复后的上下文、工具基线、计划文件、附件和会话标题；修复 Ling 侧问题并补测试。

**完成结果：** 只读核对 Orca 源码确认 custom ACP 的 `fork`/`rewind` 使用 `portable` 机制：Orca 复制自己的 journal 并在首次发送时创建新的 Ling `session/new`，把历史作为独立前置上下文块（catch-up 或 provider handoff）放在用户消息前，不调用 Ling 原生 checkpoint 且不复用旧 Ling session。修复 Ling 标题问题：新增 `ling-cli/src/acp/orca-context.ts` 识别 Orca continuation 上下文，bridge 在新会话首轮吸收一次自动标题 snapshot，不发送 `session_info_update` 覆盖克隆/回退聊天已有标题，同时保持 `displayText` 为用户文本段并保留显式 `/rename`。验证恢复后的上下文/工具基线（新会话不重放历史工具）、计划文件隔离（新 Ling session 不绑定或覆盖源计划，另建计划文件；旧计划仍可恢复）、附件文件保留（`.agents/attachments` 不被改写，catch-up 仅携带路径引用）以及 Plan 模式不被 Orca portable 机制携带（新会话默认关闭，需 `/plan`）。**验证：** ling-cli 新增 3 项标题/上下文测试与计划隔离 Python 测试；真实 sidecar 冒烟 `PORTABLE_OK` 验证 catch-up 上下文进入模型请求、无自动标题覆盖、显式 `/rename` 生效且计划/附件文件未改动；未破坏普通 resume。Orca UI 人工验收待重启/新建会话后进行；未修改 Orca。

### 8.3 会话管理 ACP 能力（P1）

- [x] `8.3.1` 评估并实现 `sessionCapabilities.list`/`session/list`、`sessionCapabilities.close`/`session/close`、`sessionCapabilities.fork`/`session/fork`（仅声明语义可保证的能力）；与 `session/delete` 一起补充测试。

**完成结果：** `ACP_SESSION_CAPABILITIES` 增加 `list`/`fork`（保留 `resume`/`delete`/`close`）。实现 `session/list`（一次性 sidecar 调用 `session.list`，cwd 过滤，返回 `{sessionId,cwd,title?,updatedAt(ISO)}` 与 `nextCursor:null`，校验 cursor 类型）、`session/close`（父会话取消活动工作并 dispose 但不删除持久化历史，可再次 resume；子 ID 继续走 `closeChildSession`/`subagent.stop`；未知 ID 幂等返回 `{}`）与 `session/fork`（sidecar 新 RPC/storage 事务复制源 session 记录与已提交事件到新 session ID，分配新 event_id，复制标题/审批/Plan 状态，拒绝未知/活动/workspace 不匹配；AcpServer 建立新 bridge 并返回 configOptions/models）。Orca custom ACP 仍使用 portable fork/rewind；不虚假承诺原生 checkpoint 行为。**验证：** 新增 `acp-server.test.ts`（capabilities、list、fork 成功/失败、close 父/子/幂等/活动、resume 校验）、bridge `closeSession` 活动关闭测试、Python RPC `session.fork` 复制/守卫/隔离测试；真实 sidecar 冒烟 `FORK_OK`/`CLOSE_OK`/`ACTIVE_CLOSE_OK` 验证 fork 历史、list、停止与恢复。Orca 关闭/列表/探测流程人工验收待重启/新建会话后进行；未修改 Orca。

### 8.4 旧历史会话兼容评估（P2）

- [x] `8.4.1` 评估修复前无 ACP ID 映射的旧 Ling 会话的迁移/提示方案；如实现，必须不破坏现有 SQLite 记录，无法可靠关联时只提供文档说明。

**完成结果：** 评估结论：修复前没有 ACP session ID 映射的旧 Ling/Orca 聊天无法自动关联 Ling SQLite 会话，不做破坏性迁移或猜测性映射，旧 SQLite 记录与 Ling 客户端历史保持原样；`session/resume` 遇到 `Unknown session` 时由 bridge 返回可操作提示（可能已删除，或属于不支持 ACP resume 的旧聊天；请到 Ling 的 VS Code/TUI 历史打开），文档同步说明该限制。**验证：** ling-cli 新增旧/未知会话错误测试；真实 sidecar 冒烟确认未知 session 返回含“older chat”说明的明确错误且不影响后续正确 workspace resume；旧数据完整性由现有 Python 测试与不迁移实现保证。未修改 Orca。

## 阶段 8.5：提示词系统、简洁表达与 ling-self 下线（P0/P1，2027-01-02 追加）

> 设计事实源：技术方案第 5 章。用户明确偏好简洁高效；本阶段优先于 9.1 hooks。

### 8.5.1 提示词资产盘点与基线（P0）

- [x] `8.5.1.1` 盘点所有模型可见提示词：`ling/ling_agent/prompt.py`、`ling/ling_agent/tools/*.py` 工具描述、explore、compaction、Plan、`ask_user` 取消反馈、工具错误/后台通知、`ling_comment/prompt.py`、`ling-self`；在干净工作区以及 AGENTS、memory、skills、Plan mode、Orca/VS Code 等 fixture 下记录 section/字符数/工具 schema/宿主差异，形成设计第 5 章所需的基线。

**完成结果：** 新增只读基线脚本 `ling/ling_eval/prompt_baseline.py`，并在技术方案 5.3（5.3.1–5.3.5）记录完整盘点：`prompt.py` 全部 20 个常量、36 个可能注册工具（描述/参数 JSON/源文件，含动态 MCP 模板）、explore 5 工具、compaction、`ling_comment`、用户选区/附件包装、斜杠技能展开、Orca portable 上下文标记、工具反馈/后台通知，以及 `ling-self` 源与打包副本差异。固定 fixture 连续两次运行输出字节一致（JSON SHA-256 `9c8b3cb106e11243cbb018a6832375285360c622450e0916128f55dee8f55d68`）；clean Orca 主提示词 11,700 字符/26 工具（描述 4,591、参数 JSON 6,438、定义 JSON 12,572），并量化 AGENTS（+125）、memory（+867）、skills（Orca +1,706/VS Code +3,098）、Plan（+1,097）及 Orca/VS Code 差异；`ling-self` 源 4,795 字符/121 行与打包旧版 4,291 字符/119 行内容不一致。**验证：** `.venv/bin/python -m ling_eval.prompt_baseline` 运行成功且两次输出一致；未修改运行时代码、提示词或技能，未修改 Orca。

### 8.5.2 主提示词分层与简洁行为重构（P0）

- [x] `8.5.2.1` 重构主提示词：拆分稳定核心、工具描述、动态上下文、模式/host 层；删除历史任务过拟合 `CORE_RULES`；补充通用自主推进、对已授权操作不重复询问、简洁表达与自包含最终回答、steering、压缩后续作、验证与失败披露；明确用户/项目指令/memory/skill/安全优先级；稳定前缀在前并兼容现有 provider。

**完成结果：** `ling/ling_agent/prompt.py` 主提示词按三层重组并保持单一 `system_prompt`（兼容现有 provider）：稳定核心（surface-neutral `IDENTITY`、`OPERATING_PRINCIPLES`、`PRECEDENCE_POLICY`、`DURABLE_MEMORY_POLICY`、`COMMUNICATION_POLICY`、`COMPLETION_POLICY`、`SAFETY_POLICY`）→ 动态上下文（`Environment` 含 Surface、项目指令/memory/skills、动态 `TOOL_POLICY`）→ 模式/host/feature 层（Orca/Plan/Subagent/Browser/Computer/Web/MCP/Inline/User context/Ask）。删除旧 `CORE_RULES` 的下载/checksum/wheel/proxy 等历史补丁，新增自主推进、已授权不重复询问、拒绝后调整、steering、压缩续作、验证/失败披露、简洁表达（自我介绍只答所问、不营销/不倾倒能力、最终回答简洁但自包含）和明确优先级（安全/权限 > 当前用户指令 > 项目指令 > durable memory > skill > 默认风格）；同步更新 `SKILL_POLICY`/`MEMORY_POLICY` 冲突口径。工具描述/条件策略/子提示词、`ling-self` 仍按计划留给 8.5.3/8.5.4。**验证：** Python 全量 `636 passed, 3 skipped`；`test_ling_agent_prompt.py` 更新/新增分层、稳定前缀跨 surface/AGENTS/memory/skills/Plan 一致性、过拟合移除、优先级、简洁行为、steering/压缩、授权测试；`prompt_baseline.py` 重构后基线稳定前缀 5,708 字符且所有 fixture 哈希一致，clean Orca 12,572/VS Code 12,688；sidecar 重建并同步两份副本（SHA-256 `dc7d0af7833f536bbe1238bf75d0b60f6bd1aa441bdd5bc78c48c20207caf969`）；未改 Orca。

### 8.5.3 工具描述、条件策略与子提示词整理（P0）

- [x] `8.5.3.1` 将工具点对点规则迁入工具描述并去重；`TOOL_POLICY` 只保留通用路由；MCP/Web/Browser/Computer/ask/subagent/skills 策略按当前工具与 surface 条件注入；移除 Orca 中的 VS Code 文案；统一 memory 与 AGENTS/CLAUDE 边界及全局 memory 例外；审计并对齐 explore、compaction、Plan、ask 取消反馈、工具反馈和 `ling_comment`。

**完成结果：** `TOOL_POLICY` 缩为通用探索/工具使用原则（2,641→912 字符），`MCP_POLICY` 按 `mcp_*` 工具条件注入；精简 `SUBAGENT/BROWSER/COMPUTER/WEB/SKILL/ASK` 策略并按工具/ surface 条件注入，移除 Orca 的 VS Code 文案和过时 approval 口径；明确 AGENTS/CLAUDE 走文件工具、memory 走 memory 工具、全局 memory 为工作区外例外。点对点规则迁入 files/commands/questions/skills/subagents/memory/web/MCP/computer 工具描述（read 先读/截断/文档、write/edit 精确与最小改动、run_command task card/background/timeout/非破坏性、ask_user 决策边界/取消、load_skill 只读与优先级、subagent 委派边界、memory frontmatter/不存 secret/确认删除、web untrusted/来源等），computer/MCP/memory 移除不符合当前审批实现的声明。explore/compaction/Plan/ask 取消/后台通知/`ling_comment` 子提示词已对齐证据、优先级、steering 与简洁规则；read guard/spill/命令超时/审批反馈审计确认无需改文案。**验证：** Python 全量 `641 passed, 3 skipped`；`ling-cli` `181 passed`；新增/更新 prompt 测试覆盖条件策略、Orca 无 VS Code 文案、工具描述点对点规则、memory 边界、子提示词对齐；`prompt_baseline.py` 确定性快照 SHA-256 `3186e62e195e3567b95c44597620b6026358d8647c97f47d83cb3342c6587b43`：稳定前缀 5,876 字符（hash `51fd92c1f16a20eff637def78da1cf0bb1f5f6edbf2d27c6d9745531cc18e3c1`），clean Orca 10,458/VS Code 10,162（Orca prompt+tools 24,551，较 8.5.2 -593），36 工具描述 9,259（+1,319）、定义 JSON 23,075（+1,319），参数 JSON 不变 11,665；sidecar 重建两份一致（SHA-256 `2e14aefb69cc04d1d7a5ec22a45ed38930f3908d0a726de808f356e649c4ac9b`）；未改 TS 源码、未改 Orca。

### 8.5.4 `ling-self` 下线、清理与同步（P0，2027-01-02 用户确认改为下线）

- [x] `8.5.4.1` 下线 `ling-self`：删除 `.agents/skills/ling-self` 与 `ling-vscode/resources/skills/ling-self`，从 `sync-skills.mjs` 移除；在 `skill_sync.py` 清理未本地修改的旧全局托管副本并保留用户手改版本；补同步清理单测。
- [x] `8.5.4.2` 清理仓库引用（README、AGENTS、ling-vscode README、测试占位名、`prompt_baseline.py`），补“非内置技能”测试并验证稳定核心仍只答所问/默认简短；确认本机旧托管副本清理且 Orca 新会话行为验收记录。

**完成结果：** 已直接下线 `ling-self`，不再保留精简版；内置技能现为 7 个（`pdf`、`pptx`、`docx`、`inline-visualization`、`browser-bridge`、`frontend-design`、`computer-use`）。删除源与打包副本、移除 `sync-skills.mjs` 注册项；`skill_sync.py` 新增 `removed` 与旧托管副本清理（仅 `source: ling` 且 tree hash 与 manifest 一致才删除，本地修改保留），本机实际同步 `removed=['ling-self']` 且保留本地修改的 `inline-visualization`，`~/.agents/skills/ling-self` 已移除。更新 README/AGENTS/ling-vscode README、测试占位名与 `prompt_baseline.py`（报告 `ling_self.removed: true`）；补充 `ling-self` 非内置与清理/保留单测。**验证：** Python 全量 `644 passed, 3 skipped`；`ling-cli` `181 passed`；`ling-vscode` 全量测试/typecheck/build 通过；skills fixture Orca 提示词 11,824（-91）/VS Code 12,920（-91），稳定前缀 5,876 不变，基线 JSON SHA-256 `fa6c4c21e9d07110ec892d934355b6eabcbeac1315339f985e793b5284202316`；sidecar 重建两份一致（SHA-256 `58c78923ddc6f454e2f95d73237db5ea4a54b8080eb275ac2a6e07dbc66f3d7c`）；未改 Orca；Orca 新会话“你是谁”简短人工验收待用户执行。

### 8.5.5 提示词预算、截断、缓存与诊断（P1）

- [x] `8.5.5.1` 用 section 预算/优先级替代尾部硬截断，保障核心与安全规则不被截掉；限制 AGENTS/CLAUDE、memory、skills、MCP 等动态内容并输出诊断；保持稳定前缀可缓存并补前缀/动态差异测试；补 prompt 组成报告与 `/context` 兼容（如需要）。

**完成结果：** `prompt.py` 改为 `PromptSectionInfo`/`PromptDiagnostic`/`PromptAssembly.report()` 的 section 级组装：稳定核心永不截断（超总预算时保留核心并记录 `core_exceeds_budget`），单 section 上限为 AGENTS/CLAUDE 20k、memories 12k、skills index 12k、tool policy 8k、MCP policy 4k，技能索引省略/描述缩短记录 `skills_index_truncated`；全局剩余预算按稳定核心 → 环境/工具/模式策略 → 项目指令 → memory → skills 优先级分配，记录 `section_truncated`/`section_dropped`。稳定核心去除可选工具名硬编码，稳定前缀 5,800 字符且所有 fixture 一致；`CodingAgent.prompt_report()` 与 `session.contextBreakdown.prompt` 增量返回组成/诊断报告，`/context` OMP 文本格式保持不变。**验证：** Python 全量 `649 passed, 3 skipped`；新增核心超预算保护、单 section 截断、全局优先级、技能索引诊断、报告结构、RPC `prompt` 字段测试；`prompt_baseline.py` 两次运行一致（JSON SHA-256 `af7f69332eef7f89b6839c171cfc6a33ab04f7b87e8ee64461f2313ebb65b849`），clean Orca 10,382/VS Code 10,086、stable hash `6f68cef4cffe1a0995093acaebf5619e037f1cd4760ddf03dc6c4e62e78399fb`；sidecar 重建两份一致（SHA-256 `288710a50c459b448a0b0f621bcc9239addd39d582ce296f4690408221c3e9c5`）；未改 Orca。

### 8.5.6 提示词评测、文档与验收（P1）

- [x] `8.5.6.1` 建立提示词 fixture/snapshot 与轻量模型场景评测（DeepSeek/GPT）：自我介绍简短性、普通任务简洁性、先读后改、验证、拒绝/阻塞、Plan、skills、memory、子代理、无工具环境不产生幻觉；记录改前/改后回答长度与关键行为，必要时增加可回退的模型表达 profile（不改变行为契约）。
- [x] `8.5.6.2` 同步 README、AGENTS、CHANGELOG、`ling-self` 下线状态与设计第 5 章；更新本阶段完成结果和执行记录。

**完成结果：** 新增 `ling/ling_eval/prompt_eval.py`（离线 10 场景全通过；可选 `--live` 读取本机 Ling 配置的 DeepSeek/GPT，密钥不打印）与 `ling/tests/test_ling_agent_prompt_evals.py`。DeepSeek 4 个 live 场景通过（自我介绍 75、简洁解释 67、Plan 315、无工具 185 字符）；GPT-5.6-sol 在 25s/45s 超时并如实记录，未伪造结果/未加模型 profile。文档同步 README/AGENTS/ling-vscode README/CHANGELOG/ling_eval README 与设计 5.12。**验证：** Python 全量 `649 passed, 3 skipped`；`ling-cli` `181 passed`；`ling-vscode` 全量测试/typecheck/build 通过；`prompt_eval.py` 离线 exit 0；sidecar SHA-256 `288710a50c459b448a0b0f621bcc9239addd39d582ce296f4690408221c3e9c5`；Orca 新会话人工行为验收待用户执行。

## 阶段 9：Claude 专属能力、超越项与 Orca 边界

### 9.1 可配置 Hooks（P2）

- [x] `9.1.1` 设计并实现 `.agents` 下的 hooks（会话/工具/停止等事件，超时、失败隔离、安全说明与日志脱敏）；与 TUI/VS Code/ACP 一致；补测试和文档。

**完成结果：** 新增 `ling/ling_agent/hooks.py` 并接入 `CodingAgent`：`.agents/hooks.json` 支持 `session_start`/`user_prompt_submit`/`pre_tool_use`/`post_tool_use`/`stop`/`session_end`，stdin JSON payload、每 hook 默认 5s/上限 30s 超时（`run_command_process` 终止进程树）、错误/超时/无效输出 fail-open 隔离；`pre_tool_use` 支持 JSON `deny` 或 exit 2 拒绝（在 read guard 后、approval 前），`stop` 支持最多一次 `continue`。工作区 hooks 需 `.agents/settings.local.json` `hooks.enabled: true` 或 `LING_WORKSPACE_HOOKS=1` 信任，`LING_HOOKS_ENABLED=0`/配置 `enabled:false` 禁用；运行日志写 gitignored `.agents/hooks.log` 并对已知 secret/Bearer/API key/URL 凭据脱敏，不记录原始 stdin/prompt/tool output。**验证：** 新增 `test_ling_agent_hooks.py` 7 项覆盖顺序、超时、错误隔离、redaction、matcher、deny/continue、CodingAgent 生命周期与拒绝早于审批、SessionService 跨入口未信任/禁用/启用；Python 全量 `656 passed, 3 skipped`；`ling-cli` `181 passed`；`ling-vscode` 全量测试/typecheck/build 通过；sidecar 重建两份一致（SHA-256 `26241420a8a15c3388549ee07fee7a7b32a7f6bdd594851b0563c6789c6ac415`）；文档同步 README/AGENTS/ling-vscode README/CHANGELOG 与设计第 15 节；未修改 Orca。

### 9.2 自定义命令/轻量插件（P2）

- [x] `9.2.1` 设计 `.agents/commands` 或类似 prompt 命令扩展，支持参数并接入 `available_commands_update` 与 slash 分发；补测试/文档。

**完成结果：** 新增 `ling/ling_agent/commands.py`，加载工作区 `.agents/commands/*.md` 与全局 `~/.agents/commands/*.md`（`LING_GLOBAL_COMMANDS_ROOT` 可覆盖，工作区覆盖全局），解析 `description`/`argument-hint` frontmatter，支持 `$ARGUMENTS`/`${ARGUMENTS}`/`$1` 占位符与截断，跳过保留名/非法名/空正文/超大/不可读文件并输出诊断。sidecar 新增 `commands.list`/`commands.load` RPC，`CodingAgent.prompt` 在技能前展开一次并保留原始 `displayText`。ACP `commands.ts`/`bridge.ts` 将自定义命令接入 `available_commands_update`（内置 > 自定义 > 技能），`/name args` 走 `commands.load` 展开；旧 sidecar 无 `commands.list` 时降级不打断技能。TUI `/` 菜单并行加载自定义命令与技能并转发原始 slash 文本；VS Code 保持原始文本由 sidecar 展开。README、AGENTS、ling-cli/ling-vscode README、CHANGELOG 与设计第 16 节已同步。

**验证：** 新增 Python `test_ling_agent_custom_commands.py` 4 项与 RPC `commands.list`/`commands.load`/`session.start` 同名技能冲突测试；TS `acp-commands.test.ts`/`acp-bridge.test.ts`/`app.test.tsx` 覆盖优先级、占位符、截断、缺失加载、旧 RPC 降级、TUI 菜单/转发；真实 `ling acp` + sidecar 冒烟确认 `available_commands_update` 含自定义 `review` 命令与 `input.hint`；Python 全量 `661 passed, 3 skipped`；`ling-cli` `188 passed`；`ling-vscode` 全量测试/typecheck/build 通过；sidecar 重建两份一致 SHA-256 `4ee40cc06e4bce3fca5fb3938cfad945f9738afa5bf5843d32575a6accdc79e2`；未修改 Orca。

### 9.3 MCP resources/prompts/apps 评估（P2，2027-01-02 用户确认跳过）

- [x] `9.3.1` 评估 Ling 使用 MCP resources/prompts 的可行性与 Orca MCP apps 限制；如实现，优先以工具/命令方式提供并记录 Orca 面板限制。

**完成结果：** 已评估并决定跳过实现（2027-01-02 用户确认）：不修改运行时代码。实测 Ling 自有 MCP 仅 `techspec`（3 个工具）与 `confluence`（20 个工具）：两者 `resources/list`、`resourceTemplates/list`、`prompts/list` 均为 0；`confluence` 虽声明 `io.modelcontextprotocol/ui` 扩展能力，但没有 `ui://` 资源或工具 UI 元数据，实际无 MCP Apps；`techspec` 虽声明 resources/prompts 能力，但列表为空。当前接入没有真实 resources/prompts/apps 使用场景，先不实现；未来若 Ling 接入确有 resources/prompts 的 MCP server 且出现实际需求，再按“工具或斜杠命令 + 轻量读取”评估接入；MCP Apps 继续记录为 Orca custom ACP / TUI 宿主限制。

**验证：** 通过 MCP 客户端实测 `techspec` 与 `confluence` 的 `initialize` capabilities、`list_tools`、`list_resources`、`list_resource_templates`、`list_prompts` 与工具 `_meta`；确认无 resources/prompts/实际 Apps。结论记录于设计文档 6.3；运行时、测试与 sidecar 未改动（沿用 Python `661 passed, 3 skipped`、`ling-cli` `188 passed`、sidecar SHA-256 `4ee40cc06e4bce3fca5fb3938cfad945f9738afa5bf5843d32575a6accdc79e2`）；未修改 Orca。

### 9.4 Prompt suggestions / 账号用量 / 成本展示边界（P2，2027-01-02 用户确认跳过）

- [x] `9.4.1` 核对 Orca 是否有 custom ACP 可用的 prompt suggestions/usage 通道；`usage_update` 在有可用成本数据时发送 `cost`（无数据不伪造）；文档记录账号配额/prompt suggestions 限制。

**完成结果：** 已核对 Orca 1.4.329 源码与安装包并决定完全跳过实现（2027-01-02 用户确认），不修改运行时代码。Prompt suggestions：Orca 宿主支持为 ACP/custom ACP 聊天生成建议，但走自身 opt-in fallback（`chat.promptSuggestionsForOtherAgents` 默认关闭，且需开启「建议的提示词」），由启用的预测 agent（Claude/Codex/Antigravity/OpenCode/Grok 等，默认 auto）额外请求预测，不是 Ling 提供；Ling custom ACP 不能作为预测器，也没有 ACP 字段可发送建议，因此 Ling 侧无需实现。单会话成本：ACP `UsageUpdate` schema 有 `cost: {amount, currency}`，但 Orca 的 `acpWindowUsage` 只保留 `used`/`size` 并丢弃 `cost`，无单会话成本 UI；Ling 也没有模型价格/成本数据，因此不发送伪造 `cost`。账号用量/配额：Orca 会话内账号卡仅支持 codex/claude/antigravity，API spend 只覆盖固定内置 provider，无 custom ACP 注入通道，无法显示 Ling 的 DeepSeek/Sub2API 余额或配额。结论记录于设计 11 与 17 节；不实现 `usage_update.cost` 或账号 quota 通道。

**验证：** 只读核对 Orca 源码（`structured-prompt-suggestion-controller.ts`、`prompt-suggestion-eligibility.ts`、`prompt-suggestion-sidecar-cli-env.ts`、`native-chat-appearance-settings.ts`、`acp-context-usage.ts`、`acp-protocol.generated.ts`、`agent-session-account-usage.ts`、`api-spend.ts`）及 Orca 1.4.329 安装包；确认设置默认值与 `usage_update.cost` 忽略行为。仅文档改动，运行时/测试/sidecar 未改动（沿用 Python `661 passed, 3 skipped`、`ling-cli` `188 passed`、sidecar SHA-256 `4ee40cc06e4bce3fca5fb3938cfad945f9738afa5bf5843d32575a6accdc79e2`）；未修改 Orca。

### 9.5 Steering inject / background wakeup / 原生 checkpoint 边界（P2，2027-01-02 用户确认跳过）

- [x] `9.5.1` 只读核对 Orca generic ACP 是否存在可行的 Ling 侧扩展点；若无，记录为需要 Orca 变更的限制/上游提案，不做不兼容 hack。

**完成结果：** 已只读核对 Orca 1.4.329 源码与安装包并决定跳过实现（2027-01-02 用户确认）；三项在 generic custom ACP 下均无可行的 Ling 侧扩展点，仅记录限制与上游提案，不实现不兼容 hack：1) Steering inject：Orca 有共享 `_session/steering` 扩展，但仅接入 Copilot/OMP/OpenCode 等特定 dialect（或 Antigravity `promptSteers`）；custom ACP 固定 `GENERIC_ACP_DIALECT`，Ling 在 `initialize._meta.steering.supported` 声明不会被 generic dialect 读取，Orca 能力保持 `steering: 'queue'`，仍需 Orca 为 generic dialect 启用共享 steering 扩展或提供配置。2) Background wakeup：`GENERIC_ACP_DIALECT` 没有 `reactiveWakeups`/`wakesOnBackgroundExit`/`toolBackgroundTasks`/`backgroundTaskStop`/`canOutliveTurn`/`inTurnBackgroundExecute`/`agentTaskKill`；Orca turn 结束后结算运行中工具，thread-scoped assistant 通知只显示消息，不会开启新 turn 或生成原生后台任务行/Stop；Ling 侧无法触发 Orca wake turn，需 Orca 为 generic ACP 定义并支持后台任务/反应式唤醒协议。3) 原生 checkpoint：Orca 对 ACP agent 固定 `fork: 'portable'`、`portableRewind: true`，只有 Claude/Codex/Muse 等原生 structured lane 使用 `fork: 'checkpoint'`；Ling 已实现 ACP `session/fork` 与 portable fork/rewind 边界，但 custom ACP 无字段可切换到 Orca 原生 checkpoint。提案与细节记录于设计第 18 节；未修改 Orca 或 Ling 运行时代码。

**验证：** 只读核对 Orca 源码 `custom-acp-launch-spec.ts`（固定 `GENERIC_ACP_DIALECT`）、`acp-dialect.ts`（generic dialect 仅含 clientCapabilities/childSessionStop/notification/toolSubagents）、`acp-structured-agent-definitions.ts`（steering capability 与 portable fork/rewind）、`acp-steering-dialect.ts`（共享 `_session/steering`）、`acp-agent-turns.ts`（`reactiveWakeups` gate）及 Orca 1.4.329 安装包对应逻辑；设计文档新增第 18 节。仅文档改动，无运行时/测试/sidecar 变更（沿用 Python `661 passed, 3 skipped`、`ling-cli` `188 passed`、sidecar SHA-256 `4ee40cc06e4bce3fca5fb3938cfad945f9738afa5bf5843d32575a6accdc79e2`）；未修改 Orca。

### 9.6 macOS computer use / 浏览器桥增强（P2，2027-01-02 用户确认跳过）

- [x] `9.6.1` 评估将 `computer_*` 扩展到 macOS 或增强现有 `browser_bridge` 的可行性、权限与安全边界；如立项，先更新设计再实现。

**完成结果：** 已跳过实现（2027-01-02 用户确认）：在 Orca 场景下，Orca surface 已隐藏 Ling 自带的 `browser_bridge` / `computer_*` 工具及 `browser-bridge` / `computer-use` 技能，直接使用 Orca 提供的 `orca-cli` / `orca-computer-use` 共享技能与 CLI 能力即可，无需扩展 Ling 的 macOS computer use 或浏览器桥；VS Code/TUI 保留现有能力，本轮不新增。未修改运行时、测试或 sidecar。

**验证：** 架构与 Orca surface 过滤既有实现一致（`LING_SURFACE=orca` 隐藏自有 browser/computer 工具与技能，改走 Orca 共享技能）；本项仅文档记录跳过，无运行时改动；未修改 Orca。

### 9.7 Prompt/上下文体验超越项（P2）

> 提示词内容与简洁表达优化见阶段 8.5；本节只做上下文能力增强。

- [x] `9.7.1` 评估并实现 Ling 相对 Claude 的优势增强：`@file` 提及解析、选区/当前文件上下文、大文档/PDF 提取、图片理解、代码检索引用展示等（按收益排序分小项实施）。

**完成结果：** 按收益评估后实现 `@file` 提及解析（最高价值缺口）：新增 `ling/ling_agent/mentions.py`，sidecar 从原始用户文本（优先 `displayText`，否则展开前的 prompt）解析 `@path` / `@"path with spaces"`，支持工作区相对路径与工作区内绝对路径、中文/英文标点截断，忽略邮箱、行内/围栏代码、缺失/越界路径，去重后最多 8 个；在用户消息末尾追加 `Referenced files (read text with read_file; use extract_document_text for PDF/DOCX/PPTX):` 块（相对+绝对路径），并把文件加入 `active_paths`，不改变 `displayText` 和会话标题。Orca generic custom ACP 的 `linksFileMentions` 为 false（仅 OpenCode/DSH/Gemini 等 dialect 发送 resource_link），此前 `@file` 仅作为普通文本；现在 Orca ACP、TUI、VS Code 由 sidecar 统一解析。其余子项评估为已有能力：选区/当前文件上下文（VS Code selections/activePaths 与 Orca prepended context 保留）、PDF/DOCX/PPTX 大文档提取（`extract_document_text` + Orca `Read` 映射 + mention 提示）、图片理解（ACP image capability 与 vision 校验）、代码检索引用（`search_codebase`/`grep` 返回 path/line range，Orca 映射 search）；本轮不重复改动。README、AGENTS、ling-vscode README、CHANGELOG 已同步。

**验证：** 新增 `ling/tests/test_ling_agent_mentions.py` 3 项（过滤规则、绝对/相对路径与引号空格、上限/格式）及 RPC `test_rpc_prompt_resolves_file_mentions_from_raw_user_text`（普通 prompt 与 raw `display_text` 两条路径、标题不变）；Python 全量 `665 passed, 3 skipped`；`ling-cli` `188 passed`；`ling-vscode` 全量测试/typecheck/build 通过；sidecar 重建两份一致 SHA-256 `3f18114e6414d3986280983f15161fe6704201093faad2da7d3552491ede07c8`；未修改 Orca。

### 9.8 性能与成本优化（P2）

- [x] `9.8.1` 对共享技能加载、MCP 懒启动、长历史、实时输出、大附件等做基准和优化，确保新增能力不显著拖慢会话启动或工具更新。

**完成结果：** 新增 `ling/ling_eval/perf_benchmark.py` 固定基准覆盖 timeline（400 轮/1600 committed/1200 items + 2000 stream deltas）、prompt（100 个 memory、27,863 字符）、技能加载、基础工具构建、MCP 懒启动（缓存 manifest、0 连接）和 4 MB 附件 `read_image`。实现两项优化：1) `TimelineProjector` 增加 `_items_by_id`/`_index_by_id` O(1) 查找与替换，避免长历史流式更新线性扫描；`snapshot()` 改为按 item 类型浅拷贝并使用 `replace` 仅深拷贝可变字段（tool arguments/details、approval request、background tasks、usage copy），保持快照隔离。2) `memory.py` 为已解析 memory 文件增加 `(mtime_ns, size)` stat 缓存（上限 512、变更自动失效），避免每轮重复读取/解析全部 memory。基准（前后）：timeline push 31.9→11.0 ms（-65%）、snapshot 16.8→6.5 ms（-61%）、prompt build 9.53→1.82 ms（-81%），prompt 输出字符不变 27,863；技能加载 ~0.87 ms、基础工具构建 ~0.026 ms、MCP 懒启动 ~0.18 ms 且 `connections=0`、4 MB 附件读取 ~8.5 ms 均无退化。新增 timeline 长流索引/快照隔离与 memory 缓存失效测试；Python 全量 `668 passed, 3 skipped`；`ling-cli` `188 passed`；`ling-vscode` 全量测试/typecheck/build 通过；sidecar 重建两份一致 SHA-256 `610432dbfbcd4d7d62aceb3247b391c9e051e7923d4575926dd921b61d603821`；未修改 Orca。

**验证：** 基准脚本 `cd ling && .venv/bin/python -m ling_eval.perf_benchmark` 前后数据对比及上述回归测试通过；长历史/大附件边界测试与既有输出测试通过。

## 阶段 10：验证、文档与发布

### 10.1 ACP 协议回放与真实 sidecar 冒烟（P0）

- [x] `10.1.1` 建立/扩展 ACP fixture/replay 测试和真实 sidecar JSON-RPC 冒烟脚本，覆盖 initialize、session/new、resume、prompt 图片、commands、usage/title/compaction、tool updates、session/delete 等；保证测试可重复、无真实外部 API 依赖。

**完成结果：** 新增 `ling-cli/src/tests/fixtures/acp-session-replay.json` 与 `ling-cli/src/tests/acp-replay.test.ts`：通过 `AcpServer` 重放 fixture 的 session snapshot、stream delta、tool 更新、usage/title、commands、compaction 与 delete，断言 ACP `available_commands_update`、`session_info_update`、`agent_message_chunk`、`tool_call`/`tool_call_update`、`usage_update`、`compaction_update` 和 `session/delete`。新增 `ling/ling_eval/acp_smoke.py`：启动真实 `ling acp` + 内置 sidecar + 本地假 OpenAI-compatible provider（无外部网络/真实 key），覆盖 initialize、session/new、图片 prompt、工具调用、custom command + `@file` 提及、`/compact`、进程重启后的 session/resume 与 session/delete。

**验证：** `cd ling-cli && npm test` → `189 passed`（含 replay fixture 测试）；`cd ling && .venv/bin/python -m ling_eval.acp_smoke` → `ACP SMOKE PASSED`（commands/image_prompt/title_usage/tool_updates/custom_command_mention/compaction/resume/delete 全部通过）；脚本可重复运行、无真实外部 API 依赖。

### 10.2 Orca 1.4.329 人工 UI 验收（P0）

- [x] `10.2.1` 按功能清单在 Orca 1.4.329 中验收：工具卡（含既有 0.4.2）、图片输入、slash 技能/`/compact`、usage 环、标题、任务清单/计划、子代理、实时输出、审批展示、MCP、会话恢复/删除/fork；记录每项通过/失败/限制。

**完成结果：** 已在用户打开的 Orca 1.4.329 Ling 对话（工作区 `geekseek-tong-flow`，DeepSeek Flash High，验收后标题 `10.2 验收`）完成本轮人工 UI 验收：
- 工具卡（含既有 0.4.2）：`read_file`、`TodoWrite`、`Task`、`CreatePlan`、`mcp_list_servers`、`run_command` 均正常显示并完成。
- 图片输入：在 Orca 输入框粘贴 1x1 PNG 并发送文本，Ling 收到 `[Image #1]` 并返回 `IMAGE_UI_OK`。
- slash 技能/命令：`/pdf` 展开技能并返回 `SKILL_OK`；`/context` 输出 OMP 格式分类；`/rename 10.2 验收` 更新标题；`/plan` 进入/退出正常；`/compact` 返回 `Context compacted.`。
- usage 环/标题：截图可见底部 token 用量指标；`/context` 显示 `950000 tokens (2% used)`；Orca 标签页与 `agent list` 标题均为 `10.2 验收`。
- 任务清单/计划：`TodoWrite` 创建并更新两项任务；Plan 模式下 `CreatePlan` 保存 `.agents/plans/2027-01-02-agents-md-存在性只读核验开发计划-development-plan.md` 并返回步骤，随后退出 Plan 模式并清理测试计划文件。
- 子代理：`spawn_subagent` 映射为 `Task`，子代理完成并返回根目录前 3 个文件。
- 审批展示：`run_command` 触发 `允许 run_command？` 审批卡，点击 `Allow once` 后执行 `printf SMOKE_APPROVAL`，返回退出码 0 与输出；界面显示“你已允许 run_command”。
- MCP：`mcp_list_servers` 返回 `confluence`、`techspec` 2 个服务器。
- 限制/未在本轮人工 UI 执行：会话恢复/删除/fork 的 Orca UI 菜单动作未点击（避免删除/分叉用户当前聊天；对应 ACP 协议与实际 sidecar 路径已由 10.1 fixture/冒烟和 8.x 自动测试覆盖）；实时输出逐帧视觉未单独截图（自动化 `tool.output`/`message.delta` 测试覆盖）。无失败项。

**验证：** 验收通过 `orca agent send/wait/read`（聊天记录含 user/assistant/tool/approval 条目）、Orca 内嵌窗口截图（`orca computer`，未泄露敏感信息）与 `orca agent list` 标题状态记录；未修改 Orca；测试生成的计划文件已清理。

### 10.3 全量回归（P0）

- [x] `10.3.1` 运行 Python、`ling-cli`、`ling-vscode` 全量测试与构建，覆盖 TUI/VS Code/ACP 兼容；记录精确命令与结果（包括已知环境性 warning/失败，不能只写“通过”）。

**完成结果：** 阶段收尾全量回归：`cd ling && .venv/bin/python -m pytest tests -q` → `668 passed, 3 skipped`；`cd ling-cli && npm test` → `189 passed`；`LING_PYTHON_PATH=/Users/guyi/ling-agent-vscode/.venv/bin/python npm --prefix ling-vscode test` → `Ran 93 tests in 7.965s OK`，typecheck/extension/webview build 通过；`cd ling-cli && npm run build` 通过；`cd ling && .venv/bin/python -m ling_eval.acp_smoke` → `ACP SMOKE PASSED`。已知非失败 warning：webview Vite 构建提示 `Some chunks are larger than 500 kB after minification`（既有构建提示，不影响构建结果）。无测试失败项。

**验证：** 上述命令与统计已记录到执行记录；TUI/VS Code/ACP 兼容路径与新增 9.x 能力回归全部通过。

### 10.4 构建产物同步（P0）

- [x] `10.4.1` 每次涉及 sidecar/CLI 的批次完成后重建 `ling-cli/dist`、`ling-vscode/resources/sidecar/ling-sidecar`、`ling-cli/vendor/darwin-arm64/ling-sidecar`，校验复制一致并记录哈希。

**完成结果：** 已重建 `ling-cli/dist`（`npm --prefix ling-cli run build`；`ling-cli/dist/index.js` SHA-256 `5b9daa39ecbabdb223497b563f0b79331427f57b3e4f009a81ecdaec9834672c`），并校验两份 sidecar 一致：`ling-vscode/resources/sidecar/ling-sidecar` 与 `ling-cli/vendor/darwin-arm64/ling-sidecar` SHA-256 均为 `610432dbfbcd4d7d62aceb3247b391c9e051e7923d4575926dd921b61d603821`。`ling-vscode` 测试与扩展构建通过。

**验证：** 两份 sidecar 存在且 SHA-256 一致；`ling-cli/dist` 为最新构建；Orca/CLI 使用更新后的产物（Orca 已打开会话需重启/新建以加载新进程）。

### 10.5 文档与迁移说明（P0）

- [x] `10.5.1` 同步更新调研/设计/计划文档、README/AGENTS/配置清单/DSH 接入说明（涉及处）、目录迁移与 MCP 安全说明、Orca 已知限制清单；确保文档不泄露 key/凭据。

**完成结果：** 已同步调研/设计/计划文档、README、AGENTS、ling-cli/ling-vscode README、CHANGELOG、LING_TUI_DESIGN 与 `ling/ling_eval/README`：修正 macOS/Linux 配置路径与 sidecar 名称、终端平台支持测试说明、移除 `ling-self` 清单、补充 Orca custom ACP 限制清单与自定义命令/`@file`/基准/ACP 冒烟说明，并补充 Orca 打包 `orca-chat-visuals` 适配与 scratch 写入边界。扫描文档中的本地链接与凭据样式文本，未发现 key/凭据泄露。

**验证：** 文档与实际实现路径/行为一致；无敏感信息；本地链接可读。

### 10.6 安全与性能评审（P1）

- [ ] `10.6.1` 在阶段收尾时进行一次独立/Codex 只读评审，重点检查附件路径、MCP 凭据、workspace 配置信任、增量输出性能、协议兼容性；按发现修复并更新本计划。

**验证：** 评审发现已修复或记录为已知限制；最终测试结果更新。

**阻塞记录：** 2027-01-02 用户确认暂时无法执行：Codex 模型暂不可用；待可用后补做独立/Codex 只读评审。当前阶段核心改造与验证已收尾。

### 10.7 Orca 打包可视化 skill 适配（2027-01-02 追加，P0）

- [x] `10.7.1` 适配 Orca 打包的 `orca-chat-visuals`：CLI 从 `ORCA_CLI_COMMAND` 推导 skill root、从 `ORCA_USER_DATA_PATH` + `ORCA_AGENT_SESSION_ID` 推导 chat scratch；sidecar 加载该技能、注入 Orca visuals 提示策略，并仅允许向 scratch 目录写入，输出 `::orca-visual`；不修改 Orca。

**完成结果：** 新增 `ling/ling_agent/orca.py`（环境校验与 `orca-chat-visuals`/scratch 上下文）。`ling-cli/src/config.ts` 在 Orca surface 从 `ORCA_CLI_COMMAND`（含 realpath）向上定位 `native-chat-visuals/skills/orca-chat-visuals/SKILL.md` 并设置 `LING_ORCA_SKILLS_ROOT`，按 `sha256(sessionId).hex[:32]` 在 `ORCA_USER_DATA_PATH/chat-scratch/` 创建 0700 目录并设置 `ORCA_CHAT_SCRATCH_DIR`；其他 surface 清除这两个变量。`skills.py` 加载优先级扩展为 builtin > Orca packaged > global > workspace，支持 YAML 纯量多行 description，并仅当 Orca surface 且 skill root + scratch 有效时暴露 `orca-chat-visuals`。`prompt.py` 在该技能可见且非 Plan 时注入 `## Orca chat visuals`（scratch 绝对路径、`load_skill`、`::orca-visual`、禁止 `html type="renderer"`），并在 `ORCA_CONTEXT` 对齐；`inline-visualization` 在 Orca 继续隐藏。`Workspace` 增加 `extra_write_roots`/`resolve_write`，`write_file`/`edit_file`、read guard、effect 推导均限定 scratch 绝对路径（symlink 逃逸拒绝）；`read_file` 可读 scratch 与技能 roots；scratch 写入不进入工作区 change ledger，仍按当前审批模式。`CodingAgent` 与 `SessionService` 接线；Orca UI 真实渲染需新建 Ling 会话/重启加载新进程（旧进程无法验证）。

**验证：** 新增 `ling/tests/test_ling_agent_orca_visuals.py` 6 项与 `ling-cli/src/tests/config.test.ts` Orca env 推导测试；Python 全量 `674 passed, 3 skipped`；`ling-cli` `190 passed`；`ling-vscode` `Ran 93 tests OK` + typecheck/extension/webview build 通过；真实 `ling acp` + sidecar 冒烟 `ACP SMOKE PASSED`；重建后侧载二进制读取真实 Orca 资源 `skills.list`/`skills.load` 包含 `orca-chat-visuals`（`userInvocable:false`）；两份 sidecar 一致 SHA-256 `e4339fb65ebe7f75f38ad49c0867e0ff5967014b6cb69cbd2cb6e0da0929e421`，`ling-cli/dist/config.js` SHA-256 `93df6206e755acb270970d988d476f11d6e4131c455db7369964daec0bcbd7fe`（`dist/index.js` 未变）。未修改 Orca。

### 10.8 移除默认步数上限与 Windows CI 修复（2027-01-02 追加，P0）

- [x] `10.8.1` 移除默认 50 步调用上限（主代理与子代理默认无限步），从 CLI/VS Code 配置和 UI 移除 `maxSteps` 并忽略旧值；修复 Windows CI 失败项（shell hook 退出码与跨平台测试）。

**完成结果：** `ling_core/agent.py` 支持 `max_steps: int | None = None` 无限循环（显式整数保留 `AgentLoopLimitError`）；`HarnessConfig` 的 `agent_max_steps`/`subagent_max_steps` 默认 `None`；`LING_MAX_STEPS` 改为可选正整数（空/非法/≤0 → 不限）；CLI `LingConfig`/`CONFIG_FIELDS`/序列化/环境注入与 VS Code 设置模型、Settings 面板、transport、SidecarClient 全部移除 `maxSteps`，旧配置字段忽略；本地 `~/.config/ling-agent/config.json` 已清理残留 `maxSteps`。修复 Windows CI：`command_process.py` PowerShell 包装传播 `$LASTEXITCODE`；测试补齐 `USERPROFILE`、路径 `.resolve()`/`.as_posix()` 与 Windows 0600 跳过。

**验证：** 新增无限步测试（55 步后完成）与默认配置无上限测试；Python 全量 `676 passed, 3 skipped`；`ling-cli` `190 passed`；`ling-vscode` `Ran 94 tests OK` + typecheck/extension/webview build 通过；`ACP SMOKE PASSED`；sidecar 重建两份一致 SHA-256 `7e66fa7fce5d23d445651660fbeb7696a0b42106916be480e586dcad9c504c85`；`ling-cli/dist/config.js` SHA-256 `1a4164c4388c8a00f26416a345cc65b775d31f3f090a84459265de222fdfcf86`。未修改 Orca。

### 10.9 预审批拒绝工具失败态修复（2027-01-02 追加，P1）

- [x] `10.9.1` 修复工具在审批前被拒绝（read guard / pre_tool_use / 审批拒绝）时时间线停在 running、Orca 卡片显示「正在编辑」的问题；同时保持拒绝/中断结果不重复提交、post hook 不改写拒绝错误。

**完成结果：** `PostToolUse` 增加 `blocked` 标记；`Agent._execute_tool` 在 PreToolUse 拒绝或 hook 异常时通知 blocked PostToolUse；`Session._post_tool_hook` 通过 `_tool_result_ids` 去重并补交失败 `ToolResultCommitted`；`create_spill_hook` 与 `ConfiguredHooks.post_tool_use` 跳过 blocked 事件。未读文件 `edit_file` 等被拒绝后 timeline 状态为 `failed`，Orca 不再长期显示「正在编辑」。

**验证：** `test_pre_and_post_tool_hooks` 增加 blocked 标记断言；`test_blind_edit_is_rejected_before_approval` 增加 timeline `failed` 与单条 `ToolResultCommitted` 断言；Python 全量 `676 passed, 3 skipped`；sidecar 重建两份一致 SHA-256 `e0885da34595f80e5fa899b7841bcb5f90630f6908e98a2df0c9c817fb320602`。未修改 Orca。

### 10.10 移除 Plan 模式与 `/plan`（2027-01-02 追加，P0）

- [x] `10.10.1` 移除独立 Plan 模式、`/plan` 命令、`plan_mode` 会话状态/持久化/RPC/ACP 状态与提示词策略；保留并按普通工具暴露 `create_plan`/`update_plan` 与计划文件/Orca 计划卡片能力。

**完成结果：** 删除 `PLAN_MODE_POLICY` 与 `build_system_prompt` 的 `plan_mode` 参数；`CodingAgent` 始终同时暴露编辑工具和 `create_plan`/`update_plan`；删除 `SessionRecord.plan_mode`、`Session.set_plan_mode`、`SessionService`/`server.py` 的 planMode 状态与 RPC、`ui_events` 的 `planMode` 字段；删除 ACP `commands.ts` 内置 `plan` 命令、bridge 的 `planMode` 状态/`setPlanMode`/`runPlanPrompt` 及 `types.ts` 字段；更新 `create_plan`/`update_plan` 描述、prompt baseline/eval、相关测试与文档。旧数据库中残留的 plan_mode 列被忽略，Orca `session/update plan` 计划卡片继续由 `create_plan`/`update_plan` 结果触发。

**验证：** Python 全量 `675 passed, 3 skipped`；`ling-cli` `187 passed` + build；`ling-vscode` typecheck/extension/webview build 与 sidecar 测试通过；`prompt_eval` 离线全通过；`ACP SMOKE PASSED`（commands 不再包含 `plan`）；sidecar 重建两份一致 SHA-256 `43a04c6b01b1e3125bd51b25f8f078fb41fd5c36f4fd5fd1636cd83be8fcb6df`。未修改 Orca。

## Orca 侧限制清单（不勾选项）

以下能力仅靠 Ling 无法完整获得，需保持记录；如未来允许修改/推动 Orca，再单独立项：

- custom ACP `steering: inject`
- `/mcp` 面板、MCP apps
- Orca 原生 Build/Plan 交互模式选择器（`PLAN_MODE_AGENTS` / `interactionModes`；Ling 已移除独立 Plan 模式，不需要该 chip）
- host `/compact` 与 `compactInstructions`（Ling 通过 agent-owned `/compact` 命令近似）
- Orca custom ACP 的 skills profile / `skillRoots`（linked project skills；`orca-chat-visuals` 已由 Ling CLI/sidecar 桥接，其他 Orca packaged skills 仍不自动注入）
- prompt suggestions、Claude 原生 checkpoint fork/rewind
- Claude hooks/plugins 生态、账号 usage/limit 集成
- 后台任务 UI（generic ACP 表达需进一步核对）

## 执行记录

- 前置工作：当前工作区已有 `session/resume` 和工具卡片对齐改动，详见
  [`2026-12-31-ling-orca-tool-card-development-plan.md`](2026-12-31-ling-orca-tool-card-development-plan.md)。
- 2027-01-01 阶段 1 实施：
  - `.ling`：移除 `workspace.py`/`changes.py` 重定向与 `.vscodeignore` 遗留，保留附件元数据只读归一化；更新测试与文档。
  - Memory：`memory.py` 默认路径改 `~/.agents/memory`，新增非破坏性迁移与诊断；`inspect_memories`/`MemoryStore`/VS Code `memoryRoot`/prompt 同步。
  - Skills：新增全局 allow/deny 过滤、可选 `.claude/skills`（`LING_CLAUDE_SKILLS`）、`SkillLoadResult.roots` 和 VS Code 列表同步；保留 `.ling-skills.json` manifest 兼容策略。
  - Instructions：`AGENTS.md` 优先、`CLAUDE.md` 回退，不合并；Orca managed block 原样读取。
  - MCP：`paths.py`/`mcp/config.py`/`mcp/manager.py`/`sessions.py`/VS Code 配置路径改为 `~/.agents/mcp.json`；旧平台配置 0600 原子复制迁移/只读回退；workspace `.agents/mcp.json` 默认关闭，需 `.agents/settings.local.json` `{"mcp":{"workspaceConfig":true}}` 或 `LING_WORKSPACE_MCP=1` 信任，同名覆盖全局，管理工具对 workspace server 只读。
  - 设计与用户文档：更新 `doc/2027-01-01-ling-orca-claude-parity-technical-design.md`、`AGENTS.md`、`README.md`、`ling-vscode/README.md`、`LING_TUI_DESIGN.md`。
  - 验证：`cd ling && .venv/bin/python -m pytest tests -q` → `565 passed, 3 skipped`；`cd ling-cli && npm test` → `97 passed`；`cd ling-vscode && LING_PYTHON_PATH=/Users/guyi/ling-agent-vscode/ling/.venv/bin/python npm test` → typecheck + 8 个脚本 + 70 Python RPC 测试 + extension/webview build 通过。阶段 1 未修改 `ling-cli` TypeScript 源码，`ling-cli/dist` 沿用先前已构建产物。
  - 构建产物：按 `LING_PYTHON_PATH=/Users/guyi/ling-agent-vscode/ling/.venv/bin/python LING_SIDECAR_TARGET=darwin-arm64 npm --prefix ling-cli run build:sidecar:binary` 重建 `ling-vscode/resources/sidecar/ling-sidecar`，并用 `npm --prefix ling-cli run build:sidecar` 复制到 `ling-cli/vendor/darwin-arm64/ling-sidecar`；两者 SHA-256 一致：`d4094eef86040402e9c086c75c7fc7537c95268b2abcef87a465e9bfcc64acae`。
  - 未执行：Orca UI 人工验收（阶段 1 主要为本地行为/配置路径，后续在 Orca 阶段统一验收）；未修改 Orca。
- 2027-01-01 补充：Orca surface 浏览器/桌面能力切换到 Orca 提供的能力（用户确认只使用 Orca 提供的 `orca-cli` / `orca-computer-use`）：
  - 在 `LING_SURFACE=orca` 时隐藏 Ling 自带 `browser-bridge`、`computer-use` 技能（提示索引与 `load_skill` 均不可见），不注册 `browser_bridge` 与 `computer_*` 工具；不注入 Ling 的 browser/computer 策略，Web 策略改为指向 `orca-cli`；`ORCA_CONTEXT` 指引使用共享 `orca-cli` / `orca-computer-use` 与 `orca` CLI。VS Code/TUI/通用 ACP 保持原样。
  - 新增 prompt/browser/computer 测试；`cd ling && .venv/bin/python -m pytest tests -q` → `568 passed, 3 skipped`；用真实共享技能与 `LING_SURFACE=orca` 验证可见 11 个技能（`orca-cli`、`orca-computer-use` 存在，`browser-bridge`、`computer-use`、`inline-visualization` 不存在），无 Ling browser/computer 策略。
  - 已重建 sidecar 并同步 `ling-cli/vendor/darwin-arm64/ling-sidecar`；SHA-256 一致：`d3361f2411153e3ed6d2acc7cc84b1a04b173fae0f0b9a55b597ec5fa6c9335d`。已在运行的 Ling 进程需重启/新会话后使用新二进制。
- 2027-01-01 Orca 1.4.329 实测通过（Ling 自定义 ACP，DeepSeek Flash High，工作区 `geekseek-tong-flow`）：
  - 通过 `orca agent send` 向 Ling 对话发送只读自检请求，`orca agent wait` 返回 `outcome: success`。
  - Ling 回复确认：系统提示加载 13 个技能（7 个可用的内置技能 + 6 个共享全局技能）；读取项目指令 `AGENTS.md`；`mcp_list_servers` 返回 `configPath: /Users/guyi/.agents/mcp.json`（2 个 server、issues 为空）；`memory_list` 返回 12 条 global memory，路径均位于 `/Users/guyi/.agents/memory/` 且 diagnostics 为空。
  - 本机只读元数据核对：`~/.agents/mcp.json` 已生成且权限为 `0600`；旧 `~/Library/Application Support/Ling/mcp.json` 与旧 memory 目录仍保留（非破坏性迁移）；旧配置与旧记忆均通过新路径正常读取。
- 2027-01-01 阶段 2（ACP 图片输入、附件与 vision 能力）实施：
  - ACP 协议：`initialize` 声明 `promptCapabilities: { image: true, audio: false, embeddedContext: false }`；`parsePromptContent` 支持 text/image/resource_link/embedded resource/audio/未知 block；`saveAcpImages` 校验数量、4 MB 上限、MIME、base64 与 workspace 边界后以内容寻址 `orca-<sha256-16>.<ext>`（0600）写入 `.agents/attachments`，失败/`session.start` 失败清理新建文件及空目录；bridge 只向 sidecar 发送相对路径附件。
  - Vision：`supportsVision` 经配置/`ModelSelection`/`LING_SUPPORTS_VISION`/`Model.supports_vision` 贯穿 TS 与 Python；`session.setModel` 支持可选布尔/`null`；`false` 在 ACP bridge 与 sidecar 两层拒绝图片，未知能力允许尝试并把 provider 图像错误映射为友好提示；切换模型按新能力判断。
  - 持久化与恢复：SQLite 中的 `UserMessageCommitted` 剥离图片 base64（保留附件元数据）；`CodingAgent.resume` 按附件路径重新水合 `ImageContent`，支持纯图片与缺失文件提示；旧持久化图片数据仍可读。失败快照在 `refusal` 前输出错误文本。
  - 文档：更新 `doc/2027-01-01-ling-orca-claude-parity-technical-design.md` 4.1 阶段 2 落定实现、`AGENTS.md`、`README.md`、`ling-cli/README.md`。
  - 验证：`cd ling && .venv/bin/python -m pytest tests -q` → `572 passed, 3 skipped`；`cd ling-cli && npm test` → `105 passed`；`cd ling-vscode && LING_PYTHON_PATH=/Users/guyi/ling-agent-vscode/ling/.venv/bin/python npm test` → typecheck + 8 个测试脚本 + `71` 个 Python RPC 测试 + extension/webview build 通过。
  - 真实协议冒烟（`ling acp` + 真实 `ling-sidecar` + 本地假 OpenAI-compatible provider，无外部 API/真实 key）：`initialize` 返回 `image: true`；带 PNG 的 `session/prompt` 被 sidecar 以 `data:image/png;base64,...` 发给模型；图片写入 `.agents/attachments/orca-69c1bf5ceda024de.png`（0600）；临时 session 存储扫描无图片原始字节/base64；切换到 `supportsVision=false` 的 `text-only` 模型后图片 prompt 在调用 provider 前被拒绝；非法 base64 拒绝且错误不回显载荷；临时目录已清理。
  - 构建产物：`npm --prefix ling-cli run build` 已重建 `ling-cli/dist`（含新 `acp/attachments.js`）；`LING_PYTHON_PATH=/Users/guyi/ling-agent-vscode/ling/.venv/bin/python LING_SIDECAR_TARGET=darwin-arm64 npm --prefix ling-cli run build:sidecar:binary` 重建 `ling-vscode/resources/sidecar/ling-sidecar`，`npm --prefix ling-cli run build:sidecar` 同步到 `ling-cli/vendor/darwin-arm64/ling-sidecar`；两者 SHA-256 一致：`d98aa95111e9ea697d2d7c61629a13167ec6e64b97582cec51c627918a9a9793`。
  - 未执行：Orca 1.4.329 UI 图片输入人工验收（需重启 Orca 或新建 Ling 会话以加载新 `ling-cli/dist` 与 sidecar；当前已打开的会话仍使用旧进程）；未修改 Orca。
- 2027-01-01 阶段 3.1（sidecar 上下文用量查询接口）实施：
  - 新增 `ling/ling_agent/context_usage.py`（`ContextUsage`、`ContextCompactionUsage`、`build_context_usage`），`compaction/estimate.py` 增加 `estimate_usage`/`TokenUsageEstimate` 复用消息行与活动压缩估算；`CodingAgent.context_usage()` 读取当前模型窗口、会话消息与活动压缩。
  - `SessionService.context_usage` + RPC `session.contextUsage`：活动会话用 agent 状态；`session.open` 恢复但未启动的会话从 committed events 重建消息并恢复活动压缩；无会话时返回配置窗口、0 用量、无压缩。字段：`contextWindowTokens`、`usedTokens`、`usedTokensSource`、`usedTokensEstimated`、`thresholdTokens`、`compaction{active,state,compactionId,replacedCount,estimatedBeforeTokens,summaryTokens}`；所有数值字段校验非负整数并拒绝 `bool`。本阶段只做 sidecar 查询，未改 ACP bridge（3.2 范围）。
  - 文档：更新设计文档 4.2 的“阶段 3.1 落定实现”。
  - 验证：`cd ling && .venv/bin/python -m pytest tests -q` → `582 passed, 3 skipped`（新增 7 个 `context_usage` 单元测试 + 3 个 RPC 测试，覆盖模型窗口、assistant usage、无 usage 估算回退、压缩后数值/状态、模型切换窗口更新、session.open 恢复一致、非负整数校验）。
  - 构建产物：按既有命令重建 `ling-vscode/resources/sidecar/ling-sidecar` 并复制到 `ling-cli/vendor/darwin-arm64/ling-sidecar`；SHA-256 一致：`0074b5ab6714cb0b216944a0a50d9292d8f6219d81e7be5f7fda1018320c0e2a`。用构建后的 sidecar 二进制做 NDJSON 冒烟（`LING_CONTEXT_WINDOW_TOKENS=200000`）：`session.contextUsage` 返回窗口 200000、used 0、`estimate`、阈值 128000、压缩 `none`。
  - 未执行：3.2 ACP `usage_update` 及 Orca UI 用量环验收（按计划分阶段，下一步再做）。
- 2027-01-01 阶段 3.2（ACP `usage_update`）实施：
  - `ling-cli/src/acp/bridge.ts` 新增 `reportUsage()`：调用 sidecar `session.contextUsage`，仅接受非负安全整数 `usedTokens` 与 `contextWindowTokens > 0`，映射为 ACP `session/update` 的 `usage_update` `{used, size}`（暂不发 `cost`）；连续相同值去重，请求序号丢弃过期响应，dispose 后不发送；sidecar 缺少 RPC/调用失败时静默跳过并最多记录一次日志，`emitUpdate` 异常不影响轮次。
  - 触发时机：新建/恢复会话（`AcpServer` 在 `session/new`/`session/resume` 响应写出后调用 `bridge.reportUsage()`，bridge `start()` 默认也支持直接调用方上报）、`setModel` 成功后、活动 prompt 终态快照（`idle`/`cancelled`/`failed`，在 `finishPrompt` 前）、运行中快照出现新 assistant 消息 ID 或新压缩 ID；恢复快照 seed assistant/压缩基线避免重放历史。
  - `ling-cli/src/types.ts` 增加 `ContextUsage` 类型；`ling-cli/README.md` 与设计文档 4.2“阶段 3.2 落定实现”同步。
  - 验证：`cd ling-cli && npm test` → `110 passed`（新增 5 个 `acp-bridge` 测试：新建/恢复通知与顺序、轮次结束、压缩与新 assistant 消息刷新/去重、模型切换 `size`、非法/不可用 usage 不发虚假值且 prompt 正常结束）；`npm --prefix ling-cli run build` 已重建 `ling-cli/dist`。真实 `ling acp` + 真实 sidecar（本地假 OpenAI-compatible provider，无外部 API）最终构建冒烟：`session/new` 响应后收到 `{"sessionUpdate":"usage_update","used":0,"size":128000}`，轮次完成后 `{"used":17,"size":128000}`，切到 `window-b` 后 `{"used":17,"size":64000}`，均无 `cost`。
  - 构建产物：本阶段仅改 TS，未改 Python，sidecar 沿用阶段 3.1 构建（SHA-256 `0074b5ab6714cb0b216944a0a50d9292d8f6219d81e7be5f7fda1018320c0e2a`）。
  - 未执行：Orca 1.4.329 上下文用量环人工 UI 验收（需重启 Orca 或新建 Ling 会话加载新 `ling-cli/dist` 与 sidecar）；未修改 Orca。
- 2027-01-01 阶段 3 剩余任务（3.3–3.7）实施：
  - 标题与重命名：新增 `ling_agent/titles.py`、`SQLiteSessionStore.set_session_title`、`Session.set_title`/首条消息自动标题、RPC `session.rename`、snapshot `title`；bridge 在响应后 `announceSession`、标题变化发 `session_info_update`、处理 `/rename|/name|/title <title>`，`displayText` 从用户最后文本段提取避免 context 污染。
  - 压缩与 `/compact`：新增 `attempt_compaction`（skipped/failed/completed）、`CodingAgent.compact`、`Session.commit_manual_compaction`、RPC `session.compact`、`compaction.update` UI 事件及取消/并发/活动 run 保护；bridge 映射 ACP `compaction_update`（含 summary/error）、completed 后刷新 usage、路由 `/compact`（大小写/空白/可选 focus/早到终态事件缓存），不声明 host compact capability。
  - 命令与技能：sidecar 新增 `skills.list`/`skills.load`（复用 `skill_to_payload` 与 surface 过滤）；新增 `ling-cli/src/acp/commands.ts` 解析/校验/保留名/去重/hint 与技能展开；`announceSession` 与每次 prompt 前发送/刷新 `available_commands_update`；slash 按 compact → rename → skill 分发，未知命令/同名前缀透传，缺失技能 refusal。
  - 会话删除与上下文：`initialize` 声明 `sessionCapabilities.delete`；`AcpServer`/`AcpSessionBridge` 实现幂等 `session/delete`（活动场景先取消，忽略 Unknown session，关闭 sidecar，不删 workspace 文件）；`parsePromptContent` 增加 `segments` 保留 prepended context/文件提及，slash 定位支持最后文本段；评估不声明 `additionalDirectories` 并记录原因。
  - 文档：更新设计文档 4.2/4.3/4.4/4.5 的阶段 3 落定实现、`ling-cli/README.md`、开发计划状态与完成结果。
  - 验证：`cd ling && .venv/bin/python -m pytest tests -q` → `597 passed, 3 skipped`（新增 titles 3 项、manual compaction 7 项、RPC title/skills/manual compaction/active-run/failure-cancel 等测试）；`cd ling-cli && npm test` → `123 passed`（新增 `acp-commands.test.ts` 5 项 + bridge title/rename/commands/skill/compaction/delete/context/capability 测试）；`npm --prefix ling-cli run build` 重建 `ling-cli/dist`。
  - 真实 ACP + 真实 sidecar 冒烟（本地假 provider，无外部 API，最终构建）：`initialize` 返回 `promptCapabilities.image=true` 与 `sessionCapabilities={resume:{},delete:{}}`（无 `additionalDirectories`）；`session/new` 响应后收到 15 个可用命令（含 `compact`/`rename`/`demo-skill`，不含 `browser-bridge`/`computer-use`）与初始 usage；带 prepended context 的首条 prompt 自动标题为 “hello” 且新增技能 `later-skill` 在 prompt 前触发命令刷新；`/rename  新的 标题` 发回标题且不调用模型；`/demo-skill 请检查代码` 展开正文+参数；`/compact` 产生 `in_progress→completed`、summary 与 usage 回落 0；`session/delete` 两次均返回 `{}`、workspace 文件与技能保留、SQLite sessions 计数为 0。
  - 另单独验证 Orca at-rest 探测路径：`session/new` 后未 prompt 直接 `session/delete` 返回 `{}`（sidecar 尚未创建 DB 记录时命中 unknown 幂等清理），删除不存在的 `sessionId` 也返回 `{}`。
  - 构建产物：`ling-vscode/resources/sidecar/ling-sidecar` 与 `ling-cli/vendor/darwin-arm64/ling-sidecar` 已重建并一致，SHA-256：`ce1b782a6604adef807a803d65d6ed6a1f40c4d5da5a70566d8d1aa456815a80`；`ling-cli/dist` 为本轮最终源码构建。
  - 未执行：Orca 1.4.329 UI 人工验收（标题/标签、slash 菜单、`/compact` 展示、上下文用量环、at-rest 命令/模型发现与删除探测会话）需重启 Orca 或新建 Ling 会话加载新 dist/sidecar；未修改 Orca。
- 2027-01-01 阶段 3.8（Claude Code 预算口径对齐与 `/context` 明细）实施：
  - 阈值/窗口：`CompactionConfig` 默认 `window_usable_ratio=0.95`、`reserved_output_tokens=0`、`buffer_tokens=33_000`，新增 `effective_window_tokens()`；1M 名义窗口 → 950k 生效窗口、33k 自动压缩缓冲、917k 阈值；`ContextUsage.contextWindowTokens` 与 ACP `usage_update.size` 上报生效窗口。
  - 分类明细：`PromptAssembly.component_chars` + `CodingAgent._record_context_components`（prompt 段落与 tool schema 字符数）+ `build_context_breakdown()`（provider usage/估算对齐、autocompact buffer、free space）；新增 `session.contextBreakdown` RPC。
  - `/context`：`commands.ts` 增加内置 `context` 与 `formatOmpContextReport()`（OMP `/context` 文本格式，兼容 Orca `readOmpContextReport` 正则与 `Auto-compact buf`/`Free` 标签）；bridge 拦截 `/context` 返回聊天内报告，不调用模型。
  - 文档：更新设计文档 4.6、3.1 窗口说明、`ling-cli/README.md`、计划 3.8。
  - 验证：`cd ling && .venv/bin/python -m pytest tests -q` → `602 passed, 3 skipped`；`cd ling-cli && npm test` → `125 passed`；`npm --prefix ling-cli run build` 重建 `ling-cli/dist`。真实 ACP+sidecar 冒烟（1M 配置、本地假 provider，usage total=18800）：初始 `usage_update` 与轮次 `usage_update` 均为 `size=950000`；`/context` 输出 header `Context window: 950000 tokens (2% used)`、`Messages 4123 + System prompt 3266 + System tools 2715 + Memory files 2239 + Skills 1303 + MCP tools 5154 = 18800`、`Auto-compact buf 33000`、`Free 898200`（合计 950000），所有行匹配 OMP parser 正则，且未调用模型。
  - 构建产物：`ling-vscode/resources/sidecar/ling-sidecar` 与 `ling-cli/vendor/darwin-arm64/ling-sidecar` 已重建且一致，SHA-256：`0df3159f36542eae617e6247a912c880663b700b2853662818093a973a5d40f5`；`ling-cli/dist` 已重建。
  - 未执行：Orca 1.4.329 原生悬浮面板需要 Orca 支持 custom/generic ACP `contextReport`，尚未修改 Orca；后续按用户确认提交上游 issue。
- 2027-01-01 阶段 3.9（Orca context report opt-in 声明）实施：
  - 上游进展：已提交 Orca issue #100757，YichengQiao 提交 PR #100971（OPEN），通过 `available_commands_update.availableCommands[]._meta["orca/context-report"] = "omp-v1"` 让 custom ACP 显式 opt-in；隐藏回复处理器当前只保留最后一条 `agent_message_chunk` 给 parser，契约要求单条、按顺序、不调用模型。
  - Ling 改动：`commands.ts` 的 `AvailableCommand` 增加 `_meta`，内置 `context` 命令携带 `{"orca/context-report": "omp-v1"}` 并浅拷贝；`acp-commands.test.ts`/`acp-bridge.test.ts` 增加断言。
  - 文档：更新 `ling-cli/README.md`、设计文档 4.6、计划 3.9。
  - 验证：`cd ling-cli && npm test` → `125 passed`；`npm --prefix ling-cli run build` 重建 `ling-cli/dist`，确认 `dist/acp/commands.js` 包含 `orca/context-report`。
  - 未执行：Orca PR #100971 尚未合入，原生悬浮面板 UI 验收需合入后在 Orca 中测试。
- 2027-01-01 阶段 4.3（Orca MCP 工具名与卡片映射）实施：
  - 范围决策：本机 Orca 无 MCP server 配置，按用户确认仅实施 4.3；4.1/4.2/4.4/4.5 暂缓。
  - 代码：`ling-cli/src/acp/tool-call.ts` 新增 `mapMcpToolNameForOrca()`，仅 Orca surface 将 `mcp_<server>__<tool>` 映射为 `mcp__<server>__<tool>`；覆盖普通工具调用（含无参数）和权限请求，排除管理工具、已有 `mcp__` 前缀、空/非法/含空白名称；保留原始 `rawInput`/`toolCallId`/输出/错误。
  - 测试：`acp-bridge.test.ts` 新增映射边界与权限请求测试；`cd ling-cli && npm test` → `127 passed`；`npm --prefix ling-cli run build` 重建 `ling-cli/dist`。
  - 文档：更新设计文档 6/6.2、计划阶段 4 范围说明与 4.3、`ling-cli/README.md`。
- 2027-01-01 阶段 5（Skills、Commands、Instructions 共享体验与 Memory 工具卡）实施：
  - 5.1 Skill 格式：`skills.py` 新增 `user-invocable`、`argument-hint`、`allowed-tools`（逗号/flow/YAML 块列表）、`$ARGUMENTS`/`${ARGUMENTS}` 与 `$1`/`${1}` 占位；`create_skill_tools` 过滤 `disable-model-invocation`；`skill_to_payload` 透传元数据；`skills.list` 返回 `argumentHint`/`userInvocable`；TS `commands.ts` 与 ACP bridge 同步支持 hint、隐藏技能拒绝、占位符与 allowed tools 提示；非法字段写诊断并跳过。
  - 5.2 优先级与 Prompt 预算：`format_skills_index` 限制 64 个技能、描述 240 字符、总 12,000 字符；已有 builtin/global/workspace/`.claude` 优先级与全局过滤测试固化。
  - 5.3 三端 slash：TUI 加载 `skills.list` 合并命令菜单并把可见 `/skill args` 转发 `session.start`；sidecar `CodingAgent.prompt` 通过 `expand_skill_command`/`format_skill_prompt` 统一展开一次（VS Code 与 TUI 共用），保留原始 `displayText`；ACP bridge 继续负责 `available_commands_update` 与前置 context 保留；隐藏技能拒绝，保留名/未知 slash 透传。
  - 5.4 Orca 边界：只读核对 Orca custom ACP 无 `skillRoots`、`instructionsInWorkspace: true` 导致 visuals 也不经 instructions 下发、custom agent 不在 `native-chat-agent-profiles`；共享 `.agents/skills` + `available_commands_update` 作为 Ling 替代，未修改 Orca。
  - 5.5 Memory：`ui_events.py` memory target 支持 scope（`memory inventory`/`<scope> memories`/`<scope>:<name>`）；`tool-call.ts` 增加 Orca memory 工具标题与写/删审批标题，保持原始名称/参数；新增迁移后全局 memory prompt + CRUD 集成测试。
  - 文档：设计文档 4.7/第 11 节、计划阶段 5 完成结果与执行记录；`ling-cli/README.md`、根 `README.md` 已同步。
  - 验证：`cd ling && .venv/bin/python -m pytest tests -q` → `613 passed, 3 skipped`；`cd ling-cli && npm test && npm run build` → `131 passed`，`ling-cli/dist` 已重建；`cd ling-vscode && LING_PYTHON_PATH=/Users/guyi/ling-agent-vscode/ling/.venv/bin/python npm test` 全部通过（81 个 Python RPC 测试 OK，webview 构建有既有 >500kB chunk warning）。直接运行 `ling-vscode npm test` 会因本机无 `python` 命令在 `run-python-rpc-test.mjs` 失败，需设置 `LING_PYTHON_PATH`。
  - 构建产物：sidecar 已重建并复制一致，SHA-256：`562cc10e72e5ae8219963979a89e5205f9ce11e2b70dc07a8d6a93a08f75f7b9`。
  - 未执行：Orca 1.4.329 中技能命令菜单/隐藏技能/TUI+VS Code 视觉 UI 的人工验收需重启或新建会话后执行；未修改 Orca。
- 2027-01-01 阶段 6.1（其余工具 Orca surface 映射补齐）实施：
  - 代码：`tool-call.ts` 新增工具 name/kind 映射与可读 title/description：`load_skill→Skill`、`extract_document_text→Read`、`create_plan→CreatePlan`、`update_plan→UpdatePlan`；web search/fetch 标题；ask_user/browser/computer/memory 保留原名并补 display description；legacy 缺参/空名/未知工具降级保留。
  - 测试：`acp-bridge.test.ts` 新增 4 个映射测试 + bridge 协议冒烟，覆盖各工具组、权限标题、rawInput 参数保留与 legacy 字段；`cd ling-cli && npm test && npm run build` → `135 passed`，`ling-cli/dist` 重建。
  - 文档：更新设计文档第 7 节映射表与 6.1 落定、计划 6.1 完成结果。
  - 未执行：Orca UI 工具卡视觉人工验收需重启/新建会话后执行；未修改 Orca；未重建 sidecar（无 Python 改动）。
- 2027-01-01 阶段 6.2（命令实时输出）实施：
  - Python：`events.py` 新增 `ToolOutputDelta`；`streaming.py`/`timeline.py` 支持工具输出帧；`command_process.py` 增量回调且预算内选中文本；`tools/commands.py` foreground 输出队列 worker/停流；`agent.py` 发布当前 Session frame；`ui_events.py` 发送 `tool.output` 事件。background/detach 不持续流，终态 `CommandResult` 完整结果保持不变。
  - TS：`bridge.ts` 新增 `TOOL_OUTPUT_FLUSH_INTERVAL_MS=80`/`MAX_STREAMED_TOOL_OUTPUT_CHARS=20_000`，按 toolCallId 合并缓冲，发送运行中 `tool_call_update` partial content，终态 snapshot 覆盖并清理 timer/buffer；terminal/baseline 锁定防止迟到 output/snapshot 回退。
  - 测试：Python 全量 `618 passed, 3 skipped`；ling-cli `137 passed`；真实 sidecar 冒烟（本地假 OpenAI provider）收到 2 个 `tool.output`、streamed `firstsecond`，最终 tool `Completed` 且 `exit_code: 0` 输出完整。`ling-cli/dist` 与 sidecar 重建，sidecar SHA-256：`c6e979658dd67967425c269671311468a6fb3be491d30c5c6bba04b19302e30f`。
  - 未执行：Orca UI 实时输出人工验收（需重启）；未修改 Orca；未做专门二进制输出检测/后台任务流式 UI。
- 2027-01-01 阶段 6.3（工具终端元数据与状态）实施：
  - sidecar：`ui_events.py` 顶层与 detail 暴露 mode/timedOut/cancelled/truncated/taskId/logPath/exitCode，output==error 去重；`command_process.py` 后台截断标记补齐。
  - TS：`types.ts` 扩展工具字段；`tool-call.ts` `toolRawOutput` 统一支持顶层及 detail 回退，空内容保留 exitCode，补全超时/取消/截断/后台 metadata；终态失败/取消与流式 partial 覆盖回归。
  - 测试：Python 全量 `621 passed, 3 skipped`；ling-cli `138 passed` 并重建 `ling-cli/dist`；新增失败+截断+历史快照、超时元数据、后台 detach 顶层元数据及 TS 回归测试。
  - 构建产物：sidecar 重建并复制一致，SHA-256：`5dc72936fdc4e2662f5e1e50ee7b5c50f73d737b82ac6868a6c8e449fde60434`。
  - 未执行：Orca UI 人工验收待重启；未修改 Orca。
- 2027-01-01 阶段 6.4（`edit_file` 审批卡 diff 预览先行）实施：
  - 触发链：只读核对 Orca 1.4.329 `acpPermissionPresentation`/`proposedEdits`/`readNativeChatApprovalChange`；确认 `title` 非空才会绕过 `rawInput` detail 并解析 `content` 的 `diff` 块，`title === block.path` 时省略标签。
  - 代码：`ling-cli/src/acp/tool-call.ts` 为 Orca surface 的 `edit_file` 权限请求追加 `{type:"diff", path, oldText, newText}`，设置 `title: "Edit"`（路径命中 Orca 不安全标签规则时改为 `title: path`），保留 `name: "Edit"` 与真实 `rawInput`；空值/相同文本/仅空白或不可见变化/含换行路径/合计超过 32 KiB 时退回原始 JSON detail（首尾换行变化允许预览）；`write_file` 未启用，非 Orca surface 不变。
  - 测试：`acp-bridge.test.ts` 更新权限断言并新增安全预览、各类回退、特殊标签路径、非 Orca 不变测试；`cd ling-cli && npm test && npm run build` → `139 passed`，`ling-cli/dist` 重建。另用 `/Users/guyi/orca-src` 中 Orca 1.4.329 的 `boundedPatch`、`fileChangeApprovalDetail`、`readNativeChatApprovalChange` 对 Ling 生成 payload 做离线回放，普通替换、增行、删行、多 hunk、特殊路径均解析出非空 `NativeChatApprovalChange`。
  - 构建产物：仅改 TS 与文档，未重建 sidecar（沿用 `5dc72936fdc4e2662f5e1e50ee7b5c50f73d737b82ac6868a6c8e449fde60434`）；`~/.local/lib/node_modules/ling-agent` 为指向 `ling-cli` 的软链，dist 已生效。
  - 实测修正：首次在 Orca 实测时，`old_text: "hello"`、`new_text: "hello\n\n## 快速排序..."`（尾随换行）被上述首尾换行限制误判为不安全而退回 JSON detail；已移除该边界限制，只保留空值/相同文本/仅空白或不可见变化/超 32 KiB 等保护，并新增对应回归测试。用 Orca 1.4.329 同款解析函数回放真实参数，得到 `title: "Edit"`、diff detail 与 `+39/-1` 的 `NativeChatApprovalChange`；ling-cli `139 passed`，`dist` 再次重建。
  - 未执行：Orca 新会话中人工验收红绿 diff 预览（当前已打开的 Ling 会话进程仍加载修正前的模块，需新建会话或重启 Orca）；`write_file` 预览与 6.4.1 勾选待用户观察效果后再决定；未修改 Orca。
- 2027-01-01 审批超时与重复审批卡修复（阶段 6.4 实测发现）：
  - 根因：默认 120s 审批超时后旧实现取消 `present_task`，`SessionApprovalHandler` 提交 `interrupted`，模型误以为瞬时错误自动重试同一 edit，产生第二张审批卡；bridge 未撤回 Orca 的 `session/request_permission`，旧卡在超时后仍可点击并显示“已允许”，导致两次同意只有第二次生效。
  - sidecar：`ApprovalManager.wait_with_reason` 区分 timeout/cancel；`create_approval_hook` 将原因传给 `SessionApprovalHandler`（`set_cancel_reason`），超时工具结果/hook 原因为 `Approval timed out`，取消为 `Approval cancelled`，不再提交 `interrupted`。
  - TS/bridge：`approvalControllers` 跟踪每个 pending approval；snapshot 中审批消失或 `cancel()`/`dispose()` 时 abort client 请求并跳过过期 `approval.resolve`；`AcpServer.sendClientRequest` 支持 `AbortSignal`，abort 时移除 pending 并发送 `$/cancel_request {requestId}`，迟到响应忽略。
  - 验证：Python 全量 `622 passed, 3 skipped`；新增 RPC 审批超时 1s 测试断言工具结果为 `Approval timed out`、无 `interrupted`、最终无 pendingApprovals；ling-cli `141 passed`（新增 pending approval 撤回与 cancel abort 测试）；真实 `ling acp` + fake sidecar 协议冒烟验证 `$/cancel_request` 与 permission request id 匹配、无 `approval.resolve`、prompt 正常结束。`ling-cli/dist` 重建；sidecar 重建并复制一致，SHA-256 `143494f4ade75a4cd76c47f779ffd732501f63831f96d0af317e4885b5d0da14`。
  - 未执行：Orca 新会话人工验证超时后旧卡撤回与不再自动生成第二张卡（需重启/新建会话加载新 dist 与 sidecar）；默认审批超时保持 120s；未修改 Orca。
- 2027-01-01 阶段 6.6（审批模型重写）实施：
  - 模式：`ApprovalMode` 仅 `manual`/`accept-write`/`auto`，移除 `PLAN`/`plan_mode_denial`/Plan 提示/tool 过滤；旧 SQLite plan 会话降级 manual；`todo_write` 保留、`create_plan`/`update_plan` 暂不暴露。
  - 策略：`approval_reason` 仅处理文件写（`write_file`/`edit_file`，排除 memory_write）与 `run_command`；其他效果不审批；敏感文件在 accept-write 直接放行；`auto` 全不审批；hook 移除 computer takeover/grant 逻辑，保留 `deny_checker`。
  - 白名单：`local_settings.py` 重写规则生成/匹配（精确、`cmd:*`/`cmd *` token 前缀、`*`；组合命令拆分逐段匹配；复杂/多段回退精确规则；去除默认 harmless 与 destructive 例外）；`ui_events` 始终提供 command allowAlways，`resolve_approval(remember)` 自动写 `.agents/settings.local.json`。
  - 三端：`ling-cli`/TUI/VS Code/ACP 移除 plan 模式入口与校验；Orca 三档映射保持 ask→manual / accept-edits→accept-write / full-access→auto。
  - 测试：Python `620 passed, 3 skipped`；ling-cli `141 passed`；ling-vscode `npm test` 通过；ACP `session/new.configOptions` 冒烟仅有三种模式；sidecar 重建 SHA-256 `bcaa888e099c741b13a559873d6600255ee14085fdf514dbde0ddf362d7dd639`，dist 重建。
- 2027-01-01 阶段 7.1（`todo_write` → Orca 任务清单）实施：
  - 映射：`ling-cli/src/acp/tool-call.ts` 在 `ORCA_TOOL_NAMES` 增加 `todo_write: "TodoWrite"`、`TOOL_KIND_BY_NAME` 增加 `todo_write: "other"`；保留真实 `rawInput`，旧 sidecar 缺 `arguments` 时继续回退到 `detail`（其中也含 `todos`）。
  - 工具：`ling/ling_agent/tools/plan.py` 允许 `todos: []` 清空并输出 `Cleared todos.`；要求 `id`/`content` 非空，支持可选 `activeForm`，保留 `cancelled` 状态（Orca `todowrite` 解析为 skipped）。
  - 测试：Python 全量 `622 passed, 3 skipped`；ling-cli `142 passed`；离线调用 Orca 1.4.329 `normalizeNativeChatTaskList` 验证 4 状态任务与空列表解析结果符合预期。已核对 Orca 旧 Ling 会话 journal itemId 为 `legacy:ling:*`，不走 DSH 专用 `todo_write` 转换，因此必须由 Ling 映射为 `TodoWrite`；旧 journal 行无法仅靠 Ling 回写，新调用才生效。
  - 构建产物：sidecar 重建并复制一致，SHA-256 `b4a6870557cc4d6e7b0065a5934261d1e5c836e53100128885971501d5156b1c`；`ling-cli/dist` 已重建，`~/.local/lib/node_modules/ling-agent` 软链指向仓库 `ling-cli` 自动生效。
  - 未执行：Orca UI 任务清单显示/更新人工验收（当前已打开的 Ling 会话进程仍加载旧模块，需新建会话或重启 Orca）；未修改 Orca。
- 2027-01-01 阶段 7.7（`/plan` 开发计划模式最小实现，Orca 优先）实施：
  - 命令/状态：`ling-cli/src/acp/commands.ts` 增加保留内置命令 `plan`（进入描述带 `[task or technical design]` hint，Plan 开启时动态变为 `Exit plan mode` 且无 input hint）；`bridge.ts` 支持 `/plan <task>`（先 `session.setPlanMode(true)` 再发送任务，displayText 保留原 `/plan ...`）和裸 `/plan` 切换并输出状态提示；`SessionSnapshot.planMode` 用于恢复。
  - sidecar：`SessionRecord.plan_mode` + `sessions.plan_mode` SQLite additive column（保持 SCHEMA_VERSION=4，自动迁移旧库）；`Session.set_plan_mode`、`SessionService.set_plan_mode`/`session.setPlanMode` RPC、队列/后台/快照/历史投影/恢复同步；`CodingAgent` 每轮读取 `session.plan_mode` 构建工具与提示词。
  - 策略/格式：Plan 模式只过滤 `write_file`/`edit_file`，只在该模式注入 `create_plan`/`update_plan`，其余工具全部保留；`PLAN_MODE_POLICY` 明确开发计划不是技术方案，模板章节从 `1.` 开始（明确禁止 `0.1`/`0.2` 前缀）、复选框任务与执行记录；移除 `MCP_POLICY` 中过时的 Plan mode 限制句；更新 `ling-self` skill 为三档审批 + `/plan` 说明。
  - 存储：`PlanStore` 文件名改为 `YYYY-MM-DD-<slug>-development-plan.md`，slug 支持 Unicode；按 session frontmatter 恢复当前计划，恢复后 `update_plan` 复用同一文件。
  - Orca 限制：只读核对 1.4.329 `NativeChatComposerPlanChip` 与 `custom-acp-launch-spec`/`GENERIC_ACP_DIALECT`，custom ACP 无 interactionModes，无法显示输入框 `× 规划` chip；当前 `/plan` 再次发送退出，不改 Orca。
  - 测试与产物：Python 全量 `625 passed, 3 skipped`；ling-cli `145 passed`；ling-vscode `86 tests` 通过且 typecheck/extension/webview build 通过；真实 `ling acp` + sidecar 冒烟 `/plan` 进入/退出成功、available_commands 描述切换正确；sidecar 重建并复制一致，SHA-256 `9577a050c6ee1d24f7c5cb250d6a1c3704a443d0e41e707e1b5735f72f83609d`，`ling-cli/dist` 已重建。
  - 未执行：Orca UI 中 `/plan` 进入/退出与 Plan 模式下模型生成开发计划的人工验收（需新建会话/重启加载新 dist 与 sidecar）；技术方案 skill 暂缓。
- 2027-01-01 阶段 7.2（Plan 工具展示）实施：
  - 解析：新增 `ling-cli/src/acp/plan.ts`（`planEntriesFromMarkdown`、`planTextFromTool`、`isPlanToolName`）；跳过 frontmatter；优先匹配 `- [ ]/[x]/[X]/[~]` 复选框任务（支持 `-`/`*`/`+`/数字列表标记），状态映射 completed/in_progress/pending，统一 `priority: medium`，最多 100 条；无任务时回退 `##` 及以下标题（无则 H1），再无则首行，空文档返回 `[]`。
  - bridge：`emitPlanUpdates(snapshot)` 仅在 `surface === "orca"` 执行，使用 `toolStatus(entry)` 判断完成态；`create_plan`/`update_plan` 成功结果发 `sessionUpdate: "plan"`，失败跳过，运行中等待；`emittedPlanToolCallIds` 去重重放，`baselineToolCallIds` 跳过恢复历史；`planTextFromTool` 优先 `arguments.plan`，旧 sidecar 回退 `detail.text`。
  - 测试：新增 `acp-plan.test.ts`（3 项）与 `acp-bridge.test.ts` Plan 文档更新测试；ling-cli `149 passed`；用 Orca 1.4.329 `SessionUpdateSchema` 对生成 payload 校验通过；`ling-cli/dist` 重建。Python 未改动（sidecar 沿用 SHA-256 `9577a050c6ee1d24f7c5cb250d6a1c3704a443d0e41e707e1b5735f72f83609d`）。Orca UI 计划文档卡片人工验收待新建会话/重启后确认；未修改 Orca。
- 2027-01-01 阶段 7.3.1（`spawn_subagent` → Orca Task subagent 卡）实施：
  - 映射：`ling-cli/src/acp/tool-call.ts` 的 `ORCA_TOOL_NAMES` 增加 `spawn_subagent: "Task"`、`TOOL_KIND_BY_NAME` 增加 `spawn_subagent: "other"`；`orcaToolTitle` 增加 `Subagent: <description>`；`mapSubagentForOrca` 保留真实参数并确保 `subagent_type` 缺省 `explore`（自定义类型保留），旧 sidecar 无 arguments 时从 detail 补 description/subagent_type。
  - 结果：新增 `orcaSubagentInfo`/`orcaSubagentResult`；foreground 完成使用 `detail.summary` 或 `output` JSON `summary` 作为 ACP content 文本；失败/取消使用 error/错误摘要；空摘要不输出 content；background 启动输出可读任务状态；`rawOutput` 保留原 metadata；非 Orca surface 不变。
  - 验证：`acp-bridge.test.ts` 新增 Orca subagent 映射覆盖运行/完成/失败/空结果/自定义类型/background/legacy/generic；用 Orca 1.4.329 `genericToolSubagents` 离线验证 Ling payload 得到 working(label)/completed(reply)/failed(error)/completed(no reply) 等预期；ling-cli `150 passed`；`ling-cli/dist` 重建。Python/sidecar 未改动，SHA-256 沿用 `9577a050c6ee1d24f7c5cb250d6a1c3704a443d0e41e707e1b5735f72f83609d`。
  - 未执行：Orca UI 子代理行显示/完成摘要人工验收（需新会话/重启）；背景子代理持续状态与 trace 进度留待 7.3.2。
- 2027-01-01 阶段 7.3.2 + 7.4（子代理 child_update 与能力增强）实施：
  - 通知：新增 `ling-cli/src/acp/child-updates.ts`；bridge 增加 `orcaChildren`/`subagentLabels`/`subagentToolCalls`/`backgroundChildByToolCall`/`pendingSubagentTraces`，处理 `subagent.trace`/`background.updated`，仅 Orca surface 发 `orca/session/child_update`（status/update 帧）；前台 Task 子代理 trace update 与后台 task.id 独立子代理状态映射，支持 summary/error/stopped 和并发隔离。
  - 停止联动：`subagents.py` 增加活跃 callId→cancel event 注册与 `cancel()`；`background_tasks.py` 增加 `on_trace` 并为后台 runner 设置 trace_sink；`sessions.py` 接入 `on_trace`、新增 `stop_subagent`；`server.py` 新增 `subagent.stop` RPC；ACP `sessionCapabilities` 增加 `close: {}`，`index.ts` 处理 `session/close`，`bridge.ts` 提供 `closeChildSession` 调用 `subagent.stop` 并发送 `stopped`。
  - 测试与产物：Python 全量 `629 passed, 3 skipped`；ling-cli `157 passed`（新增 `acp-child-updates.test.ts` 3 项及 bridge child_update/停止/并发性能顺序测试）；真实 `ling acp` 冒烟确认 close capability 与 session/close；sidecar 重建并复制一致，SHA-256 `7b8b5a89809fe5c04fb0304df427a6b56b252764fb7dfd3767065016e6b37211`，`ling-cli/dist` 已重建。
  - 边界：前台 Task tool-call 子代理在 Orca 中固定 `stoppable:false`（Orca 限制，但父取消可传播；Ling RPC 可按 callId 取消）；后台 explore 子代理可通过 Orca Stop → `session/close` 停止；仅支持 explore 并继承父模型；trace 限额不变并补测试。
  - 未执行：Orca UI 中前台/后台子代理行、trace 进度与 Stop 人工验收（需新会话/重启）；未修改 Orca。
- 2027-01-01 阶段 7.5.1（后台任务与通知，Orca 优先）实施：
  - Orca 契约：核对 `src/main/acp/acp-dialects/acp-dialect.ts` 的 `GENERIC_ACP_DIALECT` 及 `custom-acp-launch-spec.ts`，确认 generic custom ACP 无后台任务相关 hook；`AcpToolTimeline`/`provider-timeline-settlement` 会在 turn end 将 running 工具结算 failed，`resolveJournalGuardedItem` 丢弃已终态工具的迟到更新；`AcpBackgroundTaskTimeline` 仅由 grok/opencode/antigravity 等方言 hook 驱动。
  - 实现：新增 `ling-cli/src/acp/background-tasks.ts`（解析、终态判断、稳定 messageId、通知格式化与 4000 字符尾部截断）；`tool-call.ts` 为 Orca 后台 `run_command` 标题加 `Background: ` 前缀；`bridge.ts` 跟踪 `backgroundCommands`/`notifiedBackgroundCommands`/`seenTaskNotificationEntries`/`pendingResumeBackgroundNotices`，处理 `background.updated`、快照 `backgroundTasks` 与 `task-notification` 条目，在 Orca surface 发 thread-scoped `agent_message_chunk`，`announceSession` flush 恢复提醒，重复终态去重，非 Orca 不变。
  - 测试与产物：Python 全量 `631 passed, 3 skipped`；`ling-cli` `165 passed`（新增 `acp-background-tasks.test.ts` 3 项 + bridge 5 项）；真实 `ling acp` + 真实 sidecar（本地假 OpenAI provider，无外部 API/真实 key）冒烟：成功命令（exit 0、`bgdone`）和失败命令（exit 3、`failtail`）分别收到 `Background: ...` 启动卡、`background-task:task-*` 终态通知、输出尾部/日志路径与续跑消息，日志文件存在；`cd ling-cli && npm run build` 重建 dist。Python 生产代码未改，sidecar 二进制未重建，沿用 SHA-256 `7b8b5a89809fe5c04fb0304df427a6b56b252764fb7dfd3767065016e6b37211`。Orca 源码离线回放（`AcpTimelineTranslator` + `GENERIC_ACP_DIALECT` + `AcpHistoryJournalOverlay`）验证 turn 后带 messageId 的 assistant chunk 生成 thread-scope message，已终态工具更新不改变 body。
  - 边界与未执行：Orca generic ACP 无原生后台任务行/Stop/逐帧后台输出，保持限制并记录于设计 7.3；Orca UI 后台命令启动卡与终态通知人工验收待重启/新建会话；未修改 Orca。
- 2027-01-01 阶段 7.6.1（`ask_user` 交互与重复卡片，Orca 优先）实施：
  - 表单：`bridge.ts` 拆分 `QuestionFormSurface`/`ElicitationField`，Orca surface 使用 `oN` 选项编码 + `other` 哨兵 + `<key>_other` 伴生文本（Orca generic `writeIns=false` 下支持自定义答案）、`items.anyOf` 保留多选描述、纯文本 `minLength: 1`、`toolCallId` 关联；非 Orca 保持原结构。`answersFromElicitation` 解码选项、`other` 哨兵、伴生/自由文本并兼容旧输入。
  - 去重：`ORCA_TOOL_NAMES.ask_user = "AskUserQuestion"`；问题标题与工具输入问题文本一致触发 Orca `createStructuredQuestionProjection` 隐藏重复 tool-call 行；generic surface 仍为 `ask_user`。
  - 取消/并发：`BridgeDeps.requestElicitation` 支持 `AbortSignal`，`index.ts` 透传给 `sendClientRequest`；bridge 新增 `questionControllers`，`question.resolved`/`cancel()`/`dispose()` abort 挂起请求并触发 `$/cancel_request`；`answeredQuestions` 统一在 `handleQuestion` finally 清理，重复快照/事件只处理一次；用户取消表单仍发 `question.answer {cancelled:true}`；与工具审批并发互不阻塞。
  - 测试与产物：Python 全量 `632 passed, 3 skipped`（新增多问题/选项描述/多选/自定义答案 RPC 测试）；ling-cli `169 passed`（新增 4 项 bridge 测试并更新 Orca 工具名断言）；真实 `ling acp` + 真实 sidecar（本地假 OpenAI provider）冒烟 `FORM_OK`：表单 keys `style/style_other/parts/parts_other/notes`、required `style/parts/notes`、工具卡 `AskUserQuestion`、模型收到 `Pretty`/`Cover`/`Glossary`/`Keep it short`；`CANCEL_OK`：`session/cancel` 后 stopReason=cancelled 且收到 `$/cancel_request` 对应挂起 elicitation id。Orca 源码离线回放（`acpFormElicitationPresentation`、`structuredQuestionCard`、`structuredQuestionAnswers`、`createStructuredQuestionProjection`）验证多选描述、自定义往返、问题键匹配及 `AskUserQuestion` 工具行隐藏（`TOOL_ROW_HIDDEN true`）。`cd ling-cli && npm run build` 重建 dist；Python 生产代码未改，sidecar 二进制未变（SHA-256 `7b8b5a89809fe5c04fb0304df427a6b56b252764fb7dfd3767065016e6b37211`）。
  - 边界与未执行：Orca 表单不单独展示 Ling `header`；`ask_user` 无独立超时配置，保持等待直到回答/取消；Orca UI 多问题/选项描述/多选/自定义/取消/审批并发人工验收待重启/新建会话；未修改 Orca。
- 2027-01-01 阶段 8（会话生命周期、恢复与历史）实施：
  - Resume/旧会话（8.1/8.4）：bridge 保留历史工具/后台/标题/usage 恢复基线；新增 `Unknown session` 可操作错误；test-ling-cli 覆盖缺失会话错误与关闭活动会话；真实 sidecar 冒烟验证重启 resume、历史工具不重发、错误 workspace/未知 ID；旧会话不做 SQLite 迁移，文档说明无 ACP ID 映射限制。
  - Portable fork/rewind（8.2）：核对 Orca `acp-structured-agent-definitions.ts`（custom ACP `fork:'portable'`/`portableRewind:true`）、`structured-agent-session-replacement-catch-up.ts`、`structured-agent-session-fork.ts` 与 `acp-prompt-content.ts`：portable 流程新建 Ling session 并在首条 prompt 前放入独立 catch-up/handoff 文本块；新增 `ling-cli/src/acp/orca-context.ts`，bridge 在首轮吸收自动标题 snapshot 避免覆盖已有 Orca 标题；计划文件按 session 隔离，附件与 catch-up 路径引用保留；新增标题/上下文测试与计划隔离测试。
  - ACP 会话管理（8.3）：`protocol.ts` capabilities 增加 `list`/`fork` 与 methods；`index.ts` 增加 `session/list`（sidecar `session.list` 映射）、`session/fork`（sidecar `session.fork` + 新 bridge）、`session/close` 父会话释放（`bridge.closeSession`：活动先 cancel 再 dispose，不删除历史）并保留子会话 close 路由；`storage.py` 新增 `fork_session` 事务复制事件（新 event_id）与会话元数据；`sessions.py` 新增 `fork_session` 校验未知/活动/workspace；`server.py` 新增 `session.fork` RPC。新增 `ling-cli/src/tests/acp-server.test.ts`（6 项）、Python `test_rpc_session_fork_copies_history_without_touching_source` 与计划隔离测试。
  - 验证与产物：Python 全量 `634 passed, 3 skipped`；ling-cli `181 passed`；真实 `ling acp` + 真实 sidecar（本地假 OpenAI provider）`/tmp/ling-stage8-smoke.mjs`：`RESUME_OK`、`FORK_OK`、`CLOSE_OK`、`ACTIVE_CLOSE_OK`、`PORTABLE_OK`、`STAGE8_SMOKE_OK`（7 次假 provider 请求）；sidecar 重建并复制一致，SHA-256 `a1e8bdb812f844f65a3971838b01b54ded6202e6123e04b261e86baa2a2775ca`；`ling-cli/dist` 重建。Orca UI 中 portable fork/rewind 与 session close/list 人工验收待重启/新建会话；未修改 Orca。
- 2027-01-02 提示词调研与阶段 8.5 规划追加（仅文档，未改运行时）：
  - 调研：本地 mock 捕获 Claude Code 2.1.358（主 system 7,069 字符 + 动态 role=system 11,026 字符 + 12 工具描述 18,263 字符）与 Codex CLI 0.180.0（base developer 25,933 字符 + additional_tools 约 20.7k 字符 + skills/权限/multi-agent 分层），对照 Ling 单块 system prompt 约 10.5k–11.5k 字符；结论写入设计第 5 章。
  - 文档：设计新增提示词章节（初始为第 14 章，随后按用户要求前移为第 5 章，原 5–13 顺延为 6–14）及 13.1 测试专项；开发计划新增阶段 8.5（8.5.1–8.5.6：提示词资产基线、主提示词分层与简洁行为、工具描述/条件策略/子提示词、`ling-self` 精简与同步、预算/截断/缓存、评测与文档）；明确 `ling-self` 当前 `.agents` 源 4,795 字符、`ling-vscode/resources` 旧版 4,291 字符不一致、触发过宽且正文过长，并记录用户简洁高效偏好。
  - 代码/技能：未修改提示词、`ling-self` 或运行时代码；阶段 8.5 任务均为未开始状态。
- 2027-01-02 阶段 8.5.1（提示词资产盘点与基线）实施：
  - 新增 `ling/ling_eval/prompt_baseline.py`（只读、无网络）：构造固定路径 fixture，使用真实工具工厂与 MCP 管理工具、仓库内置 skills，记录主提示词常量/分 section、fixture 字符数、36 工具定义、explore/compaction/comment/user context/slash skill/Orca context、工具反馈与 `ling-self` 源/打包副本差异。
  - 文档：技术方案 5.3.1–5.3.5 记录基线；更正 5.2 早期简化数字（10,537/15 工具）与完整运行 fixture（11,700/26 工具）的差异；校正 5.4 中 MCP 管理工具有无的描述。
  - 验证：`cd ling && .venv/bin/python -m ling_eval.prompt_baseline` 连续两次输出字节一致，快照 JSON SHA-256 `9c8b3cb106e11243cbb018a6832375285360c622450e0916128f55dee8f55d68`；干净 Orca 11,700 字符/26 工具（描述 4,591、参数 JSON 6,438、定义 JSON 12,572）；AGENTS +125、memory +867、skills Orca +1,706（5 技能）/VS Code +3,098（8 技能 + inline policy）、Plan +1,097；`ling-self` 源 4,795 字符/121 行 vs 打包 4,291 字符/119 行不一致。
  - 运行时代码/提示词/技能未改；Orca 未改；8.5.2–8.5.6 未开始。
- 2027-01-02 阶段 8.5.2（主提示词分层与简洁行为重构）实施：
  - 代码：`ling/ling_agent/prompt.py` 去除历史任务补丁 `CORE_RULES`，新增 `OPERATING_PRINCIPLES`、`PRECEDENCE_POLICY`，重写 `IDENTITY`（surface-neutral）、`DURABLE_MEMORY_POLICY`、`COMMUNICATION_POLICY`、`SAFETY_POLICY`，并同步 `SKILL_POLICY`/`MEMORY_POLICY` 优先级口径；`build_system_prompt` 改为稳定核心 → 动态上下文 → 模式/host/feature 三层的单一 `system_prompt` 输出，稳定核心在所有 fixture/surface 下保持字节一致。
  - 测试与基线：更新 `ling/tests/test_ling_agent_prompt.py`（现 12 项）覆盖新分层顺序、稳定前缀、过拟合规则移除、优先级、简洁行为、自主/授权/steering/压缩；Python 全量 `636 passed, 3 skipped`；`prompt_baseline.py` 同步新常量/分层并两次运行一致（当前 JSON SHA-256 `0a92ea1dff3a5454b55fed9ba192be81e06abcebf39eccd640e431b75ecb7468`）。重构后干净 Orca 12,572 字符/26 工具（稳定前缀 5,708，描述 4,591、参数 JSON 6,438、定义 JSON 12,572），VS Code 12,688；AGENTS +125、memory +867、skills Orca +1,706/VS Code +3,098、Plan +1,097。
  - 产物：sidecar 重建并复制一致，`ling-vscode/resources/sidecar/ling-sidecar` 与 `ling-cli/vendor/darwin-arm64/ling-sidecar` SHA-256 `dc7d0af7833f536bbe1238bf75d0b60f6bd1aa441bdd5bc78c48c20207caf969`；未修改 TS/dist；未修改 Orca；8.5.3–8.5.6 未开始。
- 2027-01-02 阶段 8.5.3（工具描述、条件策略与子提示词整理）实施：
  - 提示词：`ling/ling_agent/prompt.py` 的 `TOOL_POLICY` 缩为通用探索/使用原则（2,641→912 字符）；`MCP_POLICY` 按是否存在 `mcp_*` 工具条件注入；精简 `SUBAGENT/BROWSER/COMPUTER/WEB/SKILL/ASK` 策略并保持按工具/surface 条件注入；移除 Orca 的 VS Code 文案与过时 approval 口径；`DURABLE_MEMORY_POLICY`/`SAFETY_POLICY` 统一 memory/AGENTS/CLAUDE 边界与全局 memory 例外；`PLAN_MODE_POLICY` 加起草前检查。
  - 工具描述：`tools/files.py`、`commands.py`、`questions.py`、`skills.py`、`subagents.py`、`memory.py`、`web.py`、`computer.py`、`mcp/tools.py` 迁入点对点规则并移除过时 approval/takeover 文案；`run_command` 改用 neutral “task card”。
  - 子提示词：`subagents.py` explore 增加证据边界/不确定性/不粘贴 raw dumps；`compaction/prompt.py` 增加用户指令优先、steering、外部内容非指令、wrap 续作/重读；`background_tasks.py` 通知纳入 steering；`questions.py` 取消反馈对齐；`ling_comment/prompt.py` 加简洁准确规则；其余工具反馈审计无改动。
  - 测试与基线：`test_ling_agent_prompt.py` 新增条件策略/Orca 无 VS Code 文案/工具描述/内存边界/子提示词测试，`test_ling_agent_questions.py` 放宽大小写；Python 全量 `641 passed, 3 skipped`；`ling-cli` `181 passed`；`prompt_baseline.py` 两次输出一致（JSON SHA-256 `3186e62e195e3567b95c44597620b6026358d8647c97f47d83cb3342c6587b43`），稳定前缀 5,876（hash `51fd92c1f16a20eff637def78da1cf0bb1f5f6edbf2d27c6d9745531cc18e3c1`），clean Orca 10,458/VS Code 10,162，36 工具描述 9,259/定义 23,075/参数 11,665。
  - 产物：sidecar 重建并复制一致，SHA-256 `2e14aefb69cc04d1d7a5ec22a45ed38930f3908d0a726de808f356e649c4ac9b`；未改 TS 源码/dist；未改 Orca；8.5.4–8.5.6 未开始。
- 2027-01-02 阶段 8.5.4（`ling-self` 下线与清理）实施：
  - 技能：删除 `.agents/skills/ling-self` 与 `ling-vscode/resources/skills/ling-self`，从 `ling-vscode/scripts/sync-skills.mjs` 移除；内置技能剩余 7 个。
  - 同步：`ling/ling_agent/skill_sync.py` 增加 `removed` 与 obsolete managed copy 清理（仅 `source: ling` 且 hash 匹配 manifest 时删除，本地修改保留）；本机同步结果 `removed=['ling-self']`，`inline-visualization` 本地修改保留，`~/.agents/skills/ling-self` 已删除。
  - 文档/测试：README、AGENTS、ling-vscode README 移除 `ling-self` 清单与 self-description；UI 测试占位名改 `sample-skill`；`prompt_baseline.py` 增加 `removed: true`；新增 `test_builtin_skills_exclude_removed_ling_self` 与旧托管副本清理/本地修改保留测试。
  - 验证：Python 全量 `644 passed, 3 skipped`；`ling-cli` `181 passed`；`ling-vscode` 全量测试/typecheck/build 通过；`prompt_baseline.py` 两次输出一致（JSON SHA-256 `fa6c4c21e9d07110ec892d934355b6eabcbeac1315339f985e793b5284202316`），skills Orca 11,824 / VS Code 12,920（各 -91），稳定前缀 5,876/hash `51fd92c1f16a20eff637def78da1cf0bb1f5f6edbf2d27c6d9745531cc18e3c1` 不变。
  - 产物：sidecar 重建并复制一致，SHA-256 `58c78923ddc6f454e2f95d73237db5ea4a54b8080eb275ac2a6e07dbc66f3d7c`；未改 Orca；8.5.5–8.5.6 未开始；Orca 新会话“你是谁”人工验收待用户执行。
- 2027-01-02 阶段 8.5.5（提示词预算、截断、缓存与诊断）实施：
  - 代码：`ling/ling_agent/prompt.py` 用 section 预算/优先级和 `PromptSectionInfo`/`PromptDiagnostic`/`PromptAssembly.report()` 替代尾部硬截断；稳定核心/安全永不截断；AGENTS 20k、memory 12k、skills 12k、tool policy 8k、MCP 4k 单 section 上限；全局预算按稳定核心→模式/工具策略→项目指令→memory→skills 分配；`format_skills_index` 增加统计诊断；稳定核心去除可选工具名硬编码。`agent.py` 保存 `prompt_report()`，`sessions.py` 在 `contextBreakdown` 增量返回 `prompt`，`/context` OMP 格式不变。
  - 测试：新增 section 上限/全局优先级/核心保护/技能索引诊断/报告/`contextBreakdown.prompt` 测试；Python 全量 `649 passed, 3 skipped`；`prompt_baseline.py` 两次一致（JSON SHA-256 `af7f69332eef7f89b6839c171cfc6a33ab04f7b87e8ee64461f2313ebb65b849`），稳定前缀 5,800/hash `6f68cef4cffe1a0995093acaebf5619e037f1cd4760ddf03dc6c4e62e78399fb`，clean Orca 10,382/VS Code 10,086，skills Orca 11,748/VS Code 12,844。
  - 产物：sidecar 重建并复制一致，SHA-256 `288710a50c459b448a0b0f621bcc9239addd39d582ce296f4690408221c3e9c5`；未改 Orca；8.5.6 未开始。
- 2027-01-02 阶段 8.5.6（提示词评测、文档与验收）实施：
  - 评测：新增 `ling/ling_eval/prompt_eval.py`：离线 10 个 fixture 场景（self_intro/concise_explanation/read_before_edit/verification/refusal_blocker/plan_mode/skills/memory/subagent/no_tools）全部通过；可选 `--live` 只读本机 Ling 配置，支持 `--model`/`--scenario`/`--max-tokens`/`--timeout`/`--output`，不打印 key。DeepSeek live 4 场景通过（75/67/315/185 字符）；GPT-5.6-sol 25s/45s 超时（TimeoutError）如实记录，未伪造结果；未添加模型表达 profile（无需求证据）。
  - 测试：新增 `ling/tests/test_ling_agent_prompt_evals.py`；Python 全量 `649 passed, 3 skipped`；`ling-cli` `181 passed`；`ling-vscode` 全量测试/typecheck/build 通过。
  - 文档：同步 README、AGENTS、ling-vscode README、ling-vscode CHANGELOG（Unreleased）、ling/ling_eval/README、设计 5.12；提示词 clean Orca 基线 11,700（8.5.1）→10,382（8.5.5，-11.3%）。
  - 产物/未完成：sidecar 沿用 SHA-256 `288710a50c459b448a0b0f621bcc9239addd39d582ce296f4690408221c3e9c5`；未改 Orca；Orca 新会话人工行为验收待用户执行。
- 2027-01-02 阶段 9.1（可配置 hooks）实施：
  - 代码：新增 `ling/ling_agent/hooks.py`（`ConfiguredHooks`、配置校验、信任/禁用、stdin JSON、事件调度、timeout/fail-open、pre_tool_use deny/exit2 + matcher、stop continue 上限、`.agents/hooks.log` JSONL 脱敏）；`local_settings.py` 增加 `hooks_enabled()`；`command_process.py` 增加可选 `stdin_data` 管道与 stdin task 清理；`agent.py` 接入 session_start（create/resume）、user_prompt_submit、pre/post tool（pre 在 read guard 与 approval 之间、post 在 spill/session 提交后）、stop 与 session_end（close）。
  - 测试：新增 `ling/tests/test_ling_agent_hooks.py` 7 项；Python 全量 `656 passed, 3 skipped`；`ling-cli` `181 passed`；`ling-vscode` 全量测试/typecheck/build 通过。
  - 文档：README、AGENTS、ling-vscode README、CHANGELOG（Unreleased）与设计第 15 节同步 hooks 配置/信任/事件/超时/脱敏说明。
  - 产物：sidecar 重建并复制一致，SHA-256 `26241420a8a15c3388549ee07fee7a7b32a7f6bdd594851b0563c6789c6ac415`；未修改 Orca。
- 2027-01-02 阶段 9.2（自定义命令/轻量插件）实施：
  - sidecar：新增 `ling/ling_agent/commands.py`（工作区/全局 `.agents/commands/*.md`，`LING_GLOBAL_COMMANDS_ROOT` 覆盖全局根，工作区覆盖全局；frontmatter `description`/`argument-hint`；`$ARGUMENTS`/`${ARGUMENTS}`/`$1` 占位；截断与非法/保留文件诊断）；`agent.py` 在技能展开前展开自定义命令并保留 `displayText`；`ling_rpc/sessions.py`/`server.py` 新增 `commands.list`/`commands.load`。
  - ACP/Orca：`ling-cli/src/acp/commands.ts` 增加 `parseCommandsList`/`formatCustomCommandPrompt`/`isValidCommandName` 与 `buildAvailableCommands` 的 `commandNames`；`bridge.ts` 刷新时读取自定义命令，命令排在内置之后、技能之前，`/name args` 走 `commands.load` 展开，旧 sidecar 无 RPC 时降级。
  - TUI/VS Code：`ling-cli/src/tui/App.tsx` 并行加载 `commands.list`/`skills.list`，菜单合并并转发原始 slash 文本；VS Code 由 sidecar 统一展开，无需前端改动。
  - 测试：Python 新增 `test_ling_agent_custom_commands.py` 4 项与 `test_rpc_custom_commands_list_load_and_start_expansion`；TS 扩充 `acp-commands`/`acp-bridge`/`app` 覆盖自定义命令优先级、展开、非法文件过滤、旧 RPC 降级与 TUI；真实 `ling acp` + sidecar 冒烟 `REAL ACP COMMANDS SMOKE: PASS`。
  - 验证与产物：Python 全量 `661 passed, 3 skipped`；`ling-cli` `188 passed`；`ling-vscode` 全量测试（92 Python RPC 测试 + extension 测试）/typecheck/build 通过；sidecar 重建并复制一致，SHA-256 `4ee40cc06e4bce3fca5fb3938cfad945f9738afa5bf5843d32575a6accdc79e2`；`ling-cli/dist` 已重建；文档同步 README、AGENTS、ling-cli/ling-vscode README、CHANGELOG 与设计第 16 节；未修改 Orca。
  - 未执行：Orca UI 中自定义命令斜杠菜单人工验收（需新建会话/重启加载新 sidecar 与 dist）。
- 2027-01-02 阶段 9.3（MCP resources/prompts/apps 评估）结论：已评估并跳过，不实现：
  - 实测：通过 MCP 客户端连接 `~/.agents/mcp.json` 中的 Ling 自有 MCP：`techspec`（HTTP）暴露 3 个工具、0 resources、0 resource templates、0 prompts；`confluence`（mcp-atlassian stdio）暴露 20 个工具、0 resources、0 resource templates、0 prompts，虽声明 `io.modelcontextprotocol/ui` 扩展能力，但无 `ui://` resource 或工具 UI `_meta`，实际无 MCP Apps。
  - 结论：当前没有真实 resources/prompts/apps 使用场景；prompts 与现有 skills/自定义命令重叠，apps 无宿主渲染通道（Orca custom ACP/TUI）；暂不实现。未来如接入确有 resources/prompts 的 MCP 且出现实际需求，再以 Ling 工具或斜杠命令方式轻量评估；MCP Apps 记录为宿主限制。
  - 文档/验证：设计文档新增 6.3 评估结论；仅文档改动，无运行时/测试变更；未修改 Orca。
- 2027-01-02 阶段 9.4（Prompt suggestions / 账号用量 / 成本展示边界）结论：已核对并完全跳过，不实现：
  - Prompt suggestions：Orca 1.4.329 宿主原生支持非 Claude/Codex ACP 聊天的建议（`structured-prompt-suggestion-controller.ts` 说明覆盖 ACP and other non-native structured agents；仅排除 claude/codex），但需开启主开关「建议的提示词」与 opt-in `chat.promptSuggestionsForOtherAgents`（默认关闭，`nativeChatPromptSuggestionsFallback` 默认 false），由启用的预测 agent（claude/codex/antigravity/opencode/grok，auto 默认）通过额外快速请求生成；Ling custom ACP 不是预测器，也没有 ACP 建议字段，Ling 侧无需改动。
  - 成本：ACP `UsageUpdateSchema` 支持 `cost: {amount, currency}`，但 Orca `acpWindowUsage` 仅映射 `used`/`size`，忽略 `cost`；`AgentSessionContextUsage` 无成本字段，无单会话成本展示；Ling 也无模型价格/成本数据，不发送伪造 cost。
  - 账号用量/配额：Orca `supportsSessionAccountUsage` 仅 codex/claude/antigravity，API spend 仅固定 provider（claude/codex/opencode-go/muse），无 custom ACP/Ling 通道；无法在 Orca 显示 DeepSeek/Sub2API 余额或配额。
  - 方案评估：曾讨论 Ling 侧 `/usage`（DeepSeek `/user/balance` 实测 200；Sub2API `/v1/usage` 文档存在但本机超时）作为替代，但用户确认 9.4 完全跳过，不实现 `/usage`。
  - 文档/验证：设计第 11 节对照表与新增第 17 节同步结论；仅文档改动，无运行时/测试/sidecar 变更；未修改 Orca。
- 2027-01-02 阶段 9.5（Steering inject / background wakeup / 原生 checkpoint 边界）结论：已只读核对并跳过实现（2027-01-02 用户确认）：
  - 结论：Orca 1.4.329 的 custom ACP 固定使用 `GENERIC_ACP_DIALECT`，三者均没有可行的 Ling 侧扩展点，不实现兼容性 hack，记录为需要 Orca 变更的限制/上游提案。
  - Steering：共享 `_session/steering` 扩展（`initialize._meta.steering.supported` + `_session/steering`，outcome `injected|promptRequired|failed`）只在 Copilot/OMP/OpenCode 等 dialect 启用，或 Antigravity `promptSteers`；custom ACP 的 generic dialect 不读取 Ling 的 `_meta`，能力保持 `steering: 'queue'`，Orca 不会发并发 prompt/steering；当前仍由 Orca 排队、Ling 轮次结束后再发。
  - Background wakeup：generic dialect 缺少 `reactiveWakeups`/`wakesOnBackgroundExit`/`toolBackgroundTasks`/`backgroundTaskStop`/`canOutliveTurn`/`inTurnBackgroundExecute`/`agentTaskKill`；`wakesOnBackgroundExit` 为 `none`，turn 结束后运行中工具结算，Ling 的 thread-scoped 后台通知只作为消息显示，不开启新 turn、不生成原生后台任务行/Stop。Ling 已有后台完成通知与 sidecar 续跑近似，无法单方面启用 Orca wake。
  - 原生 checkpoint：`acp-structured-agent-definitions.ts` 对 ACP 固定 `rewind: true`/`portableRewind: true`、`fork: 'portable'`（仅 transcript import 特例为 `tip`），仅 Claude/Codex/Muse 等原生 structured lane 使用 `fork: 'checkpoint'`；custom ACP 无配置项可切换。Ling 已实现 `session/fork` 与 portable fork/rewind 边界，不改不兼容协议。
  - 文档/验证：设计新增第 18 节记录上游提案；仅文档改动，无运行时/测试/sidecar 变更；未修改 Orca。
- 2027-01-02 阶段 9.6（macOS computer use / 浏览器桥增强）结论：已跳过实现（2027-01-02 用户确认）：Orca 场景统一使用 Orca 提供的 `orca-cli` / `orca-computer-use` 共享技能与 CLI，Ling 在 Orca surface 已隐藏自有 browser/computer 工具与技能，无需把 `computer_*` 扩展到 macOS 或增强 `browser_bridge`；VS Code/TUI 保留现有能力，本轮不新增。仅文档改动，无运行时/测试/sidecar 变更；未修改 Orca。
- 2027-01-02 阶段 9.7（Prompt/上下文体验超越项）实施：
  - `@file` 提及：新增 `ling/ling_agent/mentions.py`（去围栏/行内代码、忽略邮箱与越界/缺失路径、支持引号空格/绝对路径/中英文标点截断、去重与最多 8 个），`agent.py` 在用户消息中追加 `Referenced files`（相对+绝对路径及 read_file/extract_document_text 提示）并把文件加入 `active_paths`，保留原始 `displayText`/标题；TUI、VS Code、Orca ACP 统一由 sidecar 解析（Orca generic ACP 不发送 resource_link）。
  - 其他子项：选区/当前文件上下文、PDF/DOCX/PPTX 提取、图片理解、代码检索引用已有实现，记录评估结论不重复改动。
  - 测试与产物：新增 `test_ling_agent_mentions.py` 3 项与 RPC 测试 1 项；Python 全量 `665 passed, 3 skipped`；`ling-cli` `188 passed`；`ling-vscode` 全量测试/typecheck/build 通过；sidecar 重建两份一致 SHA-256 `3f18114e6414d3986280983f15161fe6704201093faad2da7d3552491ede07c8`；未修改 Orca。
- 2027-01-02 阶段 9.8（性能与成本优化）实施：
  - 基准：新增 `ling/ling_eval/perf_benchmark.py`（固定本地基准，无网络），场景含 timeline 长历史与 2000 stream deltas、100 memory 的 prompt、技能加载、基础工具、MCP lazy cache（无连接）、4MB 图片附件；baseline 与优化后均记录。
  - 优化：`TimelineProjector` 使用 id/index 字典 O(1) 更新并优化 snapshot 可变字段拷贝；`memory.py` 增加按文件 mtime_ns/size 失效的解析缓存（上限 512）。timeline push 31.9→11.0 ms、snapshot 16.8→6.5 ms、prompt build 9.53→1.82 ms（prompt 输出 27,863 字符不变）；技能 ~0.87 ms、tools ~0.026 ms、MCP lazy ~0.18 ms/0 连接、4MB 图片 ~8.5 ms 无显著变化。
  - 测试与产物：新增 timeline 长流索引/快照隔离与 memory 缓存失效测试；Python 全量 `668 passed, 3 skipped`；`ling-cli` `188 passed`；`ling-vscode` 全量测试/typecheck/build 通过；sidecar 重建两份一致 SHA-256 `610432dbfbcd4d7d62aceb3247b391c9e051e7923d4575926dd921b61d603821`；未修改 Orca。
- 2027-01-02 阶段 10.1/10.3/10.4（ACP 回放、真实 sidecar 冒烟、全量回归与产物同步）：
  - 10.1：新增 `ling-cli/src/tests/fixtures/acp-session-replay.json` + `ling-cli/src/tests/acp-replay.test.ts`（重放 snapshot/delta/tool/usage/title/commands/compaction/delete），新增 `ling/ling_eval/acp_smoke.py`（真实 `ling acp` + 内置 sidecar + 本地假 OpenAI-compatible provider，覆盖 initialize/session/new/image prompt/tool/custom command+@file/compact/resume/delete）；冒烟输出 `ACP SMOKE PASSED`。
  - 10.3：Python `668 passed, 3 skipped`；`ling-cli` `189 passed`；`ling-vscode` `Ran 93 tests OK` + typecheck/extension/webview build 通过；已知 warning 为 Vite chunk >500 kB（既有）。
  - 10.4：`ling-cli/dist/index.js` SHA-256 `5b9daa39ecbabdb223497b563f0b79331427f57b3e4f009a81ecdaec9834672c`；两份 sidecar SHA-256 一致 `610432dbfbcd4d7d62aceb3247b391c9e051e7923d4575926dd921b61d603821`。
  - 文档：`ling/ling_eval/README.md` 增加 ACP 冒烟命令，AGENTS 同步；10.2 人工 UI 验收待用户确认/执行，10.5/10.6 待完成；未修改 Orca。
- 2027-01-02 阶段 10.2（Orca 1.4.329 人工 UI 验收）：
  - 在用户打开的 Ling 聊天（`geekseek-tong-flow` / DeepSeek Flash High）完成：@file+read_file、图片 UI 粘贴输入、`/pdf`、`/context`、`/rename`、`/plan` 进入/退出与 CreatePlan、`/compact`、TodoWrite 任务清单、Task 子代理、run_command 审批卡点击 Allow once、mcp_list_servers 2 个服务器；标题更新为 `10.2 验收`，截图与 `orca agent read` 文字记录均已核对。
  - 未在本轮点击的 UI 项：会话恢复/删除/fork 菜单（避免删除/分叉当前聊天；10.1 冒烟/回放和既有自动化测试覆盖协议路径）；实时输出逐帧视觉（自动化覆盖）；无失败项；测试计划文件已清理；未修改 Orca。
- 2027-01-02 阶段 10.7（Orca 打包可视化 skill 适配）实施：
  - 背景与源码核对：Orca 1.4.329 的 `orca-chat-visuals` 位于 `Resources/native-chat-visuals/skills/orca-chat-visuals/SKILL.md`，要求写 HTML 到 `ORCA_CHAT_SCRATCH_DIR` 并输出 `::orca-visual{file=...}`；custom ACP 启动不提供 `skillRoots` 且会剥离 scratch 环境，但保留 `ORCA_CLI_COMMAND`/`ORCA_USER_DATA_PATH`/`ORCA_AGENT_SESSION_ID`。Orca 读取视觉文件的目录为 `$ORCA_USER_DATA_PATH/chat-scratch/<sha256(sessionId).hex[:32]>`。
  - 实现：新增 `ling/ling_agent/orca.py`；`ling-cli/src/config.ts` Orca surface 推导并设置 `LING_ORCA_SKILLS_ROOT` / `ORCA_CHAT_SCRATCH_DIR`（0700 目录，其他 surface 清除）；`skills.py` 支持 `orca_root` 与多行 YAML 描述，`skill_available_on_surface` 限定 Orca visuals；`prompt.py` 注入 Orca visuals 策略（非 Plan 模式）；`Workspace`/`tools/files.py`/`effects.py`/`file_state.py` 增加 `extra_write_roots`/`resolve_write` 并仅放行 scratch 绝对路径，仍走审批且不进入工作区 diff；`agent.py`/`sessions.py` 接线。
  - 测试与冒烟：新增 `ling/tests/test_ling_agent_orca_visuals.py` 6 项与 `config.test.ts` Orca env 推导测试；Python 全量 `674 passed, 3 skipped`；`ling-cli` `190 passed`；`ling-vscode` `Ran 93 tests OK` + typecheck/extension/webview build 通过；`acp_smoke` → `ACP SMOKE PASSED`；重建后的 sidecar 在 Orca env 下 `skills.list`/`skills.load` 成功加载真实 Orca skill。
  - 产物与文档：sidecar 重建并复制一致 SHA-256 `e4339fb65ebe7f75f38ad49c0867e0ff5967014b6cb69cbd2cb6e0da0929e421`；`ling-cli/dist` 重建（`config.js` `93df6206e755acb270970d988d476f11d6e4131c455db7369964daec0bcbd7fe`，`index.js` `5b9daa39ecbabdb223497b563f0b79331427f57b3e4f009a81ecdaec9834672c`）；同步设计第 4.7/11/24 节、README、AGENTS、ling-cli/ling-vscode README、CHANGELOG 与计划 10.5/10.7/限制清单。未修改 Orca；真实 Orca UI 渲染需新建 Ling 会话/重启（旧进程仍加载旧代码）。
- 2027-01-02 阶段 10.6 阻塞记录：用户说明 Codex 模型暂不可用，10.6.1 独立/Codex 只读安全与性能评审暂缓，待模型可用后补做；其余改造项已完成并验证。
- 2027-01-02 阶段 10.8（移除默认步数上限与 Windows CI 修复）实施：
  - 步数：核心 `Agent.max_steps`、`HarnessConfig` 主/子代理步数默认改为 `None`（无上限）；`LING_MAX_STEPS` 保留为显式高级/eval 覆盖；CLI/VS Code 移除 `maxSteps` 配置、环境注入与 UI/transport 校验，旧值忽略；清理本机配置文件残留字段。
  - CI：修复已推送提交 `d63d673` 在 Windows 的失败项：PowerShell 命令包装传播原生命令 `$LASTEXITCODE`（修复 hook exit 2），测试隔离 `USERPROFILE`、统一 `.resolve()`/`.as_posix()` 路径断言、Windows 跳过 POSIX 权限位断言。
  - 验证与产物：Python `676 passed, 3 skipped`；`ling-cli` `190 passed`；`ling-vscode` `Ran 94 tests OK` + typecheck/extension/webview build；`ACP SMOKE PASSED`；sidecar 重建两份一致 SHA-256 `7e66fa7fce5d23d445651660fbeb7696a0b42106916be480e586dcad9c504c85`；`dist/config.js` `1a4164c4388c8a00f26416a345cc65b775d31f3f090a84459265de222fdfcf86`。未修改 Orca。
- 2027-01-02 阶段 10.9（预审批拒绝工具失败态修复）实施：
  - 根因：`Session._pre_tool_hook` 先提交 `ToolExecutionStarted`，但 read guard / 配置 pre hook / 审批拒绝路径由 `Agent._execute_tool` 直接返回错误结果而不派发 `PostToolUse`；`Session` 依赖 `PostToolUse` 提交 `ToolResultCommitted`，导致 timeline 工具永久 `running`（Orca 显示「正在编辑 README.md」）。
  - 修复：`PostToolUse` 增加 `blocked`；`Agent._execute_tool` 在 PreToolUse 拒绝/异常时派发 `PostToolUse(blocked=True)`；`Session` 记录已提交 `_tool_result_ids` 去重并用 blocked 事件补交失败结果；spill/configured post hooks 跳过 blocked。
  - 验证与产物：Python 全量 `676 passed, 3 skipped`；新增 blocked 标记与盲编辑 timeline 失败断言；sidecar 重建并复制一致 SHA-256 `e0885da34595f80e5fa899b7841bcb5f90630f6908e98a2df0c9c817fb320602`。未修改 Orca。
- 2027-01-02 阶段 10.10（移除 Plan 模式与 `/plan`）实施：
  - 决策：用户实测认为不需要独立 Plan 模式及 `/plan`，代理可按全局/项目约定自然写开发计划。
  - 实现：删除提示词 `PLAN_MODE_POLICY`/`plan_mode` 段落和工具过滤，`create_plan`/`update_plan` 与编辑工具始终可用；删除 Session/storage/SessionService/RPC/ACP bridge 的 `planMode` 状态、字段和 `/plan` 内置命令；保留 `PlanStore`、计划文件 CodeLens 与 Orca 计划文档卡片；旧 DB 列和旧快照 `planMode` 字段忽略；更新 baseline/eval、测试与文档。
  - 验证与产物：Python `675 passed, 3 skipped`；`ling-cli` `187 passed` + build；`ling-vscode` typecheck/extension/webview build 与 sidecar 测试通过；`prompt_eval` 离线全通过；`ACP SMOKE PASSED`；sidecar 重建两份一致 SHA-256 `43a04c6b01b1e3125bd51b25f8f078fb41fd5c36f4fd5fd1636cd83be8fcb6df`。未修改 Orca。
