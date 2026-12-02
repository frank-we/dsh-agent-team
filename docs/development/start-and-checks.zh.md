# 开始与检查

[English](start-and-checks.md) | 中文

## 适用范围
本文记录本仓库的维护流程。命令的具体定义仍以根目录 `package.json`、各 package manifest 和 `scripts/` 为准。命令发生变化时，先改配置，再更新本文。

## 开始开发
本仓库是独立的外部 DSH bundle。最终用户只需要安装发布包。本地开发和真实 Web 验证需要相邻的 `../deepseek-harness` checkout。

```text
../
├── deepseek-harness/
└── dsh-agent-team/
```

安装依赖使用仓库 README 规定的命令：

```sh
corepack pnpm install
```

`pnpm-workspace.yaml` 并不把 `packages/*` 声明为 workspace member。本仓库只发布一个根 npm 包。三个 `packages/*` 目录是这个 workspace 的构建目标，而不是可独立安装的 package。但该文件仍是承重配置。它关闭自动 peer 安装，并携带本仓库依赖的构建许可与发布年龄设置。因此不要因为某个目录没有自己的 manifest 就改动或删除它。根项目的 `node_modules` 和相邻 Harness checkout 提供本地开发所需的包与源码映射。

## 检查梯度
根据改动范围运行最小但足够的检查：

```sh
npm run generate:typert
npm run typecheck
npm run check:docs
npm run check:core-skills
npm run check:boundaries
npm run check:memory-steps
npm run check:versions
npm run check:session-reads
npm run check:facades
npm test
npm run build
npm run lint
npm run duplication
npm pack --dry-run
npm run check:artifact
npm run check:public-baseline
git diff --check HEAD
```

这些命令的职责如下：

