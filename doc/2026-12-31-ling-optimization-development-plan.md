# Ling 仓库优化开发计划

> 对应设计文档：[`2026-12-31-ling-optimization-technical-design.md`](2026-12-31-ling-optimization-technical-design.md)。本计划只维护任务、依赖、状态与验证证据；当前已实施 0.1–0.4（0.4.3 待真实 PR 验证）。

**执行顺序**：`0.1` 与 `0.4` 并行启动（先立安全修复与 CI 基线）→ `0.2` → `0.3` → `0.6.1` → `0.5` → `0.6.2/0.6.3/0.6.4` → `0.7` → `0.8`。共享配置重构与 UI 改造不阻塞安全、并发和 CI 修复。

## 0.1 模型凭据与外部子进程环境隔离（P0）

- [x] `0.1.1` 盘点 sidecar 启动注入的模型/embedding 凭据与 headers，与所有 spawn 外部进程的位置：`command_process.py`、`mcp/manager.py`、`computer/helper_client.py` 等。

**完成结果：** 已盘点运行期 spawn 点并全部接入统一清理：命令执行（含后台命令与 `taskkill`）、MCP stdio、MCP Keychain 子进程、computer helper；`ling_eval` 为独立评测工具未纳入 sidecar 运行路径。
- [x] `0.1.2` 在 `ling` 增加统一 `safe_subprocess_env()`：使用明确的模型/embedding/web 凭据 denylist（包含 `LING_API_KEY`、`LING_API_HEADERS`、`LING_EMBEDDING_API_KEY`、`LING_WEB_API_KEY` 及后续新增 provider/embedding credential）剔除敏感变量，保留其余环境变量；全部 spawn 点接入；MCP 自身 `server.env` 在过滤后的基础环境上显式合并。

**完成结果：** 新增 `ling/ling_agent/subprocess_env.py`（`CREDENTIAL_ENV_NAMES`、`safe_subprocess_env`）；命令执行、MCP stdio、MCP Keychain 子进程、computer helper 全部改用过滤环境；MCP `server.env` 在过滤后的基础环境上显式合并。
- [x] `0.1.3` 测试使用 fake subprocess/受控 spawn 捕获环境：shell、后台命令、MCP 在所有平台断言无模型/embedding/web 凭据且 PATH 等基础环境仍在；单独断言 `LING_EMBEDDING_API_KEY`、`LING_WEB_API_KEY` 不泄漏；computer helper 环境测试仅在 Windows runner 执行。

**完成结果：** 新增 `ling/tests/test_ling_agent_subprocess_env.py` 与 `mcp_env_fixture.py`，覆盖 `safe_subprocess_env` 纯函数、真实 shell 命令、MCP stdio 子进程和 computer helper `_environment()`；断言 10 个凭据变量（含 embedding/web key、headers）全部被移除且 PATH/显式 MCP env 保留。Windows 实际 helper 进程测试依赖现有 Windows 测试路径，环境构造单测跨平台执行。

**验证：** `cd ling && ../.venv/bin/python -m pytest tests -q`；新增环境隔离测试。

## 0.2 运行时切模一致性与 headers 契约（P0/P1）

- [x] `0.2.1` `SessionService.set_model` 与 `session.start`/队列转移共用 `_run_state_lock`，锁内完成 active-run 检查与模型/配置更新；测试使用真正并发 `asyncio.gather(session.start, set_model)`，断言不会切到运行中任务。

**完成结果：** `set_model` 在锁内重新检查 `_closed`/`_task_active` 后更新配置、web client 与现有 agent；新增 `test_session_set_model_concurrent_with_start_keeps_model_consistent`：`start` 等待恢复门时并发 `set_model`，断言最终 run 使用新模型/新 stream。
- [x] `0.2.2` ACP 记录 effort 是否由用户显式设置；`session/set_model` 时未显式设置则应用目标模型 `defaultEffort`，并返回/更新 configOptions；补单测。

