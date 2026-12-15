# Orca Ling 独立发行版技术设计

本设计是发行版方案事实源。[开发计划](2026-12-14-orca-ling-distribution-development-plan.md)记录进度与证据。Ling 的 TUI 与 ACP 契约沿用[接入设计](2026-12-10-ling-orca-integration-technical-design.md)。

## 目标与边界

首期只面向个人的 macOS arm64。以官方稳定 Release 为上游，在独立候选目录叠加 Ling 接入、应用隔离、构建发行三组补丁。交付独立应用、可重复的本地同步流程和一次升级、回滚演练。暂不做团队分发、Windows、定时任务、自动安装或更新服务。

**当前正式版是会话宿主。** 不修改、替换、退出、重启或激活它，不接管它的 CLI、协议、进程、配置、数据库、凭证或运行时。禁止以正式版为测试目标，不复制正式版数据初始化定制版。不以进程名批量清理。发现疑似共享、身份不明或校验失败时，停止相关操作，不尝试修复正式版。

阶段 0 只审计源码和记录基线。隔离设计须经用户确认后才能改造 Orca；定制包通过静态检查后才允许隔离试跑；安装另行确认。

## 隔离方案（阶段 1 已确认）

### D1 · 单一发行身份

构建时生成同一份只读身份配置，供打包器、主进程、CLI、后台服务和原生辅助程序使用。定制构建缺失或不匹配时失败，不回落到官方配置。保留 ACP 对外 `clientInfo.name=orca` 以兼容 Ling；协议名称不是本机的实例身份。

仅在 `ling/distribution` 的 macOS 构建中启用。独立 ESM 入口通过顶层 await 完成文件校验并设置路径，再加载 CJS shim 和共享 chunk；不支持从通用 Electron.app 直接运行此分支。不得通过增加同步 I/O 预算绕过主线程检查。包内 CLI 固定本地工作流，不接管 serve、open 或系统安装命令。按上游终端宿主的 TCC 契约，签名终端宿主与外层定制包使用相同的定制 ID；其他辅助程序使用子标识。阶段 1 只验证源码及模拟入口，真实签名、安装和桌面行为仍按阶段 3、4 验收。

| 项目 | 固定值或规则 |
|---|---|
| 应用、Bundle ID | `Orca Ling.app`、`local.ling.orca`；辅助应用使用其子标识，不借用官方签名和权限 |
| 安装位置 | 仅 `~/Applications/Orca Ling.app`，先在候选目录构建，不写 `/Applications` |
| 数据根 R | `~/Library/Application Support/Orca Ling/`；内含 profiles、会话、运行时元数据、私有 home、Ling 状态和日志；测试用全新临时根 |
| 系统缓存 | 使用定制 Bundle ID，禁止清理官方缓存。首期关闭非必要的编译缓存预热及清理 |
| CLI | 包内 `orca-ling`，绝对路径调用，不安装全局命令，不创建名为 `orca` 或 `orca-dev` 的入口 |
| 桌面集成 | 预留 `orca-ling://` 但不注册，移除文件关联；不修改登录项、全局快捷键、系统默认程序或官方偏好域 |
| 更新 | 首期禁用自动检查、手动菜单、远端更新、插件自动更新、退出安装和发布；仅独立脚本查询上游 |

### D2 · 先校验，再初始化