- `npm run generate:typert`：从 `packages/agent-team/src/` 的 Host face 生成 Typert Host/Remote artifacts。
- `npm run typecheck`：先生成 Typert，再检查 Host、tools、Client 及 `tsconfig.scripts.json` 列出的 Node 脚本，包括 Session trace 和 Team 性能入口。`generate:typert` 步骤失败时以它自己的消息中止——形如 `TypertAnalysisError: typert(host): …`，其中嵌着真正的 `TS…` 代码——所以只扫 `error TS` 会把真实失败读成绿。以退出码为准；grep 只用来找你已经知道存在的那处失败。
- `npm run check:docs`：把 [`AGENTS.md`](../AGENTS.md) 的规则变成机械检查。检查六件事。第一，每份维护文档都有双语配对，切换器双向指对。第二，每对文档共享同一标题大纲：标题数量与层级一致。第三，所有相对链接可解析。第四，每个 `#fragment` 都指向目标文档真实存在的标题。第五，没有渲染块超出脚本中记录的单文件上限。第六，两个索引与现存文档集完全一致。同时覆盖四组 README 配对与仓库根的贡献指南配对。仓库根与每个 package 各一份 README，各自使用自己的切换器写法。只改文档时单独跑它即可。`node scripts/check-docs.mjs --budgets` 只打印单文件最长块表，不做判定。
- `npm run check:core-skills`：把随包 skill 的出厂契约变成机械检查。检查五件事。front matter 的 `name` 与目录同名。`description` 说明真实触发场景。整个 skill 不超过 `scripts/check-core-skills.mjs` 中的审定字符预算。所有相对链接都不越出 skill 目录，安装器只复制该目录。`references/` 下的每个文件都被 `SKILL.md` 链接。
- `npm run check:boundaries`：把下文的 package 接缝变成机械检查。`packages/*/src/` 下的文件不得用相对 specifier 跨越自己所在的 package 目录，去引用另一个 package。`import type` 豁免。运行时已被擦除。测试文件不在范围内：它们本就要把目录接起来。跨接缝的正确方式是用声明的 subpath，例如 `@contexera/dsh-agent-team/remote`。
- `npm run check:memory-steps`：把私人记忆文件模块的一条本地规则变成机械检查。owner 敏感的 FileSystem 调用与 `mkdir`／`rm` 只能在唯一的 `#step` thunk 内启动：thunk 之前同步读一次许可，效果恢复之后再读一次。它读语法树而不是文本，注释里引用不安全写法仍合法，未 await 的调用照样被抓；例外按方法点名。这是该模块的约束，不是全仓或 OS 级保证。
- `npm run check:versions`：把已认证版本一致性变成机械检查。CI tag、setup tag、开发指南、README、架构文档、兼容性基线、bug 报告占位符必须声明同一个 DSH 基线，双语都要。该基线必须是每个 `@deepseek-ai/dsh-*` peer 区间的下界。它只断言互相一致，从不写死版本号。在任何 release lane 上都不用改门。动过任何版本字符串后单独跑它。
- `npm run check:comments`：把两条注释规则变成机械检查，范围是 `packages/*/src` 与 `scripts/`，排除 `vendor/`。第一，每个 scope 的注释行预算，记录在脚本头部。第二，注释不得引用 `.scratch/`、工作项编号或验收标准：发布包的读者打不开它们，且工作历史不是权威。裸的 `issue #<n>` 可以保留，它指向真实的 GitHub issue；`Task #<n>` 也一样，它是已文档化的 Team 实体。
- `npm run check:facades`：只比不写。按相邻 Harness checkout 重算 path facades。已提交的 `tsconfig*.json` 或 `.generated-harness` 标记只要与生成结果不同就报错。给 `scripts/sync-paths.mjs` 加了 subpath，就不可能不带上重新生成的 facades。它由 `npm test` 捆绑执行。全新 clone 必须先重新生成 facades，见 [`environments-and-install.zh.md`](./environments-and-install.zh.md)。
- `npm test`：先生成 Typert、跑 `check:facades`、`check:docs`、`check:core-skills`、`check:boundaries`、`check:memory-steps`、`check:versions`、`check:comments`、`check:execution-identity` 与 `check:session-reads`。再运行 Vitest。
- `check:execution-identity`：按内容锚取出 `requireCurrentExecution` 那一段，若段内**代码行**把 `executionHandleFor` 或 `executionHandleAt` 与 entry 自己的 handle 相比则失败。那种比较要么是只认 origin 的拒绝、要么是恒真，两种都在这里落地过；注释行只作信息打印，不算这条读数。
- `npm run check:session-reads`：不许再读已删的名册 `member.sessionId` 字段，覆盖它扫的四族写法：点访问（含 `?.`／`!.`）、`['sessionId']` 方括号、`['member']['sessionId']` 成对括号、`in` 运算符。它是静态模式扫描，不是能感知类型的读取检测器。Client 页面须经 `rosterAddressKey(` 读成员；期望值须含逐文件计数与**行号多重集**。射程＝三个 `src` 根＋`scripts/`，跳过 `vendor/`（上游 fork，同 `check:comments`）与尺自身（按精确路径）。`scripts/` 下 31 个 `.mjs` 在 `tsc` 之外，而 `npm test` 不跑 `tsc`。
- `test:window`：取全量窗口锁并写出记录行。一次**要进报告**的全量读数须走它——裸 `vitest run` 的读数不带窗口，说不出量的是哪棵树、也说不出当时有没有别人在跑。
- Client 测试台（`packages/client-agent-team/tests/harness.tsx`）会让「渲染中的 shipped slot entry 崩过」的 spec 直接失败。shipped error boundary 会把异常吞掉、只经 `console.error` 报告，没有这道护栏时页面已经消失而套件仍然全绿。该测试台同时补齐 jsdom 缺的浏览器 API（`ResizeObserver`、`document.fonts`）与完整的 `conversation` service 面。缺一个 observable 成员不是「少一个方法」，而是 renderer hook cache 里的 `WeakMap.set(undefined)` 抛错。
- Vitest 通过 `scripts/isolate-dsh-home.setup.ts` 给每个测试文件一次性 `DSH_HOME`。隔离的是各 Member activation 的 `$DSH_HOME/agent-team/members/member:*` 私有 memory。需要特定 home 的测试自行保存/恢复该变量（见 `member-lifecycle.spec.ts`）。启动不会自动清理账本不认识的 Member 目录。显式 Member remove 才删除该 Member 的私有 memory。介质重置后的旧目录须由操作者手动删除 `member:` 目录。
- 陈旧的编译产物本身就是一种失败。`npm test` 只刷新 Typert artifacts；各 package 的 `lib/` 下的编译产物——cold-read 或 preset-row 的 spec 经声明 subpath 读到的 schema 与实现——只由 `npm run build` 重建。所以改动过存储记录形状之后、以及**任何新工作树**上（那种树上 `packages/*/lib/` 根本不存在），都要先跑它再相信 cold-read 或 preset-row 的 spec。
- spec 自身的源码在 Vitest 进程内编译、不读 `lib/`；但它 boot 的 preset row 会读——row 里的裸包名经 node_modules 解析到各包入口，也就是编译产物 `lib/`。
- 跳过这次构建是要靠重建消除的**环境红**，不是产品缺陷：冷读报存储形态的 `DomainError`，会 boot preset 的 spec 报 `RemoteError` `member-context … never started`。
- 这种格在干净树上几秒内全红、且红在 setup——那是缺树，不是行为。
- 恢复路径上的用例可能单文件跑绿、全量并行跑红。这种分歧先点名测试窗口，而不是产品：先把该文件单独跑一遍；两种跑法下都站得住，才把红读成产品缺陷。
- 测试套件钉死一个时区（`Asia/Shanghai`，在 `vitest.config.ts` 里），因为时间渲染按契约就是**依赖时区**的。座位陈述的是读者自己的钟，同一条期望否则会在不同 runner 上读成不同的钟点——CI 是 UTC，维护它的机器是 UTC+8。钉的时区**刻意不是 UTC**，这正是断言保持锋利的原因：一个伸手去拿 `getUTCHours` 的 formatter 会渲染出不是读者钟点的时刻，就在这里红。因此涉及时日的测试可以直接断言字面钟点，而**不必**去读 runner 的时区来凑自己的期望值。
- `npm run build`：先由受限 Node cleaner 清空 Host、tools 与 Client 三个 package 的 `lib/`。再生成 Typert、构建三个源码目录，并用 Harness 的 `tsdown` 构建 Client bundle。这样删除源码后遗留的旧产物不会进入 pack。最终发布物仍是一个根 npm 包。
- `npm run lint`：运行 oxlint。
- `npm run duplication`：用 `.jscpd.json` 对 `packages` 与 `scripts` 跑 jscpd。它的输出只是"值得看一眼的地方"，不是结论。移动或重构过的代码同样会被报成重复。
- `npm pack --dry-run`：检查根 bundle 的发布内容。`prepack` 会先跑完整 build。所以它是发布前置步骤，不是日常检查。
- `npm run check:artifact`：回读 `npm pack` 真正会装进 tarball 的内容，拒绝会以破损形态发布的产物。三种是：混入的 `.ts`/`.tsx` 源码；缺失的 `cordis.patch.yml`；目标不在 tarball 内的运行时相对导入。最后一项在本地任何检查里都看不见，因为工作树里每个文件都在。跑完 `build`、发布之前跑它。
- `npm run check:public-baseline`：把 `@deepseek-ai/dsh-*` peer 声明的已认证 DSH 基线与每一处手工重述基线的公开面比对。公开面是两个 README 与 Harness 仓里置顶的兼容性讨论。解析不出来的面算失败、不算跳过。改写 README 不会让检查悄悄掉出覆盖范围。需要 `gh`。`--offline` 跳过讨论读取，只用于本地迭代。

