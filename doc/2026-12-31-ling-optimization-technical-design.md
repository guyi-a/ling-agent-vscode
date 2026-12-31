# Ling 仓库优化技术方案

> 状态：实施中（0.1–0.3 已完成主体，0.3.2 备份项待补，0.4.3 待真实 PR 验证）。开发任务、依赖与验证方式见
> [`2026-12-31-ling-optimization-development-plan.md`](2026-12-31-ling-optimization-development-plan.md)。
>
> 范围：`/Users/guyi/ling-agent-vscode` 的 Python `ling` sidecar、`ling-cli`（含 ACP）、`ling-vscode` 扩展与 webview、CI 与配置体系。基于 `main` 提交 `ee8862e` 的现状，合并本次独立评审（Codex 只读评审）与本地代码检查结果。

## 0. 背景

仓库刚完成多模型供应商改造：配置升级 v2、CLI/VS Code/ACP 共用配置文件、ACP 多模型目录、sidecar 运行期 `session.setModel`、VS Code 多 provider 设置页。功能已通过本地测试并合并，但改造暴露/放大了几类问题：

- 凭据通过 sidecar 环境变量进入所有子进程；
- 运行期切模在并发、effort、web 工具绑定上存在边界；
- 配置文件跨 VS Code/CLI 共享后缺少并发写保护；
- CLI 与 VS Code 各维护一套配置归一化与 env 构造实现；
- PR 工作流没有覆盖 VS Code 扩展与 Python 测试；
- 配置/协议重复和若干超大文件增加长期维护成本；
- 部分已配置字段（`supportsVision` 等）尚未真正生效。

## 1. 目标与非目标

**目标**

- 修复模型 API Key/headers 泄漏到 shell、MCP、computer helper 等子进程的问题。
- 保证 `session.setModel` 与 run 启动并发安全，切模时正确同步 effort、web 工具与压缩配置。
- 保证 VS Code 与 CLI 并发保存配置不会互相覆盖。
- 让普通 PR 自动运行 `ling-cli`、`ling-vscode`、`ling` 的测试与类型检查。
- 降低 CLI/VS Code 配置与协议类型的重复，明确单一事实源。
- 改善模型切换体验：VS Code 聊天区直接切换模型，不再重启整个 sidecar；TUI 支持查看/切换 provider 与模型。
- 补齐 `supportsVision`、`maxOutputTokens` 等模型能力字段的语义，补测试和必要界面反馈。

**非目标（本期不做）**

- 不重构 agent 工具/审批核心语义，不修改数据库 schema。
- 不引入新的外部服务、账号体系或云端配置中心。
- 不重写 Python 与 TypeScript 通信协议为不同传输层；优先在现有 NDJSON JSON-RPC 上补契约与测试。
- 不要求一次拆完所有大文件；只拆分与本次风险/体验直接相关的部分。

## 2. 关键发现与决策

