# @contexera/dsh-agent-team

[English](README.md) | 中文

一个 dshHome 内唯一 Agent Team 的 Host capability。`ctx.agentTeam` 拥有 append-only operation ledger、重建当前协作 projection，并作为同一 capability 内 Member Agent 的 lifecycle owner。Thread Attention 和 Member Inbox 是 Host 的持久 projection。未读状态变化时，本包通过 Agent 的公开安全边界 API 发送一次有界、合并的 context 通知；不会中断正在执行的请求，也不运行 Session delivery worker。[Agent Team 架构 Agent Note](../../.scratch/archive/2026-08/m1/design/agent-notes/2026-08-15-agent-team-operation-ledger.md)记录持久化和包拓扑决策。

## Service 约定

Service 自己持有 SQLite-backed DomainFacility，并使用 `ctx.workspaceRegistry`、`ctx.agents`、`ctx.agentDefaultModel`、`ctx.agentPresets`、`ctx.tools`、`ctx.tokenMeter`、`ctx.sessionProjections` 和 `ctx.sessionPersistence`，并在 Cordis 发布 `ctx.agentTeam` 前打开带版本的 `agent_team` Domain。首次启动为稳定 Human Member 追加一条 `team/initialized` operation；后续启动重放同一 operation，不追加新记录。

`status()` 返回当前持久 sequence、operation 数量、project 数量、Agent Member 数量和 Human Member ref。它不发起模型请求，也不写 storage。`validateLedger()` 对照持久 operation table 检查包内 projection。invariant companion 在挂载时完整重导该表——重放不通过的账本会让启动失败——但当这期间没有任何提交落地时，它会复用账本构造期已经跑过的那次记录级重放：该复用只能用一次，并受三项同一性检查把关（记录条数、末条 sequence、末条 operation id），而这三项只有 operations 表的唯一写者——账本的 commit 路径——能改变。期间任何一次提交、以及此后的每次校验，都会重新重放持久记录。此后每批提交只跑一次，且安排在这次提交调用返回**之后**执行，所以打开 Thread 不会等待 O(账本) 的重放。漂移由这次延后重放记录日志，并在随后每次提交上重新抛出，直到某次重放干净为止。

每条 operation record 包含正数全局 sequence、唯一 operation/request id、actor snapshot 和前一条 operation id。重放拒绝无效字段、table key/id 不一致、sequence 缺口、previous link 断裂、重复 id 和非法状态转换。相同 request id 和 payload 的重试返回原 receipt；同 request id 携带变化后的 payload 会被拒绝。

`executionTransitionOf` 是供已迁移消费者使用的、Binding 作用域的读取 Interface：退位的 Session、目标 Session，以及恢复时要重放的输入 cutoff。没有 active Binding 时返回 `undefined`；存在新式 recycle 时要求其 Session 与 generation 同时匹配；否则只在 origin Workspace、只在首次 adopt 之下、且记录自己陈述的 target 正是 Binding 所持 Session 时，才恢复已存的 `renewed`／`rolled-over`／`recycled` 记录。transition 索引保存的就是记录陈述的 target，因此该答案不从 Member 行推导；Host 自身的激活、恢复与 carried input 路径读的就是这个 Interface 而不是 Member 行，所以不记录 transition 的普通替换不会给激活任何步骤、也不会从更旧的索引条目里造出 parent 或 cutoff，而 retire 或之后再替换会让已退役的步骤失效、不复借到后来的世代。`previousSessionForMember` 与 `lastTransitionForMember` 对其他读方保留各自已记录的形状。 通知投递、恢复证据读取与 flush 确认已改经同一条内部 Binding 读取：Member 必须 enabled、其 origin Binding 必须在真实 Session 上 active，且两个 await helper 都要求等待前捕获的那份 Binding 在等待后保持不变——Member 兼容的 Session 字段不再决定某个 exact Agent 能否被通知、读取或确认。live 恢复旅程与自动 wake 只解析一次同一个 owner——操作员恢复在 Member 的 lifecycle callback 内解析，自动恢复在原 wake 执行时解析——并让它贯穿 stored-prefix 读取、flush、flush 后的新读取、coverage 应用与最终 continuation，每次 await 之后都复核；owner 一旦移动，本轮即结束：不应用 coverage、不发指令也不发 notice，也绝不另找一个后来的 handle 来承接这个意图。 这两条选择规则——该 transition 与未采用 origin 的 bootstrap 意图——实现在 `src/binding/execution-history-reads.ts`，由普通 readonly 领域事实与记录作答；ledger 仍拥有它交出的全部事实，两个公共读取只是薄委托。