这两道门是发布期检查而非日常检查。[`release-runbook.md`](../release-runbook.md) 给出了它们在一次发布里的执行顺序。

影响 browser bundle、Client module、slot、Remote activation、bundle manifest 或可见 UI 的改动，还要运行：

```sh
npm run test:browser
```

改动 Team 控件或界面的可见 UI 变更，额外运行机械的设计语言审计（含 shipped 参考 tripwire）：

```sh
node scripts/audit-ui-parity.mjs
```

该审计把 Team Client 的 CSS/TSX 与 `docs/frontend-design/principles-and-language.md` 中的设计语言契约对照。对照五项：焦点可见性、控件节奏、图标语义、硬编码颜色、shipped 参考是否存在。任何可见 UI 改动后、每次 DSH 升级后都应运行。

测试会先 build，然后在临时 profile 中复制已构建 package，启动 Harness 官方 Web scaffold，用 `/usr/bin/google-chrome` 跑真实 journey。`CHROME_PATH` 可以覆盖浏览器路径。沙箱 setup 会在基础镜像没有浏览器时，把 Playwright 自带的 chromium 装到该路径。测试结束后会清理临时 profile 和 Harness 测试文件。

预览与浏览器验证分为三条显式路径：

```sh
# 真实模型交互；启动前要求 DEEPSEEK_API_KEY
npm run preview

# 无模型 UI 检查；加载隔离的 Team fixture，意外模型调用会明确失败
npm run preview:ui

# 无凭据、可重复的组装浏览器验收
npm run test:browser
```