| 编号 | 发现 | 决策 / 建议 | 优先级 |
|---|---|---|---|
| F1 | `command_process.py:489-505`、`mcp/manager.py:211-216`、`computer/helper_client.py:408` 继承 `os.environ`，sidecar 环境里带 `LING_API_KEY`、`LING_API_HEADERS`、`LING_EMBEDDING_API_KEY` 等模型/嵌入凭据 | D1：统一 `safe_subprocess_env()` 维护明确的敏感变量 denylist（模型 key/headers、`LING_EMBEDDING_API_KEY` 及后续新增的 provider/embedding credential），默认保留其余环境变量；MCP 自身 `server.env` 在过滤后的基础环境上显式合并；shell/MCP/helper 共用；用 fake subprocess 单测环境内容 | P0 |
| F2 | `SessionService.set_model` 在 `_task_active()` 检查后更新，未持有 `_run_state_lock`；与 `session.start` 并发存在检查后启动新 run 的竞态 | D2：与 run/队列状态转移共用 `_run_state_lock`，锁内完成 active 检查与模型/配置更新；补并发测试 | P0 |
| F3 | ACP `AcpSessionBridge.setModel` 只改 `this.model`，未处理 `defaultEffort`；`session/set_model` 不更新当前 effort | D2：区分“用户显式 effort”与“模型默认 effort”，切模时在非显式状态下应用目标模型 `defaultEffort`，并返回/更新 ACP config option 状态 | P1 |
| F4 | `CodingAgent.set_model` 不更新 `web_client`，`web_search/web_fetch` 闭包绑定首次创建时的 client；`resolve_web_client` 支持 `LING_WEB_BASE_URL` 覆盖并会回退读取环境 key | D2：明确契约——见 3.2：无 `LING_WEB_BASE_URL` 时 web 工具跟随当前 chat provider（DeepSeek 端点才有 web client）；显式 `LING_WEB_BASE_URL` 时为独立 web 配置，优先使用显式 web key，否则使用当前 provider key；`resolve_web_client(model, api_key=...)` 必须接收当前模型 key；embedding 保持全局独立；切模（含仅换 key）重建 client | P1 |
| F5 | `SidecarClient`/CLI 把 key/headers 放环境；写入配置只有临时文件 + rename，无锁/版本检查，VS Code 与 TUI 并发保存后写覆盖先写 | D3：采用文件锁 + 锁内重新读取最新配置后合并/校验，再临时文件写入与原子替换；冲突依据为 provider 规范化 JSON hash；同一 provider 冲突时整 provider 拒绝并返回可重试错误，不同 provider 合并；迁移写入前保留备份 | P0/P1 |
| F6 | provider `headers` 只校验字符串，不限制数量/长度；adapter 允许自定义 headers 覆盖 `Authorization` / `x-api-key` 等认证头 | D4：默认契约——adapter 生成的认证头不可被自定义 headers 覆盖（保留字段比较大小写不敏感，如 `authorization`、`X-Api-Key`），自定义 headers 只能补充其他字段；确需接管认证时后续显式 `authMode` 开关；实现长度/格式校验与保留字段拒绝，TS/Python 双端一致 | P1 |
| F7 | `.github/workflows/ling-cli.yml` 只在 PR 覆盖 `ling-cli/**` + `ling/**`；`ling-vscode` 与 Python tests 只在 tag 的 `publish.yml` 运行 | D5：新增/扩展常规 PR workflow：`ling-cli`、`ling-vscode`、`ling` 测试及 typecheck；路径过滤覆盖 `ling-vscode/**` 和 `shared/**` | P0 |
| F8 | CLI `ling-cli/src/config.ts`（约 1068 行）与 VS Code `ling-vscode/src/settings/config.ts`（约 908 行）重复 provider/model 归一化、迁移、active 选择、序列化；`buildSidecarEnv` 也重复 | D6：抽取无 Node/VS Code 依赖的共享配置模块（或生成型 schema/归一化），env 构造保持纯函数返回 `Record<string,string>`；文件 I/O、`process.env`、路径与锁由 CLI/VS Code 适配层负责；测试共用 golden fixtures | P1 |
| F9 | RPC/ACP/UI 类型分散手写（TS `types.ts`、`shared/uiTypes.ts`、Python `server.py`），缺少契约测试；`AcpServer` 无 stdio 集成测试 | D6：共享协议常量/类型与 golden fixtures；补 `runAcp` stdio 集成测试（session/new models、session/set_model、错误路径） | P1 |
| F10 | `supportsVision` 只在配置/UI/传输中保存，Python agent 未使用；`Model.max_output_tokens` 无配置入口 | D7：按模型能力落地——`supportsVision=false` 时拦截/提示图片附件；增加 `maxOutputTokens` 可选配置并传入 `Model`；测试覆盖 | P1 |
| F11 | VS Code 设置保存会 `computer.stop` + `sidecar.restart()`；新 sidecar 已支持 `session.setModel`，可避免为切模型重启 | D8：聊天区/设置页快速切模调用 `session.setModel` 并持久化 `activeProviderId/activeModelId`；仅全局设置/重启必需项才重启 sidecar；错误显示在 UI | P1 |
| F12 | `SettingsPanel.tsx` 1704 行、`extension.ts` 2508 行、TUI `App.tsx` 2813 行、`sessions.py` 1873 行；设置页每次输入重渲染整页；`test_ling_rpc_sessions.py` 2905 行 | D9：先拆设置页 provider 区块与 `extension.ts` 设置/消息处理，再按需拆 TUI/Python；保持行为不变，测试做回归保护 | P1/P2 |
| F13 | TUI `/config` 只映射 active provider 平铺字段；无 provider/model 浏览切换；VS Code 无连接测试/快速模型入口 | D8：TUI 增加 `/model`（provider/model 列表与切换）；VS Code 设置页增加连接测试、服务端重复 ID 明确报错 | P1 |
| F14 | API Key 明文存于 `0600` 配置文件；VS Code migration 无自动备份 | D10：后续接入 Keychain/DPAPI（复用 MCP 凭据机制）；迁移或覆盖前生成备份并记录诊断；保留文件回退 | P2 |
| F15 | 大文件/长函数与测试集中，后续迭代成本高 | D9：在功能稳定后按单元拆分并补 UI/扩展集成测试；本期以行为修复为先 | P2 |