`originBootstrapIntentOf` 读的是同一条边界的另一侧——origin Workspace 上一条 Binding 都还没有的 Member。它把创建记录解释为 `initial-member`，否则把最新的一条 `renewed`／`rolled-over`／`recycled` 记录解释为 `legacy-transition`，携带该记录自己的 previous Session、target 与 cutoff。未知 Member、非 enabled 的 Member、以及 origin Workspace 已有 Binding（不论 state 与 generation）的 Member 一律返回 `undefined`；读取取记录 operation 本身，不取 Member 行或当前调用栈，也不追加任何记录。该意图不是运行资格：adopt 与激活仍是 Host 效果，读不到 Binding 不能当成让 Member 跑起来的理由。

有一类记录存的是「进度」，而不是它当场报告的那份投影。`team/thread-read` receipt 只携带 Workspace、Member、Thread ref、可选 Task ref、read watermark 与 Inbox delta；Thread、其 facts、anchor、读者的 Attention 与读完后剩余的未读计数，都在每次重放时从 projection 重新派生，因此重放一条读不再需要克隆一份假设投影、也不再重新数未读。这个形态之前写入的记录会把整份画面连同 delta 一起冻结：同一个 strict union 同时接受两形，旧记录以自身完整派生作为 expected 值，加载时就地 normalize 与校验，绝不改写任何已存储字节。两形都不符的记录——receipt 里多带画面字段、旧记录缺了所属 Task 或缺了一条 fact——会让整个 domain 打不开，而不是被猜测。对一次已提交读的相同重试返回原 receipt，画面取自当前 projection，从不返回冻结的旧画面。

一个 Member 只有一个持久模型目标。`memberModelTarget` 投影已接受的目标（`null` 表示沿 Host 默认继承）、其单调递增版本、派生到该 Member 当前 Session 绑定上的回显，以及目标的应用状态。`submitMemberModelTarget` 是编辑入口与所有被委托的旧入口共同落到的 Human 专属提交面：它追加一条携带目标、递增后版本与 receipt 的 operation，重试以该 receipt 重放。requestId 身份核验先于版本栅栏——同意图返回原 receipt，同 id 异意图以 conflict 回答当前目标——而失准的版本栅栏绝不覆盖后到的目标。`addMemberFromProfile` 携带的模型是创建时覆盖：只在 Member 从未有过显式模型目标时决定模型，之后任何改选版本都保留该目标说的值。业务拒绝走封闭的 `rejected` 结果变体（`unauthorized`／`binding-unresolved`／`host-not-ready`／`member-not-enabled`／`invalid-request`）；branded error 只承载传输级失败。回显与应用都是派生的、从不存储，保存不发模型请求：`applied` 由真正跑过的那次普通请求证明——ledger 的 route 准入关联记录它的结算、turn/step 与当时生效的 request header，因此重启后这条事实被重新导出，而一次被取消请求留下的 header 证明不了任何事。回显、应用与 `lastActual` 属于一个执行地址——Member 与 Workspace 的那一对，而不是属于 Member：已接受目标与其版本仍为 Member 级共享，而这三项从该地址自己持有的活 Agent 派生（`src/execution-models.ts`），因此 Member 参与但未在其中执行的 Workspace 读到 `pending`、`pending` 与 `null`，不借用另一地址的成功；route 历史也只由记录了该 prepared operation 的地址读回。安全 route 准入把活动请求迁到已接受目标上：每条普通 normal 记录自己的 attempt；route 实变先经获准候选做整体计量后的迁移；只有真实压缩的 marker pair 在 Session 上被核过、且有真实 listener 加入 barrier 之后才提交迁移；结果无法证明的准入会停掉该 Session 的新 normal 并保留其输入（`paused`，迁移进行中为 `preparing`）。 这些准入依赖的交易证明放在 `src/route-migration-proof.ts`：`transactionSourceOf`、`migrationTransactionOf` 与 `committedMigrationProven` 只从一次已存读取与一份 attempt 视图作答，没有自己的 Context、Host、ledger 或缓存；route 准入仍保有读取、租约与应用结果。Session 模型入口通过同一条 origin Binding 判定一次提交：活 Agent 正好持有该 Session、Member 处于 enabled、其 Binding 在该 Session 上 active 时才委托给 Member 目标；Binding 以其它任何 state 记录了该 Session、或只有 Member 兼容的 Session 字段仍指向该 Session 时一律拒绝，不执行原方法。

