# Ling 多模型供应商技术方案

> 状态：已实施并完成本地验收（0.1–0.7）。实施进度与验证证据见
> [`2026-12-31-ling-multi-provider-development-plan.md`](2026-12-31-ling-multi-provider-development-plan.md)。
>
> 范围：在 `ling-agent-vscode` 仓库为 Ling 增加多模型供应商配置、按模型切换供应商、VS Code 设置界面与 ACP/Orca 模型选择；统一 VS Code、CLI 与 Orca 使用的配置文件。

## 0. 背景与现状

当前配置是 v1 单供应商平铺结构：`apiKey`、`model`、`baseUrl`、`api` 直接放在 `config.json` 顶层，只能保存一个供应商和一个模型。

已有实现的三处限制：

1. **配置路径分裂**：macOS 上 VS Code 读写 `~/Library/Application Support/Ling/config.json`，CLI（含 Orca Custom ACP）读写 `~/.config/ling-agent/config.json`。同一台机器上两套供应商/模型配置互相不可见。
2. **CLI 协议不完整**：Python sidecar 与 VS Code 已支持 `openai-completions`、`openai-responses`、`anthropic-messages`，但 `ling-cli` 只接受前两者，无法直接配置 Sub2API 的 GPT Responses 端点。
3. **运行期单模型**：sidecar 在 `SessionService._ensure_agent` 里只解析一次 `Model` / `StreamFunction`，`CodingAgent` 与 `SubagentRunner` 持有固定引用；ACP `session/set_model` 只校验配置中的单个模型，不能真正切换。

用户当前实际配置：DeepSeek 官方（`deepseek-flash`，`openai-completions`）和 Sub2API GPT（如 `gpt-5.6-sol` / `gpt-6.3-astra`，`openai-responses`）。目标是在一份配置里同时保存两者，选择模型时自动带出对应供应商。

## 1. 目标与非目标

**目标**

- 一份配置保存多个 provider；每个 provider 有独立协议、Base URL、API Key 和模型列表。
- 通过 `activeProviderId` + `activeModelId` 选择一个当前模型；切换模型时 provider 字段整体切换，不要求用户重复填写。
- VS Code 设置页可增删改 provider 与模型、选择当前模型；保存后 sidecar 使用新选择。
- CLI / TUI / ACP（Orca）读取同一份配置；ACP `models.availableModels` 列出所有 provider 的模型，`session/set_model` 在一个会话的轮次边界切换实际调用供应商，不重启 sidecar、不丢当前对话。
- 兼容现有 v1 配置：自动迁移，旧字段保留在迁移结果中用于兜底，不要求用户手工重写。

**非目标**

- 不做供应商登录/OAuth、额度展示、代理管理或自动拉取远端模型列表。
- 不做会话中途并发切换：运行中的一轮对话结束后才允许切换模型。
- 不为不同 provider 做对话历史的协议级翻译新能力；复用现有 adapter 的跨协议历史处理（thinking 等块按 adapter 已有规则过滤/丢弃）。
- 不改变工具审批、权限模式、技能、嵌入模型配置语义。

## 2. 关键决策

| 编号 | 决策 | 理由 / 影响 |
|---|---|---|
| D1 | 配置升级为 `version: 2`，结构为 `providers[]` + `activeProviderId` + `activeModelId` + 全局设置 | provider 内聚 API Key/baseUrl/协议/模型；全局设置（压缩、索引、电脑控制等）不重复 |
| D2 | 模型标识用复合 ID `${providerId}/${modelId}` 作为 ACP `modelId` | 跨 provider 唯一；裸模型 ID 仍允许出现在 CLI `--model` 输入 |
| D3 | 统一配置路径：Windows 用 `%APPDATA%\Ling\config.json`；macOS/Linux 用 `~/.config/ling-agent/config.json`（尊重 `XDG_CONFIG_HOME`） | 三方共享同一配置；VS Code 旧 macOS 路径作为 legacy 读入并合并迁移 |
| D4 | 迁移策略：CLI 只读 canonical，找不到时回退 legacy；VS Code 启动时将 legacy 与 canonical 的 providers 合并写入 canonical，并把 legacy 重命名为 `.migrated` | 不丢失用户已有两套配置；迁移失败不阻断启动 |
| D5 | API Key 只保存在本地 `0600` 配置；ACP 运行期切换通过父子进程 stdio JSON-RPC 传递当前 provider 的 key；不写日志、不打印 | 与现有 sidecar 启动传 env 同安全边界；避免把全部 key 暴露在命令行/env 之外 |
| D6 | ACP 切换采用 `session.setModel` 运行时更新：SessionService 重新解析 Model/StreamFunction，更新现有 `CodingAgent`、`SubagentRunner` 和压缩窗口 | 不重启 sidecar，保留对话与 session；轮次边界切换 |
| D7 | VS Code 切换模型仍走既有「保存配置 → 重启 sidecar」路径 | 改动最小，且与现有设置保存后的会话恢复行为一致；界面切换当前模型会写入 `activeProviderId/activeModelId` |
| D8 | `openai-responses` 纳入 `ling-cli` 支持的协议枚举；HTTP headers 作为可选 provider 字段（`headers`）经 `LING_API_HEADERS` 传递 | 满足 Sub2API GPT；同时为自定义网关留扩展点 |
| D9 | 当前 `effort` 仍是全局选择；单选新模型且未显式改 effort 时，优先采用该模型 `defaultEffort`，否则沿用全局 | 避免给不同模型强塞不支持的默认值；ACP 运行期切换不擅自改用户当前 effort |
| D10 | `contextWindowTokens` 支持按模型覆盖，缺省回退全局值；sidecar 切换时同步更新压缩窗口 | GPT 与 DeepSeek 窗口不同，避免继续用错窗口 |

