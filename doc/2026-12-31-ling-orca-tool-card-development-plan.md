# Ling 在 Orca 中工具卡片渲染对齐开发计划

> 对应设计文档：
> [`2026-12-31-ling-orca-tool-card-technical-design.md`](2026-12-31-ling-orca-tool-card-technical-design.md)。
>
> 约束：只改 `/Users/guyi/ling-agent-vscode`，不改 Orca。任务状态与完成结果见各任务；0.4.2 的真实 Orca UI 人工验收待用户确认。
>
> 基线：当前工作区另有未提交的 ACP `session/resume` 修复，与本计划独立；本计划不修改会话恢复协议，但必须独立覆盖恢复快照下的历史工具基线，不依赖该补丁是否合入。方案已根据 2026-12-31 Codex 只读评审修订。

**执行顺序**：`0.1` → `0.2` → `0.3` → `0.4`。`0.1` 先确认 Orca 1.4.328 的实际字段契约，避免基于错误假设改造 bridge。

## 0.1 现状确认与 ACP 字段契约（P0）

- [x] `0.1.1` 只读核对安装的 Orca 1.4.328（及本地 `orca-src`）对 ACP `tool_call`/`tool_call_update` 的实际处理：可选 `name` 优先级、命令工具名称集合、`rawInput.description`/`command`、`Write`/`Edit` 编辑卡片字段、`rawOutput.exitCode`、工具分组规则，以及 `session/request_permission` 的 title/rawInput 展示过滤和 `runningCall` 的 toolCallId 关联；记录结论到设计文档。

**完成结果：** 已核对本地 `orca-src`、安装的 Orca 1.4.328 `app.asar` 及 Codex 评审记录，并写入技术设计第 7 节；确认可选 `name`、`run_command`/`description` 摘要规则、`Write`/`Edit` 字段、终态缓存、权限请求 title/rawInput 过滤和 toolCallId 关联规则。未修改 Orca。

- [x] `0.1.2` 固化 Orca surface 兼容映射表和 ACP 工具 payload 结构（`name`、`title`、`kind`、`status`、`rawInput`、`content`、`rawOutput`、`arguments`/`output`/`error`/`exitCode`、writeMeta），明确哪些工具通过名称/字段映射获得原生展示、哪些回退通用展示；确认仅改 Ling 能实现的范围与不能保证的范围。

**完成结果：** 映射表、payload 字段和仅改 Ling 的能力边界已固化在设计 3.1–3.5 与第 7 节；命令/文件/搜索/列表映射纳入本期，`spawn_subagent` 与 Ling 特有工具不纳入专属视觉验收。映射实现见 `ling-cli/src/acp/tool-call.ts`。

**验证：** 只读检查记录 + 映射表评审通过；不修改 Orca。

## 0.2 Sidecar 工具快照结构化（P0）

- [x] `0.2.1` 在 `ling/ling_rpc/ui_events.py` 的 `_tool_entry` 中新增 `arguments`、`output`、`error`、可选 `exitCode` 和 `write_file` 的 `writeMeta`（`previousContent`/`previousExists`/`previousTruncated`）；保留现有 `details`/`detail`/`target`/`action`/`status` 字段不变。

**完成结果：** `ui_events._tool_entry` 新增结构化 `arguments`、`output`、`error`、可选 `exitCode` 与 `write_file.writeMeta`；旧 `details`/`detail`/`target`/`action`/`status` 保持不变。

- [x] `0.2.2` 在审批请求对象（`_approval_request`）透传 `callId`（优先 `item.call_id`，回退 `request.call_id`）；原 `id` 保持 approval_id；更新 bridge/类型中的 `ApprovalRequest`。同时确认 `error == output` 的失败输出不会在 ACP content 重复。

**完成结果：** `_approval_request` 增加 `callId`（`item.call_id` 优先，回退 `request.call_id`），`id` 保持 approval_id；`ApprovalRequest` 类型补充 `callId`；bridge 构造 ACP content 时按完整 output/error 去重，`error == output` 只保留一份。

- [x] `0.2.3` 更新 Python RPC/时间线测试，覆盖 `run_command` 的 `arguments`（含 `description`）、`output`、`error`、`exitCode`，`write_file` 的 `writeMeta`，`read_file`/`list_files`/`write_file`/`edit_file`/`spawn_subagent` 和空输出场景；断言旧字段兼容与审批 callId 透传。

**完成结果：** `test_ling_tool_details.py` 新增结构化字段/失败错误/`writeMeta`/审批 `callId` 测试；`test_ling_rpc_sessions.py` 断言审批 `callId` 透传；原有 tool detail/RPC 测试保持通过。

**验证：** `cd ling && .venv/bin/python -m pytest tests -q` → `546 passed, 3 skipped`。

## 0.3 Ling ACP bridge 映射与流式更新（P0/P1）

