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

**检查点：** 用户已确认进入阶段 1，未授权启动或安装应用。

## 阶段 1：身份与运行环境（D1 至 D3）

依赖 0.4 和用户确认。使用独立工作树，先做源码及模拟测试，不运行桌面应用。

- [x] 1.1 从已验证 Orca 基线建 `ling/distribution` 工作树；统一发行配置，验证所有入口缺少身份时拒绝运行。

**完成结果：** 新工作树使用专属身份，主入口在共享代码前检查包，CLI 校验包，后台与 daemon 校验数据根标记。缺失身份与伪装包测试通过。真实应用包尚未构建。

- [x] 1.2 提前隔离 profile、缓存、凭证及 Ling 状态；验证外部路径、软链、共享配置及历史库反例（R03、R06、R08、R10）。依赖 1.1。

**完成结果：** 入口限定私有 HOME、配置目录和状态库，定制版只用独立模型配置。拒绝非空无标记目录及链接到外部的历史库，TUI 和 ACP 指定独立存储。实际运行留待 4.3。

- [x] 1.3 隔离 CLI、RPC、PTY、socket 与 daemon；模拟跨实例和长路径，检查清理目标（R04、R05）。依赖 1.2。

**完成结果：** 包内 CLI 不接力给宿主；校验 RPC 与终端端点，隔离 launchd 标签和超长 socket，定制清理路径不回退到 PID 强杀。模拟跨根、中文长路径和 PID 不一致用例通过。

- [x] 1.4 阻断全局安装、系统注册、Hooks、MCP 及共享目录写入，验证模拟宿主哨兵未变（R01、R02、R07）。依赖 1.3。

**完成结果：** CLI 准备脚本不再安装全局软链，macOS 包不声明协议、文件关联。针对模拟 CLI、Codex、Hooks 与 MCP 的安装及移除检查通过。

- [x] 1.5 禁用更新及退出安装，覆盖菜单、自动、远端和插件路径（R09）。依赖 1.1。

**完成结果：** 定制主进程不加载官方更新服务，不注册退出安装，阻止远端更新请求与插件更新调度。打包配置禁止发布。

- [x] 1.6 汇总 R01 至 R10 负例及启动前检查，任一失败即停止。依赖 1.2 至 1.5。

**完成结果：** R01 至 R10 均有实现或阻断点，独立 ESM 启动入口通过首启与 3 个非法参数模拟。阶段 1 完成；未构建、安装或启动桌面应用，等待阶段 2 上游同步确认。

## 阶段 2：上游同步（D4）

依赖 1.6。先验证基线 A 可重放，再引入新版本 B。

- [x] 2.1 核对只读上游和浅克隆历史，验证基线和目标对象可解析。

**完成结果：** 本地上游基点及 A 的全部补丁可解析，未拉取、推送或切换上游分支。B 的 Release 核实留待 2.5。

- [x] 2.2 整理三组补丁及依赖次序，验证同一基线重放后的源码一致。依赖 2.1。

**完成结果：** 两次重放均逐提交匹配 `f84173e0` 所在补丁链，原始 A 可复现。整链质量检查仅在追加 `9bf3145b` 后通过；该修正保留在验证分支，未合入发行分支。独立构建发行组待阶段 3 补齐。

- [x] 2.3 实现候选清单和摘要校验，覆盖缺项与 tag 改指。依赖 2.2。

**完成结果：** 清单按源码、补丁顺序、工具链和 Ling 产物生成，支持校验 tag 对象及其剥离提交。A2 清单复算一致，缺项、改指、摘要及顺序变动均被拒绝。

- [x] 2.4 实现 `ling:check-upstream`、`ling:sync`、`ling:verify`，验证失败保留现场且当前工作树不变。依赖 2.3。

**完成结果：** 三个命令已在控制树实测。A 自动重放、隔离和整链检查通过。错误 tree 被拒，首次 B 冲突停在候选树，留下失败记录。

- [x] 2.5 在独立候选目录同步已核实的最新正式版，复核上游差异和全部隔离测试。依赖 2.4。

