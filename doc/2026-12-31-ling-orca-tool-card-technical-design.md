# Ling 在 Orca 中工具卡片渲染对齐技术方案

> 状态：待实施；已根据 2026-12-31 Codex 只读评审修订。
>
> 开发任务、依赖与验证方式见
> [`2026-12-31-ling-orca-tool-card-development-plan.md`](2026-12-31-ling-orca-tool-card-development-plan.md)。
>
> 基线：`main` 提交 `df202e6`；当前工作区另有未提交的 ACP `session/resume` 修复，与本需求相互独立。本方案不修改会话恢复协议，但工具事件基线处理必须在恢复场景下独立正确，不能依赖该补丁是否合入。
>
> 约束：**只允许修改 `/Users/guyi/ling-agent-vscode`，不修改 Orca 源码、安装包或数据。** 目标是与当前安装的 Orca 1.4.328 配合，让 Ling 的工具卡片达到 Claude Code 在 Orca 中的主要展示效果，而不是所有工具视觉完全一致。

## 0. 背景与现状

Ling 作为 Orca 的自定义 ACP agent 接入后，工具卡片当前显示成类似：

```text
run_command: ls -a; echo '---'; head -5 go.mod; ...
{"kind":"io","input":"ls -a; echo '---'; head -5 go.mod; ...","output":""}
write_file: examples/bubble_sort/main.go examples/bubble_sort/main.go
```

而 Claude Code 在 Orca 中显示为：

- 折叠行：一句简短说明，例如 `Check imports and related tests`
- 展开后：完整命令，例如 `cd ... && sed ...`，以及工具输出
- 工具分组使用对应类别和状态，例如「运行了 N 条命令」「添加了 subprocess_env.py +45」

Claude Code 的摘要不是 Orca 在渲染时调用 AI 生成的，而是 Orca 直接使用工具调用自带的结构化字段。Orca 根据 ACP `tool_call` / `tool_call_update` 中的 `name`、`title`、`kind`、`rawInput`、`content`、`rawOutput` 等字段，按内置规则渲染。

## 1. 目标与非目标

**目标**

- `run_command` 折叠行显示模型生成的 `description` 或有意义摘要，展开后显示完整 `command` 和输出；失败命令保留失败状态和可读输出。
- `read_file`、`grep`、`glob`、`list_files`、`search_codebase`、`web_search`/`web_fetch` 使用 Orca 已有分类与可读目标。
- `write_file`/`edit_file` 在条件满足时显示路径和 diff/编辑卡片；覆盖写不得把旧文件内容误报为新增行，截断或失败时不宣称已落盘。
- 工具分组标题、图标和状态依据正确工具类别显示，而不是统一的「已使用 N 个工具」。
- 审批请求显示真实命令/路径/参数，不因模型摘要而隐藏实际操作。
- 不改变 Ling 的 TUI、VS Code webview、sidecar RPC 兼容性和非 Orca ACP 客户端的基本行为。
- 不依赖 Orca 侧任何修改。

**非目标（本期不做）**

- 不修改 Orca 的渲染代码、安装包或数据。
- 不做跨工具的统一 AI 摘要；命令说明复用 Ling 模型已经生成的 `description`，缺失或与命令重复时由 Orca 已有规则回退到命令首行。
- 不保证所有工具分组、超大输出完整展示和子代理轨迹与 Claude Code 完全一致；这些受 Orca 当前实现限制。
- 不保证 Ling 特有且 Orca 没有对应模板的工具（如 `computer_*`、`browser_bridge`、`memory_*`、`load_skill`）拥有专属卡片；这些工具使用通用结构化展示或后续单独补映射。
- 不重做 `ask_user` 交互、子代理轨迹、审批 UI 的完整产品设计；只修正其工具调用数据字段和标题显示。
- 不解决 Orca 1.4.328 自身的 AI Vault 会话历史扫描 bug（上游 PR `#97243`）。

## 2. 关键发现与决策

