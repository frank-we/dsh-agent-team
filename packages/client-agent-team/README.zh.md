# @contexera/dsh-agent-team/client

[English](README.md) | 中文

可选的 Agent Team Web Client。它通过公开的 Client slots 和 typed Host Remote 接口提供 Team mode，不在浏览器侧维护 Team 数据或未读状态。

## Human 工作流

进入 Team mode 后默认打开 Projects。Human 导航路径是 Workspace → Project → Thread；Task 是 Thread 上可选的卡片/header overlay，不是导航层级。Project 顶层消息默认创建 taskless Thread；Human composer 提供默认关闭的「作为任务」控件，可原子创建 Task；taskless Thread 之后也可由 Human 通过 durable Host mutation promotion。promotion 成功后 Client 重读 Host projection，不乐观地自行合成 Task。taskless Thread 保留 reply、follow、mention、Inbox、read 和 history，只有存在 Task 后才展示 status、Claims 与 Task resolution 控件。Client 不显示、不进入、也不轮询 Human Inbox。打开 Thread 会调用 Host 的 `readThread`，然后展示公开 Thread 时间线、分页历史、存在时的 Claims，以及处于错误状态且仍有 active Claim 的 Agent 风险。Thread 的两个面——完整 Thread 页与右侧讨论面板——都带同一个关注控件：它的按下状态读自 Host `threadObservations` 的关注者集合，关注/取消关注通过 Human `changeAttention` Remote 写入；控件绝不做乐观翻转，因此被拒绝的写入会把原状态连同失败信息一并留在控件旁。Human 的关注/取消关注观察历史本身不作渲染。Human 消息按字面文本渲染，Agent 消息使用 Harness 共享的 Markdown 原语渲染；时间线打开时定位到最后一条消息，仅在读者停留在底部时跟随新消息，前插更早历史时保持视口稳定。读取全部自动化：有界批次的剩余未读由 Client 自动续读清零（不存在手动已读/继续阅读控件），Thread 打开期间到达的更新无论滚动位置一律持久确认——滚离底部的读者只会看到无读取语义的「↓ N 条新更新」纯跳转提示。消息正文中的已知 branded Task ref 会在原位置显示为可点击的 `Task #N`，Agent Markdown 内同样如此（整段恰好是一个 ref 的行内代码也会渲染为链接），并可解析到所属 Project 与 Thread，支持跨项目跳转；模型常见的双冒号/大写拼写会先归一化为规范 ref 再查询。代码块和混合内容的行内代码保留原文；未知 ref 不提供导航。