`preview` 与 `preview:ui` 都使用临时 profile、临时 storage 和已构建 package，输出本地 URL。`Ctrl+C` 后清理。`preview` 固定使用 Harness 的真实 DeepSeek adapter，不会因缺少凭据静默切换到 replay。凭据缺失时在 build 和启动前失败。`preview:ui` 固定使用 keyless route-only adapter，初始 fixture 不触发模型。任何误触发的模型请求都会以明确错误终止，不能伪装成可用的真实交互。

三条通道都会把本 bundle 及其声明的依赖闭包暂存到临时 profile，再把暂存副本作为 profile package 声明。声明形态即 `dsh plugin add` 留下的形态：一条 `file:` 依赖、profile 自身 `node_modules` 下的链接、`dsh.profile.bundles` 中的一项。scaffold 从 `profile.layers` 构建出的 computed generation 解析插件 import。只有在该处声明的暂存副本才会贡献 Team 各行。这些行来自 bundle 自己的 `cordis.patch.yml`。

命令行 overlay 并不是等价的挂载方式。Host 行的 Human profile 表单写入 profile 文档，而更靠后的层（home patch 或命令行 overlay）声明同一行时，config editor 会拒绝这次写入。拒绝理由是 `overridden by a home patch or command-line overlay`，表单因而始终不可写。完全未被 scaffold 声明的暂存 bundle 既解析不到自己的行，也解析不到依赖闭包。全部 Team 行报 `failed to import` 且读不到任何模块解析错误。无密钥 fixture 随后会因 `ctx.agentTeam` 为 `undefined` 失败。

`test:browser` 不覆盖这两条 preview 通道。改动 scaffold composition 或 profile resolution 之后，必须手工启动它们各一次。

`test:browser` 固定使用 keyless、确定性的 Host/Client 驱动，不读取真实 provider 凭据。代表性链路从已有 Thread 开始。Human 两次确认邀请未关注 Agent。随后验证 Agent Inbox 读取/回复、Human Project 与 Thread、页面 reload 后的 Host 持久事实。退出 Team mode 后验证普通 DSH surface 恢复。

### 公开 turn 边界可行性验证

`packages/agent-team/tests/public-turn-boundary.spec.ts` 是对通知调度必须依赖的公开 turn 边界的可复现隔离检查。它在临时 DSH home 上启动真实 Cordis Loader、Agent registry、AgentLoop、Session store 与 `team-member` preset，再用确定性内存适配器驱动一个 Member——无需外部凭据。

- 单独运行：`npx vitest run packages/agent-team/tests/public-turn-boundary.spec.ts`；它也在 `npm test` 内运行，并锁定到仓库认证的 DSH 基线（见 [DSH 发布兼容性](../dsh-release-compatibility.zh.md)）。
- 记录真实 `session/event` 流（`turn/start`、`step/end`、含 `reason.kind` 的 `turn/end`）以及适配器请求计数。
- 断言普通候选只在真实 `reason.kind=completed` 的 `turn/end` 之后出现：工具返回、`step/end`、以及会 steer 出额外一步的 serial `agent/turn-stopping` 都不产生候选。
- 断言混合 Inbox claim 在同一步领走整批 next-step 加一条 next-turn，且 `followup`、`inject`、`send(next-turn,false)` 都会被排空而非缓冲。
- 限制：本检查只是公开合同的可行性证据——不实现也不验证生产调度器，不对外部模型或实装安装作任何声明；单独通过也不开放控制域（四道首门检查须各自独立通过）。

### 公开持久证据可行性验证

`packages/agent-team/tests/public-durability.spec.ts` 是对公开 Session 持久化能力能否表达通知调度必须区分的故障窗口的可复现隔离检查。它与 turn 边界检查一样启动真实 Loader、Agent registry、AgentLoop、JSONL Session 后端与 `team-member` preset，跑在一次性 store 根上，并使用确定性内存适配器。

