# Orca Ling 独立发行版开发计划

方案与验收约束见[技术设计](2026-12-14-orca-ling-distribution-technical-design.md)。

## 阶段 0：基线与审计

- [x] 0.1 验证并提交 Ling 接入收尾改动，排除无关修改。

**完成结果：** 本地提交 `ebface7` 覆盖 13 个文件；类型检查、CLI 及 Python 定向测试通过。原有 `inline-visualization` 修改未暂存。

- [x] 0.2 记录双仓基线、依赖、构建方式与历史验证证据。依赖 0.1。

**完成结果：** 锁定 Ling `ebface7` 和 Orca `a56f409f` 源码基线。现有 dev 验收不等于独立发行版验收；本机 Node 22 与 Orca 声明的 Node 24 需分开处理。

- [x] 0.3 只读审计官方运行时相关的写入和路由入口。依赖 0.2。

**完成结果：** 整理 R01 至 R10 的触发路径、控制措施及反例。当前源码不能直接安全打包，隔离实现和动态验证仍待后续阶段。

- [x] 0.4 完成技术设计和开发计划，核对源码引用与检查点。依赖 0.3。

**完成结果：** 两份文档已建立并交叉核验。阶段 0 完成，阶段 1 未开始；等待用户确认隔离方案。

**检查点：** 阶段 0 结束后暂停，等待用户确认隔离设计。

## 阶段 1：身份与运行环境（D1 至 D3）

依赖 0.4 和用户确认。使用独立工作树，先做源码及模拟测试，不运行桌面应用。

- [ ] 1.1 从已验证 Orca 基线建 `ling/distribution` 工作树；统一发行配置，验证所有入口缺少身份时拒绝运行。
- [ ] 1.2 提前隔离 profile、缓存、凭证及 Ling 状态；验证外部路径、软链、共享配置及历史库反例（R03、R06、R08、R10）。依赖 1.1。
- [ ] 1.3 隔离 CLI、RPC、PTY、socket 与 daemon；模拟跨实例和长路径，检查清理目标（R04、R05）。依赖 1.2。
- [ ] 1.4 阻断全局安装、系统注册、Hooks、MCP 及共享目录写入，验证模拟宿主哨兵未变（R01、R02、R07）。依赖 1.3。
- [ ] 1.5 禁用更新及退出安装，覆盖菜单、自动、远端和插件路径（R09）。依赖 1.1。
- [ ] 1.6 汇总 R01 至 R10 负例及启动前检查，任一失败即停止。依赖 1.2 至 1.5。

## 阶段 2：上游同步（D4）

依赖 1.6。先验证基线 A 可重放，再引入新版本 B。

- [ ] 2.1 核对只读上游和浅克隆历史，验证基线和目标对象可解析。
- [ ] 2.2 整理三组补丁及依赖次序，验证同一基线重放后的源码一致。依赖 2.1。
- [ ] 2.3 实现候选清单和摘要校验，覆盖缺项与 tag 改指。依赖 2.2。
- [ ] 2.4 实现 `ling:check-upstream`、`ling:sync`、`ling:verify`，验证失败保留现场且当前工作树不变。依赖 2.3。
- [ ] 2.5 在独立候选目录同步已核实的最新正式版，复核上游差异和全部隔离测试。依赖 2.4。

## 阶段 3：独立构建（D4、D5）

依赖 2.5。构建脚本纳入发行补丁后，重新生成并验证 A、B 候选。

- [ ] 3.1 实现 `ling:build:mac`，锁定对应 Node、pnpm、Electron ABI 和 Ling 产物来源。
- [ ] 3.2 验证隔离的依赖准备、输出目录及 CLI 生成无全局写入。依赖 3.1。
- [ ] 3.3 完成本地 ad-hoc 签名，核验主包、嵌套程序及 arm64 架构。依赖 3.2。
- [ ] 3.4 产出应用、归档、SHA-256 和清单，验证解包后一致。依赖 3.3。
- [ ] 3.5 复核包身份、文件关联、协议与更新来源，错误样本必须被拒绝。依赖 3.4。

## 阶段 4：共存验收（D5）

依赖 3.5。仅使用隐藏的定制实例和测试数据。

- [ ] 4.1 在临时 HOME 和专属 profile 首启，核验运行时身份与 CDP 目标。
- [ ] 4.2 核验锁、端点、进程树、所有写入目标及宿主哨兵。依赖 4.1。
- [ ] 4.3 验收 Ling 终端及原生聊天、问答、允许、拒绝、Esc 与中断后新消息。依赖 4.2。
- [ ] 4.4 仅对定制实例测试退出、异常退出和重新启动，检查资源归属。依赖 4.3。
- [ ] 4.5 被动核对宿主进程、CLI 路径未受影响，归档证据。依赖 4.4。
- [ ] 4.6 安装前单独取得用户确认，核验目标后仅安装定制包。**推迟至 5.6 通过后执行**。

## 阶段 5：升级与回滚（D5）

依赖 4.5，不依赖 4.6。在临时安装根演练，不提前安装到用户目录。