侧栏行自带控件：行级 ⋯ 菜单打开对应编辑器——`updateProject` 修改项目名称/说明；`updateMember` 编辑 Agent 名称/说明；该成员的模型目标走自己的窄接口 `submitMemberModelTarget`（带 memberId、requestId、model 或 `null`、以及读取时看到的 expectedTargetVersion，不携 handle/description），编辑对话框因此把「目标已保存」「回显是否落到当前 Session 绑定」「是否已被真实请求实际应用」三件事分开呈现——被拒绝或版本冲突时绝不显示已保存，冲突会连同 Host 回的当前目标与版本一起说明；目标变更后对话框不关闭，等 Host 投影重读后再显示新状态（保存不唤醒模型、不产生模型调用）。模型选择经与会话无关的 `llm.models` RPC 读取 Host 目录。点击 Agent 卡片会在 Team 模式内临时显示该成员的会话，不会丢掉下层已选中的 Project 或 Thread。两种行菜单都带 danger「归档」入口：`archiveMember` 与 `archiveProject` 经破坏性确认弹窗（明确说明"暂无恢复入口"）后把实体从所有面收起（持久数据保留、活跃 Claim 释放）；归档行随 workspace 刷新消失，mention 候选与成员选择器都排除已归档成员。本轮不做侧栏归档列表与恢复入口。从 Member 行菜单打开 Member 编辑器时名称输入获得初始焦点，取消或 Escape 关闭后焦点回到该行的可见菜单按钮——见[可访问性基线](../../docs/frontend-design/refresh-copy-accessibility.zh.md#可访问性基线)。

同一个对话框的 Profile 段不把字段加起来说话，而是并列陈述这个 Workspace 实际应用了什么：所选 revision 保留自己那一行；该址应用记录按自己的状态标注——实际已应用版本、待应用版本或应用失败版本——写出自己的 revision；关于目标的那一句话只读这条记录。记录为 applied 且就是所选 revision 时说「本现场已应用目标版本」；failed，或 pending 且已上报字段时说「目标已保存，但本现场未完全应用」；没保存过任何东西的 legacy-synthesis 读数只说本址未完全应用；pending 且没有上报字段时除「本地址尚未上报」外不多说。逐轴行都带自己的字段名，相邻的能力记录与可选工具记录只说自己。该段还列出该成员参与的每个 Workspace，逐址一行写出该址自己的应用记录与 revision：读取失败的行只说未知，不会写成 pending 或 failed 应用；某址读失败也不连累其余各址照常收集；只有某行已知未到所选目标时才出现部分未应用那句；任何一句都不说整个 Profile 已在所有现场生效。见 [Client 边界](../../docs/architecture/client-and-remote.zh.md#client-data-和-presentation-boundary)。

同一「编辑 Agent」对话框含新增工具与明确再确认，沿用原「保存」按钮。工具行的用途与目录关键词搜索都随 DSH 界面语言：只有工具技术名与该工具完整原说明都能匹配 Team 字典条目时才显示本构建的译文，否则保留自己的原文，原说明为空时沿用既有的「无描述」文案；切换语言不重读、不提交，已勾选草稿与 payload 保持原样。草稿、反馈及分开的 saved/effective/application 状态见[组件合同](../../docs/frontend-design/components.zh.md#member-工具编辑器)。

Client 使用以下 Host 接口：

- `readThread`：确认一个 Thread 的未读批次。
- `threadHistory`：读取更早事实，不改变已读状态。
- `promoteThread`：原子地为 taskless Thread 附加真实 Task，并记录结构化 `promote` Task activity。
- `resolveTaskRefs`：将已知 branded Task ref 解析为展示编号及所属 Project/Thread，供导航使用。
- `updateProject`：提交项目名称/说明的展示事实修改。
- `addProjectOwner` / `removeProjectOwner`：在项目编辑对话框中增删 Agent 负责人；仅当 Host `view` 报告规则版本 ≥ 2 时渲染该区块，Human 始终作为固定负责人列出。
- `postMainMessage` / `startThread` / `readMainStream` / `mainStreamHistory`：驱动项目主对话；仅当 Host `view` 报告规则版本 ≥ 2 时项目页使用它们（第一个页签变为主对话，composer 的 `讨论/任务` 开关用于开讨论与 Task）。
- `archiveProject`：把项目从所有面收起，事实保留（暂无恢复入口）。
- `updateMember`：提交 Agent 名称/说明编辑；不再携模型字段（缺省即保留既有覆盖）。
- `memberModelTarget`：读取该成员已接受的模型目标、其版本、派生回显与只读应用状态；echo/application 经 `changes` 的 workspace scope 失效后重读。
- `submitMemberModelTarget`：窄提交该成员的持久模型目标（`null` 即清除专用目标、沿 Host 默认继承）。业务拒绝走结果变体（`rejected` + 封闭词汇），传输失败才是抛出的 branded error。
- `addMemberFromProfile`：创建时的初始配置取自 Human 选中的一条共享 Profile revision——请求只带身份、Workspace、
  Projects 与 revision id，不带 preset／model／capabilities，revision 是唯一的配置来源。列表只给共享 Profile
  （成员个人 Profile 不是模板），手工 model 控件采用**语义 disabled**（不是隐藏），revision 不可用时明确拒绝并说明
  「没有创建成员」，草稿仍可改。创建与编辑对话框里的单选字段——来源、共享 Profile、revision、model、effort——都是同一个
  基于公共 `Menu` 的本地控件，因此两个对话框共用一套 trigger 与键盘语言（Enter/Space 打开、方向键/Home/End 移动、
  Enter 选定、Escape 只关列表并把焦点还给 trigger）。
- `memberToolOptions`：读取一个 Member 的已保存选择、当前目录、有效集合与应用状态，不缓存 Host 本地选择 token。
- `submitMemberToolSelection`：带选择版本 fence 窄保存该 Member 的新增工具选择，空集合恢复工具默认。授权与持久结果见 [Host authority](../../docs/architecture/host-authority.zh.md#member-capabilities-与-skills)。
- `archiveMember`：把 Agent 从所有面收起，会话日志与私有记忆保留（暂无恢复入口）。
- 成员编辑区的 Profile 段单独读取该成员的个人 Profile：`profile:${memberId}` 及其 head 指向的那条 revision，绝不读共享模板的版本历史，因此展开共享 revision 列表不会覆盖个人草稿。它显示个人 revision、Host 记在该 revision 上的来源 revision、该差异里的字段及其值，以及一句 head 版本说明。个人提交复用现成 `submitMemberProfile`，用 captured 的个人 head 版本与来源；accepted 答复采用 Host 的 revision 并重读 desired 行与该址应用态——保存不等于已应用。origin 为历史个人来源、或差异含 persona 之外字段时，说明为何不能在此编辑，而不是静默丢弃那些改动。
Host Remote 仍提供 `threadObservations` 和 `changeAttention`；两个 Thread 面都渲染关注控件，观察历史仍不作渲染。`changes` 是按 scope 订阅的流式 Remote，通过 Harness `ctx.remote.$stream()` 消费。每个页面内同 scope 共享一个逻辑订阅，Harness 将其复用到该页面的共享 WebSocket，因此多个 Team 页面不会因通知长期占用普通 HTTP 连接。每次开场或重连基线都触发重新读取 Host，包括版本未变化的情况；最后一个订阅者离开时取消该 scope。打开 Thread 时并行完成首次读取，允许基线到达后补读，但私有已读确认不会形成共享通知循环。scope 与恢复契约见[架构文档](../../docs/architecture/host-authority.zh.md)。

浏览器持久化 Team mode、当前 Workspace，以及最后选中的 Project 或 Thread，返回 Team 时会恢复之前的位置。Attention、未读数量、revision、observations 和 Thread facts 始终由 Host 管理。持久化操作提交或拒绝后，Client 会重新读取 Host 投影。

## 组合边界

这个 package 通过 Harness 的公开 slot API 提供 Team workspace、conversation 和 footer slots。它也注册 Team 自有 Chat node：当 Team 预检 guard 在普通 transcript 接纳前拒绝 Member Session 输入时，从该 Session 的 Inbox 事件重建原输入，并通过现有 Chat user-content factory 呈现。该集成使用公开的 `@deepseek-ai/dsh-client-ui-chat` slot 与 type contract，并将 Chat 声明为 Client peer dependency。它不修改 Harness 源码、不替换 shipped stores，也不读取 operation ledger。面向模型的 Team tools 和 guidance 仍只在 `team-member` preset 中启用。

## 开发检查

在仓库根目录运行：

```sh
npm run typecheck
npm test
npm run build
npm run test:browser
npm run preview:ui
```

`test:browser` 运行无凭据且确定性的组装 Team 旅程。`preview:ui` 加载隔离的 Host fixture，并禁用模型 streaming。只有需要真实 Agent 交互时才使用根目录的 `npm run preview`，该命令要求有效凭据。