- 单独运行：`npx vitest run packages/agent-team/tests/public-durability.spec.ts`；它也在 `npm test` 内运行，并锁定到仓库认证的 DSH 基线（见 [DSH 发布兼容性](../dsh-release-compatibility.zh.md)）。
- 把一个被驱动的 Member 分别停在三处并断言它们保持可区分：注入的消息只是一条持久 `agent/inbox/spliced` 队列记录，没有 `user/message` 也没有适配器请求；从队列中 claim 后被 `agent/pre-step` 拒绝的消息以 `blocked` 结束 turn，无 `step/start`、无 `user/message`、无请求；只有 `user/message` 加请求输入记录才算进入模型输入。该记录是请求输入／元数据，不是公开 checkpoint policy 等待成功 flush 的保存屏障（后者在 02d 子票验证）。
- 断言 `ctx.sessions.flush` 仅在持久化 listener 参与且全部成功时返回 `true`，无 listener 的 store 返回 `false`，抛错的 listener 会让它拒绝——`false` 与拒绝都不是可信的持久覆盖。
- 通过同进程内另一后端实例读取同一 store 根的存储前缀（同进程冷读，非进程级硬重启），断言缓冲的 append / `turn/end` 在成功 flush 前只留在内存，因此不得推定 append 已保存。
- 限制：仅可行性，且只是同进程内窄切片。程序化挂载的 harness 把 Team ledger 放在内存，本检查从同进程内第二个后端实例读取 Session 前缀；不证明针对持久（落盘）ledger 的进程级硬重启——该旅程由 02 各子票交付。无 provider 凭据：接纳只证进程内请求输入，不证远端处理/执行/Team 已读。单独通过不开放控制域。

### 公开持久 ledger 重载可行性验证

`packages/agent-team/tests/public-durability-persistent-reload.spec.ts` 是 02 第一张子票的正常保存与重载检查。它通过测试自有的 `ctx.storageDomain` seam 给真实公开组装一个持久介质：Team ledger 用 vendored SQLite（WAL），Session 保持真实 JSONL persistence，不改 Host、Harness 或 loop。

- 单独运行：`npx vitest run packages/agent-team/tests/public-durability-persistent-reload.spec.ts`；也在 `npm test` 内运行，锁定仓库认证 DSH 基线（见 [DSH 发布兼容性](../dsh-release-compatibility.zh.md)）。
- 用经公开 `startThread` 提交的真实 Team Thread Message 分别驱动三个 Member，其 mention 投递出各阶段随后作用的通知：inbox splice（排队、无 `user/message`）、通知被 claimed 后被 `agent/pre-step` 拒绝（turn `blocked`、无接纳、无请求）、以及 `user/message` 进入请求输入；随后在有真实持久 listener 参与下 flush 每个 Session，再正常 dispose。
- 断言每条目标消息的真实 `messageRef` 在两侧相等——账本 operation `team/thread-started`（`data.anchor.messageRef`）与 Session 通知（`source.teamFacts.messages[].messageRef`）——因此持久 Team 事实与受控输入是同一事实，而非两处各自存有某种身份设置；冷读与 dispose/replay 后这些 ref 仍能从两处解析到。
- 先由同进程第二个存储实例在 producer 仍存活时读取已提交的 SQLite operations 与各 Session 前缀；正常 dispose 后再由第二个新实例 replay ledger（校验并解析 Member）与 Session 前缀。二者与退出前已提交事实一致；replay 的是真实 domain，不是旁路文件。
- 限制：这是正常 dispose/flush 重载。干净关机会取消仍未接纳的排队输入（尾部 clear splice），如实报告不隐藏；它不是进程级硬退出——那由 02b–02e 子票覆盖。无 provider 凭据，请求输入仅进程内。单独通过不验收父 02 票、不开放 03。

## 读数纪律

一条读数只回答产生它的那句谓词，不回答它周围看起来相关的事。下面各条各有一个在本仓库复现过的反例，不是偏好。

