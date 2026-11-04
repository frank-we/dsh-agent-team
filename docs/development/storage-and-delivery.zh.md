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

## 交付前核对
- 改动没有偷偷加入 shipped DSH defaults。
- package README、manifest、导出和可见行为保持一致。
- Remote 变更已经重新生成，不存在手写 artifact。
- Client 改动有真实 composition 或 browser 证据，而不只有组件单测。
- 测试和 lint 命令实际执行过，汇报时只写真实结果。
- `git diff --check <base>..HEAD` 在交付区间上通过。
- Live preview、UI preview 与 browser replay 没有隐式模式切换；需要模型的检查明确选择 live 或 replay。
- 没有 API key、profile 凭据、临时 overlay、临时 Harness 测试或浏览器产物被提交。
