# 记忆子插件的高效测试方式

**用途**：给后续测试（本片与下一片）一份「选哪一层、花多少、能证什么」的判据。
**依据**：本仓源码与测试（权威）＋ [检查梯度](../../../docs/development/start-and-checks.md)。本文只做归纳，不新增规则。

> 联网搜索未完成：搜索端点返回 401（密钥无效）。本文全部来自仓内源码、既有测试与 `docs/development/start-and-checks.md`。**没有引用任何外部结论。**

## 一 四层梯度（按代价从低到高）

| 层 | 形态 | 现成仪器 | 实测代价 | 能证什么 | 不能证什么 |
| --- | --- | --- | --- | --- | --- |
| L1 纯模块 | 直接调函数／类，假依赖 | 无 | 毫秒级 | 算法、分支、错误映射 | 任何装配 |
| L2 真实世界 | 真 `FsLocal` ＋ 真 `addMember` ＋ **直接构造的 runtime**（M7 路线 7 之后不再挂插件） | `tests/helpers/memory-plugin-world.ts`（391 行）、`private-memory-files-world.ts`（77 行） | **1.5–2 s / 4 份 spec** | 真实 CAS、副本、排空、资格 | 模型面、**插件入口 `apply()`**、preset |
| L3 装配态 | 真 `ctx.plugin`、真 activation、真工具面 | `host-harness.ts`、`member-harness.ts`、`team-host-fixture.ts`、**`memory-host-delegation.spec.ts` 的 `productAssembly()`** | 数秒 | Host 接线、**插件入口与 `ctx.provide`**、preset 可见性、生命周期 | 发布包真装 |
| L4 安装态／浏览器 | 真构建产物 ＋ 临时 profile | `scripts/e2e/`（**23 份 `.e2e.ts`**）、`npm run test:browser` | 分钟级 | 用户旅程、安装态 | — |

**选层原则**：能在 L2 证的就别上 L3；L4 只在「发布前」或「改装配／preset／Client」时跑。

## 二 本片已建好、可直接复用的仪器

```
memory-plugin-world.ts      真 FsLocal ＋ 真 addMember ＋ 资格 port 桩 ＋ 三个 held 钩子
  holdPublication()          把在途 commit 停在 publication 检查点之前（P4/P5 用）
  holdAfterPublication()     writeText 委托真实结果后 hold
  copyContents()             按副本内容判归属（不靠目录名）
  mountFs:false              造「插件先 mount、fs 后上」与「始终无 fs」两种形态
  **stubServiceName**        M7 路线 7 之后：runtime 由 `new TeamMemoryRuntimeImplementation(ctx, port)`
                             直接构造，挂在唯一测试名 `agentTeamMemoryTestWorld` 上
                             —— **产品名 `agentTeamMemory` 归 Host 独占**，两边不抢
private-memory-files-world.ts  A/B 两个 owner 形状，测「同 Member 另一 Agent 不受影响」
host-harness / member-harness  真 boot、真 preset、真工具面
**productAssembly()**         M7-2a–e 用：真 boot、**无 world**，读的是产品实际装配的那个实例
```

**别新造世界**。卡② 的 D1–D5、卡① 的 Q1–Q4 全部落在上面这两个世界里。

## 三 高效的七条硬规矩（都来自实测，不是经验）

**① 按写域选最小检查，不重跑全库。**
```
只改 spec            该 spec ＋ 同模块其余 spec
只改 memory/plugin   memory-plugin* ＋ 冻结回归 26
只改 memory-host     memory-host-* ＋ 相邻
改 member-runtime    原清单 spec ＋ 该包全量
改共享工程面          全库 ＋ 九门（这是唯一该跑全库的时候）
```

**② 报全库必须同时报文件数与测试总数。** 今晚实测：同一 HEAD 两次，一次 91 files failed / 2545 tests，一次 251 passed / 2796 tests。**总数少了 251 说明有文件没加载起来——绿是假的绿。** 判据是总数，不是「第二次绿了」。

**②b 报数要带集合口径。** 「2831 passed」必须说清是哪个头、含哪些片的 spec——全库分母随在办片变化。同一晚出现过 2826／2831／2836 三个数，每一个都对，但混着比就是错的。