- **状态词不是事实。** 计划或容器表里的「剩余」「在办」「待办」记录的是作者写下它时的判断。把它当工作依据之前，先重读机制（`git grep` 那个符号）与该域所属项目的看板。一个已被标为「剩余」但早已实现的容器，曾经产出一张被派下去的卡和两个人对成品模块的取证。
- **引用是一条可执行的命令。** 带包前缀的文件路径、行号、原句三者，必须由同一条 `grep` 一起命中。没有任何命令能命中的用例名，是套着引号的描述；少了包前缀的路径，会让下一个人的 `sed` 落到不存在的文件上。
- **引一格之前先读一句断言。** 「读数落在哪」写的是谓词，不是「这附近有一格是绿的」。一条以冲突命名的判据，可以被三格全部通过、却一格都不回答冲突的格所满足——那是唯一一种「命令都跑成功、结论仍然错」的错法。
- **探机制，不要探词。** 词边界探针只回答「这个独立词出现过吗」：对标识符为 `FS_STALE_VERSION` 的模块，`grep -rniE "\bstale\b"` 报零，因为 `_` 是词字符。断定某能力缺失之前，先问「它的名字会被写成什么形状」。
- **先查两边，再决定造不造。** 「这个能力现在有没有」是两个问题：相邻的 Harness 检出与本仓。Harness 里没有的东西（例如版本条件提交）本仓可能早已实现；只回答 Harness 那半边，会把一个做完的机制写成「必须自建」——那是重复既有工作最贵的一种方式。
- **空结果先证刻度。** `git diff --stat` 的零、日志里没有那一行、`grep` 无命中，是同一种形状：仪器可能根本没对准对象。先拿一对**已知有差**的对象跑同一条命令（正控）；若它也空，就是 pathspec／ref／对象选错，不是「确实没有」。git 的 pathspec `*` 不跨 `/`，所以带引号的 `'packages/*/src'` 会为一处真实改动报零；要么逐条列路径，要么写 `':(glob)packages/*/src/**'`。
- **「合流了」有两个主语。** 交付——`master` 里有没有它——与动作——那次合流做在哪棵树上。两者要用不同命令：前者 `git merge-base --is-ancestor <交付> master`，后者在合并前读 `git rev-parse --abbrev-ref HEAD`。共用主检出时，合流落在哪条分支由那棵树当时检出什么决定，不由命令决定；`porcelain 0` 与 `git log` 里的那一行，哪个都证明不了这两件事。
- **「必然为真」是推理，不是读数。** 一个你能从当前代码推出为真的判据，恰恰是那道守卫你还没拆过的判据；推出它成立，正是去拆的理由，不是免测的理由。一条靠身旁守卫才恒真的负向断言，只有在**删掉那道守卫会让该格变红**时才算有牙，否则它只是一条长得像检查的陈述。判据里写「我推断这一格不会红」；「这一格没有牙」留给跑过之后。
- **「已闭」是格的状态，「在当前候选上已闭」是格＋对象的状态。** 每条读数都要写明取在哪个对象上，每个接受都要写明那个对象是否仍是当前候选——两个问题，两句话看起来一模一样。四格全绿的闸门，当它那一跑绑的是被替换过的头、或绑的是拷出来的产物目录时，仍签不动：那是历史读数，必须照历史记录写并带 provenance。只有跑那条读数的人才能宣布它不受头影响；写判据的人替他写，就成了作者替执行者发明理由。
- **一个数要带它取在哪个基点上。** 差量面、文件数、全量格数，各自随基点变化，而它们写出来是同一句话。`git diff 5c828ccd..master` 把交付自己那一笔算进了差量面，于是五行源码改动读成了「只改 spec」；`70 文件／612 格`是交付容器、`71／614` 是合流后容器，两个都对。写出那两个对象——这条读数从哪个基点减出来、数的是哪个容器——否则这个数就是一句没有出处的引文。
- **派生量不是读数。** 窗宽、差值、比例：它们都是从读数算出来的，自己没有可被核对的测量，也没有刀够得着的失败形状。写在「47ms 窗口」上的判据无法被反驳——窗口是两个测量之间的距离，只有两端存在（一台机器 45ms 翻、另一台 60ms 翻）。要引就引两端，并说明派生值由什么算出；绝不让算出来的数站在本该是量出来的数的位置上。
- **能红还不是能立。** 两个取值只是入场价：红与绿之间还必须隔开超过夹具噪声。余量只有几十毫秒的格建在调度器上——今天绿、明天红，而代码一个字没改。修法是别再量时间、改去量顺序：让提交等「首读已发出」，此后把任一延时推到两端，读数都不变。
- **描述一格要引它自己的注释，不是引你记得的那一版。** 落地的那格注释原文已写着「both halves are sequenced, not timed」；照早前版本的记忆写的判据，与它点名的那个文件相反——而它里面每个数，对一个不在分支上的对象都成立。
- **共用检出是给「改 ref」用的，不是给「读数」用的。** 称一个候选不需要它：注释门禁只 import `node:` 内置模块，在任何一棵 worktree 副本里都能原样跑。为了称一次预算而在共用树里 checkout 候选头，风险是下一次合流落到那条分支上，收益为 0。

- **一个 digest 不是「字节本身」的属性。** `shasum` 清单还吃三样：谁被选进清单、路径从哪个根打印、以及按什么顺序算：绝对路径把 digest 钉在一台机器上，browser lane 的 `HOME` 是每次新建的 `mkdtemp`，`LC_ALL=C` 与 locale collation 排序不同，未钉住的 `xargs` 会把含空白的文件名拆成两个参数。在包根跑 `find . -type f -print0 | LC_ALL=C sort -z | xargs -0 shasum -a 256 | shasum -a 256`，连跑两遍，再把它当常量；同一次运行内比两份 map 不依赖任何常量。