1. 定制入口在加载有副作用的模块前验证包身份、参数和根目录。拒绝外部 `--user-data-dir`、恢复/卸载、服务安装、未授权的测试覆盖参数；不允许 CLI 重定向先行。常规运行的 R 从系统用户应用数据根派生，不能由继承的 `HOME` 或 `ORCA_*` 任意指定。
2. 对 R、缓存、socket、候选目录、安装目标逐级检查现存祖先的真实路径、所有者与符号链接。按路径组件校验归属，不用字符串前缀。拒绝别名、越界、与受保护目录重叠或不明归属；不自动修复权限。新根私有创建并写身份标记，非空无标记目录拒绝接管，替换及清理前复核。
3. 清除宿主的 CLI、工作区、会话、远端、更新、启动器及运行时选择变量；只向子进程传递重建后的允许项。显式配置 Electron `userData`、`sessionData`、日志、崩溃目录和应用服务的私有 home；Node、原生辅助程序及 CLI 使用一致的路径。之后才能初始化缓存、单实例锁、profile 锁、数据库及 RPC。
4. 运行时元数据、socket、token、PID 记录均归属 R。长 socket 走独立的 `/tmp/.orca-ling-daemon-<uid>/<root-hash>/`，保留现有私有目录检查。launchd 标签使用 `local.ling.orca.terminal.<root-hash>.v<protocol>`，保留角色后缀。启动、连接、恢复、清理均校验身份、根、端点；停止前还核对 PID、进程启动时间和可执行路径，不能仅凭标签或 PID 操作。
5. 先限本地 Ling 工作流。首期关闭无法证明隔离的账号导入、全局 Agent 管理、远端服务、系统插件写入、桌面控制及外部浏览器回退。定制服务使用私有 home；交互终端不修改用户 shell 配置。路径隔离不是操作系统沙箱，不能约束用户主动运行的任意命令；验收只用临时工作区，不将正式版目录作为工作区。

### D3 · 源码审计与阻断条件

下表是静态审计结果和**待实现**的控制，不代表当前源码已隔离。定位相对 `orca-src` 的 `a56f409f`，末行相对 Ling `ebface7`。升级时重查同类入口，行号仅供基线定位。

| 编号 | 基线证据与风险 | 定制版处理及必须通过的反例 |
|---|---|---|
| R01 构建 | `package.json:171` 的 `prepare:cli-output` 会运行 `config/scripts/development/setup/install-dev-cli.mjs:11`，桌面构建间接走此路径 | 独立构建入口仅编译、校验和准备包内文件。用模拟全局 bin 哨兵，验证构建前后内容、软链和 PATH 未变；不得运行原始 `build:mac` 试错 |
| R02 应用包 | `config/electron-builder.config.cjs:180`、`:340`、`:911`、`:1116` 分别涉及官方 ID、协议、文件关联、GitHub 发布；`config/scripts/native-build/macos/build-menu-bar-macos.mjs:32` 等另有默认 ID | 主包和嵌套 helper 的 plist、签名标识、URL、文件关联及更新源逐项校验。任一残留官方注册项或未识别 helper 均禁止启动；不直接替换全部协议字符串 |
| R03 早期分支 | `src/main/index.ts:177` 在常规预检前处理缓存和卸载；`src/main/startup/main-process-preflight.ts:120` 先恢复、重定向，到第 199 行才设 dev 路径；`src/main/startup/configure-process.ts:226` 是开发路径逻辑 | 按 D2 提前设边界，单靠 dev 环境变量不能隔离打包版。构造外部恢复参数、指向模拟官方根的软链和继承变量，断言首次锁、写入、重启或 RPC 前即被拒绝或隔离 |
| R04 CLI 与路由 | `src/cli/runtime/profile/metadata.ts:76` 优先继承环境，否则 macOS 默认 `Application Support/orca`；`src/cli/runtime/launch.ts:73` 支持覆盖命令；`src/main/cli/installation/cli-install-constants.ts:1` 为全局命令；`src/main/orcad/browser-providers/orcad-browser-provider.ts:86` 可寻找官方应用 | CLI 与主进程共用根解析；禁用全局安装、自动修复和寻找官方包。只存在模拟官方端点或宿主传入 `ORCA_OPEN_COMMAND` 时，不连接、不拉起、不改写它 |
| R05 后台与清理 | `src/main/daemon/executable-host/macos/macos-daemon-job-label.ts:13` 使用官方前缀及路径哈希；同目录 `macos-retired-daemon-jobs.ts:46` 枚举历史任务；`src/main/daemon/endpoint/publication/daemon-socket-endpoint-path.ts:10` 短路径回退；`src/cli/runtime/serve/supervision/serve-service-unit.ts:76` 写 LaunchAgents | 生成与清退使用同一专属命名规则；禁用 serve 服务安装。模拟同用户跨版本 job、长路径、过期 PID 及外部 socket，禁止向非本实例发信号、连接或删除 |
| R06 持久化与账号 | `src/main/orca-profiles/profile-storage-paths.ts:21` 缓存根；`src/main/keybindings/keybinding-file.ts:30`、`src/main/credentials/encrypted-api-key-file-store.ts:53`、`src/main/google/google-credential-store.ts:64` 还使用 `~/.orca` | profile、快捷键和本地状态落在 R；禁用共享凭证读写、迁移、账号同步和历史导入。用模拟旧库、旧快捷键和密钥存储验证零接触；不使用真实凭证做哨兵 |
| R07 Hooks 与 MCP | `src/main/core-desktop/desktop-core-composition.ts:287` 的 MCP 同步和第 291 行 Codex Hooks 独立于第 302 行通用开关；`src/main/mcp-servers/agent-files/mcp-agent-file-sync.ts:287` 可创建及删除配置 | 禁止三条注册链及设置变更、启动修复、卸载清理触发的共享写入。测试启动、设置切换和退出，模拟 Agent 配置不得新增、替换或删除 |
| R08 系统偏好与缓存 | `src/main/startup/main-compile-cache.ts:29` 按兼容契约 ID 定位缓存；`src/main/window/desktop-integration/macos-press-and-hold-default.ts:103` 调用 defaults；`src/main/notifications/macos-notification-bundle-id.ts:1`、`src/main/uninstall/orca-install-identity.ts:27` 有官方标识 | 禁用官方域偏好写入、卸载探测与旧缓存清退。检查通知身份和原生辅助程序信任边界；无法独立签名或独立授权的能力保持关闭，禁止放宽信任检查 |
| R09 更新 | `src/main/updater/lifecycle/main-window-updater.ts:34`、`src/main/startup/main-window/main-window-actions.ts:221`、`src/main/startup/main-process-preflight.ts:165`、`src/main/startup/plugin-startup/main-process-plugins.ts:162` 分别涉及延迟、菜单、远端、插件更新 | 在服务入口阻断，不能仅隐藏菜单。启动、菜单、IPC、退出和伪造待更新状态下，断言无请求、下载、替换、重启或发布 |
| R10 Ling 历史 | Orca `src/main/ling/ling-acp-launch-spec.ts:36` 绑定 `LING_STORAGE_ROOT`，但 Ling `ling-cli/src/config.ts:115` 会清除继承值，仅在第 293 行按参数恢复；`ling-cli/src/index.ts:174` 先识别 `acp` | TUI 使用 `ling --storage-root <R/ling> --prompt <text>`，聊天用 `ling acp --storage-root <R/ling>`，每项独立传参，禁止重复覆盖。实测两种入口都写指定库，测试配置和全局记忆、MCP 也定向到独立目录 |