`addMember`、`checkpointSpawn` 与 `addMemberFromProfile` 是三个创建入口。前两者按显式字段创建；`addMemberFromProfile` 选定一条共享 Profile revision，追加单条 `team/member-added` operation，同时携带该 Member、属于它的个人 Profile revision 拷贝与其 Desired——拷贝深度冻结，provenance 记为 `member-local{sourceRevisionId, diff:{}}`，而 Member 的 preset 与由 revision 派生的 capabilities/tools/skills 投影都来自该 revision；模型优先取请求里带的可选 `model`（Human 在创建对话框里选的），缺省时才用 revision 自己的；Human 之后显式设定的模型目标又高于两者，并在后续改选版本时保持不变。revision 不存在、是个人 revision、或 preset 不可用时由业务 union 明确拒绝（`revision-unavailable`／`preset-unavailable`）且不写任何事实；旧入口与不带该可选载荷的旧记录保持原行为。

## 持久化与生命周期

`storage-domain` 在持久读取处校验每条 record，并拒绝被其他版本标记的 backend unit。Team 只在 `KvTable.put()` 完成后更新 projection。其 Fiber 持有 Domain handle；dispose 通过 Cordis 移除拒绝新的 Service 调用，排空已接受的 Domain write，并在名称可重新打开前关闭 backend unit。

创建 Member 时，先提交稳定的 Member/session/Workspace/preset/private-memory 身份，再执行 unpublished Agent setup。创建 Workspace 记录为 Member 的创建地；更多 Workspace 通过参与操作（`team/member-workspace-joined`/`team/member-workspace-left`）加入与退出——加入即获得协作能力，不移动 Session。Setup 挂载指定 preset，并在发布前检查带 marker 的 `team_message` 和全部九个 Team tools。失败只把该 Member 标为 unavailable。Suspend 等待所属 `AgentHandle` 完全停止；resume 和 Host remount 恢复同一个持久 session。

归档（archival）是介于 suspend 与 remove 之间的可逆第三态，Member 与 Project 通用。`archiveMember` 提交 `team/member-archived`，dispose 活跃 session（私有记忆与 Session log 留在磁盘），把 Session 从分组面归档，并释放该 Member 的活跃 Claim（公开 `claims_released` Activity + Attention/marker 清理）。`archiveProject` 提交 `team/project-archived`，对该项目全部 Threads 上所有 owner 做同样的释放。两种归档都保留 Memberships——是隐藏而非离开。归档实体在所有 Team API 面上"默认不存在"：投影、ref 解析（其 Task ref 不再解析，消息正文渲染为纯文本）、按 ref 的读取（`readThread`/`threadHistory`/`threadObservations`/`listClaims` 以明确的 archived 错误拒绝）——而事实在 ledger 中完整保留，供重放与未来恢复；这条边界正是归档与 remove 的分界。从归档态 remove 仍可用（数据卫生路径）；本轮有意不提供恢复入口（对齐 dsh session 归档现状）。