| 编号 | 发现 | 决策 |
|---|---|---|
| F1 | Orca 渲染逻辑在客户端：`src/main/acp/timeline/acp-tool-timeline.ts` 将 ACP 更新转成 journal tool-call；`src/shared/native-chat/tools/native-chat-tool-line-label.ts`、`native-chat-command-row.ts`、`native-chat-tool-icon.ts` 决定摘要、分组、图标、展开内容 | D1：只调整 Ling 发出的 ACP 工具调用数据，匹配 Orca 已有字段契约；不改 Orca |
| F2 | Orca 的 ACP `ToolCall`/`ToolCallUpdate` schema 支持可选 `name`；工具名优先级为 `dialect.toolName?.(update) ?? update.name ?? ... ?? update.title`。Ling 当前没有发送 `name`，Orca 把 `title`（`run_command: <命令>`）当工具名，精确匹配失败，类别落到普通工具 | D1：发送 ACP `name` 字段，不再把 `name: target` 拼进 `title` 作为工具身份；对空名称占位不发送空 `name` |
| F3 | Orca 命令工具按精确名称识别（如 `run_command`、`Bash`、`shell` 等）；命令摘要优先取 `rawInput.description`，无说明或说明与命令相同时回退命令首行；展开内容取 `rawInput.command`/`cmd` | D2：`run_command` 的 `rawInput` 发送原始参数 `{command, description, background?, timeout_seconds?}`，`name` 为 `run_command` |
| F4 | Ling sidecar 已有原始参数 `ToolTimelineItem.arguments`，且 `run_command` 的 schema 已强制模型生成 `description`；但 `ui_events._tool_entry` 只把参数拼进 `details` 字符串并构造面向 UI 的 `detail`，没有把 `arguments` 传给 ACP bridge；bridge 又用 `tool.detail` 当 `rawInput` | D3：sidecar 工具快照新增结构化 `arguments`、实际 `output`、`error`（以及可选 `exitCode`）；保留旧 `details`/`detail` 供 VS Code/TUI 使用 |
| F5 | Ling bridge 当前 `content` 使用 `tool.details`（包含 `Tool:`、`Arguments:`、`Output:` 调试行），导致 Orca 展开内容混乱且重复；Ling 失败工具 `output` 与 `error` 相同，直接拼接会重复 | D4：ACP `content` 只发送真实工具输出/错误，`error == output` 时去重；不再把 `tool.details` 调试行当 ACP 输出 |
| F6 | Orca 文件 diff 卡片主要识别 `Write`/`Edit`/`MultiEdit`/`str_replace` 等工具名及 `file_path`/`path`、`old_string`/`new_string`、`content` 字段；Ling 使用 `write_file`/`edit_file`、`old_text`/`new_text`。`write_file` 覆盖已有文件时若只传 `content`，Orca 会把整文件按新增行展示；Ling 已有 `previousContent`/`previousExists`/`previousTruncated` 元数据但未暴露。另外 `list_files`、`search_codebase`、`spawn_subagent` 等名称不在 Orca 当前分类表中 | D5：在 Ling 内提供 `surface === "orca"` 的兼容映射层：命令/读取/搜索等尽量使用 Orca 已识别名称；文件编辑按新增/完整覆盖/截断/失败分支映射；无模板工具回退真实名称 + 原始参数 |
| F7 | Ling bridge 的 `emitToolUpdates` 只记录并比较 `status`，仅当状态前进时发 `tool_call_update`；若参数、`description` 或输出在状态不变时更新，Orca 收不到 | D6：按工具调用保存上一次完整 payload 签名；首次发 `tool_call`，运行中任一展示字段变化发 `tool_call_update`，终态锁定并发送完整终态 payload |
| F8 | Orca 的权限请求展示 `acpPermissionPresentation`：非空且不等于命令的 `title` 会被当作已经说明操作，导致 `rawInput` 不进入 detail；普通文本也不会作为 diff 展示。若用 `description` 当审批 `title`，审批人可能只看到模型摘要而看不到真实命令/路径 | D7：对 `session/request_permission` 省略 `title`（使用独立 permission Update 类型/可选 title），设置可识别 `name`（如 `run_command`/`Write`/`Edit`），携带真实 `rawInput`；保留原有审批选项和决策协议 |
| F9 | Ling 当前审批对象只暴露 `approval_id`，bridge 的 `toolCallId` 用 `approval.id`；Orca 通过 `toolCallId` 查找正在运行的 tool call（`runningCall`），`approval_id != call_id` 时无法关联真实工具参数 | D7：sidecar 在审批请求中额外透传 `callId`（来自 `ApprovalTimelineItem.call_id` / `ApprovalRequest.call_id`）；审批 ACP `toolCallId` 使用 `callId`，`approval_id` 仍用于 `approval.resolve` |
| F10 | Orca `AcpToolTimeline` 在终态时清理运行缓存；若之后收到无状态或旧快照更新，会被当成 running，且 `exitCode` 不会从旧 `rawOutput` 继承；`content` 是替换而不是追加 | D6：终态首次出现即锁定；终态更新必须携带完整 `status/name/title/kind/rawInput/content/rawOutput`；丢弃旧快照/迟到更新；必要时只重发完整终态，不发送无状态更新 |
| F11 | 当前 bridge 的 resume 路径直接赋值 `this.snapshot`，不走 `applySnapshot`；若恢复后快照带历史工具，当前 bridge 的 `emittedToolCalls` 为空，可能在首轮把历史工具重新发成 `tool_call` | D8：增加独立的历史基线初始化逻辑（从 resume/open 快照登记已有工具 ID/终态），只对之后的首次出现工具发 `tool_call`；单测不能依赖未提交的 `session/resume` 补丁行为 |
| F12 | 旧 sidecar 可能缺少新增字段；时间线在工具参数流式阶段会出现空 `name` 占位；长历史下每次快照都遍历/序列化全部 entries 可能有性能风险 | D9：bridge 对缺失字段优雅降级到旧字段；空名称不发空 `name` 并在名称到达后更新；终态工具快速跳过、只在需要时构建/比较 payload，增补长历史性能测试 |
| F13 | 现有 TS 类型缺少 `tool.arguments/output/error/exitCode`、ACP `name`/`rawOutput`/可选 permission `title`；`TOOL_KIND_BY_NAME` 缺少 `search_codebase`；构建侧必须有 `build:sidecar:binary` 先于 `build:sidecar` | D10：同步类型与 kind 映射；计划中写明正确构建顺序 |