## 3. 配置 Schema（v2）

```json
{
  "version": 2,
  "activeProviderId": "deepseek",
  "activeModelId": "deepseek-flash",
  "providers": [
    {
      "id": "deepseek",
      "name": "DeepSeek",
      "api": "openai-completions",
      "baseUrl": "https://api.deepseek.com/v1",
      "apiKey": "<secret>",
      "headers": {},
      "models": [
        {
          "id": "deepseek-flash",
          "label": "DeepSeek Flash",
          "contextWindowTokens": 1000000,
          "defaultEffort": "high",
          "supportsVision": false
        }
      ]
    },
    {
      "id": "sub2api",
      "name": "Sub2API",
      "api": "openai-responses",
      "baseUrl": "http://192.168.18.80:14000/v1",
      "apiKey": "<secret>",
      "models": [
        {
          "id": "gpt-6.3-astra",
          "label": "GPT-6.3 Astra",
          "contextWindowTokens": 1050000,
          "defaultEffort": "medium",
          "supportsVision": true
        }
      ]
    }
  ],
  "effort": "high",
  "maxSteps": 50,
  "maxParallelTools": 4,
  "commandTimeoutSeconds": 3600,
  "approvalTimeoutSeconds": 120,
  "contextWindowTokens": 1000000,
  "keepLastUserTurns": 5,
  "embeddingModel": "text-embedding-v4",
  "embeddingBaseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
  "embeddingApiKey": "",
  "computerUseEnabled": true,
  "computerSessionTtlSeconds": 600,
  "computerSessionIdleSeconds": 90,
  "computerDeniedApps": "",
  "computerAuditEnabled": true
}
```

字段约束与规范化：

- `providers` 至少 1 项；`id` 在 providers 内唯一，允许 `[A-Za-z0-9][A-Za-z0-9._-]*`，空/非法时生成稳定 slug，重复时追加 `-2`。
- `name` 缺省用 `id`；`api` 非法时回退 `openai-completions`；`baseUrl` 去尾部 `/`，缺省按协议默认；`apiKey` 去空白。
- `models` 至少 1 项；模型 `id` 必填非空且 provider 内唯一；`label` 可选；`contextWindowTokens` 限制 `1024..10000000`；`defaultEffort` 仅接受五种枚举；`supportsVision` 可选布尔。
- `headers` 只接受 `Record<string,string>`，键值去空白，空对象不写盘。
- `activeProviderId` 不存在时回退第一个 provider；`activeModelId` 不存在于 active provider 时回退该 provider 的第一个模型。
- 顶层兼容字段 `apiKey/model/baseUrl/api` 在加载规范化后可派生自 active provider（内存对象保留），便于旧代码与测试平滑过渡；写盘只写 v2 结构（不再写平铺旧字段，避免双写漂移）。

### v1 → v2 迁移

- 读取到 `version !== 2` 或无 `providers` 时，将旧平铺字段转换为单个 provider + 单个 model：
  - provider id 优先旧 `provider` 字段；没有时若 baseUrl 主机为 deepseek.com 用 `deepseek`，否则用 `default`；
  - name 对应 `DeepSeek` / `Default`（可由界面改名）；
  - `model` 及旧 `api/baseUrl/apiKey` 迁入该 provider；
  - `contextWindowTokens` 同时写入模型与全局；`effort` 写入 `defaultEffort` 与全局。
- 合并多个 legacy 配置时按 provider `id` 去重；id 冲突但端点不同的 provider 追加后缀，不覆盖原配置。

## 4. 配置路径与迁移