Ling 的 `ling-cli/src/tui/App.tsx:1499` 会写回配置。定制入口使用私有 `XDG_CONFIG_HOME`，配置只写入 R。当独立配置尚不存在时，允许通过新增的只读配置参数从已有 Ling 配置读取模型连接信息，仅在内存使用；不得随 `/config` 保存、导出或写入日志。未实现此约束前仅用独立配置。显式指定私有 `LING_GLOBAL_MEMORY_ROOT`、`LING_MCP_CONFIG`、`LING_MCP_STATE_ROOT`。测试使用独立配置及临时工作区，不加载真实用户的 Agent 配置。每个受测会话独立，禁止两个客户端同时续接同一个活动会话。

## D4 · 上游与候选构建

保留 Orca `main` 与 `feat/ling-tui-agent`。确认后从 `a56f409f` 建 `ling/distribution` 独立工作树，所有改动只在新工作树进行。官方 `stablyai/orca` 仅取源码，不推送。按接入、隔离、发行顺序维护补丁清单，前两枚接入提交为 `669ed613`、`a56f409f`。脚本从已验证的控制工作树运行，不依赖上游 tag 自带定制脚本。

**阶段 2 的源码基线 A**：固定 `c0ad98d7`，依次重放接入组 `669ed613`、`a56f409f` 和隔离组 `f84173e0`（含早期打包配置）。独立构建发行组暂为空，阶段 3 补齐后重新验证。每步对比原提交与重放提交的 Git tree，最终再做 `git range-diff` 与 `git diff --exit-code`。源码等价不代表质量检查通过；整链检查必须以本次回放的上游起点作 `--base`，不得用中途提交的结果替代。任何附加修正单独记录其适用范围及新 tree，不改写基线。