**完成结果：** 已将 Ling 移植到官方 `v1.4.310`，新候选逐提交与审阅树一致，隔离、接入及整链检查通过。未打包、安装或启动桌面应用。阶段 2 完成。

## 阶段 3：独立构建（D4、D5）

依赖 2.5。构建脚本纳入发行补丁后，重新生成并验证 A、B 候选。

- [x] 3.1 实现 `ling:build:mac`，锁定对应 Node、pnpm、Electron ABI 和 Ling 产物来源。

**完成结果：** 构建入口对照本地固定引用、源码和验证凭据复算清单。A 实测工具摘要、Electron Node 模式 ABI 和外部 Ling 指纹通过，应用交付另见 3.3 至 3.5。

- [x] 3.2 验证隔离的依赖准备、输出目录及 CLI 生成无全局写入。依赖 3.1。

**完成结果：** 两份候选独立复制桌面和移动依赖，CLI 仅生成在各自的 `out`。核对构建命令、私有 HOME、全局 CLI 软链及模拟安装测试，未发现全局 CLI 被写入。

- [x] 3.3 完成本地 ad-hoc 签名，核验主包、嵌套程序及 arm64 架构。依赖 3.2。

**完成结果：** A、B 各 8 个应用的签名、标识及 arm64 架构通过，外层递归严格验签通过。仅本机 ad-hoc 签名，未公证。

- [x] 3.4 产出应用、归档、SHA-256 和清单，验证解包后一致。依赖 3.3。

**完成结果：** 两个独立输出目录均含应用、ZIP、输入和产物清单、成功凭据。临时解包后重新验签并逐文件比对通过。

- [x] 3.5 复核包身份、文件关联、协议与更新来源，错误样本必须被拒绝。依赖 3.4。

**完成结果：** 两包均使用 `local.ling.orca` 和隔离入口，无注册及更新源声明。错误身份、关联、协议、更新源、凭据及摘要反例被拒绝。未安装或启动桌面应用，阶段 4 待确认。

## 阶段 4：共存验收（D5）

依赖 3.5。仅使用隐藏的定制实例和测试数据。

- [ ] 4.1 在临时 HOME 和专属 profile 首启，核验运行时身份与 CDP 目标。

**阻塞：** 验收变体已验证主进程、私有 RPC 和 CDP 监听归属，但 macOS 拒绝 Chromium 子进程重复初始化沙箱，未得到可用渲染页。保留 Chromium 沙箱，不在当前宿主上取消隔离重试。下一步在独立 macOS 测试用户的图形会话或虚拟机中复验未改动的 B 包。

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

### 阶段 4 · 2026-12-15

- 4.1 前置：B 归档复验通过。临时 `HOME` 和 `CFFIXED_USER_HOME` 不影响 `os.userInfo().homedir`，未直接启动发行包。按 D5 用独立验收变体，运行证据与发行包证据分开记录。宿主 PID 58556、启动时间 2026-12-14 10:46:55；CLI 软链 inode 3767785、mtime 1796782870。
- `ling/acceptance/4-b` 追加测试补丁 `260542151`，候选 `v1.4.310-cef850872dcc`，tree `3987cb69f89f8178b51a1791e3bd94f7e0a540ae`；16/16、59/59（126.6 秒）。`1.4.310-P5EGe4` 为仅用于本次测试的包，8 个应用验签与归档复验通过，不能安装。未改发行补丁序列。专用控制树 `/Users/guyi/orca-ling-stage4-control`，临时证据 `/private/tmp/ol.VQ5QdD6I`。
- 首轮 `sandbox-exec` 拒绝 Chromium 创建 `scoped_dir`，退出 3。第二轮验证进程 69990 持有回环端口 64663 和专属 `o-69990-5cc9.sock`，Playwright 连接成功但没有渲染目标；系统日志 `forbidden-sandbox-reinit`，GPU 不可用触发 SIGTRAP。插件安全列表请求、验收包自身图标写入被阻断。不能据此认定原发行包会崩溃或完全无副作用。
- `daemon.log` 记录 daemon 70161 在专属 `daemon/daemon-v74.sock` 就绪并空闲退出，临时根留有过期锁和 socket，未清理、未验证重启。未见验收进程残留；模拟宿主 3 个哨兵未变，正式版进程启动时间、PID 和 CLI 软链一致。未在用户正式路径创建 `Orca Ling` 数据根。包内 `orca-ling --version` 返回 `1.4.310-ling.1797312951`。
- 补充诊断（不替代 4.3）：真实 Ling CLI、darwin-arm64 sidecar 和回环模拟模型。独立 ACP `protocol-toY0P1`：表单 Blue、允许后 `ALLOW.txt` 为 TEST、拒绝后 `DENY.txt` 不存在、取消流式响应返回 cancelled、同会话下一轮 REPLY_NEXT；独立 PTY `protocol-mKY2rF`：REPLY_TUI 后 idle，退出 0。两次使用不同临时工作区和历史库，未验证 Orca 界面上的卡片、Esc 和终端路由。

