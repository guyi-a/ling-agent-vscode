# Ling 多模型供应商开发计划

> 对应设计文档：[`2026-12-31-ling-multi-provider-technical-design.md`](2026-12-31-ling-multi-provider-technical-design.md)。本计划只记录任务、状态与验证证据。

## 0.1 设计定稿与配置 Schema

- [x] `0.1.1` 完成多供应商技术方案与开发计划文档，锁定 v2 schema、路径统一、运行时切换与 ACP 模型目录决策。

**完成结果：** 已新增技术方案 `2026-12-31-ling-multi-provider-technical-design.md` 与本计划，明确 v2 provider/model 结构、legacy 合并策略、`session.setModel` 运行时切换、ACP 复合模型 ID 和 VS Code 设置界面方案。

## 0.2 配置 v2 解析、迁移与路径统一

- [x] `0.2.1` VS Code `src/settings/config.ts`：定义 v2 Provider/Model 类型、v1 自动迁移、规范化、active 回退；`settingsPath` 改为 canonical，新增 legacy 路径合并迁移；更新 `migrateApiKey`。

**完成结果：** 已实现 `ProviderSettings` / `ProviderModelSettings`、`normalizeSettings`、`migrateSettingsFiles`、`legacySettingsPaths`；macOS/Linux canonical 为 `~/.config/ling-agent/config.json`，成功写入后再归档 legacy 为 `.migrated`；`migrateApiKey` 支持 v2 active provider。

- [x] `0.2.2` CLI `ling-cli/src/config.ts`：实现 v2 解析/迁移/active 解析，canonical + legacy 读取回退；新增 `resolveModelSelection`、`modelCatalog`、`--provider` 解析；支持 `openai-responses` 与 `LING_API_HEADERS`。

**完成结果：** 已实现 `normalizeConfig`、`resolveModelSelection`、`modelCatalog`、`findModelSelection`、`serializeConfigRecord`；`loadConfig` 优先 canonical，缺失时回退读取 legacy；支持复合 `provider/model`、`--provider`、三协议与 headers env，并在 sidecar env 中传递 `LING_PROVIDER` / `LING_MODEL` / `LING_API_HEADERS` / 模型级 context window。

- [x] `0.2.3` CLI `settings.ts` / `args.ts` / TUI 配置编辑：`api` 增加 `openai-responses`，`--provider` 参数，`/config` 读写映射 active provider/model 并保留 providers。

**完成结果：** `CONFIG_FIELDS.api` 增加 `openai-responses`；`parseArgs` 支持 `--provider`；`flattenConfigRecord` 把 v2 active provider 投影到 `/config` 字段，`buildConfigRecord` 保存时更新 active provider/model 并保留其余 providers，输出 v2 结构。

- [x] `0.2.4` 补充并运行 VS Code / CLI 配置测试（v1 迁移、v2 归一化、路径合并、env 生成、复合模型选择）。

**完成结果：** 已补充 VS Code settings 迁移/多 provider 测试与 CLI 多 provider/env/TUI 编辑测试；CLI 77 个测试全部通过，VS Code settings 测试通过。

## 0.3 Sidecar 启动配置与 Python 显式 Provider 解析

- [x] `0.3.1` VS Code `SidecarSettings` / `buildSidecarEnv` 支持 `provider`、`headers` 与模型 contextWindow 覆盖；`extension.ts` 使用 active 模型配置。

**完成结果：** `SidecarSettings` 新增 `provider` / `headers`，env 清理并注入 `LING_PROVIDER` / `LING_API_HEADERS`；`sidecarSettings()` 使用 active provider/model 的 key、baseUrl、protocol、headers 和模型级 context window；`test-sidecar-client` 覆盖新增 env 行为。

- [x] `0.3.2` Python `ling_rpc/provider.py`：新增显式 spec 解析、`LING_API_HEADERS` 支持、`resolve_web_client` 显式 key。

**完成结果：** 新增 `resolve_model_spec`，三协议均通过统一 `_create_stream` 注入 headers；`resolve_model` 支持 `LING_API_HEADERS` 并校验 JSON；`resolve_web_client` 支持显式 `api_key`。

- [x] `0.3.3` 更新 `test_provider.py`，验证显式 spec、三协议、headers 与 key 隔离。

**完成结果：** 新增显式 spec、env headers、非法 headers、缺 key、显式 web key 用例；`pytest tests/test_provider.py` 16 passed，模块自运行通过。

## 0.4 Sidecar 运行期模型切换

- [x] `0.4.1` `CodingAgent.set_model` 更新自身、SubagentRunner 与压缩配置。

**完成结果：** 新增 `CodingAgent.set_model`，校验 context window 范围后替换 `HarnessConfig.compaction.window_nominal_tokens`，同步更新 `model` / `stream_fn` / `subagents` 引用。

- [x] `0.4.2` `SessionService.set_model` 与 RPC `session.setModel` 参数校验、运行中拒绝、更新配置与现有 agent。

**完成结果：** 新增 `SessionService.set_model` 与 RPC `session.setModel`；校验必填字段、协议、headers、contextWindowTokens；运行中返回错误；更新 `_configured_model/_configured_stream`、配置压缩窗口和已有 agent。

- [x] `0.4.3` Python 测试：provider spec 解析、SessionService/agent 模型切换与 RPC 错误校验。

**完成结果：** 新增 `test_session_set_model_switches_runtime_model`、`test_session_set_model_rejects_active_run`、`test_rpc_session_set_model_validation`；全量 Python 测试 533 passed，3 skipped。

