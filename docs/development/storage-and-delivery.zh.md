# Ledger 存储、通知与交付

[English](storage-and-delivery.md) | 中文

## Team ledger 存储路由
Team Host 为 `agent_team` 自己持有 SQLite backend 与 `DomainFacility`，介质为 `$DSH_HOME/storages/agent_team.sqlite`；其余域保持 Host 的 JSON 默认路由。这里刻意不使用 `storage-domain` route override：开关 bundle 时修改该全局行会重建无关的 storage consumers，并可能让 Session controller 启动两次，造成 file-upload resolver 重复注册。

- 该后端是 vendored fork（MIT，上游 `dsh-storage-sqlite` 0.1.5-rc.2，见 `packages/agent-team/src/vendor/storage-sqlite/`），而非对上游包的依赖。DSH Desktop generation 安装器会删掉 `@deepseek-ai/*` 拷贝，而没有任何已发布 host closure 提供上游包，因此 loader 行若指名它会阻断启动（GitHub issue #28）。fork 保留上游 `sqlite` backend 名与 config 形状，既有介质无需迁移；上游包只保留为 devDependency，用作字节兼容 fixture 参照。三个检查锁住这一面：`packages/agent-team/tests/storage-sqlite-compat.spec.ts` 在真实 ledger descriptor 下证明双向可读，`shipping.spec.ts` 把全部可达运行时根钉在 host closure 内，`node scripts/verify-desktop-strip-boot.mjs` 对删包后的 generation 重放一次真实 Loader 启动。每次 DSH 兼容认证都要把 fork 与上游文件对一遍 diff。
- 首次打开创建新的空 SQLite 介质；旧 `agent_team.json` 不被读取也不迁移，由使用者自行搬移或删除。
- `preview` 与 `preview:ui` 使用手写最小 overlay，不挂载该后端，仍走 JSON 默认路由。

基准只测存储层写入路径，不含账本校验成本（那部分与后端无关）；负载为接近观测均值 ~3.4 KB 的确定性操作文档：

```sh
DSH_BENCH_STORAGE=1 npx vitest run packages/agent-team/tests/storage-bench.spec.ts
```

JSON 整文件重写的单次写成本随历史增长——1k→10k 约 2.7 倍——而 SQLite 稳定在逐语句 fsync 下限附近。启动侧仍是全量 `loadAll()` 加全量重放；后续 checkpoint/log 方向见 [storage architecture archive](../../.scratch/archive/2026-08/agent-team-storage-architecture/)。

## 多页面通知回归
`npm run test:browser` 包含同一 BrowserContext 中的四个页面，随后再验证独立 BrowserContext。检查 Project 实际渲染、跨页消息、关闭页面、退出 Team，以及浏览器发起的 Member 查询是否在 3 秒回归阈值内完成。该阈值只针对固定小数据集，不是生产延迟保证。完整流程还验证主动断网后无需新提交即可恢复。截图保留在 `artifacts/browser/`，包含桌面和 390×844 多页面视图。

定向执行：`npm run test:browser -- -t "four same-origin"`。传输改动验收前仍需运行完整套件。这些检查不代表跨页草稿、导航存储、私有未读同步或隐藏页自动已读已通过验证；它们需要单独评估。

## 通知持久性回归
`packages/agent-team/tests/public-durability-n02.spec.ts` 以进程故障矩阵驱动真实公开组装——Loader、AgentLoop、Session、Team preset、确定性 Adapter、SQLite WAL ledger 与 JSONL writer（已投递／claimed 被拒／已接纳的通知、真实 writer flush、真实 request checkpoint、父进程 `SIGKILL`，随后全新进程冷读两处原介质）——而非 mock。