- [x] `0.3.1` 新增独立的工具调用构建模块（建议 `ling-cli/src/acp/tool-call.ts`），实现 `TimelineEntry` 和 `ApprovalRequest` 到 ACP payload 的统一转换；补齐 `ling-cli/src/types.ts` 的 tool/approval 字段、`ling-cli/src/acp/protocol.ts` 的 `name`/`rawOutput`/可选权限 title 类型；支持 `surface === "orca"` 兼容名称映射，非 Orca surface 保留真实工具名和原始参数。

**完成结果：** 新增 `ling-cli/src/acp/tool-call.ts`，统一处理 entry/approval 到 ACP payload、状态 rank、payload signature；`types.ts` 补充 tool/approval 字段，`protocol.ts` 支持可选 `title`、`name`、`rawOutput`；`bridge.ts` 接入该模块并删除旧内联映射。

- [x] `0.3.2` 实现核心映射：`run_command` 传原始 `{command, description,...}`；`read_file`/`grep`/`glob`/`web_search`/`web_fetch` 保留可识别名称；`list_files`/`search_codebase` 映射为 Orca 可识别名称；`write_file` 按新文件/完整旧文覆盖/截断/失败分支处理，`edit_file` 映射为 `Edit` 及对应字段；`writeMeta` 缺失时退回安全路径；补充 `TOOL_KIND_BY_NAME` 的 `search_codebase`；未知/专有工具回退真实名称和原始参数，旧 sidecar 缺少新字段时降级不报错，空工具名不发送空 `name`。

**完成结果：** Orca surface 已实现上述命令/读取/列表/搜索/网页映射；`write_file` 区分新文件 `Write`、完整旧文 `Edit` old/new、截断/失败/无 `writeMeta` 的路径降级；`edit_file` 成功映射 `Edit`，失败降级路径；`search_codebase` kind/search 映射已补；未知工具保留原名称/参数，旧 sidecar 字段缺失和空名称均有降级测试。

- [x] `0.3.3` 修改 `AcpSessionBridge.emitToolUpdates`：从仅比较状态改为比较完整 payload 签名；首次发 `tool_call`，运行中任一参数/描述/输出变化时发 `tool_call_update` 且必须携带 `status`；`content` 基于完整 output/error 替换并去重；终态首次出现即锁定并发送完整终态字段（含 rawInput/content/rawOutput/exitCode），丢弃迟到旧快照/无状态更新；恢复快照初始化历史基线，不把历史工具发成新 `tool_call`；终态快速跳过并补长历史性能测试。

**完成结果：** `AcpSessionBridge` 改为 payload 签名/状态 rank/终态锁定，终态发送完整字段并丢弃迟到快照；运行中更新始终带 `status`，`content` 为完整替换并去重；resume snapshot 调用 `seedToolBaseline` 跳过历史工具；性能测试使用 400 条历史终态工具 × 10 帧验证只发新工具且耗时在阈值内。

- [x] `0.3.4` 统一 `resolveApproval` 的 `requestPermission` toolCall 构造：权限请求省略 `title`（使用允许省略 title 的类型），使用 Orca 兼容 `name`/正确 `kind`/真实 `rawInput`/真实 `callId`（不改 `approval_id` 解析逻辑）；保证 approval.resolve 的 `allow_once`/`allow_always`/`reject_once` 协议不变。

**完成结果：** `resolveApproval` 改用 `permissionToolCallFromApproval`；Orca surface 权限请求省略 `title`，使用兼容 `name`、正确 `kind`、真实 `rawInput` 和 `callId`；`approval.resolve` 仍使用原 `approval.id`/`effectDigest`，审批选项协议不变。

- [x] `0.3.5` 补充 TypeScript 测试：Orca/非 Orca surface 映射、`write_file` 新文件/完整覆盖/截断/失败、`edit_file`、`list_files`/`search_codebase`、输出/错误去重、流式更新与状态不倒退、终态锁定/迟到包丢弃、历史基线不重复、旧 sidecar 降级、空名称占位、审批省略 title/真实 rawInput/callId/命令与路径展示、未知工具回退、长历史性能。

**完成结果：** `acp-bridge.test.ts` 新增上述覆盖；`acp-bridge` 测试总数提升到 97 且全部通过。

**验证：** `cd ling-cli && npm test` → `97 passed`；`cd ling-vscode && LING_PYTHON_PATH=... npm test` → 扩展测试 + 70 个 Python RPC 测试 + extension/webview 构建通过。

## 0.4 端到端验收与构建产物（P0）

- [x] `0.4.1` 重新构建产物：Python sidecar 改动后先在 `ling-cli` 执行 `npm run build:sidecar:binary`（调用 `ling-vscode` 的 PyInstaller 构建，必要时设置 `LING_PYTHON_PATH`/`LING_SIDECAR_TARGET`），再执行 `npm run build:sidecar` 复制到 `ling-cli/vendor/darwin-arm64/ling-sidecar`；同时重新构建 `ling-cli/dist` 并确认 `ling-vscode/resources/sidecar/ling-sidecar` 已更新。