### 阶段 3 · 2026-12-15

- B 最终候选 `v1.4.310-2bd3df66b036`，tree `5bcd0a35642f66ff1abebb2367d28c3fd5b6e924`。`bb7317b35125` 类型检查发现新轻量入口缺少预算，用 B 专属 `b642955e9` 新增 64 KiB 限制。最终 16/16，首次并发验证 `agent-cli-update-timeout` 缺少临时 pids，未改测试，同树单独复验 59/59（86.1 秒）。`1.4.310-jlCbss/Orca-Ling-1.4.310-ling.1797310505-darwin-arm64.zip` SHA-256 `66072a40e0d49b9c8ac29f0ec03283bd98c2bda381e98c27aa5ef1ae53161a05`。
- 控制树切回私有依赖并准备 Bun 后 `pnpm check:changed --base=c0ced0e25 --max-workers=2 --force` 59/59（120.4 秒），`manifest.test.mjs` 5/5，实包清单替换错误 SHA-256 被拒绝。独立复核命令 `node config/scripts/ling-distribution/mac-artifacts.mjs /Users/guyi/orca-ling-builds/<目录>/artifact-manifest.json`。仅本地构建，未提供可选远程部署模板，未实测远端运行。

- A 最终候选 `A-12af2337fc61`，tree `2aacd5aec268204872f7d944efdda04aed7c64ae`，16/16、59/59（172.2 秒）。Electron 副本仅在构建输出内放开属主写权限，打包用 Node 自带头文件；修复 framework 签名后在同一候选重验输入并从签名步骤继续。`1.4.214-7pc6gZ/Orca-Ling-1.4.214-ling.1797309996-darwin-arm64.zip` SHA-256 `bd58af19ffc48e4e489b7deecd892ae4edc882a57eba8f2dbf30c6b26aed58bc`，8 个应用验签与归档解包比对通过。

- B `6c147ba4709c` 16/16、59/59（170.1 秒）；代理复查 tag 与本地固定引用一致。A `1.4.214-rJdWYi` 在静态 CLI 导入检查发现缺少 socket 元数据入口；B `1.4.310-U7sjsn` 的 profile worker 超限 2075 字节。A 追加 `e8569010a`，B 追加 `179a4947e`，补入口并在 B 切换同版本 xterm ESM；原限制不变，主进程 62 个分组、解包 27、首启 26，终端写入及序列化回读 `ling-test` 通过。全局 `~/.local/bin/orca` 软链 inode 3767785、mtime 1796782870 未变。