它钉住：排队通知可持久但未接纳；pre-step 拒绝后出队且不产生 `user/message`；保存屏障是真实 writer 参与的 `ctx.sessions.flush`，其 `false`／拒绝不可信；request checkpoint 在 flush 完成前阻止下游 Adapter 构造。这些检查所验证的行为见 [Memory、上下文压力与通知](../team-collaboration/memory-and-context.zh.md#agent-notification-boundary)。

未保存尾巴窗口（M05）用公开测试 seam 证明：一个测试自有的 `SessionPersistence` Adapter 作为唯一持久服务挂载，底层是托管在独立 `Context` 中的真实 JSONL backend，因此 backend 的私有批处理 router 永远看不到主 Context 的 live 事件。

先 flush 真实提交前缀；随后一条真实 Team Message 只在 live Session 中跑到完成（notice、`user/message`、Adapter 输入、`turn/end`），真实 `SIGKILL` 后 ledger anchor 仍持久，而它对应的 Session source 已丢失——持久的 ledger anchor 并不保证持久的 Session source。

这只证明受控公开 Adapter 的故障窗口；不声称 shipped JSONL 的 200 ms 批处理定时器可配置关闭，也不声称覆盖磁盘掉电或物理撕裂。

部分写入（M06）在 `SIGKILL` 前已持久接受一个连续子批次，因此恢复只读到该部分逻辑前缀，绝不读到伪造的尾巴；同一次 flush 的合同在所有 listener settle 后，才以首个注册失败的原始值拒绝（含非 `Error` 原值）。某个兄弟 listener 失败不会抹掉真实 writer 的完整持久写入——真实 `SIGKILL` 后全新 recovery 从两处原存储读到完整数据。

## 通知准入回归
`packages/agent-team/tests/public-admission-n03.spec.ts` 以维护／取消准入矩阵（P01–P07）驱动同一套真实公开组装。它复用 N01/N02 的 runner-neutral boot，并用一个测试自有、可撤销的控制器持有普通候选，因此在等待未解除期间绝不入队候选，也不伪造 Team marker 或 notice source。全部断言只读公开 Agent Interface（`runMaintenance`、`cancel`、`inbox`、`send`／`followup`／`steer`／`inject`、`whenIdle`、`status`）、`agent/*` 事件与持久的 `turn/end` 日志。

它钉住：maintenance 释放本身不 arm 任何 turn，只在重新核验后投递被持有的候选（P01）；等待期间或 settle 与投递之间出现的用户工作优先，普通候选绝不插入自己的 turn（P02）。

它也钉住：`cancel(cause, { keepInbox: true })` 中断活动 turn，同时保留排队的用户输入与候选，通知方只按 id 撤除自有 pending（P03）；默认 `cancel` 清空 pending 探针，而 carried 用户——已是 Session 的 `user/message`——在原 Session 中保留，后续续接在探针之前恢复它，且清空队列既非接纳也非已读（P04）。

它区分真实的 `completed` 与 `error`、`blocked`、`aborted`、`max-tokens`，仅在 `completed` 时释放候选（P05）；并表明 timely 的 next-step 投递不会中断在途 request，该 request 随后正常完成（P06 请求）。

同一 timely 旅程也在真实工具内持住——由于 team-member preset 只暴露非阻塞的 Team 工具，持住工具跑在普通公开 AgentLoop agent 上：工具 signal 不被中断、工具完成、探针到达下一 pre-step；工具持有期间 `keepInbox` 取消会中断工具但保留 carried 次序（P06 工具）。等待相互独立，卸载组装会释放未落定的 maintenance 等待，卸载后旧释放不投递任何东西（P07）。

这些检查只证明公开 Agent Interface 能表达的部分：系统本身并未实现普通通知抑制；P05 表明 `turn/end` 分类对门控策略公开可观测，而非 loop 会抑制候选。只有已接纳的 carried 输入得以存活。工具旅程运行在普通 AgentLoop agent 上，检验同一公开 driver Interface 的工具能力——并非已证实的生产 timely lane 或 Member preset 行为。

默认 `cancel` 不会自动恢复尚未接纳的 pending 用户输入，故不声称其被保留。原 Inbox insertion 仍是 Session `agent/inbox/spliced` 历史，`clear` 只清空当前 inbox projection——projection 为空并不证明历史正文或持久来源从不存在。通知方不得凭该旧 insertion 自行重放已取消的 pending 输入，对实际投递的持久可信度仍取决于 N02 的实际 flush 与前缀证据。

## 通知生命周期回归
`packages/agent-team/tests/public-lifecycle-n04.spec.ts` 以同一套真实公开组装——SQLite WAL ledger 加 JSONL Session——驱动生命周期矩阵 L01–L06。L07 是 QA 与 reviewer 在同一最终版本上对 N01–N04 的独立复核，不是本文件里的执行者测试。真实卸载是只 dispose fiber、把介质留在磁盘上；重载重开同一 durable root，Team 启动经 `agents.resume` 把 enabled Member 重激活为同一 durable id 上的新 exact Agent 与 Session。

L01 表明 exact 对象被替换（同 id、新对象）、preset 重新成立、resumed Session 保留旧生成的真实工作、新实例完成自己的工作，且旧引用无法触达新 adapter 或 Session。

L02 表明三个迟到窗口——已观察未处理的 completed `turn/end` 回调、已 arm 的 context 自有 timer、已启动但屏障未释放的异步重验——在真实重载后都失效，而新生成正常工作。L03 表明真实卸载会 abort 未落定的 maintenance 等待、释放一个已请求取消但尚未落定的生命周期等待、并让已准入的在途 model 请求按 adapter abort 契约 settle；之后释放旧 gate 不投递任何东西。

L04 只卸载 Team 组装，保留基础 AgentLoop、Session store 与 preset registry 存活；同一普通非 Team Session 在卸载前后都做真实请求与真实工具 turn——其实际请求携带已装工具与用户正文、不含 Team 工具名，且两阶段都不组成 Team preset。

L05 用真实目标 notice 身份读原 ledger 与完整 JSONL 前缀（空 checkpoint、baseSeq 0、shipped inbox projection）。排队 notice 在卸载前确为 pending；clean 卸载后 projection 丢弃它、原 pending 已清，但 resume 会从仍未读的 ledger 重新推导出**新 notice**（新 id、绑定同一 ledger fact）。

该恢复只追加在卸载前的前缀之后：旧 insertion 只留作历史、不被重新插入，这是恢复未读 Team 证据，不是重放旧 insertion。旧进程真正接纳的 notice 被识别为 `user/message`（同 id、不重列 pending）并在 resume 时续存。

L06 破坏一个 Member 的 Session 产物；boot 存活，该 Member 未被激活。其 activation 诊断是 Host 从失败重导的当前运行状态，不是持久 ledger 操作；同一 Member 的真实 Team 未读事实在原 ledger 中保持未读——失败前后由该 ledger 重导的未读集合完全一致。

另一个 Member 继续工作、其 durable Session 完好；一个 Member 持有未落定生命周期等待不妨碍另一个 Member 完成真实工作，且该等待按 cancelled 释放、不按 fulfilled。

这些检查只证明公开生命周期 Interface 能表达的部分。L02 的 timer 与重验是替未来调度占位的可控探针，不是生产调度；硬崩溃后仍存活的 durable pending 是 N02 的保存屏障证据、复用而非重证。本例只执行 clean 卸载、未执行默认 `cancel`：从仍未读的 ledger 证据重导新 notice 属恢复未读 Team 证据，不是重放已取消的用户输入，生产 covered／read 抑制不在本门范围内（N09）。

## 控制回执回归
`packages/agent-team/tests/control-receipts.spec.ts` 固定控制回执契约的持久半边，`packages/agent-team/tests/control-receipt-lifecycle.spec.ts` 固定生命周期矩阵；`packages/tool-agent-team/tests/team-tools-render.spec.ts` 固定独立 listing 的呈现。控制回执记录「某 Member 在某控制事实的 operation 提交时，确实是该事实的合法本人」。它与业务变化写在同一次 operation 里、挂在该 operation 自己的 `inbox` delta 上，因此回执不可能落在它所描述的变化之后。

收件人只取事件时。推导只读该 operation 自己提交的字段，以及紧邻该 operation **之前**的投影——绝不取当前 active Claims、最新 accountable、事实的 `direct` 标记、Attention 或正文文本。transfer 先写新 accountable、再写旧 accountable，且旧 accountable **即使就是 actor** 也收到回执。close／accept／reopen 写事件时 accountable，加上该 operation 释放或完成的 Claim 的 owners。来源撤销——Project 归档、Workspace 离开、Member 归档或移除——写被释放 Claim 的 owners，以及其 open Task 交回 Human 的那些 Member。ownership 变更写本人 owner 身份发生变化的那一个 Member，以及它造成的每次转交。Human 永不收到回执：其 Activity 与 Inbox 合同不变。回执以其所属 Activity 为身份；本人没有自己的 Activity 时以该 operation 为身份，因此同一 operation 内重叠的角色合并为一条回执，而两个不同事实永不合并。

原 read 路径消费它们。`team_thread` read——Thread 或 Main stream——只清除本次**完整呈现**的事实身份对应的回执，因此停在某事实之前的 read 什么也不确认、别的 Member 的 read 不替任何人确认、同一 requestId 重试不写任何新东西。`controlCount` 计本人未读回执数。`totalUnreadCount` 是普通未读与回执事实的并集，已有 Activity marker 或 ordinary follow 只计一次。普通页只计来源仍可到达的回执。

可发现性是独立的有界 listing：`team_inbox` 加 `scope: controls`。它持有调用者自己的每一条回执——包括其已打不开的来源——并有独立 limit（1–100、默认 50）、独立全量 count、`hasMore`、sequence＋身份的继续入口，以及按当前访问权限（而非存储）推导的每行 `reachable`。`controlSourceWorkspace` 只匹配调用者自己的来源，可给 exact id 或至少 6 位 hex 唯一前缀；未知或歧义的参数一律拒绝，不当成空页返回。

strict replay 从操作前投影重导整套回执并精确比对，因此缺失、伪造、改指、跨来源、重复或带额外字段的回执在重开时被拒——把回执塞进规则存在之前就写下的 operation 同样被拒。rules version 3 在 `initialize` 自己的串行队列里 adoption，早于任何业务操作（含启动恢复）；旧段字节不动、不回填，并在写下它的版本下重放。

这些检查只证明公开 ledger 与工具能表达的部分。本人没有自己 Activity 的回执已被计数，但没有任何普通 read 能确认它：失权只保留普通 read 的安全拒绝，而确认路径本身是[窄读取控制回执](#窄读取控制回执)。suspend 不写回执，因为它不释放任何东西。本门不宣称任何通知、送达时机或 timer 行为。

## 窄读取控制回执
`packages/agent-team/tests/control-narrow-read.spec.ts` 补上控制回执留下的空缺：来源已打不开的回执没有任何普通 read 可以确认它，而 `team_thread` read 用 `activityRef` 或 `operationId` 代替 Thread／Main stream 地址来回答这一种情况。前者定位一个事件；后者定位本人同一次 operation 的完整原子事件组，按该 operation 自己的顺序，因此整组要么全确认、要么不确认。

`packages/tool-agent-team/tests/team-tools-render.spec.ts` 与 `reading-budget.spec.ts` 固定渲染形状与共享预算：预算即 32 * 1024 个字符，落在「预算减 64」的结果被接受，再多一个字符即被拒绝，且整组绝不为了装下而被切开。

认证是 exact live Agent → enabled Member 那一对，且先于任何来源 ref 解析，因此窄读取根本不解析 Workspace 参与：它要的正是读者可能已经失去的那个来源。未知 ref、别人的回执、读者在其中并不持有回执的来源，是同一种拒绝；换身份读出来也完全一样。

结果只带本人最小事件、来源地址与当前访问说明——没有来源讨论、没有附件、没有其他人的 history、没有内部路径、没有 write token，也没有恢复任何权限。

容量在 ledger 写任何东西之前决定：渲染在 ledger 队列里对着模型的读取容量与固定的 32,768 UTF-16 输出上限各走一遍，所以放不下的整组什么也不消费、继续未读，被拒绝的预览也不动普通 read 自己的权限拒绝。fixture 依次跑发现、读取、确认，然后是一个仍被拒绝的普通读和一个写入；重启一致性检查保证重开账本后答案不变。

这些检查只证明公开 ledger 与工具能表达的部分。窄读取确认的是记录、绝不是恢复权限：已消失的来源对任何其他用途都照样不可达，而本人没有自己 Activity 的回执只在这里可确认、别处不可。来源讨论从不因此进入视野，访问说明是取用时推导而非存储，所以访问的后续变化同时抵达这次读取与 listing 行。

## 交付前核对
- 改动没有偷偷加入 shipped DSH defaults。
- package README、manifest、导出和可见行为保持一致。
- Remote 变更已经重新生成，不存在手写 artifact。
- Client 改动有真实 composition 或 browser 证据，而不只有组件单测。
- 测试和 lint 命令实际执行过，汇报时只写真实结果。
- `git diff --check <base>..HEAD` 在交付区间上通过。
- Live preview、UI preview 与 browser replay 没有隐式模式切换；需要模型的检查明确选择 live 或 replay。
- 没有 API key、profile 凭据、临时 overlay、临时 Harness 测试或浏览器产物被提交。