## 3. 数据契约与映射设计

### 3.1 Ling sidecar 快照字段

在 `ling/ling_rpc/ui_events.py` 的 `_tool_entry` 返回的 `tool` 对象中新增可选结构化字段，保留原有字段：

```json
{
  "id": "tool-call-id",
  "name": "run_command",
  "action": "Run",
  "target": "ls -la",
  "status": "Completed",
  "details": ["Tool: run_command", "Arguments: {...}", "Output: ..."],
  "detail": {"kind": "io", "input": "ls -la", "output": "..."},
  "arguments": {"command": "ls -la", "description": "List workspace files"},
  "output": "...",
  "error": null,
  "exitCode": 0,
  "writeMeta": {
    "previousContent": "...",
    "previousExists": true,
    "previousTruncated": false
  }
}
```

约束：

- `arguments` 使用 `ToolTimelineItem.arguments` 原始结构，不做意图改写。
- `output` 为 `ToolTimelineItem.output`；`error` 为 `ToolTimelineItem.error`；`exitCode` 仅当原始工具 metadata 是整数时提供。
- `writeMeta` 仅在 `write_file` 且原始 metadata 包含 `previousContent`/`previousExists`/`previousTruncated` 时提供，供 Orca surface 判断覆盖写能否安全展示 diff。
- 审批请求对象新增 `callId`（优先级：`item.call_id` 非空，否则 `request.call_id`）；原 `id` 仍为 `approval_id`，供 `approval.resolve` 使用。
- `details`、`detail`、`target`、`action` 保持当前语义，避免破坏 VS Code webview、TUI 与已有测试。
- 现有快照已通过 `details` 字符串包含参数与输出，本改动不扩大工具数据暴露边界；不引入模型 key/环境变量等凭据。
- 旧 sidecar 没有上述新字段时，bridge 必须按旧语义降级，不产生异常或空工具卡片。