- [ ] 5.1 从基线重建 A，生成可识别的模拟历史并备份应用及完整停机快照。
- [ ] 5.2 从正式 tag 重建 B，核对补丁与产物清单。依赖 5.1。
- [ ] 5.3 验证 A 到 B 历史保留、新数据可写、隔离仍有效。依赖 5.2。
- [ ] 5.4 注入补丁冲突、构建失败与启动失败，验证当前可用版本不受影响。依赖 5.3。
- [ ] 5.5 从配套快照恢复 A，核对测试历史与应用摘要，保留 B 数据。依赖 5.4。
- [ ] 5.6 归档实际命令、耗时、差异、失败及恢复证据，交付本地升级操作说明。依赖 5.5。

阶段 6 的定时检查、构建通知、自动更新与团队发行另立需求，首期不部署。

## 执行记录

### 0.1 · 2026-12-14

- Ling 根目录 `ling-cli/node_modules/.bin/tsc --noEmit -p ling-cli/tsconfig.json` 退出 0；`TMPDIR="$PWD/.tmp/test-tmp" npm --prefix ling-cli test` 66/66；`ling/` 下 `../.venv/bin/python -m pytest -q tests/test_ling_agent_prompt.py tests/test_ling_agent_skills.py` 20/20。
- `git diff --cached --check` 通过，核对暂存清单后提交，父提交 `602b369e078a20ca8035d6e0189e58dec9fe7814`。未推送。

### 0.2 · 本地回退基线（2026-12-14）

| 位置 | Git 对象或 SHA-256 |
|---|---|
| Ling `feat/orca-integration` 代码 | `ebface7bb5c2b512a8021e70dc88c517181816f7` |
| Orca `main` 与本地 `origin/main`，浅克隆 | `c0ad98d771f20c46951bd5775d4739440255a20b` |
| Orca 补丁 1：TUI 和 ACP | `669ed613c622403ed0287345e1cea3bca68a1355` |
| Orca 补丁 2：问答，`feat/ling-tui-agent` | `a56f409fb9ded38ae9e03c71bed5cfbe86224a22` |
| `ling-cli/package-lock.json` | `d83dbc06c74b26adf05f638ec9afb824d38f412633e83dd2850dadf154df573e` |
| `ling/requirements.txt`（非锁文件） | `3252839cb62dc3fa2cbc83fb7ff4540217e697973da38ea9dd26c05672ac74fb` |
| `orca-src/pnpm-lock.yaml` | `eca441e0e4dea06270631b8cafe6d32ab33063f25ac583339070bad706bfd856` |
| 本机 `ling-cli/vendor/darwin-arm64/ling-sidecar`（仅作历史比对） | `af37071d2eb1b1b28de72944c4f2d7baa12b497e38eaf0dd32d5c879e4f748f6` |

- 依据 `git log -3`、`git rev-parse --is-shallow-repository main origin/main`、`shasum -a 256`。回退以对应提交在独立目录重建，不回写当前目录，不在官方版上操作。
- 本机 arm64，Ling CLI 0.1.1、Node 22.23.5、TypeScript 5.9.3；Python 3.12.14、PyInstaller 6.22.3、pytest 9.2.0、mcp 1.30.0、httpx 0.28.1、pypdf 7.1.1、websockets 17.4。Orca 清单 1.4.214（非 Release 依据），Node 24、pnpm 12.18.0、Electron 45.6.1、electron-builder 26.15.3。
- 历史构建链：Ling 的 `npm --prefix ling-cli run build`、用仓库 `.venv/bin/python` 设置 `LING_PYTHON_PATH`、`LING_SIDECAR_TARGET=darwin-arm64` 后执行 `npm --prefix ling-vscode run build:sidecar`、`npm --prefix ling-cli run build:sidecar`。Orca 原有 `ensure:electron-runtime`、`build:electron-vite`、`build:cli` 仅作历史记录，后者有全局副作用，不可直接复用。
- [历史验收](2026-12-10-ling-orca-integration-development-plan.md)：终端、原生问答、审批允许/拒绝、Esc 中断、sidecar 重装后握手均通过；广泛回归曾有 `acp-shared-server-relay.test.ts` 失败，未在本轮重跑。阶段 0 不启动 Electron、模型或 sidecar，不升级依赖。

### 0.3 · 只读审计

- 使用 `rg -n`、`sed` 对照启动顺序、桌面服务、构建链、CLI、后台服务、原生构建与 Ling 配置解析。逐项读取设计风险表的 32 个文件行号，另查 TUI 配置写回点。发现全局 CLI 安装、不同步的 Hooks 开关、共享 home、官方应用回退和 Ling 历史根覆盖等冲突。
- 没有执行 Orca 的安装、构建、启动、CLI、服务管理或更新命令。结论限于本地基线源码，不证明包运行时无外部写入。

### 0.4 · 文档验收

- Node 只读断言通过：4 个文档链接存在，阶段 0 至 5 的 32 个任务编号完整有序，10 类风险均有记录，4 个 SHA-256 与本地文件一致。`orca-src` 仍为 `feat/ling-tui-agent`，工作树干净；Ling 原有 `inline-visualization` 文件摘要与开始时一致。