**完成结果：** `AcpSessionBridge` 新增 `effortExplicit`，`setEffort` 标记显式；`setModel` 在非显式状态下切换到目标模型 `defaultEffort` 并通过 `configOptionsChanged` 发送 ACP `config_option_update`；显式 effort 保持不变。新增/更新 ACP 测试覆盖默认 effort、切回 provider 恢复默认、显式 low 保持并传入后续 prompt。
- [x] `0.2.3` 落地 web 工具/provider 契约：无 `LING_WEB_BASE_URL` 时跟随当前 chat provider（仅 DeepSeek 端点启用 web client，其他 provider 移除/禁用 web 工具）；显式 `LING_WEB_BASE_URL` 时独立 web 配置，key 优先 `LING_WEB_API_KEY`，否则显式传入当前 provider key；`resolve_web_client(model, api_key=...)` 使用当前模型 key 而非环境旧 key；embedding 保持全局独立；切模（含仅换 key）重建 client。TS 两端 sidecar env 清理/注入 `LING_WEB_API_KEY`。测试记录两轮请求的 base URL/API key 来源。

**完成结果：** `resolve_web_client(model, api_key=...)` 明确使用显式当前 key（不再回退旧环境 key），支持 `LING_WEB_API_KEY` 与独立 `LING_WEB_BASE_URL`，无 web base 时仅 DeepSeek 端点创建 client；`CodingAgent.set_model` 与 `SessionService` 切模同步更新/移除 web client，新增 provider 契约与 SessionService rebuild 测试；TS 两端保留显式 web 环境透传（`LING_WEB_API_KEY` 不在侧车清理列表中，sidecar 内工具子进程由 `safe_subprocess_env` 剔除）。

- [x] `0.2.4` 按默认契约实现 provider headers 校验：adapter 认证头（`Authorization`、`x-api-key` 等）不可被自定义 headers 覆盖，保留字段比较大小写不敏感（`authorization`、`X-Api-Key` 等统一处理），自定义 headers 只能补充其他字段；后续接管认证需显式 `authMode`（非本期）；限制数量、长度与格式并补 TS/Python 测试。

**完成结果：** Python `normalize_api_headers` 与 CLI/VS Code `validateApiHeaders`、SettingsPanel 输入校验统一限制 32 个、名称 128 字符、值 4096 字符、格式/控制字符，并大小写不敏感拒绝 `authorization`/`x-api-key`/`api-key`/`proxy-authorization`；补 Python/TS 测试，VS Code 保存前做语义校验。

**验证：** Python 并发、ACP effort、web client 与 headers 测试；`cd ling-cli && npm test`。

## 0.3 共享配置并发写保护与迁移备份（P0/P1）

- [x] `0.3.1` 为 CLI 与 VS Code 配置写入实现跨进程锁 + 锁内重新读取合并：`获取锁 -> 重新读取最新配置 -> 合并/校验 -> 临时文件写入 -> 原子替换 -> 释放锁`。

**完成结果：** CLI 与 VS Code 配置模块均新增跨进程 lockfile（绑定 owner token，存活 owner 不因超时被抢占；死进程锁清理；释放时校验 token 防止旧 owner 删除新锁）；migration 在读取、合并、备份、写入全程持锁；锁测试覆盖存活 owner、死进程清理、token 释放不删除新锁、migration 与并发写交错。

- [x] `0.3.2` 冲突依据为 provider 规范化 JSON 的 SHA-256（key 递归排序、数组保持原顺序、省略空可选字段、包含 apiKey/baseUrl/headers/models 等完整敏感字段）：不同 provider 保留双方修改；同一 provider hash 变化按整 provider 冲突拒绝并返回当前版本信息（可重试），不做字段级隐式合并；覆盖前生成备份并在失败时保留原文件。

**完成结果：** 已实现 provider canonical JSON SHA-256 指纹、不同 provider 合并与同 provider 整 provider 冲突拒绝；VS Code 配置迁移覆盖 canonical 前生成 `.bak-<timestamp>` 备份并保留旧文件，普通写失败由临时文件+原子替换保留原文件；全局字段（active/effort/embedding 等）明确为最后写入者覆盖并有测试覆盖。