### 3.2 Ling ACP bridge 的统一构建

在 `ling-cli/src/acp/` 新增纯函数模块（建议 `tool-call.ts`），统一负责 `TimelineEntry -> AcpToolCall` 和 `ApprovalRequest -> AcpPermissionToolCall` 转换，至少包含：

- `toolCallFromEntry(entry, index, surface, options)`
- `permissionToolCallFromApproval(approval, surface)`
- payload 字段：`toolCallId`、`name`、`title`、`kind`、`status`、`rawInput`、`content`、`rawOutput`
- payload 变更签名/状态推进辅助函数（供 `emitToolUpdates` 使用）

基础字段规则：

- `name`：Ling 原始工具名；Orca surface 使用 D5 兼容名称表；原始名为空字符串时不要发送空 `name`（回退不设置名或 `title` 占位，名称到达后通过更新补齐）。
- `title`：普通 `tool_call`/`tool_call_update` 面向人或部分客户端的后备标题，优先 `description` / `target` / 工具名；Orca 有 `name` 时不会用 title 当工具身份。**权限请求的 `title` 规则见 3.5，不能简单使用 description。**
- `kind`：沿用现有 Ling 工具名到 ACP kind 映射，补充 `search_codebase -> search`；兼容名称映射后也保持语义，如 `run_command -> execute`、`read_file -> read`、`write_file/edit_file -> edit`。
- `status`：沿用现有映射：`requested/waiting -> pending`、`running -> in_progress`、`completed/success -> completed`、`failed/cancelled -> failed`。
- `rawInput`：默认发送 `tool.arguments` 原始参数；Orca surface 对需要字段适配的工具发送兼容对象（见 3.3）；旧 sidecar 缺失 `arguments` 时退回旧逻辑（`tool.detail`/`undefined`），避免崩溃。
- `content`：仅当 `output`/`error` 有实际内容时发送文本块；`error == output` 时只保留一份，避免失败文本重复；不再发送 `tool.details` 的 `Tool:/Arguments:/Output:` 调试行。
- `rawOutput`：如提供 `exitCode` 且存在输出/错误文本，可附加 `{ exitCode }` 或含 `stdout`/`stderr` 的结构，确保 Orca `outputText` 不把对象 JSON 当输出显示；仅在验证 Orca 1.4.328 行为后确定最终形状。
- 协议类型：`AcpToolCall` 增加可选 `name`、`rawOutput`；权限请求使用允许省略 `title` 的类型，避免继续把 `title` 设为必填。

### 3.3 Orca surface 兼容映射表

仅在 `surface === "orca"` 时启用以下名称/字段适配；其他 ACP 客户端按原始名称和原始参数发送。映射表以纯数据常量维护，并补单元测试。