Member 可携带持久能力意图（`capabilities.tools.allow`、`capabilities.skills.allow`）。它随全部 lifecycle operation 原样流转，Host restart 后原样重放，commit 时不做已知名校验（Harness 升级不会破坏旧 ledger）；与已知名的偏差在 activation 时派生为不持久化的 `capabilityWarnings`。`tools.allow` 是有意的接口预留：当前没有 UI 写入路径。编辑语义与 `model` 一致，都是局部更新：字段缺省即保持已存储的值，显式传 `null` 才清除。不管理 capabilities 的调用方可以直接省略该字段。

新增工具由 owner Peer 明确授予，独立于基线 capabilities 存储。已保存的可选工具按 Member 的实际执行 owner（工作的 Agent＋它运行的 active origin Binding）生效，不看 durable 的兼容 Session 字段；捕获的 owner 若换代或消失，任务结束而不是接管后继。Host 目录、窄版本提交、准确定义执行包装、重新确认与应用状态见 [Host authority](../../docs/architecture/host-authority.zh.md#member-capabilities-与-skills)。保存不唤醒 Member，不改变普通 Session 或原插件。

pre-unified Member 默认限制为使用 preset 工具与 `working_directory`，未配置 `tools.allow` 时也生效；旧 allow-list 只缩减 adoption 前的 baseline。创建会把 `team-member` preset 的可管理 rows 写入 unified selection，但只保留该 preset 的 declared defaults——创建请求显式给出 `capabilities.tools.allow` 时仍以它为准。启动 adoption 写入每个 exact、可管理的 preset row，因为它要保住已保存的选择，不能重新默认。此后只有 unified grants 能授权可撤的 preset／optional rows，九个 Team tools 与 `working_directory` 仍属固定 policy；清除 grant 会在同一 Session 的 turn boundary 移除真实 wrapper。旧账范围外的名字产生 warning。后来插件添加的工具会从请求中滤除，调用也会被拒绝；同名替换会使请求组装失败。其他插件的提示仍然可见，不会因此阻止对话。检查与限制见 [Tools and preset](../../docs/architecture/tools-and-preset.zh.md)。后续 lifecycle 操作在编辑之后排队。激活失败只使该 Member 不可用。

Skills 是 Member 私有的：preset 不带共享 skill-filesystem row，Host 为每个 Member 注册一个 provider，只扫插件内置的只读 core skills（`packages/agent-team/core-skills/`——`member-skill-manager` meta skill，全部 skill 写作/安装/credentials 引导都在它里面）加该 Member 可写的私有 `skills/` 目录（排除默认 roots）。安装就是往自己目录写——目录形态 `skills/<name>/SKILL.md` + 可选 references/scripts，或平铺 `.md`——有意不提供上传 Remote。persona 只陈述私有空间物理事实，meta skill 的 description 负责"涉及 skill 管理工作时先读我"。`skills.allow` 通过已挂载 provider 上同一 turn 边界换装的 live selection swap 过滤 catalog；自装后的发现由 filesystem watcher 驱动。

每个 Team 管理的 session 都会持久写入 `danger-full-access`。Session cwd 仍是 Workspace 路径，私有记忆位于 `$DSH_HOME/agent-team/members/<memberId>/`。没有标题的 Member session 会通过 session-title service 以 handle 命名，普通 Session 列表因此直接显示 Member 身份；显式重命名或任何既有标题始终优先。隔离的 `team-member` preset 还提供 coding 工具、面向模型的 Web 搜索、Workspace instruction discovery 和 Team protocol guidance。共享的 Web service 与 provider 仍由 Host 持有；preset 只挂载面向模型的 Web tool。小写 `memory.md` 是有界的 16 KiB 参考索引，其正文声明替代此前所有副本：背景缺失与每次外界编辑都补发当前完整索引作为替代基线，Member 自己写的编辑不追加（内容已在它自己的工具调用里），无法归因的变化只追加一条固定问句而不做猜测。身份、ownership 与 Workspace 参与分别更新；恢复规则见 [Member 上下文注入](../../docs/team-collaboration/memory-and-context.zh.md#member-上下文注入)。`notes/` 只通过 filesystem tools 按需读取。超预算索引只产生维护警告，不静默截断。普通 session 和 fork 不获得 Team 身份或私有记忆上下文。Host 启动时会为每个 enabled Member 准备其私有记忆，并对 `inactive` Member 归档其 Session 后删除其私有记忆；重放 ledger 不引用的目录一律不清理，被丢弃 ledger 的遗留物留在磁盘上交给操作者处置。这项删除与 activation 时对旧式 colon 目录的迁移都只作用于当前进程自己的 `$DSH_HOME/agent-team/members/` 之内的路径：记录里指向另一个 DSH home（隔离测试 home、第二个实例）的路径会被拒绝并告警，既不改名也不删除——对它动手等于把 Member 的真实私有记忆搬出它自己的 home。

把 Member 加入 Project 只授予之后的 read/send/claim authority，不向 Member session 注入历史 Message。Thread 由 `startThread` 创建，Main stream 消息从不创建 Thread：启动的 Thread 是 discussion，`kind: 'task'` 时才同时带上 Task；Human 可之后 promotion taskless Thread，原子附加 Task overlay 与结构化 `promote` Task activity。创建 Thread、创建 Claim 或显式 follow 会开始 Thread Attention——mention 与回复都不开始：它们只投递一个 direct marker，不动 Attention。普通未读从 Attention 派生，structured mention 形成持久 direct marker；终止 Task 的状态变化会为受影响关注者保留稀疏 Activity marker，即使 Attention 已结束仍可读取。`team_inbox` 和 Thread read 是 Host projection，不是 Session inbox 内容。Member 自己的控制回执——「它在某控制事实提交的那一刻确实是该事实的合法本人」的最小持久记录——写在提交该变化的同一次 operation 的 Inbox delta 里，账本重开时被精确重导，并由 `team_inbox` 的 `scope: controls` 单独列出。来源已打不开的回执只能由窄 `team/control-read` 确认：该 read 以 `activityRef`（单个事件）或 `operationId`（该 Member 同一次 operation 的完整原子事件组，按原始顺序）为地址，先认证 exact live Agent → enabled Member 那一对、不解析任何 Workspace 参与，只回本人的最小事件、来源地址与当前访问说明，整组渲染在模型读取容量与固定输出上限都装不下时什么也不消费，也绝不恢复它报告为已失去的权限。Direct mention context 包含消息正文和来源，Task/Claim 变化（含 promotion）包含完整、不可变的事件，普通未读提供无正文的 Thread-first 路由。提示会合并，忽略提示不会形成循环，resume/runtime error recovery 会从持久未读状态重新判断是否提示。对于可恢复的服务错误，Host 会在连续 `agent/error` occurrence 的前两次后唤醒 Member；第 3 次错误则交给 operator，只有 clean turn 才会重置这段连续错误。

Member reply 必须携带准确的当前 Thread revision，并在一个 operation 内更新 Message 和 Thread facts。`threadRef` 是协作主身份；Host 也能将 `taskRef` 解析到对应的 taskful Thread，而 Task/Claim 操作仍以 Task ref 为准。各工具 action 的地址要求见[工具契约](../../docs/team-collaboration/tools.zh.md)。[Mutation fences](../../docs/team-collaboration/boundaries.zh.md#mutation-fences) 定义未读与 revision 检查：Team 通知或工具结果中完整、身份准确的 Thread Message 与 Activity 可满足上下文条件，但不确认未读。Main stream post 没有令牌，也遵循同样的上下文规则。DM 不能提供 Thread 凭据。完整拒绝可支持重新考虑，部分结果仍须读取。Closed Task 拒绝 reply 和新的 Attention；reopen 恢复 Task，但不恢复之前的 Attention。taskless Thread 仍支持 reply、follow、mention、Inbox、read 和 history，但没有 Claim 或 Task resolution path。规则版本 2 下，mention 只投递一个 direct marker 且绝不开始 Attention；回复以同样方式把父消息作者并入收件人集合。每个可寻址的收件人都会送达——包括该 Thread 从未承载过的 Member——且不因此开始任何 Attention；没有邀请环节，也没有未送达的残余需要报告。mention 在 Message 正文里以 `@Handle` 撰写，由 Host 按 Project 的可寻址名字解析；正文是唯一的送达依据，请求不携带收件人列表。Message fact 携带解析后的 refs，Client 只为这些 Member 渲染 mention chip。claim/done/release 和 Task change 是有序的 host-authored Activity。Active Claim 只排斥相同的 normalized Direction；不同 Direction 可以并行。Task status 从 Claims 派生，Human accept/close 是覆盖事实。Close 原子释放 active Claims 并清除 Thread Attention。Member remove 原子标记 inactive、释放 owned active Claims、清除该成员的 Attention 和 direct markers，再归档 session。Message 与 Activity facts 共用一个有界 sequence cursor。

`changes({ scope? }, signal?)` 通过流式 Remote 返回 `AsyncIterable<{ version: number }>`。先发送当前基线，之后发送匹配的 workspace/project/thread/presence/tool-catalog 通知；省略 scope 时观察共享投影，不包含 presence 或 tool-catalog。消费者暂停期间只保留最新待发送版本；取消或 Host 释放时关闭流。Client 必须在每次基线到达时重读投影，即使重启后的版本相同或更低。scope、版本和恢复语义见[架构文档](../../docs/architecture/host-authority.zh.md)。Thread read 只改变私有已读状态，不唤醒任何 scope；没有未读或 marker 可消费时不追加 operation。提交后只为受影响的 Members 重算 Inbox hints。

Agent 的 Thread 与 Main stream read 根据当前 Session 可见性恢复缺失的背景原文，明确省略已可见 Message 正文与完整 Activity 事件，并只确认工具能在输出上限内渲染的前缀；Thread read receipt 记录这个界限，旧 receipt 仍按缺省 batch 解释。超长正文按有序分段返回，重复同一请求从缺失段继续。Human read、Remote 参数与持久 receipt 的解释其余不变；呈现规则见[读取契约](../../docs/team-collaboration/tools.zh.md#team_thread)。

通知材料在一次投递内复用；较大的受影响集合通过按 Member 保序的队列派发。[Host authority](../../docs/architecture/host-authority.zh.md#lifecycle-与通知) 定义顺序、失败和关闭行为；[Team 性能评测](../../docs/development/team-performance.zh.md) 提供显式开启的测量与语义探针。

M1 支持单个 Host writer。Ledger 永久保留，不提供 snapshot 或 compaction。

## Composition

Bundle 使用 Host 已有的 singleton provider，不重复挂载 `agents`、默认模型选择、`tools`、`fs`、`sandboxPolicy`、Session store/persistence、或 Workspace registry 的替代实现。私有 SQLite DomainFacility 不替换 Host 的全局 storage service，因此开关 bundle 不会重建无关的 storage consumers。Host services 只挂载一次，再挂载本 Service 及 invariant companion。Team Web Client 是唯一的 Human 控制面。

`team-member` preset 自带内置 `todo_write` 作为 preset row：它始终可见、可选，不再经由 Host 发布的 source row——它不在 preset 的 declared defaults 之内，新 Member 在选中该工具之前不持有它，撤销时在 turn boundary 移除 wrapper。对任何 Host 发布的 row，generation 由 pool 维护为 current，因此一次失败仍保留先前一代，之后的目录读取会重试。

Team-enabled preset 在自身 Agent scope 注册九个工具，并用 `markAgentTeamPreset()` 标记 `team_message` definition。Preset row 应在执行时读取 `ctx.agentTeam`，不能声明静态 inject：Host 在自身激活期间恢复 Member 时就会挂载成员 preset，声明依赖 `agentTeam` 的 row 无法激活，会让每次启动恢复失败。Scoped tool 重名会在 unpublished setup 阶段失败，只使对应 Member unavailable。Host service provider 重复则仍是 composition error，应删除重复行，不做叠加。

Member 上下文只有两个机制，且没有模型工具。preset 的 `member-compaction-engine` 把摘要与持久化缩减交给 Harness，Team 则在每次请求前控制输入和输出预算；这些数值归 [`../../docs/team-collaboration/memory-and-context.zh.md`](../../docs/team-collaboration/memory-and-context.zh.md)。换代是唤醒边界上 Host 的决定：`team-context-management.ts` 等真正 idle、复查 owned-jobs guard、以 Host actor 提交幂等的 `team/member-binding-recycled` operation（origin Execution Binding 的现行写入方）、退役旧 Session（dispose 并归档，绝不删除）、再激活一代新的、lineage parent 指向被替换的那一代。若这次激活失败，一条修复边——仅由 recycle 提交调度，绝不并入通用的 affected-Member 派生——无需重启、无需第二个事件即可补完已记录的 transition：它等换代 settle、排进既有 lifecycle 队列、位于已提交操作之后，把 durable Binding 与事件描述的那一份逐字段复核，然后恰好重试一次。持续失败保持如实上报并保留 activation diagnostic，不进入循环。身份、模型、私有记忆、skills、Claims 和 Attention 全部保留，进程内状态在崩溃后可从 durable log 重建。没有任何 Remote 写入口会 renew、rollover 或重置 Member 的上下文。

## Model Experience

### Host collaboration state

#### What the model sees

启用的 Member 在持久未读工作出现后，可能收到一次有界、合并的 context 通知。未读材料分成 timely lane——Member 自己的 mention、linked reply、责任 Activity、live control receipt 与有效 reminder——与 ordinary lane 两类，各自独立规划、记录 covered 并计算尝试；timely 投递会撤回该 Member 自己仍在排队的 ordinary 通知，恢复阶段检查失败会停止该 Member 的自动重试，直到重验成功；重启会从可信 Session 前缀重新推导 lane coverage。Structured direct mention 包含消息正文和来源；Task/Claim Activity 包含完整、不可变的事件；普通未读只包含 Thread-first 路由与数量，存在时附带 Task overlay。ordinary lane 是有界的：turn 运行期间，commit 只武装批次，在 Member 自己 turn 结束后投递——每个 completed turn 至多一批，期间无任何东西入 Inbox。两个时长都是 `ordinaryDelivery` Config group 的 volatile 字段。常见路径可以直接调用 `team_thread.read`；只有需要跨 Thread 分流时才调用 `team_inbox`。Direct 信号排在普通计数之前；通知的形态、排序和预算见 [`../../docs/team-collaboration/attention-and-messaging.zh.md`](../../docs/team-collaboration/attention-and-messaging.zh.md)。

#### Token effect

Ledger、projection 和 Human status read 不增加模型 token。

#### KV Cache effect

Host ledger 和 Human status read 不改变模型请求或 cache reuse。

## Known Limitations and Deferred Work

- **单 Host writer** — 不支持多个进程并发写同一 dshHome；operation serialization 只在进程内生效。
- **永久 ledger** — M1 不提供 snapshot 或 compaction，storage 会随已提交协作事实增长。
- **没有 remote provider seam** — 在真实 remote Consumer 需要另一 Provider 前，本包合并 capability definition 和唯一实现。
- **自身不提供 Session 迁移** — Member Sessions 依赖 Host 的 Session persistence 与其已发布格式迁移链；本包不提供 Team ledger 或 Member Session 迁移、兼容读取或回退。
- **尚无显式恢复面** — 安全 route 准入已落地：准入结果无法证明的 Member 会带着保留的输入与可见诊断保持暂停；对 Human 的显式恢复（重跑安全准备）属于后续包，期间没有任何自动重试。