- [x] `0.3.3` 使用两个独立进程/写入者并发更新不同 provider，断言双方修改都保留；同一 provider 冲突稳定返回错误；补迁移/读写测试。

**完成结果：** CLI 用两个真实 Node 子进程并发修改不同 provider，断言两者修改均保留；VS Code 与 CLI 测试覆盖并发不同 provider 合并、同 provider 冲突返回错误且文件保持前一次修改、全局字段最后写入者语义。

**验证：** CLI/VS Code 配置测试；独立进程并发写入测试。

## 0.4 CI 常规 PR 覆盖（P0，与 0.1 并行）

- [x] `0.4.1` 扩展 `.github/workflows/ling-cli.yml` 或新增 workflow：PR/push 触发 `ling-cli`、`ling-vscode`（typecheck+build+test）、`ling`（pytest）检查；路径覆盖 `ling-cli/**`、`ling/**`、`ling-vscode/**`（含 `ling-vscode/shared/**`、`ling-vscode/scripts/**`）、根目录 workflow 与锁文件（`package-lock.json`、`pnpm-lock.yaml` 等）及公共配置约束。

**完成结果：** `ling-cli.yml` 路径覆盖 `ling/**`、`ling-cli/**`、`ling-vscode/**` 与 workflow；新增 `test-vscode`（Node 22、Python 3.12、typecheck+test+build）与 `test-python`（macOS/Windows 矩阵，安装 `requirements.txt` 后 pytest）任务。

- [x] `0.4.2` 合理拆分/缓存任务，避免普通 PR 重复构建 PyInstaller sidecar；tag 发布仍保留现有矩阵打包流程。

**完成结果：** `package` 任务使用 `if: github.event_name != 'pull_request'` 跳过 PR 的 PyInstaller sidecar 构建与打包；push/workflow_dispatch 仍执行原有双平台构建；workflow YAML 经本地 `ruby -ryaml` 解析校验。

**验证：** 真实 GitHub PR workflow 中三类检查均被触发并通过。

## 0.5 VS Code 运行时模型切换与体验（P1）

- [ ] `0.5.1` 模型切换调用 sidecar `session.setModel` 并持久化 `activeProviderId/activeModelId`；按 3.4 状态转移实现：设置页与聊天区共用串行队列；无活动 session 且 sidecar 运行中调用 `session.setModel` 后持久化；sidecar 未运行只持久化不拉起；有活动 session 用最近 snapshot 的 sessionId，先 `setModel` 成功再持久化，持久化失败回滚 sidecar，回滚失败标记不一致并提示恢复；运行中拒绝时不持久化。
- [ ] `0.5.2` VS Code 聊天区增加当前 provider/model 选择器与状态展示，验证切模后状态同步。
- [ ] `0.5.3` VS Code 设置页增加 provider 连接测试按钮（轻量请求/协议校验）。
- [ ] `0.5.4` 保存配置时对重复 provider/model ID 返回明确错误，不静默改写 ID。
- [ ] `0.5.5` TUI 增加 `/model`，列出 provider/model 并切换。
- [ ] `0.5.6` 补充自动化测试：断言切模前后 sidecar PID 未变化、当前 session 未丢失、配置写失败会回滚/提示、失败不会错误持久化 active 配置；覆盖连接测试、ID 校验、串行队列与无活动 session 分支。

**验证：** `cd ling-vscode && LING_PYTHON_PATH=<venv>/bin/python npm test`；切模不重启 sidecar、session 保留的自动/手工验证。

## 0.6 协议契约与共享配置（P1）