| Ling 工具 | Orca ACP `name` | `rawInput` | 预期 Orca 展示 |
|---|---|---|---|
| `run_command` | `run_command` | 原始 `{command, description, background?, timeout_seconds?}` | 折叠 `description`（缺失或与命令相同回退首行）；展开完整 `command`；命令分组/失败状态 |
| `read_file` | `read_file` | 原始 `{path, start_line?, line_limit?}` | 读取类别、文件 basename/路径 |
| `list_files` | `list` | 原始 `{path, recursive}` | 列表类别、目录目标 |
| `search_codebase` | `search` | 原始 `{query, ...}` | 搜索类别、查询摘要 |
| `grep` | `grep` | 原始参数 | 搜索类别、pattern 摘要 |
| `glob` | `glob` | 原始参数 | 搜索类别、pattern 摘要 |
| `web_search` | `web_search` | 原始参数 | 网页搜索类别、query 摘要 |
| `web_fetch` | `web_fetch` | 原始参数 | 网页读取类别、URL 摘要 |
| `write_file`（新文件） | `Write` | `{file_path: path, content: content}` | 文件新增/编辑卡片；依赖 Orca 输出判断是否标为 added |
| `write_file`（覆盖已有且 `previousContent` 完整） | `Edit`（或 `Write`，实测择优） | `{file_path: path, old_string: previousContent, new_string: content}` | 生成真实旧/新 diff，不把旧文件内容误报为新增行 |
| `write_file`（`previousTruncated` 或无旧内容） | `write_file` | `{path: path}`（仅路径；不发送会误显示整文件新增的 content） | 退化文件行；不宣称完整 diff |
| `edit_file` | `Edit` | `{file_path: path, old_string: old_text, new_string: new_text}` | 成功时显示片段 diff 卡片；失败状态不宣称已落盘 |
| `spawn_subagent` | 原始名称或实验性映射 | 原始参数 | 不纳入本期验收；Orca 子代理轨迹可能无法完整对应 |
| 其他 `computer_*`/`browser_bridge`/`memory_*`/`load_skill` 等 | 原始名称 | 原始参数 | 通用工具行 + 结构化参数预览；不承诺专属视觉 |

注意：

- 映射只影响展示名和展示输入，不改变 Ling 实际执行工具、审批策略或工具输出。
- `run_command` 的 `description` 与命令重复时不伪造额外说明；Orca 会按 `nativeChatCommandDescription` 回退到命令首行。
- `write_file` 覆盖写必须优先使用完整 `previousContent` 作为 old 侧；若 `previousTruncated` 或 previous 缺失，不能把 `content` 当新增整文件展示；写入失败时状态必须为 failed，由 Orca 禁止落盘卡片，bridge 也不发送会被误读为已落盘的完整成功 payload。
- 若后续实测发现 Orca 1.4.328 对可选 `name` 字段或 `Write`/`Edit` 编辑卡片支持与源码不一致，以实际安装版本为准调整映射表并记录设计变更。

### 3.4 流式更新规则

`AcpSessionBridge.emitToolUpdates` 改为维护 `Map<toolCallId, { payload, statusRank, terminal }>`：

1. 首次看到工具：发送 `sessionUpdate: "tool_call"`，包含完整字段；名称仍为空占位的工具不要发送空 `name`。
2. 运行中后续快照：
   - 状态只允许按 `pending < in_progress < completed/failed` 前进；不回退状态。
   - 更新必须始终携带当前 `status`，避免 Orca 对缺省状态的迟到更新按 running 处理。
   - 比较 `name/title/kind/rawInput/content/rawOutput` 的稳定签名；`content` 视为**替换**而非追加，每次基于工具完整 output/error 重新计算；有变化时发送 `tool_call_update`，携带变化字段和 `status`。
   - 状态未变但仅 `rawInput`（例如 `description` 后到）或输出变化时也要发送更新，确保 Orca 能补齐摘要/展开内容。
3. 终态规则：
   - `completed`/`failed` 首次出现即视为终态，发送 `tool_call_update`（或首次即终态时发 `tool_call`）必须携带完整 `status/name/title/kind/rawInput/content/rawOutput`，确保 Orca 获得 input、output 和 exitCode；之后锁定终态，忽略旧快照/迟到更新，不发送无状态更新。
   - 若确实需要更正终态，必须重发完整终态 payload，而不是只发改动字段。
4. 同一快照内相同 payload 不重复发送；输出文本很大时只发送真正变化的内容。
5. 恢复会话（`session.open` / resume 的初始快照）：根据快照初始化已有工具的历史基线条目（登记 ID 和终态），不把历史工具重新当成新增 `tool_call` 发给 Orca；只对基线之后新出现的工具 ID 发 `tool_call`。该逻辑必须有独立单测，不依赖未提交的 `session/resume` 补丁实现细节。
6. 性能：历史终态工具使用快速跳过路径，避免每条快照都序列化全部历史 payload；为长历史工具列表补性能回归测试。
7. 旧 sidecar 兼容：缺少 `arguments`/`output`/`error` 时按旧字段生成降级 payload；字段补齐后允许在运行中更新；不要因字段缺失抛错。