## 3. 安全与可靠性设计要点

### 3.1 外部子进程环境隔离

- 采用**显式 denylist**，不采用“凭据前缀”这类无法完整定义的白名单猜测：在 `ling` 中集中维护 `safe_subprocess_env()`，从 `os.environ` 移除已知模型/embedding/web 凭据与 headers（`LING_API_KEY`、`LING_API_HEADERS`、`LING_EMBEDDING_API_KEY`、`LING_WEB_API_KEY`、`DEEPSEEK_API_KEY`、`OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_BASE_URL`、`ANTHROPIC_MODEL` 等），其余环境变量默认保留，避免误删用户命令依赖的 PATH、代理、locale、构建工具变量。`LING_WEB_API_KEY` 同时纳入 sidecar 启动 env 清理与测试清单。
- 检查并统一接入所有 spawn 点：`command_process.py`（前台/后台 shell）、`mcp/manager.py`（stdio MCP）、`computer/helper_client.py`（helper 进程）；MCP 配置自身声明的 `server.env` 在过滤后的基础环境上显式合并，不由子进程继承模型 key。
- 模型/embedding 请求密钥只保留在 sidecar 进程内存与 adapter 闭包中，不注入工具子进程；后续新增 provider/embedding credential 环境变量时必须同步更新 denylist 与测试（测试单独断言 `LING_EMBEDDING_API_KEY` 不泄漏）。
- 测试用 fake subprocess/受控 spawn 捕获环境：shell/MCP 在所有平台验证；Windows computer helper 的环境测试只在 Windows runner 执行；同时断言 PATH 等基础环境仍存在。

### 3.2 运行时切模一致性

- `SessionService.set_model` 在 `_run_state_lock` 内完成 active-run 检查和 `_configured_model/_configured_stream`、`_config`、`_agent` 更新；`session.start` 的队列/run 创建路径使用同一锁，避免 TOCTOU。
- ACP 侧记录 `effortExplicit`：用户显式调用 `set_config_option(effort)` 后标记显式；`session/set_model` 后若无显式 effort，使用目标模型 `defaultEffort`（再回退全局 effort），返回最新 configOptions。
- `CodingAgent.set_model` 更新 web 工具使用的 client（或 `create_web_tools` 改为按调用读取当前 `web_client`），并更新压缩窗口；补跨 provider 切换后的第二轮回调测试。

### 3.3 配置并发写

- 明确采用**文件锁 + 锁内重新读取合并**，而不是只对写动作加锁：`获取锁 -> 重新读取最新配置 -> 合并/校验 -> 临时文件写入 -> 原子替换 -> 释放锁`。
- 锁需跨 VS Code 扩展进程与 CLI 进程生效（macOS/Linux 优先 `flock`/lockfile，Windows 兼容锁文件）；锁文件写入唯一 `token`，释放时必须匹配自身 token 才删除；**存活 owner 不会被基于时长的抢占**，仅当锁内 pid 已退出（或无法解析且超过 30 秒宽限）时清理；迁移也必须在同一把锁内完成读取、合并、备份与写入。
- 冲突依据使用 **provider 规范化 JSON hash**（读取时的快照 hash 与锁内重读 hash 对比）。canonical 规则：JSON key 递归排序、数组保持原顺序、省略 undefined/空可选字段、包含 provider 完整敏感字段（apiKey、baseUrl、headers、models 等），对规范化 JSON 计算 SHA-256。
- 合并规则：不同 provider 的修改保留双方结果；同一 provider 的 hash 变化按整 provider 冲突拒绝，返回可重试错误及当前版本信息，不静默覆盖，也不做字段级隐式合并；调用方刷新后重新提交。**全局字段（activeProviderId/activeModelId/effort/embedding 等）采用最后成功写入者覆盖**，不承诺跨进程合并；此边界有测试固定。
- VS Code migration 与 CLI 写路径共用同一写入工具，并在覆盖 canonical 前备份 legacy/旧 canonical。
- 验证必须由两个独立写入者/进程并发执行，断言修改不同 provider 后两者都保留，同一 provider 冲突稳定返回错误；锁还需覆盖存活 owner 不被抢占、旧 owner 释放不删除新锁、死进程锁清理与 migration 与并发写交错。

