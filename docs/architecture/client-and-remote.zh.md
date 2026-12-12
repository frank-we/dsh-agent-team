# Typed Remote 与 Client 边界

[English](client-and-remote.md) | 中文

## Typed Remote
Remote methods 通过 Team service 的 `@Remote` annotations 声明。`scripts/generate-typert.mjs` 使用 Harness `WorkspaceAnalyzer` 和 `FaceModelEmitter`，在 `packages/agent-team/lib/` 下生成 Host 和 Client artifacts。

稳定流程如下：

```text
Host face declaration
        │ generate:typert
        ▼
Typert Host artifact + Remote client artifact
        │ ctx.remote.$mount(...)
        ▼
Client remote service
```

`InvocationDescriptor` 是 local reflection metadata，不是 wire message。Wire request 和 response fields 保持为显式 typed values。修改 Remote 时更新 declaration 和 tests。重新生成，然后运行 typecheck/build。不要手工编辑 artifact。

读取请求各自声明用途，不共用一种投影形状。只有当调用方要整个请求 scope 的 Task/Thread/Claim catalog（模型侧 `team_view` 渲染的 address book）时才传 `includeCatalog`。Client 的读取从不传它，只渲染自己请求的那一页。

## Remote failure vocabulary
生成的 Remote methods resolve 为 `RemoteResult`。`{ ok: true, value }` 携带业务结果，`{ ok: false, error }` 携带失败：稳定的 `code` 是判别字段，`details` 随 `code` 收窄，无需 cast。

- 业务拒绝（`unread_required`、`stale_revision`）保持 result union。它们是 Client 已经建模的正常控制流，不是 Remote error。它们也是版本 2 写入的全部拒绝词表：mention 与回复都直接送达，没有任何写入要求调用方再发一次。
- 模型目标提交沿用同一拆分，并自带封闭词表：`submitMemberModelTarget` 把所有业务拒绝（`unauthorized`、`binding-unresolved`、`host-not-ready`、`member-not-enabled`、`invalid-request`）放进自己的 `rejected` 结果变体，抛出的 branded error 只代表传输级失败——Client 用 code 渲染拒绝文案，绝不依赖 message。
- `submitMemberToolSelection` 返回 `accepted`、`unchanged`、`conflict` 或 `rejected`。拒绝原因是 `unauthorized`、`host-not-ready`、`member-unavailable`、`invalid-request`、`selection-expired`、`tool-unavailable` 和 `tool-conflict`；传输失败独立处理。Client 按原因映射本地化文案，不解析诊断文本。
- 需要 Client 独立分支的预期跨 Remote 失败以 `RemoteError` 抛出。owner 通过向 `RemoteErrorDetailsMap` merge 声明自己的 code。Team 把 codes merge 进两个 face 共同编译的公开 types 入口。Team 的第一个 code 是 `team/attachment-not-found`。attachment read 把已消失的 cache entry 与其他一切失败分开。
- Latest Threads 查询自带三个 code：`team/latest-snapshot-invalid`（外来的、过期的或损坏的 snapshot／cursor）、`team/latest-access-denied`（调用方已无访问资格）、`team/latest-project-unavailable`（Project 已归档或不再可读）。每个只携带被询问的 Project，Client 对各自给出独立的重载状态，而不是回落到 Main stream。
- Client 按 `code` 分支，绝不解析 message 文本。message 只是人类诊断，不是契约。未知 code 与未分类的 Host 异常以 `gateway/internal` 到达，因此每个分支都保留通用 fallback。attachment preview 把 not-found 结算为过期 chip。其它失败一律不缓存，下一次渲染重试 Host。

## Client plugin 和 slot composition
Team browser plugin 是 external Client plugin。Shipped Shell 继续拥有 outer layout。Team 增加一个 additive footer action，并动态 shadow 三个 seats：

```text
sidebar.panellist           additive Team row, order 20
main (key agent-team)       Team panel, priority -100
sidebar.workspaces          Team shadow, priority -100
main (key conversation)     Team shadow, priority -100
sidebar.settings            Team shadow, priority -100
```

Browser activation 顺序是：

```text
Client plugin apply
  → ctx.remote.$mount(agentTeamRemote)
  → ctx.inject(['remote.agentTeam'], ...)
  → register Team panel, rail row, and mode shadows
```

`dsh.client.inject` 描述 client module graph；它不保证 apply order、service readiness 或 slot declaration order。如果 declaration 可能稍后出现，使用 `ctx.slots.inject()`。registration 跟随 declaration lifetime，并随 owning fiber disposal。

panel row 与 Team mode 是同一件事：这一行是 shell 自己的 rail button，选中它即进入 mode，另一个 panel 拿走中栏即离开 mode。selection 为 null 时 Team 不介入：嵌入的 Member Session 视图会清空 panel 来独占中栏，mode 必须活过这一段。离开 mode 则由 mode 自己的 foot row 清空 panel。恢复的 mode 会重新选中自己的 panel，除非挂载时已有 panel 被选中：那时那个 panel 保留中栏，mode 主动让位。