- A `A-0045f6447673`：在 `9bf3145b` 后追加 `6567a66a`、`1996437e`，tree `2b1d4ea2904a7343e6ed3574c1f92c6b5883f20c`，16/16、59/59（112.4 秒）。旧构建的 Swift x86_64 链接失败，改用本地 arm64 专用开关。
- B `v1.4.310-6c147ba4709c`：追加 `5541ad0c`、`65a18022`，tree `7588861be18d5868a3eb243a77b8ef535abb6588`。旧 `be2f2b4f0ada` 的原补丁对应关系过期，不使用其凭据。7897 代理出现限流及 TLS 中断，复验从私有固定引用校验。
- 桌面、mobile 分别 `pnpm install --offline --frozen-lockfile --ignore-scripts --config.enable-global-virtual-store=false --config.package-import-method=copy`，显式使用已有缓存；独立运行 bun 和 electron 的安装脚本。首次 Electron 下载失败，私有缓存按 GitHub URL 目录键放置已核对的压缩包 `dc75a922132e76691ab5fbbbd35c57faf0f584752ceb047cdb1cd207b3711eec` 后两次命中。控制树曾自动安装失败，后续关闭 pnpm 隐式安装。
- `pnpm ling:build:mac --candidate <绝对目录> --reviewed-tree <tree>`，Node 24.22.3、pnpm 12.18.0、Electron 45.6.1 arm64 ABI 150；Ling 0.1.1 源 `ebface7b`、sidecar `af37071d2eb1b1b28de72944c4f2d7baa12b497e38eaf0dd32d5c879e4f748f6`，完整输入见构建目录 `inputs.json`。

### 2.5 · 正式版 B（2026-12-14）

- 通过本次进程代理 `http://127.0.0.1:7897` 核对 GitHub `stablyai/orca` 最新正式发布（`2026-12-14T10:06:33Z`，非草稿、非预发布）。`v1.4.310` 附注标签对象 `9b905be0054b2521071182c152b978891b2e9343`，剥离提交 `7c936cc5dd3f0223d0841aba906aa9f738243b04`。仅取该版本浅层对象，未更改全局代理和 `origin/main`。
- 与 A 的补丁有 29 个重叠文件，人工处理 7 个冲突：Agent 名称复用新版显示表、桌面服务延迟同步、daemon 入口、MCP 配置、启动预检、远端更新、更新服务加载。补上新版 Agent CLI 自动和手动更新拦截；主进程阻塞调用预算从 22 降至 21。上游子进程退出测试的模拟时钟导致真实版本探测超时，改用真实计时，保留 30 秒和子进程退出断言，相关用例复测 6/6。
- 移植源 `ling/patches/v1.4.310` 的 5 枚提交为 `7b0475fec`、`9df4797a2`、`a10f388af`、`48fef60d5`、`58ae736aa`。再次 `pnpm ling:sync --tag v1.4.310` 生成 `/Users/guyi/orca-ling-candidate-v1.4.310-42102dd684e4`，HEAD `d6e39097be6c19f7952e9f5278b8fcb5cfa61354`，`git diff --exit-code 58ae736aa HEAD --` 退出 0。
- 源码阶段使用 Node 22.23.5、pnpm 12.18.0；正式构建需按上游要求准备 Node 24。候选目录采用 `pnpm install --frozen-lockfile --ignore-scripts --config.enable-global-virtual-store=false --config.package-import-method=copy`，审查后单独执行本地 Bun 安装脚本与 Electron 依赖解压。Electron 45.6.1 缓存 SHA-256 `dc75a922132e76691ab5fbbbd35c57faf0f584752ceb047cdb1cd207b3711eec` 与 npm 包校验值一致。
- 控制树 `pnpm check:changed --base=f84173e0 --max-workers=2` 59/59，89.5 秒；清单和发布校验单测 3/3。B 执行 `ling:verify` 通过 16/16 定向测试，以 `7c936cc5` 为基点检查 84 个文件，59/59，116.6 秒。验证前后核对正式 tag 和本地输入，清单摘要 `1ebc498d62da6cca2f1863dc15a6b862a82a2b1391d7fbf2220829972ab0828a`。

复核现有 B（在 `/Users/guyi/orca-ling-distribution` 执行，使用本机已登录的 `gh`；新建候选要单独准备依赖并审阅新 tree）：