### 3.4 VS Code 运行时模型切换状态转移

- 设置页与聊天区模型切换进入同一个串行操作队列，与聊天提交/历史切换互斥，避免并发切换导致 UI 与 sidecar 分裂。
- 无活动 session 但 sidecar 正在运行时：调用 sidecar `session.setModel` 更新后续会话的模型，再持久化配置；sidecar 未运行时只持久化配置，下次启动/新会话生效，不主动拉起 sidecar。
- 有活动 session 时：从最近一次 snapshot/UI 事件取得当前 session；先调用 `session.setModel`（sidecar 运行中执行会拒绝，保持不持久化并显示错误），成功后持久化 `activeProviderId/activeModelId`；持久化失败时尝试用旧选择回滚 sidecar，回滚失败则标记“运行态与配置不一致”并提示重启 sidecar/重新加载。
- 任何失败都不能只更新一侧：UI 的 active 选择仅在两处都成功后提交；若部分失败，显示明确错误并保留旧配置或提示恢复动作。

### 3.5 web 工具与 provider 契约

- 无 `LING_WEB_BASE_URL`：web_search/web_fetch 跟随当前 chat provider；仅 DeepSeek 端点（`deepseek.com` 及子域）创建 web client，切换至其他 provider 时移除/禁用 web 工具。
- 显式设置 `LING_WEB_BASE_URL`：web client 作为独立配置存在，不受 chat provider 端点判断限制；key 优先取显式 `LING_WEB_API_KEY`（如存在），否则使用当前 provider token，通过 `resolve_web_client(model, api_key=当前key)` 显式传入，禁止回退读取旧环境 key。
- embedding 使用全局 embedding 配置，独立于 chat provider 切换。
- 验收：跨 provider 两轮请求记录 web 请求的 base URL 与 key 来源；仅切换 API key 也重建 web client。

## 4. 优先级与实施顺序

1. **0.1** 凭据环境隔离（安全阻断项；先建立基线）。
2. **0.4** PR CI 基线（不依赖 0.1 修复，与 0.1 并行执行，先让后续改动有自动验证）。
3. **0.2** 运行时切模一致性（并发锁、effort、web 工具；headers 契约作为 P1 子项）。
4. **0.3** 配置并发写保护与迁移备份（锁内重读合并）。
5. **0.6.1** ACP/RPC 契约与 stdio 集成测试（先于 UI 与共享配置大重构）。
6. **0.5** VS Code 运行时切模与连接测试/ID 校验/TUI `/model`。
7. **0.6.2 / 0.6.3 / 0.6.4** 先用 golden fixtures 验证 CLI 与 VS Code 行为一致，再抽取共享配置 package 并迁移两端；不要用大重构隐藏现有差异。
8. **0.7** 模型能力字段落地与维护性拆分。
9. **0.8** 凭据 Keychain/DPAPI 作为独立安全专题；大文件拆分、Linux/性能观测分别进入后续维护/平台计划，不阻塞本期。

## 5. 验收与风险

- 所有新增安全/并发行为有自动化测试；`ling` 全量 pytest、`ling-cli npm test`、`ling-vscode npm test` 全部通过。
- PR 工作流能在修改 `ling-vscode/**` 或 `ling/**` 时实际触发测试；`act` 仅作语法辅助，最终以一次真实 GitHub PR workflow 运行为验收。
- 行为保持兼容：现有配置 v1/v2 可读，旧 sidecar 协议不被破坏；仅新增可选字段/方法。
- 验证补强：切模并发使用真正 `asyncio.gather(session.start, set_model)`；配置并发用两个独立进程/写入者并验证同 provider hash 冲突；VS Code 切模测试断言 sidecar PID 未变化、当前 session 未丢失、失败不会错误持久化 active 配置；共享配置 fixtures 覆盖 v1、v2、重复 provider/model、legacy 合并、无效 headers；`supportsVision` 验证真实图片附件请求被拒绝；CI 记录真实 PR workflow run URL 与结果。
- 风险：共享配置模块抽取需要同步 CLI 与 VS Code 的导出类型和测试，按阶段迁移，先加等价测试再替换；子进程环境清理需保留用户依赖的构建/代理环境变量，避免误删 `PATH`/代理配置；headers 行为涉及现有自定义网关，默认禁止覆盖认证头，若确需接管认证需后续显式 `authMode` 设计。