### 阶段 2 执行契约

- 从 `ling/distribution` 控制工作树执行。控制工具不打进候选源码；`9bf3145b` 作为接入验收修正排在隔离之后。针对冲突版本，按完整上游 commit 单列经人工审阅的移植提交序列，保留原始接入、隔离和修正的对应关系。禁止默认选择 ours/theirs 或自动沿用其他版本的冲突决议。
- 通过 `gh api` 验证 `stablyai/orca` 正式 Release，通过 Git 的精确 tag 引用同时核对标签对象和剥离后的提交。已取回的对象按 tag 固定在本地 `refs/ling/` 私有引用，不更新官方分支和 tags。网络命令从 `LING_GITHUB_PROXY` 读取本次代理，不改全局配置；本机值为 `http://127.0.0.1:7897`。
- `ling:sync --baseline` 用于离线重放 A；`--tag` 用于正式版本。每次创建独立同级目录和分支。清单、摘要和验证凭据位于候选专属 Git 管理目录，不进入源码树。遇冲突保留工作树和失败记录；禁止在失败候选上直接补签通过。
- `ling:verify --candidate <绝对目录> --reviewed-tree <完整 tree>` 在上游脚本差异人工核对之后执行。校验来源、路径、独立分支、逐提交 tree、锁与构建脚本、工具版本、Ling 代码与本地二进制指纹。测试前后复核，源码或候选清单变动、检查失败均不可复用通过凭据。源码阶段构建号为空；构建阶段另验产物来源。上游已知的 Windows 模拟测试残留仅允许精确路径，不提交。
- `config/scripts/ling-distribution/series.json` 只记录 Git 对象 ID。保留本地 `ling/patches/baseline-A`、`ling/patches/v1.4.310` 和 `ling/distribution` 三个分支；仅复制脚本或单分支浅克隆不能恢复补丁对象。验收树与人工移植树独立，不从带 `ling-failure.json` 的现场发布。
- 每个候选的 `git rev-parse --absolute-git-dir` 下，`ling-source.json` 包含清单和 SHA-256，`ling-verification.json` 仅成功时为 `passed`。阶段 3 必须在打包前重算并比对清单、tree 及凭据，不能仅查看旧 `passed`。本地摘要用于检测漂移，不是发布签名。

| pnpm 命令 | 输入、结果与限制 |
|---|---|
| `ling:check-upstream` | 只读查询最新非草稿、非预发布的 `vX.Y.Z` Release，输出 tag 与解析后的 commit。网络、身份或版本不确定即失败，不根据 main 的 `package.json` 猜测 |
| `ling:sync --tag vX.Y.Z` | 校验指定正式发布及 tag 指向，按需补齐浅克隆历史。在同级全新目录和唯一候选分支按清单重放补丁，输出候选清单及冲突路径；已记录 tag 改指、补丁缺失或冲突时停下，保留现场 |
| `ling:verify` | 在指定候选工作树核对补丁、锁文件、构建脚本及 R01 至 R10，执行隔离测试和仓库检查。源码或清单变化后旧结果失效，未验证候选不能打包 |
| `ling:build:mac` | 仅处理已验证候选；隔离 HOME、工具缓存、输出目录和签名环境，使用候选声明的 Node、pnpm、锁文件及 Electron ABI，禁用发布与全局安装。输出本地 ad-hoc 签名的应用、压缩包、SHA-256 和清单；不安装、不启动 |

清单记录上游仓库、tag、完整 commit、补丁顺序与重放结果、候选 HEAD、锁文件摘要、工具版本、Ling CLI 版本与源提交、sidecar 摘要、构建号和验证结果。基线 A 使用 `c0ad98d7` 加三组补丁并标记为本地基线，不伪造正式 tag。版本 B 用执行时核实的稳定版。展示版本如 `1.4.309-ling.1`，`CFBundleShortVersionString` 使用数值版本，`CFBundleVersion` 独立递增。不得复用未知来源的旧 sidecar；本地 CLI 路径和版本验证失败则停止。