| 平台 | canonical（VS Code/CLI/ACP 共用） | VS Code legacy |
|---|---|---|
| Windows | `%APPDATA%\Ling\config.json` | 同 canonical |
| macOS | `~/.config/ling-agent/config.json`（尊重 `XDG_CONFIG_HOME`） | `~/Library/Application Support/Ling/config.json` |
| Linux | `$XDG_CONFIG_HOME/ling-agent/config.json` 或 `~/.config/ling-agent/config.json` | `$XDG_CONFIG_HOME/ling/config.json` |

- VS Code 激活时调用迁移：读取 canonical（若存在）与 legacy（若存在），normalize 成 v2，合并 providers；canonical 不存在时以 legacy 的全局设置为基准，存在时以 canonical 为基准。成功写入 canonical 后将 legacy 重命名为 `config.json.migrated`（如已存在则加时间戳）；失败只记录日志，继续使用内存设置。
- CLI `loadConfig` 优先 canonical，缺失时读取 legacy（只读，不写）；TUI `/config` 保存时写 canonical v2。`/config` 的 `apiKey/model/baseUrl/api/effort/contextWindowTokens` 字段映射到 active provider 与其 active 模型，保存时保留 `providers` 其他内容；`api` 增加 `openai-responses` 选项。
- `migrateApiKey` 对 v2 补充 active provider 的空 key。

## 5. 模型解析与 Sidecar 启动

统一定义「模型选择」结构：

```ts
interface ModelSelection {
  providerId: string;
  providerName: string;
  modelId: string;
  modelLabel?: string;
  api: ApiProtocol;
  baseUrl: string;
  apiKey: string;
  headers?: Record<string, string>;
  contextWindowTokens: number;
  effort: Effort;
  compositeId: string; // `${providerId}/${modelId}`
}
```

解析优先级：

1. 显式 `--provider` 指定 provider；未指定时若 `--model` 形如 `provider/model` 且该 provider 存在则拆分，否则使用 `activeProviderId`。
2. 模型取 `--model`（去掉 provider 前缀）→ 该 provider 的 active model（仅当 provider 是配置中的 active provider）→ 该 provider 第一个模型。
3. `--base-url` / `--api` 覆盖 provider 对应字段；`--effort` 覆盖模型 `defaultEffort` 与全局 `effort`。
4. `contextWindowTokens = model.contextWindowTokens ?? config.contextWindowTokens`。
5. API Key 取所选 provider 的 `apiKey`；缺失时 `requireApiKey` 报出 provider 名称。

Sidecar env（TS 两侧一致）：`LING_PROVIDER`、`LING_MODEL`、`LING_API_KEY`、`LING_API_BASE_URL`、`LING_API_PROTOCOL`、`LING_API_HEADERS`（JSON，省略空值）、`LING_CONTEXT_WINDOW_TOKENS`。环境变量清理列表加入 `LING_API_HEADERS`。

Python `ling_rpc/provider.py` 新增：
- `resolve_model_spec(model, provider, api, base_url, api_key, headers)`：用显式 spec 构造 `Model` + adapter stream，校验协议与非空 key，不依赖环境变量。
- `resolve_model` 保留现有环境变量路径，并支持读取 `LING_API_HEADERS`；内部复用构造逻辑。
- `resolve_web_client(model, api_key=...)` 支持显式 key，避免运行期切换后误用旧环境 key。

## 6. Sidecar 运行期切换（session.setModel）

新增 RPC 方法 `session.setModel`：

```json
{
  "provider": "sub2api",
  "model": "gpt-6.3-astra",
  "api": "openai-responses",
  "baseUrl": "http://192.168.18.80:14000/v1",
  "apiKey": "<secret>",
  "headers": {},
  "contextWindowTokens": 1050000
}
```

行为：

- 参数校验：provider/model/api/baseUrl/apiKey 非空字符串，api 属于三协议，headers 可选字符串字典，contextWindowTokens 可选合法整数。
- 若当前有运行中的 run（`_task_active()`），返回错误 `Cannot switch model while a run is active`。
- 调用 `resolve_model_spec` 生成新的 `Model` 与 `StreamFunction`，更新 `SessionService._configured_model/_configured_stream`；若 `contextWindowTokens` 提供，`dataclasses.replace` 更新 `_config.compaction.window_nominal_tokens`。
- 若 `CodingAgent` 已创建，调用 `CodingAgent.set_model(model, stream_fn, config)`：
  - 更新 `self.model`、`self.stream_fn`、`self.config`；
  - 同步 `subagents.model`、`subagents.stream_fn`、`subagents.config`；
  - 后续 `prompt` / `regenerate` / subagent / 后台 runner 使用新模型。
- 已知边界：会话已创建的 web_search/web_fetch 工具闭包仍绑定首次创建时的 `WebClient`；首次供应商无 web client 时不会为同一会话补建工具。属可接受限制，新会话按新供应商重新构建。
- 返回 `{provider, model}`。

## 7. ACP 多模型目录与切换