```sh
export LING_GITHUB_PROXY=http://127.0.0.1:7897
export HUSKY=0 ORCA_BACKGROUND_LAUNCH=1 PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false
export PNPM_CONFIG_ENABLE_GLOBAL_VIRTUAL_STORE=false PNPM_CONFIG_IGNORE_SCRIPTS=true
pnpm ling:check-upstream
pnpm ling:verify --candidate /Users/guyi/orca-ling-candidate-v1.4.310-42102dd684e4 --reviewed-tree 3764955bc4a29d2016a1c39ecd799b27b81b5d6f
```

### 2.4 · 命令与失败演练

- 代理 `LING_GITHUB_PROXY=http://127.0.0.1:7897`，`pnpm ling:check-upstream` 解析正式发布、附注 tag 和 commit。`pnpm ling:sync --baseline` 创建 `orca-ling-candidate-A-432731fb6200`，tree `effc1913b28893e4a4da3b5f4f422d6a95be396d`。`ling:verify` 拒绝全零审阅值；正确值定向 16/16、上游起点整链 59/59，139.5 秒，清单摘要 `b3caebefa8b6751dcf1669fc898972cf85197481cab696b328ca5f87f18559c2`。
- 首次 `pnpm ling:sync --tag v1.4.310` 在 `orca-ling-candidate-v1.4.310-9dea41dff015` 的 Agent 名称文件冲突，退出非零，`ling-failure.json` 记录首枚补丁与冲突路径；保留该树用于人工移植，不能用于验收。原 `main`、接入分支和控制分支未被切换。

### 2.3 · 清单

- `config/scripts/ling-distribution/manifest.test.mjs` 2/2；对 `verify/orca-ling-baseline-A2` 运行 `snapshot` 和 `assertManifest`，得到 `9bf3145b`、`effc1913`、Ling CLI 0.1.1。构建号保留为空，阶段 3 填写。

### 2.1 · A 的对象与来源

- `git remote -v` 指向 `https://github.com/stablyai/orca.git`，仅按只读约定使用；`git rev-parse --is-shallow-repository main origin/main` 为 `true`，两引用均为 `c0ad98d771f20c46951bd5775d4739440255a20b`。`git log -4 --format='%H %T %P' ling/distribution` 确认父链连续，目标 `f84173e0e142535e290bd13c0fa89d8061a04ac4`。不需要 `--unshallow`。

### 2.2 · 同基线重放及整链检查

从 `c0ad98d7` 创建独立工作树，按表中顺序 `git cherry-pick`。两个验证分支 `verify/orca-ling-baseline-A`、`verify/orca-ling-baseline-A2` 均无冲突。前者已移除工作树，后者保留在 `/Users/guyi/orca-ling-replay-A2`。

| 补丁 | 原提交 | 第一次 | 第二次 | 三者相同的 tree |
|---|---|---|---|---|
| 接入：终端和 ACP | `669ed613` | `c3f883fd` | `6c112801` | `416b0226fccf44de72ca34609ce37fe2aad6060d` |
| 接入：问答 | `a56f409f` | `5dce826e` | `891cabd7` | `c827d6b8107413c66c3602fb0431abd84c89831b` |
| 隔离及初始发行配置 | `f84173e0` | `669d7b16` | `1c2faf23` | `1ba1521dc1016fb3d3e79bb2d46a5e6dc0103e4e` |

- `git range-diff c0ad98d7..f84173e0 c0ad98d7..<重放提交>` 均为三项 `=`，`git diff --exit-code f84173e0 <重放提交> --` 均退出 0。第一次从 `c3f883fd` 检查的 59/59 不覆盖第一枚接入补丁，不能作为整链通过依据。
- 从官方基点检查发现 Ling 文档行格式、TUI 配置行数、Bot 指令声明测试遗漏。第二次重放后在验证分支单独追加 `9bf3145bd8a9271edb3b9ace51fe9a34cd0ee424`，仅改上述三处。`git apply --check --index` 在发行工作树通过；`git merge-tree --write-tree --merge-base=1c2faf23 f84173e0 9bf3145b` 与修正后的 tree 均为 `effc1913b28893e4a4da3b5f4f422d6a95be396d`。
- A2 使用 `pnpm install --offline --frozen-lockfile --ignore-scripts --config.enable-global-virtual-store=false --config.package-import-method=copy`，仅在独立 `node_modules/bun` 执行 `node install.js`。不能用符号链接共享 `node_modules`；首次未禁用生命周期脚本时 Electron 下载超时。此验收不含打包或桌面启动。
- A2 追加修正后 `HUSKY=0 PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false PNPM_CONFIG_ENABLE_GLOBAL_VIRTUAL_STORE=false PNPM_CONFIG_IGNORE_SCRIPTS=true ORCA_BACKGROUND_LAUNCH=1 pnpm check:changed --base=c0ad98d771f20c46951bd5775d4739440255a20b --max-workers=2` 覆盖 82 个文件，59/59 通过（120.9 秒）。测试生成的 Windows 路径 `installation_id` 未纳入提交。未同步正式版 B。