### 阶段 3 构建契约

- 仅 `check-upstream` 和正式版 `sync` 查询远端。已同步候选的 `verify` 与打包前后从 `refs/ling/releases/<tag>` 独立读取 tag 对象与剥离提交，缺失或与清单不符即拒绝；这不代表最近一次远端查询仍然有效。发行补丁保留于 `ling/patches/mac-local-A` 和 `ling/patches/mac-local`。
- `ling:build:mac --candidate <绝对目录> --reviewed-tree <完整 tree>` 由控制树调用。发行补丁在 A、B 专用序列之后重放，重新生成清单、复验候选。仅接受本地 macOS arm64、与候选匹配的 Node 24.22.3、pnpm 12.18.0、Electron 45.6.1。重新校验 Release、完整提交、tree、清单摘要、验证凭据和 Ling 指纹。Ling 仍由本机独立 CLI 提供，不把个人配置或 API key 打进应用。
- 工具、临时 HOME、原生编译缓存、应用和归档位于用户目录下的 `orca-ling-builds`，校验真实路径、所有者和私有权限。每次发行独占新目录，失败不替换已验证的包。仅允许 `--mac --arm64 --dir --publish never`；不调用开发 CLI 安装、系统登录项、证书自动发现、公证或官方发布脚本。
- 保留上游的静态依赖闭包、包内容和原生检查；不执行应用预热、终端宿主 PTY 和需要运行会话的 CLI 探针，后两者留待阶段 4。允许独立 Electron **Node 模式** ABI 探针，不启动桌面应用。签名后递归校验嵌套包及系统声明，归档在独立目录解包复核。签名仅限本机 ad-hoc，不能替代开发者签名与公证。

## D5 · 验收、安装与回滚

阶段 4 的本机限制：`os.userInfo().homedir` 不跟随临时 `HOME`。仅在独立验收分支对已审 B 增加编译期固定的随机私有 HOME 及后台启动约束，主进程、CLI 和 daemon 使用同一根。专用控制树重放、验证、签名及解压复核；不向发行序列加入运行时覆盖开关，不安装验收包。运行时使用最小环境和文件写入隔离，接入回环模型测试服务，不读取个人凭证。结果只覆盖验收变体与本地工作流，未改动的发行包仍需在隔离系统用户下复验。

1. **构建前**：用模拟宿主的配置、旧库、命令和端点作为哨兵；模拟系统注册、进程管理及更新服务。拒绝任何跨根写入、错误实例连接或信号。候选源码先审查依赖生命周期脚本，再允许必要构建步骤；按 Orca 仓库要求执行 `pnpm check:changed`，核对覆盖范围。
2. **启动前**：检查全部嵌套应用的 plist、签名和绝对路径，验证架构及归档摘要；禁止官方更新源、协议和文件关联。不关闭 Gatekeeper、不移除隔离属性。首次运行只用临时 HOME、私有数据根、模拟宿主和临时文件夹。`ORCA_BACKGROUND_LAUNCH=1`，用 Playwright CDP 连接本次隐藏窗口，固定 1400×900，截图仅含测试数据。
3. **共存**：先验证实例身份和进程树，再测 Ling TUI、ACP 原生卡片、审批、Esc 和新一轮对话。核对定制实例退出、受控异常退出和重启时的路径、子进程与副作用。正式版只做被动比对（原进程身份、CLI 解析路径），不向其发 RPC 或打开窗口。发现未知写入立即停止测试，不对宿主进行任何恢复操作。
4. **升级演练**：在临时安装根运行 A，生成测试历史，停稳专属写入进程并备份整套测试数据（含 SQLite 辅助文件）、应用及摘要，再运行 B。验证测试历史可读、新写入成功、隔离仍有效。在另一临时目录恢复 A 及配套快照并复测，不让 A 打开 B 的库。保留 B 数据用于排查；模拟冲突、构建和启动失败，均不得替换已知可用包。
5. **安装**：演练通过后另请用户确认，仅允许向已核验的定制目标安装。首次安装不迁移正式版状态，升级前备份应用和独立数据；回滚会回到快照时刻，先保留快照后的数据。任何路径、身份或恢复前提不确定时停止。