- `ling-cli/src/acp/models.ts` 提供 `acpModelCatalog(config, options)` 与 `resolveAcpSelection(config, options)`：
  - 遍历 providers/models 生成 `{ modelId: "provider/model", name, description }`；
  - 名称重复时追加 ` (Provider Name)` 消歧；
  - 当前模型由 CLI 解析规则得出（与 sidecar 启动一致）。
- `session/new` 返回：
  ```json
  {
    "models": {
      "currentModelId": "deepseek/deepseek-flash",
      "availableModels": [
        { "modelId": "deepseek/deepseek-flash", "name": "DeepSeek Flash", "description": "DeepSeek" },
        { "modelId": "sub2api/gpt-6.3-astra", "name": "GPT-6.3 Astra", "description": "Sub2API" }
      ]
    }
  }
  ```
- `session/set_model`：校验 session 存在、未在运行、modelId 存在于目录；调用 bridge `setModel(modelId)` → sidecar `session.setModel` 传入该 provider/model 的完整 spec；成功后更新桥接当前模型；未知模型报 `unsupported model`。切换错误透传为 JSON-RPC 错误。
- `session/set_config_option` 仍只处理 `mode` / `effort`。`session/set_model` 不修改用户当前 effort。
- Orca 侧现有 Custom ACP 模型列表与切换能力（upstream #97174 等）即可显示两个供应商的模型；每次对话的初始模型取配置 active 选择。

## 8. VS Code 设置与界面

- `shared/uiTypes.ts` 增加 `ProviderModelView` / `ProviderView` / `SettingsView.providers/activeProviderId/activeModelId`；`shared/transport.ts` 的 `settings.save` 增加对应字段，并保留旧平铺字段兼容校验（webview 总是提交完整 v2 字段）。
- `extension.ts`：
  - 启动执行配置路径迁移；
  - `sidecarSettings(settings)` 用 active provider/model 填充 `SidecarSettings` 与 `provider`；
  - `settingsView()` 返回 providers 与 active 选择；顶层 `apiKey/model/baseUrl/api` 同步 active 值；
  - `handleSettingsSave` 规范化 providers、active 选择与新全局设置，写 v2，重启 sidecar；
  - `handleEffortChange` 写全局 effort。
- `SettingsPanel.tsx`：
  - 顶部「Active model」：provider 下拉 + 模型下拉；切换模型时若模型有 `defaultEffort` 自动更新 effort；
  - Provider 编辑区：选择/新增/删除 provider，编辑 id、name、api protocol、baseUrl、apiKey、headers（JSON 可选）；协议切换时自动带出协议默认 baseUrl；
  - 当前 provider 模型列表：选择/新增/删除模型，编辑 id、label、contextWindowTokens、defaultEffort、supportsVision；
  - 校验：provider 非空、id 唯一且合法、baseUrl 非空、每个 provider 至少一个模型、模型 id 非空唯一；不合法时禁用保存并显示提示；
  - 其余全局设置字段保持原样。
- 样式仅增加必要的 provider 卡片/按钮样式，复用现有 settings 输入与配色。

## 9. 测试与验收

- `ling-cli`：config 规范化/v1 迁移/v2 选择与 env/`--provider`/`--model` 复合 ID/`openai-responses`；ACP 模型目录与 bridge `setModel`；`npm test`。
- `ling-vscode`：settings 规范化/迁移合并/`migrateApiKey`/`sidecarSettings` env；`npm test`（含 Python RPC 测试）。
- `ling`（Python）：provider spec、headers、`session.setModel` 校验与 CodingAgent/SubagentRunner 更新、运行中拒绝；`python -m pytest tests/test_provider.py tests/test_ling_rpc_sessions.py -q` 及相关。
- 验收：`ling --check` 输出 active provider/model；用临时或真实配置验证 ACP `initialize` + `session/new` 返回多个模型，且 `session/set_model` 成功切换（不实际调用模型也可验证状态）。

## 10. 风险与取舍

- **跨协议历史兼容**：切换后历史里带有原协议特有 thinking 签名的块，依赖现有 adapter 过滤规则；已在 Anthropic adapter 检查到仅回放同 api 的 thinking，OpenAI 两 adapter 当前也会过滤非自身格式。实网切换仍需在验收时用一轮工具调用+普通文本验证。
- **API Key 经 stdio 传递**：父子进程同用户，风险等同于现有 env 传 key；bridge 日志不记录 params。
- **VS Code 保存重启 sidecar**：沿用既有行为；如果重启期间有活动 run，现有逻辑已先 stop/restart，不在本次范围扩大。
- **TUI `/config` 范围**：保持原有字段编辑，仅映射到 active provider，不在终端提供完整多 provider 管理；复杂编辑在 VS Code 设置页完成。