### 3.5 审批请求映射

`AcpSessionBridge.resolveApproval` 的 `requestPermission` 使用独立的 `permissionToolCallFromApproval`：

- **必须省略 `title`**（或单独使用不含必填 title 的权限 Update 类型），避免 Orca 的 `acpPermissionPresentation` 因非空 title 跳过 `rawInput` 展示；由 Orca 显示 `Allow <toolName>?` 或等价默认标题。若未来实测需要标题，必须确认 `rawInput` 仍进入 detail。
- `name` 使用与普通工具一致的 Orca 兼容名称（如 `run_command`、`Write`/`Edit`），`kind` 使用正确工具类别（不再统一 `other`）。
- `toolCallId` 使用审批对象透传的 `callId`（真实工具调用 ID），没有时回退 `approval.id`；`approval.resolve` 仍用 `approval.id`/`effectDigest`。
- `rawInput` 使用原始 `approval.arguments`（不得用摘要替代）；`content` 可保留审批原因，确保真实命令/路径可见；普通文本不会当 diff 使用。
- 保持审批选项 `allow_once` / `allow_always` / `reject_once` 与决策协议不变。
- 验收覆盖：命令审批须显示完整命令与参数；文件审批显示真实路径/变更参数；拒绝、允许、始终允许均正常。

## 4. 兼容性与验证

### 4.1 自动化测试

- Python：
  - `ui_events` 快照新增字段覆盖 `run_command`（arguments/description/output/error/exitCode）、`write_file`（含 writeMeta）、`edit_file`、`read_file`、`spawn_subagent` 和空输出场景；
  - 审批请求 `callId` 透传与旧字段兼容；
  - `error == output` 去重/内容契约测试；
  - 原有 `details`/`detail` 行为测试保持通过；`pytest tests` 全绿。
- TypeScript：
  - 新增工具调用映射单元测试：Orca surface 各工具名称/参数/标题/内容/错误/状态；`write_file` 新文件、完整旧文覆盖、截断覆盖、失败分支；`list_files`/`search_codebase`；非 Orca surface 保持原始名称与参数；未知工具和旧 sidecar 缺字段降级；空名称占位；
  - bridge 流式测试：首次 `tool_call`、运行中 `description`/输出变化更新且带 `status`、终态锁定、迟到旧快照丢弃、终态完整 payload、`content` 替换、相同 payload 不重复、长历史性能；
  - 审批请求测试：省略 title、真实 rawInput、`callId` 关联、命令/路径审批详情、拒绝/允许/始终允许；
  - `toolKind` 覆盖 `search_codebase`；
  - `ling-cli` 全量测试通过，扩展 `ling-vscode` 相关测试保持通过。

### 4.2 手工验收

在安装的 Orca 1.4.328 中重启/新开 Ling 会话，逐项确认：

- `run_command` 有 description 时折叠显示 description，展开显示完整命令和输出；无 description 或 description 与命令重复时显示命令首行；
- 失败命令显示失败状态、错误输出和退出码（若 Orca 可解析）；
- `write_file` 新文件、覆盖已有完整旧文件、旧文截断/失败场景分别正确展示，不把旧内容误报为新增，失败不宣称已落盘；
- `edit_file` 成功时显示片段 diff 卡片；
- `read_file`、`list_files`、`grep`/`glob`、`web_search` 显示对应类别和可读目标；
- 工具分组标题不再因所有工具落到 `other` 而统一显示「已使用 N 个工具」；
- 卡片中不再出现 `{"kind":"io","input":...}` 或 `Tool:/Arguments:/Output:` 调试行；
- 审批卡片显示完整命令/路径/参数，至少覆盖允许、拒绝、始终允许；
- TUI、VS Code、非 Orca ACP 客户端功能无回归。