**完成结果：** 已重建 `ling-cli/dist`（`npm run build`）；已用 `LING_PYTHON_PATH`/`LING_SIDECAR_TARGET=darwin-arm64` 构建 `ling-vscode/resources/sidecar/ling-sidecar` 并复制到 `ling-cli/vendor/darwin-arm64/ling-sidecar`（两者 SHA-256 一致：`ba29ed327bd0bf12edab8655a2b78b69e559e87d8ca7b4bb11ed3cc8f56c0360`）。

- [ ] `0.4.2` 在安装的 Orca 1.4.328 中重启或新建 Ling 会话，验证：`run_command` 折叠摘要/展开命令/输出/失败状态、description 与命令重复的回退、`write_file` 新文件/覆盖/截断/失败、`edit_file` 片段 diff、`read_file`/`list_files`/`grep`/`glob`/网页工具卡片、工具分组标题和图标；确认不再出现 `{"kind":"io"...}` 和 `Tool:/Arguments:/Output:` 调试行；验证审批卡片完整展示命令/路径/真实参数及允许/拒绝/始终允许。验收会在本地 Orca/Ling 会话库产生记录；如要求严格零写入，改用 Ling 侧协议回放测试，把真实 UI 验收留给用户确认后执行。

**完成结果：** 协议级真实 sidecar 冒烟已通过：`run_command` 的权限请求省略 title、带真实 rawInput/command/description/callId；工具流先发 `tool_call` 再更新 `in_progress`/`completed`，终态含完整 rawInput/content/exitCode；`write_file` 新文件映射 `Write`、覆盖已有文件映射 `Edit` + old/new，均无调试 JSON 行。**阻塞/下一步：** 尚未在已打开的 Orca 1.4.328 UI 中重启后做人工视觉验收（会写入本地会话记录且可能影响当前运行中的对话），待用户重启 Orca 后新建 Ling 会话确认。

- [x] `0.4.3` 回归验证 TUI、VS Code 和非 Orca ACP 客户端：sidecar 旧字段兼容，工具 detail/details/审批交互无变化；记录测试命令与结果。

**完成结果：** Ling CLI 97 项测试（含 TUI/配置/ACP 桥接）通过；`ling-vscode` 全量 `npm test` 通过（含 70 个 Python RPC 测试、typecheck、extension/webview 构建）；Python 546 passed/3 skipped；旧 sidecar 字段与旧 `details`/`detail` 行为保留并由测试覆盖；非 Orca surface 保留真实工具名/参数和旧权限 title。

- [x] `0.4.4` 若实施中发现与设计文档不一致（尤其 Orca 1.4.328 对 `name`、`Write`/`Edit`、`rawOutput`、权限请求 title/rawInput 的实际行为），先更新技术设计文档，再同步本计划并记录差异。

**完成结果：** 已同步更新技术设计第 7 节（0.1 核对结果）与本计划；实现额外确认了真实协议冒烟中 permission `callId` 与 tool `toolCallId` 一致、`rawOutput.exitCode` 可解析，未发现需偏离设计的新增差异。

**验证：** 自动测试全绿 + 协议级 sidecar 冒烟通过；Orca 1.4.328 UI 人工验收待 0.4.2 用户确认。

## 执行记录

- 2026-12-31 Codex 只读评审：核对两份文档、Ling、Orca 源码及安装包 app.asar，发现审批权限请求 title 隐藏 rawInput（Blocker）、approval_id/call_id 混用、Orca 终态缓存/无状态迟到包/exitCode 继承、`write_file` 覆盖写整文件新增误报、恢复基线依赖、旧 sidecar 降级/空名称/长历史性能、类型与 kind 缺失、构建顺序等问题；已同步修订技术设计与本计划。
- 2026-12-31 实施 0.1–0.4：
  - `ling/ling_rpc/ui_events.py`：工具快照新增 `arguments`/`output`/`error`/`exitCode`/`writeMeta`，审批请求新增 `callId`。
  - `ling-cli/src/acp/tool-call.ts`（新）、`bridge.ts`、`protocol.ts`、`types.ts`：统一 entry/approval 映射、Orca 兼容名称和文件编辑字段、权限请求省略 title、payload 签名/终态锁定/历史基线/性能跳过、`search_codebase` kind 映射。
  - 测试：`cd ling && .venv/bin/python -m pytest tests -q` → `546 passed, 3 skipped`；`cd ling-cli && npm test` → `97 passed`；`cd ling-vscode && LING_PYTHON_PATH=/Users/guyi/ling-agent-vscode/ling/.venv/bin/python npm test` → 全量通过（70 Python RPC tests + extension/webview build）。
  - 真实 sidecar ACP 冒烟通过：`run_command` 权限请求省略 title/真实 rawInput/callId；工具 update 终态完整 rawInput/content/exitCode；`write_file` 新文件 `Write`、覆盖已有文件 `Edit` old/new。
  - 已重建 `ling-cli/dist`、`ling-vscode/resources/sidecar/ling-sidecar` 和 `ling-cli/vendor/darwin-arm64/ling-sidecar`（SHA-256 一致）。
  - 未执行：Orca 1.4.328 实际 UI 人工验收（0.4.2），待用户重启 Orca 新会话确认；未修改 Orca。