Slot parent 的 `children` declaration 同时是 render site 和 render authority。两个存活的 parent entries 不能声明同一个 child slot。特别是 Team 的 `sidebar.workspaces` shadow 不得重新声明 shipped `sidebar.workspaces.directoryFlow`。即使 Team entry priority 更高，Harness SlotCore 也会拒绝这个 duplicate。不要复制 private WorkspaceBrowser、ConversationRoot、Shell 或 private CSS 来规避它。

Team feature 需要现有 Harness capability 时，使用 public service 或 package export。对于 directory selection，先检查 `ctx.workspaces.pickDirectory()` 和 `host.pickDirectory` path，再考虑 Team-specific picker。如果 public contract 无法表达目标 composition，就记录这个 limitation。选择 Team-owned plugin 或新设计。不要静默依赖 private implementation details。

## Client data 和 presentation boundary
`packages/client-agent-team/src/client/` 下的 components 不接触 `ctx`、operation ledger 或 Host classes。Data 与 callbacks 通过 Client slot contract 进入，包括 owner props、runtime props、declared store 或 inject face。Presentation layer 只消费 Host projections 和本地 navigation state。它不自行发明 durable facts。

UI work 的边界如下：

- Project composer 默认创建 taskless Thread。它提供默认关闭的「作为任务」控件，以原子创建 Task。 taskless Thread 保留 normal read/reply/inbox behavior。promotion 之前隐藏 Task status、Claims 和 Task-resolution controls。 Promotion 是 durable、non-optimistic 的 Host mutation。成功后 Client 重新读取 Thread 和 supplemental projections。它不在本地合成 Task。

  Human Client 消费 Host 的 Inbox 投影，但绝不维护并行 Inbox authority。投影有两片。第一片是「收件箱 / Inbox」队列：合并各 Workspace 的徽标与页，覆盖读者的整片未读。mention 只在其中计数，绝不是准入条件。第二片是该读者写过 Message 的「最近活跃」段。回复过的 Thread 无论是否 follow 都算他的。按最新活跃降序，Host 侧每个 Workspace 上限 10，合并到页面上最多 5 条。第二片永不进入 agent 的 Inbox。打开页不确认任何内容。

  Thread reads 使用 Host projections（`readThread`、`threadHistory`）和 Host mutations（replies、promotion、Task actions）。 当前 Thread UI 不提供 Attention controls 或 observations。这些 controls 的 Host Remote methods 留给后续自有 UI。 Browser 会持久化四样东西。Team navigation mode、Workspace selection、最近选中的 Project 或 Thread，还有 Inbox 页位置。回到 Team 时恢复位置。unread 或 Attention 不持久化。

  Latest Threads tab 经生成的 Remote 合同消费两个只读查询（`projectLatestThreads`、`projectLatestThreadsState`），只保留 presentation state：每个 snapshot 一个查询代际，每次分页与 state 复核各一个 request epoch，行、token、排序在任何地方都不留 durable 副本。token 与 cursor 只按签发原样回传——不解析、不持久化、不带进 reply 或 claim。

  刷新成功整体换掉 snapshot 并回首屏；被取代代际的迟到响应丢弃而不合并，一般的 Project invalidation 只触发一次 state 复核（提示计数与卡片 metadata 更新，列表与滚动不动），Host 报告已不可见的内容只凭 Host 的结论移除。

  Agent Inbox 仍由 Host 持有，并通过 `team_inbox` 提供。