### 1.5 · 更新模拟

- `distribution-isolation.test.ts` 2/2；对已注册退出安装的模拟对象和远端检查、下载、安装逐项验证，读取 builder 配置得到 `publish=null`。菜单及插件入口另作静态核对，不触发真实网络或桌面。

### 1.4 · 系统写入模拟

- `distribution-isolation.test.ts` 的私有临时 HOME 用例通过；`bash -n resources/darwin/bin/orca-ling` 成功。仅读取 builder 配置，确认产品名 `Orca Ling`、ID `local.ling.orca`、协议和文件关联为空。用 esbuild 的内存产物及模拟 Electron 进行无 GUI 预检，拒绝 serve、外部数据目录和卸载 Hooks 三类参数。

### 1.3 · 端点模拟

- 1.2 的测试集增加 `src/main/daemon/launch/ling-daemon-boundary.test.ts`，共 5 文件 13/13；主进程和 CLI 类型检查通过。未连接系统服务或发送信号。

### 1.2 · 临时目录模拟

- `pnpm exec vitest run --config config/vitest.config.ts src/shared/ling src/shared/agent-launch/startup/ling-startup.test.ts src/main/ling --maxWorkers=2` 4 文件 12/12。模拟宿主的数据库内容未变，继承的 CLI、会话和存储覆盖均被清除。

### 1.6 · 阶段检查点（2026-12-14）

- 独立工作树 `/Users/guyi/orca-ling-distribution`，分支 `ling/distribution`，基线 `a56f409fb9ded38ae9e03c71bed5cfbe86224a22`。
- `HUSKY=0 PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false PNPM_CONFIG_ENABLE_GLOBAL_VIRTUAL_STORE=false PNPM_CONFIG_IGNORE_SCRIPTS=true ORCA_BACKGROUND_LAUNCH=1 pnpm check:changed --base=a56f409f --max-workers=2`：59/59 通过；包括类型检查、格式、oxlint、单元测试及运行时静态 ratchet。定向隔离测试最终 6 文件 15/15。
- 额外无 GUI ESM 启动模拟：builder 主入口为 `./out/main/ling-bootstrap.mjs`；拒绝 `--serve`、外部 `--user-data-dir`、卸载 Hooks 参数；合法模拟设置私有 userData、HOME、Ling 状态变量，未写正式版路径。
- 官方 `orca-src` 仍为 `feat/ling-tui-agent`、工作树干净；没有运行 Electron、`pnpm dev`、`build:mac`、全局 CLI 安装、LaunchAgent 操作、协议注册、更新请求或安装操作。测试生成的 Windows 风格临时文件已移出工作树到 `/tmp/orca-ling-generated-test-artifact`。

### 1.1 · 2026-12-14

- `/Users/guyi/orca-ling-distribution` 从 `a56f409f` 创建。`pnpm install --offline --frozen-lockfile --ignore-scripts`、`pnpm run build:packages`（仅 process-host）通过。`pnpm exec vitest run --config config/vitest.config.ts src/shared/ling --maxWorkers=2` 首轮 1/1；TypeScript `--noEmit --composite false` 检查 `config/tsconfig.node.json` 与 `config/tsconfig.cli.json` 通过。均设置 `ORCA_BACKGROUND_LAUNCH=1`，未启动 Electron。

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