## 0.5 ACP 多模型目录与切换

- [x] `0.5.1` 新增 ACP 模型目录解析（复合 ID、名称消歧、初始选择），`session/new` 返回完整 `models`。

**完成结果：** 新增 `ling-cli/src/acp/models.ts`（`acpModelEntries`、`findAcpSelection`、`initialAcpSelection`），`session/new` 返回 `provider/model` 复合 ID、同名模型自动追加 provider 名消歧。

- [x] `0.5.2` `AcpSessionBridge.setModel` 调用 sidecar `session.setModel` 传完整 provider spec，并跟踪当前模型。

**完成结果：** `AcpSessionBridge` 持有当前 `ModelSelection` 与 `currentModelId`，新增异步 `setModel`，运行中或未知模型拒绝，成功后调用 sidecar `session.setModel` 并传入 provider、model、api、baseUrl、apiKey、headers、contextWindowTokens。

- [x] `0.5.3` `session/set_model` 接入目录校验与会话切换；补充 ACP 测试。

**完成结果：** ACP `session/set_model` 接入 `bridge.setModel`；新增模型目录、消歧、切供应商、未知模型和运行中拒绝测试；CLI 77 个测试通过。

## 0.6 VS Code 设置界面多供应商管理

- [x] `0.6.1` `shared/uiTypes.ts` / `shared/transport.ts`：SettingsView 与 settings.save 增加 providers/active 字段并校验。

**完成结果：** 新增 `ProviderModelView` / `ProviderView`；`SettingsView` 增加 `providers`、`activeProviderId`、`activeModelId`；`settings.save` 支持携带 v2 字段并校验 providers/headers/models。

- [x] `0.6.2` `extension.ts`：迁移调用、settingsView、handleSettingsSave 写入 v2。

**完成结果：** 激活时执行 `migrateSettingsFiles` 并记录诊断；`settingsView()` 返回 providers 与 active 派生字段；`handleSettingsSave` 规范化并保存 v2，兼容旧平铺字段回退构造。

- [x] `0.6.3` `SettingsPanel.tsx` + styles：active model 选择、provider 增删改、模型增删改、校验与 effort 默认值联动。

**完成结果：** 设置页增加 active provider/model 下拉、provider 卡片（ID/名称/key/协议/Base URL/headers/模型列表），支持增删改、重复/空值/JSON 校验、协议切换默认 URL 联动、切换模型应用 `defaultEffort`；新增 provider/model 卡片样式。

- [x] `0.6.4` 运行 VS Code `npm test` / `npm run build` 验证。

**完成结果：** `LING_PYTHON_PATH=.venv/bin/python npm test` 全部 TypeScript 测试、67 个 Python RPC 测试与扩展/webview 构建通过。

## 0.7 联调验收

- [x] `0.7.1` `ling --check`、ACP model 列表与 `session/set_model` 本地冒烟验证；记录证据。

**完成结果：** 重建 macOS sidecar 并同步到 CLI vendor；实际配置迁移为 v2（DeepSeek + Sub2API，保留原 key）；`ling --check` 与 `ling --provider sub2api --check` 分别报告 `deepseek/deepseek-flash` 与 `sub2api/gpt-5.6-sol`；真实 ACP 握手返回两个模型，`session/set_model` 切到 Sub2API 再切回 DeepSeek 均返回 `{}`。

- [x] `0.7.2` 检查 git diff，确认未打印/提交任何 API Key，更新本计划与必要文档。

**完成结果：** 已复查 diff 与日志，无真实密钥输出或写入源码；测试中的 `sk-*` 均为测试夹具；已更新设计文档状态与本计划执行记录，并按用户要求提交本次变更（未包含无关的 `.agents` 技能修改与 pelican 文件）。

## 执行记录

- `cd ling-cli && npm test`：77 passed，0 failed。
- `cd ling-vscode && LING_PYTHON_PATH=/Users/guyi/ling-agent-vscode/.venv/bin/python npm test`：targets / settings / attachments / diff / renderer / comment / sidecar 全部通过；Python RPC 67 tests OK；extension + webview build 成功。
- `cd ling && ../.venv/bin/python -m pytest tests -q`：533 passed，3 skipped。
- `cd ling-vscode && LING_PYTHON_PATH=/Users/guyi/ling-agent-vscode/.venv/bin/python npm run build:sidecar` + `cd .. && npm --prefix ling-cli run build:sidecar`：生成并同步 `darwin-arm64` sidecar（24.2 MB）。
- 本地配置迁移：备份 canonical/legacy 为 `config.json.bak-20261231`；canonical 升级到 v2，providers 为 `deepseek` 与 `sub2api`，active 为 `deepseek/deepseek-flash`；legacy 归档为 `~/Library/Application Support/Ling/config.json.migrated`。
- 验收命令：
  - `node ling-cli/bin/ling.js --check` → `ok: true`，provider `deepseek`，model `deepseek-flash`，sidecar `exe`。
  - `node ling-cli/bin/ling.js --provider sub2api --check` → `ok: true`，provider `sub2api`，model `gpt-5.6-sol`，api `openai-responses`。
  - ACP stdio 冒烟：`session/new` 返回 `currentModelId: deepseek/deepseek-flash` 与 `availableModels`（DeepSeek Flash / GPT-5.6 Sol）；未知模型返回 error；`session/set_model` 切 `sub2api/gpt-5.6-sol` 与切回 `deepseek/deepseek-flash` 均成功；进程退出码 0。