- [ ] `0.6.1` 统一 RPC/ACP 方法名与类型契约，新增 `runAcp` stdio 集成测试（`session/new` models、`session/set_model`、错误/边界）。
- [ ] `0.6.2` 增加共享 golden fixtures：覆盖 v1、v2、重复 provider/model、legacy 合并、无效 headers，先验证 CLI 与 VS Code 当前归一化行为一致。
- [ ] `0.6.3` 抽取共享 provider 配置 schema、迁移、active 选择与纯函数 env 构造模块（返回 `Record<string,string>`，无 Node/VS Code 依赖；文件 I/O、`process.env`、路径与锁留在各自适配层）。
- [ ] `0.6.4` CLI 与 VS Code 改为消费共享模块，移除重复实现；两套测试迁移为共享 fixtures。

**验证：** CLI 77+、VS Code 全套、Python 相关测试保持通过；共享 fixtures 跨两端一致。

## 0.7 模型能力、端到端测试与大文件拆分（P1/P2）

- [ ] `0.7.1` 落地 `supportsVision`（`supportsVision=false` 时真实图片附件请求被拒绝/提示）与 `maxOutputTokens`（模型配置传给 `Model`）；更新持久化与测试。
- [ ] `0.7.2` 增加多 provider 不同协议 adapter 的实际调用端到端测试（补齐前序单元之外的跨协议链路验证，不重复已有单测）。
- [ ] `0.7.3` 拆分 `SettingsPanel.tsx` 的 provider/model 区块为独立组件并局部化表单状态；拆分 `extension.ts` 的设置/消息处理相关函数，保持测试通过。

**验证：** 三端测试全绿；设置页交互回归；真实附件拒绝测试通过。

## 0.8 后续专题（P2，独立排期）

- [ ] `0.8.1` 凭据存储安全专题：评估/接入 OS Keychain（macOS）与 DPAPI（Windows）保存 API Key，配置文件只保留引用或密文，并兼容现有 0600 JSON。

**后续独立计划（暂不纳入本期执行）**：`ling-cli/src/tui/App.tsx`、`ling/ling_rpc/sessions.py`、`ling/ling_agent/storage.py` 的大文件拆分；Linux 平台支持；sidecar 预启动/健康检查与性能观测。

## 执行记录

- 2026-12-31 实施 0.1：新增 `ling/ling_agent/subprocess_env.py`；接入 `command_process.py`、`mcp/manager.py`、`mcp/auth.py`、`computer/helper_client.py`；新增 `test_ling_agent_subprocess_env.py` + `mcp_env_fixture.py`。
- 2026-12-31 实施 0.2：`SessionService.set_model` 加 `_run_state_lock` 与并发测试；ACP `effortExplicit` + `config_option_update`；`resolve_web_client` 显式 key/`LING_WEB_API_KEY`/独立 base 契约与 `CodingAgent.set_model` web client 更新；headers 双端校验（Python `normalize_api_headers`、TS `validateApiHeaders`、SettingsPanel 校验）。
- 2026-12-31 实施 0.3：CLI/VS Code 配置 lockfile + provider hash 合并 + 冲突测试；TUI/VS Code 保存接入；VS Code migration 覆盖前备份与全程持锁；owner token / 存活锁保护 / 死锁清理测试通过。
- 2026-12-31 实施 0.4：更新 `.github/workflows/ling-cli.yml`（新增 `test-vscode`、`test-python`，`package` 跳过 PR，路径覆盖 `ling-vscode/**`）；YAML 本地解析通过；0.4.3 待真实 PR 运行。
- 验证命令与结果：
  - `cd ling && ../.venv/bin/python -m pytest tests -q` → **541 passed, 3 skipped**。
  - `cd ling-cli && npm test` → **83 passed**。
  - `cd ling-vscode && LING_PYTHON_PATH=/Users/guyi/ling-agent-vscode/.venv/bin/python npm test` → 全部 JS/TS 测试、**69** 个 Python RPC 测试、extension + webview 构建通过。
  - `cd ling-vscode && npm run test:settings` → 通过（含 headers 与并发合并测试）。
  - `.github/workflows/ling-cli.yml` YAML 解析：`ruby -ryaml` 通过。