**③ 刀先证到达目标行。** 一把刀没红，先问「它到达目标行了吗」。今晚两次实例：K5 落在 `plugin.release` 而 P9 走 `installation.release()`；K17 首次 patch 没落到 `failed` 分支。**没到达的刀，绿不是证据。**

**④ 一格只钉一种结局。** 「committed 或 conflict」对「publish 永远判冲突」这个真缺陷是绿的。要覆盖冲突就另开一条，各自确定。

**④b 一把刀要扫参数空间才叫「只打中那一格」。** M7 上我断言「K35 只红 M7-2b」，re2 扫延迟发现 20ms 时 a／c 红而 **b 绿**、30ms 起四格全红——**没有任何值只红 b**。**「我想到一把刀」和「这把刀只打中那一格」是两件事，中间隔着一次扫描。**

**⑤ 读点自己有没有异步代价。** 判据 4 用 `await dispose()` 后立刻 `readdir` 判「排空已完成」，而 readdir 自己走真实 fs——几十个 tick 足够让 `void` 掉的排空跑完。**读点慢 = 替被测行为争取时间 = 假绿。**

## 四 四个已知陷阱（踩过，别再踩）

```
stale lib/        `npm test` 只刷新 Typert；`lib/` 由 `build` 重建。改存储形状后不 build，
                  冷读／preset-row spec 会红成 DomainError——那是环境态，不是产品缺陷
                  **只对 vitest 车道成立**：`npm run test:browser` 本身就是 `build && run…`，
                  给它加 build 前置是**假前置**。反方向也要记：跑完 browser 车道之后
                  `lib/` 是新的，M5 那种假红在那之后**无法复现**
DSH_HOME 隔离      scripts/isolate-dsh-home.setup.ts 给每个测试文件独立 home；需要特定 home 的
                  spec 自己设并还原。真实 home 里的 privateMemoryPath 有移动/删除守卫
时区固定          vitest 钉 Asia/Shanghai；时间断言写字面钟点，别读 runner 的 zone
bench 吞错        Client bench 会把 shipped slot 崩溃报成 console.error；未加 guard 的跑法
                  在界面已经没了的时候仍然绿
```

## 五 记忆子插件的专项测试配方

```
CAS／冲突         真 FsLocal，旧 revision 二次提交 ⇒ conflict，bytes 不变
副本旅程          checkout 拿 copyRef → 改 copyPath → publish ⇒ canonical 变
资格              不合格 Agent ⇒ undefined 不抛；generation 升 ⇒ assertCurrent 抛；两次调用不缓存
在途撤销          holdPublication() 停在检查点前 → abort ⇒ rejected ＋ 零字节
已发布后撤销      holdAfterPublication() → abort ⇒ 仍 committed
排空              release 后本 Agent 副本空、他 Agent 副本在、canonical 不动
自排空（S12）     真 fiber dispose ⇒ 副本清且被 await（disposer 返回 promise，不是 void）
并发只清一次      release 与 dispose 并发 ⇒ 结果正确（无专属刀，记「行为已验」）
工具面            四类结果互不冒充；stray 守卫拒未声明键；preset 标记
装配态            ctx.get('agentTeamMemory') 有值；未装该行时回到空操作（负控）
                  **装配顺序**：挂载前插延迟（K35）⇒ 保护随之失效 ⇒ 证明「激活前挂载已 settle」是承重的
```

## 六 一句话

**这个插件的测试难点不在写格，在「分辨哪种绿是真的」**：分段绿不等于完整旅程（M1–M4 全绿而服务从未 provide）、总数对不上不等于全绿、刀没到达目标行不等于无缺陷、刀想到了但没扫参数空间不等于只打中一格、读点慢不等于行为对。四层梯度负责「花多少」，第三、四节负责「信不信」。

**还有一条不属于「信不信」的**：**窗口可达 ≠ 逐格可判**。K35 证明「装配窗口真实存在」，同时证明不了「只红 M7-2b」。两者都真，写在一起就变成了假。