- Member 工具编辑器通过生成的 Remote 直接调用 `memberToolOptions` 和 `submitMemberToolSelection`，不进入 query 缓存：选择 token 属于当前 Host 实例。Workspace 变更通知触发重读；token 与再确认意图只留在对话框草稿，不进浏览器持久存储。授权见 [Host authority](host-authority.zh.md#member-capabilities-与-skills)，交互见[组件合同](../frontend-design/components.zh.md#member-工具编辑器)。

  私有记忆树是一次生成 Remote 读（`memberMemory`），客户端只保留展示态：折叠／展开与最近一次快照。它不进 query 缓存、不留行副本、**也从不拼文件系统路径**——client 侧既没有 `privateMemoryPath`、也没有宿主 home 的任何片段（两条 grep 必须为 0），因为 Host 只答相对成员根的路径。
- Agent 创建对话框的初始配置有两个来源，选择本身是表单自己的状态：手工表单保留原有请求、model route 预检与重试身份，
  选择共享 Profile revision 则提交 `addMemberFromProfile`，只带身份、Projects 与 revision id。正因为只有这一个来源，
  第二种模式下手工 model 控件是**语义 disabled**（不是隐藏）；也只有共享 Profile 进列表——别的成员的个人 Profile 是配置，不是模板。
  Host 用不了的 revision 以业务拒绝返回，因此对话框说明「没有创建成员」、保留草稿，并等 roster 读取回答，而不是用返回值直接画行。
  这些对话框里所有单选字段——创建来源、共享 Profile、revision，以及编辑器的 model 与 effort——都是同一个本地 presentation 组件，
  由公共 `Menu` 组合而成：trigger 沿用既有 select 样式，portal 列表就是共享卡片，所以菜单在哪里打开、移动、回焦都是同一套行为。
  该组件只拥有自己的 open/close 状态；Profile 读取、请求与 durable facts 都留在原处。
- 指定 Workspace 的 roster 读取为每个 Member 带上该地址的 `execution`；全局目录读取不带它，保留 Member 的 origin aggregate。Client 只在一个共享 view helper 里合成两者，Agent 行与引用 chip 共用：Member 自身 lifecycle state 决定身份与全局动作，该地址的投影决定状态点、失败行与它的 Session 能否打开——**任何在具名 Workspace 下绘制 Member 的面（含提及菜单「在线优先」）都读同一个 view、不读 aggregate；目录面无地址，保留 aggregate 是有意的**，而指向另一个 Workspace 的投影按「本址没有答案」处理，不回退到 aggregate。因此打开与恢复发送正在绘制的 Workspace，换代只在 seat 所属地址自报 active 后跟随一次。
- Member 编辑区的 Profile 段与 Profile 设置页共用同一个本址表达模块：它并列给出所选 revision、该址应用记录自己声明的 revision、每个上报字段的名字与状态，以及至多一句关于目标的话。那句话只读应用记录——记录为 applied 且 revision 就是所选目标时说明「本现场已应用目标版本」；failed，或 pending 且已上报字段时说明「目标已保存，但本现场未完全应用」，而没保存过任何东西的 legacy-synthesis 读数只说中性的「本现场未完全应用」；pending 且一个字段都没上报时按未上报处理，不判失败。字段之和不能替代记录里的 revision，指向旧 revision 的记录就写那个旧 revision。相邻记录各自只说自己：roster chip 只说本址能力记录已更新/待更新，可选工具行只说已保存的选择，都不读成整个 Profile 已生效。 该段还读取该成员参与的 Workspace，逐址一行写各址自己的应用记录与 revision：读取失败的行只记该行读取失败，不写成 pending/failed 应用；某址读失败也不连累其余各址照常收集；只有某行已知未到所选目标时才说部分现场未应用；任何一句都不说整个 Profile 已在所有现场生效。
- 同一个编辑区还单独短命读取一个成员的个人 Profile：profile id 为 `profile:${memberId}`，revision 是其 head 指向的那条；答复若指向另一个 profile、另一个成员，或 head 并未指向该 revision，就是这次读取的失败，而不是从别处借来的一行。个人提交带上 captured 的个人 head 版本与 Host 记在那条 revision 上的来源 revision；accepted 答复采用 Host 的 revision 并重读 desired 行与该址应用态，因此编辑区不会把一次保存呈现成已应用。origin 为历史个人来源、或记录的差异超出 persona 时，说明此处不可编辑，而不是带着被丢掉的字段保存。
- Sidebar row order（Projects/Agents）是每个 browser 的 Human presentation preference，保存在 `localStorage`。加载时折叠到 Remote default order 上。保留的 refs 保持顺序，移除的 refs 丢弃，新的 refs 追加。它从不成为 ledger fact。Whole-row native drag 复用 Harness list interaction model。它是 Team-owned rows 唯一的重排控件。
- 嵌入的 Team Member Session 使用未修改的 shipped composer。Team 不注册任何成员会话的 composer 表面。它不接管 seat，没有 trigger sources，没有 dock 提示条。rc.1 把 trigger-menu overlay 移进了 `conversation.composer.bar` 的 children。接管者会一并继承渲染义务，并使 overlay 悬空。Team 自有的命令/成员引用入口相对 shipped 词汇表不再有不可替代的价值，因此一并移除。普通会话与 Member Session 共享同一 composer 与词汇表。
- 有对应能力时复用 public Harness primitives 和 `--dsw-*` theme tokens。
- CSS 保持在 CSS Modules 中；不要 import private Harness CSS。
- Runtime presence 必须与 Claim 和 Task state 分离。
- Task resolution controls 会修改 Task 和 Claim。Closed Task 对 replies 和 new Attention 是 terminal。reopen 会恢复 open Task，但不会恢复此前的 Attention。
- Message、Activity、Claim 和 Task 的 presentation 要保持区分且用户可读。不要暴露 opaque refs 或 internal enums。
- Durable mutations 不做 optimistic update。失败时保留 input，并渲染下一份 Host projection。
- 保持 Team mode enter/leave、refresh recovery、slot restoration 和 narrow layout behavior。

UI redesign 已完成。需要理解当时的取舍时，查 [`.scratch/archive/2026-08/ui-redesign/`](../../.scratch/archive/2026-08/ui-redesign/)。它是历史设计背景，不是当前实现权威。UI 改动的当前验收规则见 [`development/README.zh.md`](../development/README.zh.md)。