> 注意：手工验收会在本地 Orca/Ling 会话库产生验收记录；如要求严格零写入，改用 Ling 侧协议级回放测试，把真实 UI 验收留给用户在确认后执行。

## 5. 风险与待确认项

- **Orca 版本差异**：仓库本地 `orca-src` 与安装的 1.4.328 可能小版本不同；实现前先确认 1.4.328 对 ACP 可选 `name`、命令 `description`、`Write`/`Edit` 编辑卡片、`rawOutput` 和权限请求的实际处理。
- **仅改 Ling 的能力边界**：可实现可选 `name`、`run_command` 摘要/展开、`read_file`/`list`/`search`/`grep`/`glob`/web 分类和成功编辑片段卡；不能保证所有分组、完整大输出或子代理轨迹与 Claude Code 完全一致。
- **审批安全**：权限请求的 title/rawInput 展示规则是 Blocker；必须实测命令、路径、拒绝和始终允许，避免审批人只看到模型摘要。
- **私有工具词汇耦合**：Orca 的分类表不是 ACP 标准；映射模块需集中、可测试、可快速更新，未知工具保留真实信息回退。
- **payload 体积与性能**：新增 `arguments`/`writeMeta` 与既有 `details`/`detail` 有重复；长历史快照下必须验证性能，必要时优化 sidecar 字段或为 ACP 裁剪旧字段。
- **输出与 diff 的语义**：覆盖写必须基于完整旧内容计算 diff；截断时退化路径，不能伪造新增；失败不能宣称已落盘。
- **恢复会话历史**：`session/resume` 后不能重复发送历史工具 `tool_call`；需独立基线测试和 Orca 验收。
- **不修改 Orca**：所有兼容转换都在 Ling 侧，未来 Orca 若原生支持 Ling 工具名，可移除或收窄 Orca surface 映射。

## 6. 评审记录

- 2026-12-31 Codex 只读评审已核对 Ling、Orca 源码和安装包 app.asar，指出并已纳入本方案：
  - 权限请求使用 description 作为 title 会隐藏 rawInput（Blocker）；
  - approval_id / call_id 混用；
  - Orca 终态清理缓存、无状态迟到包与 exitCode 继承问题；
  - overwrite `write_file` 整文件新增误报；
  - 恢复基线初始化与未提交 resume 补丁的依赖矛盾；
  - 旧 sidecar 降级、空名称占位、长历史性能、类型/kind/构建顺序。

## 7. 0.1 核对结果（2026-12-31）

只读核对本地 `orca-src`、安装的 Orca 1.4.328 `app.asar` 和 Codex 评审结论：

- Orca ACP `ToolCall` / `ToolCallUpdate` 支持可选 `name`，工具身份优先级为 `dialect.toolName?.(update) ?? update.name ?? previous?.body.name ?? update.title ?? update.kind ?? 'tool'`；`title` 不再作为 Ling 的工具身份。
- 命令工具精确识别表中包含 `run_command`；命令行优先读取 `rawInput.description`，缺失或与命令相同时回退命令首行；展开显示完整 `rawInput.command`/`cmd`。
- 文件编辑卡片识别 `Write`/`Edit` 等名称及 `file_path`/`path`、`content`、`old_string`/`new_string` 字段；`write_file` 只传 `content` 会把整文件按新增展示，需要根据 `previousContent`/`previousTruncated` 决定编辑卡片或路径退化。
- `rawOutput.exitCode` 会被解析用于退出码显示；`content` 文本优先作为工具输出；终态会清理运行缓存，迟到/无状态更新不能重开工具。
- `session/request_permission` 中非空且不等于命令的 `title` 会导致 `rawInput` 不进入 detail；Orca surface 权限请求必须省略 `title` 并携带真实 `rawInput`，`toolCallId` 需使用真实 `callId` 才能关联 running call。
- Orca 分类表对 `read_file`、`list`、`search`、`grep`、`glob`、`web_search`、`web_fetch` 等有对应类别；`list_files`/`search_codebase` 等 Ling 名称需在 Ling 侧兼容映射；Ling 特有工具不保证专属视觉。

