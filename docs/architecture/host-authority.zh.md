# Host authority

[English](host-authority.md) | 中文

Team 是每个 DSH home 内唯一的协作域。append-only operation ledger 是 Member、Workspace、Project、Message、独立 Thread aggregate、可选 Task overlay、Claim、Thread Attention、Inbox 和 Activity facts 的 durable authority。

修改 Host capability 时，先阅读 package source/tests，再阅读匹配的 Harness capability contract。导航表见 [`harness-navigation.zh.md`](../harness-navigation.zh.md)。导航表把 Host 改动映射到 `deepseek-harness/docs/subsystems/` 和 source packages。

## Ledger 权威与提交
- 当前 Session 上下文可满足 [Thread 阅读条件](../team-collaboration/boundaries.zh.md#mutation-fences)，但不确认未读，也不建立第二份权威；只有显式读取才提交已读状态变化。
- Agent 的 Thread 与 Main stream read 在 ledger 结果上增加[按上下文调整的呈现](../team-collaboration/tools.zh.md#team_thread)：缺失的近期 Message 背景与已可见正文的省略说明。工具按输出上限选出能渲染的前缀，Thread receipt 以 `selectedThroughSequence` 记录这个界限，旧 receipt 仍按缺省 batch 解释；Host 只提交该前缀。Human read、Remote 参数与 replay 语义均不变，重放不依赖 Session。
- mutation 进入 Host authority，并提交一条 durable operation。
- 重放会重算每条记录应有的 Inbox delta 并逐项比较，所以改变既有 kind 校验规则的版本要先写一条 `team/rules-version-adopted`（Host actor，`{ version }`）。每条记录按它之前最新的标记校验；没有标记的 ledger 为版本 1。标记由 `initialize` 在它自己排队的提交里追加，因此早于之后的所有写入，包括启动恢复。标记只升不降，每个版本至多一条；ledger 采用的版本高于本构建实现的版本时拒绝打开。
- 当前构建实现版本 2：挂载时若 ledger 的最新标记低于它，就追加版本 2 标记；全新 ledger 在 `team/initialized` 之后立即写入该标记。
- 规则版本 2 起，Host 还会提交 `team/main-message-posted`、`team/main-stream-read` 和 `team/thread-started`，它们在版本 1 的记录段内会被拒绝，而 `team/message-sent` 在版本 2 的记录段内被拒绝。Host 不再写 `team/message-sent`（开 Thread 用 `startThread`），它只在版本 1 的记录段内重放。
- 0.2.5 预览开关打开过的 ledger 正是落在这条拒绝上：它带版本 2 标记，而它当年开 Thread 走的 `sendMessage` 仍无守卫地写版本 1 的 `team/message-sent`，因此只有当该段内没有这条记录时才能打开。该开关本就只用于一次性的 `DSH_HOME`。
- inbox delta 可带可选的 `mainMarkers` 列表，使用独立的 marker 形状（`projectRef` 加 `messageRef` 或 `activityRef`）。它只在确有变化时出现，所以版本 1 的记录保持存储字节不变；离开的 Member 的 Main stream marker 随同一 operation 与其他 inbox 状态一起清除。
- inbox delta 也可带可选的 `control` 列表——`added` 的回执与 `removed` 的回执——同样遵循「只在确有变化时出现」，所以控制回执存在之前写下的每个 delta 都保持存储字节不变。
- 回执记录「某 Member 在某控制事实的 operation 提交时确实是该事实的合法本人」。其收件人只由该 operation 自己提交的字段与紧邻其前的投影推导——绝不取当前 active Claims、最新 accountable、事实的 `direct` 标记、Attention 或正文文本；Human 永不收到回执，因此 Human 的 Activity 与 Inbox 合同不变。
- 回执以其所属 Activity 为身份，本人没有自己的 Activity 时以该 operation 为身份，因此同一 operation 内重叠角色合并、不同事实永不合并。rules version 3 才写回执；replay 从操作前投影重导整套集合并精确比对，缺失、伪造、改指、重复、跨来源或带额外字段的回执一律拒绝。独立的控制 listing 按当前访问权限推导每行的可达性，自身不是权威；同一个推导正是窄控制读取的访问说明，所以 listing 行与窄读对同一个来源的答案永远不会不一致。
- 窄控制读取是 `team/control-read`，由 `readControlFactForAgent` 从 `memberActor`——即 exact live Agent → enabled Member 那一对——写下，因此它不解析任何 Workspace 参与：它要的正是读者可能已经失去的那个来源。来源已打不开的回执，只有这一条路径能确认。
- 它的地址是 `activityRef`（一个事件）或 `operationId`（本人同一次 operation 的完整原子事件组，按该 operation 自己的顺序），两者恰取其一，且记录不得点名其他 Member。未知 ref、别人的回执、读者在其中并不持有回执的来源，是同一种拒绝，因为被寻址的集合是从操作前投影里本人自己的回执照出来的。
- 答案只带本人最小事件、来源地址与当前访问说明——绝不是来源讨论、附件、其他人的 history、内部路径、write token，也不是恢复的权限。replay 重导被寻址集合并精确比对被移除的回执，所以消费了伪造、多带或跨来源回执的记录在重开时被拒。
- 容量判断在 ledger 队列里、记录存在之前渲染：模型的读取容量与固定输出上限都装不下的结果什么也不消费，原子整组要么全确认、要么不确认；相同重试从已存记录自己的 delta 回答，而不是第二次消费。这个 kind 不改任何 Thread scope，也不唤醒任何其他参与者，因此它不观察 Attention，也不修订 Thread、Task 或 Project。
- Agent 通过与 Thread marker 相同的 direct 通知路径被 Main stream marker 唤醒；Attention 覆盖的普通 Main stream 更新走 ordinary lane 的有界释放：commit 只武装批次，在本 Member 自己的 turn 结束后才投递。未读事实分成两条 lane——timely 承载读者自己的义务或召唤，ordinary 承载其余——lane 从不写入 operation。`covered` 是每条 lane 一份的进程内签名，阻止对同一批未变 facts 的第二次尝试；已入队但尚未读取的通知会被替换，而不是叠加。
- ordinary lane 的时钟按执行地址持有：armed 批次、first-fact 窗口、cooldown 锚点与 deadline timer 各按 Member × Workspace 一份，因此另一个 Workspace 的批次无法覆盖、消费或释放这一份。按地址的边传它们已捕获的 key——arm、完成回合、release、成功唤醒、trusted 前缀 cooldown 与 retire——而 Member 全局退出清该 Member 全部时钟，Host 退出清全部。该面向在生产里按地址分开：一个地址的时钟属于那个地址，Member 全局退出清该 Member 全部时钟。
- 已加入的地址在该址首次被真正使用时由激活路径建立 Binding。这次「首次使用」是用户自己的启动入口，或——对一个还没人启动过的地址——在该址召唤该成员的那条协作事实：点名他在该 Workspace 的直接提及或回复，或刚落到他身上的 Task 责任（初次建立、promotion、transfer）。
- join、已读、普通 Attention 更新、owner 授权、reminder、Claim 活动、以及点名别人的 mention 都是关于这个地址的工作，不召唤它；已经持有任意状态 Binding 的地址走按址恢复入口，而不是由新的投递再起一次。
- Binding 已提交之后才失败的首启，会留住该 Binding、该成员未读的债务与落在该址的诊断，后续事实不再重试。而在还没有任何 Binding 时失败，没有可留在重试之外的东西，下一个符合条件的事实可以再试一次。
- 配置编辑的 desired intent 仍每 Member 一份，而该 Member 每一个在执行地址都会重新应用它、并记下**该址自己的**已应用结果：已加入地址的活表面在同一次编辑里被修好，而没有活句柄的地址一个字都不记，留到它下一次激活时再写。
- 回复把被回答的 Message 记为自身 Message 上的 `replyToMessageRef`，Host 在提交前用 ledger 解析这个 ref：未知的 ref、或属于别的 Thread 的 ref 一律拒绝，不会被存下。父消息作者在提交时加入收件人，与 mention 走同一套解析、拿同一个 direct marker 被送达——全程没有任何邀请环节。规则版本 2 下 `undeliveredMentions` 永远不会被填上：每个可寻址的收件人都会送达，不论该 Thread 是否曾经承载过它，也不因此开始任何 Attention。报告未送达的残余只属于版本 1 兼容路径。被引用的画面 —— 父消息作者与其正文一行 —— 是读取期派生（`replyTo`），绝不是第二份存储副本。因此它不可能与父消息不一致，父消息不在本次读取这一页里时也照样填得上。ref 不再可解析时只留裸 ref。引用不是可选项：这个参数属于回复契约的一部分，携带 ref 的回复只按 ref 本身被接受或拒绝。
- Projections、Inbox results、tools、commands、Remote responses 和 UI 都从已提交的 operations 派生。
- Client code 不得解释 ledger records，也不得创建 parallel authority。

## Lifecycle 与通知
- Agent lifecycle、JSON/SQLite replay、authorization、idempotency 和 revision checks 都留在 Host 侧。durable unread 变化可以通过 public Agent safe-boundary API 产生一条有界、合并的 Agent context notification。direct mentions 携带 Message 和 source。Task/Claim Activities 携带完整事件——actor、对象、Claim refs 或 transfer 两端。ordinary unread 只携带不含正文的 Thread-first route，存在 Task 时再带 Task overlay。Promotion 与其他 Task transition 一样是 Task activity，通过 Activity markers 到达 followers。notification 不是第二权威，也不保证模型恰好处理一次。
- 通知先排缺失的 direct 信号，再排 reminder 与普通计数；其排序、上限和字符预算见 [attention-and-messaging.zh.md](../team-collaboration/attention-and-messaging.zh.md)。
- 自动 Inbox 唤醒只读该已提交事实所属的执行地址：operation 自己的 Workspace，未命名时取该 Member 实际执行的那个地址。该地址没有 live handle 时，其 durable unread 保持欠账，绝不改由 Member 的 origin 代投；物料在两条 lane 规划与计数之前先按该 Workspace 收窄，因此一个 Workspace 的未读不会搭进另一个 Workspace 的通知。
- 已提交的 Session transition 记录的是 desired binding，而不是已完成的切换。retire 旧代与 activate 目标都是 ledger 写入之外的 Host 效果。startup 与 Member 的显式 recovery 动作都会补完被中断的 transition，依据记录的 previous Session。每个效果各自推导自己是否已完成。live handle 不能证明 archive 那一半跑过。重复请求只返回已记录的 receipt 与诚实状态，不再提交一次绑定。
- 该 transition 的现行写入方是 `team/member-binding-recycled`。`team/member-session-renewed`、`team/member-session-rolled-over`、`team/member-session-recycled` 只作 replay：从已有 ledger 读取，不再有写入方产生它们。
- origin Execution Binding 是独立的 ledger 事实：`team/member-binding-created`、`-replaced`、`-retired`、`-recycled` 记录它；一次 recycle 在同一次提交里同时推进 Member 投影与其 Session transition。Host 只经 ledger 读写该 Binding：进程内不再存在 Binding 存储，也就没有需要同步的第二权威。已有持久 Session 但无 Binding 的介质，首次启动为每个 Member 追加一次 adopt，不会追加第二次。
- 已提交的 recycle 只补一次，且只在该次换代没有留下 live handle 时补：这条修复边仅由 recycle 提交调度，绝不并入通用的 affected-Member 派生，所以正常成功的换代仍只有它自己那一条 transition 通知。
- 通知投递、恢复读取／flush 确认与每次通知的暂停状态都归 **Agent 自己所占的执行地址**（Member × Workspace 的 key 加该 exact Agent），既不读 Member 兼容的 Session 字段，也不替另一个地址读 origin：exact Agent 必须是该 key 下的 live handle、Member 在该址 enabled 且参与、其完整 Binding 在真实 Session 上 active；两个 await helper 都在等待前捕获该 Binding，并在等待后要求同一值。
- 该资格由一次读取决定：`src/workspace-execution-qualification.ts` 的 `currentWorkspaceBindingFor` 是只接收 readonly 事实的纯函数，Host 按调用者显式指名的 Workspace key 从 ledger 填入这些事实。
- 只有 Member 为 enabled、该 Workspace 的 Binding 在真实 Session 上 active、且调用者捕获了预期时存下的整条 Binding 仍与之相等，才返回该 Binding。其余情形（含旧一代 generation）一律 `undefined`，不抛新的产品错误。
- Host 保留同名的 private 读口。激活、普通输入、恢复与已存工具各自按**自己点名的 Workspace key** 经该读口取资格，因此都不是第二个执行现场。`currentOriginBindingFor` 作为具名 origin Adapter 存活：先解析 `Member.workspaceId` 再委托，它只服务一个调用者——判断一个 Session 是否属于某个 Team Member 的模型提交分类。它**不是**通知读口：通知、暂停与可信读取一律按各自 Agent 所占的地址经 `notificationOwnerFor` 取资格。
- 一个 Member 的两个 Workspace 各按自己的条件作答；没有执行的地址保留自己的债务，不借另一个地址。
- **凡按 Member id 解析执行地址的 helper（含上文这个 origin Adapter）只回答 origin 地址**；它们都不为通知、暂停或可信读取取资格——要问 `notificationOwnerFor` 里该 Agent 所占的那个地址。
- 经 `memberCall` 入场的 Member 调用在开始前同步取得资格：exact Agent 必须是该 entry 在它点名的地址上所登记的那个 handle，且该址的 Binding 在该 Session 上 active。在已加入的 Workspace 里协作的 Member 仍能写入；该址 Binding 已不再指名的 Session、retiring 残留与已退出的 scope 一律不开始新的调用；该拒绝是与「身份未知」不同的错误。不经 `memberCall` 解析 actor 的入口各按自己的规则，同一 Session 上推进的 generation 与任何跨 await 的窗口都在本 fence 之外。
- 三个 Member 消息入口各自多一道检查：它们在附件准备之前捕获 exact entry 与其完整 Binding，准备返回后再要求两者仍然成立，因此窗口内任一者被换掉都不会开始新的 Message、Thread 或 reply。捕获到新 generation 的新调用仍会提交，Human 消息路径不携 Member 资格。
- 操作员恢复与自动 wake 各自只解析一个 owner——真实 Agent 加它在所占地址上完整的 active Binding——并让它贯穿 stored-prefix 读取、flush、flush 后的新读取、coverage 应用与最终 continuation。操作员路径在 Member 的 lifecycle callback 内按**请求点名的 Workspace** 解析，因此排队过的这一轮从 callback 运行时的当前 owner 开始；自动路径在原 wake 执行时解析。
- 每个 await 都回到这个 owner 上复核：Session 或 generation 一旦移动，就在任何 coverage、continuation、scheduler 消费或 notice 之前结束本轮，绝不把这个意图交给后来恰好存在的 handle；自动 wake 找不到这样的 owner 时，按 coordinator 原本结束 episode 的 wake 失败上报。
- execution-transition 读出口只为它仍能担保的那个世代作答。存在新式 recycle 记录时，要求该记录的 Session 与 generation 同时等于当前 active Binding，两者一旦不一致就绝不回落到更早的历史。没有新式记录时，只在 Member 的 origin Workspace、只在 Binding 仍是该 origin 的首次 adopt（generation 1）、且**记录自己陈述的 target** 正是当前 Binding 所持 Session 时，才恢复已存的 `renewed`／`rolled-over`／`recycled` transition——因此一次普通的 replace 或 retire 会让旧 cutoff 失效，而不是把它重放进后来的世代。cutoff 保持各自 kind 原本记录的形状（缺失、0、正整数），且该读取不追加任何记录。
- Host 的激活、恢复与 carried input 路径读的就是该 Interface，而不是 Member 行：激活目标是 Binding 的当前 Session，跑着别的 Session 的既有 handle 会被退役并重新激活，context coordinator 也用同一个目标构造 rollover 计划。普通替换不记录 transition，恢复因此以「退役并重新激活」完成，而不是造出 parent 或 cutoff；retire 或之后的替换会让已退役的步骤失效，不复借到后来的世代。
- 尚未采用 origin Binding 的 Member 仍有一条持久 bootstrap 意图：`originBootstrapIntentOf` 把它的创建记录解释为 `initial-member`，否则把它最新的一条 `renewed`／`rolled-over`／`recycled` 记录解释为 `legacy-transition`，携带该记录自己的 previous Session、target 与 cutoff。
- 未知 Member、非 enabled 的 Member、以及 origin Workspace 已有 Binding（不论 state 与 generation）的 Member 一律返回 `undefined`；读取取记录 operation 自己的字段，不取 Member 行或当前调用栈，也不追加任何记录。该意图不授予执行资格：adopt 与激活仍是 Host 效果。
- 这两条选择规则都放在 `src/binding/execution-history-reads.ts`：两个纯函数，接收 readonly 领域事实与记录，没有自己的 Context、ledger 实例、table、timer 或缓存。ledger 仍是它交出的每条事实的唯一拥有者，自己计算 Binding key，并把 `executionTransitionOf` 与 `originBootstrapIntentOf` 保留为签名不变的薄委托；该模块不写入，也不暴露任何投影。
- 该修复边等该 Member 的 transition settle，再排进既有 lifecycle 队列、位于已提交的操作之后，把 durable Binding 与它那条事件描述的 Binding 逐字段复核，然后复用其它恢复路径同一条 finish helper。持续失败如实上报、不重试：一次有界尝试之后，Member 保持 unavailable 并保留 activation diagnostic。
- 每个 durable Member state 只有一组期望的外部 effect，即 [Member Lifecycle](../domain-model.zh.md#member-lifecycle) 表。每一次 lifecycle operation 在 commit 之后重跑这组 effect。startup 对每个非 enabled Member 也重跑同一组。archive、suspension、remove 因此走同一条推导重跑收敛，不做第二次 durable 写入。即使 Workspace/Session/filesystem 调用被 crash 或失败打断，也一样收敛。
- startup 绝不把非 enabled Member 激活为 enabled。启动阶段失败的 effect 只记日志，下一次 boot 重试，不让 boot 失败。同一 Member 的 lifecycle operation 按提交序串行；不同 Member 从不排在彼此的等待之后。
- Task 提醒由 Host 在 Team 事件后评估并写入 `team/reminder-raised`，不使用 timer。其可选 `reminderMarkers` Inbox delta 仅属于一个接收者；marker 被读取消费后，replay 仍保留完整 episode 用于去重。
- reminder operation 会使对应 Task Thread 的 change scope 失效，让 Human Inbox 刷新，但不增加公开 fact 或 revision。accept、close 与生命周期清理会移除已经失效的未读 marker，同时保留 episode 历史。Agent idle 是进程内观测，跨 generation 替换保留，Host 重启后丢弃；idle 未知时不满足时间条件。

- ledger append 之后剩下的是 delivery 效果：commit listeners、Client change invalidation、participation notice。每个受影响的 Member 还会收到一次 wake。每一项都经过同一条边界：普通失败只记日志，不让操作本身失败，调用方仍收到 committed result。
- 通知读取只在一次同步 read set 内共享 Thread/Main 未读材料，文本渲染复用本次 delivery plan，不跨 commit 缓存。`running` 边沿先从当前未读事实重新派生，再判断是否已经覆盖；读取之后不能仅凭上一条通知的 coverage 作此判断。
- 一次提交影响至少 8 个身份时，通知 effect 延迟到 durable commit 和 Client invalidation 之后执行。同一 Member 按序处理；后续小批次遇到未完成队列时也加入，不能插队。不同 Member 独立调度。队列排的是**派发这一转**，从不排一次投递：effect 一旦运行便是同步的，因此一个地址的通知或 flush 从不等待另一个地址。关闭时跳过尚未开始的 effect，activation 再从持久未读事实派生。队列排空只表示派发结束，不代表 Agent 已读取或回复通知。
- 同步执行的 invariant divergence 仍会让调用方收到 reject；延迟通知中的 divergence 因 commit 已经返回，只记 error 级日志。失败的 Inbox wake 停止该 Member 的自动重试：停止写明所处阶段（队列写入、持久性确认、恢复证据读取），该 lane 的 covered 被丢弃，facts 保持待偿。activation 或 transition 重跑失败阶段，只有该阶段成功才清除停止。DM 保留显式的 recorded-but-not-delivered 错误。

## 哪些操作会唤醒 Member，以及成员卡住时怎么选

唤醒是 Host 经四种 cause 之一投递的一条**有界合并通知**，每条都带上产生它的持久事实：

| Cause | 产生它的事实 |
| --- | --- |
| `commit` | 任何触及该 Member 的已提交操作：提及、DM、Task 活动、promotion、被接受的回答 |
| `transition` | 一条已记录的 `team/member-binding-recycled`（或只作 replay 的 `team/member-session-renewed`、`team/member-session-recycled`、`team/member-session-rolled-over`），其 retire 与 activation 效果没有按序完成；重新派生的 Inbox 排在携带输入之后 |
| `activation` | 一次新的 activation，有 carried input 时带上旧 Session id |
| `running` | Member 自身 `agent/status` 转为 `running`——每次转换一次，不是每步一次 |

唤醒不是第二权威，也不承诺恰好一次被模型处理。投递失败的 wake 停止该 Member 对失败阶段的自动重试；其 durable facts 保持待偿。transition 或 activation 重跑失败阶段——重启在呈现任何内容前，先从可信 Session 前缀重新推导 lane coverage。

`recoverMember` 是人工入口，按顺序且只选一个：

| 条件 | 动作 | 适用场景 |
| --- | --- | --- |
| handle 缺失，或活动 handle 的 Session id 不是记录中的绑定，且存在已记录的 transition | 完成这条已记录的 transition | 崩溃或某个效果失败，使一次 Session transition 只执行了一半 |
| 持久状态不是 `enabled`，但仍有活动 handle | 完成该状态的效果 | suspend/archive/removal 已提交，但它的 disposal 失败 |
| 活动 handle 的 preset 组合已丢失 | 原地 reactivate | 一次 reload 丢了 preset 组合，Member 的工具不可用 |
| 完全没有活动 handle | reactivate | activation 本身就失败了 |
| 其余情况 | steer 一条 resume 提示 | Member 活着、组合完成、绑定正常——其余状态都已被上面几行接走 |

带活动 handle 的 error 态 Member 落在最后一行：`recoverMember` 会 steer 它，而如果原因仍在，下一轮会再失败一次。选之前先分清两件事：模型路由坏了或网关拒收，要改的是路由而不是恢复 Member，在路由通之前 steer 什么也救不回来。恢复从不会重置上下文世代：绑定已经迁移的滞留 Member 由这条路径补完那条已记录的 transition，而 Remote 面上没有任何东西会 renew 或 rollover 一个 Session。

Member 当前的失败原因以一张有序清单挂在 status 上——第一条是 `diagnostic`，其余在 `diagnostics` 里——由 Client 渲染。这些原因由活动 surface 派生、不落盘。Host 重启后只有在有东西唤醒该 Member 时才会重新派生，所以一个没有被唤醒的 Member 在下次被操作触及前不显示原因。

站着的 notification stop 与「某一次尝试自己引出的失败」并列上报，而不是取代它：那一行两条都在，所以既不会用「这一次点击为什么没成」顶掉「这个 Member 现在为什么干不了活」，也不会反过来被它盖住。

有一个类别来自 route 准入而不是活动 surface：`route-admission-paused` 表示一次准入的结果无法证明——普通请求最终失败、流被弃、持久写入被拒，或旧进程死在 Session 事件与 ledger 记录之间——输入照旧保留。

该 Session 在一条更晚被接受的目标取代这次暂停之前，不再接纳新 normal。解除按序而不只按版本：目标接受序必须晚于暂停自身的 ledger 序，且该暂停必须自证没派出请求——或在其没有记录派出判定时，由原介质证明零效果。这一类今天没有显式恢复面——`recoverMember` 不清它，激活会从 ledger 重新导出同一个停机，重启也不会越过它恢复。

它的来源是持久的（ledger 持有那条 prepared attempt，能写时也持有 pause），因此重启后重新导出同一个停机，而不是从它上面恢复。

被取消的回合按它自己那次请求真实做了什么分类，既不按回合的结束标签，也不按它所处的相位。Session 能证明什么都没发时——请求在 adapter 接手之前就结束，且该准入以一条 durable stopped 记录闭合——取消者拥有输入与意图，下一个独立输入重新冻结。

请求已经到达 adapter 时，结局不属于任何人可以收回的范围：空的或失败的 assistant attempt 让该准入保持未闭合，于是该 Session 的新 normal 带着保留的输入与具名 diagnostic 停机。这类取消已经收到的 provider 文本是一次真实执行：它作为 interrupted assistant message 持久保留，并按它自身的事实关联——所以被取消的回合不等于被永久停掉的回合。

迁移按同样的规则、以自己的粒度判决：压缩的 marker、它的 summary 与替换共同构成那笔交易，失败或被砍短的那一笔保持未知，而不是重跑一次。
- 这条交易证明本身放在 `src/route-migration-proof.ts`：`transactionSourceOf` 把一次已存读取转成来源，`migrationTransactionOf` 与 `committedMigrationProven` 只从该来源与 attempt 视图判定。三个都是普通函数，只接收 readonly 事实——没有自己的 Context、Host、Agent、ledger、record、timer 或缓存——并以公开 Session 构造函数重建 cutoff，不读写任何存储。
- route 准入仍拥有实际读取、租约、guarded 等待与应用结果；`member-route-admission.ts` 重导出同样五个符号，因此既有 import 路径逐条不变。

## 变更流与 Projection
- `changes()` 是流式 Remote，可声明一个 scope（workspace/project/thread/presence/tool-catalog）。省略 scope 时观察共享 Team 投影变化，不包含 presence 或 tool-catalog 变化。Host 先注册监听，再发送当前基线，之后只发送匹配的变更通知。消费者暂停期间，只保留最新待发送版本。取消或 Host 释放时关闭订阅。
- Thread read 与 `team/dm-sent` 不改变共享投影：既不推进版本，也不唤醒订阅者。私有 reminder 会使其 Task Thread scope 失效，从而让已打开的 Human Inbox 得知提醒；它不会因此成为公开 Thread 历史。Presence 与 tool-catalog 各用独立的进程内 epoch；workspace、Project 与 Thread scope 使用最近一次共享投影提交的 ledger sequence。pool publication、真实 global definition 变化，以及已提交的 unified adoption／replacement 只推进 tool-catalog epoch；prepare 失败、重放、unchanged、conflict 与 rejection 均不推进。版本只在同一 scope 和 Host 生命周期内有意义。Host 只为受 operation 影响的 Members 重算 Inbox hints。
- `TeamChangeStream` 在每个页面内通过 `ctx.remote.$stream()` 按 scope 共享一个逻辑流。Harness 管理共享的 `/api/remote.mux` WebSocket 和连接恢复。每次开场基线都会触发重新读取 Host，包括重连后的相同或更低版本。开场基线既补上首次读取与订阅之间的变化，也在没有新提交时恢复失败的读取。最后一个 listener 离开时释放这个 scope，插件释放时关闭所有 scope。传输失败在恢复前只报告一次。终止性错误直接报告，不走 Team 自有重试循环。没有长轮询回退、跨页面主从选举或单活跃页面限制。并发的补充读取合并通知。读取期间再收到通知，保留后续一轮读取，不用旧版本过滤重连基线。Human Inbox 徽标订阅无 scope 通知。订阅经 debounce 重拉 Inbox 合计，在本页 Thread read 后刷新。Presence 订阅更新 Member 可用状态，不唤醒 Inbox。通知只是重新读取的提示，不是第二份事实存储。
- `contextContinuity` unit 经 Harness projection registry 增量折叠活动 Session 事件，只保留恢复所需的旧 intent、checkpoint、continuation 与未答复输入。激活与退休 Session 恢复也可全量折叠被检视日志。
- Member clock baseline 经 `session-event-cursor.ts` 只消费追加事件。Session 身份、继承前缀、日志长度或锚点事件变化时从头重折。守卫依赖日志只追加的契约；同一 sequence、同一事件类型的就地替换不在检测范围内。
- 读取投影按用途定界。`view` 只回答它自己那一页 fact 加上请求点名的 Thread：catalog 字段带的是这一页的 Task、Thread、显示序号与 Claim。只有 `includeCatalog` 才返回整个请求 scope 的 Task/Thread/Claim catalog，也就是模型侧 `team_view` 渲染的 address book 投影。
- 一页读取沿 fact ledger 走到超出 limit 的第一个匹配为止。catalog 读取再多一次对 scope 内 Thread 的目录过滤，以及每个 Task 行一次活 Claim 查询。这些分量必须分开报告，不合并成一个总数：只报返回行数看不出这次读取走过了什么。
- Claim 按 Task 分桶，由重放派生的索引支撑，所以按 Task 的读取（Claim 列表、Thread 画面、Inbox 行、Task board）绝不走账本的全部 Claim。这里每个索引都由重放重建，绝不是第二份 durable 权威。

- `projectLatestThreads` 与 `projectLatestThreadsState` 是覆盖单个 Project 当前可见 Threads 全集的只读查询。它们是投影，不是第二份账本或第二份可见性存储：每个答案都经 `project-latest-threads.ts` 的窄读取面从账本重导，该模块不存任何 durable 数据，签发签名快照 token 也不是 ledger operation。

  每个 Thread 最后提交的一条 Message（anchor 或回复）是排序键——不是最后一条 Activity，不是墙钟时间，也不是 Thread 的创建 sequence。最后 Message 更晚的 Thread 排得更前，与两者各自何时创建无关。同一 Message 时间的并列按 Message sequence 倒序，再以 `threadRef` 作稳定次级键。

  Host 对两个查询都用同一账本边界求值；不带 cursor 的首查在当前账本 head 开一个新快照并返回其首页。cursor 是不透明的、绑定到该快照与一个扫描位置，过期时被拒绝而不是被静默重开。

  `projectLatestThreadsState` 对既有快照复核：调用方已展示的 `knownThreadRefs` 中哪些现在仍可见，以及快照的 `evaluatedThroughSequence` 之后有多少个不同的可见 Thread 提交了新 Message。这个计数——每个 Thread 一次，不是每条 Message 一次——就是最新 tab 上的更新提示。

  两个查询都不确认 Main 或 Thread 未读、不写 `team/thread-read` receipt、不推进任何投影版本，所以都不会唤醒 `changes()` 订阅者。打开最新 tab 不是 Thread read；点击卡片进入的是原有路由路径。

## Session 持久化与重放
- Bundle 目标为 DSH `0.2.1-rc.2`。Bundle 的 Session persistence 使用当前 DSH schema。随附的 JSONL backend 会自行迁移已发布的旧格式（v0/v1/v2 → V3 → V4），旧格式 Session 数据无需手动处置。这个 DSH Session-schema 策略不会抹掉 Team operation history。Team 有意保留针对旧版、Message-level `occurredAt` 之前 records 的窄 replay normalization。
- 普通存储的 Message operations 在加载时使用包裹 operation 的 instant。旧 `team/thread-read` snapshot anchors 与 Message facts 从来源 Message operation 解析 instant。只在必要时回退到 read operation。而 snapshot 正是唯一仍会走到这条 normalization 的记录形态。snapshot 把 Message anchors 与 Thread facts 连同消费掉的 Inbox delta 一起冻结在记录里。

  当前每次读写入的 receipt 只存进度与 Inbox delta，是唯一不存任何 instant 的 Thread-read 形态。旧记录就地 normalize 并校验，绝不改写。不要增加 Team 自有的 Session migration、宽泛 compatibility reads 或 fallback storage paths。可选的 `member.model` inheritance 与可选 Message attachments 都是当前语义，不是 legacy fields。

## Attention 与 Inbox 权威
- Thread Attention 是 private Member x Thread state。ordinary unread 来自当前 Attention。structured mentions 创建 direct markers。terminal Task changes 在 Attention 结束后仍可能保留稀疏 Activity markers。Host 是唯一 Inbox authority。Session history 可以保留有界 notification context，包括 direct Message bodies 和 Task/Claim transition summaries。但 Session history 不能形成 parallel unread projection。
- Inbox 读取先对读者的整条未读队列排序，只为自己返回的行准备 preview 文本、instant 的署名者与活 Claim owner。总计仍针对整条队列，所以只取一行的角标也报告全部未读 Thread。`threadObservations` 返回最新的 `limit` 条 observation 并带 `hasMore`，follower 集合始终是完整当前状态。

## Session 策略与上下文压力
- Team 管理的 Agent sessions 使用显式 Team preset 和可信的 `danger-full-access` policy。这是面向可信 Workspace 的有意产品边界。
- Host 激活 Member 时，通过 session-title service 用这个 Member 的 handle 命名没有标题的 Member session。这样普通 Session list 就会显示 Member identity。显式 rename 或任何已有 title 始终优先。命名失败不会导致 activation 失败。
- Member 上下文的两个机制都在 Host 侧，模型没有对应工具（见 Tools and preset）：Team 通过 preset 中的适配层控制请求预算，Harness 的 `BasicCompactionEngine` 把过大的 Session 就地缩短；换代协调器在唤醒边界换掉冷下来的一代，并以 Host actor 记录 `team/member-binding-recycled`；若这次换代自身的激活失败，一条修复边无需重启、无需第二个事件即可补完。压力与唤醒阈值归 [`memory-and-context.zh.md`](../team-collaboration/memory-and-context.zh.md)。
- 换代窗口内的这一代报告 unavailable，并带 `rollover` diagnostic，直到新代激活。所以跟随该行的 Client 绝不会打开一个尚不存在的 Session。
- 换代携带的是输入，不是上下文：commit 记下退役日志的偏移，新代只重放该边界及其之后的输入，并按 Message id 去重；即使输入已被 claim，也使用最初的 durable inbox 插入记录。不经过进程内存拷贝（见 [Tools and preset](tools-and-preset.zh.md)）。
- Pending/error bookkeeping 只在进程内维护。只有进入 transaction 的 compactions 才会写入 durable Session history，绝不写入 Team ledger。
- 终止回合的恢复先读 Harness 的结构化失败，再看措辞。稳定的 code 单独决定结果。`RATE_LIMIT` 是 rate limiting，`TRANSPORT`/`TIMEOUT` 是 transient network，显式 429/503 响应是 rate limiting。其他任何 code（quota、auth、context、请求状态）无论 message 写什么都保持 manual。只有无 code 可用的错误才回落到窄 message 签名。
- `agent/error` 负责终止回合恢复及其连续错误上限。无论走哪条路，失败都保留已记录的 Member diagnostic。
- 一个 Module 只拥有五个槽——activation、runtime、turn 前取消、capability apply、route pause——按执行地址（Member × Workspace）为键，不按 Member 单键，所以两个地址互不覆盖、每个槽各自清理。roster 与 Human 行读取由 durable Member 行派生的 origin 地址，因此投影、优先级顺序与文案不变；该行其它 diagnostic 仍由各自来源持有。Member 全局退出清该 Member 的全部地址，Host dispose 清整份存储。
- 该存储不授予执行，也不缓存 Binding；它的生产 caller 各按自己点名的地址取键，因此第二个地址持有自己的诊断状态、不借用 origin 那一份。投影从不授予执行：没有任何资格判定能绕过 Binding。origin 的 durable bootstrap intent 是唯一由激活链自己转成那条 Binding 的来源——而 Agent 的创建早于这次转换，所以「已创建」不等于「已成为可执行地址」。
- 只有来自当前执行地址的 error 或 status 边沿才进入该 Member 的恢复 episode：精确的 live handle、已启用且在该处参与的 Member、其 Binding 在该 Agent 的 Session 上处于 active。被取代的一代或另一个 Workspace 发来的边沿不写失败，也不清失败。episode 以该地址为键，所以同一个 Member 的两个地址各自计数、各自武装、各自停止，而 Member 级 stop 清全部；延迟唤醒在真正执行时解析自己那个地址的当时 owner，绝不回退到别的 Workspace。
- 在任何 `turn/start` 之前被丢弃的 Team 唤醒，是唯一一类背后没有 `agent/error` 的 error diagnostic。当一条 Team 自己的 Inbox 或 recovery 通知在 Agent 开启回合前离开队列、且不是 Host 自己做的替换或 dispose 时，Host 记一条 `runtime` 类 diagnostic，带上 `source: 'agent/inbox/discarded'`、该 Member 的 `sessionId` 和 `occurredAt`。Host 有意替换或拆除的通知不触发任何东西，所以普通的通知替换从不显示 error。被取消的 splice 不带 durable 原因，因此它和所有 runtime diagnostic 一样只在进程内维护。重启后，在下一次唤醒真正运行或再次取消之前什么都不显示。
- 上述丢弃只有在 Agent 仍持有该 Member 当前执行地址时才记诊断：来自已被取代的一代、其 Binding 已指向后继 Session 的丢弃，什么也不写。

### 从 Team Session 提交模型选择
- Team Session 的模型选择只有一个持久目标：Team ledger 里的 Member 记录。Session 自己的 `model/selection` 日志只是派生的回显，绝不构成第二个权威。
- 会话原模型控件、共享目录和已有的 `/model` 都通过同一个 Host 方法 `sessionController.selectModel` 提交。Host 用 `ctx.accessor` 保护这一个方法读取 seam，所以提交是在原方法执行前就被判定，而不是事后补写纠正。
- 这个 seam 是**版本限定的低层适配**，不是声明过的委托接口：它依赖 Cordis 的 service-member 关联读取，绕过 Context 读取的调用（直接拿原始对象、或直接调用原型方法）不被拦截。认证按此对待（见 [DSH 发布兼容](../dsh-release-compatibility.zh.md)）。
- 逐次判定的规则：Host 能明确判定在 Team 之外的 Session，用本次调用自己的 receiver 执行捕获的原方法，其校验、规范化、推理等级、错误身份与 Host 默认保存都保持原样。绑定到当前启用 Member 的 Session 绝不执行原方法，因此不会出现默认保存，也不会出现与 Member 目标竞争的 Session 选择。
- 绑定成立的条件是：活 Agent 正好持有该 Session、Member 处于 enabled、且其 origin Execution Binding 在该同一 Session 上 active。handle 恰好同名但在旧一代、仅运行 Team preset、账本尚未打开、origin Binding 以其它任何 state 记录了该 Session、以及只有 Member 兼容字段仍指向该 Session 的情况，一律拒绝，不猜成普通。
- 一旦 Binding 能作答，Member 兼容的 Session 字段就只是 deny-only 线索：它可以拒绝它仍指向的 Team Session，但绝不授予判定、绝不选择执行目标、也绝不合成 Binding。
- 保护在任何 Team Session 操作被准入之前安装，归属于**加载 Host 的那个 Context**——即包住它的 Group scope——而不是 Host service 实例或某个被捕获的 service 值。
- 该 Context 的 fiber 能跨越 Host entry 重载存活，所以 `sessionController.selectModel` 访问器在重载后仍在原位；完整 bundle 卸载会把它收掉，因此保护不会被永久留存。
- 每次提交都按当前绑定的 Host 实例判定；两个实例之间没有任何绑定，因此落在重载窗口内的提交会被拒绝，而不是回落到原方法。重载后重新安装复用同一个访问器，不新增第二个；已被移除的适配器不可能再打开。
- 完整卸载是有顺序的：Host 先停掉新准入，排空已接受的操作，释放其 Member Agents，最后才上报自己的 disposal 结局，访问器据此才会被移除。落在这个序列内的提交一律被拒绝——绝不会落到原方法——且 disposal 故障时访问器保留原位，不提前裸露原方法。
- 以上已在真实 Cordis／Loader 重载（Group row 下挂 Host 子 row）与真实 Host 重启上验证：访问器跨越 Host entry 重载存活且恰一份注册，窗口内的提交在原方法执行前即被拒绝，卸载 group 会移除访问器。
- 授权是分层的：Gateway 的 RemoteAccess 策略在任何方法被读取之前就拒绝非 owner Peer，适配器再重复一次 principal 校验，所以绕过 Gateway 的裸 Context 读取也不是缺口。

### Member 模型目标及其回显
- Member 记录的 model 字段是唯一的持久模型目标。Human 的窄提交 `submitMemberModelTarget`（requestId、memberId、model-or-null、expectedTargetVersion）与所有被 Host 委托的旧 Session 入口，都通过同一个 ledger 操作 `team/member-model-target-submitted` 接受；不存在第二个模型 store。`null` 意图清除专用目标、回落到 Host 默认继承，且接受只改动该 Member 的 model overlay。
- 判定顺序是固定的：先看 requestId 的持久身份——同一请求重放其原接受结果，被复用的 requestId 携带不同意图时按 `conflict` 回应当前目标，不进入版本栅栏——然后是版本栅栏，再是同值抑制（`unchanged`，版本不动）。旧入口两者都没有，Host 为记录铸造自己的身份、不带栅栏提交；同一路线的重复提交被抑制，不伪造迁移。
- 业务拒绝走 `rejected` 结果变体，词汇封闭（`unauthorized`／`binding-unresolved`／`host-not-ready`／`member-not-enabled`／`invalid-request`）；抛出的 branded error 只承载传输级失败。两者绝不混用。
- 回显、应用与 `lastActual` 从**一个执行地址**（Member 与 Workspace 的那一对）派生，而不是从 Member 派生：已接受目标与其版本仍为共享，而 Member 参与但未在其中执行的 Workspace 报 `pending`、`pending` 与 `null`，不借用另一地址的成功。
- 注册表按两个地址值与 exact Agent 选记录（`src/execution-models.ts`）；route 历史把 Workspace 记在 prepared operation 上，fold 只把本址的 attempt 交给本址；Member 退出清该 Member 的全部地址，Host 退出清全部地址。
- 回显是派生的，不落存储：读取时拿该地址 Agent 的活选择与最新已接受目标对照。无活绑定即 `pending`（下次 activation 从持久事实重建），回显未到达的选择即 `failed`、code 为封闭的 `selection-echo-refused`；两种情况下目标都保持已保存。后到的接受使先前一切回显状态即刻失效，同值的显式重提交能在不动版本的情况下修复一次丢失的回显。
- 应用状态只陈述、不冒认：`applied` 必须由真实普通请求实际装配的 route 证明，回显或读取 selection 都不算。真正会到达另外两个状态的是安全 route 准入：迁移进行中为 `preparing`，准入结果无法证明则为 `paused`。保存不唤醒 Member，也不产生模型调用。
- 走 config 路径（`updateMember`）的模型变更推进同一个 per-Member 版本，因此过期栅栏会 conflict 而不是覆盖后来的编辑；保持模型不变的 config 编辑不推版本。

- 管理更新是 Agent 侧唯一能写另一个 Member 模型目标的入口，且只有 Human 的管理授权能授权它。授权必须覆盖哪些字段，由这次变化实际做了什么决定，而不只由意图写了什么决定：当 Member 原本在继承时，只声明 effort 的 patch 仍会形成专用目标——选择器类型无法表达「继承的 route + 一个 effort」——因此这次变化同样消耗 model 写权。

- 授权先于结果分类，`unchanged` 也不例外：授权不覆盖同值 patch 所消耗字段的管理者得到拒绝，而不是被告知目标已是该值；且拒绝不携带当前值。被授权覆盖但当前不可更新的目标，只回答它的状态、不给任何目标事实——一个下一次写入注定被拒的版本号，只会教调用方「这工具坏了」。

## 私有记忆、归档与身份效应
- Member preset 根据当前 Host facts 与当前 Session surface 派生身份、Project ownership、Workspace 参与及私有记忆上下文。分类和记忆更新规则见 [Member 上下文注入](../team-collaboration/memory-and-context.zh.md#member-上下文注入)，不建立第二份持久状态。
- `$DSH_HOME/agent-team/members/` 下的 private-memory directories 是 Member identity 的 Host-owned effects，不是第二权威。Member activation 确保 private-memory directory、`notes/` 和缺失的 `memory.md` 存在。startup 不会清理 ledger 不知道的 `member:` directories。显式 Member removal 会归档这个 Member 的 Session，并移除这个 Member 的 private-memory directory。Team removal path 之外的 entries 保持不动。
- 这项删除，以及 activation 时对旧式 colon 目录的改名，都限定在当前进程自己的 members root 之内。记录里的 `privateMemoryPath` 是一条 durable 绝对事实，指向「当初添加这个 Member 的那个 DSH home」里的目录。因此解析到另一个 home 的进程会拒绝搬移或删除这个目录（并告警），而不是把 Member 的真实私有记忆搬出 Member 自己的 home。
- 私有记忆子插件拥有文件实例、工作副本及其寿命；Host 拥有资格与生命周期。Host 把 exact Agent 解析到它的 Member、Workspace、Session 与 Binding generation，在 Member activation 时把这个 target 交给插件，在 execution dispose 时释放；插件捕获该 target，在这个 Agent 自己的 scope 上安装写入拒绝，并在 scope 结束时排空自己的副本——即使没有任何人调用 release。两侧都不保留对方事实的第二份：插件不持有 ledger，Host 不持有文件版本。受控提交与写入拒绝同片接入；工作副本在各地址之间的共享，不属本片。
- `memberMemory` 把成员私有记忆目录投影成一份只读快照：三类公开顶层（`memory.md`、`notes`、`skills`），以及每个节点的相对路径、类型、大小与 mtime。
- 边界由形状承载：`symlink` 节点只公开记录里的 `target`、**没有 `children`**，越界链接因此只被指名、不会被跟随；从不读取文件内容；任何路径都不出成员根，宿主 home 前缀不过线。列举有固定节点上限，**只有真的丢掉一个存在的节点时才报 `truncated`**。
- 授权判据是「参与」而不是「主地址」：成员参与某个 Workspace，就在那个 Workspace 里读同一份成员级目录——与名册同一个谓词。归档成员以**明确的 archived 措辞**拒绝，与其它 ref-addressed 读一致，绝不伪装成 unknown-ref。
- Member 与 Project 的归档是介于 suspend 与 remove 之间的可逆第三态。`archiveMember` 提交 `team/member-archived`。dispose live session，私有 memory 与 Session log 留在磁盘，并把 Session 从分组 surface 归档。`archiveMember` 再以公开 `claims_released` Activity 加上 Attention/marker 清理，释放这个 Member 的 active Claims。被隐藏的 Member 不得让 Task 卡在 in progress，也不得留下幻影 unread 计数。`archiveProject` 提交 `team/project-archived`，对 Project 上所有 Thread 的 owner 施加同样的释放形态。两种归档形态下 Membership 都保留（隐藏态，非退出）。

  Archived 实体从所有 Team API surface 消失：
  - projection：view projects/threads/tasks/members、mention 候选、Project join、编辑。
  - ref 解析：`resolveTaskRefs`/`resolveThreadRefs` 跳过 Archived 实体，message 正文渲染为纯文本。
  - ref-addressed read：`readThread`、`threadHistory`、`threadObservations`、`listClaims` 以明确的 archived 错误拒绝，绝不伪装成 unknown-ref。

  事实则完整保留在 ledger 中，供重放与未来恢复。这条边界就是 archival 与 remove 的分界。从 archived 状态 Remove 仍可作为数据清理路径。本轮刻意不提供 restore 入口，与 dsh 的 archived session 对齐。Project 归档之前写入的 ledger 省略 `project.state`。记录 schema 在 load 时把 `project.state` 归一化为 `active`。

## Member capabilities 与 skills

新增工具独立存于 Member 的 `toolSelection`，含 grants 与单调选择版本。`memberToolOptions` 分别投影保存意图、当前全局目录、可核有效集合或 unknown/no-live-session，以及应用状态。`submitMemberToolSelection` 只接受无 Agent initiator 的 owner Peer 调用，bare 进程内调用无授权；先核持久 request 身份，再核选择版本与当前凭据，只提交这个字段，不唤醒模型。旧 capability 编辑不能清它。

运行凭据绑定本 Host 实例中的准确全局定义；替换或消失使其失效。Host 重启保意图但须明确重新确认，正常 Session 换代仅凭仍可核证明重建包装。应用通过 `runMaintenance` 持有真正 idle；失败保保存值，回显可核旧集合或 unknown 效果。Team 排空已合法开始的 body，只释放自己的包装，不卸载原插件或删除共享数据。
- Member capabilities 是随全部 lifecycle operation 原样流转的 durable intent。Member capabilities 指 Member 实体上的 `capabilities` 字段，即预留的 `tools.allow` 与 `skills.allow`。commit 时不做已知名白名单校验，保证 Harness 升级后旧 ledger 仍可重放。与已知名的偏差在 activation 时派生为不持久化的 `capabilityWarnings`。`tools.allow` 是有意的接口预留：当前没有 UI 写入路径。编辑语义与 `model` 一致，都是局部更新：字段缺省即保持已存储的值，显式传 `null` 才清除。因此不管理 capabilities 的调用方可以直接省略该字段，其他来源写入的覆盖不会被带掉。
- Activation 在 preset 校验前限制每个 Member，顺序为 mount → restrict → validate；未配置 `tools.allow` 时也生效。allow-list 只能缩减 preset 基准范围，保留九个 Team tools 与 `working_directory`；范围外的名字被忽略并报告 warning。工具过滤、执行检查和限制见 [Tools and preset](tools-and-preset.zh.md)。对 live Member 编辑 allow-list，在 turn 边界同 Session 换装 restriction。idle Member 立即生效，running Member 的编辑等自己这个回合结束。每个 Member 各自拥有一条 lifecycle 链，所以该等待只挡住这个 Member 后续的操作，且仍按提交序。管理别的 Member 从不排在它之后，而 ledger 仍是唯一的有序 writer。

  Host shutdown 释放每一个待定的等待，而不是去等一个可能永不结束的回合；在链之外被销毁的 Session 同样释放它。stop 取消该 Member 在途的回合，然后等 Agent 收敛。所以排在停靠编辑之后的 stop 先到达那个边界（编辑此时已生效），随后通常发现 Agent 已 idle。stop 从不清除或中止已提交的配置：编辑要么在边界生效，要么返回 `deferred:no-live-handle`；两种顺序都让存储的意图在下次 activation 时仍然成立。

  等待按类别记日志，带 Member、Session 与时长：等自己的回合是 `stage 'wait-turn'`，等外部执行（例如 Agent 释放自己的 Session 写路径）是 `stage 'wait-external'`。activation 期间的 restriction 失败只表现为这个 Member 的 activation failure。
- live 应用失败不会放宽面：编辑保留其 ledger commit，旧 restriction 继续生效（新装失败时恢复原状），Remote 调用照常暴露失败。同 requestId 重试会重新应用已存储配置且不产生第二次业务提交。Host 比较的是存储意图与运行时实际已应用的效果，绝不与该次请求自身的历史比较。
- 配置编辑把「效果」与「提交」分开回报：`updateMember` 返回 `effect`，取值 `applied`、`already-applied`、`deferred:no-live-handle` 或 `deferred:generation-changed`（先落账、下次激活生效）。失败不进取值——保持响亮拒绝，同时留一条可路由的 `capability-apply` diagnostic。`detail` 带 requestId、operationId、阶段与原因，Session 结构化放在 `sessionId`，日志用同一组关联 id。
- 名册每行恒带 `capabilityState`（`applied` | `pending`），由运行时实际已应用的效果派生；没有活面的状态字面报 `pending`。该字段与 `availability`/`presence` 正交：后两者回答 Member 会不会跑，它回答存储配置此刻生效没有。
- Task Context 不按 Workspace 分区。Task 的治理边界是它的 Project——谁 accountable、谁可接受、由哪些 Thread 派生；Workspace 界定的是**执行**：哪个 Member 在哪个地址、在哪一代 Session 下跑。
- 所以 attempt、checkpoint、artifact、rejection 只用 `memberId` 记录作者；attempt 带 `memberId` 与 `inheritedPrefix`，从不带地址。
- 对新的 Task Context 写入，Host 会在 ledger 中解析该 Task，并经 Task → Project 推导其所属 Workspace；若请求提供的 `workspaceId` 不匹配，写入会在提交前被拒绝。相同请求的重放在此归属检查前处理，并返回原结果。此闸与调用 Member 是否参与该 Workspace 是两回事。
- Skills 是 Member 私有的。preset 不带共享 skill-filesystem row。Host 在每个执行地址的 agent exact scope layer 上注册一个 filesystem provider，两个 root 仍由该 Member 的各地址共享。它是 traceable-service 接缝，与 tool restriction 同构。这个 provider 只扫两个 Team 自有 root，排除默认 roots。排前的是插件内置的只读 core skills（`packages/agent-team/core-skills/`，同名内置 skill 跨升级保持稳定）。排后的是 Member 可写的 `$DSH_HOME/agent-team/members/<memberId>/skills/`。

  Member catalog 从内置集起始，内置集里有 `member-skill-manager` meta skill。全部 skill 写作/安装/credentials 引导都在这个 meta skill 里面。persona 只陈述私有空间物理事实。安装就是往 Member 自己的目录写。目录形态为 `skills/<name>/SKILL.md` 加可选 references/scripts，或平铺 `.md`。有意不提供上传 Remote，发现由 filesystem watcher 驱动。

  `skills.allow` 通过已挂载 provider 上的 live selection swap 过滤 `list()` 输出。编辑与 tool 编辑在同一 turn 边界换过滤并失效 catalog。过滤是可见性语义，不是安全边界：两个 root 始终被扫描和 watch。Member remove 连同私有目录一起删除。suspend/resume 与 Host restart 恢复相同 catalog。能力 record 退出时注销它自己注册的 guard 与 prompt filter；同 scope 再应用只重置 restriction 与已记录事实，hook 仍挂着。

## Host 服务面（`ctx.agentTeam`）

Host row 只发布一个服务 `ctx.agentTeam`，它被两类消费方以不同方式使用，稳定性承诺也不同。没有 CLI、没有 `bin`、也没有 loopback HTTP 入口。Web Client 是唯一的人类控制面，所有变更都经 typed Remote 下发到 Host。

- **Remote 方法**（带 `@Remote` 装饰的，如 `members`、`view`、`addMember`、`addMemberFromProfile`、`updateMember`、`sendMessage`、`readThread`、`inbox`、`humanProfile`）是 Client 契约。

三个创建入口的差别只有一处事实：`addMember` 与 `checkpointSpawn` 按显式字段创建，`addMemberFromProfile` 选定一条共享 Profile revision。后者追加单条 `team/member-added` operation，同时携带 Member、属于它的个人 Profile revision 拷贝与其 Desired，并在源不存在或是个人 revision 时以 `revision-unavailable` 拒绝、什么都不写。
它们由声明生成 Typert 产物来定型，所以 Client、模型侧工具和其他消费方编译期对齐同一形状；改动其中任何一个都属契约变更。
- **仅 Host 侧的服务方法**（如 `memberForAgent`、`membersForClient`、`status`，以及激活/生命周期内部实现）供进程内 Host 调用方使用——preset 行、commit listener、启动期的派生逻辑。它们没有兼容承诺，可能随版本调整。

只有 Remote 那一组是契约。`ctx.agentTeam` 上其余部分都是内部实现，改动形状时不会附迁移说明。

preset 行必须在执行时解析 `ctx.agentTeam`，不能在声明期静态捕获：该服务在 Host 插件启动后才提供，import 期就闭包捕获它的行拿到的是空。外部代码里的 `ctx.get('agentTeam')` 同理，那是对内部面的未文档化使用，不是受支持的集成点。

## Composer attachments（cache，不是 archive）

Composer attachments 是有界 cache，不是 archive，也不是 ledger bytes。cache 目录是 `$DSH_HOME/agent-team/attachments/v1/<attachmentId>/`，存经过清理的原始名称和 `meta.json` sidecar。

- `putAttachment` 写入 immutable payload：每个文件上限 10 MB，名称中的 path separators 和 control characters 会被剥离。`getAttachment` 为 Client display 读取它们。两者和其他 Host capabilities 一样都是 typed Remote actions。
- `requestId` 是一次 upload 的幂等键。同一 payload 的重试 replay 原结果，而不是写第二份条目。复用该 key 携带不同 payload 的调用被拒为 request collision。cache id 单独由 request id 派生，因此 Host 重启后重试仍收敛到同一条目，不需要第二个 durable store 或进程内 map。
- Project 与 Thread composer 的附件入口有两个：「+」按钮选择文件，或直接向输入框粘贴。携带文件的粘贴会被拦截，并进入同一 pending-file chips 流。纯文本粘贴保持浏览器原生插入。
- Message 在 ledger 中记录 attachment metadata（`attachmentId`、`name`、`byteSize`、`mediaType`）。存储 body 为每个 attachment 携带一行面向机器的 `[attachment] <absolute path>`，供 Member agents 通过普通 file tools 按 path 读取 bytes。Client 会从 display 中移除这些行，改为根据 metadata 渲染 thumbnails/chips。
- Ledger 是唯一 durable attachment authority。Bytes 是 transient 的：Host startup 以及每 24h 执行一次 GC sweep。被 Message 引用且超过 72h 的 uploads（Member consumption window）会被移除。从未发送的 orphaned uploads 超过 24h 同样移除。Metadata 保留，Client 随后优雅降级为 name chip。
- Members 通过 `team_message` 的可选 `attachments` 共享文件。`attachments` 是 absolute paths。Host 先验证每个 path：absolute、regular file、non-empty、10 MB。再以 extension-derived media type 复制到 cache 的 immutable entry。entry id 由该 message/reply request 及 path 在列表中的位置派生，因此 agent-sent images 与 composer uploads 的渲染一致。任一 rejection 都会拒绝整个 send，不提交也不复制。
- request 派生的 identity 让重试收敛。同一 request 的 send/reply 重试复用首次尝试准备的条目，不产生 orphan。body 中每文件一行的 `[attachment]` 跨重试保持一致。准备之后才失败的 message/reply 会删除本次尝试准备、且没有 committed Message 引用的条目，ledger 的引用集是 guard。真正未被引用的 uploads 仍由 GC 回收。复用 request id 时，ledger 比较记录的 resolved attachment ids 与本次重试的 resolved ids。携带不同 attachment 集合的重试被判为 collision。
- 不需要为手动 path references 增加机制。粘贴到 Message body 的 absolute path 会被 Member agent 像其他文件一样读取，Host 不会触碰不属于自己的内容。

## Human profile 与版本脚注

Human 的显示名与头像引用存放在 Team Host row 自己的 Config。settings namespace 就是这个 row 的 id，user layer。头像 bytes 存放在持久的 `$DSH_HOME/agent-team/human/v1/` store，从不进入带 TTL 的 attachment cache。

改名前的 profile 把整个 row Config 存在旧 id `wowyuarm-agent-team-host` 下：显示名、头像引用，以及 `wakeRecycle`、`memberCompaction` 两组 operational 配置。那一行不再挂载，这些值全部悄悄回落到 schema 默认——运维关掉的 Member compaction 会自己回来。

所以启动时 Host 从 profile 自己的 patch 文档把它们读出来，只把当前 namespace 的 user 层还没有存过的字段逐个写进去；Human 升级后在那边设过的值优先，即使等于 schema 默认。含 `!!js` 表达式的字段留 schema 默认，不把表达式源码当值写回；头像引用只在 bytes 还在 store 里时才搬；与活跃 Member handle 撞名的显示名丢掉不写。

已退役的 `agent-team-human` section 不再是权威。rc.1 的 settings importer 通过一份封闭的内置映射搬运 section。第三方 section 会留在改名后的 legacy document 里。启动时某个字段在当前 namespace 里没存过，就从那里收养它，走设置页同一条写入路径；该 section 只带名字与头像引用，已经重新填过的值优先。

只有 Host row 有这条迁移路径：profile patch 用改名前的 id（`wowyuarm-agent-team-{scope,preset-registry,preset-team-member,client,invariant}`）覆盖其余五行之一的，会被跳过——没有 loader entry 认这个 id，Team 回落到该行的出厂值。手改过 Team preset 或 preset 注册表 `default` 的，升级后要重新应用一次。

设置页由四个 typed Remote 服务。`humanProfile` 提供名字、头像引用与版本脚注 facts。`putHumanAvatar`/`getHumanAvatar`/`removeHumanAvatar` 只收图片，与 attachments 共用 10 MB 上限。已删除的条目读取时抛错，Client 回退到首字母。

脚注携带本 Host 实际运行的那份 bundle 的版本，以及 repository 链接。版本从已安装包自己的 manifest 读取，因此陈述的是 profile 真正装上的版本，而不是每次发版都得记得改的字符串。当后台检查观察到更新的已发布 release，再多一条点名这个版号的更新 tip。

检查最多每 12h 询问一次公开 npm `latest` document。后台刷新使 profile 读取永不等待网络。任何失败都落为「无已知更新」。`DSH_AGENT_TEAM_UPDATE_CHECK=0` 时保持关闭。

ledger 为 `team_view` 与 @ 匹配读取同一份 profile，一次改名同时到达每个 surface。`human` 是 Human 的永久别名，任何 agent handle 不得占用这个字面。因此 `@human` 跨改名持续送达，而 chip 始终渲染当前显示名。
